// Re-scores already-analysed articles of one custom desk with that desk's own prompt, five axes and
// thresholds (industry/scoring-profiles.ts), then refreshes their publication projection.
//
// Why it is needed: a desk switched on after the fact has articles judged by the general AI score, so
// their publications carry no domain_score and the site shows no business score on them. Nothing else
// is re-run — the writing, the structure and the general score stay exactly as they were; only the
// three score columns are filled and `selected` is re-decided against the desk's threshold.
//
// Usage:
//   node --env-file=.env scripts/backfill-domain-scores.ts --profile customs-compliance --dry-run
//   node --env-file=.env scripts/backfill-domain-scores.ts --profile customs-compliance --limit 50 --sleep 1200
//
// --limit   how many articles this pass takes (default 20; run it again for the next batch)
// --sleep   milliseconds between articles, so a paid endpoint is not hammered (default 800)
// --dry-run what would be scored, no model calls, no writes
// --rescore include articles that already carry a score for this desk (re-judge after a prompt change)
import { parseArgs } from "node:util";
import { closeDb, sql } from "@yuanjian/backend/db";
import { loadAnalyzeInput, runProfileScores, scoringProfileOf, waitsForPage } from "@yuanjian/backend/editorial/analyze";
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

// The desk's sources, routed exactly as production routes them (scoring-route.ts), so a source that
// moves between desks never gets scored twice or by the wrong prompt.
const sources = await sql<{ id: string; tags: string[] }[]>`SELECT id, tags FROM sources`;
const sourceIds = sources.filter((s) => scoringProfileOf({ id: s.id, tags: s.tags ?? [] }) === profile).map((s) => s.id);
if (!sourceIds.length) {
  console.error(`no source routes to ${profile} — check industry-relevant bindings and source tags`);
  await closeDb();
  process.exit(1);
}

interface Candidate {
  analysis_id: number;
  article_id: string;
  relevance: string | null;
  old_selected: boolean | null;
  old_score: number | null;
  old_domain: number | null;
  old_profile: string | null;
  title: string;
}

const rows = await sql<Candidate[]>`
  SELECT a.id AS analysis_id, a.article_id, a.relevance, a.selected AS old_selected, a.score AS old_score,
         a.domain_score AS old_domain, a.score_profile AS old_profile, ar.title
  FROM articles ar
  JOIN LATERAL (
    SELECT id, article_id, relevance, selected, score, domain_score, score_profile
    FROM analyses WHERE article_id = ar.id ORDER BY input_revision DESC, id DESC LIMIT 1
  ) a ON TRUE
  WHERE ar.source_id IN ${sql(sourceIds)}
    ${rescore ? sql`` : sql`AND (a.domain_score IS NULL OR a.score_profile IS DISTINCT FROM ${profile})`}
  ORDER BY ar.timeline_at DESC
  LIMIT ${limit}`;

console.log(`${profile}: ${sourceIds.length} sources, ${rows.length} article(s) this pass${dryRun ? " (dry run)" : ""}`);
if (rows.length) console.log(`  two score calls each → about ${rows.length * 2} paid requests`);

let scored = 0;
const skipped: Array<{ id: string; why: string }> = [];
const changes: Array<{ id: string; title: string; from: number | null; to: number; selected: boolean | null }> = [];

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
  const routed = scoringProfileOf({ id: input.source.id, tags: input.source.tags });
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

  // The desk's own rule: relevance passes and the business score clears its threshold. The general
  // score stays in `score` untouched, so an operator can still compare the two judgements.
  const selected = !scores.refused && row.relevance === "pass" && domain.score >= scores.threshold;
  const [previous] = await sql<{ receipt_ids: number[]; output: Record<string, unknown> | null }[]>`
    SELECT receipt_ids, output FROM analyses WHERE id = ${row.analysis_id}`;
  const detail = {
    ...(previous?.output ?? {}),
    domainScoring: { ...domain, threshold: scores.threshold, backfilledAt: new Date().toISOString() },
  };
  await sql`
    UPDATE analyses SET
      score_profile = ${profile},
      score_axes = ${sql.json(domain.axes as never)},
      domain_score = ${domain.score},
      selected = ${selected},
      receipt_ids = ${[...new Set([...(previous?.receipt_ids ?? []), ...receiptIds])]},
      output = ${sql.json(detail as never)}
    WHERE id = ${row.analysis_id}`;
  // The publication row is the reader-facing projection: refresh it so the site and the API see the score.
  await publishArticle(row.article_id);

  scored++;
  changes.push({ id: row.article_id, title: row.title, from: row.old_score, to: domain.score, selected });
  const moved = row.old_selected === selected ? "" : selected ? " · 进入精选" : " · 退出精选";
  console.log(`  ${label} — 业务分 ${domain.score}（通用分 ${row.old_score ?? "-"}，类型 ${domain.itemType}）${moved}`);

  if (index < rows.length - 1 && sleepMs > 0) await new Promise((resolve) => setTimeout(resolve, sleepMs));
}

if (scored) {
  const entered = changes.filter((c) => c.selected).length;
  console.log(`\n写入 ${scored} 条，其中 ${entered} 条按本档门槛进入精选；发布投影已刷新。`);
}
if (skipped.length) {
  console.log(`跳过 ${skipped.length} 条：`);
  for (const s of skipped) console.log(`  ${s.id} — ${s.why}`);
}
if (!dryRun && scored === 0 && !skipped.length) console.log("没有需要回填的文章。");
if (!dryRun && rows.length === limit) console.log("到达 --limit，可再跑一次处理下一批。");

await closeDb();
