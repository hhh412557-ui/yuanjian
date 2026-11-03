// 试读页（首页问卷第二步、/trial）的情报小样：按主题从公开读层取真实条目。
// 「精选优先，不足补已收录」；带标签拿不到内容时退回只按类别取。只读，不改动任何数据。
import { CATEGORY_LABELS, type CategoryKey } from "@yuanjian/contracts/taxonomy";
import { trialTheme, type TrialDemoItem, type TrialDemoResponse, type TrialThemeDef } from "@yuanjian/contracts/trial-profile";
import { sql } from "../db.ts";
import { industryProfileCondition } from "./industry-relevance.ts";
import { INDUSTRY_KINDS, industryValueSql } from "./industry-value.ts";
import { loadPool } from "./pool.ts";
import { loadTimeline } from "./timeline.ts";
import { listedCondition, selectedCondition } from "./scope.ts";

/** 每个主题最多取几条；行业演示保留六类覆盖，并额外展示第二条事实价格。 */
const PER_THEME = 7;
/** 一次试读最多展示几条。 */
const TOTAL_LIMIT = 15;
/** 精选层扫描上限（按 fact 归并，取够即可）。 */
const SCAN_LIMIT = 24;
/** 行业流按价值类别轮转，候选池需覆盖全部分组，避免高分政策挤掉价格、工业网络安全或竞品信息。 */
const INDUSTRY_SCAN_LIMIT = 120;
// 行业流的相关性判定与专题页共用一套档（industry-relevance.ts）：本体词 + 整源放行 + 标题命中 + 价值门槛，
// 避免「补了政策源就把全站政策都倒进客户行业流」，也避免政务综合源的行政新闻和协会年会混进来。

/** 该条内容在行业流里属于哪一类（价格／政策／竞品／安全／行业）；未登记的源返回 null，由调用方退回编辑分类。 */
function groupLabel(sourceId: string | null): string | null {
  if (!sourceId) return null;
  for (const kind of INDUSTRY_KINDS.petrochemical!) if (kind.sources.includes(sourceId)) return kind.label;
  return null;
}

/** 按价值类别轮转：每类先取一条，再取第二轮，直到凑满 limit。 */
function interleaveByGroup(rows: Candidate[], limit: number): Candidate[] {
  const buckets = new Map<string, Candidate[]>();
  const push = (key: string, row: Candidate) => {
    const bucket = buckets.get(key);
    if (bucket) bucket.push(row);
    else buckets.set(key, [row]);
  };
  for (const row of rows) push(row.categoryLabel ?? "其他", row);
  const order = [...INDUSTRY_KINDS.petrochemical!.map((kind) => kind.label), "其他"];
  const out: Candidate[] = [];
  for (let round = 0; out.length < limit && round < 50; round++) {
    let added = false;
    for (const key of order) {
      const row = buckets.get(key)?.[round];
      if (!row) continue;
      out.push(row);
      added = true;
      if (out.length >= limit) break;
    }
    if (!added) break;
  }
  return out;
}

interface Candidate {
  id: string;
  title: string;
  source: string;
  categoryLabel: string | null;
  publishedAt: string | null;
  summary: string | null;
  reason: string | null;
  selected: boolean;
  /** 行业流用它判断分组（价格／政策／竞品…）；精选层与已收录层不填。 */
  sourceId?: string | null;
  /** 行业价值分（industry-value.ts）；只有行业流会填。 */
  value?: number;
}

function label(category: CategoryKey | null): string | null {
  return category ? (CATEGORY_LABELS[category] ?? null) : null;
}

/** 精选的那一层（与首页、日报同口径）。 */
async function selectedLayer(theme: TrialThemeDef, useTag: boolean): Promise<Candidate[]> {
  const { cards } = await loadTimeline({ channel: "all", category: theme.category, tag: useTag ? theme.tag : null, cursor: null, limit: SCAN_LIMIT });
  return cards.map((card) => ({
    id: card.item.id,
    title: card.item.title,
    source: card.item.source.name,
    categoryLabel: label(card.item.category),
    publishedAt: card.item.publishedAt,
    summary: card.item.summary,
    reason: card.item.reason,
    selected: true,
  }));
}

/** 已收录的那一层：还没入选、但已公开可读。 */
async function listedLayer(theme: TrialThemeDef, useTag: boolean): Promise<Candidate[]> {
  const { items } = await loadPool({ channel: "all", category: theme.category, tag: useTag ? theme.tag : null, q: null, tab: "time", page: 1 });
  return items.map((item) => ({
    id: item.id,
    title: item.title,
    source: item.source.name,
    categoryLabel: label(item.category),
    publishedAt: item.publishedAt,
    summary: item.summary,
    reason: item.reason,
    selected: item.selected,
  }));
}
/** Industry preview stays within its configured publishers and relevant headlines, not broad AI-industry classification. */
async function sourceLayer(theme: TrialThemeDef, selected: boolean): Promise<Candidate[]> {
  if (!theme.sourceIds?.length) return [];
  const now = new Date();
  const scope = selected ? selectedCondition(now) : listedCondition(now);
  const rows = await sql<Array<{
    id: string;
    title: string;
    source: string;
    source_id: string;
    category: string | null;
    published_at: Date | null;
    summary: string | null;
    reason: string | null;
    selected: boolean;
    v: number | null;
  }>>`
    SELECT p.article_id AS id, p.title, s.name AS source, p.source_id, p.category, p.published_at,
      p.summary, p.reason, p.selected,
      ${theme.relevance ? industryValueSql(theme.relevance) : sql`0`}::int AS v
    FROM publications p JOIN sources s ON s.id = p.source_id
    WHERE ${scope} AND p.source_id IN ${sql(theme.sourceIds)}
      ${theme.relevance ? sql`AND ${industryProfileCondition(theme.relevance)}` : sql``}
    ORDER BY ${theme.relevance ? industryValueSql(theme.relevance) : sql`0`} DESC,
      coalesce(p.published_at, p.discovered_at) DESC, p.article_id DESC
    LIMIT ${theme.relevance ? INDUSTRY_SCAN_LIMIT : SCAN_LIMIT}`;
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    source: row.source,
    categoryLabel: groupLabel(row.source_id) ?? label(row.category as CategoryKey | null),
    publishedAt: row.published_at?.toISOString() ?? null,
    summary: row.summary,
    reason: row.reason,
    selected: row.selected,
    sourceId: row.source_id,
    value: row.v ?? 0,
  }));
}

/** 一个主题的候选：精选优先，不足再补已收录；带标签拿不到时退回只按类别取。 */
async function candidatesFor(theme: TrialThemeDef): Promise<Candidate[]> {
  if (theme.sourceIds?.length) {
    const [selected, listed] = await Promise.all([sourceLayer(theme, true), sourceLayer(theme, false)]);
    const merged: Candidate[] = [];
    for (const candidate of [...selected, ...listed]) {
      if (!merged.some((row) => row.id === candidate.id)) merged.push(candidate);
    }
    // 行业流按价值分排，不再「精选优先」：模型给「精选」的是通用新闻价值，
    // 一条 2 月的行政执法条例能压住 10 月的补贴名单。同一类里再比时间。
    merged.sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
    // 分组之间轮转，保证价格／政策／竞品／安全／行业各有位置。
    return interleaveByGroup(merged, PER_THEME + 3);
  }
  const variants = theme.tag ? [true, false] : [false];
  const out: Candidate[] = [];
  const push = (rows: Candidate[]) => {
    for (const row of rows) if (!out.some((seen) => seen.id === row.id)) out.push(row);
  };
  for (const useTag of variants) {
    push(await selectedLayer(theme, useTag));
    if (out.length >= PER_THEME) return out;
  }
  for (const useTag of variants) {
    push(await listedLayer(theme, useTag));
    if (out.length >= PER_THEME) return out;
  }
  return out;
}

/**
 * 勾选的主题 → 真实情报小样。每个主题取「精选优先、不足补已收录」的条目，跨主题按条目 id 去重，
 * 总数封顶 TOTAL_LIMIT，库里没有内容的主题进 missing。
 */
export async function loadTrialDemo(themeIds: readonly string[]): Promise<TrialDemoResponse> {
  const themes = [...new Set(themeIds)].map(trialTheme).filter((theme): theme is TrialThemeDef => theme !== null);
  const seen = new Set<string>();
  const items: TrialDemoItem[] = [];
  const covered: string[] = [];
  const missing: string[] = [];

  for (const theme of themes) {
    if (items.length >= TOTAL_LIMIT) {
      missing.push(theme.id);
      continue;
    }
    const picked = (await candidatesFor(theme)).filter((candidate) => !seen.has(candidate.id)).slice(0, PER_THEME);
    if (!picked.length) {
      missing.push(theme.id);
      continue;
    }
    for (const candidate of picked) {
      seen.add(candidate.id);
      items.push({ ...candidate, themeId: theme.id, themeName: theme.name, group: theme.group });
    }
    covered.push(theme.id);
  }
  return { items, covered, missing };
}
