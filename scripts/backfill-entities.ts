// 存量条目的主体回填（PRD §5.2）：给主体进展页上线前已经发布的条目补上 entity_profiles 与
// article_entities，榜上与时间轴才有历史，而不是从上线那天开始。
//
// 从哪里读：分析的 subjects（taxonomy 的实体 id）与 monitor_facts.entities（监控抽取到的垂直主体）。
// 只补这两张表：分析、评分、发布投影一个字都不动。已并走的主体（merged_into）由
// syncArticleEntities 自动穿到链尾，所以先做过一次别名合并再回填，结果就是合并后的样子。
//
// Usage:
//   node --env-file=.env scripts/backfill-entities.ts --dry-run
//   node --env-file=.env scripts/backfill-entities.ts --limit 500
//
// --limit     这一趟回填多少条（默认 200；跑下一批再执行一次）
// --dry-run   只列出会回填哪些条目，不写库（连 taxonomy 的预设主体也不写）
//
// 三件必须一起成立的事，否则这个脚本会「看着跑完、其实没动」：
//   · 候选只认**最新一条分析**的 subjects：重跑过的文章可能已经从「有主体」变成「没有」，
//     拿旧 analysis 判候选会让它永远占着前排，而写入时读到的是最新那条（空），于是一次次
//     零产出——跨次执行原地打转。
//   · subjects 还必须至少命中一个 taxonomy 里的主体（`ENTITIES` 的 id）：分析可能留下过无法
//     归一的写法，那同样写不出关联。
//   · 按 (timeline_at, id) 游标一页页推进，游标带微秒（`to_char(... 'US')`）：同一毫秒里排着
//     两三篇（导入时常常如此）时，只带毫秒的游标会把 .123456 那一篇一起跳过，回填永远缺一条。
//
// 写不出关联的候选（抽取到的实体全都过不了清洗：类型不在六类、slug 不合形状）不占 --limit：
// 游标继续往前，这一趟照样能凑满有效回填数；它们仍留在候选里，等下一次抽取或人工合并之后再试。
//
// 每篇一个事务，事务里第一条语句就是文章行锁（syncArticleEntities 拿）：与发布、监控抽取共用
// 同一把锁，回填不会和一次正在进行的重新发布互相覆盖主体。
import { parseArgs } from "node:util";
import { ENTITIES } from "@yuanjian/industry/taxonomy";
import { closeDb, sql } from "@yuanjian/backend/db";
import { syncArticleEntities, syncTaxonomyEntities } from "@yuanjian/backend/editorial/entity-sync";
import { positiveInt } from "./eval-tools.ts";

const { values } = parseArgs({
  options: {
    limit: { type: "string", default: "200" },
    "dry-run": { type: "boolean", default: false },
  },
});

const limit = positiveInt(values.limit!, "limit");
const dryRun = values["dry-run"];

// 预设主体先落库：没有这一行，article_entities 的外键无从挂起。dry run 严格只读。
const added = dryRun ? 0 : await syncTaxonomyEntities();
console.log(dryRun ? "dry run: taxonomy entities not written" : `entity profiles: ${added} added`);

/** 能被归一的主体 id：与 syncArticleEntities 判断 subjects 用的是同一份名单。 */
const taxonomyIds = Object.keys(ENTITIES);

/** 下一页从哪一行继续：`at` 是数据库原始精度的时间（`YYYY-MM-DDTHH:MI:SS.USZ`）。 */
interface Cursor {
  at: string;
  id: string;
}

interface Candidate {
  id: string;
  title: string;
  cursor_at: string;
}

const batchSize = Math.min(Math.max(limit * 2, 50), 500);

/** 一页候选：最新分析里有可归一的主体、或抽取到了主体，且还没有任何一行 article_entities。 */
function scanPage(cursor: Cursor | null): Promise<Candidate[]> {
  // `(${cursor.at} || '')::timestamptz`：字符串参数直接跟着 ::timestamptz 会被驱动当成 Date
  // 发出去（只到毫秒），游标就又退回截断精度；先拼成文本再转换，微秒才留得住。
  return sql<Candidate[]>`
    SELECT ar.id, ar.title,
           to_char(ar.timeline_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
    FROM articles ar
    JOIN publications p ON p.article_id = ar.id
    LEFT JOIN LATERAL (
      SELECT subjects FROM analyses WHERE article_id = ar.id ORDER BY input_revision DESC, id DESC LIMIT 1
    ) latest ON TRUE
    WHERE (coalesce(latest.subjects, '{}'::text[]) && ${taxonomyIds}::text[]
        OR EXISTS (SELECT 1 FROM monitor_facts mf WHERE mf.article_id = ar.id AND jsonb_array_length(mf.entities) > 0))
      AND NOT EXISTS (SELECT 1 FROM article_entities ae WHERE ae.article_id = ar.id)
      ${cursor ? sql`AND (ar.timeline_at, ar.id) < ((${cursor.at} || '')::timestamptz, ${cursor.id})` : sql``}
    ORDER BY ar.timeline_at DESC, ar.id DESC
    LIMIT ${batchSize}`;
}

if (dryRun) {
  // 预演：只列候选。能不能真写出关联要读分析、算归并，预演不做这一步（也正因如此，预演的
  // 条数可能略多于真正能回填的条数）。
  const preview: Candidate[] = [];
  let cursor: Cursor | null = null;
  while (preview.length < limit) {
    const batch = await scanPage(cursor);
    if (batch.length === 0) break;
    preview.push(...batch.slice(0, limit - preview.length));
    const last = batch[batch.length - 1]!;
    cursor = { at: last.cursor_at, id: last.id };
    if (batch.length < batchSize) break;
  }
  if (preview.length === 0) console.log("nothing to backfill");
  for (const row of preview) console.log(`${row.id}\t${row.title}`);
  console.log(`dry run: ${preview.length} article(s) would be backfilled (limit ${limit})`);
  await closeDb();
  process.exit(0);
}

let cursor: Cursor | null = null;
/** 真正写出关联的篇数：--limit 数的是这个，写不出关联的候选不占额度。 */
let processed = 0;
/** 看过多少条候选（含写不出关联的），日志里用来判断是不是扫到底了。 */
let scanned = 0;
let written = 0;
const unusable: string[] = [];

while (processed < limit) {
  const batch = await scanPage(cursor);
  if (batch.length === 0) break;
  for (const row of batch) {
    if (processed >= limit) break;
    scanned += 1;
    // 一篇一个事务：行锁、清空旧投影、写当前主体一起提交，中途失败不留半份。
    const links = await sql.begin((tx) => syncArticleEntities(row.id, { db: tx }));
    if (links === 0) {
      // 抽取到的实体全都过不了清洗：这一篇这趟写不出任何关联，不占 --limit，游标继续往前走。
      unusable.push(row.id);
      continue;
    }
    written += links;
    processed += 1;
  }
  const last = batch[batch.length - 1]!;
  cursor = { at: last.cursor_at, id: last.id };
  if (batch.length < batchSize) break;
}

console.log(`backfilled ${processed} article(s) after scanning ${scanned} candidate(s), ${written} entity link(s) written (limit ${limit})`);
if (unusable.length > 0) {
  console.log(`  ${unusable.length} candidate(s) had no usable subject: ${unusable.slice(0, 5).join(", ")}${unusable.length > 5 ? " …" : ""}`);
}
if (processed === limit) console.log("reached --limit; run again for the next batch");
await closeDb();
