// 主体进展分类榜（PRD §5.3）：参照热点榜的紧凑榜单，顶部按六类主体与时间窗切换，
// 每行是一个主体近期的动态数、最新一条进展与关联维度；点进 /entities/:slug 看完整脉络。
//
// 查询参数原样透传给接口，由接口判 400——界面另判一遍只会造出第二套口径。
import { isRouteErrorResponse, Link, useLoaderData, useRouteError } from "react-router";
import { ENTITY_TYPES, ENTITY_TYPE_LABELS, MONITOR_RANGE_LABELS, type EntityBoardEntry, type EntityBoardResponse, type MonitorRange } from "@yuanjian/contracts/site";
import { withSubject } from "@yuanjian/site";
import type { Route } from "./+types/entities";
import { IntentLink } from "../components/ui/IntentLink";
import { Badge } from "../components/ui/Badge";
import { EmptyState } from "../components/ui/Page";
import { PillTabs } from "../components/ui/Tabs";
import { PhoneBar } from "../components/shell/PhoneBar";
import type { Screen } from "../components/shell/screens";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { pageMeta } from "../lib/seo";
import { monthDayTime } from "../lib/format";
import { Pagination } from "../features/feed/DayList";
import { boardViewOf, entityBoardHref } from "../features/entities/params";

export const handle: Screen = { name: "主体进展" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

/** 透传给接口的查询参数。只放行这几个名字：读者的任意一串 query 不会被拼进上游地址。 */
const PASS_THROUGH = ["type", "topic", "range", "page"] as const;

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const query = new URLSearchParams();
  for (const name of PASS_THROUGH) {
    const value = url.searchParams.get(name);
    if (value !== null) query.set(name, value);
  }
  const search = query.size > 0 ? `?${query.toString()}` : "";
  const data = await loadOr404<EntityBoardResponse>(`/api/site/entities${search}`, { signal: request.signal });
  return cachedPage(60, { data });
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [{ title: "主体进展读不出来" }, { name: "robots", content: "noindex" }];
  const { data } = loaderData;
  const range = MONITOR_RANGE_LABELS[data.range];
  const label = data.type ? ENTITY_TYPE_LABELS[data.type] : "全部主体";
  return pageMeta({
    title: `${withSubject("主体进展")}${data.type ? ` · ${label}` : ""}`,
    description: `按主体看演进脉络：${range}内${label}的公开动态数、最新一条进展与所属维度。同一家厂商、一个勒索组织或一种原料的来龙去脉，从一条报道一直钻到它的上下游。`,
    path: "/entities",
    // 类型、时间窗与翻页都是同一份内容的视图：给搜索引擎只留一张干净的地址。
    noindex: !!data.type || data.range !== "30d" || data.page > 1,
  });
}

const RANK_COLOR = ["text-rank-1", "text-rank-2", "text-rank-3"];
const rankColor = (rank: number) => RANK_COLOR[rank - 1] ?? "text-rank-rest";
const pad = (rank: number) => String(rank).padStart(2, "0");

/** 一行：主体、类型、最新一条进展与关联维度；整行点进主体进展页。 */
function Row({ entry, rank }: { entry: EntityBoardEntry; rank: number }) {
  return (
    <li className="group relative grid grid-cols-[30px_minmax(0,1fr)_auto] items-start gap-x-3 px-4 py-3 transition-colors hover:bg-bg-sunk/70 sm:px-5 lg:grid-cols-[44px_minmax(0,1fr)_auto] lg:items-center lg:gap-x-6 lg:px-6 lg:py-3.5 dark:hover:bg-bg-muted/40">
      <span className={`mono text-[16px] font-semibold leading-[24px] lg:text-[17px] ${rankColor(rank)}`} aria-label={`第 ${rank} 位`}>
        {pad(rank)}
      </span>
      <div className="min-w-0">
        <h3 className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[15.5px] font-[650] leading-[1.55] text-ink">
          <IntentLink viewTransition to={`/entities/${encodeURIComponent(entry.slug)}`} className="transition-colors after:absolute after:inset-0 after:content-[''] group-hover:text-accent">
            {entry.name}
          </IntentLink>
          <span className="inline-flex translate-y-[-2px]">
            <Badge>{ENTITY_TYPE_LABELS[entry.type] ?? entry.type}</Badge>
          </span>
        </h3>
        {entry.latestTitle && (
          <p className="mt-0.5 line-clamp-2 text-[13px] leading-[1.65] text-ink-4 lg:line-clamp-1">
            <span className="mr-1.5 text-[12px] font-semibold text-accent">最新进展</span>
            {entry.latestTitle}
          </p>
        )}
        {entry.dimensions.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {entry.dimensions.map((dimension) => (
              <span key={dimension.key} className="chip h-[22px] px-2 text-[11.5px]">
                {dimension.label}
                <span className="num text-ink-4">{dimension.count}</span>
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="flex flex-col items-end gap-1">
        <span className="mono text-[17px] font-semibold leading-none text-ink lg:text-[20px]">{entry.count}</span>
        <span className="whitespace-nowrap text-[11.5px] text-ink-4">{entry.latestAt ? monthDayTime(entry.latestAt) : "—"}</span>
      </div>
    </li>
  );
}

export default function EntitiesPage() {
  const { data } = useLoaderData<typeof loader>();
  const view = boardViewOf(data);
  const range = MONITOR_RANGE_LABELS[data.range];
  const first = (data.page - 1) * data.pageSize + 1;
  const last = first + data.entries.length - 1;
  return (
    <div className="pb-10">
      <PhoneBar
        title="主体进展"
        large
        sub={
          <>
            按主体看脉络：{range}内 <span className="num">{data.total}</span> 个主体
            {data.topic ? ` · ${data.topic.name}` : ""}
          </>
        }
      />
      <header className="hidden flex-wrap items-end justify-between gap-x-6 gap-y-2 pb-5 pt-1 lg:flex">
        <div>
          <div className="text-[12px] font-semibold tracking-[0.08em] text-accent">主体脉络</div>
          <h1 className="mt-1.5 text-[24px] font-bold leading-[1.3] tracking-[-0.01em] text-ink lg:text-[26px]">{withSubject("主体进展")}</h1>
          <p className="mt-1.5 max-w-[640px] text-[13.5px] leading-relaxed text-ink-3">
            同一家厂商、一个勒索组织、一种原料或一部法规，{range}内发生了什么、最新一条是什么。点一个主体看它的完整时间轴，再沿关联主体继续往下钻。
          </p>
        </div>
        {data.total > 0 && (
          <p className="text-[12px] text-ink-4">
            <span className="num">{data.total}</span> 个主体 · 按动态数排序
          </p>
        )}
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <PillTabs
          size="sm"
          layoutId="entity-type"
          label="主体类型"
          active={data.type ?? "all"}
          items={[
            { key: "all", label: "全部", to: entityBoardHref(view, { type: null }), prefetch: "intent" as const },
            ...ENTITY_TYPES.map((type) => ({
              key: type, label: ENTITY_TYPE_LABELS[type], to: entityBoardHref(view, { type }), prefetch: "intent" as const,
            })),
          ]}
        />
        <PillTabs
          size="sm"
          layoutId="entity-range"
          label="时间窗"
          active={data.range}
          items={(Object.keys(MONITOR_RANGE_LABELS) as MonitorRange[]).map((key) => ({
            key, label: MONITOR_RANGE_LABELS[key], to: entityBoardHref(view, { range: key }), prefetch: "intent" as const,
          }))}
        />
      </div>

      {data.entries.length === 0 ? (
        <div className="card rounded-sheet">
          <EmptyState
            title="这个条件下还没有主体"
            action={
              data.type ? (
                <IntentLink to={entityBoardHref(view, { type: null })} className="text-[13px] font-medium text-accent hover:underline">
                  看全部主体
                </IntentLink>
              ) : undefined
            }
          >
            换一个时间窗或类型再看。主体来自已公开条目的分析与监控抽取，没有抽取结果的条目不会出现在榜上。
          </EmptyState>
        </div>
      ) : (
        <section aria-label="主体进展榜">
          <div className="mb-3 flex items-baseline justify-between px-1">
            <h2 className="text-[15px] font-semibold text-ink">
              主体 <span className="num font-normal text-ink-4">No.{pad(first)}–{pad(last)}</span>
            </h2>
            <span className="hidden text-[12px] text-ink-4 lg:block">动态数 · 最新一条进展 · 关联维度</span>
          </div>
          <ol className="card divide-y divide-line-soft overflow-hidden">
            {data.entries.map((entry, index) => (
              <Row key={entry.slug} entry={entry} rank={first + index} />
            ))}
          </ol>
          <Pagination page={data.page} pageCount={data.pageCount} href={(page) => entityBoardHref(view, { page })} />
        </section>
      )}
    </div>
  );
}

/**
 * 400 是「地址里的类型、时间窗或页码不合法」（比如手改了一个不存在的类型）：说清楚，
 * 并给一张干净的榜单地址。其余状态码交回根边界。
 */
export function ErrorBoundary() {
  const error = useRouteError();
  if (!isRouteErrorResponse(error) || error.status !== 400) throw error;
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-2 py-16">
      <div className="max-w-sm text-center">
        <div className="mono text-[12px] text-ink-4">400</div>
        <h1 className="mt-1.5 text-[20px] font-bold text-ink">这个筛选条件读不出来</h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-ink-3">地址里的主体类型、时间窗或页码不在榜单认识的范围内。回到不带筛选的榜单重新选一次即可。</p>
        <Link to="/entities" className="mt-6 inline-flex h-10 items-center rounded-full bg-ink px-5 text-[13.5px] font-semibold text-bg">
          打开完整榜单
        </Link>
      </div>
    </div>
  );
}
