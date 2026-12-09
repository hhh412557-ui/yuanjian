// v1 列表（MCP/公开 API 的读取层）的两条成品规则：
//   1) 一条事件只出一条——同一 fact_id 的多篇报道取分最高、最新的那篇作代表；
//   2) 无关键词的列表里，单源同日批量常规漏洞有限额，超出的折叠并如实回报条数。
// 实测缺陷：7 天威胁情报 30 条里有 5 组同事件重复发帖未聚簇；漏洞与风险 30 条里 28 条是微软
// MSRC 的批量 Chromium/Edge CVE。夹具按那种形状造，每个用例用自己的分类，互不干扰。
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@yuanjian/backend/db";
import { v1Items, type V1ItemsQuery } from "@yuanjian/backend/publication/v1";

const T = `evt-${tag()}`;
const MSRC = `${T}-msrc`;
const OTHER = `${T}-cnvd`;
// Beijing 2026-12-05 20:00.
const now = new Date("2026-12-05T12:00:00Z");
const HOUR = 3600_000;
const mine = (ids: string[]) => ids.filter((id) => id.startsWith(`${T}-`));

after(closeDb);
before(async () => {
  for (const id of [T, MSRC, OTHER]) await sql`INSERT INTO sources (id, name, kind, tier) VALUES (${id}, ${id}, 'rss', 'T2')`;
});

interface Fixture {
  factId?: number | null;
  source?: string;
  category?: string;
  score?: number;
  ageHours?: number;
  title?: string;
}

async function add(suffix: string, options: Fixture = {}) {
  const { factId = null, source = T, category = "vulnerability", score = 50, ageHours = 1, title = suffix } = options;
  const id = `${T}-${suffix}`;
  const at = new Date(+now - ageHours * HOUR);
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${id}, ${source}, ${id}, ${`https://example.test/${id}`}, ${title}, ${at}, ${at})`;
  await sql`INSERT INTO publications (article_id, title, source_id, channel, category, tags, url, discovered_at, timeline_at, sort_at,
    selected, eligible, visibility, visible_after, score, fact_id, search_text)
    VALUES (${id}, ${title}, ${source}, 'news', ${category}, '{}', ${`https://example.test/${id}`},
      ${at}, ${at}, ${at}, false, true, 'public', ${at}, ${score}, ${factId}, ${title.toLowerCase()})`;
  return id;
}

const query = (over: Partial<V1ItemsQuery> = {}): V1ItemsQuery => ({
  mode: "all", window: "7d", by: "timeline",
  categories: null, q: null, limit: 30, cursor: null, eventLevel: true, ...over,
});

test("同一 fact_id 的多篇报道只出一条，取分最高的那篇作代表", async () => {
  const [fact] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, title) VALUES (${`fact-${T}-dedupe`}, '事件') RETURNING id`;
  const category = "threat-intel";
  const profile = await add("dedupe-profile", { category, factId: Number(fact!.id), score: 40, ageHours: 2 });
  const official = await add("dedupe-official", { category, factId: Number(fact!.id), score: 92, ageHours: 1 });
  const standalone = await add("dedupe-standalone", { category, score: 70, ageHours: 3 });

  const page = await v1Items(query({ categories: [category] }), now);
  const ids = mine(page.items.map((item) => item.id));
  assert.deepEqual(ids, [official, standalone], "事件只出代表这一条，其后是无 fact_id 的独立条目");
  assert.ok(!ids.includes(profile), "同一事件的其他报道被折叠");
});

test("JSON 接口不打开事件级视图时仍逐条列出同一事实的每篇报道", async () => {
  const page = await v1Items(query({ categories: ["threat-intel"], eventLevel: false }), now);
  const ids = mine(page.items.map((item) => item.id));
  assert.ok(ids.includes(`${T}-dedupe-profile`) && ids.includes(`${T}-dedupe-official`), "公开 API 与同步的既有口径不变");
});

test("翻页不会把同一事件的另一篇报道当成新条目再发一次", async () => {
  const [fact] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, title) VALUES (${`fact-${T}-page`}, '翻页事件') RETURNING id`;
  const category = "research";
  const older = await add("page-older", { category, factId: Number(fact!.id), score: 30, ageHours: 20 });
  const newer = await add("page-newer", { category, factId: Number(fact!.id), score: 88, ageHours: 19 });
  const following = await add("page-following", { category, score: 65, ageHours: 21 });

  const first = await v1Items(query({ categories: [category], limit: 1 }), now);
  assert.deepEqual(mine(first.items.map((item) => item.id)), [newer]);
  assert.ok(first.page.hasMore && first.page.nextCursor);
  const second = await v1Items(query({ categories: [category], limit: 1, cursor: first.page.nextCursor }), now);
  assert.deepEqual(mine(second.items.map((item) => item.id)), [following], "第二页是下一条独立条目，不是同一事件的另一篇报道");
  assert.ok(!mine(second.items.map((item) => item.id)).includes(older));
});

test("单源同日批量常规漏洞占不满一页，超出部分折叠并回报条数", async () => {
  const category = "vulnerability";
  const batch: string[] = [];
  for (let index = 0; index < 12; index++) {
    batch.push(await add(`batch-${index}`, { category, source: MSRC, score: 55 + index, ageHours: index / 2 }));
  }
  const exploited = await add("batch-exploited", { category, source: MSRC, score: 10, ageHours: 0.2, title: "CVE-2026-9999 已被在野利用，Chromium 紧急修复" });
  const otherSource = await add("batch-other", { category, source: OTHER, score: 60, ageHours: 4 });
  const otherDay = await add("batch-day", { category, source: MSRC, score: 50, ageHours: 26 });

  const page = await v1Items(query({ categories: [category] }), now);
  const ids = mine(page.items.map((item) => item.id));
  // 这一组保留 6 条：1 条在野利用 + 5 条高分批量条目。
  assert.equal(ids.filter((id) => batch.includes(id)).length, 5, "批量条目只剩 5 条，给在野利用的那条腾出名额");
  assert.equal(ids.filter((id) => batch.includes(id) || id === exploited).length, 6, "同一来源同一天最多 6 条");
  assert.ok(ids.includes(exploited), "在野利用的条目一定保留");
  assert.ok(ids.includes(otherSource), "其他来源不受限额");
  assert.ok(ids.includes(otherDay), "同一来源的别的日期不受限额");
  assert.deepEqual(page.page.folded, [{ kind: "routine-batch", count: 7 }], "13 条里折叠 7 条");
});

test("带关键词的搜索不做批量限额", async () => {
  const page = await v1Items(query({ categories: ["vulnerability"], q: "Chromium 紧急修复" }), now);
  assert.ok(mine(page.items.map((item) => item.id)).includes(`${T}-batch-exploited`));
  assert.equal(page.page.folded, undefined, "关键词搜索不为限额折叠条目");
});
