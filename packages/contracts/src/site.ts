// First-party site API (/api/site/*). Not a public API: it may evolve with the website,
// but it is served from the same public read layer as v1, RSS and MCP.
import type { CategoryKey, ChannelKey } from "./taxonomy.ts";

export interface SourceRef {
  /** The name readers see (publication/rules.ts publicSourceName), as is every source name here. */
  name: string;
}

export interface MediaView {
  kind: "image" | "video";
  url: string;
  /** Full image for an on-demand viewer; list previews stay small. */
  fullUrl?: string;
  width: number | null;
  height: number | null;
  alt: string | null;
  poster: string | null;
  srcSet?: string;
}

export interface XPostView {
  authorName: string;
  handle: string;
  avatarUrl: string | null;
  avatarSrcSet?: string;
  text: string;
  translation: string | null;
  /** translation: Chinese translation of the quoted post, when it is in another language. */
  quoted: { authorName: string; handle: string; text: string; url: string; translation: string | null } | null;
  media: MediaView[];
}

export interface StoryRef {
  publicId: string;
  title: string;
}

/** What every site answer about an article carries; a card and a page each add the X post in their own form. */
export interface ItemSummary {
  id: string;
  title: string;
  originalTitle: string | null;
  summary: string | null;
  reason: string | null;
  source: SourceRef;
  links: { original: string };
  publishedAt: string | null;
  discoveredAt: string;
  timelineAt: string;
  category: CategoryKey | null;
  tags: string[];
  score: number | null;
  selected: boolean;
  channel: "news" | "x";
  story: StoryRef | null;
  /**
   * 专用评分档的业务分（industry/scoring-profiles.ts）：定制主题用它替代通用 AI 评分。
   * 通用档的条目没有这一项——此时 `score` 仍是它唯一的分。
   */
  domainScore?: DomainScoreView | null;
  /**
   * 条目里的主体（entity_profiles），供卡片直接渲染可点击的主体超链接。只有批量读过
   * article_entities 的出口才带这一项（主体进展页、监控看板、条目详情）；读不到就是没有，
   * 不按标题猜一个出来。
   */
  entities?: EntityRef[];
}

/** 一条定制条目的业务分：档名、0–100 的分，以及构成它的五轴（详情页画条形图）。 */
export interface DomainScoreView {
  profile: string;
  score: number;
  /** 轴键 → 0–10 的整数分；键的顺序与中文标签见 `SCORING_AXES`。 */
  axes: Record<string, number>;
}

/** 业务分的档名中文名，界面上的「业务分 · 关税与合规」用它。 */
export const SCORING_PROFILE_LABELS: Record<string, string> = {
  "customs-compliance": "关税与合规",
  "ransomware-monitor": "勒索威胁",
  petrochemical: "石化化纤",
};

/**
 * 五轴的中文名，界面上的条形图用它。与 industry/scoring-profiles.ts 的 label 一致；
 * 前端只依赖契约包，不直接引 industry 包（那里是服务端代码）。
 */
export const SCORING_AXES: Record<string, { profile: string; order: number; label: string; hint: string }> = {
  impact: { profile: "customs-compliance", order: 1, label: "业务影响度", hint: "是否改变税率、准入、通关成本" },
  binding: { profile: "customs-compliance", order: 2, label: "约束力与权威度", hint: "生效法令高于征求意见与会议通告" },
  relevance: { profile: "customs-compliance", order: 3, label: "货流与涉华相关性", hint: "是否打到中国发货人的货上" },
  urgency: { profile: "customs-compliance", order: 4, label: "时效紧迫性", hint: "是否立即生效、有明确窗口期" },
  actionability: { profile: "customs-compliance", order: 5, label: "可执行明确度", hint: "是否给出税号、税率、清单与流程" },
  severity: { profile: "ransomware-monitor", order: 1, label: "危害与规模", hint: "停摆程度、数据量、赎金规模" },
  credibility: { profile: "ransomware-monitor", order: 2, label: "证据确凿度", hint: "官方确认高于暗网单方宣称" },
  scope: { profile: "ransomware-monitor", order: 3, label: "行业与地域关联", hint: "是否打到我们的同行" },
  exploitability: { profile: "ransomware-monitor", order: 4, label: "入口与手法清晰度", hint: "是否写明 CVE、入口与 TTPs" },
  defensibility: { profile: "ransomware-monitor", order: 5, label: "处置与防护价值", hint: "是否附带补丁、IOC、检测规则" },
  price_signal: { profile: "petrochemical", order: 1, label: "价格与供需信号", hint: "报价、开工率、库存与检修" },
  policy_benefit: { profile: "petrochemical", order: 2, label: "政策与申报价值", hint: "能否直接申报补贴或技改" },
  competitor_move: { profile: "petrochemical", order: 3, label: "竞品实质动作", hint: "扩产、投产、检修、并购" },
  safety_compliance: { profile: "petrochemical", order: 4, label: "安全环保风险", hint: "事故、督察处罚与危化品监管" },
  evidence: { profile: "petrochemical", order: 5, label: "事实数据完整度", hint: "有没有报价、产能数字与公告依据" },
};

/** The fields rendered by a site feed card; full original text lives in the item detail. */
export interface FeedItemSummary extends Pick<ItemSummary, "id" | "title" | "summary" | "reason" | "source" | "publishedAt" | "timelineAt" | "category" | "tags" | "score" | "selected" | "channel" | "domainScore" | "entities"> {
  x: (Pick<XPostView, "authorName" | "handle" | "avatarUrl" | "avatarSrcSet" | "media"> & {
    quoted: Omit<NonNullable<XPostView["quoted"]>, "url"> | null;
  }) | null;
  /**
   * The card's own lead picture, for reports that carry media of their own (a fed board's item with
   * its screenshot). X reports show their post's media under x instead; null leaves a text-only card.
   */
  cover: MediaView | null;
  /**
   * A selected report whose fact is represented by another report (全部动态 and search): that report,
   * so the card can say "同一新闻，精选展示《…》" instead of claiming a seat of its own.
   */
  sameEvent?: { id: string; title: string } | null;
}

export interface GroupInfo {
  factId: string;
  /** Other public sources reporting this same news fact, under the current filters. */
  additionalSourceCount: number;
  /** Distinct public reports of this fact. */
  reportCount: number;
}

export interface TimelineCard {
  key: string;
  anchorAt: string;
  item: FeedItemSummary;
  group: GroupInfo | null;
}

export interface HotStripEntry {
  rank: number;
  title: string;
  heat: number;
  trend: "up" | "down" | "flat" | "new" | "unknown";
  storyPublicId: string | null;
  itemId: string | null;
  participants: HotParticipant[];
  participantCount: number;
}

export interface TimelineFilters {
  channel: ChannelKey;
  category: CategoryKey | null;
  tag: string | null;
}

export interface TimelineResponse {
  filters: TimelineFilters;
  cards: TimelineCard[];
  nextCursor: string | null;
  hot: HotStripEntry[] | null;
  dayCounts: Record<string, number>;
}

export interface PoolResponse {
  filters: TimelineFilters & { q: string | null; tab: "time" | "relevance" };
  items: FeedItemSummary[];
  page: number;
  pageCount: number;
  total: number;
  todayCount: number;
  freshness: string;
}

export interface OutlineEntry {
  id: string;
  text: string;
  level: number;
}

/**
 * An article page (/api/site/items/:id) in one language: Chinese (the article itself or its translation)
 * unless …/original asks for the original. Only the body shown is sent, with its outline.
 */
export interface SiteItemDetail extends ItemSummary {
  /** The post with all its media; its text is the body. */
  x: Omit<XPostView, "text" | "translation"> | null;
  /** Selected, but its fact's seat is held by this report: marked 同新闻, without a reason of its own. */
  sameEvent?: { id: string; title: string } | null;
  readingMode: "full" | "summary-only";
  author: string | null;
  /** Whitelisted HTML of the language shown; the other one is null. */
  body: { zh: string | null; original: string | null; zhKind: "translation" | "original" | null; complete: boolean } | null;
  outline: OutlineEntry[];
  relatedStories: StoryRef[];
  /** The topics the report belongs to. */
  topics: TopicLink[];
  indexable: boolean;
  markdownAvailable: boolean;
  group: GroupInfo | null;
  hasTranslation: boolean;
  bodyLanguage: "zh" | "original";
}

/** A fact's public reports under the list's filters: what "另有 N 家信源报道" opens. */
export interface GroupReport {
  id: string;
  title: string;
  source: SourceRef;
  timelineAt: string;
  originalUrl: string;
}

export interface GroupReportsResponse {
  factId: string;
  reports: GroupReport[];
}

// Hot ranking and stories

/** Home and hot-ranking faces show the same maximum number of editorial participants. */
export const HOT_FACE_LIMIT = 6;

export interface HotParticipant {
  name: string;
  kind: "editorial" | "signal";
  /** Only visible faces carry images: the source's icon or its latest collected X avatar (proxied). */
  iconUrl?: string | null;
  iconSrcSet?: string;
}


export interface HotEntryView {
  rank: number;
  story: StoryRef;
  heat: number;
  trend: "up" | "down" | "flat" | "new" | "unknown";
  trendPct: number | null;
  badges: Array<"surge" | "new" | "rising">;
  participantCount: number;
  sourceCount: number;
  sourceNames: string[];
  participants: HotParticipant[];
  /** Hourly heat over the 24 hours up to the ranking, oldest first; null where no comparable snapshot exists. */
  spark: Array<number | null>;
  /** A card excerpt of the story's AI digest, else its fact statement; full text is on the event page. */
  summary: string | null;
  /** The latest development, one line. */
  latest: string | null;
  /** A picture from the story's public reports (the representative first), for the leading cards. */
  cover: { url: string; srcSet?: string; width: number | null; height: number | null } | null;
}

export interface HotResponse {
  computedAt: string | null;
  windowHours: number;
  entries: HotEntryView[];
}

export interface HeatPoint {
  hour: string;
  heat: number;
  participants: number;
}

export interface StoryReportView {
  id: string;
  title: string;
  summary: string | null;
  source: SourceRef & { firstParty: boolean };
  publishedAt: string;
  selected: boolean;
}

export interface StoryFactView {
  factId: string;
  title: string;
  firstReportAt: string;
  reportCount: number;
  representative: StoryReportView;
}

export interface StoryDetail {
  publicId: string;
  title: string;
  status: "active" | "watching" | "settled";
  reportCount: number;
  sourceCount: number;
  firstReportAt: string | null;
  latestAt: string | null;
  digest: string | null;
  digestUpdatedAt: string | null;
  /** The story's own factual summary, when it has one. */
  summary: string | null;
  /** Without a digest or summary: the summary of the report the story started from. */
  excerpt: { text: string; sourceName: string } | null;
  latest: string | null;
  /** The current public report supplying latest; never inferred from an independently generated digest. */
  latestReport: { id: string } | null;
  whyHot: {
    participants48h: number;
    newParticipants6h: number;
    recentReports24h: number;
    observationComplete: boolean;
    rank: number | null;
  };
  developments: StoryFactView[];
  officialReports: StoryReportView[];
  timeline: StoryReportView[];
  heat: HeatPoint[];
  related: Array<StoryRef & { relation: "storyline" | "related" }>;
  /** The topics its reports belong to, most reports first. */
  topics: TopicLink[];
}

// Reports (daily / weekly / monthly)

import type { ReportKind, SecurityContext } from "./reports.ts";
export type { ReportKind } from "./reports.ts";

export interface ReportCitation {
  security?: SecurityContext;
  itemId: string | null;
  title: string;
  summary: string | null;
  sourceName: string;
  sourceUrl: string;
  sourceIconUrl: string | null;
  sourceIconSrcSet?: string;
  firstParty: boolean;
  /** When the cited report was published, if it is still in the database. */
  publishedAt: string | null;
  /** False once the item was withdrawn; the citation then shows as removed. */
  available: boolean;
  /** A daily entry: other sources that reported the event by the issue's cutoff. */
  otherSources?: number;
  /** A daily entry's other developments of the event, or reports of the launch merged into it (titles only). */
  related?: ReportCitation[];
  /** A daily entry whose event an earlier daily covered: that issue's date. */
  followUp?: string;
}

export interface ReportDetail {
  coverageNotice?: string;
  kind: ReportKind;
  key: string;
  /** The issue's place among the existing issues of its kind, oldest first ("第 N 期"). */
  issueNumber: number;
  title: string;
  generatedAt: string;
  lead: { title: string; leadParagraph: string } | null;
  /** The still-public item the front page leads with (its headline links there). */
  leadItemId: string | null;
  overview: string | null;
  highlights: ReportCitation[];
  /** As edited: daily categories, weekly and monthly themes. */
  sections: Array<{ label: string; summary: string | null; items: ReportCitation[] }>;
  flashes: ReportCitation[];
  /**
   * The front page's picture: from the lead item (a daily's lead, a weekly or monthly's first highlight),
   * else from another public report of that event. Captioned with the story when it is not the lead's own.
   */
  cover: { url: string; srcSet?: string; width: number | null; height: number | null; caption: string | null } | null;
  metrics: Record<string, number>;
  readingMinutes: number;
  prev: string | null;
  next: string | null;
}

export interface ReportIndexEntry {
  key: string;
  issueNumber: number;
  title: string | null;
  count: number;
}

export interface ReportIndexResponse {
  kind: ReportKind;
  items: ReportIndexEntry[];
}

/** The latest report page: its archive selector and the report in one request. */
export interface ReportLatestPage {
  index: ReportNavigationEntry[];
  report: ReportDetail | null;
}

/** A report's archive selector, or one month of the daily archive. */
export interface ReportNavigationResponse {
  items: ReportNavigationEntry[];
}

/** Site-wide facts for the web shell: the changelog red-dot anchor. */
export interface SiteMeta {
  changelogVersion: string;
}

/** One entry of the site's changelog (site/changelog.json), newest first. */
export interface ChangelogRelease {
  date: string;
  time: string;
  kind: "更新" | "优化" | "公告" | "下线";
  title: string;
  body: string[];
  /** A notice readers must act on: drawn in the warning red so it cannot be skimmed past. */
  urgent?: true;
  /** A major release's long form, drawn by the site's own drawing when it ships one; its shape is the site's. */
  feature?: unknown;
}

export interface ChangelogResponse {
  latestVersion: string;
  releases: ChangelogRelease[];
}

/**
 * The about page's contact codes (uploaded in the admin or shipped with the site; null when there is
 * none) and the maker's avatar through the image proxy.
 */
export interface SiteContact {
  wechatQr: string | null;
  feishuQr: string | null;
  makerAvatar: string | null;
}

/** Figures and samples for the about page (site-only; not part of v1). */
export interface SiteStats {
  /** Sources collected from now. */
  sources: number;
  /** Enabled sources by kind: x_search, rss, web_list, mp_account, json_list. */
  sourceKinds: Record<string, number>;
  /** Everything collected and not withdrawn, heat-only sources included. */
  items: number;
  selected: number;
  dailies: number;
  /** The last 24 hours: items found (heat-only sources included), and items that made 精选 (by their place on the timeline). */
  day: { collected: number; selected: number };
  /** Enabled sources in a daily shuffle, for the about page's river: one line per source. */
  sampleSources: Array<{ name: string; kind: string; heatOnly: boolean }>;
  /** The latest 精选, newest first. */
  latest: Array<{ id: string; title: string; source: string }>;
}

export interface StoryFollowup {
  factId: string;
  representative: { id: string; title: string; source: { name: string }; timelineAt: string };
}
export interface StoryFollowupsResponse { items: StoryFollowup[]; more: boolean }

/**
 * A starred item as the site can show it now (/api/site/items/availability, keyed by id). Stars keep the
 * source name of the day they were saved; a public item also brings the name shown today.
 */
export interface ItemAvailability {
  status: "public" | "summary-only" | "unavailable";
  sourceName?: string;
}

// Item feedback (有用 / 没用)

/** A reader's verdict on one report. `null` (in a request) is the click that takes the vote back. */
export type ItemFeedbackVote = "useful" | "not_useful";

/**
 * 「没用」的原因胶囊（PRD §3.1）：单选、可跳过。键是落库的 reason_code，值是界面文字；
 * 服务端用同一份键做白名单，界面不另外抄一遍。
 */
export const ITEM_FEEDBACK_REASONS: Record<string, string> = {
  irrelevant: "与业务无关",
  non_compliance: "普通新闻/非合规",
  duplicate: "内容重复",
  bad_summary: "摘要或分类不准",
  outdated: "时效过旧",
  other: "其他",
};

/** What the bar posts to /api/site/items/:id/feedback (JSON). */
export interface ItemFeedbackRequest {
  /**
   * The browser's own anonymous id (localStorage). The api stores only its salted hash, so the same
   * browser counts once per report without the server being able to recognise the visitor.
   */
  voterId: string;
  vote: ItemFeedbackVote | null;
  reasonCode?: string | null;
  note?: string | null;
  /** The topic the reader was looking at when voting (topic pages); null on the main feed. */
  topicSlug?: string | null;
}

/** The reader's vote as the bar shows it after a submit (the api echoes what it stored). */
export interface ItemFeedbackState {
  vote: ItemFeedbackVote | null;
  reasonCode: string | null;
  note: string | null;
}

/** An issue in the archive and the calendar, numbered in its whole series; closed daily months omit their titles. */
export interface ReportNavigationEntry { key: string; issueNumber: number; title?: string | null; count?: number }

// Topics

export type TopicGroupKey = "company" | "field" | "genre" | "public" | "security" | "industry";

export interface TopicGroup {
  key: TopicGroupKey;
  name: string;
  blurb: string;
}

export interface TopicLink {
  slug: string;
  name: string;
}

/** A mark drawn beside a name: its logo, or a monogram when there is none. */
export interface Brand {
  /** Site-relative logo path, or null when only a monogram is available. */
  src: string | null;
  monogram: string;
  /** Raster marks get a light backing plate in dark mode. */
  raster: boolean;
}

export interface TopicSummary extends TopicLink {
  group: TopicGroupKey;
  definition: string;
  /** Companies: their logo mark where the site has one, else their initial. */
  brand: Brand | null;
  /** Selected reports, one per fact (as v1 and RSS count the selected set). */
  total: number;
  /** Of those, in the last 30 days. */
  recent: number;
  /** Enough content to be listed and indexed. */
  indexable: boolean;
  /** The newest selected report. */
  latest: { title: string; at: string } | null;
}

export interface TopicsResponse {
  groups: TopicGroup[];
  topics: TopicSummary[];
}

/** Phone search only needs links, not the topic pages or full hot ranking. */
export interface SearchSuggestions {
  topics: Array<TopicLink & { group: TopicGroupKey }>;
  hot: Array<{ rank: number; title: string; to: string }>;
}

export interface TopicPage {
  topic: TopicSummary & { groupName: string; /** Every listed report, selected or not. */ poolTotal: number };
  /** The site's modules' parts of the page, under their names; each module's web part draws its own. */
  modules: Record<string, unknown>;
  items: FeedItemSummary[];
  page: number;
  pageCount: number;
  pageSize: number;
}

// 行业监控看板（PRD §4）：勒索与关税两个域的结构化切分、趋势、地图、词云与下钻列表。

/**
 * ISO 3166-1 alpha-2 的 249 个正式国家码，抽取与接口共用这一份。
 *
 * 为什么不用 `/^[A-Z]{2}$/`：两位大写字母里混着一批「不是国家」的码——`EU`（机构）、`ZZ`（未知）、
 * `UK`（英国的非正式写法，正式是 `GB`）、`XK`（用户自定义）。它们能过形状检查，却在地图上找不到
 * 对应的国家，Phase 3B 的世界地图就少一块颜色、多一个点不亮的国家。写进库的必须是能画出来的码。
 */
export const ISO_COUNTRY_CODES: readonly string[] = [
  "AD", "AE", "AF", "AG", "AI", "AL", "AM", "AO", "AQ", "AR", "AS", "AT", "AU", "AW", "AX", "AZ",
  "BA", "BB", "BD", "BE", "BF", "BG", "BH", "BI", "BJ", "BL", "BM", "BN", "BO", "BQ", "BR", "BS",
  "BT", "BV", "BW", "BY", "BZ", "CA", "CC", "CD", "CF", "CG", "CH", "CI", "CK", "CL", "CM", "CN",
  "CO", "CR", "CU", "CV", "CW", "CX", "CY", "CZ", "DE", "DJ", "DK", "DM", "DO", "DZ", "EC", "EE",
  "EG", "EH", "ER", "ES", "ET", "FI", "FJ", "FK", "FM", "FO", "FR", "GA", "GB", "GD", "GE", "GF",
  "GG", "GH", "GI", "GL", "GM", "GN", "GP", "GQ", "GR", "GS", "GT", "GU", "GW", "GY", "HK", "HM",
  "HN", "HR", "HT", "HU", "ID", "IE", "IL", "IM", "IN", "IO", "IQ", "IR", "IS", "IT", "JE", "JM",
  "JO", "JP", "KE", "KG", "KH", "KI", "KM", "KN", "KP", "KR", "KW", "KY", "KZ", "LA", "LB", "LC",
  "LI", "LK", "LR", "LS", "LT", "LU", "LV", "LY", "MA", "MC", "MD", "ME", "MF", "MG", "MH", "MK",
  "ML", "MM", "MN", "MO", "MP", "MQ", "MR", "MS", "MT", "MU", "MV", "MW", "MX", "MY", "MZ", "NA",
  "NC", "NE", "NF", "NG", "NI", "NL", "NO", "NP", "NR", "NU", "NZ", "OM", "PA", "PE", "PF", "PG",
  "PH", "PK", "PL", "PM", "PN", "PR", "PS", "PT", "PW", "PY", "QA", "RE", "RO", "RS", "RU", "RW",
  "SA", "SB", "SC", "SD", "SE", "SG", "SH", "SI", "SJ", "SK", "SL", "SM", "SN", "SO", "SR", "SS",
  "ST", "SV", "SX", "SY", "SZ", "TC", "TD", "TF", "TG", "TH", "TJ", "TK", "TL", "TM", "TN", "TO",
  "TR", "TT", "TV", "TW", "TZ", "UA", "UG", "UM", "US", "UY", "UZ", "VA", "VC", "VE", "VG", "VI",
  "VN", "VU", "WF", "WS", "YE", "YT", "ZA", "ZM", "ZW",
];

const ISO_COUNTRY_SET = new Set(ISO_COUNTRY_CODES);

/** 两位国家码是否在正式清单里（大小写不敏感；`EU`、`ZZ`、`UK` 都不算）。 */
export function isIsoCountryCode(value: string): boolean {
  return ISO_COUNTRY_SET.has(value.trim().toUpperCase());
}

/**
 * 监控域的键。定义在 `industry/monitors.ts`（那里还有每个域的维度闭集、指标与面板），
 * 这里只是把它转给前端：界面不该自己再抄一份域名。
 */
import { MONITORS, type MonitorKey } from "@yuanjian/industry/monitors";
export type { MonitorKey };

/**
 * 监控域 ↔ 主题的映射，取自 `industry/monitors.ts` 的 `topicSlug`：主题页据此决定顶部要不要
 * 「监控看板」这个 Tab，看板据此找回信息流地址。页面里不硬编码 slug，加一个域只改 industry。
 */
export const MONITOR_TOPIC_SLUGS: Readonly<Record<MonitorKey, string>> = {
  ransomware: MONITORS.ransomware.topicSlug,
  customs: MONITORS.customs.topicSlug,
};

const MONITOR_KEYS = Object.keys(MONITOR_TOPIC_SLUGS) as MonitorKey[];

/** 一个主题挂着的监控域；没有看板的主题返回 null（主题页据此决定要不要画双 Tab）。 */
export function monitorKeyOfTopic(slug: string | null | undefined): MonitorKey | null {
  if (!slug) return null;
  return MONITOR_KEYS.find((key) => MONITOR_TOPIC_SLUGS[key] === slug) ?? null;
}

/** 该主题的信息流地址：看板上「信息流」这个 Tab 指向它。 */
export function topicPathOfMonitor(key: MonitorKey): string {
  return `/topics/${MONITOR_TOPIC_SLUGS[key]}`;
}

/** 该监控域看板的地址：主题页上「监控看板」这个 Tab 指向它。 */
export function monitorPath(key: MonitorKey): string {
  return `/monitors/${key}`;
}

/** 看板的时间窗（PRD §4.4）；`all` 是全部历史。 */
export type MonitorRange = "7d" | "30d" | "90d" | "all";

/** 时间窗的展示文字，界面与接口报错共用一份。 */
export const MONITOR_RANGE_LABELS: Record<MonitorRange, string> = {
  "7d": "近 7 天",
  "30d": "近 30 天",
  "90d": "近 90 天",
  all: "全部",
};

/** 一个维度卡片：条目数，与它在当前时间窗内的占比（0–1，三位小数）。 */
export interface MonitorDimensionCount {
  type: string;
  label: string;
  count: number;
  share: number;
}

/**
 * 趋势序列的一天（北京时间）。`metrics` 是按域配置聚合后的数值（金额求和、税率取均值），
 * 当天没有样本时为 null——样本数不够时前端据此降级成频次曲线，而不是画一条 0 的假线。
 */
export interface MonitorTrendPoint {
  day: string;
  count: number;
  metrics: Record<string, number | null>;
  metricSampleCount: number;
}

export interface MonitorCountryCount {
  code: string;
  count: number;
}

export interface MonitorKeywordCount {
  keyword: string;
  count: number;
}

/** 活跃主体（Phase 4 的主体进展页按 slug 打开）。 */
export interface MonitorEntityCount {
  slug: string;
  name: string;
  type: string;
  count: number;
}

export interface MonitorTotals {
  /** 当前全部筛选（含维度）命中的条目数，与下钻列表的总数一致。 */
  events: number;
  /** 只按时间窗与国家/关键词/主体筛出的条目数：维度占比的分母。 */
  windowEvents: number;
  /** 其中带有量化数值的条目数。 */
  metricSamples: number;
  firstDay: string | null;
  lastDay: string | null;
}

/** 看板要画哪几个数值（键、中文名、单位与合并方式，来自 industry/monitors.ts）。 */
export interface MonitorMetricView {
  key: string;
  label: string;
  unit: string;
  /**
   * 同一个桶里有几天时怎么合：金额这类按 `sum`（这段时间一共多少），税率这类按 `avg`（平均多少）。
   * 趋势图按周/月聚桶时必须知道这一条，否则一周的赎金会画成一周里的平均值。
   */
  aggregate: "sum" | "avg";
}

/** 生效中的下钻条件：任何一项都可以空。 */
export interface MonitorFilters {
  dim: string | null;
  country: string | null;
  kw: string | null;
  entity: string | null;
}

export interface MonitorOverviewResponse {
  key: MonitorKey;
  name: string;
  topic: TopicLink;
  range: MonitorRange;
  filters: MonitorFilters;
  metrics: MonitorMetricView[];
  totals: MonitorTotals;
  dimensions: MonitorDimensionCount[];
  trend: MonitorTrendPoint[];
  countries: MonitorCountryCount[];
  keywords: MonitorKeywordCount[];
  topEntities: MonitorEntityCount[];
  items: FeedItemSummary[];
  page: number;
  pageCount: number;
  pageSize: number;
}

// 主体进展（PRD §5）：同一份 entity_profiles / article_entities 的分类榜、详情与关联主体。

/** 主体类型的键，与 `industry/monitors.ts` 的 MONITOR_ENTITY_TYPES、库里 CHECK 的三处一致。 */
import { MONITOR_ENTITY_TYPES, type MonitorEntityType } from "@yuanjian/industry/monitors";

export type EntityType = MonitorEntityType;

export const ENTITY_TYPES: readonly EntityType[] = MONITOR_ENTITY_TYPES;

/** 界面上的类型名：分类榜的 Tab 与卡片上的类型标签共用这一份。 */
export const ENTITY_TYPE_LABELS: Record<EntityType, string> = {
  company: "企业/厂商",
  agency: "政府/监管",
  threat_actor: "攻击组织",
  product_material: "产品/品种",
  industry_sector: "行业/领域",
  regulation_cve: "法规/漏洞",
};

/** 路由与接口共用的一关：认不出来的类型不是「全部」，是坏参数。 */
export function isEntityType(value: string): value is EntityType {
  return (ENTITY_TYPES as readonly string[]).includes(value);
}

/** 卡片上的主体链接：只带渲染一个 `<Link to={/entities/${slug}}>` 所需的字段。 */
export interface EntityRef {
  slug: string;
  name: string;
  type: EntityType;
}

/**
 * 主体 slug 的形状：允许中日韩等文种（原文里的机构名常常没有通行英文写法），不接受空白与标点。
 * 落库（editorial/entity-sync.ts）、读取（publication/entities.ts）与接口参数共用这一条。
 */
export const ENTITY_SLUG = /^[\p{L}\p{N}][\p{L}\p{N}-]{0,63}$/u;

export function isEntitySlug(value: string): boolean {
  return ENTITY_SLUG.test(value);
}

/** 分类榜的一行：主体、动态数、最新一条进展，以及关联维度标签。 */
export interface EntityBoardEntry extends EntityRef {
  /** 时间窗内与该主体相关的公开条目数（按条目计，不按报道源计）。 */
  count: number;
  /** 时间窗内最新一条进展的标题与时间；一条都没有时为 null。 */
  latestTitle: string | null;
  latestAt: string | null;
  /** 关联维度（业务维度键与中文名），按条数取前几个；没有维度信息的条目按分类计。 */
  dimensions: Array<{ key: string; label: string; count: number }>;
}

export interface EntityBoardResponse {
  /** 生效中的类型筛选；null 是「全部类型」。 */
  type: EntityType | null;
  /** 生效中的主题筛选。 */
  topic: TopicLink | null;
  range: MonitorRange;
  entries: EntityBoardEntry[];
  /** 时间窗内出现过的全部主体数（分页用）。 */
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
}

/** 关联主体：与当前主体在同一批公开条目里共同出现的次数。 */
export interface EntityRelated extends EntityRef {
  count: number;
}

/**
 * 主体进展页的一次读取：画像、维度分布、按事件聚簇去重后的进展时间轴，以及关联主体。
 * `filters.dim` 是生效中的维度键（落库的那一个），不是卡片上的中文名。
 */
export interface EntityDetailResponse extends EntityRef {
  aliases: string[];
  description: string | null;
  totals: { count: number; firstAt: string | null; lastAt: string | null };
  dimensions: MonitorDimensionCount[];
  filters: { dim: string | null };
  items: FeedItemSummary[];
  related: EntityRelated[];
  page: number;
  pageCount: number;
  pageSize: number;
}

