import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { Route } from "./+types/my-feed";
import type { TrialDemoItem } from "@yuanjian/contracts/trial-profile";
import { SITE } from "@yuanjian/site";
import { PhoneBar } from "../components/shell/PhoneBar";
import type { Screen } from "../components/shell/screens";
import { EmptyState, ReadingLayout } from "../components/ui/Page";
import { buttonClass } from "../components/ui/Controls";
import { IconArrowRight, IconRefresh, IconSparkles } from "../components/icons";
import { ALL_TRIAL_THEME_IDS, TRIAL_THEMES } from "../features/trial/data";
import { loadVerifiedMyFeed, type MyFeedLoadResult } from "../features/trial/my-feed";
import { pageMeta } from "../lib/seo";

export const handle: Screen = { tab: "me", name: "我的信息流" };

export function meta(_args: Route.MetaArgs) {
  return pageMeta({ title: "我的信息流", description: `按已验证主题整理的个性化 ${SITE.name} 内容。`, path: "/my-feed", noindex: true });
}

const INITIAL: MyFeedLoadResult = { status: "unavailable" };

function selectedNames(themes: string[]): string[] {
  return TRIAL_THEMES.flatMap((group) => group.themes).filter((theme) => themes.includes(theme.id)).map((theme) => theme.name);
}

function adjustHref(themes: string[]): string {
  const allowed = new Set(ALL_TRIAL_THEME_IDS);
  const selected = [...new Set(themes.filter((theme) => allowed.has(theme)))];
  return selected.length ? `/trial?topics=${encodeURIComponent(selected.join(","))}` : "/trial";
}

function ItemRow({ item, index }: { item: TrialDemoItem; index: number }) {
  const groupName = item.group === "ai" ? "AI 领域" : item.group === "security" ? "网络安全" : "行业动态";
  const day = item.publishedAt?.slice(0, 10);
  return (
    <article className="border-t border-line py-5 first:border-t-0 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-4">
        <span className="num text-[18px] font-semibold text-accent">{String(index + 1).padStart(2, "0")}</span>
        <span className="chip">{groupName}</span>
        <span>{item.themeName}</span>
        {item.categoryLabel && <span className="chip">{item.categoryLabel}</span>}
        {day && <time className="num" dateTime={item.publishedAt ?? undefined}>{day}</time>}
      </div>
      <h2 className="mt-2 text-[18px] font-semibold leading-[1.45] text-ink">{item.title}</h2>
      <div className="mt-2 text-[12px] text-ink-4"><span className="font-medium text-ink-2">{item.source}</span>{item.selected && <span className="ml-2">AI 精选</span>}</div>
      {item.summary && <p className="mt-3 text-[14px] leading-[1.8] text-ink-2">{item.summary}</p>}
      {item.reason && <p className="mt-2 text-[13px] leading-[1.75] text-ink-3"><span className="font-semibold text-ink-2">推荐理由：</span>{item.reason}</p>}
      <Link to={`/items/${item.id}`} className="mt-3 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-accent hover:text-accent-ink">查看内容 <IconArrowRight size={14} /></Link>
    </article>
  );
}

export default function MyFeedPage() {
  const [result, setResult] = useState<MyFeedLoadResult>(INITIAL);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void loadVerifiedMyFeed(fetch, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setResult(next);
      setLoading(false);
    });
    return () => controller.abort();
  }, [retry]);

  const onRetry = () => setRetry((value) => value + 1);
  const retryButton = <button type="button" onClick={onRetry} className={buttonClass("secondary")}><IconRefresh size={15} />重新检查</button>;

  return (
    <ReadingLayout aside={result.status === "ready" ? (
      <section className="border-t border-line pt-3.5">
        <h2 className="text-[12px] font-semibold text-ink-3">已绑定主题</h2>
        <ul className="mt-2.5 space-y-2 text-[13px] leading-[1.65] text-ink-2">{selectedNames(result.themes).map((name) => <li key={name}>{name}</li>)}</ul>
        <Link to={adjustHref(result.themes)} className="mt-4 inline-flex items-center gap-1 text-[12.5px] font-medium text-accent hover:text-accent-ink">调整主题 <IconArrowRight size={14} /></Link>
      </section>
    ) : undefined}>
      <PhoneBar back={{ to: "/more", label: "我的" }} title="我的信息流" />
      <header className="border-b border-line pb-4 pt-3 lg:pt-1">
        <p className="flex items-center gap-1.5 text-[12px] font-semibold text-accent"><IconSparkles size={14} />个性化内容</p>
        <h1 data-page-title="" className="mt-2 text-[25px] font-semibold leading-[1.3] text-ink">我的信息流</h1>
        <p className="mt-1.5 text-[13px] leading-[1.7] text-ink-3">根据已绑定的关注主题整理，包含 AI、网络安全和行业动态内容。</p>
      </header>

      {loading ? <p role="status" className="py-8 text-[13px] text-ink-3">正在核对主题并整理内容…</p> : result.status === "unbound" ? (
        <EmptyState title="当前浏览器尚未绑定主题画像" action={<Link to="/trial" className={buttonClass("primary")}>设置关注主题 <IconArrowRight size={15} /></Link>}>
          先完成主题设置并确认绑定，之后这里会显示与你相关的信息流。
        </EmptyState>
      ) : result.status === "unavailable" ? (
        <EmptyState title="暂时无法读取个性信息流" action={retryButton}>主题校验或内容读取暂时不可用，请稍后重试。</EmptyState>
      ) : result.items.length ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3 text-[12px] text-ink-4">
            <span>按 {selectedNames(result.themes).join("、")} 整理 · {result.items.length} 条</span>
            {result.missing.length > 0 && <span>{result.missing.length} 个主题暂无内容</span>}
            <button type="button" onClick={onRetry} className="inline-flex items-center gap-1 text-ink-3 hover:text-accent" aria-label="刷新信息流" title="刷新信息流"><IconRefresh size={15} /></button>
          </div>
          <div className="mt-6 border-b border-line">{result.items.map((item, index) => <ItemRow key={item.id} item={item} index={index} />)}</div>
        </>
      ) : (
        <EmptyState title="当前主题暂时没有匹配内容" action={<Link to={adjustHref(result.themes)} className={buttonClass("secondary")}><IconRefresh size={15} />调整主题</Link>}>
          已完成主题校验。你可以稍后重试，或调整关注主题。
        </EmptyState>
      )}
    </ReadingLayout>
  );
}
