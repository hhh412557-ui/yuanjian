// 行业监控看板页（PRD §4.4）：/monitors/:key。数据只经 `/api/site/monitors/:key/overview` 取，
// 网页不碰数据库，也不 import 后端代码；查询参数原样透传给接口，由接口判 400/404——
// 界面另判一遍只会造出第二套口径。
import { isRouteErrorResponse, useLoaderData, useLocation, useRouteError, Link } from "react-router";
import { MONITOR_RANGE_LABELS, type MonitorOverviewResponse } from "@yuanjian/contracts/site";
import { SITE, topicScoreMode } from "@yuanjian/site";
import type { Route } from "./+types/monitor";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { breadcrumbLd, pageMeta, titled } from "../lib/seo";
import { PhoneBar } from "../components/shell/PhoneBar";
import type { Screen } from "../components/shell/screens";
import { IconArrowLeft } from "../components/icons";
import { MonitorBoard, MonitorHeader } from "../features/monitor/MonitorBoard";
import { MonitorTabs } from "../features/monitor/MonitorTabs";
import { hasFilters, viewOf } from "../features/monitor/params";

export const handle: Screen = { home: "me" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

/** 透传给接口的查询参数。只放行这几个名字：读者的任意一串 query 不会被拼进上游地址。 */
const PASS_THROUGH = ["range", "dim", "country", "kw", "entity", "page"] as const;

export async function loader({ params, request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const query = new URLSearchParams();
  for (const name of PASS_THROUGH) {
    const value = url.searchParams.get(name);
    if (value !== null) query.set(name, value);
  }
  const search = query.size > 0 ? `?${query.toString()}` : "";
  // 未知域名由接口回 404，非法参数回 400：两种情况都在这里变成对应状态码的页面，不会白屏。
  const data = await loadOr404<MonitorOverviewResponse>(`/api/site/monitors/${encodeURIComponent(params.key)}/overview${search}`, { signal: request.signal });
  return cachedPage(60, { data });
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [{ title: titled("看板不存在") }, { name: "robots", content: "noindex" }];
  const { data } = loaderData;
  const range = MONITOR_RANGE_LABELS[data.range];
  // 筛选组合与翻页都是同一份内容的视图：给搜索引擎只留一张干净的地址。
  const filtered = hasFilters(viewOf(data)) || data.page > 1;
  const description = `${data.topic.name}的${range}监控看板：${data.totals.windowEvents.toLocaleString("zh-CN")} 条已抽取样本，按业务维度、趋势、国家与高频词切分，可逐层下钻到原文。`;
  return pageMeta({
    title: `${data.name}看板`,
    description,
    path: `/monitors/${data.key}`,
    noindex: filtered,
    jsonLd: breadcrumbLd([
      { name: SITE.name, path: "/" },
      { name: data.topic.name, path: `/topics/${data.topic.slug}` },
      { name: `${data.name}看板`, path: `/monitors/${data.key}` },
    ]),
  });
}

export default function MonitorRoute() {
  const { data } = useLoaderData<typeof loader>();
  const topicPath = `/topics/${data.topic.slug}`;
  return (
    <div className="pb-6">
      <PhoneBar back={{ to: topicPath, label: data.topic.name }} title={data.name} />
      <header className="pb-1 pt-3 lg:pt-1">
        <Link to={topicPath} className="hidden items-center gap-1.5 py-2 text-[13px] text-ink-3 transition-colors hover:text-accent lg:inline-flex">
          <IconArrowLeft size={14} /> 返回{data.topic.name}
        </Link>
        <p className="text-[12px] font-semibold tracking-[0.08em] text-accent">行业监控</p>
        <h1 data-page-title="" className="mt-1.5 text-[24px] font-bold leading-[1.3] tracking-[-0.01em] text-ink lg:text-[26px]">
          {data.name}
          <span className="ml-2 whitespace-nowrap text-[15px] font-semibold text-ink-4">看板</span>
        </h1>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-3">
          把{data.topic.name}的公开披露拆成可数的结构：先看它是什么（维度），再看什么时候发生（趋势）、发生在哪（国家）、都在说什么（高频词），最后落到条目原文。
        </p>
      </header>

      <MonitorTabs monitorKey={data.key} active="board" className="mt-4" />
      <div className="mt-4">
        <MonitorHeader data={data} />
      </div>
      <MonitorBoard data={data} scoreMode={topicScoreMode(data.topic.slug)} />
    </div>
  );
}

/**
 * 400 是「地址里的筛选参数不合法」（比如手改了一个不存在的维度）：说清楚，并给一张干净的看板地址。
 * 其它状态码交回根边界（404 页面、503 重试都在那里）。
 */
export function ErrorBoundary() {
  const location = useLocation();
  const error = useRouteError();
  if (!isRouteErrorResponse(error) || error.status !== 400) throw error;
  const key = location.pathname.split("/")[2] ?? "";
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-2 py-16">
      <div className="max-w-sm text-center">
        <div className="mono text-[12px] text-ink-4">400</div>
        <h1 className="mt-1.5 text-[20px] font-bold text-ink">这个筛选条件读不出来</h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-ink-3">地址里的时间窗、维度、国家、关键词或页码不在看板认识的范围内。回到不带筛选的看板重新选一次即可。</p>
        <Link to={`/monitors/${key}`} className="mt-6 inline-flex h-10 items-center rounded-full bg-ink px-5 text-[13.5px] font-semibold text-bg">
          打开完整看板
        </Link>
      </div>
    </div>
  );
}
