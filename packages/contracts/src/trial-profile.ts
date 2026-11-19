import type { CategoryKey } from "./taxonomy.ts";
import { TRIAL_THEME_TO_CATEGORY, type TrialThemeId } from "./trial-themes.ts";

export type TrialSurveyFocusId = "ai-practice" | "ai-market" | "security-risk" | "security-governance" | "petrochemical-fiber" | "customs-compliance";
export type TrialSurveyGoalId = "overview" | "decision" | "risk" | "briefing";
export type TrialSurveyDepthId = "quick" | "standard" | "deep";
export type TrialSurveyCadenceId = "daily" | "important" | "weekly";

export interface TrialSurveyAnswers {
  focus: TrialSurveyFocusId[];
  /** 阅读目标（你主要想解决什么问题），可多选：同时关心「快速了解变化」和「识别风险」是常见组合。 */
  goal: TrialSurveyGoalId[];
  depth: TrialSurveyDepthId;
  cadence: TrialSurveyCadenceId;
}

export const TRIAL_SURVEY_FOCUS: Array<{ id: TrialSurveyFocusId; name: string; description: string; themes: string[] }> = [
  { id: "ai-practice", name: "AI 产品与技术", description: "模型能力与版本、智能体及工具调用、AI 软件和产品更新、落地案例、开源模型与开发框架等产品技术变化。", themes: ["ai-models", "ai-agents", "ai-products", "ai-open"] },
  { id: "ai-market", name: "AI 产业与基础设施", description: "GPU 与芯片、算力供给、云服务和数据中心、推理成本、企业投资与产业合作、并购融资及 AI 相关政策。", themes: ["ai-infra", "ai-industry"] },
  { id: "security-risk", name: "安全风险与攻击事件", description: "漏洞与补丁、在野利用和影响范围、攻击组织/恶意软件/钓鱼/供应链事件、勒索与公开数据泄露及应急处置。", themes: ["sec-vuln", "sec-threat", "sec-ransomware"] },
  { id: "security-governance", name: "安全研究与合规", description: "安全厂商和产品能力、研究报告与工具、监管通报、法规标准、网络与数据安全合规及处置要求。", themes: ["sec-vendors", "sec-policy", "sec-research"] },
  { id: "petrochemical-fiber", name: "石油化工化纤", description: "原油及化纤原料的价格和供需、产能与企业经营、产业政策、环保合规、生产安全事故和行业技术动态。", themes: ["petrochemical-fiber"] },
  { id: "customs-compliance", name: "关务与关税合规", description: "各国海关、税务与贸易主管部门的关税政策、进出口管制、原产地规则、归类与税率、贸易救济措施及合规要求。", themes: ["customs-compliance"] },
];

export const TRIAL_SURVEY_GOALS: Array<{ id: TrialSurveyGoalId; name: string; description: string }> = [
  { id: "overview", name: "快速了解行业变化", description: "每天用几分钟掌握重要变化" },
  { id: "decision", name: "辅助产品与技术决策", description: "关注能影响选型、研发和落地的信息" },
  { id: "risk", name: "识别风险与合规事项", description: "优先看漏洞、攻击、政策和处置要求" },
  { id: "briefing", name: "整理汇报与研究材料", description: "需要来源、摘要和可继续追踪的线索" },
];

export const TRIAL_SURVEY_DEPTHS: Array<{ id: TrialSurveyDepthId; name: string; description: string }> = [
  { id: "quick", name: "一句话快讯", description: "只保留事件和影响" },
  { id: "standard", name: "标准简报", description: "摘要、来源和关注理由" },
  { id: "deep", name: "深度情报", description: "增加背景、证据和后续线索" },
];

export const TRIAL_SURVEY_CADENCES: Array<{ id: TrialSurveyCadenceId; name: string; description: string }> = [
  { id: "daily", name: "每日精选", description: "每天看一份控制数量的精选" },
  { id: "important", name: "重要事件优先", description: "有明显影响时再提醒我" },
  { id: "weekly", name: "每周集中回顾", description: "周末一次看清变化主线" },
];

export const EMPTY_TRIAL_SURVEY_ANSWERS: TrialSurveyAnswers = {
  focus: [],
  goal: [],
  depth: "standard",
  cadence: "daily",
};

// ── 试读主题（情报小样）──────────────────────────────────────────────────────────────────
// 网页端「勾选主题 → 情报试读」用的主题定义：卡片上的名字与说明，加上从元见库里取哪一类真实内容。
// 一个主题的 source：category 是取数的类别（industry/taxonomy.ts 的 CATEGORIES key），tag 是可选叠加的标签。
// 常规主题按「精选优先，不足补已收录」及 category/tag 取数；有 sourceIds 的行业主题限定信源，避免泛行业内容串入。

export type TrialThemeGroup = "ai" | "security" | "industry";

/** 试读主题的文案与取数细化；category 复用 trial-themes.ts 的映射，tag 用于同一类别下的再细分。 */
interface TrialThemeCopy {
  id: TrialThemeId;
  group: TrialThemeGroup;
  name: string;
  description: string;
  tag: string | null;
  sourceIds?: readonly string[];
  /** 行业相关性档名（backend 的 industry-relevance.ts）；有 sourceIds 的行业主题用它逐条筛。 */
  relevance?: string;
}

const PETROCHEMICAL_SOURCE_IDS = [
  "web-ccfa-news", "web-ccfa-notices", "web-ccfa-statistics",
  "web-cpei-dynamics", "web-cpei-notices", "web-ccsa-accident-briefs",
  "web-mem-work-dynamics", "web-mem-policy", "web-nea-news", "web-mee-policy", "web-stats-data-release",
  // 竞品动态（桐昆集团官网）。浙杭嘉经信源不进石化小样：它们服务「AI 与数字化政策」板块。
  "web-tk-company-news", "web-hengli-company-news", "web-rongsheng-company-news",
  // 巨潮公告：竞品法定披露，进石化小样。
  "json-cninfo-tongkun", "json-cninfo-hengyi", "json-cninfo-rongsheng", "json-cninfo-xinfengming",
  "json-shfe-daily-futures", "web-ccfa-pta-spot", "web-ndrc-news", "web-ndrc-policy", "web-hengyi-company-news", "web-xinfengming-company-news",
  "rss-bbc-chinese", "rss-guardian-world", "rss-npr-news",
];
const CUSTOMS_SOURCE_IDS = [
  "web-eu-tax-customs-news", "web-jp-customs-news", "rss-us-cbp-newsroom", "rss-sg-customs-news",
  "rss-id-kemenkeu-jdih", "web-th-customs-news", "web-th-customs-announce", "web-rs-customs-vesti",
  "web-sg-iras-newsroom", "web-eec-news", "web-cn-gss-tariff", "web-wco-newsroom", "rss-wto-news",
  "json-fr-cbp-documents", "json-fr-ustr-documents", "json-fr-ita-documents",
  "json-fr-ofac-documents", "json-fr-bis-documents", "json-fr-itc-documents",
];
export const TRIAL_THEME_COPY: readonly TrialThemeCopy[] = [
  { id: "ai-models", group: "ai", name: "大模型动态", description: "关注模型厂商的新模型和版本迭代、上下文与多模态能力、公开评测表现、调用价格及已披露的安全边界。", tag: null },
  { id: "ai-agents", group: "ai", name: "AI Agent / 智能体", description: "关注智能体架构、工具与 MCP 调用、规划和记忆、自动化工作流、运行可靠性及实际任务落地。", tag: "Agent" },
  { id: "ai-products", group: "ai", name: "AI 应用与产品", description: "关注面向个人或企业的 AI 应用、新功能和版本更新、产品策略、用户场景及可验证的行业落地案例。", tag: null },
  { id: "ai-infra", group: "ai", name: "算力、芯片与基础设施", description: "关注 GPU 与 AI 芯片、算力供需、云服务、数据中心、模型训练/推理基础设施和成本变化。", tag: null },
  { id: "ai-open", group: "ai", name: "开源模型与开发者生态", description: "关注开源模型和权重、数据集、开发框架、SDK、工具链、社区项目及许可证变化。", tag: "开源生态" },
  { id: "ai-industry", group: "ai", name: "AI 产业、投融资与政策", description: "关注企业融资、投资、合作与并购，产业链变化、商业化进展，以及影响 AI 发展的产业政策和治理规则。", tag: null },
  { id: "sec-vuln", group: "security", name: "漏洞与补丁", description: "关注 CVE 和厂商漏洞公告、受影响产品与版本、补丁/缓解措施、公开利用情况和风险优先级。", tag: null },
  { id: "sec-threat", group: "security", name: "威胁情报与攻击事件", description: "关注攻击组织及其活动、恶意软件、钓鱼、供应链攻击、受影响行业和经核实的处置建议。", tag: null },
  { id: "sec-ransomware", group: "security", name: "勒索软件与数据泄露", description: "关注勒索事件、公开披露的受影响机构和监管通报，以及可信厂商的趋势报告；不读取或传播泄露数据本身。", tag: "数据泄露" },
  { id: "sec-vendors", group: "security", name: "安全厂商、产品与技术动态", description: "关注安全厂商的产品发布、检测与防护能力更新、技术路线、客户案例和厂商公开研究。", tag: null },
  { id: "sec-policy", group: "security", name: "政策法规与合规", description: "关注网络与数据安全相关法律法规、监管要求、行政通报、行业标准、实施时间和企业合规影响。", tag: null },
  { id: "sec-research", group: "security", name: "安全研究、报告与工具", description: "关注漏洞机理和攻防研究、白皮书与趋势报告、开源安全工具、检测规则及可复现的技术分析。", tag: null },
  { id: "petrochemical-fiber", group: "industry", name: "石油化工化纤动态", description: "关注原料和产品价格、供需与产能、重点企业经营、产业政策、环保合规、安全生产及化纤产业链变化。", tag: "石化化纤", sourceIds: PETROCHEMICAL_SOURCE_IDS, relevance: "petrochemical" },
  { id: "customs-compliance", group: "industry", name: "关务与关税合规", description: "关注各国海关、税务与财政主管部门发布的关税政策、进出口管制、原产地规则、贸易救济措施与合规要求，以及世界海关组织、世贸组织等国际规则机构的最新动态。", tag: "关务合规", sourceIds: CUSTOMS_SOURCE_IDS, relevance: "customs-compliance" },
];

/** 试读主题：卡片文案 + 从元见库里取哪一类内容。 */
export interface TrialThemeDef {
  id: TrialThemeId;
  group: TrialThemeGroup;
  name: string;
  description: string;
  /** 取数的类别（trial-themes.ts 的映射）；null 表示不限类别。 */
  category: CategoryKey | null;
  /** 可选叠加的标签；库里没有时退回只按 category 取。 */
  tag: string | null;
  sourceIds?: readonly string[];
  /** 有 sourceIds 的行业主题：按这个档再筛一道相关性，避免政务综合源的行政新闻混入。 */
  relevance?: string;
}

export const TRIAL_THEMES: readonly TrialThemeDef[] = TRIAL_THEME_COPY.map((theme) => ({ ...theme, category: TRIAL_THEME_TO_CATEGORY[theme.id] as CategoryKey }));

export function trialTheme(id: string): TrialThemeDef | null {
  return TRIAL_THEMES.find((theme) => theme.id === id) ?? null;
}

/** 试读页展示的一条真实情报：元见库里已收录/精选的一篇报道。 */
export interface TrialDemoItem {
  /** 元见条目 id，卡片链接到站内 /items/<id>。 */
  id: string;
  themeId: string;
  themeName: string;
  group: TrialThemeGroup;
  title: string;
  /** 信源名称。 */
  source: string;
  /** 内容类别中文标签（卡片角标）。 */
  categoryLabel: string | null;
  /** 发布时间的 ISO 字符串，未知时为 null。 */
  publishedAt: string | null;
  summary: string | null;
  /** AI 推荐理由。 */
  reason: string | null;
  /** 是否 AI 精选（false 为已收录、尚未入选）。 */
  selected: boolean;
  /** 行业价值分，显示在行业主题试读卡片上。 */
  value?: number;
}

export interface TrialDemoResponse {
  items: TrialDemoItem[];
  /** 取到内容的主题 id。 */
  covered: string[];
  /** 库里暂时没有内容、被跳过的主题 id。 */
  missing: string[];
}
