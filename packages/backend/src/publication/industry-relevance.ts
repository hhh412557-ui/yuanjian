// 行业板块的相关性档：一个主题绑定多个信源时不能整源放行。
//
// 一个主题绑定的源里，三种源要三种判法：
//   1) 行业协会与竞品官网（化纤协会、石化联合会、化学品安全协会、桐昆）——整源都是本行业内容，整源放行。
//   2) 口径混杂的统计与政务源（统计局数据发布、应急管理部、生态环境部、能源局）——大量内容与行业无关
//      （GDP、社零、房价、执法资格培训班、资产盘活、人事会见），必须回到标题看它到底在讲什么。
//   3) 其余源——正文（标题+摘要）命中行业本体词才算。
// 「人工智能」「申报」「补贴」这类泛词一律不进本体词：国务院的就业、住房政策里到处是它们。
import { sql } from "../db.ts";
import { industryValueFloor, industryValueSql } from "./industry-value.ts";

/** 标题必须命中自己那条词的源（口径混杂的政务/统计源）。 */
export interface IndustryTitleRule {
  sources: readonly string[];
  pattern: string;
  /** 正文/摘要明确限定其他行业范围时排除。 */
  exclude?: string;
}

export interface IndustryProfile {
  /** 源整体垂直：整源放行，不再逐条判断（排除词仍生效）。 */
  whole: readonly string[];
  /** 标题规则：按源各自判断「这条到底在讲什么」。 */
  titled: readonly IndustryTitleRule[];
  /** 其余源的正文（标题+摘要）必须命中它。 */
  core: string;
  /** 与行业无关的消费品/民生主题：行业协会也会转载这类通报，不放进行业板块。 */
  exclude: string;
}

// 石油化工化纤：上游炼化与原料（乙烯、丙烯、芳烃、PTA）、中游聚合（聚酯、切片）、
// 下游纤维（涤纶、长丝、瓶片）、同业公司，以及环保合规与安全生产。
const PETROCHEMICAL_CORE = "(石油|石化|炼化|化工|化纤|化学纤维|聚酯|涤纶|长丝|瓶片|切片|己内酰胺|乙二醇|MEG|乙烯|丙烯|芳烃|PX|PTA|尼龙|煤化工|油气|原油|天然气|危险化学品|危化品|中石协|纺织|印染|能源装备|氢氟酸|污染防治|碳排放|双碳|节能降碳|绿色工厂|桐昆|恒逸|新凤鸣|荣盛|恒力|盛虹)";
const NDRC_INDUSTRY_PATTERN = "(成品油|石油|原油|天然气|煤炭|能源|重要工业品|生产资料|化工|化纤|石化|聚酯|乙二醇|PTA|PX|芳烃|工业原料|产业链|供需|电力)";
const PRICE_FACTOR_PATTERN = "(油价|原油|石油|成品油|汽油|柴油|天然气|OPEC|霍尔木兹|红海航运|能源停火).*(价格|供应|出口|产量|袭击|制裁|停火|上涨|下跌|涨|跌|协议|平抑|放缓|承压)|((供应|出口|袭击|制裁|停火|冲突|局势|飓风|协议|平抑).*(油价|原油|石油|成品油|汽油|柴油|天然气|OPEC|霍尔木兹|红海航运))";
// 浙杭嘉经信政务源（服务「AI 与数字化政策」板块）：领导口径——面向网络安全、人工智能、数字化改造的
// 政策、申报与补贴进安全板块；工业运行类的常规政务内容（绿色工厂、职称评审、园区复核）不放。
const ZJ_DIGITAL_TOPIC = "(网络安全|数据安全|工业互联网|人工智能|大模型|智能制造|数字化|数字经济|工业软件|信息技术应用创新|软件|算力|智能工厂|未来工厂|数字化车间|智能化改造|数字化改造|企业上云|两化融合)";
const ZJ_DIGITAL_ACTION = "(申报|征集|公示|公布|认定|评定|评选|补贴|奖励|专项资金|扶持|支持|行动方案|实施方案|规划|管理办法|通知|名单|项目|摸排|推荐|目录|试点)";
const ZJ_DIGITAL_PATTERN = `${ZJ_DIGITAL_TOPIC}.*${ZJ_DIGITAL_ACTION}|${ZJ_DIGITAL_ACTION}.*${ZJ_DIGITAL_TOPIC}`;
const POLICY_SCOPE_EXCLUDE = "(重点支持|重点面向|支持方向).{0,80}(航空航天|智能网联汽车|生物医药|医疗器械|低空经济|具身智能机器人|汽车产业)";

export const INDUSTRY_PROFILES: Record<string, IndustryProfile> = {
  petrochemical: {
    whole: [
      // 行业协会与专业机构：整源都是本行业内容。
      "web-ccfa-news", "web-ccfa-notices", "web-ccfa-statistics", "web-ccfa-pta-spot", "web-ccsa-accident-briefs",
      // 行情适配器只输出上期所原油合约；四家巨潮公告源只输出本公司法定披露公告。
      "json-shfe-daily-futures",
      "json-cninfo-tongkun", "json-cninfo-hengyi", "json-cninfo-rongsheng", "json-cninfo-xinfengming",
    ],
    titled: [
      // 统计局数据发布：只留「流通领域重要生产资料市场价格」，其余是 GDP、社零、房价等宏观口径。
      { sources: ["web-stats-data-release"], pattern: "(生产资料|流通领域).*(价格|市场)|价格变动" },
      { sources: ["web-ndrc-news", "web-ndrc-policy"], pattern: NDRC_INDUSTRY_PATTERN },
      { sources: ["rss-bbc-chinese", "rss-guardian-world", "rss-npr-news"], pattern: PRICE_FACTOR_PATTERN },
      { sources: ["web-tk-company-news", "web-hengyi-company-news", "web-xinfengming-company-news", "web-hengli-company-news", "web-rongsheng-company-news"], pattern: "((恒逸|桐昆|新凤鸣|恒力|荣盛).*(净利润|营收|产能|产量|投产|开工|扩产|项目|签约|绿色工厂|市场|原料|出口|战略合作|获评|检修|停产|价格|收购|并购|处罚|公告|发布|基地|装置|产线)|(净利润|营收|产能|产量|投产|开工|扩产|项目|签约|绿色工厂|市场|原料|出口|战略合作|获评|检修|停产|价格|收购|并购|处罚|公告|发布|基地|装置|产线).*(恒逸|桐昆|新凤鸣|恒力|荣盛))" },
      // 应急管理、生态环境、能源局：标题必须点明行业，正文顺带提一句不算。
      // 应急管理部综合新闻优先保留直接关联石化/危化企业的隐患、事故与举报案例。
      { sources: ["web-mem-work-dynamics"], pattern: "(安全生产举报|事故隐患内部报告|事故隐患.*奖励|生产经营单位.*事故隐患|危化品.*(事故|隐患|泄漏)|化工.*(事故|隐患|泄漏))" },
      { sources: ["web-mem-work-dynamics", "web-mem-policy", "web-mee-policy", "web-nea-news"], pattern: PETROCHEMICAL_CORE },
      // 石油和石油化工设备工业协会：会员是钻采与装备企业，标题点到化纤／聚酯／纤维才与本客户有关。
      { sources: ["web-cpei-dynamics", "web-cpei-notices"], pattern: PETROCHEMICAL_CORE },
    ],
    core: PETROCHEMICAL_CORE,
    // 「食品」不进排除词：瓶片本身就是食品级包装材料，不能误杀。
    // 无线电、频率占用费、食盐专营、行政执法监督、互联网大会：政务站点会发，但与化纤企业的经营无关。
    exclude: "(纸尿裤|婴幼儿|奶粉|化妆品|玩具|家电|汽车消费|住房消费|住宅|商品房|房地产|无线电|频率占用费|食盐|行政执法监督|乌镇|互联网大会|歌手比赛|员工文体|员工活动|职工活动|文艺演出|团建活动|收盘 0(，|,).*结算 0)",
  },
  // 浙江经信厅与杭州、嘉兴经信局 → 「AI 与数字化政策」主题（特色安全组）：源绑定 + 标题双要素
  // （数字化/安全主题 × 政策动作），只放行领导点名要的那类内容。
  "zj-digital-policy": {
    whole: [],
    titled: [
      {
        sources: ["web-zj-jxt-policy", "web-hangzhou-jxj-policy", "web-jiaxing-jxj-policy"],
        pattern: ZJ_DIGITAL_PATTERN,
        exclude: POLICY_SCOPE_EXCLUDE,
      },
    ],
    core: ZJ_DIGITAL_TOPIC,
    exclude: "(无线电|频率占用费|食盐|行政执法监督|乌镇|互联网大会|职称|评审结果|考核结果)",
  },
};

const knownProfiles = Object.keys(INDUSTRY_PROFILES);

/** 档名是否登记过：topics.json 或试读主题写错名字时，加载即报错，而不是静默不过滤。 */
export function isIndustryProfile(name: string): boolean {
  return knownProfiles.includes(name);
}

/** 空数组会让 `IN ()` 变成语法错误：给一个不可能命中的哨兵（不能用 NUL，PostgreSQL 参数拒绝 U+0000）。 */
const sourceList = (ids: readonly string[]) => (ids.length ? sql(ids) : sql(["__no_source__"]));

/** 一条档自己的条件（`p` 是 publications 的别名）：相关性 + 价值门槛。 */
export function industryProfileCondition(name: string) {
  const profile = INDUSTRY_PROFILES[name];
  if (!profile) throw new Error(`未登记的行业相关性档：${name}`);
  const titledSources = profile.titled.flatMap((rule) => rule.sources);
  const branches = [
    sql`p.source_id IN ${sourceList(profile.whole)}`,
    ...profile.titled.map((rule) => sql`(
      p.source_id IN ${sourceList(rule.sources)}
      AND p.title ~* ${rule.pattern}
      ${rule.exclude ? sql`AND p.search_text !~* ${rule.exclude}` : sql``}
    )`),
    sql`(p.source_id NOT IN ${sourceList([...profile.whole, ...titledSources])} AND p.search_text ~* ${profile.core})`,
  ];
  const relevant = sql`((${branches.reduce((left, right) => sql`${left} OR ${right}`)}) AND p.search_text !~* ${profile.exclude})`;
  // 相关性只解决「是不是这个行业」，价值门槛再解决「值不值得给客户看」——协会年会、技术交流会过不了这一关。
  return sql`(${relevant} AND ${industryValueSql(name)} >= ${industryValueFloor(name)})`;
}

/** `profile` 是档名（SQL 文本）；NULL 表示不按行业相关性过滤。 */
export function industryCondition(profile: ReturnType<typeof sql>) {
  const branches = knownProfiles.map((name) => sql`(${profile} = ${name} AND ${industryProfileCondition(name)})`);
  return sql`(${profile} IS NULL OR ${branches.reduce((left, right) => sql`${left} OR ${right}`)})`;
}
