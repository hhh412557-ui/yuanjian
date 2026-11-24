// 专用评分档：定制信源不按「AI 读者的注意力」打分，按客户自己的业务判据打分。
//
// 通用档（selection-score.md）的五轴是 sig/nov/cred/reson/act，衡量「今天值不值得打开」；
// 对海关税则、勒索事件、PTA 现货这类材料，它会把「政策公告＝无新意」「勒索＝远离 AI 读者」判成低分，
// 正是客户投诉的那一类错判。所以每个客户档自带一套五轴、一套内容类型权重、一套分级门槛。
//
// 三件事刻意分开放在这里，改动时只改这一处：
//   1) 轴定义（客户在详情页看到的「为什么这条值 86 分」，中文标签就是这里的 label）；
//   2) 内容类型权重（每行和为 10，所以 Σ(轴×权重) 天然落在 0–100）；
//   3) 分级门槛（专用档比通用档低，因为专用信源本身垂直，T2 也多是官方栏目）。
// 提示词里的权重表必须与这里的 types 完全一致：值是代码复算的，提示词只是让模型知道怎么算。
// 改权重或轴定义后，用 scripts/eval-selection.ts --profile <key> 在标注样本上重跑再上线。

/** 评分档：`general` 沿用通用提示词与五轴，其余为定制信源的业务档。 */
export type ScoringProfileKey = "general" | "customs-compliance" | "ransomware-monitor" | "petrochemical";

export interface ScoringAxis {
  /** 轴键，也是模型输出与数据库中的键名。 */
  key: string;
  /** 界面上展示的中文名。 */
  label: string;
  /** 一句话说明这一轴在问什么，用于详情页的提示与人工校准时的对齐。 */
  hint: string;
}

export interface ScoringType {
  /** 内容类型的中文名，用于详情页「类型」标签。 */
  label: string;
  /** 轴键 → 权重（0–10 的整数），一行之和必须为 10。 */
  weights: Readonly<Record<string, number>>;
}

export interface ScoringProfile {
  key: ScoringProfileKey;
  name: string;
  /** 这个档只回答的那一个问题；模型判不准时回到这句话。 */
  question: string;
  /** 提示词文件名（industry/prompts/ 下）；通用档为 null，走 selection-score.md。 */
  prompt: string | null;
  axes: readonly ScoringAxis[];
  types: Readonly<Record<string, ScoringType>>;
  /** 信源分级 → 入选门槛（平均分）。EXCLUDE_MP 与未列出的分级不参与评分。 */
  thresholds: Readonly<Record<string, number>>;
}

// ── 关税与合规（PRD §2.3 A）──────────────────────────────────────────────────────────────
// 判据只有一句：这条材料是否改变「我方的货能不能出口、能不能通关、能不能享优惠」。
// 因此权重压在 impact（改没改变税率/准入/成本）与 relevance（是否点到中国与主要通道）上，
// 而通用档里最重的 reson（大众共振）在这里不存在——客户不需要「有意思」。
const CUSTOMS_AXES: readonly ScoringAxis[] = [
  { key: "impact", label: "业务影响度", hint: "是否直接改变税率、准入资格、制裁/管制边界、通关成本或周期" },
  { key: "binding", label: "约束力与权威度", hint: "生效法令、终裁、正式公告高于征求意见与初裁，会议通告最低" },
  { key: "relevance", label: "货流与涉华相关性", hint: "直接点名中国、对华措施或主要贸易通道与大宗品类" },
  { key: "urgency", label: "时效紧迫性", hint: "立即生效、近期截止、窗口期明确，还是远期规划与历史回顾" },
  { key: "actionability", label: "可执行明确度", hint: "是否给出 HS 编码、税率数值、适用清单、申报流程" },
];

const CUSTOMS_TYPES: Readonly<Record<string, ScoringType>> = {
  tariff_rate: { label: "税率与关税调整", weights: { impact: 3, binding: 2, relevance: 2, urgency: 1, actionability: 2 } },
  trade_remedy: { label: "贸易救济裁决", weights: { impact: 3, binding: 2, relevance: 3, urgency: 1, actionability: 1 } },
  compliance_list: { label: "管制与合规清单", weights: { impact: 2, binding: 2, relevance: 3, urgency: 1, actionability: 2 } },
  customs_procedure: { label: "通关与报关新规", weights: { impact: 2, binding: 2, relevance: 1, urgency: 2, actionability: 3 } },
  agency_notice: { label: "机构公告与会议", weights: { impact: 2, binding: 2, relevance: 2, urgency: 2, actionability: 2 } },
};

// ── 勒索与威胁监控（PRD §2.3 B）─────────────────────────────────────────────────────────
// 判据：这条材料能不能让安全团队判断「我们有没有暴露、要不要今晚处置」。
// credibility 与 defensibility 各占两份，因为未被确认的暗网宣称和没有处置建议的恐慌都不该进榜。
const RANSOMWARE_AXES: readonly ScoringAxis[] = [
  { key: "severity", label: "危害与规模", hint: "涉事机构体量、停摆程度、泄露数据量、赎金规模" },
  { key: "credibility", label: "证据确凿度", hint: "受害方或官方确认、安全机构溯源报告，高于仅暗网单方宣称" },
  { key: "scope", label: "行业与地域关联", hint: "关键基础设施、金融、制造、供应链及重点关注区域" },
  { key: "exploitability", label: "入口与手法清晰度", hint: "是否披露具体利用 CVE、初始入侵入口、攻击链 TTPs" },
  { key: "defensibility", label: "处置与防护价值", hint: "是否附带补丁、IOC、检测规则或明确的缓解建议" },
];

const RANSOMWARE_TYPES: Readonly<Record<string, ScoringType>> = {
  ransomware_incident: { label: "勒索攻击事件", weights: { severity: 3, credibility: 2, scope: 2, exploitability: 2, defensibility: 1 } },
  vuln_exploitation: { label: "在野漏洞与勒索入口", weights: { severity: 2, credibility: 2, scope: 1, exploitability: 3, defensibility: 2 } },
  actor_campaign: { label: "团伙与行动动向", weights: { severity: 2, credibility: 2, scope: 2, exploitability: 2, defensibility: 2 } },
  advisory_defense: { label: "预警与处置指南", weights: { severity: 1, credibility: 2, scope: 2, exploitability: 2, defensibility: 3 } },
};

// ── 石油化工化纤（PRD §2.3 C）────────────────────────────────────────────────────────────
// 判据：这条材料能不能影响「明天买多少原料、卖什么价、哪条产线要检修」。
// 沿用 industry-value.ts 的确定性口径（品种 + 动作 + 时效，年会/论坛/人事通稿压到底），
// 所以 evidence 这一轴对每一类都给足权重：没有报价、产能数字或公告依据的通稿在这里拿不到分。
// PRD 未给这一档的权重表，本表按上述口径补齐（每行和为 10），上线前须用 30 条以上真实样本校准。
const PETROCHEMICAL_AXES: readonly ScoringAxis[] = [
  { key: "price_signal", label: "价格与供需信号", hint: "PTA、聚酯、涤纶、原油的现货与期货价格、开工率、产能变动" },
  { key: "policy_benefit", label: "政策与申报价值", hint: "能否直接申报补贴、技改、环保限产或能效达标政策" },
  { key: "competitor_move", label: "竞品实质动作", hint: "桐昆、恒逸、新凤鸣、荣盛、恒力的扩产、投产、检修、并购与财报" },
  { key: "safety_compliance", label: "安全环保风险", hint: "行业安全事故、环保督察处罚、危化品监管要求" },
  { key: "evidence", label: "事实数据完整度", hint: "是否给出明确报价、产能数字、公告依据，还是只有表态" },
];

const PETROCHEMICAL_TYPES: Readonly<Record<string, ScoringType>> = {
  price_supply: { label: "价格与供需行情", weights: { price_signal: 4, policy_benefit: 0, competitor_move: 2, safety_compliance: 0, evidence: 4 } },
  policy_subsidy: { label: "产业政策与申报", weights: { price_signal: 1, policy_benefit: 4, competitor_move: 0, safety_compliance: 1, evidence: 4 } },
  competitor_move: { label: "竞品经营动作", weights: { price_signal: 2, policy_benefit: 0, competitor_move: 4, safety_compliance: 0, evidence: 4 } },
  safety_environment: { label: "安全与环保事件", weights: { price_signal: 1, policy_benefit: 1, competitor_move: 0, safety_compliance: 5, evidence: 3 } },
  general_industry: { label: "一般行业动态", weights: { price_signal: 2, policy_benefit: 2, competitor_move: 2, safety_compliance: 2, evidence: 2 } },
};

/** 专用档的统一门槛（PRD §2.4）：比通用档低一档，因为专用信源本身垂直，T2 也多是官方栏目。 */
const DOMAIN_THRESHOLDS: Readonly<Record<string, number>> = { T1: 60, T1_5: 65, T2: 72 };

export const SCORING_PROFILES: Readonly<Record<ScoringProfileKey, ScoringProfile>> = {
  // 通用档不在这里定义轴与权重：它有 prompt（selection-score.md）里那张成熟的表，
  // 并且输出契约不同（只有 attentionScore）。门槛也不在这里——通用档的门槛一直在
  // industry/selection.ts，只有那一套，改门槛改那里，免得两处漂。
  general: {
    key: "general",
    name: "通用注意力",
    question: "这条材料对元见读者今天的注意力价值有多高？",
    prompt: null,
    axes: [],
    types: {},
    thresholds: {},
  },
  "customs-compliance": {
    key: "customs-compliance",
    name: "关税与合规业务分",
    question: "这条材料是否改变我方的货能不能出口、能不能通关、能不能享优惠？",
    prompt: "score-customs.md",
    axes: CUSTOMS_AXES,
    types: CUSTOMS_TYPES,
    thresholds: DOMAIN_THRESHOLDS,
  },
  "ransomware-monitor": {
    key: "ransomware-monitor",
    name: "勒索威胁业务分",
    question: "这条材料能不能让安全团队判断我们是否暴露、要不要立即处置？",
    prompt: "score-ransomware.md",
    axes: RANSOMWARE_AXES,
    types: RANSOMWARE_TYPES,
    thresholds: DOMAIN_THRESHOLDS,
  },
  petrochemical: {
    key: "petrochemical",
    name: "石化化纤业务分",
    question: "这条材料能不能影响买多少原料、卖什么价、哪条产线检修？",
    prompt: "score-petrochemical.md",
    axes: PETROCHEMICAL_AXES,
    types: PETROCHEMICAL_TYPES,
    thresholds: DOMAIN_THRESHOLDS,
  },
};

const KNOWN = Object.keys(SCORING_PROFILES) as ScoringProfileKey[];

/** 档名是否登记过：主题配置写错档名时加载即报错，而不是静默退回通用档。 */
export function isScoringProfile(name: string): name is ScoringProfileKey {
  return KNOWN.includes(name as ScoringProfileKey);
}

/** 这条档是否需要专用评分（通用档走原链路，零改动）。 */
export function isDomainProfile(name: ScoringProfileKey): boolean {
  return SCORING_PROFILES[name].axes.length > 0;
}

/** 一条档自己的领域分：按内容类型权重把五轴加权求和，结果落在 0–100。 */
export function domainScore(profile: ScoringProfile, itemType: string, axes: Readonly<Record<string, number>>): number {
  const type = profile.types[itemType];
  if (!type) throw new Error(`${profile.key} 没有内容类型 ${itemType}`);
  let total = 0;
  for (const axis of profile.axes) {
    const value = axes[axis.key];
    if (!Number.isFinite(value)) throw new Error(`${profile.key}.${itemType} 缺少轴 ${axis.key}`);
    total += value * (type.weights[axis.key] ?? 0);
  }
  return total;
}

/** 专用档的一次打分：模型原样给出的业务分，与按权重表复算出来的业务分。 */
export interface DomainScoreCall {
  itemType: string;
  axes: Record<string, number>;
  /** 模型自己算的和；只用于发现算术偏差，落地与排序一律用复算值。 */
  reported: number;
  recomputed: number;
}

/**
 * 两次调用取均值：分项轴先各自四舍五入，业务分再由均值复算。
 * 不直接平均两次的业务分——那样得到的数可能不再是任何一组整数五轴的加权和，
 * 详情页画出来的条形图就和分数对不上（客户会问「为什么 8×3+9×2 算不出这个数」）。
 */
export function averageDomainScore(profile: ScoringProfile, calls: readonly DomainScoreCall[]): { itemType: string; axes: Record<string, number>; score: number; reported: number } {
  const axes: Record<string, number> = {};
  for (const axis of profile.axes) {
    const mean = calls.reduce((total, call) => total + call.axes[axis.key]!, 0) / calls.length;
    axes[axis.key] = Math.round(mean);
  }
  // 两次判断的类型偶有分歧（例如同时像税率调整与贸易救济）：以第一次为准，一次分析只留一条判断。
  const itemType = calls[0]!.itemType;
  const reported = Math.round(calls.reduce((total, call) => total + call.reported, 0) / calls.length);
  return { itemType, axes, score: domainScore(profile, itemType, axes), reported };
}

/** 权重表自检：每一行的轴键必须是本档的轴，且和为 10（否则领域分不再落在 0–100）。 */
export function weightProblems(profile: ScoringProfile): string[] {
  const keys = new Set(profile.axes.map((axis) => axis.key));
  const out: string[] = [];
  for (const [name, type] of Object.entries(profile.types)) {
    const sum = Object.values(type.weights).reduce((a, b) => a + b, 0);
    if (sum !== 10) out.push(`${profile.key}.${name} 权重和为 ${sum}`);
    for (const key of Object.keys(type.weights)) if (!keys.has(key)) out.push(`${profile.key}.${name} 有不存在的轴 ${key}`);
    for (const key of keys) if (!(key in type.weights)) out.push(`${profile.key}.${name} 缺少轴 ${key}`);
  }
  return out;
}
