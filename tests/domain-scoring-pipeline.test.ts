// 专用评分档在真实管线里的落库与投影（V3 §1.3–§1.4）：海关与勒索各自写入 score_profile /
// score_axes / domain_score，通用 AI 文章三列全空、通用分照旧；publications 投影同步刷新。
// 模型在 JSON 里报 100 分，落库必须是后端按权重表复算的值——否则详情页的条形图与分数对不上。
import { pointModels, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@yuanjian/backend/db";
import { upsertMaterial } from "@yuanjian/backend/content/materials";
import { analyzeArticle, SCORE_SYSTEM, STRUCTURE_SYSTEM, scoreSystemFor } from "@yuanjian/backend/editorial/analyze";
import { PREFILTER_SYSTEM, UNDERSTAND_SYSTEM } from "@yuanjian/backend/editorial/writing";
import { storeDomainScore } from "@yuanjian/backend/editorial/domain-score";
import { publishArticle } from "@yuanjian/backend/publication/publish";
import { findTopic, topicEntry } from "@yuanjian/backend/publication/topics";
import { SCORING_PROFILES, domainScore as computeDomainScore } from "@yuanjian/industry/scoring-profiles";

const T = tag();
// 整源关务口径的信源（industry-relevance.ts 的 whole 列表），路由不看标题。
const CUSTOMS_SOURCE = "rss-sg-customs-news";
const RANSOM_SOURCE = `test-domain-ransom-${T}`;
const AI_SOURCE = `test-domain-ai-${T}`;

// 五轴的都是 0–10 的整数；权重表把行和归一成 10，所以复算分天然落在 0–100。
const CUSTOMS_AXES = { impact: 9, binding: 10, relevance: 8, urgency: 7, actionability: 9 };
const RANSOM_AXES = { severity: 9, credibility: 8, scope: 7, exploitability: 9, defensibility: 8 };
const GENERAL_SCORE = 90;

// 系统提示词就是「这是哪一步」的指纹：专用档的提示词与通用档不同，同一份 stub 就能分别作答。
const STEP_BY_SYSTEM = new Map<string, string>([
  [PREFILTER_SYSTEM, "prefilter"],
  [SCORE_SYSTEM, "score"],
  [STRUCTURE_SYSTEM, "structure"],
  [UNDERSTAND_SYSTEM, "understand"],
  [scoreSystemFor("customs-compliance"), "customs"],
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
  // 没有 system 消息的是标题/摘要翻译那一步（未精选的稿件走它）。
  if (first.role !== "system") return answer(`title_zh: 翻译标题\nsummary_zh: 翻译摘要。`);
  const step = STEP_BY_SYSTEM.get(first.content);
  if (!step) throw new Error(`unexpected system prompt: ${first.content.slice(0, 60)}`);
  if (step === "prefilter") return answer({ label: "PASS", reason: "测试" });
  // 故意把 domainScore 报成 100：管线必须忽略它，按五轴复算。
  if (step === "customs") return answer({ itemType: "tariff_rate", axes: CUSTOMS_AXES, domainScore: 100 });
  if (step === "ransomware") return answer({ itemType: "ransomware_incident", axes: RANSOM_AXES, domainScore: 100 });
  if (step === "score") return answer({ attentionScore: GENERAL_SCORE });
  if (step === "understand") {
    return answer({ itemType: "model_release", authorRole: "principal", tags: ["模型发布"], editorialJudgment: "理由", titleZh: "理解标题", summaryZh: "理解摘要。第二句补充一个数字。" });
  }
  return answer({
    category: "ai-models", tags: ["模型发布"], subjects: [], scope: "single",
    fact: { title: "事实", subject: "某公司", action: "发布", object: "模型", occurredAt: null, evidence: "a lab released a model", conditions: [] },
  });
});
pointModels(provider.url);

before(async () => {
  // 整源关务信源可能已随行业包装进模板库：有就沿用，缺就补，别让 before 钩子炸掉整份用例。
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${CUSTOMS_SOURCE}, '新加坡海关新闻', 'rss', 'T2', 'editorial', '2100-01-01'),
    (${RANSOM_SOURCE}, '勒索情报测试源', 'rss', 'T2', 'editorial', '2100-01-01'),
    (${AI_SOURCE}, '通用 AI 测试源', 'rss', 'T2', 'editorial', '2100-01-01')
    ON CONFLICT (id) DO NOTHING`;
  // 门槛按档不按源，但 tier 决定门槛是否存在：三个源都钉在 T2。
  await sql`UPDATE sources SET tier = 'T2', next_fetch_at = '2100-01-01' WHERE id IN (${CUSTOMS_SOURCE}, ${RANSOM_SOURCE}, ${AI_SOURCE})`;
  // 勒索档没有行业相关性档，按信源标签路由（scoring-route.ts）。
  await sql`UPDATE sources SET tags = ARRAY['勒索情报'] WHERE id = ${RANSOM_SOURCE}`;
});
after(async () => {
  await provider.close();
  await closeDb();
});

const LONG = "a customs notice sets a tariff line and an origin rule for the shipment. ".repeat(8);
const article = async (sourceId: string, marker: string) =>
  (await upsertMaterial({
    sourceId, url: `https://example.com/${marker}-${T}`, title: `${marker} 通报 ${T}`,
    bodyText: `${marker}: ${LONG} (${T})`, bodyStatus: "ok", via: "fetch",
    publishedAt: new Date("2026-11-20T01:02:03Z"),
  } as never)).articleId;

const analysisOf = async (articleId: string) =>
  (await sql<{ score: number | null; score_profile: string | null; score_axes: Record<string, number> | null; domain_score: number | null; selected: boolean | null; output: Record<string, any> }[]>`
    SELECT score, score_profile, score_axes, domain_score, selected, output
    FROM analyses WHERE article_id = ${articleId} ORDER BY id DESC LIMIT 1`)[0]!;
const publicationOf = async (articleId: string) =>
  (await sql<{ score_profile: string | null; score_axes: Record<string, number> | null; domain_score: number | null; selected: boolean; score: number | null; reason: string | null }[]>`
    SELECT score_profile, score_axes, domain_score, selected, score, reason FROM publications WHERE article_id = ${articleId}`)[0]!;

test("a customs notice is judged on its own five axes, and the model's own arithmetic is not trusted", async () => {
  const id = await article(CUSTOMS_SOURCE, "关税");
  await analyzeArticle(id);
  const expected = computeDomainScore(SCORING_PROFILES["customs-compliance"], "tariff_rate", CUSTOMS_AXES);
  assert.notEqual(expected, 100, "复算值与模型自算值不同，才能证明后端没有照抄");
  const row = await analysisOf(id);
  assert.equal(row.score_profile, "customs-compliance");
  assert.deepEqual(row.score_axes, CUSTOMS_AXES);
  assert.equal(row.domain_score, expected);
  // 专用档只写业务分：通用 score 与全局 selected 保持空与 false（见下一条用例）。
  assert.equal(row.score, null, "通用 AI 分不写给定制档条目");
  assert.equal(row.selected, false, "定制档条目不坐全站精选的座位");
  assert.equal(row.output.domainScoring.reported, 100, "模型自算分只作诊断留下来");
  assert.equal(row.output.domainScoring.itemType, "tariff_rate");
  assert.equal(row.output.domainScoring.calls.length, 2, "两次判断都留档，便于校准时看分歧");
});

test("a ransomware report takes the ransomware axes; an ordinary AI report keeps only the AI score", async () => {
  const ransom = await article(RANSOM_SOURCE, "勒索");
  await analyzeArticle(ransom);
  const ransomRow = await analysisOf(ransom);
  assert.equal(ransomRow.score_profile, "ransomware-monitor");
  assert.deepEqual(Object.keys(ransomRow.score_axes ?? {}).sort(), Object.keys(RANSOM_AXES).sort());
  assert.equal(ransomRow.domain_score, computeDomainScore(SCORING_PROFILES["ransomware-monitor"], "ransomware_incident", RANSOM_AXES));
  assert.deepEqual([ransomRow.score, ransomRow.selected], [null, false]);

  const plain = await article(AI_SOURCE, "模型");
  await analyzeArticle(plain);
  const plainRow = await analysisOf(plain);
  assert.deepEqual([plainRow.score_profile, plainRow.score_axes, plainRow.domain_score], [null, null, null]);
  assert.equal(plainRow.score, GENERAL_SCORE, "通用档仍然是 AI 评分，行为零改动");
  assert.equal(plainRow.output.domainScoring, undefined);
});

test("the publication projection carries the business score, and only for the custom desks", async () => {
  const customs = await article(CUSTOMS_SOURCE, "投影");
  await analyzeArticle(customs);
  await publishArticle(customs, { releasedAt: new Date() });
  const customsPub = await publicationOf(customs);
  assert.equal(customsPub.score_profile, "customs-compliance");
  assert.deepEqual(customsPub.score_axes, CUSTOMS_AXES);
  assert.equal(customsPub.domain_score, computeDomainScore(SCORING_PROFILES["customs-compliance"], "tariff_rate", CUSTOMS_AXES));

  const plain = await article(AI_SOURCE, "投影通用");
  await analyzeArticle(plain);
  await publishArticle(plain, { releasedAt: new Date() });
  const plainPub = await publicationOf(plain);
  assert.deepEqual([plainPub.score_profile, plainPub.score_axes, plainPub.domain_score], [null, null, null]);
});

// 回归 ②：定制档拿到高分也不得坐进全站精选——首页精选、AI 日报与精选 RSS 都按 selected 取稿，
// 一条 88 分的关务公告坐进去，对读 AI 的人就是噪声；定制主题自己的板子按 listedCondition 取数。
test("a customs article above its own threshold takes no seat in the site's selection", async () => {
  const id = await article(CUSTOMS_SOURCE, "精选");
  const res = await analyzeArticle(id);
  const threshold = SCORING_PROFILES["customs-compliance"].thresholds.T2!;
  assert.ok(res!.output!.domainScore !== null && res!.output!.domainScore! >= threshold, `业务分 ${res!.output!.domainScore} 应过本档门槛 ${threshold}`);
  assert.deepEqual([res!.output!.score, res!.output!.selected], [null, false]);

  await publishArticle(id, { releasedAt: new Date() });
  const pub = await publicationOf(id);
  assert.deepEqual([pub.selected, pub.score, pub.reason], [false, null, null], "全站精选、通用分与推荐理由都不写给定制档条目");
  assert.ok((pub.domain_score ?? 0) > 0, "业务分照样进投影，定制主题的板子靠它排序");
});

// 回填（scripts/backfill-domain-scores.ts）走 storeDomainScore：业务分与板块标签写在同一句 UPDATE 里。
// 分开写时后一条失败会留下「有业务分、不在板块里」的半成品，而那正是回填要修的问题。
// `tags || '勒索情报'` 还会被 PostgreSQL 解析成 `anyarray || anyarray`，中文直接报
// `malformed array literal`——所以这里要求真实执行一次 array_append。
test("backfilling a ransomware score tags the report into its board in the same write", async () => {
  const id = await article(RANSOM_SOURCE, "回填");
  const at = new Date("2026-11-20T02:00:00Z");
  // 历史行：分析写于「按档补标签」之前，tags 里没有勒索情报（analyze.ts 现在会自动补）。
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, tags, subjects, title_zh, summary_zh, selected, score)
    VALUES (${id}, 1, 'model', 'pass', 'threat-intel', ${["勒索软件"]}, ${[]}::text[],
            ${"勒索回填标题"}, ${"勒索回填摘要。"}, false, NULL)`;
  const [analysis] = await sql<{ id: number; tags: string[] }[]>`
    SELECT id, tags FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1`;
  assert.ok(!analysis!.tags.includes("勒索情报"));
  await publishArticle(id, { releasedAt: at });
  const [before] = await sql<{ tags: string[] }[]>`SELECT tags FROM publications WHERE article_id = ${id}`;
  assert.ok(!before!.tags.includes("勒索情报"), "回填之前这条不在勒索板块里");

  const write = {
    profile: "ransomware-monitor" as const,
    axes: RANSOM_AXES,
    score: 82,
    receiptIds: [] as number[],
    output: { backfilledAt: at.toISOString() },
  };
  await storeDomainScore(analysis!.id, write);
  const [after] = await sql<{ tags: string[]; domain_score: number; score_profile: string }[]>`
    SELECT tags, domain_score, score_profile FROM analyses WHERE id = ${analysis!.id}`;
  assert.equal(after!.score_profile, "ransomware-monitor");
  assert.equal(after!.domain_score, 82);
  assert.equal(after!.tags.filter((tag) => tag === "勒索情报").length, 1, "array_append 追加了一次");

  // 幂等：再回填一遍不会把同一个标签追加第二次（否则板块里会出现重复标签）。
  await storeDomainScore(analysis!.id, write);
  const [again] = await sql<{ tags: string[] }[]>`SELECT tags FROM analyses WHERE id = ${analysis!.id}`;
  assert.equal(again!.tags.filter((tag) => tag === "勒索情报").length, 1);

  await publishArticle(id, { releasedAt: at });
  const [pub] = await sql<{ tags: string[]; domain_score: number }[]>`
    SELECT tags, domain_score FROM publications WHERE article_id = ${id}`;
  assert.ok(pub!.tags.includes("勒索情报"), "发布投影带上板块标签");
  assert.equal(Number(pub!.domain_score), 82, "业务分照样进投影");

  // 板块的读取口径确实把它算进来：listed 主题按标签 + eligible 列条目。
  const topic = findTopic("ransomware-intelligence")!;
  const [hit] = await sql<{ hit: number }[]>`
    SELECT 1 AS hit FROM publications p WHERE p.article_id = ${id} AND ${topicEntry(topic, at)}`;
  assert.equal(hit!.hit, 1, "回填之后这条应当在勒索板块里");
});
