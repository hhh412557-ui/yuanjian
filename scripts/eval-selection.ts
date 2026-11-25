// Checks the selection against your own labelled samples (a "gold set"): each case runs the site's
// selection steps (editorial/analyze.ts) — the prefilter, then the score prompt twice with every model in
// --models, the two scores deciding against the source tier's threshold — and is compared with your
// decision. A threshold sweep shows what another threshold would have done. The gold file has one case
// per line as GoldRow below describes; lines starting with // are skipped.
// Usage: node --env-file=.env scripts/eval-selection.ts [--gold .data/gold.jsonl] [--models default,deepseek-flash] [--n 200] [--split all] [--label "..."] [--profile customs-compliance]
// --profile scores the gold rows with a custom desk's own prompt, five axes and thresholds (industry/
// scoring-profiles.ts) instead of the general AI score, so a customer desk can be tuned on its own
// labelled samples before it goes live.
// Receipts make re-runs free; "either" cases are excluded from decisive metrics. Each run is also
// imported into SelectBench (admin → SelectBench) with every case, unless --no-import is given.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { DEPLOYMENT } from "@yuanjian/site";
import { REPO_ROOT } from "@yuanjian/backend/config";
import { closeDb } from "@yuanjian/backend/db";
import {
  SELECTION_PROMPT_VERSION,
  PROMPT_VERSIONS,
  buildScoreInput,
  normalizeAnalysis,
  runProfileScores,
  runSelectionPrefilter,
  runSelectionScores,
  tierThreshold,
  type AnalysisRun,
  type AnalyzeInputArticle,
} from "@yuanjian/backend/editorial/analyze";
import { SCORING_PROFILES, isScoringProfile, type ScoringProfileKey } from "@yuanjian/industry/scoring-profiles";
import { importSelectBenchRun } from "@yuanjian/backend/admin/selectbench";
import { evalModels, pmap, positiveInt, safeReportNamePart, usageFor } from "./eval-tools.ts";
import { confusion, decisionScore, metrics, predicted, sweepRows, type CaseJudgement } from "./eval-selection-core.ts";

// Without options: the site's gold set (site.ts DEPLOYMENT.selectionGold), else the whole of .data/gold.jsonl
// (up to 200 cases), swept over a wide range of thresholds.
const own = DEPLOYMENT.selectionGold;
const defaults = own
  ? { gold: own.file, n: String(own.sample), split: own.split, sweep: own.sweep }
  : { gold: ".data/gold.jsonl", n: "200", split: "all", sweep: [40, 90] };

const { values } = parseArgs({
  options: {
    gold: { type: "string", default: defaults.gold },
    models: { type: "string" },
    n: { type: "string", default: defaults.n },
    split: { type: "string", default: defaults.split },
    concurrency: { type: "string", default: "6" },
    seed: { type: "string", default: "7" },
    label: { type: "string" },
    profile: { type: "string", default: "general" },
    "no-import": { type: "boolean", default: false },
  },
});

// A custom desk scores its own five axes against its own thresholds; anything else is the general desk.
const profileArg = values.profile!;
if (profileArg !== "general" && !isScoringProfile(profileArg)) {
  console.error(`--profile must be general or one of ${Object.keys(SCORING_PROFILES).join(", ")}`);
  process.exit(2);
}
const profile: ScoringProfileKey = profileArg as ScoringProfileKey;
// A custom desk's thresholds sit tighter and higher (industry/scoring-profiles.ts): sweep that band instead.
const sweepRange = profile === "general"
  ? { from: defaults.sweep[0] ?? 40, to: defaults.sweep[1] ?? 90 }
  : { from: 54, to: 84 };

interface GoldRow {
  caseId: string;
  material: { title: string; originalTitle: string | null; publishedAt: string | null; sourceName: string; bodyZh: string | null; bodyOriginal: string | null };
  sourceFacts: { sourceKind: string; sourceTier?: string; firstParty?: boolean; language?: string | null };
  /** Optional: a split (e.g. development / holdout) and a stratum for reading the mistakes. */
  samplingContext?: { benchmarkSplit?: string; samplingStratum?: string };
  gold: { decision: "select" | "reject" | "either" };
}

const rows: GoldRow[] = readFileSync(path.resolve(REPO_ROOT, values.gold!), "utf8")
  .split("\n").filter((l) => l.trim() && !l.trim().startsWith("//")).map((l) => JSON.parse(l));

// Deterministic stratified sample.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const rand = rng(Number(values.seed));
const pool = values.split === "all" ? rows : rows.filter((r) => r.samplingContext?.benchmarkSplit === values.split);
const shuffled = pool.map((r) => ({ r, k: rand() })).sort((a, b) => a.k - b.k).map((x) => x.r);
const sample = shuffled.slice(0, positiveInt(values.n!, "n"));
const concurrency = positiveInt(values.concurrency!, "concurrency");

function toInput(r: GoldRow): AnalyzeInputArticle {
  const m = r.material;
  const isX = r.sourceFacts.sourceKind === "x_search";
  const body = m.bodyOriginal || m.bodyZh || null;
  return {
    id: `gold-${r.caseId}`,
    revision: 1,
    bodyStatus: "ok",
    title: m.originalTitle || m.title,
    url: "https://example.invalid/" + r.caseId,
    author: null,
    publishedAt: m.publishedAt ? new Date(m.publishedAt) : null,
    bodyText: isX ? null : body,
    excerpt: null,
    xPost: isX ? { authorName: m.sourceName, handle: "", text: body ?? m.title } : null,
    media: [],
    // No real source id behind a gold row: the row's own name stands in, and --profile decides the desk.
    source: { id: `gold-${r.caseId}`, name: m.sourceName, kind: r.sourceFacts.sourceKind, tier: r.sourceFacts.sourceTier ?? "T2", firstParty: r.sourceFacts.firstParty ?? false },
  };
}

const models = await evalModels(values.models, "score");
// The desk's own question, axes and weight table; null on the general desk (the AI score).
// `profile` was validated against the desk table above, so a non-general key is always present.
const domainProfile = profile === "general" ? null : SCORING_PROFILES[profile];

const report: Record<string, unknown> = {};
for (const model of models) {
  const started = Date.now();
  // Two gold cases can have different source metadata / thresholds while rendering the same score prompt.
  // Share only that score result (including a failure); prefilter and threshold semantics remain per case.
  const scoreRequests = new Map<string, Promise<{ scores: AnalysisRun["scores"]; receiptIds: number[]; error: string | null }>>();
  const results = await pmap(sample, concurrency, async (r) => {
    const input = toInput(r);
    const receiptIds: number[] = [];
    try {
      const prefilter = await runSelectionPrefilter(input, {}, (id) => receiptIds.push(id));
      if (prefilter.label === "BLOCK") {
        const run: AnalysisRun = { prefilter, scores: null, writing: null, structure: null };
        return { r, out: normalizeAnalysis(run), receiptIds, error: null as string | null };
      }

      const threshold = tierThreshold(input.source.tier, profile);
      if (threshold === null) {
        const run: AnalysisRun = { prefilter, scores: null, writing: null, structure: null };
        return { r, out: normalizeAnalysis(run), receiptIds, error: null as string | null };
      }

      // The question text differs per desk, so the cache key does too.
      const key = `${profile}:${buildScoreInput(input, domainProfile)}`;
      let request = scoreRequests.get(key);
      if (!request) {
        const sharedReceiptIds: number[] = [];
        const scoreStep = profile === "general"
          ? runSelectionScores(input, { scoreModel: model }, (id) => sharedReceiptIds.push(id))
          : runProfileScores(input, profile, { scoreModel: model }, (id) => sharedReceiptIds.push(id));
        request = scoreStep.then(
          (scores) => ({ scores, receiptIds: sharedReceiptIds, error: null }),
          (error: unknown) => ({ scores: null, receiptIds: sharedReceiptIds, error: String(error).slice(0, 200) }),
        );
        scoreRequests.set(key, request);
      }
      const shared = await request;
      receiptIds.push(...shared.receiptIds);
      if (shared.error) return { r, out: null, receiptIds, error: shared.error };

      // Model output is independent of source tier; the decision threshold is not.
      const scores = shared.scores ? { ...shared.scores, threshold } : null;
      const run: AnalysisRun = { prefilter, scores, writing: null, structure: null };
      return { r, out: normalizeAnalysis(run), receiptIds, error: null as string | null };
    } catch (error) {
      return { r, out: null, receiptIds, error: String(error).slice(0, 200) };
    }
  });
  // 专用档不写通用 score / selected（恒为 null / false），判定必须改用业务分；
  // 通用档仍按 AI 分与它的 tier 门槛。两种口径的判定与统计都在 eval-selection-core.ts 里，可单测。
  const isDomain = profile !== "general";
  const judgements: CaseJudgement[] = results.map((x) => ({
    judged: x.out ? { relevance: x.out.relevance, score: x.out.score, domainScore: x.out.domainScore } : null,
    gold: x.r.gold.decision,
    threshold: x.out?.threshold ?? 0,
  }));
  const tally = confusion(judgements, (row) => predicted(row.judged, row.threshold, isDomain));
  const m = metrics(tally);
  const mistakes: Array<Record<string, unknown>> = results.flatMap((x, i) => {
    const j = judgements[i]!;
    if (!j.judged || j.gold === "either") return [];
    const hit = predicted(j.judged, j.threshold, isDomain);
    const score = decisionScore(j.judged, isDomain);
    const stratum = x.r.samplingContext?.samplingStratum ?? null;
    if (hit && j.gold === "reject") return [{ kind: "FP", title: x.r.material.title, score, reason: x.out!.reasonZh, stratum }];
    if (!hit && j.gold === "select") return [{ kind: "FN", title: x.r.material.title, score, relevance: x.out!.relevance, stratum }];
    return [];
  });
  const usage = await usageFor(results.flatMap((x) => x.receiptIds));
  const summary = {
    model, profile, n: sample.length, decisive: m.decisive, either: tally.either, errors: tally.errors,
    tp: tally.tp, fp: tally.fp, fn: tally.fn, tn: tally.tn,
    accuracy: m.accuracy, precision: m.precision, recall: m.recall, f1: m.f1,
    selectedRate: m.selectedRate, goldSelectRate: m.goldSelectRate,
    ...usage,
    wallSeconds: Math.round((Date.now() - started) / 1000),
  };
  console.log(JSON.stringify(summary));
  if (domainProfile) {
    // 各轴均值：调权重表就看这几个数——分数按表复算，轴上系统性偏高会在分数里放大。
    const meanOf = (k: string) => {
      const vals = results.flatMap((x) => (x.out?.scoreAxes ? [x.out.scoreAxes[k] ?? 0] : []));
      return vals.length ? +(vals.reduce((s, v) => s + v, 0) / vals.length).toFixed(2) : null;
    };
    console.log(`  axes ${profile}: ${domainProfile.axes.map((a) => `${a.key}=${meanOf(a.key)}`).join(" ")}`);
  }
  // Threshold sweep on the same decision score (selection rule = relevance pass && score >= t).
  const sweep = sweepRows(judgements, sweepRange.from, sweepRange.to, isDomain);
  console.log(sweep.map((s) => `  t=${s.t} acc=${s.acc} P=${s.P} R=${s.R} F1=${s.F1} sel=${s.sel}`).join("\n"));
  // `decision` / `score` 与上面的统计同一口径：专用档看业务分，通用档看 AI 分。写回 selected / score
  // 会让专用档每一条都显示 reject、score 全空（SelectBench 里读起来全是误判）。
  const cases = results.map((x, i) => {
    const j = judgements[i]!.judged;
    return {
      caseId: x.r.caseId,
      title: x.r.material.title,
      stratum: x.r.samplingContext?.samplingStratum ?? null,
      gold: x.r.gold.decision,
      decision: j ? (predicted(j, judgements[i]!.threshold, isDomain) ? "select" : "reject") : null,
      score: j ? decisionScore(j, isDomain) : null,
      itemType: x.out?.itemType ?? null,
      axes: x.out?.scoreAxes ?? null,
      relevance: x.out?.relevance ?? null,
      category: x.out?.category ?? null,
      reason: x.out?.reasonZh ?? null,
      receiptId: x.receiptIds[0] ?? null,
      error: x.error,
    };
  });
  report[model] = { summary, sweep, mistakes, cases };
}
const outDir = path.join(REPO_ROOT, ".data/eval");
mkdirSync(outDir, { recursive: true });
const splitName = safeReportNamePart(values.split!);
const file = path.join(outDir, `selection-${profile === "general" ? "" : `${profile}-`}${splitName}-${sample.length}-${Date.now()}.json`);
const meta = {
  split: values.split, profile, n: sample.length, seed: Number(values.seed),
  // The prompt that produced the scores: the desk's own on a custom profile, the general one otherwise.
  promptVersion: profile === "general" ? SELECTION_PROMPT_VERSION : PROMPT_VERSIONS.domainScore,
  createdAt: new Date().toISOString(),
};
writeFileSync(file, JSON.stringify({ meta, models: report }, null, 2));
console.log(`report: ${file}`);
if (!values["no-import"]) {
  const run = await importSelectBenchRun({ meta, models: report }, values.label ?? `${values.split} ${sample.length} 条 · ${Object.keys(report).join(" / ")}`, "script:eval-selection");
  console.log(`SelectBench run: ${run.id}`);
}
await closeDb();
