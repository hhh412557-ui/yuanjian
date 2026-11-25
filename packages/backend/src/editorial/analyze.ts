// analyzeArticle: the judging and writing steps, each with its own prompt from the industry pack
// (industry/prompts/):
//   1. prefilter: does the material belong to this industry at all (wide recall). Only BLOCK stops an
//      item; UNKNOWN goes on like PASS (a BLOCK given while material is missing counts as UNKNOWN);
//   2. score: two independent scores against the source tier's threshold (industry/selection.ts) decide 精选;
//   3. structure: category, tags, subjects and the current news fact, beside scoring;
//   4. writing, once the structure is in: the Chinese title, summary and reason by the content
//      understanding for selected and near-selected items, by the cheaper title/summary prompts for the rest.
// Material with only a title or a feed summary has its article page fetched before it is judged.
import { z } from "zod";
import { CATEGORY_KEYS } from "@yuanjian/contracts/taxonomy";
import { CATEGORIES } from "@yuanjian/industry/taxonomy";
import { SELECTION } from "@yuanjian/industry/selection";
import {
  averageDomainScore, domainScore as computeDomainScore, isDomainProfile, isScoringProfile, SCORING_PROFILES,
  type DomainScoreCall, type ScoringProfile, type ScoringProfileKey,
} from "@yuanjian/industry/scoring-profiles";
import { sql } from "../db.ts";
import { chatJson, ModelOutputError, type ContentPart } from "../providers/llm.ts";
import { completeReceipt, ProviderRejectedError, ReceiptUnknownError } from "../providers/receipts.ts";
import { collapseWhitespace } from "../lib/text.ts";
import { modelFor, modelSupportsVision } from "./models.ts";
import { buildMaterial, firstImagePart, loadAnalyzeInput, type AnalyzeInputArticle } from "./input.ts";
import { pageFetchable } from "../content/extract.ts";
import { shutdownSignal } from "../jobs/queue.ts";
import {
  buildArticlePrompt, buildLongTweetPrompt, buildShortTweetPrompt, buildTitleOnlyPrompt, finalizeCopy, isShortTweetInput, looksZh, MAX_BODY_CHARS, missingEvidence,
  needsShortTweetTranslation, parseTranslateOutput, PREFILTER_SYSTEM, prefilterUser, translateInputOf, UNDERSTAND_SYSTEM, understandUser,
  type IdentityGuard, type TranslateInput,
} from "./writing.ts";
import { CATEGORY_GUIDE, CATEGORY_TAGS, ENTITIES, ENTITY_TAGS, ITEM_TYPES, normalizeTags, TOPIC_TAGS } from "./vocabulary.ts";
import { promptText, promptVersion } from "./prompts.ts";
import { originalPostCopy } from "../content/posts.ts";
import { INDUSTRY_PROFILES } from "../publication/industry-relevance.ts";

export { buildMaterial, loadAnalyzeInput, type AnalyzeInputArticle };

export const PROMPT_VERSIONS = {
  prefilter: promptVersion("prefilter"),
  score: promptVersion("selection-score"),
  domainScore: promptVersion("score-customs", "score-ransomware", "score-petrochemical"),
  understand: promptVersion("understand"),
  summarize: promptVersion("summarize-article", "summarize-article-empty", "summarize-short-post", "summarize-short-post-quoted", "summarize-long-post", "summarize-long-post-quoted", "summarize-title-only", "identity-context"),
  structure: promptVersion("structure"),
} as const;
/** Every step's prompt, as stored on each judgement. */
export const SELECTION_PROMPT_VERSION = [PROMPT_VERSIONS.prefilter, PROMPT_VERSIONS.score].join("+");
export const ANALYZE_PROMPT_VERSION = Object.values(PROMPT_VERSIONS).join("+");

// Scoring

/** Independent score calls per article; their sum decides, their mean (floored) is shown. */
export const SCORE_CALLS = 2;

/**
 * The thresholds on the mean score, per source tier (industry/selection.ts): selected when
 * score1 + score2 >= 2 × threshold. Tiers without a threshold are not scored for 精选.
 * A domain profile brings its own thresholds (industry/scoring-profiles.ts).
 */
export function tierThreshold(tier: string, profile: ScoringProfileKey = "general"): number | null {
  if (!isDomainProfile(profile)) return SELECTION.thresholds[tier] ?? null;
  return SCORING_PROFILES[profile].thresholds[tier] ?? null;
}

/** Unselected items above this mean are written like selected ones. */
export const UNDERSTAND_FLOOR = SELECTION.understandFloor;

/**
 * Call parameters per score model. The GLM scorer runs at temperature 1 with high reasoning (the model
 * registry adds top_p and thinking) and up to 180 s per call.
 */
const SCORE_CALL: Record<string, { temperature: number; maxTokens: number; timeoutMs: number }> = {
  "glm-5.3-flash-selection": { temperature: 1, maxTokens: 65_536, timeoutMs: 180_000 },
};
const scoreCall = (model: string) => SCORE_CALL[model] ?? { temperature: 0.2, maxTokens: 1024, timeoutMs: 120_000 };

/** The score prompt: the industry's taste (industry/prompts/selection-score.md). */
export const SCORE_SYSTEM = promptText("selection-score");

export const ScoreSchema = z.object({ attentionScore: z.coerce.number().int().min(0).max(100) });

// 专用评分档（定制信源）

/** 档位路由在 scoring-route.ts（那里只依赖行业相关性档，能脱离管线单独被测）。 */
export { scoringProfileOf, RANSOMWARE_TAG } from "./scoring-route.ts";
import { RANSOMWARE_TAG, scoringProfileOf } from "./scoring-route.ts";

/** 专用档的系统提示词（industry/prompts/score-*.md）；通用档为 null，走 selection-score.md。 */
const DOMAIN_SYSTEM: Partial<Record<ScoringProfileKey, string>> = {
  "customs-compliance": promptText("score-customs"),
  "ransomware-monitor": promptText("score-ransomware"),
  petrochemical: promptText("score-petrochemical"),
};

/** 档的系统提示词：专用档用它自己的五轴与权重表，通用档用 selection-score。 */
export function scoreSystemFor(profile: ScoringProfileKey): string {
  return DOMAIN_SYSTEM[profile] ?? SCORE_SYSTEM;
}

const domainSchemas = new Map<ScoringProfileKey, z.ZodTypeAny>();

/**
 * 专用档的输出契约：内容类型、五轴、以及模型自己算出的业务分。
 * 轴与类型按档生成，模型给出档外的类型会在这里被判为无效输出（而不是被静默接受）。
 */
export function domainSchemaFor(profile: ScoringProfile): z.ZodTypeAny {
  let schema = domainSchemas.get(profile.key);
  if (!schema) {
    schema = z.object({
      itemType: z.enum(Object.keys(profile.types) as [string, ...string[]]),
      axes: z.object(Object.fromEntries(profile.axes.map((axis) => [axis.key, z.coerce.number().int().min(0).max(10)]))),
      domainScore: z.coerce.number().int().min(0).max(100),
    });
    domainSchemas.set(profile.key, schema);
  }
  return schema;
}

/** 专用档的两次判断合成为一个业务分（实现在 industry/scoring-profiles.ts，可脱离管线单测）。 */


const SCORE_TIME = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});

/** The score input's time: Beijing time, ISO 8601 with +08:00 (the form the prompt was tuned on). */
export function scoreInputTime(at: Date): string {
  const ms = at.getTime() % 1000;
  return `${SCORE_TIME.format(at).replace(" ", "T")}${ms ? `.${String(ms).padStart(3, "0")}` : ""}+08:00`;
}

/**
 * The score input: no source facts (the prompt forbids guessing them), the publication time, the
 * original title (items are scored before any Chinese copy exists) and the whole body.
 * A domain profile also gets its own question and the closed list of content types, so the model
 * never invents a type the weight table does not have.
 */
export function buildScoreInput(a: AnalyzeInputArticle, domain: ScoringProfile | null = null): string {
  let body: string;
  if (a.xPost) {
    const quoted = a.xPost.quoted?.text ? `\n\n[引用 ${a.xPost.quoted.handle ? `@${a.xPost.quoted.handle}` : "原推文"}]：${a.xPost.quoted.text}` : "";
    body = `${String(a.xPost.text ?? "").trim()}${quoted}`.trim();
  } else {
    body = (a.bodyText ?? a.excerpt ?? "").trim();
  }
  if (!body) body = a.title;
  const at = a.publishedAt;
  const guide = domain
    ? [
      "请按系统规则评估以下单篇材料所代表的事件，只输出 itemType、axes、domainScore。",
      `【本档判据】\n${domain.question}`,
      `【内容类型（只能选其一）】\n${Object.entries(domain.types).map(([key, type]) => `${key}（${type.label}）`).join("、")}`,
      `【五轴】\n${domain.axes.map((axis) => `${axis.key}（${axis.label}）`).join("、")}`,
    ].join("\n\n")
    : "请按系统规则评估以下单篇材料所代表的事件。只输出 attentionScore。";
  return [
    guide,
    `【发布时间（北京时间）】\n${at ? scoreInputTime(at) : "未知（收录时间不代表发布时间）"}`,
    `【标题】\n${a.title.trim()}`,
    `【完整正文】\n${body.length > MAX_BODY_CHARS ? body.slice(0, MAX_BODY_CHARS) : body}`,
  ].join("\n\n");
}

// Step outputs

const PrefilterSchema = z.object({
  label: z.preprocess((v) => String(v ?? "").trim().toUpperCase(), z.enum(["PASS", "BLOCK", "UNKNOWN"])),
  reason: z.string().max(200).catch(""),
});

const FactSchema = z
  .object({
    title: z.string().max(80),
    subject: z.string().max(80).nullable().optional(),
    action: z.string().max(80).nullable().optional(),
    object: z.string().max(160).nullable().optional(),
    occurredAt: z.string().nullable().optional(),
    evidence: z.string().trim().max(600).nullable().catch(null),
    conditions: z.array(z.object({
      // Older reusable receipts may also contain a paraphrase. New extraction only copies evidence.
      text: z.string().trim().min(1).max(200).optional().catch(undefined),
      quote: z.string().trim().min(1).max(400),
    }).nullable().catch(null)).catch([]),
  })
  .nullable()
  .catch(null);

export const StructureSchema = z.object({
  scope: z.enum(["single", "composite", "unknown"]).catch("unknown"),
  category: z.enum(CATEGORY_KEYS).nullable().catch(null),
  tags: z.array(z.string()).max(12).catch([]),
  subjects: z.array(z.string()).max(6).catch([]),
  fact: FactSchema,
});

const UnderstandSchema = z.object({
  itemType: z.enum(ITEM_TYPES),
  authorRole: z.enum(["principal", "observer", "relayer"]).catch("relayer"),
  // The understanding prompt asks for tags; the public ones come from the structure step.
  tags: z.array(z.string()).max(12).catch([]),
  editorialJudgment: z.string().max(400).catch(""),
  titleZh: z.string().trim().min(1).max(200),
  summaryZh: z.string().trim().min(1).max(4000),
});

const SummarizeSchema = z.object({ titleZh: z.string(), summaryZh: z.string(), bodyZh: z.string() });

const ZH_COUNT = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];

/** The structure step owns the public category and tags, as well as grouping evidence (filled from the pack's vocabulary). */
export const STRUCTURE_SYSTEM = promptText("structure", {
  categoryCount: ZH_COUNT[CATEGORIES.length] ?? String(CATEGORIES.length),
  categoryGuide: CATEGORY_GUIDE,
  categoryTags: CATEGORY_TAGS.join("、"),
  topicTags: TOPIC_TAGS.join("、"),
  entityTags: ENTITY_TAGS.join("、"),
  entities: Object.entries(ENTITIES).map(([id, e]) => `${id}（${e.aliases.slice(0, 3).join("/")}）`).join("，"),
});

/** Keep only quotes present both in the original material and in the text the structure model saw. */
export function normalizeStructure(data: z.infer<typeof StructureSchema>, a: AnalyzeInputArticle) {
  const visible = collapseWhitespace(buildMaterial(a));
  const originals = (a.xPost
    ? [String(a.xPost.text ?? a.title), String(a.xPost.quoted?.text ?? "")]
    : [a.bodyText ?? a.excerpt ?? ""]).map(collapseWhitespace);
  // A title is not the unseen contents of a video/article, regardless of the model's confidence.
  const scope = originals.some(Boolean) ? data.scope : "unknown";
  const grounded = (quote: string | null | undefined) => {
    const text = collapseWhitespace(quote ?? "");
    return text && visible.includes(text) && originals.some((original) => original.includes(text)) ? text : null;
  };
  const fact = !originals.some(Boolean) || scope === "composite" || !data.fact ? null : {
    ...data.fact,
    evidence: grounded(data.fact.evidence),
    conditions: data.fact.conditions.flatMap((c) => {
      if (!c) return [];
      const quote = grounded(c.quote);
      return quote ? [{ text: c.text ?? quote, quote }] : [];
    }).slice(0, 4),
  };
  return {
    category: data.category, tags: normalizeTags(data.tags),
    subjects: [...new Set(data.subjects.map((s) => s.trim().toLowerCase()).filter((s) => s in ENTITIES))],
    scope, fact,
  };
}

export interface AnalysisRun {
  prefilter: { label: "PASS" | "BLOCK" | "UNKNOWN"; reason: string; model: string; receiptId: number; reused: boolean };
  /**
   * The independent score calls and the tier threshold they are held against; absent when the material
   * is not scored. `refused`: the model's content filter declined it, so it is not selected.
   */
  scores: {
    model: string; profile: ScoringProfileKey; threshold: number; values: number[]; receiptIds: number[]; reused: boolean; refused?: boolean;
    /** 专用档的合成结果：内容类型、均值五轴与复算业务分（通用档没有这一项）。 */
    domainScore?: {
      profile: ScoringProfileKey; itemType: string; axes: Record<string, number>; score: number;
      /** 两次模型自算分的均值，只用于和 score 对比，发现算术偏差。 */
      reported: number; calls: DomainScoreCall[];
    };
  } | null;
  /** The reader-facing copy: `understand` (selected, near-selected), `summarize`, `verbatim` (a Chinese short post), `none`. */
  writing: {
    kind: "understand" | "summarize" | "verbatim" | "none";
    model: string | null;
    titleZh: string;
    summaryZh: string;
    reasonZh: string | null;
    itemType?: string;
    authorRole?: string;
    identityGuard?: IdentityGuard;
    receiptIds: number[];
    reused: boolean;
  } | null;
  structure: (ReturnType<typeof normalizeStructure> & { model: string; receiptId: number; reused: boolean }) | null;
}

const isContentFilter = (error: unknown) => error instanceof ProviderRejectedError && !error.retryable && /contentFilter|"1301"/.test(error.message);

/** Only a title or a feed summary, and a page to fetch: the article is judged on the page. */
export function waitsForPage(a: AnalyzeInputArticle): boolean {
  return a.bodyStatus === "pending" && !a.bodyText && !a.xPost && pageFetchable(a.url, a.source.kind);
}

type StepOpts = { attemptTag?: string; scoreModel?: string };
type ReceiptObserver = (receiptId: number) => void;
export class AnalysisInterruptedError extends Error {}

const observableReceiptId = (error: unknown): number | null =>
  error instanceof ModelOutputError || error instanceof ReceiptUnknownError ? error.receiptId : null;

function checkAnalysisRunning() {
  if (shutdownSignal.signal.aborted) throw new AnalysisInterruptedError("worker shutting down between analysis stages");
}

const subjectOf = (a: AnalyzeInputArticle) => `article:${a.id}@${a.revision}`;
const tagged = (attemptTag: string | undefined, step: string) => [attemptTag, step].filter(Boolean).join(":") || undefined;

async function runPrefilter(a: AnalyzeInputArticle, opts: StepOpts): Promise<AnalysisRun["prefilter"]> {
  const model = await modelFor("prefilter");
  checkAnalysisRunning();
  const res = await chatJson({
    model,
    purpose: "prefilter_article",
    subject: subjectOf(a),
    promptVersion: PROMPT_VERSIONS.prefilter,
    system: PREFILTER_SYSTEM,
    user: prefilterUser(a),
    schema: PrefilterSchema,
    temperature: 0,
    maxTokens: 512,
    attemptTag: opts.attemptTag,
  });
  // A BLOCK without material to back it counts as UNKNOWN (which goes on).
  const label = res.data.label === "BLOCK" && missingEvidence(a) ? "UNKNOWN" : res.data.label;
  return { label, reason: res.data.reason, model: res.model, receiptId: res.receiptId, reused: res.reused };
}

/** The production prefilter step, exposed separately so SelectBench can preserve partial receipt evidence. */
export async function runSelectionPrefilter(
  a: AnalyzeInputArticle,
  opts: StepOpts = {},
  onReceipt?: ReceiptObserver,
): Promise<AnalysisRun["prefilter"]> {
  try {
    const result = await runPrefilter(a, opts);
    onReceipt?.(result.receiptId);
    return result;
  } catch (error) {
    const receiptId = observableReceiptId(error);
    if (receiptId !== null) onReceipt?.(receiptId);
    throw error;
  }
}

async function runScores(
  a: AnalyzeInputArticle,
  profile: ScoringProfileKey,
  threshold: number,
  opts: StepOpts,
  onReceipt?: ReceiptObserver,
): Promise<NonNullable<AnalysisRun["scores"]>> {
  const model = opts.scoreModel ?? (await modelFor("score"));
  const call = scoreCall(model);
  const domain = isDomainProfile(profile) ? SCORING_PROFILES[profile] : null;
  const system = scoreSystemFor(profile);
  const schema = domain ? domainSchemaFor(domain) : ScoreSchema;
  const input = buildScoreInput(a, domain);
  const values: number[] = [];
  const receiptIds: number[] = [];
  const domainCalls: DomainScoreCall[] = [];
  let reused = true;
  // One after the other: the second call reuses the provider's cached prompt.
  for (let i = 0; i < SCORE_CALLS; i++) {
    checkAnalysisRunning();
    try {
      const res = await chatJson({
        model, purpose: "score_article", subject: subjectOf(a), promptVersion: domain ? PROMPT_VERSIONS.domainScore : PROMPT_VERSIONS.score, system, user: input,
        schema, temperature: call.temperature, maxTokens: call.maxTokens, timeoutMs: call.timeoutMs,
        // Each call is its own paid request; an explicit re-evaluation gets new ones.
        attemptTag: tagged(opts.attemptTag, `score-${i + 1}`),
      });
      onReceipt?.(res.receiptId);
      if (domain) {
        const data = res.data as { itemType: string; axes: Record<string, number>; domainScore: number };
        // 模型自己算的和只留作诊断：这里按权重表复算，算错的是它，落库与排序认复算值。
        const recomputed = computeDomainScore(domain, data.itemType, data.axes);
        domainCalls.push({ itemType: data.itemType, axes: data.axes, reported: data.domainScore, recomputed });
        values.push(recomputed);
      } else {
        values.push((res.data as { attentionScore: number }).attentionScore);
      }
      receiptIds.push(res.receiptId);
      reused &&= res.reused;
    } catch (error) {
      const receiptId = observableReceiptId(error);
      if (receiptId !== null) onReceipt?.(receiptId);
      // The model's content filter declines the material (Zhipu 1301): not scored, so not selected.
      if (isContentFilter(error)) return { model, profile, threshold, values, receiptIds, reused: false, refused: true };
      throw error;
    }
  }
  if (!domain) return { model, profile, threshold, values, receiptIds, reused };
  // 只有两次都成功才合成分项；一次缺分就只留 score，不凭空造五轴。
  const averaged = domainCalls.length === SCORE_CALLS ? averageDomainScore(domain, domainCalls) : null;
  return {
    model, profile, threshold, values, receiptIds, reused,
    ...(averaged ? { domainScore: { profile, itemType: averaged.itemType, axes: averaged.axes, score: averaged.score, reported: averaged.reported, calls: domainCalls } } : {}),
  };
}

/**
 * The score step for an explicit profile: the evaluation scripts score a gold row as if it had come
 * from that desk, where there is no source id to route on. Production goes through
 * `runSelectionScores`, which routes first (scoring-route.ts).
 */
export async function runProfileScores(
  a: AnalyzeInputArticle,
  profile: ScoringProfileKey,
  opts: StepOpts = {},
  onReceipt?: ReceiptObserver,
): Promise<AnalysisRun["scores"]> {
  const threshold = tierThreshold(a.source.tier, profile);
  return threshold === null ? null : runScores(a, profile, threshold, opts, onReceipt);
}

/** The production score step; its threshold stays case-specific even when an evaluator shares model output. */
export async function runSelectionScores(
  a: AnalyzeInputArticle,
  opts: StepOpts = {},
  onReceipt?: ReceiptObserver,
): Promise<AnalysisRun["scores"]> {
  // 路由要看标题：混合源（BBC、发改委、WTO 新闻室）不得凭信源 id 整源套专用口径。
  const profile = scoringProfileOf({ title: a.title, excerpt: a.excerpt, source: { id: a.source.id, tags: a.source.tags } });
  return runProfileScores(a, profile, opts, onReceipt);
}

export async function runStructure(a: AnalyzeInputArticle, opts: StepOpts = {}): Promise<NonNullable<AnalysisRun["structure"]>> {
  const model = await modelFor("structure");
  checkAnalysisRunning();
  const res = await chatJson({
    model,
    purpose: "structure_article",
    subject: subjectOf(a),
    promptVersion: PROMPT_VERSIONS.structure,
    system: STRUCTURE_SYSTEM,
    user: buildMaterial(a),
    schema: StructureSchema,
    temperature: 0.2,
    maxTokens: 1200,
    attemptTag: tagged(opts.attemptTag, "structure"),
  });
  return { ...normalizeStructure(res.data, a), model: res.model, receiptId: res.receiptId, reused: res.reused };
}

/** Content understanding grounded in the original; null on a content-filter refusal. */
export async function runUnderstand(a: AnalyzeInputArticle, opts: StepOpts = {}): Promise<AnalysisRun["writing"]> {
  const model = await modelFor("understand");
  const text = understandUser(a);
  const call = (image: ContentPart | null) => {
    checkAnalysisRunning();
    return chatJson({
      model, purpose: "understand_article", subject: subjectOf(a), promptVersion: PROMPT_VERSIONS.understand, system: UNDERSTAND_SYSTEM,
      user: image ? [{ type: "text", text }, image] : text, schema: UnderstandSchema, temperature: 0.2, maxTokens: 16_384,
      timeoutMs: 180_000, attemptTag: tagged(opts.attemptTag, "understand"),
    });
  };
  // Image input is opt-in: an unspecified capability must not become a paid provider probe.
  const image = modelSupportsVision(model) ? await firstImagePart(a) : null;
  let res: Awaited<ReturnType<typeof call>>;
  try {
    res = await call(image);
  } catch (error) {
    if (isContentFilter(error)) return null;
    // The model refused the image (download, format): the text is written without it.
    if (!image || !(error instanceof ProviderRejectedError) || error.retryable) throw error;
    try {
      res = await call(null);
    } catch (retryError) {
      if (isContentFilter(retryError)) return null;
      throw retryError;
    }
  }
  const d = res.data;
  const copy = finalizeCopy(translateInputOf(a), { titleZh: d.titleZh, summaryZh: d.summaryZh });
  return {
    kind: "understand", model: res.model, titleZh: copy.titleZh, summaryZh: copy.summaryZh, reasonZh: d.editorialJudgment.trim() || null,
    itemType: d.itemType, authorRole: d.authorRole, identityGuard: copy.identityGuard, receiptIds: [res.receiptId], reused: res.reused,
  };
}

/** The title/summary prompts (articles, long and short posts). */
async function runSummarize(a: AnalyzeInputArticle, opts: StepOpts): Promise<NonNullable<AnalysisRun["writing"]>> {
  const t = translateInputOf(a);
  const isX = t.sourceKind === "x_search";
  const short = isShortTweetInput(t);
  const main = collapseWhitespace(t.mainText || t.title);
  const plain = { reasonZh: null, receiptIds: [] as number[], reused: true };
  // A short post already in Chinese is its own copy, and too little text is not written up from a title.
  if (short && !needsShortTweetTranslation(main)) return { kind: "verbatim", model: null, titleZh: main, summaryZh: main, ...plain };
  // A listing that carries a title and nothing else (a customs notice whose link is the PDF): a Chinese
  // title is its own copy; a foreign one is translated, title only. Writing a summary from the title is
  // what summarize-article-empty forbids, so the summary is the translated title itself.
  if (!short && t.text.trim().length < 20) {
    const titleOnly = collapseWhitespace(t.title);
    if (!titleOnly) return { kind: "none", model: null, titleZh: "", summaryZh: "", ...plain };
    if (looksZh(titleOnly)) return { kind: "verbatim", model: null, titleZh: titleOnly, summaryZh: titleOnly, ...plain };
    return runTitleOnly(a, t, opts);
  }
  const model = await modelFor("summarize");
  checkAnalysisRunning();
  const res = await chatJson({
    model,
    purpose: "summarize_article",
    subject: subjectOf(a),
    promptVersion: PROMPT_VERSIONS.summarize,
    system: "",
    user: short ? buildShortTweetPrompt(t) : isX ? buildLongTweetPrompt(t) : buildArticlePrompt(t),
    schema: SummarizeSchema,
    json: false,
    parse: parseTranslateOutput,
    temperature: 0.2,
    maxTokens: 2048,
    attemptTag: tagged(opts.attemptTag, "summarize"),
  });
  const p = res.data;
  const draft = short
    ? { titleZh: p.titleZh || (looksZh(main) ? main : ""), summaryZh: p.bodyZh || p.summaryZh }
    : isX
      ? { titleZh: p.titleZh, summaryZh: p.summaryZh || p.bodyZh }
      : { titleZh: p.titleZh || (looksZh(t.title) ? t.title : ""), summaryZh: p.summaryZh };
  const copy = finalizeCopy(t, draft);
  return { kind: "summarize", model: res.model, titleZh: copy.titleZh, summaryZh: copy.summaryZh, reasonZh: null, identityGuard: copy.identityGuard, receiptIds: [res.receiptId], reused: res.reused };
}

/**
 * The title-only route: one call that translates the title, no summary of its own. The translated title
 * becomes the summary, so the reader-facing gate accepts it without the pack ever inventing body text.
 * A model that answers with nothing (or with the original language) leaves the article unwritten.
 */
async function runTitleOnly(a: AnalyzeInputArticle, t: TranslateInput, opts: StepOpts): Promise<NonNullable<AnalysisRun["writing"]>> {
  const model = await modelFor("summarize");
  checkAnalysisRunning();
  const res = await chatJson({
    model,
    purpose: "summarize_article",
    subject: subjectOf(a),
    promptVersion: PROMPT_VERSIONS.summarize,
    system: "",
    user: buildTitleOnlyPrompt(t),
    schema: SummarizeSchema,
    json: false,
    parse: parseTranslateOutput,
    temperature: 0.2,
    maxTokens: 512,
    attemptTag: tagged(opts.attemptTag, "summarize"),
  });
  const translated = collapseWhitespace(res.data.titleZh ?? "");
  const copy = translated && looksZh(translated) ? finalizeCopy(t, { titleZh: translated, summaryZh: translated }) : null;
  if (!copy?.titleZh) {
    return { kind: "none", model: res.model, titleZh: "", summaryZh: "", reasonZh: null, identityGuard: copy?.identityGuard, receiptIds: [res.receiptId], reused: res.reused };
  }
  return { kind: "verbatim", model: res.model, titleZh: copy.titleZh, summaryZh: copy.summaryZh || copy.titleZh, reasonZh: null, identityGuard: copy.identityGuard, receiptIds: [res.receiptId], reused: res.reused };
}

/** 判据用的那个和：专用档把复算业务分按「两次」折算，让门槛比较只有一套写法。 */
function decidedSum(scores: NonNullable<AnalysisRun["scores"]>): number | null {
  if (scores.refused) return null;
  if (scores.domainScore) return scores.domainScore.score * SCORE_CALLS;
  return scores.values.length === SCORE_CALLS ? scores.values.reduce((total, v) => total + v, 0) : null;
}

/** Runs the steps on the material as it is (or reuses their receipts) without writing business results. */
export async function runAnalysis(a: AnalyzeInputArticle, opts: StepOpts = {}): Promise<AnalysisRun> {
  checkAnalysisRunning();
  const prefilter = await runSelectionPrefilter(a, opts);
  // UNKNOWN is let through (its material is as complete as it will get); BLOCK stops here.
  if (prefilter.label === "BLOCK") return { prefilter, scores: null, writing: null, structure: null };
  // The structure step needs nothing from the scores: it runs beside them.
  const structure = runStructure(a, opts).then((value) => ({ value }), (error: unknown) => ({ error }));
  try {
    const scores = await runSelectionScores(a, opts);
    const sum = scores ? decidedSum(scores) : null;
    const near = sum !== null && (sum >= scores!.threshold * SCORE_CALLS || sum > UNDERSTAND_FLOOR * SCORE_CALLS);
    const s = await structure;
    if ("error" in s) throw s.error;
    const original = originalPostCopy(a.xPost, a.url);
    const writing: NonNullable<AnalysisRun["writing"]> = original
      ? { kind: "verbatim", model: null, titleZh: original.title, summaryZh: original.summary ?? "", reasonZh: null, receiptIds: [], reused: true }
      : (near ? await runUnderstand(a, opts) : null) ?? (await runSummarize(a, opts));
    return { prefilter, scores, writing, structure: s.value };
  } finally {
    // A score/writing error or deploy must not let the job finish while a paid structure request
    // still owns a response. It settles and stores its receipt before shutdown can close the DB.
    await structure;
  }
}

/** One judgement from the steps: the selection rule, the reader-facing copy and the structure. */
export function normalizeAnalysis(run: AnalysisRun) {
  const label = run.prefilter.label;
  const titleZh = collapseWhitespace(run.writing?.titleZh ?? "");
  const summaryZh = (run.writing?.summaryZh ?? "").trim();
  // Original posts can consist entirely of media. Model-written copy still needs a title and summary.
  const relevance = label === "BLOCK" ? "block" : run.writing && (!titleZh || (!summaryZh && run.writing.kind !== "verbatim")) ? "unknown" : "pass";
  // Selected when the two scores add up to twice the tier threshold; the mean, floored, is the score
  // shown (it never decides a half point on its own).
  //
  // A custom desk writes its business score and nothing else: `score`/`selected` stay null and false,
  // because they are the whole site's seats — 首页精选、AI 日报、精选 RSS 都按 selected 取稿，
  // 一条关务公告按 88 分坐进首页精选，对读 AI 的人就是噪声。定制主题自己的板子按
  // `listedCondition + domain_score` 取数（publication/topics.ts），不依赖这里的 selected。
  const values = run.scores && !run.scores.refused ? run.scores.values : null;
  const domain = run.scores?.domainScore ?? null;
  const sum = run.scores && !domain ? decidedSum(run.scores) : null;
  const threshold = run.scores?.threshold ?? null;
  const score = sum === null ? null : Math.floor(sum / SCORE_CALLS);
  const selected = relevance === "pass" && sum !== null && threshold !== null && sum >= threshold * SCORE_CALLS;
  const subjects = run.structure?.subjects ?? [];
  const tags = [...(run.structure?.tags ?? [])];
  for (const s of subjects) {
    const display = ENTITIES[s]?.displayTag;
    if (display && !tags.includes(display)) tags.push(display);
  }
  // 勒索档跑过专用提示词，说明路由已按标题/摘要判过这一条是勒索口径；模型在结构步漏打标签时，
  // 它既没有全站精选的座位（上面 selected 恒 false），又进不去勒索板块——直接掉黑洞。所以在
  // 分析结果里补上标签：板块靠标签取数（topics.json 的 listed 主题），发布投影顺着带出去。
  // 只对本档生效：同源的普通漏洞/系统更新文章路由到通用档，不会被标成勒索。
  if (run.scores?.profile === "ransomware-monitor" && relevance === "pass" && !tags.includes(RANSOMWARE_TAG)) {
    tags.push(RANSOMWARE_TAG);
  }
  return {
    relevance,
    selected,
    score,
    scores: values,
    scoreModel: run.scores?.model ?? null,
    scoreRefused: run.scores?.refused ?? false,
    threshold,
    /** 专用档：档名、内容类型、均值五轴与复算业务分；通用档三项都是 null。 */
    scoreProfile: run.scores?.profile ?? "general",
    itemType: domain?.itemType ?? null,
    scoreAxes: domain?.axes ?? null,
    domainScore: domain?.score ?? null,
    category: run.structure?.category ?? null,
    tags,
    subjects,
    titleZh,
    summaryZh,
    reasonZh: run.writing?.reasonZh ?? null,
    scope: run.structure?.scope ?? "unknown",
    fact: run.structure?.fact ?? null,
  };
}

export interface AnalyzeResult {
  analysisId: number | null;
  stale: boolean;
  /** The article page is to be fetched first; nothing was committed. */
  needsBody?: boolean;
  output: ReturnType<typeof normalizeAnalysis> | null;
  receiptIds: number[];
  reused: boolean;
}

/**
 * Analyses the current revision and commits the judgement. A result computed for an older revision
 * is kept for traceability but never overwrites a newer input (stale = true).
 */
export async function analyzeArticle(articleId: string, opts: StepOpts = {}): Promise<AnalyzeResult | null> {
  const input = await loadAnalyzeInput(articleId);
  if (!input) return null;
  // Its page first; extraction queues the analysis again (normally the queue already routed it there).
  if (waitsForPage(input)) return { analysisId: null, stale: false, needsBody: true, output: null, receiptIds: [], reused: true };
  const run = await runAnalysis(input, opts);
  const out = normalizeAnalysis(run);
  const receiptIds = [
    run.prefilter.receiptId, ...(run.scores?.receiptIds ?? []), ...(run.writing?.receiptIds ?? []), ...(run.structure ? [run.structure.receiptId] : []),
  ];
  const w = run.writing;
  const detail = {
    prefilter: { label: run.prefilter.label, reason: run.prefilter.reason },
    scores: out.scores, scoreModel: out.scoreModel, threshold: out.threshold, ...(out.scoreRefused ? { scoreRefused: true } : {}),
    ...(w ? { writer: w.kind, writerModel: w.model, itemType: w.itemType ?? null, authorRole: w.authorRole ?? null } : {}),
    ...(w?.identityGuard?.outcome === "fallback" ? { identityGuard: w.identityGuard } : {}),
    // 专用档的两次原始判断留在 output 里：内容类型、两次五轴、模型自算分与复算分。
    // 复算分与自算分不一致不阻断（轴本身可用），但记录下来，便于校准提示词或发现模型在算错。
    ...(run.scores?.domainScore ? { domainScoring: run.scores.domainScore } : {}),
    scope: out.scope, fact: out.fact,
  };
  const committed = await sql.begin(async (tx) => {
    const [current] = await tx<{ revision: number }[]>`SELECT revision FROM articles WHERE id = ${articleId} FOR UPDATE`;
    const stale = !current || current.revision !== input.revision;
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, receipt_ids, relevance, category, tags,
        subjects, title_zh, summary_zh, reason_zh, score, selected, score_profile, score_axes, domain_score, output)
      VALUES (${articleId}, ${input.revision}, 'model', ${w?.model ?? run.prefilter.model}, ${ANALYZE_PROMPT_VERSION}, ${receiptIds},
        ${out.relevance}, ${out.category}, ${out.tags}, ${out.subjects}, ${out.titleZh}, ${out.summaryZh}, ${out.reasonZh},
        ${out.score}, ${out.selected}, ${out.domainScore === null ? null : out.scoreProfile},
        ${out.scoreAxes === null ? null : tx.json(out.scoreAxes as never)}, ${out.domainScore}, ${tx.json(detail as never)})
      RETURNING id`;
    for (const id of receiptIds) await completeReceipt(tx, id);
    if (!stale) {
      await tx`UPDATE articles SET processing_state = ${out.relevance === "block" ? "blocked" : "analyzed"}, processing_error = NULL WHERE id = ${articleId}`;
    }
    return { analysisId: row!.id, stale };
  });
  const reused = run.prefilter.reused && (run.scores?.reused ?? true) && (w?.reused ?? true) && (run.structure?.reused ?? true);
  return { analysisId: committed.analysisId, stale: committed.stale, output: out, receiptIds, reused };
}
