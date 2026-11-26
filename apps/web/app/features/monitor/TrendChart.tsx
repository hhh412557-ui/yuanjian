// 组件 2 · 趋势曲线（PRD §4.4）：默认按北京日画事件频次；本域有量化指标时可以切过去看金额/税率。
//
// 两条线不混画：频次是「那天有几条」，指标是「那天写明的数值加起来/平均多少」。指标样本少于 3 条时
// 仍然允许切过去看（读者有权知道自己看到的是几条），但给出提示，并且只在真有数值的日子之间连线——
// 空缺的日子不是 0，是原文没写，画成 0 会把「没人写金额」读成「那天没人被勒索」。
import { useId, useMemo, useState } from "react";
import type { MonitorMetricView, MonitorTotals, MonitorTrendPoint } from "@yuanjian/contracts/site";
import { PillTabs } from "../../components/ui/Tabs";
import { areaPath, curvePath, type Pt } from "../hot/curve";
import { daySeries, formatMetric, metricReady, MIN_METRIC_SAMPLES, peakOf, shortMetric } from "./trend";
import { Panel, PanelEmpty } from "./parts";

const FREQ = "count";

function niceStep(max: number): number {
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw ?? 1;
}

/** "2026-11-20" → "11-20"：横轴上的日子不需要年份。 */
const monthDay = (day: string) => day.slice(5);

export function TrendChart({ trend, metrics, totals, rangeLabel }: { trend: MonitorTrendPoint[]; metrics: MonitorMetricView[]; totals: MonitorTotals; rangeLabel: string }) {
  const wash = `monitor-trend${useId().replace(/[^\w-]/g, "")}`;
  const [chosen, setChosen] = useState<string>(FREQ);
  const [active, setActive] = useState<number | null>(null);
  const metric = metrics.find((item) => item.key === chosen) ?? null;
  const field = metric ? "value" : "count";
  const days = useMemo(() => daySeries(trend, metric?.key ?? null), [trend, metric?.key]);

  const ready = metricReady(totals.metricSamples);
  const geometry = useMemo(() => {
    if (days.length === 0) return null;
    const peak = peakOf(days, field);
    const step = niceStep(peak || 1);
    const top = Math.max(step, Math.ceil((peak || 1) / step) * step);
    const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
    // 两个轴都用百分比：SVG 跟着格子伸缩，刻度与提示是页面文字，手机上照样清楚。
    const x = (index: number) => (days.length === 1 ? 50 : (index / (days.length - 1)) * 100);
    const y = (value: number) => (1 - value / top) * 100;
    // 有值的日子连成一段；指标为 null 的日子把曲线断开（不是画成 0）。
    const runs: Pt[][] = [];
    let run: Pt[] = [];
    days.forEach((day, index) => {
      const value = day[field];
      if (typeof value === "number") run.push([x(index), y(value)]);
      else if (run.length) {
        runs.push(run);
        run = [];
      }
    });
    if (run.length) runs.push(run);
    // 轴上的日子最多五个，间距均匀，首尾都点到。
    const labelAt = days.length <= 5 ? days.map((_, i) => i) : [0, 0.25, 0.5, 0.75, 1].map((r) => Math.round(r * (days.length - 1)));
    return {
      peak,
      top,
      ticks,
      x,
      y,
      runs,
      labels: [...new Set(labelAt)],
      line: runs.map(curvePath).join(""),
      area: runs.map((points) => areaPath(points, 100)).join(""),
    };
  }, [days, field]);

  const header = metrics.length > 0 && (
    <PillTabs
      size="xs"
      layoutId="monitor-trend-metric"
      label="曲线看什么"
      active={chosen}
      onSelect={(key) => {
        setActive(null);
        setChosen(key);
      }}
      items={[{ key: FREQ, label: "事件频次" }, ...metrics.map((item) => ({ key: item.key, label: item.label }))]}
    />
  );

  if (!geometry) {
    return (
      <Panel title="趋势" hint={`${rangeLabel}内按北京日统计`} aside={header}>
        <PanelEmpty>这个时间窗里还没有可用于趋势的条目。</PanelEmpty>
      </Panel>
    );
  }

  const { peak, ticks, x, y, runs, labels, line, area, top } = geometry;
  const current = active === null ? null : days[active] ?? null;
  const pick = (clientX: number, rect: DOMRect) => {
    const px = ((clientX - rect.left) / rect.width) * 100;
    let best = 0;
    days.forEach((_, index) => {
      if (Math.abs(x(index) - px) < Math.abs(x(best) - px)) best = index;
    });
    setActive(best);
  };
  // 指标曲线本来就稀疏：每一天都画点，读者才看得出线经过哪几天；频次曲线只在点数不多时画点。
  const showDots = !!metric || days.length <= 20;

  return (
    <Panel
      title="趋势"
      hint={metric ? `${rangeLabel}内每天的${metric.label}（只算原文写明的数值）` : `${rangeLabel}内每天的事件数`}
      aside={header}
    >
      {metric && !ready && (
        <p className="mb-3 rounded-tile bg-amber-soft px-3 py-2 text-[12.5px] leading-relaxed text-amber-ink">
          当前时间窗里只有 <span className="num font-semibold">{totals.metricSamples}</span> 条写明了{metric.label}，少于 {MIN_METRIC_SAMPLES} 条不足以看趋势：曲线只在有数值的日子之间连线，空档是原文没写，不是 0。
        </p>
      )}
      <div className="relative mt-1 h-[172px] pl-12 sm:h-[200px] lg:h-[216px]">
        {ticks.map((value) => (
          <span key={value} className="num absolute left-0 w-11 -translate-y-1/2 whitespace-nowrap pr-1.5 text-right text-[11px] leading-none text-ink-4" style={{ top: `${y(value)}%` }} aria-hidden="true">
            {metric ? shortMetric(value, metric.unit) : String(Math.round(value))}
          </span>
        ))}
        <div
          className="relative size-full touch-pan-y select-none rounded-mark"
          role="img"
          aria-label={
            metric
              ? `${metric.label}趋势，峰值 ${formatMetric(peak, metric.unit)}`
              : `事件频次趋势，峰值 ${peak} 条`
          }
          onPointerMove={(event) => pick(event.clientX, event.currentTarget.getBoundingClientRect())}
          onPointerDown={(event) => pick(event.clientX, event.currentTarget.getBoundingClientRect())}
          onPointerLeave={(event) => event.pointerType === "mouse" && setActive(null)}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" aria-hidden="true">
            {ticks.map((value) => (
              <line key={value} x1="0" x2="100" y1={y(value)} y2={y(value)} stroke={value === 0 ? "var(--line-strong)" : "var(--line-soft)"} vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible text-accent" aria-hidden="true">
            <defs>
              <linearGradient id={wash} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="currentColor" stopOpacity="0.18" />
                <stop offset="1" stopColor="currentColor" stopOpacity="0" />
              </linearGradient>
            </defs>
            {area && <path d={area} fill={`url(#${wash})`} />}
            <path d={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </svg>
          {/* 点：指标曲线稀疏，逐个画出来读者才知道连的线经过哪几天；频次曲线只在点数少时画。 */}
          {showDots &&
            days.map((day, index) =>
              typeof day[field] === "number" ? (
                <span key={day.day} className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent ring-2 ring-surface ${metric ? "size-2.5" : "size-1.5"}`} style={{ left: `${x(index)}%`, top: `${y(day[field]!)}%` }} />
              ) : null,
            )}
          {current && (
            <>
              <span className="pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-line-strong" style={{ left: `${x(active!)}%` }} />
              {typeof current[field] === "number" && (
                <span className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent ring-2 ring-surface" style={{ left: `${x(active!)}%`, top: `${y(current[field]!)}%` }} />
              )}
              <div
                className="pointer-events-none absolute z-10 whitespace-nowrap rounded-control border border-line bg-surface px-2.5 py-1.5 text-[12px] leading-snug shadow-pop"
                style={{ left: `${Math.min(86, Math.max(14, x(active!)))}%`, top: `${typeof current[field] === "number" ? y(current[field]!) : 30}%`, transform: "translate(-50%, -112%)" }}
              >
                <div className="num font-semibold text-ink">{monthDay(current.day)}</div>
                <div className="mt-0.5 text-ink-3">
                  <span className="num">{current.count}</span> 条事件
                </div>
                {metric && (
                  <div className="mt-0.5 text-ink-3">
                    {metric.label} <span className="num text-ink">{formatMetric(current.value, metric.unit)}</span>
                    <span className="num text-ink-4"> · {current.samples} 条有数值</span>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="mt-1.5 flex justify-between pl-12 text-[11px] text-ink-4" aria-hidden="true">
        {labels.map((index) => (
          <span key={index} className="num">{monthDay(days[index]!.day)}</span>
        ))}
      </div>
    </Panel>
  );
}
