// 主体进展的公开读取层（PRD §5）：分类榜、主体页与关联主体。
//
// 与其它公开出口同一套规矩：
//   · 能不能给读者看仍由 publications 的公开条件决定（visibility = 'public'、已到发布时间）；
//     撤回一条报道，它的主体动态数、时间轴与关联主体同时少这一条，没有第二处要同步。
//   · 已并走的主体（`merged_into` 非空）不出现在榜上，也不出现在关联主体里：它的条目已经在
//     目标主体名下。读者手里的旧地址由 loadEntityDetail 返回一条 308。
//   · 维度分布与维度筛选用同一个表达式：有监控抽取就用抽取到的业务维度，没有就退回分类。
//     两处口径不一致时，读者点一个维度会看到与分布条对不上的数。
//   · 时间轴按事件聚簇去重：同一事实的多家报道是一个进展节点，同一事件的不同事实各算一个
//     （进展脉络要的是「又发生了什么」，不是「谁还在转」）。
import type {
  EntityBoardResponse, EntityDetailResponse, EntityRelated, EntityType, FeedItemSummary, MonitorDimensionCount, MonitorRange,
} from "@yuanjian/contracts/site";
import { CATEGORY_KEYS, CATEGORY_LABELS, type CategoryKey } from "@yuanjian/contracts/taxonomy";
import { dimensionLabel, MONITORS } from "@yuanjian/industry/monitors";
import { sql } from "../db.ts";
import { attachEntities, beijingDay, ITEM_COLUMNS, ITEM_FROM, toFeedItemSummary, type ItemRow } from "./items.ts";
import { monitorSince } from "./monitors.ts";
import { releasedCondition } from "./scope.ts";
import { findTopic, topicEntry, type Topic } from "./topics.ts";

export const ENTITY_PAGE_SIZE = 20;
/** 页码上限：与接口的 400 边界共用一个数。 */
export const ENTITY_MAX_PAGE = 50;
const DIMENSION_TAGS = 3;
const RELATED_ENTITIES = 12;

/**
 * 一条条目的维度键：抽取到了就用业务维度（incident / tariff…），没有就退回网站分类。
 * 同一表达式既算分布也做筛选，两处不会对不上。
 */
const dimensionKey = sql`coalesce(mf.dimension_type, p.category)`;

/** 公开条目的条件：与信息流、事件页同一套（撤回与未到发布时间都在这里排除）。 */
const isPublic = (now: Date) => sql`p.visibility = 'public' AND ${releasedCondition(now)}`;

const CATEGORY_KEY_SET = new Set<string>(CATEGORY_KEYS);
const MONITOR_DIMENSION_KEYS = new Set(Object.values(MONITORS).flatMap((monitor) => monitor.dimensions.map((dimension) => dimension.key)));

/**
 * 总页数：与接口的 400 边界共用一个上限。总数超过 1,000 条时不再往下长——第 51 页的链接
 * 点开必然 400，画出来只是给读者一个点不出东西的分页器。
 */
export function entityPageCount(total: number): number {
  return Math.max(1, Math.min(ENTITY_MAX_PAGE, Math.ceil(total / ENTITY_PAGE_SIZE)));
}

/** 接口的一关：认不出来的维度不是「全部」，是坏参数。 */
export function isEntityDimension(key: string): boolean {
  return CATEGORY_KEY_SET.has(key) || MONITOR_DIMENSION_KEYS.has(key);
}

/** 维度键 → 中文名：先认监控维度，再认网站分类；都不是就原样显示（不让一条记录从分布条上消失）。 */
function dimensionMeta(key: string): { key: string; label: string } {
  if (CATEGORY_KEY_SET.has(key)) return { key, label: CATEGORY_LABELS[key as CategoryKey] };
  for (const monitor of Object.values(MONITORS)) {
    const dimension = monitor.dimensions.find((d) => d.key === key);
    if (dimension) return { key, label: dimensionLabel(monitor, key) };
  }
  return { key, label: key };
}

export interface EntityBoardQuery {
  type?: string | null;
  topic?: string | null;
  range: MonitorRange;
  page?: number;
  now?: Date;
}

/**
 * 主体分类榜：时间窗内每个主体一条公开动态数、最新一条进展与关联维度。
 *
 * 排序按动态数，同数按最近一条的时间，再按 slug 定序（同一次请求翻页不会漂）。
 * 主题筛选复用主题页那一条归属规则（`topicEntry`），所以「勒索情报榜上的主体」与勒索主题页
 * 列出的条目是同一批。
 */
export async function loadEntityBoard(query: EntityBoardQuery): Promise<EntityBoardResponse> {
  const now = query.now ?? new Date();
  const page = Math.min(Math.max(Math.trunc(query.page ?? 1), 1), ENTITY_MAX_PAGE);
  const since = monitorSince(query.range, now);
  const topic: Topic | null = query.topic ? findTopic(query.topic) : null;

  // 时间窗 + 类型 + 主题：计数、最新一条进展与维度标签读的是同一份行。
  const where = sql`
    ${isPublic(now)}
    ${since ? sql`AND ${beijingDay(sql`p.timeline_at`)} >= ${since}::date` : sql``}
    ${query.type ? sql`AND ep.entity_type = ${query.type}` : sql``}
    ${topic ? sql`AND ${topicEntry(topic, now)}` : sql``}`;

  const rows = await sql<{
    slug: string; name: string; entity_type: string; count: number; total: number;
    latest_title: string | null; latest_at: Date | null; dimensions: Array<{ key: string; count: number }> | null;
  }[]>`
    WITH scoped AS (
      SELECT ae.entity_slug AS slug, p.article_id, p.timeline_at, p.title, ${dimensionKey} AS dim
      FROM article_entities ae
      JOIN publications p ON p.article_id = ae.article_id
      JOIN entity_profiles ep ON ep.slug = ae.entity_slug AND ep.merged_into IS NULL
      LEFT JOIN monitor_facts mf ON mf.article_id = p.article_id
      WHERE ${where}
    ), per_entity AS (
      SELECT slug, count(*)::int AS count, max(timeline_at) AS latest_at,
             (array_agg(title ORDER BY timeline_at DESC, article_id DESC))[1] AS latest_title
      FROM scoped GROUP BY slug
    ), total AS (SELECT count(*)::int AS n FROM per_entity)
    SELECT per_entity.slug, ep.name, ep.entity_type, per_entity.count, per_entity.latest_title, per_entity.latest_at, total.n AS total,
           (SELECT jsonb_agg(jsonb_build_object('key', d.dim, 'count', d.count) ORDER BY d.count DESC, d.dim)
              FROM (SELECT dim, count(*)::int AS count FROM scoped
                    WHERE scoped.slug = per_entity.slug AND dim IS NOT NULL
                    GROUP BY dim ORDER BY count DESC, dim LIMIT ${DIMENSION_TAGS}) d) AS dimensions
    FROM per_entity JOIN entity_profiles ep ON ep.slug = per_entity.slug, total
    ORDER BY per_entity.count DESC, per_entity.latest_at DESC, per_entity.slug
    LIMIT ${ENTITY_PAGE_SIZE} OFFSET ${(page - 1) * ENTITY_PAGE_SIZE}`;

  const total = rows[0]?.total ?? 0;
  return {
    type: (query.type as EntityType | null) ?? null,
    topic: topic ? { slug: topic.slug, name: topic.name } : null,
    range: query.range,
    entries: rows.map((row) => ({
      slug: row.slug, name: row.name, type: row.entity_type as EntityType, count: row.count,
      latestTitle: row.latest_title, latestAt: row.latest_at?.toISOString() ?? null,
      dimensions: (row.dimensions ?? []).map((tag) => ({ ...dimensionMeta(tag.key), count: tag.count })),
    })),
    total,
    page,
    pageCount: entityPageCount(total),
    pageSize: ENTITY_PAGE_SIZE,
  };
}

export type EntityDetailResult =
  | { kind: "found"; detail: EntityDetailResponse }
  | { kind: "merged"; target: string }
  | { kind: "not_found" };

interface EntityProfileRow {
  slug: string;
  name: string;
  entity_type: string;
  aliases: string[];
  description: string | null;
  merged_into: string | null;
}

/**
 * 一个 slug 最终落在哪个主体上：沿 `merged_into` 走到链尾。`merged` 是链尾的 slug（原样打开时
 * 等于请求的那一个）。环是坏数据：返回 null，路由按 404 处理，绝不在这里死循环。
 */
async function resolveProfile(slug: string): Promise<{ profile: EntityProfileRow; merged: string } | null> {
  const seen = new Set<string>();
  let current = slug;
  for (let hop = 0; hop < 32; hop++) {
    if (seen.has(current)) return null;
    seen.add(current);
    const [row] = await sql<EntityProfileRow[]>`
      SELECT slug, name, entity_type, aliases, description, merged_into FROM entity_profiles WHERE slug = ${current}`;
    if (!row) return null;
    if (!row.merged_into) return { profile: row, merged: current };
    current = row.merged_into;
  }
  return null;
}

export interface EntityDetailQuery {
  dim?: string | null;
  page?: number;
  now?: Date;
}

/**
 * 主体进展页的一次读取：画像与总量、维度分布、按事件聚簇去重后的进展时间轴、关联主体。
 *
 * `dim` 只筛时间轴与页内列表；分布条始终给全量（否则点开一个维度之后其余维度就变 0，
 * 读者再也换不回来）。已并走的主体返回 `merged`，接口据此 308。
 */
export async function loadEntityDetail(slug: string, query: EntityDetailQuery = {}): Promise<EntityDetailResult> {
  const now = query.now ?? new Date();
  const page = Math.min(Math.max(Math.trunc(query.page ?? 1), 1), ENTITY_MAX_PAGE);
  const dim = query.dim?.trim() || null;

  const resolved = await resolveProfile(slug);
  if (!resolved) return { kind: "not_found" };
  if (resolved.merged !== slug) return { kind: "merged", target: resolved.merged };
  const profile = resolved.profile;

  const scoped = sql`
    FROM article_entities ae
    JOIN publications p ON p.article_id = ae.article_id
    LEFT JOIN monitor_facts mf ON mf.article_id = p.article_id
    WHERE ae.entity_slug = ${slug} AND ${isPublic(now)}`;

  const [totalsRow, dimensionRows, relatedRows] = await Promise.all([
    sql<{ count: number; first_at: Date | null; last_at: Date | null }[]>`
      SELECT count(*)::int AS count, min(p.timeline_at) AS first_at, max(p.timeline_at) AS last_at ${scoped}`,
    sql<{ key: string | null; count: number }[]>`
      SELECT ${dimensionKey} AS key, count(*)::int AS count ${scoped}
      GROUP BY 1 ORDER BY 2 DESC, 1`,
    sql<{ slug: string; name: string; entity_type: string; count: number }[]>`
      SELECT other.entity_slug AS slug, ep.name, ep.entity_type, count(*)::int AS count
      FROM article_entities ae
      JOIN publications p ON p.article_id = ae.article_id
      JOIN article_entities other ON other.article_id = ae.article_id AND other.entity_slug <> ae.entity_slug
      JOIN entity_profiles ep ON ep.slug = other.entity_slug AND ep.merged_into IS NULL
      WHERE ae.entity_slug = ${slug} AND ${isPublic(now)}
      GROUP BY other.entity_slug, ep.name, ep.entity_type
      ORDER BY count DESC, ep.name
      LIMIT ${RELATED_ENTITIES}`,
  ]);

  // 聚簇键：有事实就一个事实一个节点（多源报道折叠成一个），没有事实就退回它所属的事件，
  // 再没有就是这条报道自己。同一事件的不同事实仍是不同节点——进展脉络要的是「又发生了什么」。
  const nodeRows = await sql<{ article_id: string; total: number }[]>`
    WITH scoped AS (
      SELECT p.article_id, p.timeline_at, p.selected, p.seat,
             coalesce('fact:' || p.fact_id::text,
                      CASE WHEN p.story_id IS NULL THEN 'article:' || p.article_id ELSE 'story:' || p.story_id::text END) AS cluster
      ${scoped}
        ${dim ? sql`AND ${dimensionKey} = ${dim}` : sql``}
    ), nodes AS (
      SELECT DISTINCT ON (cluster) article_id, cluster, timeline_at
      FROM scoped
      ORDER BY cluster, timeline_at DESC, (selected AND seat) DESC, article_id DESC
    ), total AS (SELECT count(*)::int AS n FROM nodes)
    SELECT nodes.article_id, total.n AS total FROM nodes, total
    ORDER BY nodes.timeline_at DESC, nodes.article_id DESC
    LIMIT ${ENTITY_PAGE_SIZE} OFFSET ${(page - 1) * ENTITY_PAGE_SIZE}`;

  const ids = nodeRows.map((row) => row.article_id);
  const rows = ids.length === 0 ? [] : await sql<ItemRow[]>`
    SELECT ${ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id = ANY(${ids}::text[])`;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const items: FeedItemSummary[] = ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [toFeedItemSummary(row)] : [];
  });

  const count = totalsRow[0]?.count ?? 0;
  const total = nodeRows[0]?.total ?? 0;
  const dimensions: MonitorDimensionCount[] = dimensionRows
    .filter((row): row is { key: string; count: number } => row.key !== null)
    .map((row) => {
      const meta = dimensionMeta(row.key);
      return {
        type: meta.key, label: meta.label, count: row.count,
        share: count > 0 ? Math.round((row.count / count) * 1000) / 1000 : 0,
      };
    });

  return {
    kind: "found",
    detail: {
      slug: profile.slug,
      name: profile.name,
      type: profile.entity_type as EntityType,
      aliases: profile.aliases,
      description: profile.description,
      totals: { count, firstAt: totalsRow[0]?.first_at?.toISOString() ?? null, lastAt: totalsRow[0]?.last_at?.toISOString() ?? null },
      dimensions,
      filters: { dim },
      items: await attachEntities(items),
      related: relatedRows.map((row): EntityRelated => ({
        slug: row.slug, name: row.name, type: row.entity_type as EntityType, count: row.count,
      })),
      page,
      pageCount: entityPageCount(total),
      pageSize: ENTITY_PAGE_SIZE,
    },
  };
}
