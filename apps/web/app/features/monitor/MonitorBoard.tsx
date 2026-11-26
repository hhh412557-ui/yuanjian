// 行业监控看板（PRD §4.4）：顶部时间窗与口径声明、四块图、生效中的筛选胶囊、底部命中明细。
// 一个页面只读接口的一次回答；点任何图都是换一个地址（见 ./params.ts），由路由重新取数。
import { MONITOR_RANGE_LABELS, type MonitorOverviewResponse } from "@yuanjian/contracts/site";
import type { TopicScoreMode } from "@yuanjian/site";
import { IntentLink } from "../../components/ui/IntentLink";
import { PillTabs } from "../../components/ui/Tabs";
import { EmptyState } from "../../components/ui/Page";
import { DayList, Pagination } from "../feed/DayList";
import { DimensionStrip } from "./DimensionStrip";
import { TrendChart } from "./TrendChart";
import { WorldMapChart } from "./WorldMapChart";
import { WordCloudChart } from "./WordCloudChart";
import { countryName } from "./geo";
import { hasFilters, monitorHref, viewOf, type MonitorView } from "./params";
import { Panel, Stat } from "./parts";

/** 时间窗与核心指标，加一句口径声明：读者要知道这些数字是从多少条抽取样本里数出来的。 */
export function MonitorHeader({ data }: { data: MonitorOverviewResponse }) {
  const view = viewOf(data);
  const { totals } = data;
  const range = MONITOR_RANGE_LABELS[data.range];
  return (
    <section className="card mb-4 p-4 lg:p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <dl className="grid grid-cols-2 gap-x-7 gap-y-3 sm:grid-cols-4">
          <Stat label="命中事件">
            <span className="num text-[19px] font-semibold leading-none text-ink">{totals.events.toLocaleString("zh-CN")}</span>
          </Stat>
          <Stat label={`${range}条目`} note={hasFilters(view) ? "不含维度筛选" : undefined}>
            <span className="num text-[19px] font-semibold leading-none text-ink">{totals.windowEvents.toLocaleString("zh-CN")}</span>
          </Stat>
          <Stat label="带数值样本">
            <span className="num text-[19px] font-semibold leading-none text-ink">{totals.metricSamples.toLocaleString("zh-CN")}</span>
          </Stat>
          <Stat label="覆盖时段">
            <span className="num text-[13px] font-semibold leading-tight text-ink-2">
              {totals.firstDay ?? "—"}
              {totals.lastDay && totals.lastDay !== totals.firstDay ? ` 至 ${totals.lastDay}` : ""}
            </span>
          </Stat>
        </dl>
        <PillTabs
          size="sm"
          layoutId="monitor-range"
          label="时间窗"
          active={data.range}
          items={(Object.keys(MONITOR_RANGE_LABELS) as Array<keyof typeof MONITOR_RANGE_LABELS>).map((key) => ({
            key,
            label: MONITOR_RANGE_LABELS[key],
            to: monitorHref(data.key, view, { range: key }),
            prefetch: "intent" as const,
          }))}
        />
      </div>
      <p className="mt-3 border-t border-line-soft pt-2.5 text-[12px] leading-relaxed text-ink-4">
        基于已抽取公开披露样本（共 <span className="num font-semibold text-ink-3">{totals.windowEvents.toLocaleString("zh-CN")}</span> 条），原文未披露字段留空不推算；图中数值只统计原文明确写出的金额与税率。
      </p>
    </section>
  );
}

/** 生效中的筛选：每个胶囊点掉一项，最后一个清掉全部（时间窗保留）。 */
function FilterChips({ data, view }: { data: MonitorOverviewResponse; view: MonitorView }) {
  if (!hasFilters(view)) return null;
  const chip = "chip gap-1.5 hover:border-line-strong hover:text-ink";
  return (
    <div className="mb-3 flex flex-wrap items-center gap-1.5">
      <span className="text-[12px] text-ink-4">筛选</span>
      {view.dim && (
        <IntentLink to={monitorHref(data.key, view, { dim: null })} className={chip} title="取消维度筛选">
          {data.dimensions.find((dimension) => dimension.type === view.dim)?.label ?? view.dim}
          <span aria-hidden="true">×</span>
        </IntentLink>
      )}
      {view.country && (
        <IntentLink to={monitorHref(data.key, view, { country: null })} className={chip} title="取消国家筛选">
          {countryName(view.country)} <span className="num text-ink-4">{view.country}</span>
          <span aria-hidden="true">×</span>
        </IntentLink>
      )}
      {view.kw && (
        <IntentLink to={monitorHref(data.key, view, { kw: null })} className={`${chip} max-w-[16em]`} title="取消关键词筛选">
          <span className="truncate">词：{view.kw}</span>
          <span aria-hidden="true">×</span>
        </IntentLink>
      )}
      {view.entity && (
        <IntentLink to={monitorHref(data.key, view, { entity: null })} className={`${chip} max-w-[16em]`} title="取消主体筛选">
          <span className="truncate">{data.topEntities.find((entity) => entity.slug === view.entity)?.name ?? view.entity}</span>
          <span aria-hidden="true">×</span>
        </IntentLink>
      )}
      <IntentLink to={monitorHref(data.key, view, { dim: null, country: null, kw: null, entity: null })} className="ml-1 text-[12px] text-ink-4 underline decoration-line-strong underline-offset-2 hover:text-accent">
        清除筛选
      </IntentLink>
    </div>
  );
}

/** 四块图 + 明细。`scoreMode` 由主题的评分档决定（勒索与关税都是专用业务分）。 */
export function MonitorBoard({ data, scoreMode }: { data: MonitorOverviewResponse; scoreMode: TopicScoreMode }) {
  const view = viewOf(data);
  const range = MONITOR_RANGE_LABELS[data.range];
  const href = (page: number) => monitorHref(data.key, view, { page });
  const first = (data.page - 1) * data.pageSize + 1;
  const last = first + data.items.length - 1;
  return (
    <>
      <div className="space-y-3">
        <Panel title="维度切分" hint={`${range}内按业务维度分类，点一张卡片只看这一类`}>
          <DimensionStrip dimensions={data.dimensions} view={view} monitorKey={data.key} />
        </Panel>
        <div className="grid gap-3 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
          <TrendChart trend={data.trend} metrics={data.metrics} totals={data.totals} rangeLabel={range} />
          <WordCloudChart keywords={data.keywords} entities={data.topEntities} view={view} monitorKey={data.key} />
        </div>
        <WorldMapChart countries={data.countries} view={view} monitorKey={data.key} rangeLabel={range} />
      </div>

      <section className="mt-6" aria-label="命中明细">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
          <h2 className="text-[14px] font-semibold text-ink">命中明细</h2>
          <span className="num text-[12.5px] text-ink-4">
            {data.totals.events === 0 ? "共 0 条" : `第 ${first}–${last} 条 · 共 ${data.totals.events.toLocaleString("zh-CN")} 条`}
          </span>
        </div>
        <FilterChips data={data} view={view} />
        {data.items.length === 0 ? (
          <div className="lg:card">
            <EmptyState
              title="这个条件下还没有抽取到的条目"
              action={
                hasFilters(view) ? (
                  <IntentLink to={monitorHref(data.key, view, { dim: null, country: null, kw: null, entity: null })} className="text-[13px] font-medium text-accent hover:underline">
                    清除筛选
                  </IntentLink>
                ) : undefined
              }
            >
              换一个时间窗，或者清掉筛选再看。看板只统计已抽取的公开披露样本，没有抽取结果的条目不会出现在这里。
            </EmptyState>
          </div>
        ) : (
          <DayList items={data.items} scoreMode={scoreMode} />
        )}
        <Pagination page={data.page} pageCount={data.pageCount} href={href} />
      </section>
    </>
  );
}
