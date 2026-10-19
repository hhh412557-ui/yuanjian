import { useEffect, useState } from "react";
import { redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/home";
import type { TimelineResponse } from "@yuanjian/contracts/site";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { filterParams, itemListLd, listPath, pageMeta, readFilters, siteLd } from "../lib/seo";
import type { Screen } from "../components/shell/screens";
import { Timeline } from "../features/feed/Timeline";
import { HotTopics } from "../features/feed/HotTopics";
import { ActiveFilters, CategoryTabs, FeedBar, SearchField } from "../features/feed/Filters";
import { QuestionnaireGate } from "../features/trial/QuestionnaireGate";
import { resetOnboarding, useOnboardingState } from "../lib/local-state";

export const handle: Screen = { tab: "featured", name: "精选" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q");
  // Search lives on /all; keep the parameters so old links still land on results.
  if (q && q.trim()) throw redirect(`/all${url.search}`);
  const filters = readFilters(url.searchParams);
  const upstream = new Headers();
  try {
    const data = await loadOr404<TimelineResponse>(listPath("/api/site/timeline", filterParams(filters)), { responseHeaders: upstream, signal: request.signal });
    return cachedPage(60, { data, filters }, upstream);
  } catch (error) {
    if (request.signal.aborted) throw error;
    if (error instanceof Response && error.status >= 300 && error.status < 400) throw error;
    return { data: null, filters, offline: true as const };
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
  const { data, filters } = useLoaderData<typeof loader>();
  const onboarding = useOnboardingState();
  const [profileStatus, setProfileStatus] = useState<"checking" | "valid" | "invalid" | "error">(onboarding.completed ? "checking" : "invalid");
  const topicsKey = onboarding.topics.join(",");

  useEffect(() => {
    if (!onboarding.completed) {
      setProfileStatus("invalid");
      return;
    }
    const controller = new AbortController();
    setProfileStatus(verifiedTopics === topicsKey ? "valid" : "checking");
    fetch("/api/site/mcp-profile", { credentials: "same-origin", cache: "no-store", signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        if (response.ok) {
          verifiedTopics = topicsKey;
          setProfileStatus("valid");
          return;
        }
        if (response.status === 404) {
          verifiedTopics = null;
          resetOnboarding(onboarding.topics);
          setProfileStatus("invalid");
          return;
        }
        setProfileStatus("error");
      })
      .catch(() => {
        if (!controller.signal.aborted) setProfileStatus(verifiedTopics === topicsKey ? "valid" : "error");
      });
    return () => controller.abort();
  }, [onboarding.completed, topicsKey]);

  if (!onboarding.completed || profileStatus === "invalid") return <QuestionnaireGate />;
  if (profileStatus === "checking") return <div className="flex min-h-[70vh] items-center justify-center px-4 py-16 text-center"><p className="text-[13.5px] text-ink-3">正在校验主题画像…</p></div>;
  if (profileStatus === "error") return <div className="flex min-h-[70vh] items-center justify-center px-4 py-16 text-center"><div><h1 className="text-[20px] font-semibold text-ink">主题画像暂时无法校验</h1><p className="mt-2 text-[13.5px] leading-relaxed text-ink-3">请刷新页面重试，或重新完成主题初始化。</p></div></div>;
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
