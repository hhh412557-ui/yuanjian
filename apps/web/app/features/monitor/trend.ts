// 趋势曲线的取数规则（PRD §4.4 组件 2）：接口只回有事件的北京日，空缺的日子在这里补齐——
// 「那天没有事件」是真的 0，画 0 不算编造；「那天没有量化样本」是 null，曲线在那里断开，
// 绝不画成一个假的 0 金额或 0 税率（零幻觉约定，与 `industry/monitors.ts` 一致）。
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

/** "2026-11-20" → UTC 零点的时间戳：只做日期加减，不参与显示，所以不涉及时区。 */
function stamp(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

function label(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/**
 * 把接口的稀疏序列铺成连续的日序列。`metric` 为 null 时只关心事件数（频次曲线）。
 * 首尾之间的空缺补 0 条；指标值只在该日真有样本时才有值。
 */
export function daySeries(points: readonly MonitorTrendPoint[], metric: string | null): TrendDay[] {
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
  return out;
}

/** 这个区间的量化样本够不够画指标曲线。不够时默认展示频次，切到指标要给明确提示。 */
export function metricReady(metricSamples: number): boolean {
  return metricSamples >= MIN_METRIC_SAMPLES;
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
