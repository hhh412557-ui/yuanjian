import type { PublicApiCategoryKey } from "@yuanjian/contracts/taxonomy";
import { feedCategoryLabel } from "@yuanjian/contracts/taxonomy";
import { TRIAL_THEME_COPY } from "@yuanjian/contracts/trial-profile";
import type { CallerProfile } from "./mcp-profile.ts";

export interface ResolvedScope {
  categories: PublicApiCategoryKey[] | null;
  /** 行业主题的相关性档；与 categories 是「或」，各自命中各自的内容。 */
  industryRelevance: string[];
  scope: "profile" | "all";
  applied: boolean;
}

export interface ProfileAnswerContext {
  applied: boolean;
  scope: "profile" | "all";
  themes: string[];
  categories: PublicApiCategoryKey[];
  industryRelevance: string[];
  relaxed: boolean;
  matched: number;
  supplemented: number;
}

export function resolveScope(
  args: { category?: PublicApiCategoryKey | null; scope?: "profile" | "all" },
  profile: CallerProfile | null,
): ResolvedScope {
  if (args.category) return { categories: [args.category], industryRelevance: [], scope: "all", applied: false };
  if (args.scope === "all") return { categories: null, industryRelevance: [], scope: "all", applied: false };
  if (profile?.categories.length || profile?.industryRelevance.length) return {
    categories: [...(profile?.categories ?? [])],
    industryRelevance: [...(profile?.industryRelevance ?? [])],
    scope: "profile",
    applied: true,
  };
  return { categories: null, industryRelevance: [], scope: "all", applied: false };
}

export function profileAnswerLine(context: ProfileAnswerContext): string[] {
  if (!context.applied) return [];
  const labels = [
    ...context.categories.map(feedCategoryLabel),
    ...context.industryRelevance.map((relevance) => TRIAL_THEME_COPY.find((theme) => theme.relevance === relevance)?.name ?? relevance),
  ];
  return [
    `> 已按你的关注方向（${labels.join("、")}）定制；命中 ${context.matched} 条。`,
    ...(context.relaxed ? [`> 你的关注方向今天只有 ${context.matched} 条，已附带其他重要动态 ${context.supplemented} 条。`] : []),
  ];
}

/**
 * 画像命中在前、补足在后地凑够 limit 条，最后统一按时间倒序返回：工具文案写的是「从新到旧」，
 * 拼接出来的顺序（画像 2 条 + 补足 3 条）会变成 12-09、12-08、12-09……，读者一眼就看出来不对。
 * 排序只改展示顺序，matched / relaxed / supplemented 仍是拼接时的统计口径。
 * 没有时间字段的条目（热点榜等）时间视作 0，稳定排序保持原顺序。
 */
export function mergeProfileItems<T extends { id: string; publishedAt?: string | null; discoveredAt?: string | null }>(
  profileItems: T[], allItems: T[], limit: number,
) {
  const seen = new Set<string>();
  const items: T[] = [];
  for (const item of [...profileItems, ...allItems]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
    if (items.length >= limit) break;
  }
  const at = (item: T) => {
    const value = Date.parse(item.publishedAt ?? item.discoveredAt ?? "");
    return Number.isFinite(value) ? value : 0;
  };
  const matched = Math.min(profileItems.length, limit);
  const relaxed = profileItems.length < 3;
  return { items: [...items].sort((a, b) => at(b) - at(a)), matched, relaxed, supplemented: Math.max(0, items.length - matched) };
}
