// 专用评分档的自检：权重表、信源路由与「业务分由后端复算」这条防错线。
// 这三件事任何一处错了，客户看到的业务分就是错的，而且错得很安静（分照样有，只是不对），
// 所以这里把它们钉成用例，而不是只靠提示词里的约定。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SCORING_PROFILES, averageDomainScore, domainScore, isScoringProfile, weightProblems, type ScoringProfileKey } from "../industry/scoring-profiles.ts";
import { scoringProfileOf, deskSourceIds } from "../packages/backend/src/editorial/scoring-route.ts";

const DOMAIN_PROFILES: ScoringProfileKey[] = ["customs-compliance", "ransomware-monitor", "petrochemical"];

test("every domain profile has a weight table that sums to ten on every row", () => {
  for (const key of DOMAIN_PROFILES) {
    const profile = SCORING_PROFILES[key];
    assert.deepEqual(weightProblems(profile), [], key);
    // 五轴齐全且是整数范围 0–10 的轴名，界面要按这个顺序画条形图。
    assert.equal(profile.axes.length, 5, key);
    assert.ok(Object.keys(profile.types).length >= 4, key);
    assert.equal(profile.prompt, `score-${key === "customs-compliance" ? "customs" : key === "ransomware-monitor" ? "ransomware" : "petrochemical"}.md`, key);
  }
  // 通用档没有五轴与权重表：它走 selection-score.md，门槛在 industry/selection.ts。
  assert.equal(SCORING_PROFILES.general.axes.length, 0);
  assert.equal(SCORING_PROFILES.general.prompt, null);
  assert.deepEqual(SCORING_PROFILES.general.thresholds, {});
});

test("a weight table that does not sum to ten is reported, not silently accepted", () => {
  const broken = {
    ...SCORING_PROFILES["customs-compliance"],
    types: { tariff_rate: { label: "坏的", weights: { impact: 9, binding: 2, relevance: 2, urgency: 1, actionability: 2 } } },
  };
  const problems = weightProblems(broken);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /权重和为 16/);
});

test("the business score is recomputed from the axes, so a model's own arithmetic cannot move it", () => {
  const customs = SCORING_PROFILES["customs-compliance"];
  const axes = { impact: 8, binding: 9, relevance: 8, urgency: 7, actionability: 8 };
  // tariff_rate 权重 3/2/2/1/2 → 8×3 + 9×2 + 8×2 + 7×1 + 8×2 = 24+18+16+7+16 = 81
  assert.equal(domainScore(customs, "tariff_rate", axes), 81);
  // 同一条材料换个类型就是另一个分：权重表在起作用，不是把五轴平均。
  assert.equal(domainScore(customs, "customs_procedure", axes), 8 * 2 + 9 * 2 + 8 * 1 + 7 * 2 + 8 * 3);
  assert.throws(() => domainScore(customs, "no_such_type", axes), /没有内容类型/);
  assert.throws(() => domainScore(customs, "tariff_rate", { impact: 8 }), /缺少轴/);
});

test("two calls are averaged axis by axis, then recomputed: the reported number never wins", () => {
  const ransomware = SCORING_PROFILES["ransomware-monitor"];
  const averaged = averageDomainScore(ransomware, [
    // 模型自算 78，但按权重表复算 ransomware_incident（3/2/2/2/1）应是 8×3+9×2+7×2+6×2+5×1 = 73
    { itemType: "ransomware_incident", axes: { severity: 8, credibility: 9, scope: 7, exploitability: 6, defensibility: 5 }, reported: 78, recomputed: 73 },
    { itemType: "ransomware_incident", axes: { severity: 8, credibility: 9, scope: 7, exploitability: 6, defensibility: 5 }, reported: 76, recomputed: 73 },
  ]);
  assert.deepEqual(averaged.axes, { severity: 8, credibility: 9, scope: 7, exploitability: 6, defensibility: 5 });
  assert.equal(averaged.score, 73, "复算值");
  assert.equal(averaged.reported, 77, "自算均值只留作诊断");
  // 两次分项不一致时先各自取均值再四舍五入，业务分从均值复算，不出现半分的轴。
  const split = averageDomainScore(ransomware, [
    { itemType: "actor_campaign", axes: { severity: 7, credibility: 7, scope: 7, exploitability: 7, defensibility: 7 }, reported: 70, recomputed: 70 },
    { itemType: "actor_campaign", axes: { severity: 8, credibility: 6, scope: 8, exploitability: 6, defensibility: 8 }, reported: 70, recomputed: 70 },
  ]);
  assert.deepEqual(split.axes, { severity: 8, credibility: 7, scope: 8, exploitability: 7, defensibility: 8 });
  assert.equal(split.score, domainScore(ransomware, "actor_campaign", split.axes));
});

test("each prompt carries the same weight table the code recomputes with", () => {
  // 提示词与代码各写一份权重表是必须的（模型要看着表算），代价是可能漂：这里逐行比对，
  // 漂了就在测试里报出来，而不是等到线下校准时发现分数对不上。
  const files: Record<string, string> = {
    "customs-compliance": "score-customs.md",
    "ransomware-monitor": "score-ransomware.md",
    petrochemical: "score-petrochemical.md",
  };
  for (const [key, file] of Object.entries(files)) {
    const profile = SCORING_PROFILES[key as ScoringProfileKey];
    const text = readFileSync(new URL(`../industry/prompts/${file}`, import.meta.url), "utf8");
    for (const [type, spec] of Object.entries(profile.types)) {
      // | tariff_rate | 3 | 2 | 2 | 1 | 2 |
      const row = text.split("\n").find((line) => new RegExp(`^\\|\\s*\\\`?${type}\\\`?\\s*\\|`).test(line.trim()));
      assert.ok(row, `${file} 缺少类型 ${type} 的权重行`);
      const cells = row!.split("|").slice(2, 7).map((cell) => Number(cell.trim()));
      assert.deepEqual(cells, profile.axes.map((axis) => spec.weights[axis.key]), `${file} 的 ${type} 权重与代码不一致`);
    }
  }
});

test("sources route to the profile their topic already binds them to, never whole-source for a mixed feed", () => {
  for (const key of DOMAIN_PROFILES) assert.equal(isScoringProfile(key), true, key);
  assert.equal(isScoringProfile("zj-digital-policy"), false, "预留档还没登记，不能悄悄当成专用档");

  // 关务整源垂类：海关署公告栏目、财政部关税司、世界海关组织新闻室、联邦公报 CBP 文件，
  // 整源都是关务口径，标题不必命中任何词。
  for (const id of ["rss-sg-customs-news", "web-th-customs-announce", "web-cn-gss-tariff", "web-wco-newsroom", "json-fr-cbp-documents"]) {
    assert.equal(scoringProfileOf({ title: "公告", source: { id } }), "customs-compliance", id);
  }
  // 整源也要过排除词：公告栏目里偶发的招聘、外事与系统维护不跑专用评分（白花钱，还污染档内分布）。
  for (const title of ["Customs recruitment exercise 2026", "系统维护通知：周六暂停服务"]) {
    assert.equal(scoringProfileOf({ title, source: { id: "rss-sg-customs-news" } }), "general", title);
  }
  // 关务混合源：标题命中本条口径才进档——「这条到底在讲什么」由标题决定，不由信源决定。
  const customsTitles: Array<[string, string]> = [
    ["web-jp-customs-news", "税関、輸入貨物の原産地表示を厳格化"],
    ["web-th-customs-news", "Customs Department announces new tariff exemption"],
    ["rss-wto-news", "WTO members agree on tariff rate quota administration"],
    ["rss-us-cbp-newsroom", "CBP publishes withhold release order guidance"],
  ];
  for (const [id, title] of customsTitles) assert.equal(scoringProfileOf({ title, source: { id } }), "customs-compliance", id);
  // 同一个混合源，标题不沾关务就回落到通用档：WTO 的农业补贴、CBP 的机构新闻不该按关务口径评。
  assert.equal(scoringProfileOf({ title: "WTO holds annual public forum on services trade", source: { id: "rss-wto-news" } }), "general");

  // 石化整源：协会、竞品、行情适配器整源放行；政务与统计源按标题。
  for (const id of ["web-ccfa-news", "json-cninfo-tongkun", "json-shfe-daily-futures"]) {
    assert.equal(scoringProfileOf({ title: "公告", source: { id } }), "petrochemical", id);
  }
  for (const [id, title] of [
    ["web-stats-data-release", "流通领域重要生产资料市场价格变动情况"],
    ["web-ndrc-policy", "成品油价格按机制调整"],
  ] as Array<[string, string]>) assert.equal(scoringProfileOf({ title, source: { id } }), "petrochemical", id);

  // 回归 ①：BBC 中文是石化档里的混合源，一条普通国际新闻必须回落通用档——
  // 整源放行会让每一条国际新闻都拿一个石化业务分，这个分对客户毫无意义。
  assert.equal(scoringProfileOf({ title: "乌克兰东部城市遭袭，数十人受伤", source: { id: "rss-bbc-chinese" } }), "general");
  // 同一源真讲到油价与供应时仍进石化档（关键词口径生效，不是把混合源整个推给通用档）。
  assert.equal(scoringProfileOf({ title: "受供应中断影响，国际油价上涨", source: { id: "rss-bbc-chinese" } }), "petrochemical");
  // 没有标题就无从判断，宁可通用档。
  assert.equal(scoringProfileOf({ title: "", source: { id: "rss-guardian-world" } }), "general");

  // 勒索：与关务/石化同一范式——整源专源放行，混合安全源按标题或摘要判。
  assert.equal(scoringProfileOf({ title: "某制造业企业遭勒索软件攻击", source: { id: "rss-unit42", tags: ["厂商研究", "勒索情报"] } }), "ransomware-monitor");
  // 回归 ③：混合安全源（BleepingComputer／Unit 42／Sophos X-Ops）不是整源勒索口径。
  // 一条普通漏洞或系统更新，整源路由会让它既拿一个无意义的勒索分、又掉出全站精选与网安日报。
  assert.equal(scoringProfileOf({ title: "Windows 11 累积更新修复 12 个漏洞", source: { id: "rss-bleepingcomputer", tags: ["海外媒体", "勒索情报"] } }), "general");
  assert.equal(scoringProfileOf({ title: "某厂商发布季度威胁报告", source: { id: "rss-sophos-xops", tags: ["厂商研究", "勒索情报"] } }), "general");
  // 但摘要点了勒索的仍要按勒索口径评分（路由看标题+摘要，与 search_text 对齐）。
  assert.equal(scoringProfileOf({
    title: "某厂商发布季度威胁报告",
    excerpt: "报告指出 LockBit 仍是本季度最活跃的勒索家族。",
    source: { id: "rss-sophos-xops", tags: ["厂商研究", "勒索情报"] },
  }), "ransomware-monitor");
  // 家族名与英文表述同样命中（中英文词表）。
  for (const title of ["Akira claims breach of a manufacturer", "RansomHub 新增受害者", "Cl0p 利用零日窃取数据", "黑客索要赎金 500 万美元"]) {
    assert.equal(scoringProfileOf({ title, source: { id: "rss-bleepingcomputer", tags: ["勒索情报"] } }), "ransomware-monitor", title);
  }
  // 整源专源不看标题：人工投递的勒索情报源进来的每一条都是勒索口径。
  for (const id of ["ext-ransomware-intel", "external-ransomware-leak-sites"]) {
    assert.equal(scoringProfileOf({ title: "站点可用性变更", source: { id, tags: ["勒索情报"] } }), "ransomware-monitor", id);
  }
  // 主站 AI / 综合新闻／普通网安的源一律通用档：Phase 1 不能顺手改掉主站的评分口径。
  for (const id of ["rss-openai-blog", "rss-ithome", "rss-cisa-advisories", "json-nvd-cve"]) {
    assert.equal(scoringProfileOf({ title: "OpenAI 发布新模型", source: { id, tags: ["海外媒体"] } }), "general", id);
  }
  // 标签不是「勒索情报」的安全源也不进勒索档：威胁情报、漏洞披露各有各的口径。
  assert.equal(scoringProfileOf({ title: "某漏洞细节公开", source: { id: "rss-the-hacker-news", tags: ["海外媒体", "威胁情报"] } }), "general");
  // 浙杭嘉经信这类政策源属于预留档 policy-compliance，现在退回通用档，不能串进石化。
  assert.equal(scoringProfileOf({ title: "关于组织申报数字化改造项目的通知", source: { id: "web-zj-jxt-policy" } }), "general");
});

test("a batch takes a desk's candidate sources, then routes every article on its own", () => {
  const sources = [
    { id: "rss-sg-customs-news", tags: [] },
    { id: "rss-wto-news", tags: [] },
    { id: "web-ccfa-news", tags: [] },
    { id: "rss-bbc-chinese", tags: [] },
    { id: "rss-unit42", tags: ["勒索情报"] },
    { id: "rss-openai-blog", tags: [] },
    // 整源专源即使标签缺失也算候选：路由按 id 放行，回填不该漏掉它。
    { id: "ext-ransomware-intel", tags: [] },
  ];
  assert.deepEqual(deskSourceIds("customs-compliance", sources), ["rss-sg-customs-news", "rss-wto-news"]);
  assert.deepEqual(deskSourceIds("petrochemical", sources), ["web-ccfa-news", "rss-bbc-chinese"]);
  assert.deepEqual(deskSourceIds("ransomware-monitor", sources), ["rss-unit42", "ext-ransomware-intel"]);
  assert.deepEqual(deskSourceIds("general", sources), []);
});
