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
  /**
   * 排除词只看标题。政策类档要开：摘要里出现「欺诈」「罚款」「查获」往往是政策本身的语境
   * （反欺诈工具延期、行政罚款计息利率、年度查获统计），按摘要排除会把政策原文一起剔掉。
   */
  excludeOnTitle?: boolean;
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
// 全国口径（科技部与宁波、江苏、广东、上海经信）：这些站点的「要闻/通知公告」栏目混着新闻稿与行政事务，
// 所以标题仍要「数字化主题 × 政策动作」双要素，但动作词放宽到规范性文件（办法、规定、细则、意见、条例），
// 主题词补上省级表达（智改数转、数智、数据要素、数字化转型）。
const NATIONAL_DIGITAL_TOPIC = "(网络安全|数据安全|工业互联网|人工智能|大模型|智能制造|数字化|数字经济|工业软件|信息技术应用创新|软件|算力|智能工厂|未来工厂|数字化车间|智能化改造|数智|智改数转|数字化转型|数据要素|新一代信息技术|机器人)";
const NATIONAL_DIGITAL_ACTION = "(申报|征集|公示|公布|认定|评定|评选|补贴|奖励|专项资金|扶持|支持|行动方案|实施方案|规划|管理办法|办法|规定|细则|意见|条例|实施|通知|名单|摸排|推荐|目录|试点|示范|揭榜)";
const NATIONAL_DIGITAL_PATTERN = `${NATIONAL_DIGITAL_TOPIC}.*${NATIONAL_DIGITAL_ACTION}|${NATIONAL_DIGITAL_ACTION}.*${NATIONAL_DIGITAL_TOPIC}`;
const POLICY_SCOPE_EXCLUDE = "(重点支持|重点面向|支持方向).{0,80}(航空航天|智能网联汽车|生物医药|医疗器械|低空经济|具身智能机器人|汽车产业)";
// 地方工信部门的「动态 / 要闻」栏目：发的是推进动态与新闻稿，不是文件，所以不再要求「政策动作」双要素；
// 但要求标题点明数字化主题，并挡掉会议、人事、党建、培训与常规工业运行口径。
// 这类站点一周只发几条，「工作动态」栏目近 7 天实测 0–2 条，靠的是省级口径覆盖而不是单站频率。
const DYNAMICS_DIGITAL_PATTERN = "(人工智能|大模型|算力|智算|数据中心|工业互联网|智能制造|数字化|数智|智改数转|数字化转型|数字经济|数据要素|工业软件|信息技术应用创新|智能工厂|未来工厂|数字化车间|机器人|5G|两化融合|大模型应用)";
const DYNAMICS_EXCLUDE = "(省委|省政府|党组|常务会议|全体会议|常委会|党建|党支部|主题教育|党史|廉政|巡视|巡察|人事|任免|干部|培训班|研修班|座谈会|表彰|走访|慰问|离退休|信访|值班|无线电|食盐|职称|物业|食堂|安全生产月|运动会|文艺)";
// 产业媒体（IT之家）：整源混着手机、笔记本、家电与游戏，只收 AI 本体、模型生态与算力基础设施。
// 在「AI 与数字化」板块里它承担的是「有量」的那一半：政策文件一周个位数，产业要闻一天就有几十条。
// 词表里带模型名与厂商名（Qwen／文心／Anthropic）是必须的：这些标题往往一个「AI」字都不写。
const MEDIA_AI_PATTERN = "(人工智能|大模型|生成式|AIGC|智能体|多模态|具身智能|自动驾驶|智能驾驶|算力|智算|数据中心|机器学习|深度学习|预训练|微调|推理|GPU|NPU|AI|Anthropic|OpenAI|Claude|ChatGPT|Gemini|Qwen|通义|文心|ERNIE|豆包|Kimi|DeepSeek|智谱|MiniMax|月之暗面|元宝|Sora|Llama|Grok|Copilot|MoE|开源模型|Apple Intelligence|Siri)";
const MEDIA_EXCLUDE = "(手机|笔记本|平板|耳机|手表|手环|显示器|路由器|电视|投影|音箱|机箱|显卡|处理器|加湿器|洗碗机|洗烘|洗衣机|冰箱|空调|扫地机|相机|镜头|剃须刀|充电|电池|开箱|上手|评测|跑分|参数|配置|售价|国补|直降|新低|破冰|秒杀|预售|开售|开卖|晒单|到手价|包邮|下单|早报|晚报|明星|绯闻|网红|销量|交付|乘用车|产销量|蔚来|理想汽车|小鹏|比亚迪|特斯拉|上汽|奇瑞|吉利|长城汽车|Switch|游戏|手游|主机|盲盒|故障|宕机|断网)";

// 关务与合规（运输物流客户）：三个官方栏目都混有非关务新闻，必须按标题过滤，不能整源放行。
// 日文标题补齐税関、関税、通関、貨物与 NACCS 等词；英文侧覆盖 CBP 新闻里的 trade、shipment 与 WRO。
const CUSTOMS_CORE = "(customs|tariff|duty|duties|import|export|clearance|excise|VAT|GST|origin|classification|AEO|border|quota|anti-dumping|safeguard|e-commerce|consignment|cargo|transit|bonded|trade|shipment|forced labor|withhold release order|WRO|counterfeit|关务|关税|海关|进出口|报关|清关|原产地|归类|反倾销|保税|跨境电商|税関|関税|輸入|輸出|通関|原産地|貨物|事後調査|特殊関税|NACCS|bea masuk|cukai|kepabeanan|pabean|tarif|impor|ekspor|таможен|пошлин|тариф|импорт|экспорт|сертификат|декларирован)";
// 外事礼节、人事与招聘、系统运维、执法个案与企业的资质开业：海关官网这几类内容都不含决策信息。
// 客户要的是政策与规则，所以整段剔除。注意 excludeOnTitle 让它只匹配标题：摘要里的「欺诈」「罚款」
// 「查获」常常是政策本身的语境（反欺诈工具延期、行政罚款计息利率），按摘要排除会误杀。
const CUSTOMS_EXCLUDE = "("
  // 外事礼节、人事与招聘
  + "wreath|merit-making|religious|auspicious|anniversary ceremony|retirement|obituary|vacancy|recruitment|job opening|webinar|sports day|football|music|festival greeting|採用|募集|説明会|人事|式典"
  // 系统停机与故障：临时运维公告，不是规则
  + "|停机|故障|服务中断|无法接收|系统维护"
  // 执法个案：查获、扣押、逮捕、判决、突袭都是个案处置，只有通报价值
  + "|查获|扣押|缴获|被捕|判刑|监禁|定罪|判处|逮捕|起诉|突袭|洗钱|被罚款|执法行动"
  // 企业个案：免税区开业、资质认可与续期、行政收据，是企业自己的事，不是政策
  + "|开始运营|正式开放|获认可为|获准|收款收据|资格续期|资格复核|资格临时中止"
  // 机构事务：CBP 把某家实验室认定为「商业计量/检测机构」、口岸设点与撤销、报关行年费，
  // 是美国海关自己的行政记录；客户报关时既不选实验室也不缴这笔年费。
  + "|认可为商业|商业计量|计量与检测实验室|获批成为商业计量|水上飞机|报关行许可证年费"
  // 行政信息收集公示（Paperwork/OMB）：美国联邦公报每天几十条「就某项信息收集征求意见」，
  // 属于文书流程，不改变任何归类、税率或申报口径。
  + "|信息收集|管理和预算办公室"
  // AEO 资质个案：泰国海关署逐条公示「谁取得/被取消报关代理资格」，是代理行自己的事。
  // 只拦个案公告，不拦 AEO 互认与便利化政策。
  + "|AEO ?标准级|AEO.{0,10}(资质|资格)"
  // 组织事务：年度报告、合作声明、经验分享会、加入公约的仪式性公告 —— 没有可执行内容。
  + "|年度报告|WOAH|智能海关|加入修订版|合作新协议|讨论深化|向企业界介绍|分享颠覆性"
  // 与货物贸易无关的领域：移民费用、旅客名单、游艇巡航、出口端系统试点（含英文站点条目）。
  // 不拦「电力进口」：欧盟 CCI 电力进口指南那条带 CBAM 合规口径，客户要的正是 CBAM。
  + "|移民|旅客信息|游艇|seaplane|电子出口舱单|文件影像系统|DIS ?试点|客户代表技术|CRTAP"
  // 单一企业的保税区资格：英业达被取消运营资格是这家企业自己的事，不是税则变化。
  + "|FREE ZONE|取消.{0,40}保税区运营"
  + ")";
// 泰国海关署「新闻」栏目近九成是本署外事往来（会见代表团、出席晚宴、主持开幕式），标题里几乎必带
// Customs Department 这个机构名，所以不能套 CUSTOMS_CORE（它含 customs 一词，等于不过滤），
// 改用只看实质动作的窄口径：公告、豁免、税则、管制、查获、协定与原产地。
const TH_CUSTOMS_NEWS = "(notification|announcement|exempt|duty-free|exemption|tariff|export control|re-export|dual-use|seiz|confiscat|smuggl|evasion|penalt|AJCEP|ATIGA|RCEP|rules of origin|classification|preliminary ruling|quota|customs procedure|e-document)";
// 美国联邦公报的 USTR 文件是 301/232 关税措施、产品排除与贸易协定的法定原文；也会登听证会与任命，
// 仍按标题过一遍，只留关税与贸易措施类。中文标题保留「301」「232」「关税」等词，动词名词译成中文。
const USTR_TARIFF = "(section 301|section 232|301|232|tariff|duty|duties|exclusion|safeguard|subsid|trade agreement|investigation|trade act|import restriction|export control|market access|quota|GSP|preference program|关税|加征|排除|清单|配额|301|232|贸易协议|贸易协定|市场准入|普惠制)";
// 国际贸易署在联邦公报上的文件以反倾销、反补贴裁决为主，其余是出口贸易证书与行业咨询。
// 中文标题全是「反倾销/反补贴/复审/初裁/终裁」，必须用中文词才能命中。
const AD_CVD = "(antidumping|anti-dumping|countervailing|dumping|less than fair value|sunset review|administrative review|final results|preliminary determination|material injury|subsid|反倾销|反补贴|复审|初裁|终裁|低于公平价值|实质损害|日落复审|行政复审|倾销)";
// 外国资产控制办公室（OFAC）：制裁名单与指定为主，也有大量程序性通知（许可证指引、报告要求），
// 只收有制裁动作的条目——SDN 指定、除名、查封、处罚、制裁条例修订。中文标题保留 SDN/OFAC 缩写。
const OFAC_ACTION = "(sanction|SDN|specially designated|designation|delisting|removal|blocked|freez|seiz|penalt|civil enforcement|settlement|sanctions program|specified persons|unblock|licen|transactions prohibited|制裁|列入|名单|冻结|指定|除名|查封|处罚|许可证|通用许可|资产冻结|SDN)";
// 工业安全局（BIS）：出口管制与实体清单为主，混有就业统计、研讨会通知，只收管制动作类条目。
// 中文标题保留 BIS/EAR/232 缩写与「实体清单」「出口管制」等中文词。
const BIS_CONTROL = "(export control|entity list|end-user|end user|licen|denied person|unverified list|military end use|sanction|export administration|de minimis|decontrol|removal|addition to the entity|EAR|encryption control|national security control|出口管制|实体清单|最终用户|许可证|拒绝令|临时最终规则|出口禁令|出口管理|管制|232|国家安全|BIS)";
// 国际贸易委员会（ITC）：337 调查、反倾销/反补贴终裁、保障措施为主，也发年度报告与数据产品。
// 中文标题保留「337」数字与「反倾销/反补贴/复审/终裁」等中文词。
const ITC_ACTION = "(section 337|337 investigation|antidumping|anti-dumping|countervailing|subsid|material injury|safeguard|sunset review|final determination|general exclusion order|limited exclusion order|cease and desist|investigation|337|反倾销|反补贴|复审|初裁|终裁|实质损害|排除令|停止令|保障措施|调查|损害)";
// WTO 新闻横跨农业补贴、服务贸易、争端解决与人事，用 CUSTOMS_CORE 会因 trade 一词几乎全收，
// 所以单列一档：只放关税、贸易救济、配额、贸易便利化这类与关务直接相关的议题。
const WTO_CORE = "(tariff|tariffs|anti-dumping|anti dumping|safeguard|countervail|subsid|quota|quotas|duty|duties|customs|trade facilitat|rules of origin|import ban|export restriction|import licen|import surge|market access|dispute settlement|tariff rate quota)";

export const INDUSTRY_PROFILES: Record<string, IndustryProfile> = {
  "customs-compliance": {
    // 新加坡海关的 feed 只有公告与通函，整源都是关务口径；
    // 塞尔维亚海关署的新闻栏目只发本署公告与执法动态，同属整源关务；
    // 财政部关税司「政策文件」栏目只放国务院关税税则委员会的公告与通知，整源即关税口径；
    // 世界海关组织新闻室只发 WCO 自身的技术援助、公约与能力建设动态，同属整源关务；
    // 泰国海关署「海关公告」栏目逐条是税则、AEO、保税区、收据这类正式文件，整源即关务口径。
    whole: ["rss-sg-customs-news", "web-rs-customs-vesti", "web-cn-gss-tariff", "web-wco-newsroom", "web-th-customs-announce", "json-fr-cbp-documents"],
    titled: [{
      // 日本、欧盟、美国 CBP 是海关官网新闻；南非 SARS、印尼 JDIH 是财税法规库，
      // 新加坡 IRS 是税务局新闻室，欧亚经济委员会（EEC）新闻混合经贸与政治议题，
      // 四者都混有非关税内容，按标题命中 CUSTOMS_CORE 才收（印尼语词尾与俄语词干已补进 CUSTOMS_CORE）。
      sources: ["web-eu-tax-customs-news", "web-jp-customs-news", "rss-us-cbp-newsroom", "rss-za-sars-feed", "rss-id-kemenkeu-jdih", "web-sg-iras-newsroom", "web-eec-news"],
      pattern: CUSTOMS_CORE,
    }, {
      // 泰国海关署新闻以礼节性外事为主，用更窄的实质动作口径，避免把会晤与典礼灌进话题。
      sources: ["web-th-customs-news"],
      pattern: TH_CUSTOMS_NEWS,
    }, {
      // 美国联邦公报：USTR 是关税措施与排除清单的法定原文，ITA 是反倾销反补贴裁决。
      sources: ["json-fr-ustr-documents"],
      pattern: USTR_TARIFF,
    }, {
      sources: ["json-fr-ita-documents"],
      pattern: AD_CVD,
    }, {
      // 美国联邦公报：OFAC 是制裁与指定，BIS 是出口管制与实体清单，ITC 是 337 调查与反倾销终裁。
      sources: ["json-fr-ofac-documents"],
      pattern: OFAC_ACTION,
    }, {
      sources: ["json-fr-bis-documents"],
      pattern: BIS_CONTROL,
    }, {
      sources: ["json-fr-itc-documents"],
      pattern: ITC_ACTION,
    }, {
      // WTO 覆盖面比关务宽得多，单独用更窄的 WTO_CORE 兜住关税与贸易救济类议题。
      sources: ["rss-wto-news"],
      pattern: WTO_CORE,
    }],
    core: CUSTOMS_CORE,
    exclude: CUSTOMS_EXCLUDE,
    excludeOnTitle: true,
  },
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
  // 全国口径的部委与省市经信源（科技部、宁波、江苏、广东、上海）用放宽后的动作词，口径仍以「政策」为准：
  // 招标采购、遴选代理、资格公示这些行政事务一律排除，避免把板块冲成公告栏。
  "zj-digital-policy": {
    whole: [],
    titled: [
      {
        sources: ["web-zj-jxt-policy", "web-hangzhou-jxj-policy", "web-jiaxing-jxj-policy"],
        pattern: ZJ_DIGITAL_PATTERN,
        exclude: POLICY_SCOPE_EXCLUDE,
      },
      {
        sources: ["web-most-dynamics", "web-ningbo-jxj-policy", "web-jiangsu-gxt-policy", "web-guangdong-gxt-policy", "web-shanghai-sheitc-policy", "web-beijing-jxj-policy", "web-fujian-gxt-policy", "json-gov-policy-bm", "web-jilin-gxt-policy", "web-heilongjiang-gxt-policy", "web-yunnan-gxt-policy"],
        pattern: NATIONAL_DIGITAL_PATTERN,
        exclude: POLICY_SCOPE_EXCLUDE,
      },
      // 地方推进动态：只要标题点明数字化主题，不要求「政策动作」。
      {
        sources: ["web-beijing-jxj-dynamics", "web-jilin-gxt-dynamics", "web-heilongjiang-gxt-industry", "web-yunnan-gxt-dynamics"],
        pattern: DYNAMICS_DIGITAL_PATTERN,
        exclude: DYNAMICS_EXCLUDE,
      },
      // 产业媒体：只收 AI 本体与算力基础设施，消费电子一律不进。
      {
        sources: ["rss-ithome"],
        pattern: MEDIA_AI_PATTERN,
        exclude: MEDIA_EXCLUDE,
      },
    ],
    core: ZJ_DIGITAL_TOPIC,
    exclude: "(无线电|频率占用费|食盐|行政执法监督|职称|评审结果|考核结果|招标|采购|遴选|中标|比选|磋商|成交|废标|流标|资格预审|食品安全|环保督察|疫情防控|信访|值班)",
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
  // 排除词默认看 search_text（标题+摘要）；政策类档改成只看标题，避免摘要语境误伤政策。
  const exclusion = profile.excludeOnTitle
    ? sql`(p.title !~* ${profile.exclude} AND coalesce(p.original_title, '') !~* ${profile.exclude})`
    : sql`p.search_text !~* ${profile.exclude}`;
  const relevant = sql`((${branches.reduce((left, right) => sql`${left} OR ${right}`)}) AND ${exclusion})`;
  // 相关性只解决「是不是这个行业」，价值门槛再解决「值不值得给客户看」——协会年会、技术交流会过不了这一关。
  return sql`(${relevant} AND ${industryValueSql(name)} >= ${industryValueFloor(name)})`;
}

/** `profile` 是档名（SQL 文本）；NULL 表示不按行业相关性过滤。 */
export function industryCondition(profile: ReturnType<typeof sql>) {
  const branches = knownProfiles.map((name) => sql`(${profile} = ${name} AND ${industryProfileCondition(name)})`);
  return sql`(${profile} IS NULL OR ${branches.reduce((left, right) => sql`${left} OR ${right}`)})`;
}
