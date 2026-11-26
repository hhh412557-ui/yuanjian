// Re-scores already-analysed articles of one custom desk with that desk's own prompt, five axes and
// thresholds (industry/scoring-profiles.ts), then refreshes their publication projection.
//
// Why it is needed: a desk switched on after the fact has articles judged by the general AI score, so
// their publications carry no domain_score and the site shows no business score on them. Nothing else
// is re-run — the writing, the structure and the general score stay exactly as they were; only the
// three score columns are filled. Neither the general `score` nor the site-wide `selected` is touched:
// a customs notice must not take a seat in 首页精选、AI 日报 or the 精选 RSS (see analyze.ts).
//
// Usage:
//   node --env-file=.env scripts/backfill-domain-scores.ts --profile customs-compliance --dry-run
//   node --env-file=.env scripts/backfill-domain-scores.ts --profile customs-compliance --limit 50 --sleep 1200
//
// --limit   how many articles of this desk this pass takes (default 20; run it again for the next batch).
//           The scan pages past the articles that turn out not to belong to the desk, so a page of
//           off-topic pieces from a mixed source never leaves this pass empty-handed.
// --sleep   milliseconds between articles, so a paid endpoint is not hammered (default 800)
// --dry-run what would be scored, no model calls, no writes
// --rescore include articles that already carry a score for this desk (re-judge after a prompt change)
import { parseArgs } from "node:util";
import { closeDb, sql } from "@yuanjian/backend/db";
import { loadAnalyzeInput, runProfileScores, scoringProfileOf, waitsForPage } from "@yuanjian/backend/editorial/analyze";
import { deskSourceIds } from "@yuanjian/backend/editorial/scoring-route";
import { completeReceipt } from "@yuanjian/backend/providers/receipts";
import { publishArticle } from "@yuanjian/backend/publication/publish";
import { SCORING_PROFILES, isScoringProfile, type ScoringProfileKey } from "@yuanjian/industry/scoring-profiles";
import { positiveInt } from "./eval-tools.ts";

const { values } = parseArgs({
  options: {
    profile: { type: "string" },
    limit: { type: "string", default: "20" },
    sleep: { type: "string", default: "800" },
    "dry-run": { type: "boolean", default: false },
    rescore: { type: "boolean", default: false },
  },
});

const deskKeys = Object.keys(SCORING_PROFILES).filter((key) => key !== "general");
if (!values.profile || !isScoringProfile(values.profile) || values.profile === "general") {
  console.error(`--profile must be one of ${deskKeys.join(", ")} (the general desk needs no backfill)`);
  process.exit(2);
}
const profile = values.profile as ScoringProfileKey;
const limit = positiveInt(values.limit!, "limit");
const sleepMs = Number(values.sleep);
if (!Number.isFinite(sleepMs) || sleepMs < 0) {
  console.error("--sleep must be a non-negative number of milliseconds");
  process.exit(2);
}
const dryRun = values["dry-run"];
const rescore = values.rescore;

// The desk's candidate sources (whole + mixed, from the relevance profile). Which article actually
// belongs to the desk is decided per article below: a mixed source's off-topic piece is not this desk's.
const sources = await sql<{ id: string; tags: string[] }[]>`SELECT id, tags FROM sources`;
const sourceIds = deskSourceIds(profile, sources);
if (!sourceIds.length) {
  console.error(`no source routes to ${profile} — check industry-relevant bindings and source tags`);
  await closeDb();
  process.exit(1);
}

interface Candidate {
  analysis_id: number;
  article_id: string;
  old_score: number | null;
  old_domain: number | null;
  old_profile: string | null;
  title: string;
}

interface Scanned extends Candidate {
  excerpt: string | null;
  source_id: string;
  tags: string[] | null;
  timeline_at: Date;
}

/** One page of the scan: newest first, ties broken by id so the cursor cannot repeat a row. */
function scanPage(cursor: { at: Date; id: string } | null): Promise<Scanned[]> {
  return sql<Scanned[]>`
    SELECT a.id AS analysis_id, ar.id AS article_id, a.score AS old_score,
           a.domain_score AS old_domain, a.score_profile AS old_profile,
           ar.title, ar.excerpt, ar.source_id, s.tags, ar.timeline_at
    FROM articles ar
    JOIN sources s ON s.id = ar.source_id
    JOIN LATERAL (
      SELECT id, score, domain_score, score_profile
      FROM analyses WHERE article_id = ar.id ORDER BY input_revision DESC, id DESC LIMIT 1
    ) a ON TRUE
    WHERE ar.source_id IN ${sql(sourceIds)}
      ${rescore ? sql`` : sql`AND (a.domain_score IS NULL OR a.score_profile IS DISTINCT FROM ${profile})`}
      ${cursor
        ? sql`AND (ar.timeline_at < ${cursor.at} OR (ar.timeline_at = ${cursor.at} AND ar.id < ${cursor.id}))`
        : sql``}
    ORDER BY ar.timeline_at DESC, ar.id DESC
    LIMIT ${batchSize}`;
}

// 候选集不能只看 `LIMIT --limit`：混合源里有大量条目会回落到通用档（BBC 的国际新闻、发改委的
// 非石化公告），一篇都不命中的话这一页整体被跳过，再跑一次还是同一页——永远卡在原地。所以按
// (timeline_at, id) 游标一页页往下扫，直到**真正属于本档**的条目凑满 --limit 或表扫完为止。
// 档位判定用扫描行自己的 title / excerpt / tags（与 loadAnalyzeInput 读到的是同一批列），
// 免得为了筛掉不相关的条目先把每一篇的正文都读出来。
const batchSize = Math.min(Math.max(limit * 4, 50), 500);
const candidates: Candidate[] = [];
let scanned = 0;
let cursor: { at: Date; id: string } | null = null;
while (candidates.length < limit) {
  const batch = await scanPage(cursor);
  if (!batch.length) break;
  scanned += batch.length;
  for (const row of batch) {
    const routed = scoringProfileOf({
      title: row.title,
      excerpt: row.excerpt,
      source: { id: row.source_id, tags: row.tags ?? [] },
    });
    if (routed !== profile) continue;
    candidates.push(row);
    if (candidates.length >= limit) break;
  }
  const last = batch[batch.length - 1]!;
  cursor = { at: last.timeline_at, id: last.article_id };
  if (batch.length < batchSize) break;
}

const rows = candidates;
console.log(`${profile}: ${sourceIds.length} sources, 扫过 ${scanned} 篇，本档候选 ${rows.length} 篇${dryRun ? "（dry run）" : ""}`);
if (rows.length) console.log(`  two score calls each → about ${rows.length * 2} paid requests`);

let scored = 0;
const skipped: Array<{ id: string; why: string }> = [];

for (const [index, row] of rows.entries()) {
  const label = `[${index + 1}/${rows.length}] ${row.article_id} ${row.title.slice(0, 40)}`;
  const input = await loadAnalyzeInput(row.article_id);
  if (!input) {
    skipped.push({ id: row.article_id, why: "文章已不存在" });
    continue;
  }
  // A title-only article is judged on its page; scoring the headline alone would invent a business score.
  if (waitsForPage(input)) {
    skipped.push({ id: row.article_id, why: "正文未取到" });
    continue;
  }
  const routed = scoringProfileOf({ title: input.title, excerpt: input.excerpt, source: { id: input.source.id, tags: input.source.tags } });
  if (routed !== profile) {
    skipped.push({ id: row.article_id, why: `现在路由到 ${routed}` });
    continue;
  }

  if (dryRun) {
    console.log(`  ${label} — 现有通用分 ${row.old_score ?? "-"}，业务分 ${row.old_domain ?? "无"}，会重跑两次专用评分`);
    continue;
  }

  const receiptIds: number[] = [];
  let scores: Awaited<ReturnType<typeof runProfileScores>>;
  try {
    scores = await runProfileScores(input, profile, {}, (id) => receiptIds.push(id));
  } catch (error) {
    console.error(`  ${label} — 评分失败：${String(error).slice(0, 160)}`);
    skipped.push({ id: row.article_id, why: "评分失败" });
    continue;
  }
  const domain = scores?.domainScore;
  if (!scores || !domain) {
    // One of the two calls failed: keep the old row rather than store a business score built on one axis set.
    console.error(`  ${label} — 两次判断未都成功，未写入`);
    skipped.push({ id: row.article_id, why: "两次判断未都成功" });
    continue;
  }

  const [previous] = await sql<{ receipt_ids: number[]; output: Record<string, unknown> | null }[]>`
    SELECT receipt_ids, output FROM analyses WHERE id = ${row.analysis_id}`;
  const detail = {
    ...(previous?.output ?? {}),
    domainScoring: { ...domain, threshold: scores.threshold, backfilledAt: new Date().toISOString() },
  };
  // 只补业务分三列。通用 score 与全局 selected 一字不动：它们是全站精选的座位，
  // 一条关务公告按 88 分坐进首页精选，对读 AI 的人是噪声（见 analyze.ts normalizeAnalysis）。
  await sql`
    UPDATE analyses SET
      score_profile = ${profile},
      score_axes = ${sql.json(domain.axes as never)},
      domain_score = ${domain.score},
      receipt_ids = ${[...new Set([...(previous?.receipt_ids ?? []), ...receiptIds])]},
      output = ${sql.json(detail as never)}
    WHERE id = ${row.analysis_id}`;
  // 勒索档的历史文章多半是在打标签之前分析的：业务分补上了，但没有「勒索情报」标签，它就不在
  // /topics/ransomware-intelligence 里（那个板块按标签列条目，见 publication/topics.ts）。只补这一个
  // 标签——通用分与全局精选一字不动，回填不会把一条普通公告推进首页。
  if (profile === "ransomware-monitor") {
    await sql`UPDATE analyses SET tags = tags || '勒索情报'
              WHERE id = ${row.analysis_id} AND NOT ('勒索情报' = ANY(tags))`;
  }
  // The publication row is the reader-facing projection: refresh it so the site and the API see the score.
  await publishArticle(row.article_id);
  // 写入与投影都成功之后才结账：中途失败时这些回执仍是「已用未完成」，便于对账与重试。
  for (const id of [...new Set(receiptIds)]) await completeReceipt(sql, id);

  scored++;
  console.log(`  ${label} — 业务分 ${domain.score}（通用分 ${row.old_score ?? "-"}，类型 ${domain.itemType}）`);

  if (index < rows.length - 1 && sleepMs > 0) await new Promise((resolve) => setTimeout(resolve, sleepMs));
}

if (scored) {
  console.log(`\n写入 ${scored} 条业务分；通用分与全局精选未动，发布投影已刷新。`);
}
if (skipped.length) {
  console.log(`跳过 ${skipped.length} 条：`);
  for (const s of skipped) console.log(`  ${s.id} — ${s.why}`);
}
if (!dryRun && scored === 0 && !skipped.length) console.log("没有需要回填的文章。");
if (!dryRun && rows.length === limit) console.log("到达 --limit，可再跑一次处理下一批。");

await closeDb();
