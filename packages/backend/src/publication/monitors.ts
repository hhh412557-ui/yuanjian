// 行业监控看板的聚合（PRD §4.4）：一次请求返回维度切分、趋势、国家分布、词云、活跃主体与下钻列表。
//
// 读取规则与其它公开出口完全一样，不另开一条路：
//   · 条目能不能给读者看，仍由主题的准入条件决定（publication/topics.ts 的 topicEntry：公开、
//     eligible、已到发布时间，以及该主题的信源/标签口径与排除词）。所以撤回一条报道、或一条噪音
//     不再属于这个主题时，看板上的计数、曲线、地图与明细同时少这一条，没有第二处要同步。
//   · monitor_facts 只提供「这条量到了什么」，不参与「能不能看」的判断——反过来会造出一条
//     从图表里看得到、点进去却 404 的条目。
//
// 聚合口径（看板与下钻必须同一套，否则点一个国家数字就对不上）：
//   · 维度卡片与 totals.windowEvents 只用「时间窗 + 国家/关键词/主体」筛，不带维度本身：
//     否则点了一个维度之后，其余卡片全变 0，读者再也没法换一个维度看。
//   · 趋势、地图、词云、主体排行与明细列表带上维度（和其它下钻条件）：点一张卡就是「只看这一类」。
import type {
  MonitorCountryCount, MonitorDimensionCount, MonitorEntityCount, MonitorFilters, MonitorKeywordCount, MonitorMetricView,
  MonitorOverviewResponse, MonitorRange, MonitorTotals, MonitorTrendPoint,
} from "@yuanjian/contracts/site";
import { dimensionLabel, isMonitorKey, MONITORS, type Monitor } from "@yuanjian/industry/monitors";
import { sql } from "../db.ts";
import { attachEntities, ITEM_COLUMNS, ITEM_FROM, toFeedItemSummary, type ItemRow } from "./items.ts";
import { findTopic, topicEntry } from "./topics.ts";

export const MONITOR_PAGE_SIZE = 20;
/** 页码上限：与接口的 400 边界共用一个数，改一处即可。 */
export const MONITOR_MAX_PAGE = 50;
const TOP_KEYWORDS = 40;
const TOP_COUNTRIES = 60;
const TOP_ENTITIES = 15;

const DAY_MS = 86_400_000;
const beijingDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });

/** 时间窗的起点（北京时间日，含当天）；`all` 不限。7d 含今天在内的 7 个自然日。 */
export function monitorSince(range: MonitorRange, now: Date): string | null {
  const days = { "7d": 7, "30d": 30, "90d": 90 } as const;
  if (range === "all") return null;
  const today = new Date(`${beijingDate.format(now)}T00:00:00Z`).getTime();
  return new Date(today - (days[range] - 1) * DAY_MS).toISOString().slice(0, 10);
}

/** 事件日：抽取到的发生日，没有就退回条目的北京时间日（与趋势、明细、时间窗共用一个定义）。 */
const dayOf = sql`coalesce(mf.occurred_on, (p.timeline_at AT TIME ZONE 'Asia/Shanghai')::date)`;

/** 一个监控域是否登记过；路由先用它把 404 与 400 分开。 */
export function isMonitor(value: string): boolean {
  return isMonitorKey(value);
}

export interface MonitorQuery {
  key: string;
  range: MonitorRange;
  dim?: string | null;
  country?: string | null;
  kw?: string | null;
  entity?: string | null;
  page?: number;
  now?: Date;
}

/** 生效中的下钻条件，已归一成 null 或合法值（校验在路由里）。 */
interface Drill {
  dim: string | null;
  country: string | null;
  kw: string | null;
  entity: string | null;
}

/** 时间窗 + 下钻条件，套上主题准入（撤回与排除词在这里生效）。 */
function where(monitor: Monitor, topic: NonNullable<ReturnType<typeof findTopic>>, now: Date, since: string | null, drill: Drill) {
  return sql`
    mf.monitor_key = ${monitor.key} AND ${topicEntry(topic, now)}
    ${since ? sql`AND ${dayOf} >= ${since}::date` : sql``}
    ${drill.dim ? sql`AND mf.dimension_type = ${drill.dim}` : sql``}
    ${drill.country ? sql`AND mf.country_codes @> ${[drill.country]}::text[]` : sql``}
    ${drill.kw ? sql`AND mf.keywords @> ${[drill.kw]}::text[]` : sql``}
    ${drill.entity ? sql`AND EXISTS (SELECT 1 FROM jsonb_array_elements(mf.entities) AS ent WHERE ent->>'slug' = ${drill.entity})` : sql``}`;
}

const FROM = sql`FROM monitor_facts mf JOIN publications p ON p.article_id = mf.article_id`;

/**
 * 看板的一次读取。未知域名返回 null（路由据此 404）；页码超出范围返回空列表而不是报错——
 * 读者把 URL 改一个数字不该得到一张错误页。
 */
export async function loadMonitorOverview(query: MonitorQuery): Promise<MonitorOverviewResponse | null> {
  if (!isMonitorKey(query.key)) return null;
  const monitor = MONITORS[query.key];
  const topic = findTopic(monitor.topicSlug);
  if (!topic) return null;
  const now = query.now ?? new Date();
  const range = query.range;
  const since = monitorSince(range, now);
  const page = Math.min(Math.max(Math.trunc(query.page ?? 1), 1), MONITOR_MAX_PAGE);

  const drill: Drill = { dim: query.dim ?? null, country: query.country ?? null, kw: query.kw ?? null, entity: query.entity ?? null };
  // 维度卡片与本域总数只看时间窗与其余下钻条件；其余面板再看维度。
  const base = where(monitor, topic, now, since, { ...drill, dim: null });
  const scoped = where(monitor, topic, now, since, drill);

  // 有量化数值的条目：键只在抽取时写入有效数字，所以「键存在」就是「有样本」。
  const sample = monitor.metrics.map((metric) => sql`(mf.metrics->>${metric.key}) IS NOT NULL`);
  const sampled = sample.length ? sample.reduce((left, right) => sql`${left} OR ${right}`) : sql`false`;

  const trendColumns = monitor.metrics
    .flatMap((metric) => [
      sql`sum((mf.metrics->>${metric.key})::numeric) AS ${sql(`${metric.key}_sum`)}`,
      sql`avg((mf.metrics->>${metric.key})::numeric) AS ${sql(`${metric.key}_avg`)}`,
      sql`count((mf.metrics->>${metric.key})::numeric)::int AS ${sql(`${metric.key}_samples`)}`,
    ])
    .reduce((left, right) => sql`${left}, ${right}`);

  const [dimensionRows, windowRow, totalRows, trendRows, countryRows, keywordRows, entityRows, itemRows] = await Promise.all([
    sql<{ dimension_type: string; count: number }[]>`
      SELECT mf.dimension_type, count(*)::int AS count ${FROM} WHERE ${base} GROUP BY mf.dimension_type`,
    sql<{ count: number }[]>`SELECT count(*)::int AS count ${FROM} WHERE ${base}`,
    sql<{ events: number; metric_samples: number; first_day: string | null; last_day: string | null }[]>`
      SELECT count(*)::int AS events, count(*) FILTER (WHERE ${sampled})::int AS metric_samples,
             min(${dayOf})::text AS first_day, max(${dayOf})::text AS last_day
      ${FROM} WHERE ${scoped}`,
    sql<Record<string, number | null>[]>`
      SELECT ${dayOf}::text AS day, count(*)::int AS count, ${trendColumns} ${FROM} WHERE ${scoped} GROUP BY 1 ORDER BY 1`,
    sql<{ code: string; count: number }[]>`
      SELECT code, count(*)::int AS count ${FROM}, unnest(mf.country_codes) AS code WHERE ${scoped}
      GROUP BY code ORDER BY count DESC, code LIMIT ${TOP_COUNTRIES}`,
    sql<{ keyword: string; count: number }[]>`
      SELECT keyword, count(*)::int AS count ${FROM}, unnest(mf.keywords) AS keyword WHERE ${scoped}
      GROUP BY keyword ORDER BY count DESC, keyword LIMIT ${TOP_KEYWORDS}`,
    sql<{ slug: string; name: string; type: string; count: number }[]>`
      SELECT ent->>'slug' AS slug, (array_agg(ent->>'name'))[1] AS name, (array_agg(ent->>'type'))[1] AS type, count(*)::int AS count
      ${FROM}, jsonb_array_elements(mf.entities) AS ent WHERE ${scoped}
      GROUP BY ent->>'slug' ORDER BY count DESC, slug LIMIT ${TOP_ENTITIES}`,
    sql<ItemRow[]>`
      SELECT ${ITEM_COLUMNS} ${ITEM_FROM} JOIN monitor_facts mf ON mf.article_id = p.article_id
      WHERE ${scoped} ORDER BY ${dayOf} DESC, p.timeline_at DESC, p.article_id DESC
      LIMIT ${MONITOR_PAGE_SIZE} OFFSET ${(page - 1) * MONITOR_PAGE_SIZE}`,
  ]);

  const counts = new Map(dimensionRows.map((row) => [row.dimension_type, row.count]));
  const windowEvents = windowRow[0]?.count ?? 0;
  // 白名单里的维度一张卡都不能少（当天为 0 也要出现，否则读者以为这一类没了）。
  const dimensions: MonitorDimensionCount[] = monitor.dimensions.map((dimension) => {
    const count = counts.get(dimension.key) ?? 0;
    return { type: dimension.key, label: dimension.label, count, share: windowEvents ? Math.round((count / windowEvents) * 1000) / 1000 : 0 };
  });

  const totals: MonitorTotals = {
    events: totalRows[0]?.events ?? 0,
    windowEvents,
    metricSamples: totalRows[0]?.metric_samples ?? 0,
    firstDay: totalRows[0]?.first_day ?? null,
    lastDay: totalRows[0]?.last_day ?? null,
  };

  const trend: MonitorTrendPoint[] = trendRows.map((row) => {
    const metrics: Record<string, number | null> = {};
    let samples = 0;
    for (const metric of monitor.metrics) {
      const samplesOfDay = Number(row[`${metric.key}_samples`] ?? 0);
      const value = metric.aggregate === "sum" ? row[`${metric.key}_sum`] : row[`${metric.key}_avg`];
      metrics[metric.key] = samplesOfDay > 0 && value !== null && value !== undefined ? Math.round(Number(value) * 100) / 100 : null;
      samples += samplesOfDay;
    }
    return { day: String(row.day), count: Number(row.count ?? 0), metrics, metricSampleCount: samples };
  });

  // 合并方式（sum / avg）随指标一起给前端：按周/月聚桶时它决定一个桶怎么合。
  const metrics: MonitorMetricView[] = monitor.metrics.map(({ key, label, unit, aggregate }) => ({ key, label, unit, aggregate }));
  // 回给界面的条件是「生效中的那一条」：维度给中文名（卡片上的字），主体给 slug（它的链接用它）。
  const filters: MonitorFilters = { dim: drill.dim ? dimensionLabel(monitor, drill.dim) : null, country: drill.country, kw: drill.kw, entity: drill.entity };
  // 明细卡片上的主体芯片要能点进主体进展页：一次批量查询挂上，不按条目逐个查。
  const items = await attachEntities(itemRows.map(toFeedItemSummary));

  return {
    key: monitor.key,
    name: monitor.name,
    topic: { slug: topic.slug, name: topic.name },
    range,
    filters,
    metrics,
    totals,
    dimensions,
    trend,
    countries: countryRows.map((row): MonitorCountryCount => ({ code: row.code, count: row.count })),
    keywords: keywordRows.map((row): MonitorKeywordCount => ({ keyword: row.keyword, count: row.count })),
    topEntities: entityRows.map((row): MonitorEntityCount => ({ slug: row.slug, name: row.name, type: row.type, count: row.count })),
    items,
    page,
    pageCount: Math.max(1, Math.ceil(totals.events / MONITOR_PAGE_SIZE)),
    pageSize: MONITOR_PAGE_SIZE,
  };
}
