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
  cleanMonitorFacts, extractMonitorFacts, monitorFor, MONITOR_PROMPTS, scanMonitorCandidates,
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
  // 故意混进坏值：小写与三字母国家码、机构码、空关键词、区间外的金额、类型不存在的主体、原文里没有的「依据」。
  [MONITOR_PROMPTS.ransomware]: {
    dimensionType: "incident",
    occurredOn: "2026-11-20",
    countryCodes: ["us", "GB", "usa", "gb", "zz", "EU", " "],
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

/**
 * 原文说「还没披露」，模型却把金额、国家和主体都补齐了：这不是抽取，是编。依据还是它自己
 * 造的句子，一条都对不上原文。
 */
const FABRICATED: unknown = {
  dimensionType: "incident",
  occurredOn: "2026-11-25",
  countryCodes: ["US", "ZZ", "EU"],
  keywords: ["勒索"],
  metrics: { ransomAmountUsd: 4_200_000 },
  entities: [
    { name: "LockBit", type: "threat_actor", slug: "lockbit" },
    { name: "InventedCompany", type: "company", slug: "invented-company" },
  ],
  evidenceQuotes: ["该机构已向 LockBit 支付 420 万美元赎金，受害国为美国。"],
};

/** 依据是真的，主体却是从别处「顺手」补进来的：LockBit 在这篇原文里一次都没出现。 */
const INVENTED_ENTITY: unknown = {
  dimensionType: "incident",
  occurredOn: null,
  countryCodes: ["US"],
  keywords: ["勒索"],
  metrics: {},
  entities: [
    { name: "LockBit", type: "threat_actor", slug: "lockbit" },
    { name: "某医院", type: "company", slug: "hospital" },
  ],
  evidenceQuotes: ["某医院确认遭勒索软件加密，患者数据被窃。"],
};

/**
 * 依据是真的，可惜是「报告编号」：数字对得上原文，和钱却毫无关系。金额核验不能只看有没有
 * 数字，得看这个数字是不是在说钱。
 */
const NUMBER_BACKED: unknown = {
  dimensionType: "incident",
  occurredOn: "2026-11-25",
  countryCodes: [],
  keywords: ["勒索"],
  metrics: { ransomAmountUsd: 4_200_000 },
  entities: [],
  evidenceQuotes: ["报告编号 2026-11-20"],
};

/** 依据落地，但依据里一个数字都没有：这时给出的金额没有出处，不能进库。 */
const NO_DIGIT: unknown = {
  dimensionType: "incident",
  occurredOn: null,
  countryCodes: [],
  keywords: ["勒索"],
  metrics: { ransomAmountUsd: 800_000 },
  entities: [],
  evidenceQuotes: ["该企业称赎金金额未公开。"],
};

/** 按文章标题分流：同一个系统提示词要能分别扮演「老实」「编金额」「编主体」三种回答。 */
function ransomwareAnswer(user: string): unknown {
  if (user.includes("报告编号")) return NUMBER_BACKED;
  if (user.includes("赎金及受害国尚未披露")) return FABRICATED;
  if (user.includes("某医院确认遭勒索软件加密")) return INVENTED_ENTITY;
  if (user.includes("未公布金额")) return NO_DIGIT;
  return STUB_ANSWERS[MONITOR_PROMPTS.ransomware];
}

const provider = await stub((_hit, req) => {
  const body = JSON.parse(req.body) as { messages: Array<{ role: string; content: string }> };
  const system = body.messages.find((message) => message.role === "system")?.content ?? "";
  const user = body.messages.find((message) => message.role === "user")?.content ?? "";
  const answer = system === MONITOR_PROMPTS.ransomware ? ransomwareAnswer(user) : STUB_ANSWERS[system];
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
  const material = "某机构遭 LockBit 勒索软件攻击，赎金未披露，报告编号 2026-11-20。";
  const facts = cleanMonitorFacts(monitor, {
    dimensionType: "incident",
    // 不存在的日历日与格式不对的日期都按没写处理。
    occurredOn: "2026-02-30",
    countryCodes: ["us", "U", "USA", "de", "zz", "EU"],
    keywords: ["LockBit", "LockBit", "x", "  "],
    metrics: { ransomAmountUsd: -1 },
    entities: [
      { name: "LockBit", type: "threat_actor", slug: "lockbit" },
      { name: "InventedCompany", type: "company", slug: "invented-company" },
    ],
    evidenceQuotes: ["赎金未披露，报告编号 2026-11-20。", "赎金未披露", "这句话原文里没有。"],
  }, material);

  assert.deepEqual(facts.countryCodes, ["US", "DE"], "只留 ISO 清单里的两位大写：ZZ 与 EU 不是国家码");
  assert.deepEqual(facts.keywords, ["LockBit"], "重复与太短的词不进来");
  assert.deepEqual(facts.metrics, {}, "负数金额不成立，按没写处理");
  assert.equal(facts.occurredOn, null, "2 月 30 日不是真实日期");
  // 原文里一次都没出现的英文机构名被剔除；原文里出现的照收。
  assert.deepEqual(facts.entities, [{ name: "LockBit", type: "threat_actor", slug: "lockbit" }]);
  assert.deepEqual(facts.evidenceQuotes, ["赎金未披露，报告编号 2026-11-20。", "赎金未披露"], "依据必须是原文里的句子");

  // 区间外的税率与不是数字的值同样按没写处理；转得成数字的字符串照收。
  const customs = cleanMonitorFacts(MONITORS.customs, {
    dimensionType: "tariff", countryCodes: ["CN"], keywords: ["关税"], metrics: { tariffRatePct: "25" }, entities: [],
    evidenceQuotes: ["关税 25%"],
  }, "关税 25% 的税率自下月起生效");
  assert.deepEqual(customs.metrics, { tariffRatePct: 25 });
  const absurd = cleanMonitorFacts(MONITORS.customs, {
    dimensionType: "tariff", metrics: { tariffRatePct: 5000 }, countryCodes: [], keywords: [], entities: [],
    evidenceQuotes: ["关税 5000%"],
  }, "关税 5000% 的传闻");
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

// 依据全失效是最强的一次「模型在编」信号：它连出处都造了，那么它给的金额、国家、主体与日期
// 同样没有出处。只清 metrics 会留下一条「有国家、有主体、无依据」的记录——比空记录更容易被当真。
test("原文说「尚未披露」而模型补了金额与主体：金额、国家、主体、日期与依据一起清空", async () => {
  const id = await article(
    RANSOM_SOURCE, "编造", "某机构遭勒索，赎金及受害国尚未披露",
    "某机构遭遇勒索攻击，赎金及受害国尚未披露，事件仍在调查中。公司未说明是否受影响。",
  );
  const result = await extractMonitorFacts(id);
  assert.ok(result);
  // 模型确实给了金额、三个国家（含 ZZ 与 EU）、两个主体和一条「依据」，全部没有出处。
  assert.deepEqual(result!.facts, {
    dimensionType: "incident",
    occurredOn: null,
    countryCodes: [],
    keywords: ["勒索"],
    metrics: {},
    entities: [],
    evidenceQuotes: [],
  });

  // 落库的就是清洗后的那一份：没有被 quietly 补回来的字段。
  const row = (await factsOf(id))!;
  assert.deepEqual([row.metrics, row.country_codes, row.entities, row.evidence_quotes, row.occurred_on], [{}, [], [], [], null]);
  assert.equal(row.dimension_type, "incident", "维度本身仍然可用：它说的是这条材料在讲什么，不是数字");
});

test("原文没出现的英文实体剔除；依据里没有数字时不写量化值", async () => {
  // 依据是真的，LockBit 却是从别处「顺手」补进来的：它在这篇原文里一次都没出现。
  const hospital = await article(
    RANSOM_SOURCE, "主体", "某医院确认遭勒索软件加密",
    "某医院确认遭勒索软件加密，患者数据被窃。院方已通知监管机构。",
  );
  const hospitalFacts = (await extractMonitorFacts(hospital))!.facts;
  assert.deepEqual(hospitalFacts.entities, [{ name: "某医院", type: "company", slug: "hospital" }], "没出现的 LockBit 不留下");
  assert.deepEqual(hospitalFacts.evidenceQuotes, ["某医院确认遭勒索软件加密，患者数据被窃。"]);

  // 依据落地，但依据里一个数字都没有：这时给出的金额没有出处。
  const logistics = await article(
    RANSOM_SOURCE, "无量", "某物流企业遭勒索，未公布金额",
    "某物流企业遭勒索，该企业称赎金金额未公开。",
  );
  const logisticsFacts = (await extractMonitorFacts(logistics))!.facts;
  assert.deepEqual(logisticsFacts.metrics, {}, "「未公开」的文章里不该出现一个具体金额");
  assert.deepEqual(logisticsFacts.evidenceQuotes, ["该企业称赎金金额未公开。"], "依据本身仍然留下");
});

// 回填的游标必须是数据库的原始精度：JS 的 Date 只有毫秒，同一毫秒里的两篇在 Date 上相等，
// 下一页的 (timeline_at, id) < (游标, id) 会把排在后面的那一篇一起跳过——回填永远缺一条。
test("回填游标保留微秒：同一毫秒里更早的那篇不会被跳过", async () => {
  const cursorSource = `${T}-cursor`;
  await sql`INSERT INTO sources (id, name, kind, tier, tags) VALUES (${cursorSource}, '回填游标源', 'rss', 'T2', ${["勒索情报"]})`;
  const rows = [
    { suffix: "a", at: "2026-05-01T00:00:00.123456Z" },
    { suffix: "b", at: "2026-05-01T00:00:00.123999Z" },
  ];
  for (const row of rows) {
    const id = `${cursorSource}-${row.suffix}`;
    // `(${row.at} || '')::timestamptz`：直接跟着 cast 的字符串参数会被驱动当成 Date 发出去，
    // 微秒在插入时就没了，这一条用例也就测不到东西。
    const at = sql`(${row.at} || '')::timestamptz`;
    await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
      VALUES (${id}, ${cursorSource}, ${id}, ${`https://example.org/${id}`}, ${`LockBit 事件 ${row.suffix}`}, ${at}, ${at})`;
    await sql`INSERT INTO publications (article_id, source_id, title, url, discovered_at, timeline_at, sort_at, visible_after,
        selected, eligible, visibility, channel, tags)
      VALUES (${id}, ${cursorSource}, ${`LockBit 事件 ${row.suffix}`}, ${`https://example.org/${id}`}, ${at},
        ${at}, ${at}, ${at}, false, true, 'public', 'news', ${["勒索情报"]})`;
  }

  const first = await scanMonitorCandidates({ sourceIds: [cursorSource], cursor: null, batchSize: 1, reextract: true });
  assert.equal(first.length, 1);
  assert.equal(first[0]!.article_id, `${cursorSource}-b`, "同一毫秒里更晚的那篇在前");
  assert.equal(first[0]!.cursor_at, "2026-05-01T00:00:00.123999Z", "游标是数据库精度的原样字符串，不是截到毫秒的 Date");

  const second = await scanMonitorCandidates({
    sourceIds: [cursorSource], cursor: { at: first[0]!.cursor_at, id: first[0]!.article_id }, batchSize: 1, reextract: true,
  });
  assert.deepEqual(second.map((row) => row.article_id), [`${cursorSource}-a`], "同一毫秒里更早的那篇还在下一页");
});

// 复审的边界：一句对得上原文的「报告编号 2026-11-20」，不该给一个虚构的金额和日期背书。
// 金额要挨着货币词、日期要能对上原文的年月日，光有数字不算出处。
test("引用对得上原文、但数字与金额无关时，金额与日期都不落地", async () => {
  const id = await article(
    RANSOM_SOURCE, "编号", "某机构遭勒索，赎金及受害国尚未披露（报告编号）",
    "报告编号 2026-11-20。赎金及受害国尚未披露。",
  );
  const result = await extractMonitorFacts(id);
  assert.ok(result, "依据是真句子，所以不会走「编造依据」那道门禁——要靠数值核验挡住");
  assert.deepEqual(result!.facts.evidenceQuotes, ["报告编号 2026-11-20"], "依据本身是真的，照留");
  assert.deepEqual(result!.facts.metrics, {}, "依据里没有货币语义，420 万没有出处");
  assert.equal(result!.facts.occurredOn, null, "原文只有 11 月 20 日，模型给的 11 月 25 日是编的");

  const row = (await factsOf(id))!;
  assert.deepEqual([row.metrics, row.occurred_on], [{}, null]);
});

test("金额、税率与日期都能在依据里对上时照常保留", () => {
  const ransomMaterial = "某医院已向攻击者支付 4.2 million 美元赎金，事件披露于 20 November 2026。";
  const ransom = cleanMonitorFacts(MONITORS.ransomware, {
    dimensionType: "incident", occurredOn: "2026-11-20", countryCodes: ["US"], keywords: ["赎金"],
    metrics: { ransomAmountUsd: 4_200_000 }, entities: [],
    evidenceQuotes: ["某医院已向攻击者支付 4.2 million 美元赎金，事件披露于 20 November 2026。"],
  }, ransomMaterial);
  assert.deepEqual(ransom.metrics, { ransomAmountUsd: 4_200_000 }, "4.2 million 折算成 4200000，与模型给的数一致");
  assert.equal(ransom.occurredOn, "2026-11-20", "英文月名写法也认");

  const customsMaterial = "The new tariff rate is 25% and takes effect on 2026-12-01.";
  const customs = cleanMonitorFacts(MONITORS.customs, {
    dimensionType: "tariff", occurredOn: "2026-12-01", countryCodes: ["SG"], keywords: ["关税"],
    metrics: { tariffRatePct: 25 }, entities: [],
    evidenceQuotes: ["The new tariff rate is 25% and takes effect on 2026-12-01."],
  }, customsMaterial);
  assert.deepEqual(customs.metrics, { tariffRatePct: 25 }, "百分号与数值都在依据里");
  assert.equal(customs.occurredOn, "2026-12-01");

  // 反过来：依据里写的是 40%，模型给 25%——不是同一个数，不落地。
  const mismatched = cleanMonitorFacts(MONITORS.customs, {
    dimensionType: "tariff", occurredOn: null, countryCodes: [], keywords: ["关税"],
    metrics: { tariffRatePct: 25 }, entities: [],
    evidenceQuotes: ["The new tariff rate is 40% and takes effect on 2026-12-01."],
  }, customsMaterial.replace("25%", "40%"));
  assert.deepEqual(mismatched.metrics, {}, "依据里的税率与模型给的数对不上");
});
