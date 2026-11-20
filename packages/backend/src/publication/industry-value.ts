// 行业板块的「企业价值」评分：决定一条内容值不值得收录，以及同一天里谁排在前面。
//
// 站在客户（石油化工化纤企业）的视角，一条信息值钱的程度不一样：
//   能直接报申报、拿补贴、改造成本的政策 ＞ 竞品在做什么 ＞ 原料和产品价格 ＞ 安全环保处罚与事故 ＞ 行业背景。
// 协会年会、技术交流会、大赛、培训班这类「活动报道」几乎不含决策信息，即使属于本行业也要压下去。
//
// 评分是确定性的（纯正则 + 源 + 时效），不经过模型：同一条内容任何时候算出来都一样，
// 也便于向客户解释「为什么这条排在前面」。
import { sql } from "../db.ts";

/** 一类信息的价值：分组名、基础分、对应信源。 */
export interface IndustryKind {
  label: string;
  base: number;
  sources: readonly string[];
}

// 顺序即页面上的分组顺序：事实价格 → 价格影响 → 产业政策 → 竞品 → 工业网络安全 → 安全生产 → 行业。
const PETROCHEMICAL_KINDS: readonly IndustryKind[] = [
  { label: "事实价格", base: 86, sources: ["web-ccfa-pta-spot", "json-shfe-daily-futures", "web-stats-data-release"] },
  { label: "价格影响", base: 84, sources: ["web-ndrc-news", "web-ndrc-policy", "rss-bbc-chinese", "rss-guardian-world", "rss-npr-news"] },
  { label: "产业政策", base: 82, sources: ["web-mem-policy", "web-mee-policy"] },
  { label: "竞品动态", base: 80, sources: ["web-tk-company-news", "web-hengyi-company-news", "web-xinfengming-company-news", "web-hengli-company-news", "web-rongsheng-company-news", "json-cninfo-tongkun", "json-cninfo-hengyi", "json-cninfo-rongsheng", "json-cninfo-xinfengming"] },
  { label: "安全生产", base: 68, sources: ["web-ccsa-accident-briefs", "web-mem-work-dynamics"] },
  { label: "行业与原料", base: 62, sources: ["web-ccfa-news", "web-ccfa-notices", "web-ccfa-statistics", "web-cpei-dynamics", "web-cpei-notices", "web-nea-news"] },
];

// 浙杭嘉经信与全国口径的省市经信、科技部政务源 → 「AI 与数字化政策」主题：一类一档，客户要的就是这类可申报的政策。
const ZJ_DIGITAL_KINDS: readonly IndustryKind[] = [
  { label: "AI 与数字化政策", base: 82, sources: ["web-zj-jxt-policy", "web-hangzhou-jxj-policy", "web-jiaxing-jxj-policy", "web-most-dynamics", "web-ningbo-jxj-policy", "web-jiangsu-gxt-policy", "web-guangdong-gxt-policy", "web-shanghai-sheitc-policy", "web-beijing-jxj-policy", "web-fujian-gxt-policy", "json-gov-policy-bm", "web-jilin-gxt-policy", "web-heilongjiang-gxt-policy", "web-yunnan-gxt-policy"] },
  // 地方推进动态：不是文件，分量低于政策，但仍是官方口径的一手进度。
  { label: "AI 与数字化政策", base: 74, sources: ["web-beijing-jxj-dynamics", "web-jilin-gxt-dynamics", "web-heilongjiang-gxt-industry", "web-yunnan-gxt-dynamics"] },
  // 产业媒体：承担板块的「有量」那一半，基础分低于官方源，避免压过政策文件。
  { label: "AI 与数字化政策", base: 70, sources: ["rss-ithome"] },
];

// 关务与合规（运输物流客户）：关税与海关口径直接影响报关、清关与合规成本。
const CUSTOMS_KINDS: readonly IndustryKind[] = [
  { label: "关务政策", base: 82, sources: ["web-eu-tax-customs-news", "web-cn-gss-tariff", "json-fr-ustr-documents", "json-fr-ofac-documents", "json-fr-bis-documents"] },
  { label: "关务规则", base: 78, sources: ["web-wco-newsroom", "rss-wto-news"] },
  { label: "关务法规", base: 76, sources: ["rss-id-kemenkeu-jdih", "json-fr-ita-documents", "json-fr-itc-documents"] },
  { label: "关务公告", base: 74, sources: ["web-jp-customs-news", "rss-sg-customs-news", "web-sg-iras-newsroom", "web-th-customs-announce", "json-fr-cbp-documents"] },
  { label: "关务指南", base: 70, sources: ["rss-za-sars-feed"] },
  { label: "关务动态", base: 70, sources: ["rss-us-cbp-newsroom", "web-th-customs-news", "web-rs-customs-vesti", "web-eec-news"] },
];

export const INDUSTRY_KINDS: Record<string, readonly IndustryKind[]> = { petrochemical: PETROCHEMICAL_KINDS, "zj-digital-policy": ZJ_DIGITAL_KINDS, "customs-compliance": CUSTOMS_KINDS };

/** 收录门槛：低于它不值得进客户的信息流。活动报道（基础分 − 18）和人事公示（− 32）都落在这一侧。 */
const INDUSTRY_VALUE_FLOOR: Record<string, number> = { petrochemical: 62, "zj-digital-policy": 70, "customs-compliance": 70 };

export function industryValueFloor(profile: string): number {
  return INDUSTRY_VALUE_FLOOR[profile] ?? 0;
}

/** 标题点名了具体品种或同业公司：越具体越能直接影响采购、报价和竞争判断。 */
const SPECIFIC = "(PTA|聚酯|涤纶|长丝|瓶片|切片|己内酰胺|乙二醇|MEG|PX|芳烃|桐昆|恒逸|新凤鸣|荣盛|恒力|盛虹)";
/** 标题里有可执行的动作：申报、公布、调价、投产、处罚——这类信息能直接推动一个动作。 */
const ACTION = "(申报|征集|公示|公布|印发|下达|调整|上调|下调|涨价|跌价|投产|扩产|检修|停产|收购|并购|处罚|立案|限产|开工|发布|中标|签约|净利润|营收|同比增长|产能|战略合作|获评)";
/** 活动报道：会议、论坛、年会、大赛、培训班。企业读不出决策信息。 */
const EVENT = "(会议|论坛|发布会|大赛|竞赛|培训|训班|研修|讲座|宣讲|年会|座谈|研讨|讨论会|峰会|展览|博览会|揭牌|典礼|仪式|分享会|交流会|调研|走访|总结会|工作会)";
/** 人事与内部管理：职称评审、干部考核、任职公示、社会组织管理——发在经信厅也不是产业信息。 */
const INTERNAL = "(职称|任职|录用|招聘|人事|干部|考核|评审|表彰|工会|团委|党支部|社会组织)";

const CREDIT_SPECIFIC = 8;
const CREDIT_ACTION = 6;
const PENALTY_EVENT = 18;
const PENALTY_INTERNAL = 32;
const CREDIT_WEEK = 12;
const CREDIT_MONTH = 6;

const sourceList = (ids: readonly string[]) => (ids.length ? sql(ids) : sql(["__no_source__"]));

// —— 关务档专属：两类「技术上正确、但和客户业务没交集」的内容，靠扣分沉到门槛以下 ——
// 判据只有一条：这条信息改不改变「我方的货能不能出口、能不能通关、能不能享优惠」。
/** 第三国之间的贸易救济裁决：只影响当事国自己的出口商，与我们的货无关。 */
const THIRD_COUNTRY_CASE = "(反倾销|反补贴|低于公平价值|五年复审|五年期复审|337 ?调查)";
/** 点名中国的裁决才是客户要的：他们自己的产品可能就在清单里。 */
const CHINA_RELATED = "(中国|对华|中华人民共和国|China|PRC)";
/** 制裁名单的逐条增删：合规部门查名单库，不读新闻。 */
const SDN_ROSTER = "(列入 ?SDN|移出 ?SDN|SDN ?名单|名单条目身份|名单变动|制裁名单更新|解除制裁|解冻|重复条目)";
/** 有操作影响的管制信息：通用许可证、实体与船舶、条例与行政令、行业性限制。 */
const SANCTION_SUBSTANTIVE = "(通用许可证|一般许可证|GL ?[0-9]|实体|船舶|船只|条例|行政令|行业|许可例外|实体清单)";
/** 高于任何一档的基础分差（82−70），命中即跌破门槛，不再只是排序靠后。 */
const PENALTY_OFF_TOPIC = 40;

/** 只有关务档加这两项：石化、浙江档的判据不同，共用会误伤。 */
function customsPenalty(profile: string) {
  if (profile !== "customs-compliance") return sql`+ 0`;
  return sql`
    - CASE WHEN p.title ~* ${THIRD_COUNTRY_CASE} AND p.title !~* ${CHINA_RELATED} THEN ${PENALTY_OFF_TOPIC} ELSE 0 END
    - CASE WHEN p.title ~* ${SDN_ROSTER} AND p.title !~* ${SANCTION_SUBSTANTIVE} THEN ${PENALTY_OFF_TOPIC} ELSE 0 END`;
}

function kindsOf(profile: string): readonly IndustryKind[] {
  const kinds = INDUSTRY_KINDS[profile];
  if (!kinds) throw new Error(`未登记的行业价值档：${profile}`);
  return kinds;
}

/** 这条内容属于哪一类（价格／政策／竞品／安全／行业）；未登记的源返回 NULL。 */export function industryKindSql(profile: string) {
  const branches = kindsOf(profile).map((kind) => sql`WHEN p.source_id IN ${sourceList(kind.sources)} THEN ${kind.label}`);
  return sql`(CASE ${branches.reduce((left, right) => sql`${left} ${right}`)} ELSE NULL::text END)`;
}

/** 企业价值分（0–100 之外不封顶也无妨，只用于排序和门槛）。 */
export function industryValueSql(profile: string) {
  const bases = kindsOf(profile).map((kind) => sql`WHEN p.source_id IN ${sourceList(kind.sources)} THEN ${kind.base}`);
  const base = sql`(CASE ${bases.reduce((left, right) => sql`${left} ${right}`)} ELSE 0 END)`;
  return sql`(
    ${base}
    + CASE WHEN p.title ~* ${SPECIFIC} THEN ${CREDIT_SPECIFIC} ELSE 0 END
    + CASE WHEN p.title ~* ${ACTION} AND p.title !~* ${EVENT} AND p.title !~* ${INTERNAL} THEN ${CREDIT_ACTION} ELSE 0 END
    - CASE WHEN p.title ~* ${EVENT} THEN ${PENALTY_EVENT} ELSE 0 END
    - CASE WHEN p.title ~* ${INTERNAL} THEN ${PENALTY_INTERNAL} ELSE 0 END
    + CASE WHEN coalesce(p.published_at, p.discovered_at) > now() - interval '7 days' THEN ${CREDIT_WEEK}
           WHEN coalesce(p.published_at, p.discovered_at) > now() - interval '30 days' THEN ${CREDIT_MONTH}
           ELSE 0 END
    ${customsPenalty(profile)}
  )`;
}
