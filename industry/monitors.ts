// 行业监控（PRD §4.2）：一个监控域＝一个主题 + 一套受控的业务维度 + 可量化的指标 + 看板面板。
//
// 与「新闻分类」是两件事，代码里也分开：分类（industry/taxonomy.ts + topics.json）回答「这条属于哪一类」，
// 监控回答「这条在这次业务里量到了什么」。所以维度不是自由文本，而是这里登记的闭集：抽取提示词、Zod
// 校验、看板的维度卡、下钻参数都用同一份键。模型给出闭集之外的维度，整条抽取作废（宁可没有，也不要
// 一条挂不上卡片的记录——它会永远只出现在明细里，从图表上消失）。
//
// 三件事在这里定，改的时候只改这一处：
//   1) 维度（dimensions）：中文名是看板上的卡片文字，键是落库的 dimension_type；
//   2) 指标（metrics）：键是 metrics jsonb 的键，min/max 是「离谱即当没写」的护栏，aggregate 决定趋势图怎么合；
//   3) 面板（panels）：这个域要画哪几块图，前端只按它渲染。
// 提示词（industry/prompts/extract-monitor-*.md）里的维度与指标表必须与这里一致：白名单是代码判的，
// 提示词只是让模型知道往哪儿归。
import type { ScoringProfileKey } from "./scoring-profiles.ts";

/** 监控域。`ransomware` 与 `customs` 是首期两个标杆，加新的先在这里登记再从 topics.json 绑一个主题。 */
export type MonitorKey = "ransomware" | "customs";

/** 看板面板（PRD §4.4）：维度切分卡、趋势曲线、世界地图、词云、主体排行。 */
export type MonitorPanel = "dimension" | "trend" | "world_map" | "wordcloud" | "entity_rank";

/** 一个业务维度：`key` 落库，`label` 是界面上那张卡片的文字。 */
export interface MonitorDimension {
  key: string;
  label: string;
  /** 一句话说明这一维在分什么，抽取提示词与后台校准都用它对齐口径。 */
  hint: string;
}

/**
 * 一个可量化指标。原文没写明数值时该字段不出现——这是零幻觉约定：宁可曲线少一个点，
 * 也不要一个推算出来的金额或税率。
 */
export interface MonitorMetric {
  /** metrics jsonb 里的键，也是提示词的输出字段名。 */
  key: string;
  label: string;
  /** 展示单位（美元 / %）。 */
  unit: string;
  /** 合法区间：模型给出区间外的值按「没写」处理（0 与负数对金额、税率都没有意义）。 */
  min: number;
  max: number;
  /** 趋势图上的聚合方式：金额求和（这个区间一共被勒索了多少），税率取均值（平均税率水平）。 */
  aggregate: "sum" | "avg";
}

export interface Monitor {
  key: MonitorKey;
  name: string;
  /** 绑定的话题：哪些条目属于这个监控域，仍由这个主题的准入条件决定（publication/topics.ts）。 */
  topicSlug: string;
  /**
   * 只有这个评分档的条目才抽取。混合源（BleepingComputer、联邦公报）里跑通用档的条目不进来——
   * 把一条普通补丁公告抽成「勒索事件」，看板上就多了一个不存在的事件。
   */
  profile: ScoringProfileKey;
  /** 抽取提示词（industry/prompts/ 下的文件名，不带扩展名）。 */
  prompt: string;
  dimensions: readonly MonitorDimension[];
  metrics: readonly MonitorMetric[];
  panels: readonly MonitorPanel[];
}

// ── 勒索威胁监控（PRD §4.2 标杆 1）────────────────────────────────────────────────────────
// 五类按「这条材料在勒索链条上是什么」分：已经发生的攻击、被利用的入口、团伙自己的动向、
// 泄露本身、以及防御侧的通告。它们互斥，一条材料只能归一类，所以能当维度卡片用。
const RANSOMWARE = {
  key: "ransomware",
  name: "勒索威胁监控",
  topicSlug: "ransomware-intelligence",
  profile: "ransomware-monitor",
  prompt: "extract-monitor-ransomware",
  dimensions: [
    { key: "incident", label: "勒索事件", hint: "某机构已被勒索软件加密、停摆或被迫披露的攻击事件" },
    { key: "exploitation", label: "漏洞利用", hint: "被用于初始入侵或在野利用的漏洞、VPN 设备与暴露面" },
    { key: "actor", label: "组织动向", hint: "勒索团伙与家族本身的行动：新变种、招募、合作、被打击" },
    { key: "leak", label: "数据泄露", hint: "泄露站点上的数据公开、样本与勒索金额主张" },
    { key: "advisory", label: "预警处置", hint: "监管机构与厂商的预警、处置指南、检测规则与补丁" },
  ],
  metrics: [{
    key: "ransomAmountUsd", label: "赎金金额", unit: "USD", min: 0, max: 5_000_000_000, aggregate: "sum",
  }],
  panels: ["dimension", "trend", "world_map", "wordcloud", "entity_rank"],
} as const satisfies Monitor;

// ── 关税与合规监控（PRD §4.2 标杆 2）─────────────────────────────────────────────────────
// 六类按「这条规则改了什么」分：改税率、改裁决、改清单、改手续、改原产资格、其余是政策与法规原文。
// 与评分档的五类内容类型不是一回事（那是判分的口径），所以这里另有一套键，不共用。
const CUSTOMS = {
  key: "customs",
  name: "关税与合规监控",
  topicSlug: "customs-compliance",
  profile: "customs-compliance",
  prompt: "extract-monitor-customs",
  dimensions: [
    { key: "tariff", label: "税率调整", hint: "加征、豁免、排除清单延期、最惠国税率与反倾销反补贴税率的落地" },
    { key: "remedy", label: "贸易救济", hint: "反倾销反补贴的调查启动、初裁、终裁、复审与 337 调查" },
    { key: "control_list", label: "管制清单", hint: "实体清单、出口管制清单、强迫劳动与 WRO 扣留令" },
    { key: "procedure", label: "通关程序", hint: "申报要素、归类裁定、保税转关、查验放行与单一窗口" },
    { key: "origin", label: "原产地与协定", hint: "原产地规则、自贸协定待遇、AEO 互认与优惠资格" },
    { key: "policy", label: "政策法规", hint: "不改变具体税率与清单的法规原文、实施细则与机构通告" },
  ],
  metrics: [{
    key: "tariffRatePct", label: "税率", unit: "%", min: 0, max: 1000, aggregate: "avg",
  }],
  panels: ["dimension", "trend", "world_map", "wordcloud", "entity_rank"],
} as const satisfies Monitor;

export const MONITORS: Readonly<Record<MonitorKey, Monitor>> = { ransomware: RANSOMWARE, customs: CUSTOMS };

const KEYS = Object.keys(MONITORS) as MonitorKey[];

/** 域名的形状：路由参数与脚本参数都先过这一关，写错的域名不会被当成「没有这条数据」。 */
export function isMonitorKey(value: string): value is MonitorKey {
  return KEYS.includes(value as MonitorKey);
}

/**
 * 主体类型（PRD §5.2）：Phase 4 的主体进展页按这六类分榜，所以抽取时就定下来，
 * 免得后面再从自由文本里猜「LockBit 是组织还是公司」。
 */
export const MONITOR_ENTITY_TYPES = [
  "company", "agency", "threat_actor", "product_material", "industry_sector", "regulation_cve",
] as const;

export type MonitorEntityType = typeof MONITOR_ENTITY_TYPES[number];

export function isMonitorEntityType(value: string): value is MonitorEntityType {
  return (MONITOR_ENTITY_TYPES as readonly string[]).includes(value);
}

/**
 * 下钻参数 → 维度键：键与中文名都认。PRD 的示例 URL 用的是中文（`?dim=贸易救济`），
 * 而库里与卡片上是稳定的键，两者在入口处一次对齐，后面的查询只认键。
 * 不认识的值返回 null（调用方当作没有这个筛选，而不是静默按「全部」算出一个错的数）。
 */
export function dimensionOf(monitor: Monitor, value: string): string | null {
  const wanted = value.trim();
  if (!wanted) return null;
  const found = monitor.dimensions.find((dimension) => dimension.key === wanted || dimension.label === wanted);
  return found?.key ?? null;
}

/** 维度键 → 中文名；落库的旧键（白名单里已经没有的）原样显示，不让一条记录从卡片上消失。 */
export function dimensionLabel(monitor: Monitor, key: string): string {
  return monitor.dimensions.find((dimension) => dimension.key === key)?.label ?? key;
}
