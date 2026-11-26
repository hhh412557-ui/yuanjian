// 主体进展页（PRD §5.3）：真实 SSR 下的分类榜、主体页、合并主体的 308、未知主体的 404，
// 以及卡片上的主体芯片真的渲染成可点的链接。
//
// 会先坏的几处：
// - 榜单的类型 Tab 拼错地址（筛完落在一个不存在的类型上），或者换筛选后停在旧页码；
// - 主体页把已并走的旧地址渲染成一个空页，而不是跳到目标；
// - 卡片上的主体芯片被整卡链接盖住：看着能点，点下去却换了页面；
// - 未知主体返回 500 而不是 404，非法参数白屏而不是 400。
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import type { EntityBoardResponse, EntityDetailResponse, FeedItemSummary } from "@yuanjian/contracts/site";
import { startWebServer, type WebServer } from "./web-server.ts";
import { boardViewOf, entityBoardHref, entityHref, toggleDim } from "../app/features/entities/params.ts";

// ── 纯逻辑 ──────────────────────────────────────────────────────────────────────

const clean = { type: null, topic: null, range: "30d" as const, page: 1 };

test("榜单地址：换类型或时间窗都回到第 1 页，翻页才带页码", () => {
  assert.equal(entityBoardHref(clean), "/entities?range=30d");
  assert.equal(entityBoardHref({ ...clean, page: 3 }, { type: "threat_actor" }), "/entities?type=threat_actor&range=30d");
  assert.equal(entityBoardHref({ ...clean, type: "company", page: 2 }, { range: "7d" }), "/entities?type=company&range=7d");
  assert.equal(entityBoardHref({ ...clean, type: "company" }, { page: 2 }), "/entities?type=company&range=30d&page=2");
  // 从主题页或外部链接带进来的主题筛选原样保留。
  assert.equal(entityBoardHref({ ...clean, topic: "ransomware-intelligence" }, { type: "threat_actor" }), "/entities?type=threat_actor&topic=ransomware-intelligence&range=30d");
});

test("主体页地址：维度是落库的键，再点一次同一个维度就取消", () => {
  assert.equal(entityHref("lockbit", { dim: null, page: 1 }), "/entities/lockbit");
  assert.equal(entityHref("lockbit", { dim: null, page: 1 }, toggleDim({ dim: null, page: 1 }, "incident")), "/entities/lockbit?dim=incident");
  assert.equal(entityHref("lockbit", { dim: "incident", page: 3 }, toggleDim({ dim: "incident", page: 3 }, "incident")), "/entities/lockbit");
  // 翻页保留维度，换维度回到第 1 页。
  assert.equal(entityHref("lockbit", { dim: "incident", page: 1 }, { page: 2 }), "/entities/lockbit?dim=incident&page=2");
  // 中文主体 slug 编码后仍能解回原样。
  assert.equal(new URL(entityHref("某机构", { dim: null, page: 1 }), "http://local").pathname, "/entities/%E6%9F%90%E6%9C%BA%E6%9E%84");
  assert.deepEqual(boardViewOf({ type: "agency", topic: { slug: "customs-compliance", name: "关税与合规" }, range: "90d", page: 2 }), {
    type: "agency", topic: "customs-compliance", range: "90d", page: 2,
  });
});

// ── 真实 SSR ────────────────────────────────────────────────────────────────────

const at = "2026-11-24T02:00:00.000Z";
const item: FeedItemSummary = {
  id: "entity-fixture", title: "某医院遭 LockBit 攻击", summary: "固定摘要", reason: null, source: { name: "Fixture" },
  publishedAt: at, timelineAt: at, category: null, tags: [], score: 88, selected: true, channel: "news", x: null, cover: null,
  entities: [
    { slug: "lockbit", name: "LockBit", type: "threat_actor" },
    { slug: "akira", name: "Akira", type: "threat_actor" },
  ],
};

function board(search: URLSearchParams): EntityBoardResponse {
  const type = search.get("type");
  const range = (search.get("range") ?? "30d") as EntityBoardResponse["range"];
  const page = Number(search.get("page") ?? 1);
  const entries = [
    {
      slug: "lockbit", name: "LockBit", type: "threat_actor" as const, count: 7,
      latestTitle: "LockBit 新增受害者", latestAt: at,
      dimensions: [{ key: "incident", label: "勒索事件", count: 5 }, { key: "leak", label: "数据泄露", count: 2 }],
    },
    {
      slug: "openai", name: "OpenAI", type: "company" as const, count: 3,
      latestTitle: "OpenAI 发布新模型", latestAt: at,
      dimensions: [{ key: "ai-models", label: "模型", count: 3 }],
    },
  ].filter((entry) => !type || entry.type === type);
  // `range=all` 用一个很大的总数：验证分页器不会画到第 51 页（接口在第 51 页回 400）。
  const total = range === "all" ? 1000 : entries.length;
  return {
    type: (type as EntityBoardResponse["type"]) ?? null,
    topic: search.get("topic") ? { slug: search.get("topic")!, name: "勒索情报" } : null,
    range,
    entries,
    total,
    page,
    pageCount: Math.max(1, Math.min(50, Math.ceil(total / 20))),
    pageSize: 20,
  };
}

const detail: EntityDetailResponse = {
  slug: "lockbit", name: "LockBit", type: "threat_actor",
  aliases: ["LockBit 旧", "lockbit-old"], description: "以双重勒索著称的勒索软件家族。",
  totals: { count: 7, firstAt: "2026-01-15T03:00:00.000Z", lastAt: at },
  dimensions: [
    { type: "incident", label: "勒索事件", count: 5, share: 0.714 },
    { type: "leak", label: "数据泄露", count: 2, share: 0.286 },
  ],
  filters: { dim: null },
  items: [item],
  related: [{ slug: "akira", name: "Akira", type: "threat_actor", count: 2 }],
  page: 1,
  pageCount: 1,
  pageSize: 20,
};

const api: Server = createServer((req, res) => {
  const url = new URL(req.url!, "http://local");
  const path = url.pathname;
  res.setHeader("Content-Type", "application/json");
  if (path === "/api/site/meta") return res.end(JSON.stringify({ changelogVersion: "fixture" }));
  if (path === "/api/site/mcp-profile") {
    res.statusCode = 401;
    return res.end(JSON.stringify({ code: "unauthorized" }));
  }
  if (path === "/api/site/entities") {
    // 与真接口同一套边界：六类之外的 type、时间窗与页码都是坏请求。
    const type = url.searchParams.get("type");
    if (type && !["company", "agency", "threat_actor", "product_material", "industry_sector", "regulation_cve"].includes(type)) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ code: "invalid_request" }));
    }
    const range = url.searchParams.get("range");
    if (range && !["7d", "30d", "90d", "all"].includes(range)) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ code: "invalid_request" }));
    }
    return res.end(JSON.stringify(board(url.searchParams)));
  }
  const one = path.match(/^\/api\/site\/entities\/([^/]+)$/);
  if (one) {
    const slug = decodeURIComponent(one[1]!);
    if (slug === "lockbit-old") {
      res.statusCode = 308;
      res.setHeader("Location", "/api/site/entities/lockbit");
      return res.end(JSON.stringify({ mergedInto: "lockbit" }));
    }
    if (slug === "nobody") {
      res.statusCode = 404;
      return res.end(JSON.stringify({ code: "not_found" }));
    }
    const dim = url.searchParams.get("dim");
    if (dim && !["incident", "leak"].includes(dim)) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ code: "invalid_request" }));
    }
    return res.end(JSON.stringify({ ...detail, filters: { dim } }));
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ code: "not_found" }));
});

let web: WebServer;
before(async () => {
  web = await startWebServer(api);
});
after(() => web.stop());

test("主体进展榜 SSR：行、类型 Tab 与时间窗都在首屏 HTML 里", async () => {
  const response = await fetch(`${web.origin}/entities`);
  assert.equal(response.status, 200, web.logs());
  const html = await response.text();
  const $ = cheerio.load(html);
  assert.match($("h1").first().text(), /主体进展/);
  // 每一行：主体名、类型、动态数、最新一条进展与关联维度。
  assert.match($("body").text(), /LockBit/);
  assert.match($("body").text(), /OpenAI/);
  assert.match($("body").text(), /最新进展/);
  assert.match($("body").text(), /勒索事件/);
  assert.match($("body").text(), /数据泄露/);
  // 点主体进它的进展页。
  assert.ok($('a[href="/entities/lockbit"]').length >= 1, "主体名要能点进进展页");
  // 六类主体 + 全部，都拼成带时间窗的地址。
  for (const type of ["company", "agency", "threat_actor", "product_material", "industry_sector", "regulation_cve"]) {
    assert.equal($(`a[href="/entities?type=${type}&range=30d"]`).length, 1, `缺少类型 Tab ${type}`);
  }
  for (const range of ["7d", "30d", "90d", "all"]) {
    // 「全部类型」这一枚与当前时间窗指向同一个地址，所以只要求至少出现一次。
    assert.ok($(`a[href="/entities?range=${range}"]`).length >= 1, `缺少时间窗 ${range}`);
  }
  // 侧栏有入口。
  assert.ok($('a[href="/entities"]').length >= 1);
});

test("主体页 SSR：画像、维度筛选、进展时间轴与关联主体下钻都在", async () => {
  const response = await fetch(`${web.origin}/entities/lockbit`);
  assert.equal(response.status, 200, web.logs());
  const html = await response.text();
  const $ = cheerio.load(html);
  assert.match($("h1").first().text(), /LockBit/);
  assert.match($("body").text(), /又称：LockBit 旧、lockbit-old/);
  assert.match($("body").text(), /7 条动态/);
  // 维度分布可点成筛选；再点一次取消（当前是「全部」，所以每个维度都指向自己）。
  assert.equal($('a[href="/entities/lockbit?dim=incident"]').length, 1);
  assert.equal($('a[href="/entities/lockbit?dim=leak"]').length, 1);
  // 时间轴复用信息流卡片，卡片上的主体芯片也是链接（不被整卡链接盖住的那一层）。
  assert.match($("body").text(), /某医院遭 LockBit 攻击/);
  assert.equal($('a[href="/entities/akira"]').length, 2, "卡片芯片与关联主体都应指向 Akira");
  // 卡片芯片那一行带 z-10。
  assert.ok($(".relative.z-10 a[href=\"/entities/lockbit\"]").length >= 1, "芯片要压在整卡链接之上");
});

test("分页器封顶在接口上限：不画点开必 400 的第 51 页", async () => {
  const response = await fetch(`${web.origin}/entities?range=all`);
  assert.equal(response.status, 200, web.logs());
  const $ = cheerio.load(await response.text());
  assert.equal($('a[href*="page=51"]').length, 0, "第 51 页点开必然 400，不该出现");
  assert.ok($('a[href="/entities?range=all&page=50"]').length >= 1, "第 50 页仍可到达");
});

test("已并走的主体 308 到目标；未知主体 404；非法参数 400，都不白屏", async () => {
  const merged = await fetch(`${web.origin}/entities/lockbit-old`, { redirect: "manual" });
  assert.equal(merged.status, 308, web.logs());
  assert.equal(merged.headers.get("location"), "/entities/lockbit");

  const missing = await fetch(`${web.origin}/entities/nobody`);
  assert.equal(missing.status, 404, web.logs());
  assert.match(await missing.text(), /这里没有内容/);

  const bad = await fetch(`${web.origin}/entities/lockbit?dim=bogus`);
  assert.equal(bad.status, 400, web.logs());
  assert.match(await bad.text(), /这个筛选条件读不出来/);

  const badType = await fetch(`${web.origin}/entities?type=threat-actors`);
  assert.equal(badType.status, 400, web.logs());
  assert.match(await badType.text(), /这个筛选条件读不出来/);
});
