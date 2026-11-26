// 行业监控抽取（PRD §4.3，Gate 3 第一条）：维度白名单、国家码形状、数值区间与日期都只做减法；
// evidenceQuotes 逐句回原文核对；混合源里跑通用档的条目不抽、不花钱；回执在落库后才结账。
//
// 这里不测提示词写得好不好，只测后端守住的四件事：不在白名单里的维度整条作废、原文没写的一律留空、
// 不是这一域的条目一次调用都不发、已经抽过的条目重跑复用同一份答案（不重复计费）。
import { pointModels, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@yuanjian/backend/db";
import { upsertMaterial } from "@yuanjian/backend/content/materials";
import {
  cleanMonitorFacts, extractMonitorFacts, monitorFor, MONITOR_PROMPTS,
} from "@yuanjian/backend/editorial/monitor-extract";
import { MONITORS } from "@yuanjian/industry/monitors";

const T = tag();
const RANSOM_SOURCE = `test-monitor-ransom-${T}`;
// 混合安全源：同一天里大半是漏洞与补丁，只有标题点到勒索才属于勒索口径（scoring-route.ts）。
const MIXED_SOURCE = `test-monitor-mixed-${T}`;
// 整源关务口径的信源（industry-relevance.ts 的 whole 列表），路由不看标题。
const CUSTOMS_SOURCE = "rss-sg-customs-news";

const RANSOM_BODY = "LockBit 声称已加密一家制造业企业的内部系统，勒索金额 1500000 美元。"
  + " 受害者位于美国与英国，公司未确认是否支付。The gang listed the victim on its leak site on 20 November 2026.".repeat(2);
const CUSTOMS_BODY = "The Singapore Customs announced that from 1 December 2026 an excise duty of 25% applies to "
  + "specified tobacco products imported from Malaysia. Traders must declare the new tariff line. ".repeat(4);

const STUB_ANSWERS: Record<string, unknown> = {
  // 故意混进坏值：小写与三字母国家码、空关键词、区间外的金额、类型不存在的主体、原文里没有的「依据」。
  [MONITOR_PROMPTS.ransomware]: {
    dimensionType: "incident",
    occurredOn: "2026-11-20",
    countryCodes: ["us", "GB", "usa", "gb", " "],
    keywords: ["LockBit", "制造业", "", "勒索"],
    metrics: { ransomAmountUsd: 1_500_000, unexpectedMetric: 7 },
    entities: [
      { name: "LockBit", type: "threat_actor", slug: "LockBit" },
      { name: "某制造业企业", type: "company", slug: null },
      { name: "火星飞船", type: "spaceship", slug: "mars-ship" },
    ],
    evidenceQuotes: ["LockBit 声称已加密一家制造业企业的内部系统，勒索金额 1500000 美元。", "这句话原文里没有。"],
  },
  [MONITOR_PROMPTS.customs]: {
    dimensionType: "tariff",
    occurredOn: "2026-12-01",
    countryCodes: ["SG"],
    keywords: ["消费税", "烟草"],
    // 税率给成字符串：能转成数字就收，转不了就按没写处理。
    metrics: { tariffRatePct: "25" },
    entities: [{ name: "Singapore Customs", type: "agency", slug: "singapore-customs" }],
    evidenceQuotes: ["an excise duty of 25% applies to specified tobacco products imported from Malaysia"],
  },
};

const provider = await stub((_hit, req) => {
  const body = JSON.parse(req.body) as { messages: Array<{ role: string; content: string }> };
  const system = body.messages.find((message) => message.role === "system")?.content ?? "";
  const answer = STUB_ANSWERS[system];
  if (!answer) throw new Error(`unexpected system prompt: ${system.slice(0, 60)}`);
  return {
    id: `stub-${Math.random()}`,
    model: "stub",
    choices: [{ message: { content: JSON.stringify(answer) } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
});
pointModels(provider.url);

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${RANSOM_SOURCE}, '勒索监控测试源', 'rss', 'T2', 'editorial', '2100-01-01'),
    (${MIXED_SOURCE}, '混合安全测试源', 'rss', 'T2', 'editorial', '2100-01-01'),
    (${CUSTOMS_SOURCE}, '新加坡海关新闻', 'rss', 'T2', 'editorial', '2100-01-01')
    ON CONFLICT (id) DO NOTHING`;
  await sql`UPDATE sources SET tier = 'T2', next_fetch_at = '2100-01-01' WHERE id IN (${RANSOM_SOURCE}, ${MIXED_SOURCE}, ${CUSTOMS_SOURCE})`;
  // 勒索档按信源标签路由；混合源同样带这个标签，但条目要自己的标题命中勒索词才算（见下一条用例）。
  await sql`UPDATE sources SET tags = ARRAY['勒索情报'] WHERE id IN (${RANSOM_SOURCE}, ${MIXED_SOURCE})`;
});
after(async () => {
  await provider.close();
  await closeDb();
});

const article = async (sourceId: string, marker: string, title: string, body: string) =>
  (await upsertMaterial({
    sourceId, url: `https://example.com/${marker}-${T}`, title, bodyText: body, bodyStatus: "ok", via: "fetch",
    publishedAt: new Date("2026-11-21T01:02:03Z"),
  } as never)).articleId;

const factsOf = async (articleId: string) =>
  (await sql<Array<{
    monitor_key: string; dimension_type: string; occurred_on: string | null; country_codes: string[]; keywords: string[];
    metrics: Record<string, number>; entities: Array<{ name: string; type: string; slug: string }>; evidence_quotes: string[];
    model: string; prompt_version: string; receipt_id: number;
  }>>`SELECT monitor_key, dimension_type, occurred_on::text, country_codes, keywords, metrics, entities, evidence_quotes, model,
      prompt_version, receipt_id FROM monitor_facts WHERE article_id = ${articleId}`)[0] ?? null;

test("原文没写的字段留空：国家码、关键词、数值、日期、主体与依据都只做减法", () => {
  const monitor = MONITORS.ransomware;
  const material = "某机构遭勒索软件攻击，赎金未披露。";
  const facts = cleanMonitorFacts(monitor, {
    dimensionType: "incident",
    // 不存在的日历日与格式不对的日期都按没写处理。
    occurredOn: "2026-02-30",
    countryCodes: ["us", "U", "USA", "de"],
    keywords: ["LockBit", "LockBit", "x", "  "],
    metrics: { ransomAmountUsd: -1 },
    entities: [{ name: "LockBit", type: "threat_actor", slug: "lockbit" }],
    evidenceQuotes: ["赎金未披露"],
  }, material);

  assert.deepEqual(facts.countryCodes, ["US", "DE"], "只留两位大写，去重");
  assert.deepEqual(facts.keywords, ["LockBit"], "重复与太短的词不进来");
  assert.deepEqual(facts.metrics, {}, "负数金额不成立，按没写处理");
  assert.equal(facts.occurredOn, null, "2 月 30 日不是真实日期");
  assert.deepEqual(facts.entities, [{ name: "LockBit", type: "threat_actor", slug: "lockbit" }]);
  assert.deepEqual(facts.evidenceQuotes, ["赎金未披露"], "依据必须是原文里的句子");

  // 区间外的税率与不是数字的值同样按没写处理；转得成数字的字符串照收。
  const customs = cleanMonitorFacts(MONITORS.customs, {
    dimensionType: "tariff", countryCodes: ["CN"], keywords: ["关税"], metrics: { tariffRatePct: "25" }, entities: [], evidenceQuotes: [],
  }, "关税 25%");
  assert.deepEqual(customs.metrics, { tariffRatePct: 25 });
  const absurd = cleanMonitorFacts(MONITORS.customs, {
    dimensionType: "tariff", metrics: { tariffRatePct: 5000 }, countryCodes: [], keywords: [], entities: [], evidenceQuotes: [],
  }, "关税");
  assert.deepEqual(absurd.metrics, {}, "超过上限的税率不写进库");

  // 白名单之外的维度整条作废：它会永远挂不上卡片，只会在明细里孤零零地出现。
  assert.throws(() => cleanMonitorFacts(monitor, { dimensionType: "ransom_note", countryCodes: [] as string[] }, material), /白名单/);
  assert.throws(() => cleanMonitorFacts(monitor, { dimensionType: "税率调整" }, material), /白名单/, "中文名不是键");
});

test("勒索条目抽取落库；依据回原文核对，越界与坏值一律不进库", async () => {
  const id = await article(RANSOM_SOURCE, "抽勒索", "LockBit 声称攻击某制造业企业", RANSOM_BODY);
  const result = await extractMonitorFacts(id);
  assert.ok(result, "整源勒索口径的条目应当被抽取");
  assert.equal(result!.monitor, "ransomware");

  const row = (await factsOf(id))!;
  assert.equal(row.monitor_key, "ransomware");
  assert.equal(row.dimension_type, "incident");
  assert.equal(row.occurred_on, "2026-11-20");
  assert.deepEqual(row.country_codes, ["US", "GB"], "三字母与小写都挡掉了");
  assert.deepEqual(row.keywords, ["LockBit", "制造业", "勒索"]);
  assert.deepEqual(row.metrics, { ransomAmountUsd: 1_500_000 }, "只收本域登记的指标");
  // 类型不在六类里的主体被丢掉；slug 大小写归一；没有英文名的机构用名字生成。
  assert.deepEqual(row.entities, [
    { name: "LockBit", type: "threat_actor", slug: "lockbit" },
    { name: "某制造业企业", type: "company", slug: "某制造业企业" },
  ]);
  assert.deepEqual(row.evidence_quotes, ["LockBit 声称已加密一家制造业企业的内部系统，勒索金额 1500000 美元。"], "自造的依据被丢掉");
  assert.equal(row.model, "qwen3.8-flash");
  assert.match(row.prompt_version, /^extract-monitor-ransomware@[0-9a-f]{10}$/);

  // 回执在落库之后才结账：没有停在「已收到」的半截状态。
  const [receipt] = await sql<{ status: string; purpose: string }[]>`SELECT status, purpose FROM receipts WHERE id = ${row.receipt_id}`;
  assert.deepEqual({ ...receipt! }, { status: "completed", purpose: "extract_monitor" });

  // 再抽一次是同一份答案（回执复用），不再花一次调用。
  const hits = provider.hits();
  const again = await extractMonitorFacts(id);
  assert.equal(provider.hits(), hits, "已经抽过的条目重跑不该再打一次模型");
  assert.equal(again!.reused, true);
  assert.equal(again!.receiptId, row.receipt_id);
});

test("关税条目按自己的维度表抽取，税率数值原样落在 metrics 里", async () => {
  const id = await article(CUSTOMS_SOURCE, "抽关税", "Singapore Customs: excise duty on tobacco from 1 December", CUSTOMS_BODY);
  // 整源关务口径，但内容是一条与关税无关的行政事务时，抽取器自己不看标题——路由那道关在下面单测。
  assert.equal(monitorFor({ title: "Singapore Customs: excise duty on tobacco from 1 December", source: { id: CUSTOMS_SOURCE } }), "customs");

  const result = await extractMonitorFacts(id);
  assert.equal(result!.monitor, "customs");
  const row = (await factsOf(id))!;
  assert.equal(row.monitor_key, "customs");
  assert.equal(row.dimension_type, "tariff");
  assert.deepEqual(row.metrics, { tariffRatePct: 25 });
  assert.deepEqual(row.country_codes, ["SG"]);
});

test("混合源里跑通用档的条目不抽：不写库，也不发一次付费调用", async () => {
  // BleepingComputer 一类的混合源：标题是系统更新，不该被当成勒索事件。
  const title = "Windows 11 累积更新修复 12 个漏洞";
  assert.equal(monitorFor({ title, source: { id: MIXED_SOURCE, tags: ["勒索情报"] } }), null);
  const id = await article(MIXED_SOURCE, "混合", title, "微软本月补丁日修复 12 个漏洞，含两个在野利用。".repeat(10));

  const hits = provider.hits();
  assert.equal(await extractMonitorFacts(id), null);
  assert.equal(provider.hits(), hits, "不是本域的文章不该花一次调用");
  assert.equal(await factsOf(id), null);

  // 同一个源里标题点了勒索的条目仍然要抽：放宽的是「整源放行」，不是「整源不收」。
  const ransomware = await article(MIXED_SOURCE, "混合勒索", "Akira 勒索团伙声称攻击某医院", RANSOM_BODY);
  assert.equal(monitorFor({ title: "Akira 勒索团伙声称攻击某医院", source: { id: MIXED_SOURCE, tags: ["勒索情报"] } }), "ransomware");
  assert.ok(await extractMonitorFacts(ransomware));
});

test("指定域名时只认路由命中的那一个：写错的域名不会把条目写进另一个看板", async () => {
  const id = await article(RANSOM_SOURCE, "域错", "LockBit 声称攻击某制造业企业", RANSOM_BODY);
  assert.equal(await extractMonitorFacts(id, { monitor: "customs" }), null);
  assert.equal(await factsOf(id), null);
  assert.ok(await extractMonitorFacts(id, { monitor: "ransomware" }));
});
