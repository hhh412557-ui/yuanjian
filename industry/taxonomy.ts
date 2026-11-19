// 这个产品的分类体系：通用信息、AI、时政、网络安全特色内容的类别、标签词表和主体词典。
// 模型按这里的词表打标签，主题页（topics.json）按标签归类，筛选栏按类别分组。
// 换行业时：类别的 key 会出现在网址里（/all?category=…），上线后就不要再改；标签和名录可以随时增减。

/**
 * 网页上的类别（筛选栏、卡片角标、RSS 分类订阅）。key 是网址和接口里的身份，上线后不要改。
 * section 是日报里的分节标题（几个类别可以共用一节，按这里的顺序排）；guide 告诉结构抽取模型这一类收什么、
 * 和相邻类别的边界在哪（总的归类原则写在 prompts/structure.md 里）。
 * commentary 标出评论类（教程、观点）：日报写过的事又有评论类的后续报道，只占一行快讯（报道它的信源够多时除外）。
 * 没归上类的资料在日报里放进第一个 key 为 industry 的类别所在的节（没有就放最后一节）。
 * feedLabel 是分类 RSS 标题里的名字（不写就用 label）。公开接口、RSS 和 MCP 里要把一类并进另一类发布，写在站点设置里（site/site.ts 的 PUBLIC_CATEGORIES）。
 */
export const CATEGORIES = [
  { key: "ai-models", label: "模型", feedLabel: "AI 模型", section: "模型发布/更新", guide: "模型本身的发布、版本、权重开放、能力或价格变化，以及既有榜单上的模型成绩。公布一次跑分不是发布新基准，也不是教程。" },
  { key: "ai-products", label: "产品", feedLabel: "AI 产品", section: "产品发布/更新", guide: "可使用的 AI 产品、功能、应用、工具、API、平台和工程组件的发布更新。模型厂商发布的推理框架、算子库、硬件适配组件仍是产品，不能因为厂商名归成模型。" },
  { key: "industry", label: "行业", feedLabel: "行业动态", section: "行业动态", guide: "已发生的公司经营、融资并购、人事、合作、诉讼、政策、真实安全事故及调查进展。新闻由当事人发帖、带有态度，也不因此变成观点。" },
  { key: "current-affairs", label: "时政", feedLabel: "时政", section: "时政与社会", guide: "政府、国际组织和公共机构的政策、会议、选举、外交、社会治理与公共事件。只收材料中有明确事实的内容，不把评论或标题猜测写成政策事实。" },
  { key: "general-news", label: "综合新闻", feedLabel: "综合新闻", section: "综合新闻", guide: "科技、商业、科学、社会、文化和全球新闻中有清晰事件与公共信息价值的内容。泛泛转载、无事实增量的聚合稿和广告不归入此类。" },
  { key: "security-advisory", label: "安全通报", feedLabel: "安全通报", section: "网络安全特色", guide: "CNCERT、CNVD、工信部、网信办、CISA 等机构发布的安全公告、通报、预警、处置要求与合规动态。" },
  { key: "vulnerability", label: "漏洞与风险", feedLabel: "漏洞与风险", section: "网络安全特色", guide: "CVE、NVD、CNVD 以及厂商漏洞公告、补丁、风险评级、影响范围和利用状态。" },
  { key: "threat-intel", label: "威胁情报", feedLabel: "威胁情报", section: "网络安全特色", guide: "勒索、数据泄露、攻击组织、恶意软件、钓鱼、供应链和入侵活动的事实性情报。" },
  { key: "research", label: "安全研究", feedLabel: "安全研究", section: "网络安全特色", guide: "漏洞复现、样本分析、检测方法、威胁报告和可验证的网络安全研究。" },
  { key: "practice", label: "安全实践", feedLabel: "安全实践", section: "网络安全特色", guide: "应急响应、检测规则、配置建议、攻防演练和可迁移的安全工程方法。", commentary: true },
  { key: "paper", label: "论文", feedLabel: "论文", section: "论文研究", guide: "以新研究方法、实验设计与发现为核心的论文、技术报告、新基准或研究数据集。系统性红队实验属于研究；既有榜单成绩归模型，真实事故的新闻调查归行业。" },
  { key: "tip", label: "教程", section: "技巧与观点", guide: "读者可以照着使用的方法、提示词、工具用法、工程实践复盘与技术讲解。重点是可复用的做法；单纯发布工具归产品，只有态度和预测而无做法归观点。", commentary: true },
  { key: "opinion", label: "观点", section: "技巧与观点", guide: "重点是作者的解释、判断、主张、预测、评论或访谈观点。讨论市场不自动归行业，作者是名人不自动归观点。", commentary: true },
] as const satisfies ReadonlyArray<{ key: string; label: string; feedLabel?: string; section: string; guide: string; commentary?: true }>;

/**
 * 这个行业最受关注的一类发布（AI 行业是新模型）：日报报头的“N 个新模型”、改分类后修订已出的报告都按它数。
 * category 是类别，tag 是标签，两者都对上才算；unit 接在数字后面。
 * 没有这样一类的行业设成 null，报头就不显示这个数。
 */
export const RELEASE: { category: string; tag: string; unit: string } | null = { category: "ai-models", tag: "模型发布", unit: "个新模型" };

/** 周报月报的总述可以直接写、不必在报道里找到出处的行业通用词（小写）。站名会自动算进去。 */
export const PLAIN_TERMS: readonly string[] = ["ai", "api", "llm", "gpu", "agi", "ceo", "ipo", "新闻", "时政", "政策", "社会", "安全"];

/**
 * 内容理解一步给每篇资料判的“内容类型”（写在 prompts/content-understanding.md 里，改了类型要同步改那份提示词）。
 * 评分提示词（prompts/selection-score.md）按类型给五个维度不同的权重。
 */
export const ITEM_TYPES = [
  "model_release", "product_launch", "tool_or_prompt", "research_paper", "industry_event", "opinion_analysis", "tutorial_explainer",
  "current_affairs", "general_news", "security_advisory", "vulnerability_disclosure", "threat_report", "incident_report", "policy_update",
] as const;

// ── 标签词表 ────────────────────────────────────────────────────────────────────────────

/** 每篇资料的第一个标签必须是这些“分类标签”之一。 */
export const CATEGORY_TAGS = [
  "产品更新", "模型发布", "论文/研究", "开源/仓库", "教程/实践", "现象/趋势", "大佬观点", "评测/基准", "安全/对齐", "行业动态", "政策/监管",
  "时政", "综合新闻", "监管通报", "漏洞披露", "威胁情报", "安全事件", "安全研究", "实战/工具", "分析/观点", "非AI/通用工具", "其他",
] as const;

/** 可选的主题标签。 */
export const TOPIC_TAGS = [
  "Agent", "编码", "推理", "多模态", "语音", "视频", "图像生成", "RAG", "端侧", "数据/训练", "搜索", "部署/工程", "开源生态", "具身智能", "MCP/工具调用",
  "时政", "综合新闻", "网络安全", "勒索情报", "CVE", "NVD", "CNVD", "数据泄露", "恶意软件", "钓鱼攻击", "供应链", "云安全", "身份与访问", "终端安全", "工业控制", "石化化纤", "安全运营", "漏洞利用", "安全媒体", "海外媒体", "厂商研究", "监管合规", "公开源", "待验证",
] as const;

/** 可选的实体标签（公司、机构、平台）。 */
export const ENTITY_TAGS = [
  "OpenAI", "Anthropic", "DeepSeek", "DeepMind", "Google", "Meta", "Microsoft", "xAI", "Hugging Face", "GitHub", "arXiv",
  "CNCERT", "CNVD", "工信部", "网信办", "CISA", "NVD", "FreeBuf", "安全牛", "嘶吼", "看雪", "永信至诚", "Cisco", "Palo Alto Networks", "Sophos", "Mandiant", "BleepingComputer", "The Hacker News", "BBC", "The Guardian", "NPR", "The Economist",
] as const;

/** 模型常写的近义词，统一成词表里的写法。 */
export const TAG_SYNONYMS: Readonly<Record<string, string>> = {
  "教程/玩法": "教程/实践", "技巧/最佳实践": "教程/实践", "合作/生态": "行业动态", "融资/收购": "行业动态", "公司动态": "行业动态",
  合作: "行业动态", 生态: "行业动态", 融资: "行业动态", 收购: "行业动态", 投资: "行业动态", 并购: "行业动态",
  政策: "政策/监管", 监管: "政策/监管", 法规: "政策/监管", 安全: "安全/对齐", 对齐: "安全/对齐",
  论文: "论文/研究", 研究: "论文/研究", paper: "论文/研究", papers: "论文/研究",
  "open-source": "开源/仓库", 开源: "开源/仓库", 仓库: "开源/仓库", repo: "开源/仓库",
  教程: "教程/实践", 玩法: "教程/实践", 指南: "教程/实践", 技巧: "教程/实践", 最佳实践: "教程/实践", 实践: "教程/实践",
  产品: "产品更新", 更新: "产品更新", 发布: "模型发布", 模型: "模型发布", 趋势: "现象/趋势", 现象: "现象/趋势", 观点: "大佬观点",
  视频生成: "视频", 非ai: "非AI/通用工具", "non-ai": "非AI/通用工具", 通用工具: "非AI/通用工具", 工程工具: "非AI/通用工具",
  安全扫描: "非AI/通用工具", devops: "非AI/通用工具", 行业: "行业动态", 动态: "行业动态",
  时政新闻: "时政", 政治: "时政", 政策新闻: "政策/监管", 综合资讯: "综合新闻", 国际新闻: "综合新闻", 社会新闻: "综合新闻",
  监管通报: "监管通报", 漏洞: "漏洞披露", 漏洞库: "漏洞披露", CVE: "CVE", cve: "CVE", 勒索: "勒索情报", 勒索软件: "勒索情报",
  暗网: "威胁情报", 数据泄露: "数据泄露", 攻击: "威胁情报", 入侵: "威胁情报", 威胁报告: "威胁情报", 安全事件: "安全事件",
  安全研究: "安全研究", 研究报告: "安全研究", 实战: "实战/工具", 检测: "实战/工具", 厂商研究: "厂商研究", 海外安全: "海外媒体",
};

// ── 公司与主体 ──────────────────────────────────────────────────────────────────────────

/**
 * 公司主题：id → 显示名、卡片上显示的标签（null 表示只用 entity:<id> 归类）、别名。
 * aliases 给结构抽取模型看；otherNames 是公司自己的其他称呼（官方账号名、子品牌），
 * 把事实的主体对到发布方时也认它们。
 */
export const ENTITIES: Record<string, { name: string; displayTag: string | null; aliases: string[]; otherNames?: string[] }> = {
  "world-labs": { name: "World Labs", displayTag: null, aliases: ["World Labs"] },
  "thinking-machines": { name: "Thinking Machines Lab", displayTag: null, aliases: ["Thinking Machines"] },
  amd: { name: "AMD", displayTag: null, aliases: ["AMD", "Advanced Micro Devices"] },
  openai: { name: "OpenAI", displayTag: "OpenAI", aliases: ["OpenAI", "ChatGPT", "Sora", "Codex", "GPT"], otherNames: ["OpenAI Developers"] },
  anthropic: { name: "Anthropic", displayTag: "Anthropic", aliases: ["Anthropic", "Claude"], otherNames: ["Claude Code"] },
  google: { name: "Google", displayTag: "Google", aliases: ["Google", "DeepMind", "Gemini", "谷歌"], otherNames: ["Google DeepMind", "Google Research", "Google AI", "Google Labs", "Google Cloud"] },
  deepseek: { name: "DeepSeek", displayTag: "DeepSeek", aliases: ["DeepSeek", "深度求索"] },
  qwen: { name: "千问 Qwen", displayTag: null, aliases: ["Qwen", "通义", "阿里"], otherNames: ["通义千问", "千问", "千问APP", "Qwen Team", "通义实验室", "阿里巴巴", "Alibaba", "阿里云", "Alibaba Cloud"] },
  kimi: { name: "Kimi / 月之暗面", displayTag: null, aliases: ["Kimi", "月之暗面", "Moonshot"], otherNames: ["Moonshot AI"] },
  minimax: { name: "MiniMax", displayTag: null, aliases: ["MiniMax", "海螺"], otherNames: ["稀宇科技"] },
  zhipu: { name: "智谱 GLM", displayTag: null, aliases: ["智谱", "GLM", "Z.ai"], otherNames: ["智谱AI", "Zhipu", "Zhipu AI"] },
  xai: { name: "xAI", displayTag: "xAI", aliases: ["xAI", "Grok"], otherNames: ["SpaceXAI"] },
  meta: { name: "Meta", displayTag: "Meta", aliases: ["Meta", "Llama"], otherNames: ["Meta AI", "AI at Meta"] },
  microsoft: { name: "Microsoft", displayTag: "Microsoft", aliases: ["Microsoft", "微软", "Copilot"], otherNames: ["Microsoft Research", "Microsoft AI"] },
  nvidia: { name: "NVIDIA", displayTag: null, aliases: ["NVIDIA", "英伟达"] },
  "hugging-face": { name: "Hugging Face", displayTag: "Hugging Face", aliases: ["Hugging Face"], otherNames: ["HuggingFace"] },
  cursor: { name: "Cursor", displayTag: null, aliases: ["Cursor", "Anysphere"] },
  openrouter: { name: "OpenRouter", displayTag: null, aliases: ["OpenRouter"] },
  databricks: { name: "Databricks", displayTag: null, aliases: ["Databricks"] },
  langchain: { name: "LangChain", displayTag: null, aliases: ["LangChain"], otherNames: ["LangChain AI"] },
  vllm: { name: "vLLM", displayTag: null, aliases: ["vLLM"], otherNames: ["vLLM Project"] },
  apple: { name: "Apple", displayTag: null, aliases: ["Apple", "苹果"], otherNames: ["Apple Machine Learning Research"] },
  mit: { name: "MIT", displayTag: null, aliases: ["MIT", "Massachusetts Institute of Technology"], otherNames: ["MIT News", "MIT News · AI"] },
  cncert: { name: "CNCERT", displayTag: "CNCERT", aliases: ["CNCERT", "国家互联网应急中心"] },
  cnvd: { name: "CNVD", displayTag: "CNVD", aliases: ["CNVD", "国家信息安全漏洞共享平台"] },
  miit: { name: "工信部", displayTag: "工信部", aliases: ["工信部", "工业和信息化部"] },
  cac: { name: "网信办", displayTag: "网信办", aliases: ["网信办", "国家互联网信息办公室"] },
  cisa: { name: "CISA", displayTag: "CISA", aliases: ["CISA", "Cybersecurity and Infrastructure Security Agency"] },
  "us-cbp": { name: "美国海关与边境保护局", displayTag: "美国海关", aliases: ["CBP", "U.S. Customs and Border Protection", "美国海关", "美国海关与边境保护局"] },
  "us-ustr": { name: "美国贸易代表办公室", displayTag: "美国贸易代表署", aliases: ["USTR", "Office of the United States Trade Representative", "美国贸易代表办公室", "美国贸易代表署"] },
  "us-ita": { name: "美国国际贸易署", displayTag: "美国国际贸易署", aliases: ["ITA", "International Trade Administration", "美国国际贸易署", "美国商务部国际贸易署"] },
  "us-ofac": { name: "美国财政部外国资产控制办公室", displayTag: "OFAC", aliases: ["OFAC", "Office of Foreign Assets Control", "美国财政部外国资产控制办公室", "外国资产控制办公室"] },
  "us-bis": { name: "美国商务部工业安全局", displayTag: "BIS", aliases: ["BIS", "Bureau of Industry and Security", "美国商务部工业安全局", "工业安全局"] },
  "us-itc": { name: "美国国际贸易委员会", displayTag: "美国国际贸易委员会", aliases: ["USITC", "ITC", "United States International Trade Commission", "美国国际贸易委员会"] },
  "eu-taxud": { name: "欧盟税务与海关总署", displayTag: "欧盟海关", aliases: ["DG TAXUD", "Taxation and Customs Union", "欧盟税务与海关总署", "European Commission Taxation and Customs"] },
  "jp-customs": { name: "日本海关", displayTag: "日本海关", aliases: ["Japan Customs", "税関", "日本海关"] },
  "sg-customs": { name: "新加坡海关", displayTag: "新加坡海关", aliases: ["Singapore Customs", "新加坡海关"] },
  "za-sars": { name: "南非税务局", displayTag: "南非税务", aliases: ["SARS", "South African Revenue Service", "南非税务局"] },
  "id-kemenkeu": { name: "印尼财政部", displayTag: "印尼财政", aliases: ["Kementerian Keuangan", "JDIH", "印尼财政部", "印尼财政部法规库"] },
  "th-customs": { name: "泰国海关署", displayTag: "泰国海关", aliases: ["Thai Customs", "The Customs Department", "กรมศุลกากร", "泰国海关署", "泰国海关"] },
  "rs-customs": { name: "塞尔维亚海关署", displayTag: "塞尔维亚海关", aliases: ["Uprava carina", "Serbian Customs", "Управа царина", "塞尔维亚海关署", "塞尔维亚海关"] },
  "sg-iras": { name: "新加坡税务局", displayTag: "新加坡税务", aliases: ["IRAS", "Inland Revenue Authority of Singapore", "新加坡税务局"] },
  eec: { name: "欧亚经济委员会", displayTag: "欧亚经济委员会", aliases: ["EEC", "Eurasian Economic Commission", "ЕЭК", "Евразийская экономическая комиссия", "欧亚经济委员会"] },
  "cn-gss": { name: "国务院关税税则委员会", displayTag: "关税税则委", aliases: ["关税司", "财政部关税司", "国务院关税税则委员会", "Customs Tariff Commission of the State Council"] },
  wco: { name: "世界海关组织", displayTag: "WCO", aliases: ["WCO", "World Customs Organization", "世界海关组织"] },
  wto: { name: "世界贸易组织", displayTag: "WTO", aliases: ["WTO", "World Trade Organization", "世界贸易组织"] },
  nvd: { name: "NVD", displayTag: "NVD", aliases: ["NVD", "National Vulnerability Database"] },
  freebuf: { name: "FreeBuf", displayTag: "FreeBuf", aliases: ["FreeBuf"] },
  xishou: { name: "嘶吼", displayTag: "嘶吼", aliases: ["嘶吼", "4hou"] },
  kanxue: { name: "看雪", displayTag: "看雪", aliases: ["看雪", "看雪学院"] },
  "yongxin-zhicheng": { name: "永信至诚", displayTag: "永信至诚", aliases: ["永信至诚", "永信至诚科技"], otherNames: ["Yongxin Zhicheng"] },
  cisco: { name: "Cisco", displayTag: "Cisco", aliases: ["Cisco", "思科", "Talos"] },
  "palo-alto": { name: "Palo Alto Networks", displayTag: "Palo Alto Networks", aliases: ["Palo Alto Networks", "Unit 42", "Unit42"] },
  sophos: { name: "Sophos", displayTag: "Sophos", aliases: ["Sophos"] },
  mandiant: { name: "Mandiant", displayTag: "Mandiant", aliases: ["Mandiant"] },
  "anquan-niu": { name: "安全牛", displayTag: "安全牛", aliases: ["安全牛", "安全牛课堂"] },
  bleepingcomputer: { name: "BleepingComputer", displayTag: "BleepingComputer", aliases: ["BleepingComputer"] },
  "the-hacker-news": { name: "The Hacker News", displayTag: "The Hacker News", aliases: ["The Hacker News", "THN"] },
  bbc: { name: "BBC", displayTag: "BBC", aliases: ["BBC", "英国广播公司"] },
  guardian: { name: "The Guardian", displayTag: "The Guardian", aliases: ["The Guardian"] },
  npr: { name: "NPR", displayTag: "NPR", aliases: ["NPR", "National Public Radio"] },
  economist: { name: "The Economist", displayTag: "The Economist", aliases: ["The Economist", "经济学人"] },
};

/**
 * 身份词典：摘要和标题里出现的公司，必须在原文里也出现过，否则退回原标题、丢掉摘要（防止模型张冠李戴）。
 * 行业没有这个问题时可以留空数组。
 */
export const IDENTITY_LEXICON: ReadonlyArray<{ id: string; name: string; patterns: RegExp[] }> = [
  { id: "openai", name: "OpenAI", patterns: [/openai|chatgpt|\bgpt-?[o\d]|\bsora\b|\bcodex\b/i] },
  { id: "anthropic", name: "Anthropic", patterns: [/anthropic|\bclaude\b/i, /\b(?:opus|sonnet|haiku)\s*\d+(?:[.\-]\d+)*\b/i, /\bfable\s*\d+(?:[.\-]\d+)*\b|\bmythos\b/i] },
  { id: "google", name: "Google / Gemini", patterns: [/google|deepmind|\bgemini\b|notebooklm|\bveo\s?\d|\bAlphaFold\b|\bAMIE\b/i] },
  { id: "deepseek", name: "DeepSeek", patterns: [/deepseek|深度求索/i] },
  { id: "xai", name: "xAI / Grok", patterns: [/\bxai\b|\bgrok\b/i] },
  { id: "meta", name: "Meta / Llama", patterns: [/\bMeta\b/, /\bmeta\s?ai\b|\bllama\b/i] },
  { id: "microsoft", name: "Microsoft / Copilot", patterns: [/microsoft|copilot|微软/i] },
  { id: "nvidia", name: "NVIDIA", patterns: [/nvidia|英伟达|\bnemotron\b|\bnemo\b|\bblackwell\b|\brubin(?:\s+ultra)?\b|\bcuda\b/i] },
  { id: "qwen", name: "千问 Qwen", patterns: [/\bqwen|通义|千问/i] },
  { id: "hugging-face", name: "Hugging Face", patterns: [/hugging\s?face/i] },
  { id: "cursor", name: "Cursor", patterns: [/\bCursor\b/] },
  { id: "kimi", name: "Kimi / 月之暗面", patterns: [/\bkimi\b|月之暗面|\bmoonshot\s?ai\b/i] },
  { id: "openrouter", name: "OpenRouter", patterns: [/openrouter/i] },
  { id: "minimax", name: "MiniMax", patterns: [/minimax/i] },
  { id: "zhipu", name: "智谱 GLM", patterns: [/智谱|\bglm-?[4-9]/i] },
  { id: "hunyuan", name: "腾讯混元", patterns: [/混元|hunyuan/i] },
  { id: "doubao", name: "字节豆包", patterns: [/豆包|doubao|字节跳动|bytedance/i] },
  { id: "mistral", name: "Mistral", patterns: [/mistral/i] },
  { id: "perplexity", name: "Perplexity", patterns: [/\bPerplexity\b/] },
  { id: "runway", name: "Runway", patterns: [/\brunway\b/i] },
  { id: "suno", name: "Suno", patterns: [/\bsuno\b/i] },
  { id: "midjourney", name: "Midjourney", patterns: [/midjourney/i] },
  { id: "stability-ai", name: "Stability AI", patterns: [/stability\s?ai/i] },
  { id: "elevenlabs", name: "ElevenLabs", patterns: [/eleven\s?labs/i] },
  { id: "vllm", name: "vLLM", patterns: [/\bvllm\b/i] },
  { id: "ollama", name: "Ollama", patterns: [/\bollama\b/i] },
  { id: "windsurf", name: "Windsurf", patterns: [/windsurf/i] },
  { id: "devin", name: "Devin", patterns: [/\bdevin\b/i] },
  { id: "manus", name: "Manus", patterns: [/\bmanus\b/i] },
  { id: "apple", name: "Apple AI", patterns: [/\bapple\s?(intelligence|silicon|ai)\b|苹果(智能|\s?AI)/i] },
  { id: "amazon", name: "Amazon / AWS", patterns: [/amazon|\baws\b|亚马逊/i] },
  { id: "baidu", name: "百度文心", patterns: [/百度|baidu|文心|\bernie\s?bot\b/i] },
  { id: "cncert", name: "CNCERT", patterns: [/cncert|国家互联网应急中心/i] },
  { id: "cnvd", name: "CNVD", patterns: [/cnvd|漏洞共享平台/i] },
  { id: "miit", name: "工信部", patterns: [/工信部|工业和信息化部/i] },
  { id: "cac", name: "网信办", patterns: [/网信办|国家互联网信息办公室/i] },
  { id: "cisa", name: "CISA", patterns: [/\bcisa\b|cybersecurity and infrastructure security agency/i] },
  { id: "nvd", name: "NVD", patterns: [/\bnvd\b|national vulnerability database/i] },
  { id: "freebuf", name: "FreeBuf", patterns: [/freebuf/i] },
  { id: "xishou", name: "嘶吼", patterns: [/嘶吼|\b4hou\b/i] },
  { id: "kanxue", name: "看雪", patterns: [/看雪/i] },
  { id: "yongxin-zhicheng", name: "永信至诚", patterns: [/永信至诚|yongxin\s*zhicheng/i] },
  { id: "cisco", name: "Cisco", patterns: [/cisco|思科|talos/i] },
  { id: "palo-alto", name: "Palo Alto Networks", patterns: [/palo alto|unit\s*42/i] },
  { id: "sophos", name: "Sophos", patterns: [/sophos/i] },
  { id: "mandiant", name: "Mandiant", patterns: [/mandiant/i] },
  { id: "anquan-niu", name: "安全牛", patterns: [/安全牛/i] },
  { id: "bleepingcomputer", name: "BleepingComputer", patterns: [/bleepingcomputer/i] },
  { id: "the-hacker-news", name: "The Hacker News", patterns: [/the hacker news/i] },
  { id: "bbc", name: "BBC", patterns: [/\bbbc\b|英国广播公司/i] },
  { id: "guardian", name: "The Guardian", patterns: [/the guardian/i] },
  { id: "npr", name: "NPR", patterns: [/\bnpr\b|national public radio/i] },
  { id: "economist", name: "The Economist", patterns: [/the economist|经济学人/i] },
];

/** 这些域名上的文章，发布方就是对应的公司（托管平台如 GitHub、arXiv 不算）。 */
export const PUBLISHER_DOMAINS: ReadonlyArray<{ entityId: string; domains: readonly string[] }> = [
  { entityId: "openai", domains: ["openai.com"] },
  { entityId: "anthropic", domains: ["anthropic.com", "claude.com"] },
  { entityId: "google", domains: ["deepmind.google", "ai.google", "blog.google"] },
  { entityId: "deepseek", domains: ["deepseek.com"] },
  { entityId: "xai", domains: ["x.ai"] },
  { entityId: "meta", domains: ["ai.meta.com"] },
  { entityId: "microsoft", domains: ["microsoft.com"] },
  { entityId: "nvidia", domains: ["nvidia.com"] },
  { entityId: "qwen", domains: ["qwen.ai"] },
  { entityId: "cursor", domains: ["cursor.com"] },
  { entityId: "openrouter", domains: ["openrouter.ai"] },
  { entityId: "yongxin-zhicheng", domains: ["integritytech.com.cn"] },
  { entityId: "cisco", domains: ["cisco.com", "talosintelligence.com"] },
  { entityId: "palo-alto", domains: ["paloaltonetworks.com", "unit42.paloaltonetworks.com"] },
  { entityId: "sophos", domains: ["sophos.com"] },
  { entityId: "mandiant", domains: ["mandiant.com"] },
  { entityId: "anquan-niu", domains: ["aqniu.com"] },
  { entityId: "cncert", domains: ["cert.org.cn"] },
  { entityId: "cnvd", domains: ["cnvd.org.cn"] },
  { entityId: "miit", domains: ["miit.gov.cn"] },
  { entityId: "cac", domains: ["cac.gov.cn"] },
  { entityId: "cisa", domains: ["cisa.gov"] },
  { entityId: "nvd", domains: ["nvd.nist.gov"] },
  { entityId: "freebuf", domains: ["freebuf.com"] },
  { entityId: "xishou", domains: ["4hou.com"] },
  { entityId: "kanxue", domains: ["kanxue.com"] },
  { entityId: "bleepingcomputer", domains: ["bleepingcomputer.com"] },
  { entityId: "the-hacker-news", domains: ["thehackernews.com"] },
  { entityId: "bbc", domains: ["bbc.com", "bbc.co.uk"] },
  { entityId: "guardian", domains: ["theguardian.com"] },
  { entityId: "npr", domains: ["npr.org"] },
  { entityId: "economist", domains: ["economist.com"] },
];

/** 原文里的这些写法也算提到了对应公司。 */
export const IDENTITY_CONTEXT_ALIASES: ReadonlyArray<{ entityId: string; pattern: RegExp }> = [
  { entityId: "meta", pattern: /@AIatMeta\b/i },
  { entityId: "zhipu", pattern: /\bZhipu(?:\s+AI\b|['’]s\b)/i },
];
