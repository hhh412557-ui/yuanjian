// 行业监控看板（PRD §4.4）：地址状态的拼装、稀疏量化样本的降级、离线地图的编码匹配，
// 以及真实 SSR 下的看板页、主题页双 Tab 与 404/400。
// Failure modes fixed before changing the board:
// - switching any filter keeps the old page number (an empty page 3 that looks like "只剩这么点");
// - a missing metric sample drawn as a zero (a fake "nobody was extorted that day");
// - the map painting a code that is not a real country, or a country with no geometry disappearing silently;
// - unknown monitor keys returning 500 instead of 404, or bad query params crashing the page instead of 400.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import type { FeedItemSummary, MonitorOverviewResponse, TopicPage } from "@yuanjian/contracts/site";
import { startWebServer, type WebServer } from "./web-server.ts";
import { hasFilters, monitorHref, toggle, viewOf, type MonitorView } from "../app/features/monitor/params.ts";
import { daySeries, formatMetric, metricReady, peakOf } from "../app/features/monitor/trend.ts";
import { countryName, countryShape, shadeLevel } from "../app/features/monitor/geo.ts";

// ── 纯逻辑 ──────────────────────────────────────────────────────────────────────

const clean: MonitorView = { range: "30d", dim: null, country: null, kw: null, entity: null, page: 1 };

test("地址里的筛选按固定顺序拼装，选一个筛选就回到第 1 页", () => {
  const scoped: MonitorView = { ...clean, dim: "tariff", page: 3 };
  assert.equal(monitorHref("customs", scoped), "/monitors/customs?range=30d&dim=tariff");
  assert.equal(monitorHref("customs", scoped, { country: "US" }), "/monitors/customs?range=30d&dim=tariff&country=US");
  // 翻页才带页码，其余筛选一律回到第 1 页。
  assert.equal(monitorHref("customs", scoped, { page: 2 }), "/monitors/customs?range=30d&dim=tariff&page=2");
  assert.equal(monitorHref("customs", clean), "/monitors/customs?range=30d");
  // 中文关键词按标准编码，解回来还是原词。
  const href = monitorHref("customs", clean, { kw: "反倾销" });
  assert.ok(href.includes("kw=%E5%8F%8D%E5%80%BE%E9%94%80"), href);
  assert.equal(new URL(href, "http://local").searchParams.get("kw"), "反倾销");
});

test("再点一次已生效的筛选就取消它", () => {
  const scoped: MonitorView = { ...clean, country: "US" };
  assert.deepEqual(toggle(scoped, "country", "US"), { country: null });
  assert.deepEqual(toggle(scoped, "country", "SG"), { country: "SG" });
  assert.equal(hasFilters(scoped), true);
  assert.equal(hasFilters(clean), false);
});

test("接口回来的中文维度名换成可点的键，认不出来的当作没筛", () => {
  const dimensions = [
    { type: "tariff", label: "税率调整", count: 3, share: 0.5 },
    { type: "remedy", label: "贸易救济", count: 3, share: 0.5 },
  ];
  const data = { range: "7d" as const, page: 2, dimensions, filters: { dim: "贸易救济", country: "US", kw: null, entity: null } };
  assert.deepEqual(viewOf(data), { range: "7d", dim: "remedy", country: "US", kw: null, entity: null, page: 2 });
  assert.equal(viewOf({ ...data, filters: { ...data.filters, dim: "已下线的维度" } }).dim, null);
});

test("趋势按北京日补齐空缺：没事件是 0，没数值是 null", () => {
  const trend = [
    { day: "2026-11-20", count: 3, metrics: { ransomAmountUsd: 1_000_000 }, metricSampleCount: 1 },
    { day: "2026-11-23", count: 2, metrics: { ransomAmountUsd: null }, metricSampleCount: 0 },
  ];
  const days = daySeries(trend, "ransomAmountUsd");
  assert.deepEqual(days.map((day) => day.day), ["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23"]);
  assert.deepEqual(days.map((day) => day.count), [3, 0, 0, 2]);
  // 中间那两天没有样本：值是 null（曲线断开），不是 0（一条假的"没人被勒索"）。
  assert.deepEqual(days.map((day) => day.value), [1_000_000, null, null, null]);
  assert.deepEqual(days.map((day) => day.samples), [1, 0, 0, 0]);
  assert.equal(peakOf(days, "value"), 1_000_000);
  assert.equal(peakOf(days, "count"), 3);
  assert.deepEqual(daySeries([], "ransomAmountUsd"), []);
  // 只画一条时不变形：单日也有一个点。
  assert.equal(daySeries([{ day: "2026-11-20", count: 1, metrics: {}, metricSampleCount: 0 }], null).length, 1);
});

test("量化样本不足 3 条时默认不画指标曲线", () => {
  assert.equal(metricReady(0), false);
  assert.equal(metricReady(2), false);
  assert.equal(metricReady(3), true);
  assert.equal(formatMetric(null, "USD"), "—");
  assert.equal(formatMetric(2_500_000, "USD"), "250 万美元");
  assert.equal(formatMetric(120_000_000, "USD"), "1.2 亿美元");
  assert.equal(formatMetric(12.5, "%"), "12.5%");
});

test("地图只画真国家：有面的、只有点的、没有几何的分开", () => {
  assert.equal(countryShape("US"), "area");
  assert.equal(countryShape("sg"), "mark");
  assert.equal(countryShape("ZZ"), "none");
  assert.equal(countryName("US"), "美国");
  assert.equal(countryName("HK"), "中国香港");
  assert.equal(countryName("TW"), "中国台湾");
  assert.equal(countryName("US", "en"), "United States");
  // 分级着色：0 条不着色，最多条的国家到最深一档，1 条也不会掉到 0。
  assert.equal(shadeLevel(0, 100), 0);
  assert.equal(shadeLevel(1, 1), 5);
  assert.equal(shadeLevel(1, 100), 1);
  assert.equal(shadeLevel(100, 100), 5);
});

// ── 真实 SSR ────────────────────────────────────────────────────────────────────

const at = "2026-11-24T02:00:00.000Z";
const item: FeedItemSummary = {
  id: "monitor-fixture", title: "某医院遭勒索软件攻击", summary: "固定摘要", reason: null, source: { name: "Fixture" },
  publishedAt: at, timelineAt: at, category: null, tags: [], score: 88, selected: true, channel: "news", x: null, cover: null,
  domainScore: { profile: "ransomware-monitor", score: 88, axes: { severity: 9 } },
};

function overview(key: "ransomware" | "customs", search: URLSearchParams): MonitorOverviewResponse {
  const ransomware = key === "ransomware";
  const dim = search.get("dim");
  const country = search.get("country");
  const page = Number(search.get("page") ?? 1);
  const range = (search.get("range") ?? "30d") as MonitorOverviewResponse["range"];
  return {
    key,
    name: ransomware ? "勒索威胁监控" : "关税与合规监控",
    topic: ransomware ? { slug: "ransomware-intelligence", name: "勒索情报" } : { slug: "customs-compliance", name: "关税与合规" },
    range,
    filters: {
      dim: dim ? (ransomware ? (dim === "incident" ? "勒索事件" : null) : dim === "tariff" ? "税率调整" : null) : null,
      country: country ? country.toUpperCase() : null,
      kw: search.get("kw"),
      entity: search.get("entity"),
    },
    metrics: [ransomware ? { key: "ransomAmountUsd", label: "赎金金额", unit: "USD" } : { key: "tariffRatePct", label: "税率", unit: "%" }],
    totals: { events: country ? 3 : 12, windowEvents: 20, metricSamples: 2, firstDay: "2026-11-20", lastDay: "2026-11-25" },
    dimensions: (ransomware
      ? [["incident", "勒索事件", 7], ["exploitation", "漏洞利用", 5], ["actor", "组织动向", 4], ["leak", "数据泄露", 3], ["advisory", "预警处置", 1]]
      : [["tariff", "税率调整", 6], ["remedy", "贸易救济", 5], ["control_list", "管制清单", 4], ["procedure", "通关程序", 3], ["origin", "原产地与协定", 1], ["policy", "政策法规", 1]]
    ).map(([type, label, count]) => ({ type: type as string, label: label as string, count: count as number, share: (count as number) / 20 })),
    trend: [
      { day: "2026-11-20", count: 3, metrics: { [ransomware ? "ransomAmountUsd" : "tariffRatePct"]: 1_000_000 }, metricSampleCount: 1 },
      { day: "2026-11-25", count: 4, metrics: { [ransomware ? "ransomAmountUsd" : "tariffRatePct"]: null }, metricSampleCount: 0 },
    ],
    countries: country ? [{ code: country.toUpperCase(), count: 3 }] : [{ code: "US", count: 7 }, { code: "SG", count: 3 }, { code: "HK", count: 1 }],
    keywords: [{ keyword: "LockBit", count: 5 }, { keyword: "VPN", count: 2 }],
    topEntities: [{ slug: "lockbit", name: "LockBit", type: "threat_actor", count: 5 }],
    items: page === 2 ? [] : [item],
    page,
    pageCount: 3,
    pageSize: 20,
  };
}

const pool = (slug: string): TopicPage => ({
  topic: { slug, name: slug === "ransomware-intelligence" ? "勒索情报" : "大模型", group: "genre", definition: "固定定义", brand: null, total: 1, recent: 1, indexable: true, latest: null, groupName: "领域", poolTotal: 1 },
  modules: {},
  items: [item],
  page: 1,
  pageCount: 1,
  pageSize: 20,
});

const calls: string[] = [];
const api: Server = createServer((req, res) => {
  const url = new URL(req.url!, "http://local");
  const path = url.pathname;
  res.setHeader("Content-Type", "application/json");
  if (path === "/api/site/meta") return res.end(JSON.stringify({ changelogVersion: "fixture" }));
  if (path === "/api/site/mcp-profile") {
    res.statusCode = 401;
    return res.end(JSON.stringify({ code: "unauthorized" }));
  }
  calls.push(req.url!);
  const monitor = path.match(/^\/api\/site\/monitors\/([^/]+)\/overview$/);
  if (monitor) {
    const key = monitor[1]!;
    if (key !== "ransomware" && key !== "customs") {
      res.statusCode = 404;
      return res.end(JSON.stringify({ code: "not_found" }));
    }
    // 与真接口同一套边界：维度白名单、国家码、页码。
    const dim = url.searchParams.get("dim");
    const allowed = key === "ransomware" ? ["incident", "exploitation", "actor", "leak", "advisory"] : ["tariff", "remedy", "control_list", "procedure", "origin", "policy"];
    if (dim && !allowed.includes(dim)) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ code: "invalid_request" }));
    }
    return res.end(JSON.stringify(overview(key, url.searchParams)));
  }
  const topic = path.match(/^\/api\/site\/topics\/([^/]+)$/);
  if (topic) return res.end(JSON.stringify(pool(topic[1]!)));
  res.statusCode = 404;
  res.end(JSON.stringify({ code: "not_found" }));
});

let web: WebServer;
before(async () => {
  web = await startWebServer(api);
});
after(() => web.stop());

test("看板页 SSR：四块图、口径声明与明细都在首屏 HTML 里", async () => {
  const response = await fetch(`${web.origin}/monitors/ransomware`);
  assert.equal(response.status, 200, web.logs());
  const html = await response.text();
  const $ = cheerio.load(html);
  assert.match($("h1").first().text(), /勒索威胁监控/);
  // 口径声明：样本数与"留空不推算"必须写在页面上。
  assert.match($("body").text(), /基于已抽取公开披露样本（共\s*20\s*条）/);
  assert.match($("body").text(), /原文未披露字段留空不推算/);
  // 维度卡：白名单里五个都在。
  for (const label of ["勒索事件", "漏洞利用", "组织动向", "数据泄露", "预警处置"]) assert.ok($("body").text().includes(label), `缺少维度卡 ${label}`);
  // 地图：真画出了路径，且美国有面、新加坡用点。
  assert.ok($('path[data-country="US"]').length === 1, "地图少了美国");
  assert.ok($('g[data-country="SG"]').length === 1, "新加坡应当画成圆点");
  // 排行与关键词、主体芯片。
  assert.match($("body").text(), /美国/);
  assert.ok($('a[href*="kw=LockBit"]').length >= 1, "关键词应当可点筛选");
  assert.ok($('a[href*="entity=lockbit"]').length >= 1, "主体芯片应当可点筛选");
  // 不加载任何外部脚本：地图与曲线都是内置的。
  assert.ok(!/<script[^>]+src="https?:\/\//.test(html), "看板页加载了外部脚本");
  // 明细复用信息流卡片。
  assert.match($("body").text(), /某医院遭勒索软件攻击/);
});

test("看板页 SSR：筛选参数透传接口，页面上留下生效胶囊", async () => {
  calls.length = 0;
  const response = await fetch(`${web.origin}/monitors/customs?range=7d&dim=tariff&country=US&page=2`);
  assert.equal(response.status, 200, web.logs());
  const asked = calls.find((call) => call.startsWith("/api/site/monitors/customs/overview"));
  assert.ok(asked, "没有向上游请求关税看板");
  const query = new URL(asked!, "http://local").searchParams;
  assert.deepEqual([query.get("range"), query.get("dim"), query.get("country"), query.get("page")], ["7d", "tariff", "US", "2"]);
  const html = await response.text();
  const $ = cheerio.load(html);
  // 生效中的筛选：两个胶囊都能点掉，还有一个"清除筛选"。
  assert.ok($('a[href="/monitors/customs?range=7d&country=US"]').length >= 1, "缺少取消维度筛选的链接");
  assert.ok($('a[href="/monitors/customs?range=7d&dim=tariff"]').length >= 1, "缺少取消国家筛选的链接");
  assert.match($("body").text(), /清除筛选/);
  // 第 2 页没有条目时是空态，不是布局塌掉。
  assert.match($("body").text(), /这个条件下还没有抽取到的条目/);
});

test("未知域名是 404，非法参数是 400，都不白屏", async () => {
  const missing = await fetch(`${web.origin}/monitors/nope`);
  assert.equal(missing.status, 404, web.logs());
  assert.match(await missing.text(), /这里没有内容/);

  const bad = await fetch(`${web.origin}/monitors/ransomware?dim=unknown-dimension`);
  assert.equal(bad.status, 400, web.logs());
  const html = await bad.text();
  assert.match(html, /这个筛选条件读不出来/);
  assert.match(html, /href="\/monitors\/ransomware"/);
});

test("主题页顶部有信息流 / 监控看板双 Tab，没有看板的主题不多这一行", async () => {
  const withBoard = await fetch(`${web.origin}/topics/ransomware-intelligence`);
  assert.equal(withBoard.status, 200, web.logs());
  const html = await withBoard.text();
  const $ = cheerio.load(html);
  assert.ok($('a[href="/monitors/ransomware"]').length >= 1, "勒索主题页缺少看板入口");
  assert.ok($('a[href="/topics/ransomware-intelligence"]').length >= 1, "缺少回到信息流的 Tab");
  assert.match($("body").text(), /监控看板/);

  const plain = await fetch(`${web.origin}/topics/ai-models`);
  assert.equal(plain.status, 200, web.logs());
  const plainHtml = await plain.text();
  assert.ok(!plainHtml.includes('href="/monitors/'), "没有监控域的主题页不该出现看板入口");
});
