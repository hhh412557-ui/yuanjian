// 监控看板的聚合与下钻（PRD §4.4，Gate 3 第一条）：一份数据、一套口径，图表和明细必须对得上。
//
// 钉住五件事：
//   · 维度卡的占比按「时间窗 + 其余下钻条件」算，点开一张卡不会把其它卡清零；
//   · 趋势按北京日给出事件数与量化聚合值，没有数值的那天是 null 而不是 0；
//   · 撤回的条目、不再属于该主题的条目，从计数、曲线、地图、词云与明细里同时消失；
//   · dim / country / kw / entity 能组合下钻，且互不覆盖；
//   · 未知域名 404，非法的 range / page / dim / country / entity 400（不静默吞掉）。
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@yuanjian/backend/db";
import { loadMonitorOverview, monitorSince } from "@yuanjian/backend/publication/monitors";

after(closeDb);

const NOW = new Date("2026-03-10T04:00:00Z");
const PREFIX = `mon-board-${tag()}`;
const SOURCE = `${PREFIX}-rm`;
const OTHER_SOURCE = `${PREFIX}-other`;

interface Row {
  suffix: string;
  title: string;
  /** 事件日（occurred_on）。 */
  day: string;
  at: string;
  dimension: string;
  countries: string[];
  keywords: string[];
  metrics?: Record<string, number>;
  entities?: Array<{ name: string; type: string; slug: string }>;
  /** 不挂在勒索信源上，走另一个源（并因此不属于勒索主题）。 */
  other?: boolean;
  visibility?: string;
  tags?: string[];
}

const ROWS: Row[] = [
  {
    suffix: "a1", title: "LockBit 攻击某医院", day: "2026-03-09", at: "2026-03-09T02:00:00Z", dimension: "incident",
    countries: ["US", "GB"], keywords: ["LockBit", "制造业"], metrics: { ransomAmountUsd: 1_500_000 },
    entities: [{ name: "LockBit", type: "threat_actor", slug: "lockbit" }, { name: "某医院", type: "company", slug: "hospital" }],
  },
  {
    suffix: "a2", title: "LockBit 新增受害者", day: "2026-03-09", at: "2026-03-09T06:00:00Z", dimension: "incident",
    countries: ["US"], keywords: ["LockBit"], entities: [{ name: "LockBit", type: "threat_actor", slug: "lockbit" }],
  },
  {
    suffix: "a3", title: "Akira 利用 VPN 漏洞入侵", day: "2026-03-08", at: "2026-03-08T03:00:00Z", dimension: "exploitation",
    countries: ["DE"], keywords: ["Akira"],
  },
  // 撤回件：计数、曲线、地图与明细里都不该出现。
  {
    suffix: "gone", title: "已撤回的勒索报道", day: "2026-03-07", at: "2026-03-07T03:00:00Z", dimension: "incident",
    countries: ["US"], keywords: ["LockBit"], metrics: { ransomAmountUsd: 9_000_000 }, visibility: "withdrawn",
  },
  // 时间窗外（7 天看不到，90 天看得到）。
  {
    suffix: "old", title: "年初的勒索事件", day: "2026-01-15", at: "2026-01-15T03:00:00Z", dimension: "incident",
    countries: ["CN"], keywords: ["RansomHub"],
  },
  // 抽取到了事实，但这条报道不在勒索主题里（没有主题标签）：它不该给看板贡献任何数字。
  {
    suffix: "offtopic", title: "某厂商发布季度报告", day: "2026-03-06", at: "2026-03-06T03:00:00Z", dimension: "incident",
    countries: ["US"], keywords: ["LockBit"], other: true, tags: [],
  },
];

test("维度卡、趋势、地图、词云、主体与明细来自同一份数据，撤回与越界条目不在里面", async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, tags) VALUES (${SOURCE}, '勒索看板测试源', 'rss', 'T2', ${["勒索情报"]})
    ON CONFLICT (id) DO NOTHING`;
  await sql`INSERT INTO sources (id, name, kind, tier, tags) VALUES (${OTHER_SOURCE}, '看板对照源', 'rss', 'T2', ${[]}::text[])
    ON CONFLICT (id) DO NOTHING`;

  for (const row of ROWS) {
    const id = `${PREFIX}-${row.suffix}`;
    const at = new Date(row.at);
    const sourceId = row.other ? OTHER_SOURCE : SOURCE;
    await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
      VALUES (${id}, ${sourceId}, ${id}, ${`https://example.org/${id}`}, ${row.title}, ${at}, ${at})`;
    await sql`INSERT INTO publications (article_id, source_id, title, url, discovered_at, timeline_at, sort_at, visible_after,
        selected, eligible, visibility, channel, tags, score_profile, domain_score)
      VALUES (${id}, ${sourceId}, ${row.title}, ${`https://example.org/${id}`}, ${at}, ${at}, ${at}, ${at},
        false, true, ${row.visibility ?? "public"}, 'news', ${row.tags ?? ["勒索情报"]}, 'ransomware-monitor', 70)`;
    await sql`INSERT INTO monitor_facts (article_id, monitor_key, dimension_type, occurred_on, country_codes, keywords, metrics, entities,
        evidence_quotes, model, prompt_version)
      VALUES (${id}, 'ransomware', ${row.dimension}, ${row.day}::date, ${row.countries}, ${row.keywords},
        ${sql.json((row.metrics ?? {}) as never)}, ${sql.json((row.entities ?? []) as never)}, ${sql.json([] as never)}, 'stub', 'stub@1')`;
  }

  const data = (await loadMonitorOverview({ key: "ransomware", range: "7d", now: NOW }))!;
  assert.ok(data);
  assert.deepEqual(data.topic, { slug: "ransomware-intelligence", name: "勒索情报" });
  assert.equal(data.totals.events, 3);
  assert.equal(data.totals.windowEvents, 3, "撤回件、越界件与不在主题里的条目都不算");
  assert.equal(data.totals.metricSamples, 1);
  assert.deepEqual([data.totals.firstDay, data.totals.lastDay], ["2026-03-08", "2026-03-09"]);

  // 白名单里的六个维度都在，0 也要出现（否则读者以为这一类没了）。
  assert.deepEqual(data.dimensions.map((d) => [d.type, d.count]), [
    ["incident", 2], ["exploitation", 1], ["actor", 0], ["leak", 0], ["advisory", 0],
  ]);
  assert.deepEqual(data.dimensions.filter((d) => d.type === "incident").map((d) => d.share), [0.667]);

  // 趋势：北京日升序；没有数值的那天是 null，不是 0。
  assert.deepEqual(data.trend.map((p) => [p.day, p.count, p.metrics.ransomAmountUsd, p.metricSampleCount]), [
    ["2026-03-08", 1, null, 0],
    ["2026-03-09", 2, 1_500_000, 1],
  ]);

  assert.deepEqual(data.countries, [{ code: "US", count: 2 }, { code: "DE", count: 1 }, { code: "GB", count: 1 }]);
  // 词云的排序在并列时按词本身，中文与拉丁文的先后取决于数据库的排序规则：只钉频次。
  assert.deepEqual(Object.fromEntries(data.keywords.map((k) => [k.keyword, k.count])), { LockBit: 2, Akira: 1, 制造业: 1 });
  assert.deepEqual(data.topEntities.map((e) => [e.slug, e.type, e.count]), [["lockbit", "threat_actor", 2], ["hospital", "company", 1]]);
  // 明细按事件日倒序，同日按发布时间倒序：图表的最后一个点就在列表最上面。
  assert.deepEqual(data.items.map((i) => i.id), ["a2", "a1", "a3"].map((s) => `${PREFIX}-${s}`));
  assert.deepEqual([data.page, data.pageCount, data.pageSize], [1, 1, 20]);

  // 时间窗：90 天把年初那条放回来。
  const wide = (await loadMonitorOverview({ key: "ransomware", range: "90d", now: NOW }))!;
  assert.equal(wide.totals.windowEvents, 4);
  assert.deepEqual(wide.trend.map((p) => p.day), ["2026-01-15", "2026-03-08", "2026-03-09"]);
  assert.equal(wide.countries.find((c) => c.code === "CN")?.count, 1);
});

test("组合下钻：维度卡不会被自己清空，其余面板跟着维度收窄", async () => {
  const base = (await loadMonitorOverview({ key: "ransomware", range: "30d", now: NOW }))!;
  assert.equal(base.totals.events, 3);

  const byDim = (await loadMonitorOverview({ key: "ransomware", range: "30d", dim: "exploitation", now: NOW }))!;
  assert.equal(byDim.totals.events, 1);
  assert.equal(byDim.totals.windowEvents, 3, "维度卡的分母仍是整个时间窗，点开一张卡不会让别的卡变 0");
  assert.deepEqual(byDim.items.map((i) => i.id), [`${PREFIX}-a3`]);
  assert.deepEqual(byDim.trend.map((p) => [p.day, p.count]), [["2026-03-08", 1]]);
  assert.deepEqual(byDim.filters.dim, "漏洞利用", "回给界面的是中文名（卡片上的字）");

  // 维度 + 国家：两个条件叠加，不是互相覆盖。
  const both = (await loadMonitorOverview({ key: "ransomware", range: "30d", dim: "incident", country: "US", now: NOW }))!;
  assert.equal(both.totals.events, 2);
  assert.deepEqual(both.items.map((i) => i.id), ["a2", "a1"].map((s) => `${PREFIX}-${s}`));
  // 维度卡也按国家收窄：懂这个口径的人才不会以为「漏洞利用 0 条」是数据丢了。
  assert.deepEqual(both.dimensions.filter((d) => d.count > 0).map((d) => [d.type, d.count]), [["incident", 2]]);

  const byKeyword = (await loadMonitorOverview({ key: "ransomware", range: "30d", kw: "LockBit", now: NOW }))!;
  assert.equal(byKeyword.totals.events, 2);
  assert.deepEqual(byKeyword.countries, [{ code: "US", count: 2 }, { code: "GB", count: 1 }], "同一条的多国都还在");

  const byEntity = (await loadMonitorOverview({ key: "ransomware", range: "30d", entity: "hospital", now: NOW }))!;
  assert.equal(byEntity.totals.events, 1);
  assert.equal(byEntity.filters.entity, "hospital");

  // 页码越界：空列表而不是错误页——读者改一个数字不该看到报错。
  const past = (await loadMonitorOverview({ key: "ransomware", range: "30d", page: 5, now: NOW }))!;
  assert.deepEqual(past.items, []);
  assert.equal(past.page, 5);
});

test("没有事件日的条目按条目的北京日归到趋势与时间窗里", async () => {
  const id = `${PREFIX}-noday`;
  // UTC 还是 3 月 8 日，北京已是 3 月 9 日 01:30：按 UTC 归日会把它画到前一天，读者看到的
  // 那根柱子就是错的。
  const at = "2026-03-08T17:30:00Z";
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${id}, ${SOURCE}, ${id}, ${`https://example.org/${id}`}, 'RansomHub 新增受害者', ${at}::timestamptz, ${at}::timestamptz)`;
  await sql`INSERT INTO publications (article_id, source_id, title, url, discovered_at, timeline_at, sort_at, visible_after,
      selected, eligible, visibility, channel, tags, score_profile, domain_score)
    VALUES (${id}, ${SOURCE}, 'RansomHub 新增受害者', ${`https://example.org/${id}`}, ${at}::timestamptz, ${at}::timestamptz,
      ${at}::timestamptz, ${at}::timestamptz, false, true, 'public', 'news', ${["勒索情报"]}, 'ransomware-monitor', 60)`;
  // 抽取没有给出事件日：读取时退回条目的发布时间。
  await sql`INSERT INTO monitor_facts (article_id, monitor_key, dimension_type, occurred_on, country_codes, keywords, metrics, entities,
      evidence_quotes, model, prompt_version)
    VALUES (${id}, 'ransomware', 'leak', NULL, ${["JP"]}, ${["RansomHub"]}, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, 'stub', 'stub@1')`;

  const data = (await loadMonitorOverview({ key: "ransomware", range: "7d", now: NOW }))!;
  const ninth = data.trend.find((point) => point.day === "2026-03-09")!;
  assert.equal(ninth.count, 3, "两条自有事件日的 + 这条回退到北京日的");
  assert.equal(data.trend.find((point) => point.day === "2026-03-08")!.count, 1, "按 UTC 归日会变成 2 条");
  assert.equal(data.countries.find((country) => country.code === "JP")?.count, 1);
  assert.ok(data.items.some((item) => item.id === id), "明细里也看得到它");
});

test("时间窗的起点按北京日算，7 天含今天在内的 7 个自然日", () => {
  assert.equal(monitorSince("7d", new Date("2026-03-10T04:00:00Z")), "2026-03-04");
  // 北京时间已过零点（UTC 16:00 之后就是北京的次日），起点跟着北京日走。
  assert.equal(monitorSince("7d", new Date("2026-03-09T15:59:00Z")), "2026-03-03");
  assert.equal(monitorSince("7d", new Date("2026-03-09T16:01:00Z")), "2026-03-04");
  assert.equal(monitorSince("30d", new Date("2026-03-10T04:00:00Z")), "2026-02-09");
  assert.equal(monitorSince("all", new Date("2026-03-10T04:00:00Z")), null);
});

test("接口层：未知域名 404；非法 range / page / 下钻值 400，不静默吞掉", async () => {
  const Fastify = (await import("fastify")).default;
  const { registerSite } = await import("../apps/api/src/routes/site.ts");
  const app = Fastify();
  registerSite(app);
  after(() => app.close());
  const get = (url: string) => app.inject({ method: "GET", url });

  const missing = await get("/api/site/monitors/petrochemical/overview");
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().code, "not_found");

  for (const [url, what] of [
    ["/api/site/monitors/ransomware/overview?range=1y", "range"],
    ["/api/site/monitors/ransomware/overview?page=0", "page"],
    ["/api/site/monitors/ransomware/overview?page=abc", "page"],
    ["/api/site/monitors/ransomware/overview?dim=不存在的维度", "dim"],
    ["/api/site/monitors/ransomware/overview?country=USA", "country"],
    // ZZ（未知）与 EU（机构）能过「两位大写」的形状检查，却不是 ISO 3166-1 国家码，地图上画不出来。
    ["/api/site/monitors/ransomware/overview?country=ZZ", "country"],
    ["/api/site/monitors/ransomware/overview?country=EU", "country"],
    ["/api/site/monitors/ransomware/overview?country=uk", "country"],
    ["/api/site/monitors/ransomware/overview?page=51", "page"],
    [`/api/site/monitors/ransomware/overview?kw=${encodeURIComponent("反".repeat(41))}`, "kw"],
    ["/api/site/monitors/ransomware/overview?entity=lockbit%20and%20co", "entity"],
  ] as const) {
    const res = await get(url);
    assert.equal(res.statusCode, 400, `${what}: ${url}`);
    assert.equal(res.json().code, "invalid_request");
  }

  // 合法的下钻（中文维度名也认）：200，且回给界面的是归一后的条件。
  const ok = await get("/api/site/monitors/ransomware/overview?range=all&dim=%E5%8B%92%E7%B4%A2%E4%BA%8B%E4%BB%B6&country=us&page=1");
  assert.equal(ok.statusCode, 200, ok.body);
  const body = ok.json();
  assert.equal(body.filters.dim, "勒索事件", "中文维度名归一成键再回中文名");
  assert.equal(body.filters.country, "US");
  assert.deepEqual(body.dimensions.map((d: { type: string }) => d.type), ["incident", "exploitation", "actor", "leak", "advisory"]);
  assert.equal(ok.headers["cache-control"], "public, max-age=60, s-maxage=60");

  // 边界之内照常：40 字的关键词、第 50 页都不是坏请求。
  const longKw = await get(`/api/site/monitors/ransomware/overview?kw=${encodeURIComponent("反".repeat(40))}`);
  assert.equal(longKw.statusCode, 200, longKw.body);
  const lastPage = await get("/api/site/monitors/ransomware/overview?page=50");
  assert.equal(lastPage.statusCode, 200);
});
