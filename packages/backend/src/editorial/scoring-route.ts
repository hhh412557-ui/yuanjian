// 信源 → 评分档。单独成文件是为了让「路由」能脱离 worker 的被测：analyze.ts 会拉起整个管线
// （队列、模型、回执），而档位判定只依赖行业相关性档里那份信源绑定。
//
// 专用档的信源绑定不另抄一份清单：关务与石化化纤的口径就是 industry-relevance.ts 里那份
// whole + titled 列表——主题怎么筛，就怎么评分，两处不会漂。勒索档没有行业相关性档，
// 按信源标签路由（sources.json 的「勒索情报」）。没命中任何一条就是通用档，主站行为零改动。
//
// 两类源两条路，都不能只看信源 id：
//   · 整源垂类（whole：行业协会、海关署公告栏目、行情适配器）默认放行，但**命中本档排除词的除外**——
//     招聘、外事礼节、系统维护、执法个案这类条目给它们跑一次专用评分是白花钱，还会污染档内分布；
//   · 混合源（titled：BBC、卫报、NPR、发改委、统计局、CBP 新闻室、WTO）**不得整源放行**，
//     必须标题命中该源自己的那条词，否则回落到通用档——一档国际新闻里顺手提到油价，
//     不该按石化口径拿一个业务分。
import { isScoringProfile, type ScoringProfileKey } from "@yuanjian/industry/scoring-profiles";
import { INDUSTRY_PROFILES, type IndustryProfile, type IndustryTitleRule } from "../publication/industry-relevance.ts";

export interface RouteArticle {
  /** 原文标题（分析输入里的 title 就是原名）：混合源靠它判断这条到底在讲什么。 */
  title: string;
  /** 摘要：规则级排除词在 SQL 里看 search_text（标题+摘要），这里尽量对齐。 */
  excerpt?: string | null;
  source: { id: string; tags?: readonly string[] };
}

// PostgreSQL 的 `~*` 是大小写无关；编译一次即可，路由在每篇文章的热路径上。
const compiled = new Map<string, RegExp>();

function matches(pattern: string, text: string): boolean {
  let re = compiled.get(pattern);
  if (!re) compiled.set(pattern, (re = new RegExp(pattern, "i")));
  return re.test(text);
}

/** 混合源里属于这一条规则的绑定（一个源在同一个档里只可能有一条）。 */
function ruleFor(profile: IndustryProfile, sourceId: string): IndustryTitleRule | null {
  return profile.titled.find((rule) => rule.sources.includes(sourceId)) ?? null;
}

/**
 * 这个源、这篇材料该不该按本档的口径评分。与 industryProfileCondition 的 SQL 同义：
 * 档级排除词（政策类档只看标题，其余看标题+摘要）+ 整源放行或标题命中。
 */
function routedTo(profile: IndustryProfile, article: RouteArticle): boolean {
  const title = article.title ?? "";
  // 档级排除词的作用域跟着 excludeOnTitle 走：政策档只看标题，免得摘要里的「罚款」「查获」
  // 把政策原文一起剔掉；其余档看标题+摘要，与 SQL 的 search_text 对齐。
  const scope = profile.excludeOnTitle ? title : `${title}\n${article.excerpt ?? ""}`;
  if (profile.exclude && matches(profile.exclude, scope)) return false;
  if (profile.whole.includes(article.source.id)) return true;
  const rule = ruleFor(profile, article.source.id);
  if (!rule) return false;
  if (!matches(rule.pattern, title)) return false;
  return !(rule.exclude && matches(rule.exclude, scope));
}

export function scoringProfileOf(article: RouteArticle): ScoringProfileKey {
  for (const name of Object.keys(INDUSTRY_PROFILES)) {
    if (!isScoringProfile(name)) continue;
    if (routedTo(INDUSTRY_PROFILES[name]!, article)) return name;
  }
  if (article.source.tags?.includes("勒索情报")) return "ransomware-monitor";
  return "general";
}

/**
 * 这一档可能接手的信源：整源 + 混合源（勒索档按标签）。批量任务拿它取候选集，逐篇仍要过
 * `scoringProfileOf`——混合源里没命中标题的条目会回落通用档，不能在这里就算作本档成员。
 */
export function deskSourceIds(
  profile: ScoringProfileKey,
  sources: ReadonlyArray<{ id: string; tags?: readonly string[] }>,
): string[] {
  if (profile === "general") return [];
  if (profile === "ransomware-monitor") return sources.filter((s) => s.tags?.includes("勒索情报")).map((s) => s.id);
  const bound = INDUSTRY_PROFILES[profile];
  if (!bound) return [];
  const ids = new Set<string>([...bound.whole, ...bound.titled.flatMap((rule) => rule.sources)]);
  return sources.filter((s) => ids.has(s.id)).map((s) => s.id);
}
