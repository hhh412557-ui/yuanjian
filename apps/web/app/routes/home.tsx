import { useEffect, useState } from "react";
import { redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/home";
import type { TimelineResponse } from "@yuanjian/contracts/site";
import { apiGet, cachedPage, loadOr404 } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { filterParams, itemListLd, listPath, pageMeta, readFilters, siteLd } from "../lib/seo";
import type { Screen } from "../components/shell/screens";
import { Timeline } from "../features/feed/Timeline";
import { HotTopics } from "../features/feed/HotTopics";
import { ActiveFilters, CategoryTabs, FeedBar, SearchField } from "../features/feed/Filters";
import { QuestionnaireGate } from "../features/trial/QuestionnaireGate";
import { finishOnboarding, resetOnboarding, useOnboardingState } from "../lib/local-state";

export const handle: Screen = { tab: "featured", name: "精选" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

/** The HttpOnly cookie the questionnaire sets; the web process sees it, the browser script cannot. */
const PROFILE_COOKIE = "yuaneye_mcp_profile";

/**
 * 首屏要不要问卷：服务端用同一个 Cookie 直接问 api（几十毫秒），HTML 出来就是最终的样子。
 * 以前首页先渲染问卷、等浏览器端校验完画像再画信息流，首屏等于白等一次往返。
 */
export interface ProfileCheck {
  state: "valid" | "revoked" | "unknown";
  themes: string[];
}

const UNKNOWN_PROFILE: ProfileCheck = { state: "unknown", themes: [] };

async function readProfile(request: Request): Promise<ProfileCheck> {
  const cookie = request.headers.get("cookie") ?? "";
  if (!new RegExp(`(?:^|;\\s*)${PROFILE_COOKIE}=`).test(cookie)) return UNKNOWN_PROFILE;
  try {
    const profile = await apiGet<{ themes?: unknown }>("/api/site/mcp-profile", { headers: { cookie }, signal: request.signal });
    return { state: "valid", themes: Array.isArray(profile.themes) ? profile.themes.filter((theme): theme is string => typeof theme === "string") : [] };
  } catch (error) {
    if (request.signal.aborted) return UNKNOWN_PROFILE;
    // 画像被撤销（404）就如实回到问卷；api 抖一下不该把整页变成错误页，按未校验处理。
    return (error as { status?: number }).status === 404 ? { state: "revoked", themes: [] } : UNKNOWN_PROFILE;
  }
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q");
  // Search lives on /all; keep the parameters so old links still land on results.
  if (q && q.trim()) throw redirect(`/all${url.search}`);
  const filters = readFilters(url.searchParams);
  const upstream = new Headers();
  // 信息流和画像校验同时发出去，首屏只等最慢的那一个。
  try {
    const [data, profile] = await Promise.all([
      loadOr404<TimelineResponse>(listPath("/api/site/timeline", filterParams(filters)), { responseHeaders: upstream, signal: request.signal }),
      readProfile(request),
    ]);
    // 这份 HTML 随读者的画像 Cookie 而变，共享缓存必须按 Cookie 分桶，不能把已画像读者的页面发给新访客。
    return cachedPage(60, { data, filters, profile }, upstream, { Vary: "Cookie" });
  } catch (error) {
    if (request.signal.aborted) throw error;
    if (error instanceof Response && error.status >= 300 && error.status < 400) throw error;
    return { data: null, filters, profile: UNKNOWN_PROFILE, offline: true as const };
  }
}

export function meta({ loaderData }: Route.MetaArgs) {
  const path = listPath("/", loaderData ? filterParams(loaderData.filters) : {});
  const titles = loaderData?.data?.cards.map((c) => c.item.title) ?? [];
  return pageMeta({ path, jsonLd: path === "/" ? [...siteLd(), itemListLd("/", "精选", titles)] : undefined });
}

// Keep an already verified reader visible on same-document offline returns.
// A reload starts fresh and checks revocation again; no credential or validity is persisted.
let verifiedTopics: string | null = null;

export default function Home() {
  const { data, filters, profile } = useLoaderData<typeof loader>();
  const onboarding = useOnboardingState();
  // 服务端已用画像 Cookie 证实过，就按「已完成初始化」算：HTML 里本来就有信息流，水合时不能又退回问卷。
  const onboarded = onboarding.completed || profile.state === "valid";
  const [revoked, setRevoked] = useState(profile.state === "revoked");
  const topicsKey = onboarding.topics.join(",");

  useEffect(() => {
    if (profile.state === "revoked") {
      verifiedTopics = null;
      resetOnboarding(profile.themes);
      setRevoked(true);
      return;
    }
    if (profile.state === "valid") {
      // Cookie 只会在问卷完成后下发；浏览器本地状态丢了（清过站点数据）就补回来，别让人再做一遍。
      if (!onboarding.completed) finishOnboarding(profile.themes);
      return;
    }
    if (!onboarding.completed) return;
    // 没有画像 Cookie 却记得自己初始化过（换了浏览器、Cookie 过期或被撤销）：复核一次，但不挡住信息流。
    if (verifiedTopics === topicsKey) return;
    const controller = new AbortController();
    fetch("/api/site/mcp-profile", { credentials: "same-origin", cache: "no-store", signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        if (response.ok) {
          verifiedTopics = topicsKey;
          return;
        }
        if (response.status === 404) {
          verifiedTopics = null;
          resetOnboarding(onboarding.topics);
          setRevoked(true);
        }
      })
      .catch(() => {
        // 读不到画像不影响阅读公开内容：下次访问再复核。
      });
    return () => controller.abort();
  }, [onboarding.completed, topicsKey, profile.state, profile.themes]);

  if (!onboarded || revoked) return <QuestionnaireGate />;
  if (!data) return <div className="flex min-h-[70vh] items-center justify-center px-4 py-16 text-center"><div><h1 className="text-[20px] font-semibold text-ink">信息流暂时不可用</h1><p className="mt-2 text-[13.5px] leading-relaxed text-ink-3">主题初始化已经完成，稍后重新加载即可继续阅读。</p></div></div>;
  const title = filters.tag ? `#${filters.tag}` : "精选";
  return (
    <div className="pb-6">
      {/* Phones: the bar (精选 | 全部, filter, search), the filter in use, today's hot topics, the feed. */}
      <FeedBar base="/" category={filters.category} channel={filters.channel} />
      <ActiveFilters base="/" category={filters.category} channel={filters.channel} tag={filters.tag} />
      <div className="hidden lg:block">
        <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">{title}</h1>
        <div className="mb-5 mt-4 flex items-center justify-between gap-4">
          <CategoryTabs base="/" category={filters.category} channel={filters.channel} layoutId="home-cat-desk" className="min-w-0" />
          <SearchField keep={{ category: filters.category }} />
        </div>
      </div>

      {data.hot && <HotTopics entries={data.hot} />}

      <Timeline initial={data} filters={data.filters} />
    </div>
  );
}
