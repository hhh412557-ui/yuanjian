// 行业监控的结构化抽取（PRD §4.3）：把一条已发布的勒索/关税材料，按 industry/monitors.ts 的闭集维度
// 与指标整理成一行 monitor_facts。看板（publication/monitors.ts）只读这张表，页面本身不调模型。
//
// 四道护栏，缺一条看板就会开始编故事：
//   1) 路由再过一遍 scoringProfileOf：混合源里跑通用档的条目不抽——一条普通补丁公告变成「勒索事件」，
//      看板上就多了一次没发生的攻击。显式指定域名的回填脚本也走这一关，口径只有一份。
//   2) 维度必须在白名单里（Zod 的 enum，档外取值直接判为无效输出，回执退回可重试），
//      不在白名单里的记录永远挂不上卡片，只会在明细里孤零零地出现。
//   3) 清洗只做减法：国家码不合形状的丢、数值超区间或不是数字的丢、日期不成立的丢；
//      任何一项都不补默认值。缺失就是 null / []，这是零幻觉约定在代码里的样子。
//   4) evidenceQuotes 逐句回原文核对：模型转述、翻译或自造的句子一律丢掉，读者点开依据时看到的是原文。
//
// 付费调用照旧走 chatJson + providers/receipts.ts（MODEL_CALLS_ENABLED 与预算熔断），落库成功后才
// completeReceipt；中途失败时回执保持「已收到」，重试复用同一份答案，不重复花钱。
import { z } from "zod";
import {
  dimensionLabel, isMonitorEntityType, MONITORS, type Monitor, type MonitorEntityType, type MonitorKey,
} from "@yuanjian/industry/monitors";
import { isIsoCountryCode } from "@yuanjian/contracts/site";
import { sql, type Db } from "../db.ts";
import { collapseWhitespace, truncate } from "../lib/text.ts";
import { chatJson } from "../providers/llm.ts";
import { completeReceipt } from "../providers/receipts.ts";
import { modelFor } from "./models.ts";
import { promptText, promptVersion } from "./prompts.ts";
import { loadAnalyzeInput, type AnalyzeInputArticle } from "./input.ts";
import { scoringProfileOf, type RouteArticle } from "./scoring-route.ts";
import { MAX_BODY_CHARS } from "./writing.ts";
import { enqueue, QUEUES } from "../jobs/queue.ts";

/** 评分档 → 监控域：监控域只认这一档的条目（关务/勒索各一档，其余档没有监控）。 */
const PROFILE_MONITOR: Partial<Record<string, MonitorKey>> = {
  "ransomware-monitor": "ransomware",
  "customs-compliance": "customs",
};

/** 这篇材料属于哪个监控域；通用档、石化档与混合源里的非相关条目都返回 null。 */
export function monitorFor(article: RouteArticle): MonitorKey | null {
  return PROFILE_MONITOR[scoringProfileOf(article)] ?? null;
}

/** 抽取提示词（industry/prompts/extract-monitor-*.md）与它们的版本哈希，随行落库便于校准。 */
export const MONITOR_PROMPTS: Readonly<Record<MonitorKey, string>> = {
  ransomware: promptText(MONITORS.ransomware.prompt),
  customs: promptText(MONITORS.customs.prompt),
};

export const MONITOR_PROMPT_VERSIONS: Readonly<Record<MonitorKey, string>> = {
  ransomware: promptVersion(MONITORS.ransomware.prompt),
  customs: promptVersion(MONITORS.customs.prompt),
};

/**
 * 模型输出契约：维度按档生成 enum（档外取值是无效输出，不是「默认归到第一类」）；
 * 其余字段一律宽松收进来，再由下面按条清洗——一条坏实体不该让整次抽取白花钱。
 */
const schemas = new Map<MonitorKey, z.ZodTypeAny>();

export function monitorSchemaFor(monitor: Monitor): z.ZodTypeAny {
  let schema = schemas.get(monitor.key);
  if (!schema) {
    schema = z.object({
      dimensionType: z.enum(monitor.dimensions.map((dimension) => dimension.key) as [string, ...string[]]),
      occurredOn: z.unknown().optional(),
      countryCodes: z.array(z.unknown()).catch([]),
      keywords: z.array(z.unknown()).catch([]),
      metrics: z.record(z.string(), z.unknown()).catch({}),
      entities: z.array(z.unknown()).catch([]),
      evidenceQuotes: z.array(z.unknown()).catch([]),
    });
    schemas.set(monitor.key, schema);
  }
  return schema;
}

/** 落库的形状：一篇文章一行。 */
export interface MonitorFactDraft {
  dimensionType: string;
  occurredOn: string | null;
  countryCodes: string[];
  keywords: string[];
  /** 只留原文写明且落在合法区间的数值；没有数值时为 {}（键缺席与写 null 同义）。 */
  metrics: Record<string, number>;
  entities: Array<{ name: string; type: MonitorEntityType; slug: string }>;
  evidenceQuotes: string[];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** 主体 slug：允许中日韩等文种（原文里的机构名常常没有通行英文写法），不接受空白与标点。 */
const ENTITY_SLUG = /^[\p{L}\p{N}][\p{L}\p{N}-]{0,63}$/u;
const MAX_COUNTRIES = 5;
const MAX_KEYWORDS = 8;
const MAX_ENTITIES = 8;
const MAX_QUOTES = 4;
const MAX_QUOTE_CHARS = 400;

/** 合法的日历日：`2026-02-30` 这种能被 Date 顺延到下个月的日子不成立，按没写处理。 */
export function cleanDate(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  if (!ISO_DATE.test(text)) return null;
  const at = new Date(`${text}T00:00:00Z`);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== text ? null : text;
}

/** 数字或可转成数字的字符串；其余（含 "" 与布尔）按没写处理。 */
function numeric(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value.trim());
  return null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** 只在 ASCII 范围内的名字（LockBit、CVE-2025-1234）：这类名字可以逐字回原文核对。 */
function isAscii(text: string): boolean {
  return /^[\x20-\x7E]+$/.test(text);
}

/** 比对用的形状：忽略大小写、空白与连字符，「CVE-2025-1234」与「cve 2025 1234」算同一个。 */
function flatten(text: string): string {
  return text.toLowerCase().replace(/[\s\-_/]+/g, "");
}

function slugify(name: string): string | null {
  const derived = name.normalize("NFKC").trim().toLowerCase().replace(/[\s_/、，,]+/g, "-");
  return ENTITY_SLUG.test(derived) ? derived : null;
}

/**
 * 清洗一次模型输出。`material` 是模型看到的那段原文（标题+正文），
 * evidenceQuotes 只有逐字出现在其中的才留下——依据必须是原文，不是模型的复述。
 */
export function cleanMonitorFacts(monitor: Monitor, raw: unknown, material: string): MonitorFactDraft {
  const data = raw as Record<string, unknown>;
  const dimensionType = String(data.dimensionType ?? "");
  if (!monitor.dimensions.some((dimension) => dimension.key === dimensionType)) {
    throw new Error(`${monitor.key}: 维度 ${dimensionType} 不在白名单里（${dimensionLabel(monitor, dimensionType)}）`);
  }

  const original = collapseWhitespace(material);
  const flatOriginal = flatten(original);

  // 依据先判，其余字段再拿它的结论做减法：一条材料里最容易被编出来的是数字，而数字正是看板上
  // 读者最当真的一项。
  const provided = [...new Set(strings(data.evidenceQuotes).map(collapseWhitespace).filter(Boolean))];
  const evidenceQuotes = provided
    .filter((quote) => quote.length <= MAX_QUOTE_CHARS && original.includes(quote))
    .slice(0, MAX_QUOTES);
  // 给了依据却一条都对不上原文：这不是「没找到出处」，是模型自己在编依据。此时它给的金额、国家、
  // 主体与日期同样没有出处，一并清空——只清 metrics 会留下一条「有国家、有主体、无依据」的记录，
  // 比空记录更容易被当成事实。
  const invented = provided.length > 0 && evidenceQuotes.length === 0;

  const countries = invented ? [] : [...new Set(
    strings(data.countryCodes).map((code) => code.trim().toUpperCase()).filter(isIsoCountryCode),
  )].slice(0, MAX_COUNTRIES);

  const keywords = [...new Set(strings(data.keywords).map(collapseWhitespace).filter((word) => word.length >= 2 && word.length <= 40))]
    .slice(0, MAX_KEYWORDS);

  // 量化值三道关：原文写了数字、有一条落到原文上的依据、那段依据里真的出现了数字。
  // 「赎金尚未披露」「未公布税率」这类材料，模型最容易按同类事件的常见水平补一个数；没有依据里的
  // 数字撑着，这个数就不该进库。
  const evidenceText = evidenceQuotes.length ? evidenceQuotes.join("\n") : original;
  const keepsMetrics = evidenceQuotes.length > 0 && /\d/.test(evidenceText);

  const rawMetrics = (data.metrics && typeof data.metrics === "object" && !Array.isArray(data.metrics) ? data.metrics : {}) as Record<string, unknown>;
  const metrics: Record<string, number> = {};
  if (keepsMetrics) {
    for (const metric of monitor.metrics) {
      const value = numeric(rawMetrics[metric.key]);
      // 区间外、非数字、缺失：一律不写。宁可曲线上少一个点，也不要一个推算或抄错的数字。
      if (value !== null && value >= metric.min && value <= metric.max) metrics[metric.key] = value;
    }
  }

  const seen = new Set<string>();
  const entities: MonitorFactDraft["entities"] = [];
  for (const item of invented ? [] : Array.isArray(data.entities) ? data.entities : []) {
    if (!item || typeof item !== "object") continue;
    const entity = item as Record<string, unknown>;
    const name = collapseWhitespace(typeof entity.name === "string" ? entity.name : "").slice(0, 80);
    const type = typeof entity.type === "string" ? entity.type.trim() : "";
    if (!name || !isMonitorEntityType(type)) continue;
    const given = typeof entity.slug === "string" ? collapseWhitespace(entity.slug).toLowerCase() : "";
    const slug = ENTITY_SLUG.test(given) ? given : slugify(name);
    if (!slug || seen.has(slug)) continue;
    // 纯 ASCII 的实体名还要在原文里出现过：跨语种材料里模型最容易「顺手」补一个它认识的组织名
    // （LockBit、某个 CVE），而读者会照着这个名字去查。非 ASCII 的实体不走这一步——英文原文抽出的
    // 中文机构名逐字对不上原文，那是翻译而不是编造，由上面的依据门禁兜底。
    if (isAscii(name) && !flatOriginal.includes(flatten(name)) && !flatOriginal.includes(flatten(slug))) continue;
    seen.add(slug);
    entities.push({ name, type, slug });
    if (entities.length >= MAX_ENTITIES) break;
  }

  return {
    dimensionType,
    occurredOn: invented ? null : cleanDate(data.occurredOn),
    countryCodes: countries,
    keywords,
    metrics,
    entities,
    evidenceQuotes,
  };
}

/** 抽取输入：标题、发布时间（北京时间）与正文。不给信源名与分级，模型没有可借的身份线索。 */
const MONITOR_TIME = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
});

export function monitorInput(a: AnalyzeInputArticle): string {
  const body = (a.xPost ? String(a.xPost.text ?? "") : (a.bodyText ?? a.excerpt ?? "")).trim() || a.title;
  const clipped = body.length > MAX_BODY_CHARS ? `${body.slice(0, MAX_BODY_CHARS)}\n【原文超过 ${MAX_BODY_CHARS} 字符，后文未提供】` : body;
  return [
    "请按系统规则抽取以下单篇材料的结构化字段，只输出 JSON。",
    `【发布时间（北京时间）】\n${a.publishedAt ? `${MONITOR_TIME.format(a.publishedAt).replace(" ", "T")}+08:00` : "未知"}`,
    `【标题】\n${collapseWhitespace(a.title)}`,
    `【正文】\n${clipped}`,
  ].join("\n\n");
}

export interface MonitorExtraction {
  articleId: string;
  monitor: MonitorKey;
  facts: MonitorFactDraft;
  model: string;
  promptVersion: string;
  receiptId: number;
  reused: boolean;
}

export interface ExtractOptions {
  /** 只抽这一个域；文章实际路由到别的域（或通用档）时不抽，写错域名的回填不会污染另一个看板。 */
  monitor?: MonitorKey;
  /** 显式重抽（换提示词后）：新的一次付费请求；同一个 tag 重试仍复用同一份答案。 */
  attemptTag?: string;
  /** 调用方已经读过的材料；不给就按 id 现读。 */
  input?: AnalyzeInputArticle;
}

/**
 * 抽一条并落库。不是本域的文章返回 null（不花一次调用）；落库与回执结账在同一个事务里，
 * 中途失败时回执保持「已收到」，重试复用同一份答案。
 */
export async function extractMonitorFacts(articleId: string, opts: ExtractOptions = {}): Promise<MonitorExtraction | null> {
  const input = opts.input ?? (await loadAnalyzeInput(articleId));
  if (!input) return null;
  const routed = monitorFor({ title: input.title, excerpt: input.excerpt, source: { id: input.source.id, tags: input.source.tags } });
  if (!routed || (opts.monitor && opts.monitor !== routed)) return null;
  const monitor = MONITORS[routed];

  const model = await modelFor("extract");
  const material = monitorInput(input);
  const res = await chatJson({
    model,
    purpose: "extract_monitor",
    subject: `article:${input.id}@${input.revision}`,
    promptVersion: MONITOR_PROMPT_VERSIONS[routed],
    system: MONITOR_PROMPTS[routed],
    user: material,
    schema: monitorSchemaFor(monitor),
    temperature: 0,
    maxTokens: 1200,
    attemptTag: opts.attemptTag,
  });
  const facts = cleanMonitorFacts(monitor, res.data, material);

  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO monitor_facts (article_id, monitor_key, dimension_type, occurred_on, country_codes, keywords, metrics, entities,
        evidence_quotes, model, prompt_version, receipt_id)
      VALUES (${articleId}, ${routed}, ${facts.dimensionType}, ${facts.occurredOn}, ${facts.countryCodes}, ${facts.keywords},
        ${tx.json(facts.metrics as never)}, ${tx.json(facts.entities as never)}, ${tx.json(facts.evidenceQuotes as never)},
        ${res.model}, ${MONITOR_PROMPT_VERSIONS[routed]}, ${res.receiptId})
      ON CONFLICT (article_id) DO UPDATE SET
        monitor_key = EXCLUDED.monitor_key, dimension_type = EXCLUDED.dimension_type, occurred_on = EXCLUDED.occurred_on,
        country_codes = EXCLUDED.country_codes, keywords = EXCLUDED.keywords, metrics = EXCLUDED.metrics,
        entities = EXCLUDED.entities, evidence_quotes = EXCLUDED.evidence_quotes,
        model = EXCLUDED.model, prompt_version = EXCLUDED.prompt_version, receipt_id = EXCLUDED.receipt_id,
        extracted_at = now()`;
    await completeReceipt(tx, res.receiptId);
  });
  return { articleId, monitor: routed, facts, model: res.model, promptVersion: MONITOR_PROMPT_VERSIONS[routed], receiptId: res.receiptId, reused: res.reused };
}

/**
 * 分析发布后挂一次异步抽取。命中监控域才入队，失败只记日志：抽取结果只喂看板，
 * 不能因为一条看板数据拖住（或回滚）已经在网站上的那篇文章。
 */
export async function enqueueMonitorExtraction(articleId: string, db: Db = sql): Promise<string | null> {
  const [row] = await db<{ title: string; excerpt: string | null; source_id: string; tags: string[] | null }[]>`
    SELECT a.title, a.excerpt, a.source_id, s.tags FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ${articleId}`;
  if (!row) return null;
  const monitor = monitorFor({ title: row.title, excerpt: row.excerpt, source: { id: row.source_id, tags: row.tags ?? [] } });
  if (!monitor) return null;
  return enqueue(QUEUES.monitorExtract, { articleId }, { singletonKey: `monitor:${articleId}` });
}

/**
 * 回填脚本的一页候选：按 (timeline_at, id) 倒序取，`cursor_at` 是数据库原始精度的游标。
 *
 * 为什么不用 `timeline_at` 那个 Date 当游标：JS 的 Date 只有毫秒，同一毫秒里排着两篇（导入时
 * 常常如此）就会把微秒进位截掉，下一页的 `(timeline_at, id) < (游标, id)` 便把 .123456 那篇
 * 一起跳过——回填永远缺一条，而日志上什么也看不出来。整页取 `to_char(... 'US')` 的字符串回来，
 * 下一页直接拿它比。
 */
export interface MonitorCandidate {
  article_id: string;
  title: string;
  excerpt: string | null;
  source_id: string;
  tags: string[] | null;
  timeline_at: Date;
  cursor_at: string;
  has_facts: boolean;
}

/** 下一页从哪一行继续：`at` 是 `YYYY-MM-DDTHH:MI:SS.USZ` 的原始精度时间。 */
export interface MonitorCursor {
  at: string;
  id: string;
}

/** 一页候选。已抽过的不再取（`reextract` 时照取）：一次回填只花该花的钱。 */
export function scanMonitorCandidates(opts: {
  sourceIds: string[];
  cursor: MonitorCursor | null;
  batchSize: number;
  reextract: boolean;
}): Promise<MonitorCandidate[]> {
  const { sourceIds, cursor, batchSize, reextract } = opts;
  // `(${cursor.at} || '')::timestamptz`：字符串参数一旦直接跟着 ::timestamptz，驱动会把它当 Date
  // 发出去（只到毫秒），游标就又退回截断精度了；先拼成文本再转换，微秒才留得住。
  return sql<MonitorCandidate[]>`
    SELECT a.id AS article_id, a.title, a.excerpt, a.source_id, s.tags, a.timeline_at,
           to_char(a.timeline_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
           (mf.article_id IS NOT NULL) AS has_facts
    FROM articles a
    JOIN sources s ON s.id = a.source_id
    JOIN publications p ON p.article_id = a.id AND p.visibility = 'public'
    LEFT JOIN monitor_facts mf ON mf.article_id = a.id
    WHERE a.source_id IN ${sql(sourceIds)}
      ${reextract ? sql`` : sql`AND mf.article_id IS NULL`}
      ${cursor ? sql`AND (a.timeline_at, a.id) < ((${cursor.at} || '')::timestamptz, ${cursor.id})` : sql``}
    ORDER BY a.timeline_at DESC, a.id DESC
    LIMIT ${batchSize}`;
}

/** 一条监控事实的摘要行，回填脚本与后台看进度用。 */
export function extractionSummary(monitor: Monitor, facts: MonitorFactDraft): string {
  const parts = [dimensionLabel(monitor, facts.dimensionType)];
  if (facts.occurredOn) parts.push(facts.occurredOn);
  if (facts.countryCodes.length) parts.push(facts.countryCodes.join("/"));
  for (const metric of monitor.metrics) if (facts.metrics[metric.key] !== undefined) parts.push(`${metric.label} ${facts.metrics[metric.key]}${metric.unit}`);
  return truncate(parts.join(" · "), 120);
}
