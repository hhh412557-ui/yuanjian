// 主体进展页（PRD §5.3）：/entities/:slug。头部是主体画像与维度分布，中间是按事件聚簇去重后的
// 进展时间轴，底部是关联主体——点一个关联主体就换到这个地址，可以一直往下钻。
//
// 数据只经 `/api/site/entities/:slug` 取；网页不碰数据库。已并走的主体由接口回 308，这里
// 跟着跳（loadOr404 的 merged 回调），读者手里的旧地址不会 404。
import { isRouteErrorResponse, Link, useLoaderData, useRouteError } from "react-router";
import { ENTITY_TYPE_LABELS, type EntityDetailResponse } from "@yuanjian/contracts/site";
import { SITE } from "@yuanjian/site";
import type { Route } from "./+types/entity";
import { IntentLink } from "../components/ui/IntentLink";
import { Badge } from "../components/ui/Badge";
import { EmptyState } from "../components/ui/Page";
import { PhoneBar } from "../components/shell/PhoneBar";
import type { Screen } from "../components/shell/screens";
import { IconArrowLeft } from "../components/icons";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { breadcrumbLd, pageMeta } from "../lib/seo";
import { monthDay, monthDayTime } from "../lib/format";
import { DayList, Pagination } from "../features/feed/DayList";
import { detailViewOf, entityHref, toggleDim } from "../features/entities/params";

export const handle: Screen = { name: "主体进展" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

const PASS_THROUGH = ["dim", "page"] as const;

export async function loader({ params, request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const query = new URLSearchParams();
  for (const name of PASS_THROUGH) {
    const value = url.searchParams.get(name);
    if (value !== null) query.set(name, value);
  }
  const search = query.size > 0 ? `?${query.toString()}` : "";
  const data = await loadOr404<EntityDetailResponse>(`/api/site/entities/${encodeURIComponent(params.slug)}${search}`, {
    signal: request.signal,
    merged: (slug) => `/entities/${encodeURIComponent(slug)}`,
  });
  return cachedPage(60, { data });
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [{ title: "主体不存在" }, { name: "robots", content: "noindex" }];
  const { data } = loaderData;
  const latest = data.items[0]?.title;
  return pageMeta({
    title: `${data.name} · 主体进展`,
    description: latest
      ? `${data.name}（${ENTITY_TYPE_LABELS[data.type] ?? data.type}）的公开报道与进展脉络：共 ${data.totals.count} 条动态，最新一条是《${latest}》。`
      : `${data.name}（${ENTITY_TYPE_LABELS[data.type] ?? data.type}）的进展脉络与关联主体。`,
    path: `/entities/${encodeURIComponent(data.slug)}`,
    noindex: !!data.filters.dim || data.page > 1,
    jsonLd: breadcrumbLd([
      { name: SITE.name, path: "/" },
      { name: "主体进展", path: "/entities" },
      { name: data.name, path: `/entities/${encodeURIComponent(data.slug)}` },
    ]),
  });
}

/** 维度分布条：每一条都能点成筛选，已经生效的那一条再点一次取消。 */
function DimensionStrip({ data }: { data: EntityDetailResponse }) {
  const view = detailViewOf(data);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[12px] text-ink-4">维度</span>
      <IntentLink
        to={entityHref(data.slug, view, { dim: null })}
        aria-current={view.dim === null ? "true" : undefined}
        className={`chip ${view.dim === null ? "border-accent/45 bg-accent-soft text-accent" : ""}`}
      >
        全部 <span className="num text-[11px] text-ink-4">{data.totals.count}</span>
      </IntentLink>
      {data.dimensions.map((dimension) => {
        const active = view.dim === dimension.type;
        return (
          <IntentLink
            key={dimension.type}
            to={entityHref(data.slug, view, toggleDim(view, dimension.type))}
            aria-current={active ? "true" : undefined}
            title={`${dimension.label} · ${dimension.count} 条（占 ${Math.round(dimension.share * 100)}%）`}
            className={`chip ${active ? "border-accent/45 bg-accent-soft text-accent" : ""}`}
          >
            {dimension.label}
            <span className="num text-[11px] text-ink-4">{dimension.count}</span>
          </IntentLink>
        );
      })}
    </div>
  );
}

export default function EntityPage() {
  const { data } = useLoaderData<typeof loader>();
  const view = detailViewOf(data);
  const range = data.totals.firstAt && data.totals.lastAt
    ? `${monthDay(data.totals.firstAt)} – ${monthDay(data.totals.lastAt)}`
    : "—";
  return (
    <div className="pb-10">
      <PhoneBar back={{ to: "/entities", label: "主体进展" }} title={data.name} />
      <header className="pb-4 pt-3 lg:pt-1">
        <Link to="/entities" className="hidden items-center gap-1.5 py-2 text-[13px] text-ink-3 transition-colors hover:text-accent lg:inline-flex">
          <IconArrowLeft size={14} /> 主体进展
        </Link>
        <div className="card p-4 lg:p-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge>{ENTITY_TYPE_LABELS[data.type] ?? data.type}</Badge>
            <span className="num text-[12px] text-ink-4">{data.totals.count} 条动态</span>
            <span className="text-[12px] text-ink-4">· {range}</span>
          </div>
          <h1 data-page-title="" className="mt-2 text-[24px] font-bold leading-[1.3] tracking-[-0.01em] text-ink lg:text-[26px]">
            {data.name}
          </h1>
          {data.aliases.length > 0 && <p className="mt-1 text-[12.5px] leading-relaxed text-ink-4">又称：{data.aliases.slice(0, 8).join("、")}</p>}
          {data.description && <p className="mt-2 max-w-[760px] text-[13.5px] leading-[1.75] text-ink-3">{data.description}</p>}
          {data.dimensions.length > 0 && (
            <div className="mt-3.5 border-t border-line-soft pt-3">
              <DimensionStrip data={data} />
            </div>
          )}
        </div>
      </header>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,280px)]">
        <section aria-label="进展脉络">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
            <h2 className="text-[15px] font-semibold text-ink">进展脉络</h2>
            <span className="num text-[12.5px] text-ink-4">
              {data.filters.dim
                ? `${data.dimensions.find((d) => d.type === data.filters.dim)?.label ?? data.filters.dim} · 第 ${data.page} / ${data.pageCount} 页`
                : `第 ${data.page} / ${data.pageCount} 页`}
            </span>
          </div>
          {data.filters.dim && (
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              <span className="text-[12px] text-ink-4">筛选</span>
              <IntentLink to={entityHref(data.slug, view, { dim: null })} className="chip hover:border-line-strong hover:text-ink" title="取消维度筛选">
                {data.dimensions.find((d) => d.type === data.filters.dim)?.label ?? data.filters.dim}
                <span aria-hidden="true">×</span>
              </IntentLink>
            </div>
          )}
          {data.items.length === 0 ? (
            <div className="lg:card">
              <EmptyState
                title="这个维度下还没有公开条目"
                action={
                  data.filters.dim ? (
                    <IntentLink to={entityHref(data.slug, view, { dim: null })} className="text-[13px] font-medium text-accent hover:underline">
                      看全部进展
                    </IntentLink>
                  ) : undefined
                }
              >
                {data.totals.count === 0
                  ? "这个主体目前还没有公开条目。等它的报道被收录、并被判定为公开，就会出现在这里。"
                  : "换一个维度，或者点掉筛选再看。同一事件的多家报道会折叠成一个进展节点。"}
              </EmptyState>
            </div>
          ) : (
            <DayList items={data.items} />
          )}
          <Pagination page={data.page} pageCount={data.pageCount} href={(page) => entityHref(data.slug, view, { page })} />
        </section>

        <aside className="space-y-3">
          <section className="card p-4 lg:p-5" aria-label="关联主体">
            <h2 className="text-[14px] font-semibold text-ink">关联主体</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-ink-4">与它出现在同一批报道里的主体，按共同出现次数排序。点一个继续往下钻。</p>
            {data.related.length === 0 ? (
              <p className="mt-3 text-[12.5px] text-ink-4">还没有共同出现的主体。</p>
            ) : (
              <ul className="mt-3 flex flex-wrap gap-1.5">
                {data.related.map((related) => (
                  <li key={related.slug}>
                    <IntentLink
                      to={`/entities/${encodeURIComponent(related.slug)}`}
                      title={`${related.name} · ${ENTITY_TYPE_LABELS[related.type] ?? related.type} · 共同出现 ${related.count} 次`}
                      className="chip hover:border-accent/45 hover:text-accent"
                    >
                      <span className="max-w-[10em] truncate font-medium">{related.name}</span>
                      <span className="num text-[11px] text-ink-4">{related.count}</span>
                    </IntentLink>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card p-4 lg:p-5" aria-label="口径说明">
            <h2 className="text-[14px] font-semibold text-ink">这里的主体从哪来</h2>
            <p className="mt-1.5 text-[12.5px] leading-[1.75] text-ink-4">
              主体来自行业分类里的预设机构与厂商，以及监控抽取到的组织、品种与漏洞；同一实体的不同写法在后台合并成一条。
              时间轴只统计已公开的条目，同一事件的多家报道折叠成一个进展节点，最新一条在图标的{" "}
              <span className="num">{data.totals.lastAt ? monthDayTime(data.totals.lastAt) : "—"}</span>。
            </p>
          </section>
        </aside>
      </div>

    </div>
  );
}

/** 400 是「地址里的维度或页码不合法」；其余状态码交回根边界（404 页面在那里）。 */
export function ErrorBoundary() {
  const error = useRouteError();
  if (!isRouteErrorResponse(error) || error.status !== 400) throw error;
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-2 py-16">
      <div className="max-w-sm text-center">
        <div className="mono text-[12px] text-ink-4">400</div>
        <h1 className="mt-1.5 text-[20px] font-bold text-ink">这个筛选条件读不出来</h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-ink-3">地址里的维度或页码不在这个主体认识的范围内。回到不带筛选的主体进展页重新选一次即可。</p>
        <Link to="/entities" className="mt-6 inline-flex h-10 items-center rounded-full bg-ink px-5 text-[13.5px] font-semibold text-bg">
          打开主体进展榜
        </Link>
      </div>
    </div>
  );
}
