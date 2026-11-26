// 趋势曲线的取数规则（PRD §4.4 组件 2）：接口只回有事件的北京日，空缺的日子在这里补齐——
// 「那天没有事件」是真的 0，画 0 不算编造；「那天没有量化样本」是 null，曲线在那里断开，
// 绝不画成一个假的 0 金额或 0 税率（零幻觉约定，与 `industry/monitors.ts` 一致）。
//
// 跨度一大就要聚桶：`range=all` 里一条 2019 年的旧报道会把日序列拉到两千多天，两千多个节点
// 既画不清也拖慢浏览器。超过 180 天按周、超过 730 天按月合并，桶里的合并方式跟着指标走
// （金额求和、税率求样本加权平均）——不知道合并方式就合，等于把一周的赎金画成周均值。
import type { MonitorTrendPoint } from "@yuanjian/contracts/site";

/** 量化样本少于这个数就默认画频次：三条以下的均值是一条噪声，横轴上的高低会被读成趋势。 */
export const MIN_METRIC_SAMPLES = 3;

/** 曲线上的一个北京日：事件数一定有值，指标值可能没有（当天没有写明数值的条目）。 */
export interface TrendDay {
  day: string;
  count: number;
  value: number | null;
  samples: number;
}

const DAY_MS = 86_400_000;

/** 聚桶粒度：日 / 周 / 月。 */
export type TrendGranularity = "day" | "week" | "month";

/** 跨度超过这些天数就换粒度；阈值取整年附近，读者不会在 181 天前后看到两种画法。 */
const WEEK_AFTER_DAYS = 180;
const MONTH_AFTER_DAYS = 730;

/** 曲线粒度的中文名，图表标题与提示用。 */
export const GRANULARITY_LABELS: Record<TrendGranularity, string> = { day: "日", week: "周", month: "月" };

export function granularityOf(spanDays: number): TrendGranularity {
  if (spanDays > MONTH_AFTER_DAYS) return "month";
  if (spanDays > WEEK_AFTER_DAYS) return "week";
  return "day";
}

/** "2026-11-20" → UTC 零点的时间戳：只做日期加减，不参与显示，所以不涉及时区。 */
function stamp(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

function label(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** 曲线覆盖多少天（含首尾）：接口的稀疏点决定，与 `daySeries` 铺出来的长度一致。 */
function spanDays(points: readonly MonitorTrendPoint[]): number {
  const days = points.map((point) => stamp(point.day)).filter((at) => Number.isFinite(at));
  if (days.length === 0) return 0;
  return Math.round((Math.max(...days) - Math.min(...days)) / DAY_MS) + 1;
}

/** 这份趋势该按日、周还是月画。`daySeries` 用同一个函数，两处不会各算一套。 */
export function trendGranularity(points: readonly MonitorTrendPoint[]): TrendGranularity {
  return granularityOf(spanDays(points));
}

/** 一个日期的周一（ISO 周起点）：按周聚桶的桶键。 */
function weekStart(day: string): string {
  const at = stamp(day);
  const sinceMonday = (new Date(at).getUTCDay() + 6) % 7;
  return label(at - sinceMonday * DAY_MS);
}

/** 桶键：日就是那天，周是那一周的周一，月是 `YYYY-MM`。 */
function bucketKey(day: string, granularity: TrendGranularity): string {
  if (granularity === "month") return day.slice(0, 7);
  if (granularity === "week") return weekStart(day);
  return day;
}

/** 轴上的短写法：日/周是 MM-DD，月是 YY-MM（轴上放不下四个字的年份）。 */
export function axisLabel(day: string, granularity: TrendGranularity): string {
  return granularity === "month" ? day.slice(2) : day.slice(5);
}

/** 悬浮提示里的时间：一段而不是一天时要说清楚是哪一段。 */
export function periodLabel(day: string, granularity: TrendGranularity): string {
  if (granularity === "month") return day;
  if (granularity === "week") return `${day.slice(5)} 那一周`;
  return day.slice(5);
}

/**
 * 把接口的稀疏序列铺成连续的日序列。`metric` 为 null 时只关心事件数（频次曲线）。
 * 首尾之间的空缺补 0 条；指标值只在该日真有样本时才有值。
 *
 * 跨度超过阈值时按周/月合并：事件数求和；指标按 `aggregate` 合并（金额求和、税率按样本加权
 * 平均）。一个桶里没有任何带数值的日子时该桶仍是 null——曲线断开，不是 0。
 */
export function daySeries(
  points: readonly MonitorTrendPoint[], metric: string | null, aggregate: "sum" | "avg" = "avg",
): TrendDay[] {
  if (points.length === 0) return [];
  const byDay = new Map(points.map((point) => [point.day, point]));
  const days = points.map((point) => stamp(point.day)).filter((at) => Number.isFinite(at));
  if (days.length === 0) return [];
  const from = Math.min(...days);
  const to = Math.max(...days);
  const out: TrendDay[] = [];
  for (let at = from; at <= to; at += DAY_MS) {
    const day = label(at);
    const point = byDay.get(day);
    const value = point && metric ? point.metrics[metric] : null;
    out.push({
      day,
      count: point?.count ?? 0,
      value: typeof value === "number" && Number.isFinite(value) ? value : null,
      samples: metric ? (point?.metricSampleCount ?? 0) : 0,
    });
  }
  const granularity = granularityOf(out.length);
  if (granularity === "day") return out;

  const buckets = new Map<string, { day: string; count: number; total: number; weighted: number; samples: number; valued: boolean }>();
  for (const day of out) {
    const key = bucketKey(day.day, granularity);
    const bucket = buckets.get(key) ?? { day: key, count: 0, total: 0, weighted: 0, samples: 0, valued: false };
    bucket.count += day.count;
    if (day.value !== null) {
      bucket.total += day.value;
      bucket.weighted += day.value * Math.max(1, day.samples);
      bucket.samples += Math.max(1, day.samples);
      bucket.valued = true;
    }
    buckets.set(key, bucket);
  }
  return [...buckets.values()].map((bucket) => ({
    day: bucket.day,
    count: bucket.count,
    value: !bucket.valued ? null : aggregate === "sum" ? bucket.total : bucket.weighted / bucket.samples,
    samples: metric ? bucket.samples : 0,
  }));
}

/** 这个区间的量化样本够不够画指标曲线。不够时默认展示频次，切到指标要给明确提示。 */
export function metricReady(metricSamples: number): boolean {
  return metricSamples >= MIN_METRIC_SAMPLES;
}

/**
 * 这个指标在当前窗口里能不能画：样本够，而且至少有一个桶真有数值。
 * 两条都不满足时图表回落成事件频次——一张全是空档的坐标系会被读成「那段时间没有攻击」。
 */
export function metricDrawable(metricSamples: number, days: readonly TrendDay[]): boolean {
  return metricReady(metricSamples) && days.some((day) => typeof day.value === "number");
}

/** 曲线的最大值：0 与负数对金额、税率都没有意义，所以基线永远从 0 起。 */
export function peakOf(days: readonly TrendDay[], field: "count" | "value"): number {
  let peak = 0;
  for (const day of days) {
    const value = day[field];
    if (typeof value === "number" && value > peak) peak = value;
  }
  return peak;
}

const trim = (value: number, digits: number) => String(Number(value.toFixed(digits)));

/**
 * 指标值的展示：金额折成万美元/亿美元（读者不会去数 2500000 有几个零），税率带 %。
 * null 是「原文没写」而不是 0，所以显示成一个破折号。
 */
export function formatMetric(value: number | null, unit: string): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (unit === "%") return `${trim(value, 2)}%`;
  if (unit === "USD") {
    if (value >= 100_000_000) return `${trim(value / 100_000_000, 2)} 亿美元`;
    if (value >= 10_000) return `${trim(value / 10_000, 1)} 万美元`;
    return `${Math.round(value).toLocaleString("zh-CN")} 美元`;
  }
  return `${trim(value, 2)} ${unit}`;
}

/** 纵轴上的短写法（轴上只放得下三四个字）：1.2 亿 / 480 万 / 12%。 */
export function shortMetric(value: number, unit: string): string {
  if (unit === "%") return `${trim(value, 1)}%`;
  if (unit === "USD") {
    if (value >= 100_000_000) return `${trim(value / 100_000_000, 1)}亿`;
    if (value >= 10_000) return `${trim(value / 10_000, 0)}万`;
    return String(Math.round(value));
  }
  return trim(value, 1);
}
