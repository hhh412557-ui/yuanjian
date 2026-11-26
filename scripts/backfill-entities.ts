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
// --dry-run   只列出会回填哪些条目，不写库
//
// 候选按「有主体来源、但还没有任何一行 article_entities」挑：可重复执行，跑第二次只会补上新增的。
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

// 预设主体先落库：没有这一行，article_entities 的外键无从挂起。
const added = dryRun ? 0 : await syncTaxonomyEntities();
console.log(dryRun ? "dry run: taxonomy entities not written" : `entity profiles: ${added} added`);

const candidates = await sql<{ id: string; title: string }[]>`
  SELECT p.article_id AS id, p.title
  FROM publications p
  WHERE (EXISTS (SELECT 1 FROM analyses a WHERE a.article_id = p.article_id AND cardinality(a.subjects) > 0)
      OR EXISTS (SELECT 1 FROM monitor_facts mf WHERE mf.article_id = p.article_id))
    AND NOT EXISTS (SELECT 1 FROM article_entities ae WHERE ae.article_id = p.article_id)
  ORDER BY p.timeline_at DESC, p.article_id DESC
  LIMIT ${limit}`;

if (candidates.length === 0) {
  console.log("nothing to backfill");
  await closeDb();
  process.exit(0);
}

if (dryRun) {
  for (const row of candidates) console.log(`${row.id}\t${row.title}`);
  console.log(`dry run: ${candidates.length} article(s) would be backfilled (limit ${limit})`);
  await closeDb();
  process.exit(0);
}

let written = 0;
for (const row of candidates) {
  written += await syncArticleEntities(row.id);
}
console.log(`backfilled ${candidates.length} article(s), ${written} entity link(s) written (limit ${limit})`);
await closeDb();
