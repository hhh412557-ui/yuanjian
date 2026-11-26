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
// 两件必须一起成立的事，否则这个脚本会「看着跑完、其实没动」：
//   · 候选只要真有主体来源的条目：一条 monitor_facts 存在但 entities 是空数组的报道，抽不到任何
//     主体可写，若也算候选，它会永远留在每一趟的第一页，把后面的条目挤在 limit 之外——跨次执行
//     原地打转。所以条件要求 `jsonb_array_length(mf.entities) > 0`（或分析里真有 subjects）。
//   · 按 (timeline_at, id) 游标一页页推进，游标带微秒（`to_char(... 'US')`）：同一毫秒里排着
//     两三篇（导入时常常如此）时，只带毫秒的游标会把 .123456 那一篇一起跳过，回填永远缺一条。
//
// 每篇一个事务，事务里第一条语句就是文章行锁（syncArticleEntities 拿）：与发布、监控抽取共用
// 同一把锁，回填不会和一次正在进行的重新发布互相覆盖主体。
import { parseArgs } from "node:util";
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

/** 一页候选：有主体来源、还没有任何一行 article_entities，且真的抽到了主体。 */
function scanPage(cursor: Cursor | null): Promise<Candidate[]> {
  // `(${cursor.at} || '')::timestamptz`：字符串参数直接跟着 ::timestamptz 会被驱动当成 Date
  // 发出去（只到毫秒），游标就又退回截断精度；先拼成文本再转换，微秒才留得住。
  return sql<Candidate[]>`
    SELECT ar.id, ar.title,
           to_char(ar.timeline_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
    FROM articles ar
    JOIN publications p ON p.article_id = ar.id
    WHERE (EXISTS (SELECT 1 FROM analyses a WHERE a.article_id = ar.id AND cardinality(a.subjects) > 0)
        OR EXISTS (SELECT 1 FROM monitor_facts mf WHERE mf.article_id = ar.id AND jsonb_array_length(mf.entities) > 0))
      AND NOT EXISTS (SELECT 1 FROM article_entities ae WHERE ae.article_id = ar.id)
      ${cursor ? sql`AND (ar.timeline_at, ar.id) < ((${cursor.at} || '')::timestamptz, ${cursor.id})` : sql``}
    ORDER BY ar.timeline_at DESC, ar.id DESC
    LIMIT ${batchSize}`;
}

const candidates: Candidate[] = [];
let cursor: Cursor | null = null;
let scanned = 0;
while (candidates.length < limit) {
  const batch = await scanPage(cursor);
  if (batch.length === 0) break;
  scanned += batch.length;
  candidates.push(...batch.slice(0, limit - candidates.length));
  const last = batch[batch.length - 1]!;
  cursor = { at: last.cursor_at, id: last.id };
  if (batch.length < batchSize) break;
}

if (candidates.length === 0) {
  console.log("nothing to backfill");
  await closeDb();
  process.exit(0);
}

if (dryRun) {
  for (const row of candidates) console.log(`${row.id}\t${row.title}`);
  console.log(`dry run: ${candidates.length} article(s) would be backfilled after scanning ${scanned} (limit ${limit})`);
  await closeDb();
  process.exit(0);
}

let written = 0;
for (const row of candidates) {
  // 一篇一个事务：行锁、清空旧投影、写当前主体一起提交，中途失败不留半份。
  written += await sql.begin(async (tx) => syncArticleEntities(row.id, { db: tx }));
}
console.log(`backfilled ${candidates.length} article(s) after scanning ${scanned}, ${written} entity link(s) written (limit ${limit})`);
if (candidates.length === limit) console.log("reached --limit; run again for the next batch");
await closeDb();
