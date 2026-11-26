// 存量条目的行业监控抽取（PRD §4.3）：给监控域上线前已经发布、还没抽过的条目补上 monitor_facts，
// 两个看板才有历史，而不是从今天开始画。
//
// 只补这一张表：分析、评分、发布投影一个字都不动。抽不到数值的条目照样写一行——它的事件数、维度、
// 国家与词仍算数，只是曲线上没有那个点。
//
// Usage:
//   node --env-file=.env scripts/backfill-monitor-facts.ts --monitor ransomware --dry-run
//   node --env-file=.env scripts/backfill-monitor-facts.ts --monitor customs --limit 50 --sleep 1200
//
// --monitor     ransomware | customs（必填）
// --limit       这一趟抽多少条（默认 20；跑下一批再执行一次）
// --sleep       每条之间的毫秒数（默认 800），别把付费接口打满
// --dry-run     只列出会抽哪些条目，不调模型、不写库
// --reextract   连已经抽过的条目也重抽（换提示词之后用）：每趟都是新的付费请求
//
// 混合源的坑与专用评分回填同一个：候选源里大量条目会回落到通用档（BBC 的国际新闻、联邦公报里
// 与关税无关的文件），按 --limit 取一页可能一条都不命中，再跑一次还是同一页。所以按 (timeline_at, id)
// 游标一页页往下扫，直到命中本域的条目凑满 --limit 或扫完为止。
import { parseArgs } from "node:util";
import { closeDb, sql } from "@yuanjian/backend/db";
import { loadAnalyzeInput } from "@yuanjian/backend/editorial/analyze";
import { extractMonitorFacts, extractionSummary, monitorFor } from "@yuanjian/backend/editorial/monitor-extract";
import { deskSourceIds } from "@yuanjian/backend/editorial/scoring-route";
import { MONITORS, isMonitorKey, type MonitorKey } from "@yuanjian/industry/monitors";
import { positiveInt } from "./eval-tools.ts";

const { values } = parseArgs({
  options: {
    monitor: { type: "string" },
    limit: { type: "string", default: "20" },
    sleep: { type: "string", default: "800" },
    "dry-run": { type: "boolean", default: false },
    reextract: { type: "boolean", default: false },
  },
});

if (!values.monitor || !isMonitorKey(values.monitor)) {
  console.error(`--monitor must be one of ${Object.keys(MONITORS).join(", ")}`);
  process.exit(2);
}
const monitor = values.monitor as MonitorKey;
const config = MONITORS[monitor];
const limit = positiveInt(values.limit!, "limit");
const sleepMs = Number(values.sleep);
if (!Number.isFinite(sleepMs) || sleepMs < 0) {
  console.error("--sleep must be a non-negative number of milliseconds");
  process.exit(2);
}
const dryRun = values["dry-run"];
const reextract = values.reextract;
// 重抽是新的付费请求：同一趟里每条一个 tag，重试同一条仍复用同一份答案。
const attemptTag = reextract ? `reextract:${Date.now()}` : undefined;

// 本域可能接手的信源（整源 + 混合源）。哪一条真正属于本域，逐条过 monitorFor 才知道。
const sources = await sql<{ id: string; tags: string[] }[]>`SELECT id, tags FROM sources`;
const sourceIds = deskSourceIds(config.profile, sources);
if (!sourceIds.length) {
  console.error(`no source routes to ${monitor} — check industry-relevant bindings and source tags`);
  await closeDb();
  process.exit(1);
}

interface Candidate {
  article_id: string;
  title: string;
  excerpt: string | null;
  source_id: string;
  tags: string[] | null;
  timeline_at: Date;
  has_facts: boolean;
}

/** One page of the scan: newest first, ties broken by id so the cursor cannot repeat a row. */
function scanPage(cursor: { at: Date; id: string } | null, batchSize: number): Promise<Candidate[]> {
  return sql<Candidate[]>`
    SELECT a.id AS article_id, a.title, a.excerpt, a.source_id, s.tags, a.timeline_at,
           (mf.article_id IS NOT NULL) AS has_facts
    FROM articles a
    JOIN sources s ON s.id = a.source_id
    JOIN publications p ON p.article_id = a.id AND p.visibility = 'public'
    LEFT JOIN monitor_facts mf ON mf.article_id = a.id
    WHERE a.source_id IN ${sql(sourceIds)}
      ${reextract ? sql`` : sql`AND mf.article_id IS NULL`}
      ${cursor
        ? sql`AND (a.timeline_at < ${cursor.at} OR (a.timeline_at = ${cursor.at} AND a.id < ${cursor.id}))`
        : sql``}
    ORDER BY a.timeline_at DESC, a.id DESC
    LIMIT ${batchSize}`;
}

const batchSize = Math.min(Math.max(limit * 4, 50), 500);
const candidates: Candidate[] = [];
let scanned = 0;
let cursor: { at: Date; id: string } | null = null;
while (candidates.length < limit) {
  const batch = await scanPage(cursor, batchSize);
  if (!batch.length) break;
  scanned += batch.length;
  for (const row of batch) {
    const routed = monitorFor({ title: row.title, excerpt: row.excerpt, source: { id: row.source_id, tags: row.tags ?? [] } });
    if (routed !== monitor) continue;
    candidates.push(row);
    if (candidates.length >= limit) break;
  }
  const last = batch[batch.length - 1]!;
  cursor = { at: last.timeline_at, id: last.article_id };
  if (batch.length < batchSize) break;
}

console.log(`${monitor}: ${sourceIds.length} 个候选信源，扫过 ${scanned} 篇，本域待抽 ${candidates.length} 篇${dryRun ? "（dry run）" : ""}`);
if (candidates.length) console.log(`  each is one paid request → about ${candidates.length} paid calls`);

let extracted = 0;
const skipped: Array<{ id: string; why: string }> = [];

for (const [index, row] of candidates.entries()) {
  const label = `[${index + 1}/${candidates.length}] ${row.article_id} ${row.title.slice(0, 40)}`;
  const input = await loadAnalyzeInput(row.article_id);
  if (!input) {
    skipped.push({ id: row.article_id, why: "文章已不存在" });
    continue;
  }
  // 只有标题或摘要、正文还没取回来：这时抽出来的维度与国家靠猜，宁可等正文。
  if (input.bodyStatus === "pending" && !input.bodyText && !input.xPost) {
    skipped.push({ id: row.article_id, why: "正文未取到" });
    continue;
  }

  if (dryRun) {
    console.log(`  ${label} — ${row.has_facts ? "已有事实，会重抽" : "尚无事实"}`);
    continue;
  }

  try {
    const result = await extractMonitorFacts(row.article_id, { monitor, attemptTag, input });
    if (!result) {
      skipped.push({ id: row.article_id, why: "路由已不属于本域" });
      continue;
    }
    extracted++;
    console.log(`  ${label} — ${extractionSummary(config, result.facts)}`);
  } catch (error) {
    console.error(`  ${label} — 抽取失败：${String(error).slice(0, 160)}`);
    skipped.push({ id: row.article_id, why: "抽取失败" });
  }

  if (index < candidates.length - 1 && sleepMs > 0) await new Promise((resolve) => setTimeout(resolve, sleepMs));
}

if (extracted) console.log(`\n写入 ${extracted} 条监控事实；分析、评分与发布投影未动。`);
if (skipped.length) {
  console.log(`跳过 ${skipped.length} 条：`);
  for (const s of skipped) console.log(`  ${s.id} — ${s.why}`);
}
if (!dryRun && extracted === 0 && !skipped.length) console.log("没有需要抽取的文章。");
if (!dryRun && candidates.length === limit) console.log("到达 --limit，可再跑一次处理下一批。");

await closeDb();
