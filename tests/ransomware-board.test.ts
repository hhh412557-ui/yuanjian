// 勒索板块的真实闭环：来源 → 分析 → 发布 → 主题页读取。
//
// 这条链上有两个洞，单看任何一层都看不见：
//   · bleepingcomputer、Unit 42、Sophos X-Ops 都是「混合安全源」——一天里大半是漏洞、补丁与别类
//     攻击。整源按勒索档评分，这些条目就既拿一个没有意义的业务分，又因为专用档不坐全站精选的座位
//     而彻底掉出首页、网安日报与精选；
//   · 反过来，真勒索文章若模型在结构步漏打「勒索情报」标签，它既没有精选座位、又进不去按标签取数
//     的勒索板块，同样掉黑洞。
//
// 所以这里不手工塞标签、不手工写 publications，真实跑 analyzeArticle + publishArticle，再读主题页：
// A 篇（勒索）路由勒索档、写业务分、补标签、不坐精选、出现在板块里；
// B 篇（同源的普通漏洞文章）路由通用档、走通用评分、进全站精选、不出现在板块里。
import { pointModels, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@yuanjian/backend/db";
import { upsertMaterial } from "@yuanjian/backend/content/materials";
import {
  analyzeArticle, SCORE_SYSTEM, STRUCTURE_SYSTEM, scoreSystemFor,
} from "@yuanjian/backend/editorial/analyze";
import { PREFILTER_SYSTEM, UNDERSTAND_SYSTEM } from "@yuanjian/backend/editorial/writing";
import { publishArticle } from "@yuanjian/backend/publication/publish";
import { loadTopicPage } from "@yuanjian/backend/publication/topics";
import { SCORING_PROFILES, domainScore as computeDomainScore } from "@yuanjian/industry/scoring-profiles";

const T = tag();
// 混合安全源：标签是「勒索情报」，但内容不是整源勒索口径（sources.json 里的真实条目）。
const MIXED_SOURCE = "rss-bleepingcomputer";
const RANSOM_MARK = `ransom-${T}`;
const PATCH_MARK = `patch-${T}`;

const RANSOM_AXES = { severity: 9, credibility: 8, scope: 7, exploitability: 9, defensibility: 8 };
const GENERAL_SCORE = 88;

const STEP_BY_SYSTEM = new Map<string, string>([
  [PREFILTER_SYSTEM, "prefilter"],
  [SCORE_SYSTEM, "score"],
  [STRUCTURE_SYSTEM, "structure"],
  [UNDERSTAND_SYSTEM, "understand"],
  [scoreSystemFor("ransomware-monitor"), "ransomware"],
]);

const provider = await stub((_hit, req) => {
  const body = JSON.parse(req.body) as { messages: Array<{ role: string; content: string }> };
  const first = body.messages[0]!;
  const answer = (value: unknown) => ({
    id: `stub-${Math.random()}`,
    model: "stub",
    choices: [{ message: { content: JSON.stringify(value) } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
  if (first.role !== "system") return answer(`title_zh: 翻译标题\nsummary_zh: 翻译摘要。`);
  const step = STEP_BY_SYSTEM.get(first.content);
  if (!step) throw new Error(`unexpected system prompt: ${first.content.slice(0, 60)}`);
  if (step === "prefilter") return answer({ label: "PASS", reason: "测试" });
  if (step === "ransomware") return answer({ itemType: "ransomware_incident", axes: RANSOM_AXES, domainScore: 100 });
  if (step === "score") return answer({ attentionScore: GENERAL_SCORE });
  if (step === "understand") {
    return answer({ itemType: "current_affairs", authorRole: "principal", tags: [], editorialJudgment: "理由", titleZh: "某厂商发布漏洞公告", summaryZh: "厂商发布了漏洞公告。第一句补充一个数字。" });
  }
  // 结构步故意不给「勒索情报」标签：真实模型常常漏打，分析结果必须自己补上。
  return answer({
    category: "threat-intel", tags: [], subjects: [], scope: "single",
    fact: { title: "事实", subject: "某企业", action: "披露", object: "攻击事件", occurredAt: null, evidence: "the vendor described the incident", conditions: [] },
  });
});
pointModels(provider.url);

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
    VALUES (${MIXED_SOURCE}, 'BleepingComputer', 'rss', 'T2', 'editorial', '2100-01-01')
    ON CONFLICT (id) DO NOTHING`;
  await sql`UPDATE sources SET tier = 'T2', participation_mode = 'editorial', next_fetch_at = '2100-01-01',
    tags = ARRAY['海外媒体', '勒索情报'] WHERE id = ${MIXED_SOURCE}`;
});
after(async () => {
  await provider.close();
  await closeDb();
});

const LONG = "the report walks through the incident, the tooling involved and what defenders should do. ".repeat(8);
const article = async (mark: string, title: string) =>
  (await upsertMaterial({
    sourceId: MIXED_SOURCE, url: `https://example.com/${mark}`, title,
    bodyText: `(${mark}) ${LONG}`, bodyStatus: "ok", via: "fetch",
    publishedAt: new Date("2026-11-24T02:03:04Z"),
  } as never)).articleId;

const analysisOf = async (id: string) =>
  (await sql<{ score: number | null; selected: boolean | null; score_profile: string | null; domain_score: number | null; tags: string[]; output: Record<string, any> }[]>`
    SELECT score, selected, score_profile, domain_score, tags, output
    FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1`)[0]!;
const publicationOf = async (id: string) =>
  (await sql<{ selected: boolean; seat: boolean; eligible: boolean; score: number | null; domain_score: number | null; score_profile: string | null; tags: string[] }[]>`
    SELECT selected, seat, eligible, score, domain_score, score_profile, tags FROM publications WHERE article_id = ${id}`)[0]!;
/** 发布后、分组完成时才可能坐进精选；这里补上分组状态，让通用档那条能真的拿到座位。 */
const groupingDone = (id: string) => sql`UPDATE articles SET grouping_status = 'complete' WHERE id = ${id}`;

test("a mixed security source sends its ransomware piece to the desk and keeps its other pieces on the general desk", async () => {
  const ransom = await article(RANSOM_MARK, `Akira 勒索软件声称攻击某制造企业（${T}）`);
  await analyzeArticle(ransom);
  const patch = await article(PATCH_MARK, `Windows 11 累积更新修复 12 个漏洞（${T}）`);
  await analyzeArticle(patch);

  // A：路由勒索档 → 业务分写入、通用分与精选座位都不写、标签由分析结果补上。
  const a = await analysisOf(ransom);
  assert.equal(a.score_profile, "ransomware-monitor", "标题点了勒索，混合源里这一条仍按勒索口径评分");
  assert.equal(a.domain_score, computeDomainScore(SCORING_PROFILES["ransomware-monitor"], "ransomware_incident", RANSOM_AXES));
  assert.ok(a.domain_score! >= SCORING_PROFILES["ransomware-monitor"].thresholds.T2!, `业务分 ${a.domain_score} 应过本档门槛`);
  assert.deepEqual([a.score, a.selected], [null, false], "勒索条目不坐全站精选的座位");
  assert.ok(a.tags.includes("勒索情报"), `结构步没给标签，分析结果必须自己补上（实际 ${JSON.stringify(a.tags)}）`);
  assert.equal(a.output.domainScoring.itemType, "ransomware_incident");

  // B：同源、同标签，但标题与摘要都没有勒索口径 → 回落通用档，走通用评分。
  const b = await analysisOf(patch);
  assert.deepEqual([b.score_profile, b.domain_score], [null, null], "普通漏洞文章不拿勒索业务分");
  assert.equal(b.score, GENERAL_SCORE, "它走的是通用 AI 评分");
  assert.equal(b.selected, true, "分数过通用门槛，它照旧参与全站精选");
  assert.ok(!b.tags.includes("勒索情报"), "没见过勒索提示词的文章不会被补上勒索标签");

  // 发布投影：业务分与标签顺着出去，精选口径一条按一条。
  for (const id of [ransom, patch]) {
    await groupingDone(id);
    await publishArticle(id, { releasedAt: new Date() });
  }
  const pubA = await publicationOf(ransom);
  // seat 只在精选集合内做同事实的代表位次，selected 为假时它不参与任何取数（seatedCondition）。
  assert.deepEqual([pubA.selected, pubA.score], [false, null], "勒索条目在全站精选里没有座位");
  assert.equal(pubA.domain_score, a.domain_score, "业务分进投影");
  assert.equal(pubA.score_profile, "ransomware-monitor");
  assert.ok(pubA.tags.includes("勒索情报"), "标签进投影，板块靠它取数");

  const pubB = await publicationOf(patch);
  assert.deepEqual([pubB.selected, pubB.seat, pubB.score], [true, true, GENERAL_SCORE], "通用档那条正常坐在精选里");
  assert.deepEqual([pubB.domain_score, pubB.score_profile], [null, null]);
  assert.ok(!pubB.tags.includes("勒索情报"));

  // 主题页：只收 A。板块按「列出」口径取数（listed: true），不依赖全站精选。
  const page = await loadTopicPage("ransomware-intelligence", 1, new Date());
  assert.ok(page, "勒索板块必须存在");
  const ids = page.items.map((item) => item.id);
  assert.ok(ids.includes(ransom), `勒索文章应出现在板块里（实际 ${ids.join(",")}）`);
  assert.ok(!ids.includes(patch), "同源的普通漏洞文章不该混进勒索板块");
  const item = page.items.find((i) => i.id === ransom)!;
  assert.equal(item.domainScore?.profile, "ransomware-monitor");
  assert.equal(item.domainScore?.score, a.domain_score);
  assert.equal(item.selected, false);
});
