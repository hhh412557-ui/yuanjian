// 信源 → 评分档。单独成文件是为了让「路由」能脱离 worker 的被测：analyze.ts 会拉起整个管线
// （队列、模型、回执），而档位判定只依赖行业相关性档里那份信源绑定。
//
// 专用档的信源绑定不另抄一份清单：关务与石化化纤的口径就是 industry-relevance.ts 里那份
// whole + titled 列表——主题怎么筛，就怎么评分，两处不会漂。勒索档没有行业相关性档，用同一套
// 范式另写一份（见下）。没命中任何一条就是通用档，主站行为零改动。
//
// 两类源两条路，都不能只看信源 id：
//   · 整源垂类（whole：行业协会、海关署公告栏目、行情适配器）默认放行，但**命中本档排除词的除外**——
//     招聘、外事礼节、系统维护、执法个案这类条目给它们跑一次专用评分是白花钱，还会污染档内分布；
//   · 混合源（titled：BBC、卫报、NPR、发改委、统计局、CBP 新闻室、WTO）**不得整源放行**，
//     必须标题命中该源自己的那条词，否则回落到通用档——一档国际新闻里顺手提到油价，
//     不该按石化口径拿一个业务分。
import { isScoringProfile, type ScoringProfileKey } from "@yuanjian/industry/scoring-profiles";
import { INDUSTRY_PROFILES, type IndustryProfile, type IndustryTitleRule } from "../publication/industry-relevance.ts";

/**
 * 勒索档的信源标签：sources.json 用它标出「这批源会产出勒索内容」，同时是板块主题
 * （industry/topics.json 的 ransomware-intelligence）的成员标签。
 */
export const RANSOMWARE_TAG = "勒索情报";

/**
 * 整源都是勒索口径的专源：人工投递的勒索情报（`ext-ransomware-intel`）与泄露站点跟踪项目
 * （`external-ransomware-leak-sites`，当前停用）。这两类源进来的每一条都按勒索档评分。
 */
export const RANSOMWARE_WHOLE_SOURCES: readonly string[] = ["ext-ransomware-intel", "external-ransomware-leak-sites"];

/**
 * 混合安全源的勒索相关性：标题或摘要必须命中它。
 *
 * BleepingComputer、Unit 42、Sophos X-Ops 都带「勒索情报」标签，但它们一天里大半是漏洞、补丁、
 * 系统更新与别类攻击——整源路由会给这些条目跑一次勒索评分：既拿一个没有意义的业务分，又因为
 * 专用档不坐全站精选的座位（analyze.ts）而让它们彻底掉出首页、网安日报与精选。反过来，真勒索
 * 文章只要标题或摘要点了勒索，仍要按勒索口径评分。
 *
 * 词表覆盖中英文常见表述：家族名（LockBit、Akira、RansomHub、BlackCat/ALPHV、Cl0p、Rhysida、
 * Qilin、Medusa、Black Basta）、赎金与解密器、泄露站点与 RaaS。家族名不取 hive/conti/royal/clop
 * 这类日常词——它们会把 "Royal Bank"、"Hive" 这类标题误判成勒索。
 */
export const RANSOMWARE_PATTERN = "(ransomware|ransom|extortion|extort|decryptor|leak ?site|RaaS"
  + "|勒索软件|勒索病毒|勒索攻击|勒索组织|勒索团伙|勒索情报|勒索|赎金"
  + "|lockbit|akira|ransomhub|blackcat|alphv|cl0p|rhysida|qilin|medusa|black ?basta|play ransomware)";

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

/**
 * 这一条该不该按勒索口径评分。与关务/石化同一范式：整源专源放行，混合源逐篇看标题与摘要；
 * 只是勒索档没有行业相关性档，用信源标签代替那份绑定。
 */
function routedToRansomware(article: RouteArticle): boolean {
  if (RANSOMWARE_WHOLE_SOURCES.includes(article.source.id)) return true;
  if (!article.source.tags?.includes(RANSOMWARE_TAG)) return false;
  // 与 industry-relevance 的 search_text 对齐：标题 + 摘要，任一命中即算。
  return matches(RANSOMWARE_PATTERN, `${article.title ?? ""}\n${article.excerpt ?? ""}`);
}

export function scoringProfileOf(article: RouteArticle): ScoringProfileKey {
  for (const name of Object.keys(INDUSTRY_PROFILES)) {
    if (!isScoringProfile(name)) continue;
    if (routedTo(INDUSTRY_PROFILES[name]!, article)) return name;
  }
  if (routedToRansomware(article)) return "ransomware-monitor";
  return "general";
}

/**
 * 这一档可能接手的信源：整源 + 混合源（勒索档按标签，另加整源专源）。批量任务拿它取候选集，
 * 逐篇仍要过 `scoringProfileOf`——混合源里没命中勒索词的条目会回落通用档，不能在这里就算作
 * 本档成员（否则回填会为它们跑两次专用评分，白花钱还得不到分）。
 */
export function deskSourceIds(
  profile: ScoringProfileKey,
  sources: ReadonlyArray<{ id: string; tags?: readonly string[] }>,
): string[] {
  if (profile === "general") return [];
  if (profile === "ransomware-monitor") {
    return sources.filter((s) => RANSOMWARE_WHOLE_SOURCES.includes(s.id) || s.tags?.includes(RANSOMWARE_TAG)).map((s) => s.id);
  }
  const bound = INDUSTRY_PROFILES[profile];
  if (!bound) return [];
  const ids = new Set<string>([...bound.whole, ...bound.titled.flatMap((rule) => rule.sources)]);
  return sources.filter((s) => ids.has(s.id)).map((s) => s.id);
}
