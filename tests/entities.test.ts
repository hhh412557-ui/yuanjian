// 主体进展（PRD §5，Gate 4）：预设与抽取主体的归一化、别名合并、榜与进展页的读取口径，
// 以及接口的 400/404/308 边界。钉住六件事：
//   · taxonomy 的预设主体幂等同步，抽取主体按 slug 归到同一行；
//   · 撤回的条目从动态数、时间轴与关联主体里同时消失；
//   · 时间轴按事件聚簇去重：同一事实的多家报道是一个节点，同一事件的不同事实各算一个；
//   · 别名合并把引用搬到目标、写成审计，且拒绝自合并与成环；旧地址 308；
//   · 排序与维度分布能对得上（榜上点开一个主体，看到的分布就是它的分布）；
//   · 卡片挂主体是一次批量查询，不按条目逐个查（N+1）。
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql, type Db } from "@yuanjian/backend/db";
import { mergeEntityProfiles, syncArticleEntities, syncTaxonomyEntities } from "@yuanjian/backend/editorial/entity-sync";
import { entityPageCount, loadEntityBoard, loadEntityDetail } from "@yuanjian/backend/publication/entities";
import { attachEntities } from "@yuanjian/backend/publication/items";
import type { FeedItemSummary } from "@yuanjian/contracts/site";

after(closeDb);

const NOW = new Date("2026-03-10T04:00:00Z");
const P = `ent-${tag()}`;
const RANSOM_SOURCE = `${P}-rm`;
const AI_SOURCE = `${P}-ai`;

interface Row {
  suffix: string;
  title: string;
  /** 条目的时间（UTC ISO）。 */
  at: string;
  /** 监控抽取的事件日。 */
  day?: string;
  dimension?: string;
  entities?: Array<{ name: string; type: string; slug: string }>;
  /** 分析给出的 taxonomy 实体 id。 */
  subjects?: string[];
  category?: string | null;
  tags?: string[];
  visibility?: string;
  /** 事实与事件的键：同一 fact 的多篇报道折叠成一个进展节点。 */
  fact?: string;
  story?: string;
  /** 走 AI 源（于是不属于勒索主题）。 */
  ai?: boolean;
}

const ROWS: Row[] = [
  {
    suffix: "a1", title: "LockBit 攻击某医院", at: "2026-03-09T02:00:00Z", day: "2026-03-09", dimension: "incident",
    entities: [{ name: "LockBit", type: "threat_actor", slug: "lockbit" }, { name: "某医院", type: "company", slug: "hospital" }],
    fact: "f1", story: "s1",
  },
  {
    suffix: "a2", title: "另一家媒体：LockBit 攻击某医院", at: "2026-03-09T06:00:00Z", day: "2026-03-09", dimension: "incident",
    entities: [{ name: "LockBit", type: "threat_actor", slug: "lockbit" }, { name: "Akira", type: "threat_actor", slug: "akira" }],
    fact: "f1", story: "s1",
  },
  {
    suffix: "a3", title: "LockBit 新增受害者", at: "2026-03-10T02:00:00Z", day: "2026-03-10", dimension: "leak",
    entities: [{ name: "LockBit", type: "threat_actor", slug: "lockbit" }, { name: "Akira", type: "threat_actor", slug: "akira" }],
    fact: "f2", story: "s1",
  },
  {
    suffix: "a4", title: "Akira 利用 VPN 漏洞入侵", at: "2026-03-08T03:00:00Z", day: "2026-03-08", dimension: "exploitation",
    entities: [{ name: "Akira", type: "threat_actor", slug: "akira" }, { name: "CVE-2026-1234", type: "regulation_cve", slug: "cve-2026-1234" }],
    fact: "f3", story: "s2",
  },
  // 撤回件：动态数、时间轴与关联主体里都不该出现。
  {
    suffix: "gone", title: "已撤回的 LockBit 报道", at: "2026-03-07T03:00:00Z", day: "2026-03-07", dimension: "incident",
    entities: [{ name: "LockBit", type: "threat_actor", slug: "lockbit" }], visibility: "withdrawn", fact: "f5", story: "s2",
  },
  // 时间窗外（7 天看不到，90 天看得到）。
  {
    suffix: "old", title: "年初的勒索事件", at: "2026-01-15T03:00:00Z", day: "2026-01-15", dimension: "incident",
    entities: [{ name: "LockBit", type: "threat_actor", slug: "lockbit" }], fact: "f4", story: "s2",
  },
  // 写法不同、实际是同一个组织：合并之前先按自己的 slug 出现。
  {
    suffix: "alias", title: "LockBit 旧写法报道", at: "2026-03-06T03:00:00Z", day: "2026-03-06", dimension: "incident",
    entities: [{ name: "LockBit 旧", type: "threat_actor", slug: "lockbit-old" }], fact: "f6", story: "s2",
  },
  // 分析主体（taxonomy）：走 AI 源，不属于勒索主题。
  { suffix: "ai1", title: "OpenAI 发布新模型", at: "2026-03-10T01:00:00Z", subjects: ["openai"], category: "ai-models", tags: [], ai: true },
  { suffix: "ai2", title: "微软与 OpenAI 扩大合作", at: "2026-03-05T01:00:00Z", subjects: ["openai", "microsoft"], category: "ai-models", tags: [], ai: true },
];

const storyIds = new Map<string, number>();
const factIds = new Map<string, number>();

async function ensureStory(key: string): Promise<number> {
  const found = storyIds.get(key);
  if (found) return found;
  const [row] = await sql<{ id: number }[]>`
    INSERT INTO stories (public_id, title) VALUES (${randomUUID()}, ${`事件 ${key}`}) RETURNING id`;
  storyIds.set(key, row!.id);
  return row!.id;
}

async function ensureFact(key: string, storyKey: string): Promise<number> {
  const found = factIds.get(key);
  if (found) return found;
  const [row] = await sql<{ id: number }[]>`
    INSERT INTO facts (public_id, story_id, title) VALUES (${`${P}-${key}`}, ${await ensureStory(storyKey)}, ${`事实 ${key}`}) RETURNING id`;
  factIds.set(key, row!.id);
  return row!.id;
}

/** 建两条信源与上面那批条目（公开投影 + 抽取结果 + 分析结果）。 */
async function seed(): Promise<void> {
  await syncTaxonomyEntities();
  await sql`INSERT INTO sources (id, name, kind, tier, tags) VALUES (${RANSOM_SOURCE}, '主体进展测试源', 'rss', 'T2', ${["勒索情报"]})
    ON CONFLICT (id) DO NOTHING`;
  await sql`INSERT INTO sources (id, name, kind, tier, tags) VALUES (${AI_SOURCE}, '主体进展对照源', 'rss', 'T2', ${[]}::text[])
    ON CONFLICT (id) DO NOTHING`;

  for (const row of ROWS) {
    const id = `${P}-${row.suffix}`;
    const at = new Date(row.at);
    const sourceId = row.ai ? AI_SOURCE : RANSOM_SOURCE;
    await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
      VALUES (${id}, ${sourceId}, ${id}, ${`https://example.org/${id}`}, ${row.title}, ${at}, ${at})`;
    await sql`INSERT INTO publications (article_id, source_id, title, url, discovered_at, timeline_at, sort_at, visible_after,
        selected, eligible, visibility, channel, tags, category, story_id, fact_id, score_profile, domain_score)
      VALUES (${id}, ${sourceId}, ${row.title}, ${`https://example.org/${id}`}, ${at}, ${at}, ${at}, ${at},
        false, true, ${row.visibility ?? "public"}, 'news', ${row.tags ?? (row.ai ? [] : ["勒索情报"])}, ${row.category ?? null},
        ${row.story ? await ensureStory(row.story) : null}, ${row.fact ? await ensureFact(row.fact, row.story!) : null},
        ${row.ai ? null : "ransomware-monitor"}, ${row.ai ? null : 70})`;
    if (row.dimension) {
      await sql`INSERT INTO monitor_facts (article_id, monitor_key, dimension_type, occurred_on, country_codes, keywords, metrics, entities,
          evidence_quotes, model, prompt_version)
        VALUES (${id}, 'ransomware', ${row.dimension}, ${row.day ?? null}::date, ${["US"]}, ${["LockBit"]},
          '{}'::jsonb, ${sql.json((row.entities ?? []) as never)}, '[]'::jsonb, 'stub', 'stub@1')`;
    }
    if (row.subjects) {
      await sql`INSERT INTO analyses (article_id, input_revision, origin, subjects, category) VALUES (${id}, 1, 'model', ${row.subjects}, ${row.category ?? null})`;
    }
    await syncArticleEntities(id);
  }
}

await seed();

test("taxonomy 的预设主体幂等同步，类型按 id 的行政归属分开", async () => {
  assert.equal(await syncTaxonomyEntities(), 0, "seed 已经同步过：再跑一次不该重复插入");
  const rows = await sql<{ slug: string; entity_type: string; source: string; aliases: string[] }[]>`
    SELECT slug, entity_type, source, aliases FROM entity_profiles
    WHERE slug IN ('openai', 'cisa', 'us-ustr', 'hugging-face') ORDER BY slug`;
  assert.deepEqual(rows.map((r) => [r.slug, r.entity_type, r.source]), [
    ["cisa", "agency", "taxonomy"], ["hugging-face", "company", "taxonomy"], ["openai", "company", "taxonomy"], ["us-ustr", "agency", "taxonomy"],
  ]);
  // 别名把 taxonomy 的 aliases 与 otherNames 都收了进来（「ChatGPT」「OpenAI Developers」）。
  const openai = rows.find((r) => r.slug === "openai")!;
  assert.ok(openai.aliases.includes("openai") && openai.aliases.includes("ChatGPT") && openai.aliases.includes("OpenAI Developers"));
});

test("抽取到的垂直主体沉淀成主体画像，分析主体归到 taxonomy 那一行", async () => {
  const rows = await sql<{ slug: string; entity_type: string; source: string }[]>`
    SELECT slug, entity_type, source FROM entity_profiles
    WHERE slug IN ('lockbit', 'hospital', 'cve-2026-1234', 'microsoft') ORDER BY slug`;
  assert.deepEqual(rows.map((r) => [r.slug, r.entity_type, r.source]), [
    ["cve-2026-1234", "regulation_cve", "extracted"],
    ["hospital", "company", "extracted"],
    ["lockbit", "threat_actor", "extracted"],
    // microsoft 同时是 taxonomy 的预设主体与这条报道的分析主体：只有一行，source 记 taxonomy。
    ["microsoft", "company", "taxonomy"],
  ]);
  const links = await sql<{ article_id: string }[]>`
    SELECT article_id FROM article_entities WHERE article_id = ${`${P}-a1`} ORDER BY entity_slug`;
  assert.equal(links.length, 2, "一条报道的监控主体都要挂上");
});

test("分类榜按时间窗统计，撤回件与已并走的主体不在榜上", async () => {
  const board = await loadEntityBoard({ range: "7d", now: NOW });
  // akira 与 lockbit 同为 3 条、最近一条也是同一天：同数同时间按 slug 定序（akira 在前）。
  assert.deepEqual(board.entries.map((e) => e.slug), ["akira", "lockbit", "openai", "hospital", "cve-2026-1234", "lockbit-old", "microsoft"]);
  assert.equal(board.total, 7);
  const lockbit = board.entries.find((e) => e.slug === "lockbit")!;
  assert.equal(lockbit.count, 3, "撤回件（gone）与时间窗外的（old）都不算");
  assert.equal(lockbit.type, "threat_actor");
  assert.equal(lockbit.latestTitle, "LockBit 新增受害者");
  assert.equal(lockbit.latestAt, "2026-03-10T02:00:00.000Z");
  // 关联维度：同一表达式既算分布也做筛选，所以卡片上的标签就是详情页的维度键。
  assert.deepEqual(lockbit.dimensions, [
    { key: "incident", label: "勒索事件", count: 2 },
    { key: "leak", label: "数据泄露", count: 1 },
  ]);
  // 没有监控抽取的主体退回网站分类（ai-models → 模型）。
  const openai = board.entries.find((e) => e.slug === "openai")!;
  assert.deepEqual(openai.dimensions, [{ key: "ai-models", label: "模型", count: 2 }]);

  const wide = await loadEntityBoard({ range: "90d", now: NOW });
  assert.equal(wide.entries[0]!.slug, "lockbit");
  assert.equal(wide.entries[0]!.count, 4, "90 天把年初那条放回来");
});

test("类型、主题与分页：认不出来的筛选由接口挡下，榜单本身只按合法值筛", async () => {
  const threats = await loadEntityBoard({ range: "7d", type: "threat_actor", now: NOW });
  assert.deepEqual(threats.entries.map((e) => e.slug), ["akira", "lockbit", "lockbit-old"]);
  assert.equal(threats.type, "threat_actor");
  const agencies = await loadEntityBoard({ range: "7d", type: "agency", now: NOW });
  assert.deepEqual(agencies.entries, [], "这批测试数据里没有出现在公开条目里的机构");

  // 主题复用主题页的归属规则：勒索主题只认勒索情报那批条目，AI 那两篇不在里面。
  const scoped = await loadEntityBoard({ range: "7d", topic: "ransomware-intelligence", now: NOW });
  assert.deepEqual(scoped.topic, { slug: "ransomware-intelligence", name: "勒索情报" });
  assert.ok(!scoped.entries.some((e) => e.slug === "openai" || e.slug === "microsoft"));

  const paged = await loadEntityBoard({ range: "7d", page: 2, now: NOW });
  assert.deepEqual([paged.page, paged.pageSize, paged.entries.length], [2, 20, 0], "页码越界是空列表，不是错误页");
});

test("主体进展时间轴按事件聚簇去重，维度筛选只收窄时间轴", async () => {
  const detail = await loadEntityDetail("lockbit", { now: NOW });
  assert.equal(detail.kind, "found");
  if (detail.kind !== "found") return;
  const data = detail.detail;
  assert.deepEqual([data.slug, data.name, data.type], ["lockbit", "LockBit", "threat_actor"]);
  assert.deepEqual(data.totals, { count: 4, firstAt: "2026-01-15T03:00:00.000Z", lastAt: "2026-03-10T02:00:00.000Z" });
  // 同一事实（f1）的两篇报道只有一个节点，代表取新的那篇；同一事件的不同事实各算一个节点。
  assert.deepEqual(data.items.map((item) => item.id), [`${P}-a3`, `${P}-a2`, `${P}-old`]);
  // 卡片自带主体链接（一次批量查询挂上）。
  assert.deepEqual(data.items[0]!.entities?.map((e) => e.slug).sort(), ["akira", "lockbit"]);
  assert.deepEqual(data.dimensions.map((d) => [d.type, d.label, d.count, d.share]), [
    ["incident", "勒索事件", 3, 0.75],
    ["leak", "数据泄露", 1, 0.25],
  ]);
  assert.deepEqual(data.related.map((e) => [e.slug, e.count]), [["akira", 2], ["hospital", 1]]);

  const leak = await loadEntityDetail("lockbit", { dim: "leak", now: NOW });
  assert.equal(leak.kind, "found");
  if (leak.kind !== "found") return;
  assert.deepEqual(leak.detail.items.map((item) => item.id), [`${P}-a3`]);
  assert.deepEqual(leak.detail.filters, { dim: "leak" });
  assert.equal(leak.detail.dimensions.length, 2, "分布条给全量，点开一个维度不会把别的清零");

  const empty = await loadEntityDetail("lockbit", { dim: "tariff", now: NOW });
  assert.equal(empty.kind, "found");
  if (empty.kind !== "found") return;
  assert.deepEqual([empty.detail.items.length, empty.detail.pageCount], [0, 1]);

  assert.equal((await loadEntityDetail("nobody", { now: NOW })).kind, "not_found");
});

test("别名合并：引用搬到目标、名字进别名、写一条审计；自合并与成环是坏请求", async () => {
  const result = await mergeEntityProfiles("lockbit-old", "lockbit", { actor: "test-merge", reason: "同一组织的旧写法" });
  assert.ok(result);
  assert.deepEqual([result.from, result.into, result.moved], ["lockbit-old", "lockbit", 1]);
  assert.ok(result.aliases.includes("lockbit-old") && result.aliases.includes("LockBit 旧"), "旧写法要能再认出来");

  // 旧地址指向目标；目标页把搬过来的条目算进时间轴。
  const merged = await loadEntityDetail("lockbit-old", { now: NOW });
  assert.deepEqual(merged, { kind: "merged", target: "lockbit" });
  const detail = await loadEntityDetail("lockbit", { now: NOW });
  assert.equal(detail.kind, "found");
  if (detail.kind === "found") assert.ok(detail.detail.items.some((item) => item.id === `${P}-alias`));

  // 榜上不再有「旧写法」这一行，它的动态数并进目标。
  const board = await loadEntityBoard({ range: "7d", now: NOW });
  assert.ok(!board.entries.some((e) => e.slug === "lockbit-old"));
  assert.equal(board.entries.find((e) => e.slug === "lockbit")!.count, 4);

  const entries = await sql<{ actor: string; action: string; reason: string | null }[]>`
    SELECT actor, action, reason FROM audit_log WHERE subject = 'entity:lockbit-old'`;
  assert.deepEqual(entries.map((r) => [r.actor, r.action, r.reason]), [["test-merge", "entity.merge", "同一组织的旧写法"]]);

  await assert.rejects(mergeEntityProfiles("lockbit", "lockbit", { actor: "test-merge" }), /itself/);
  await assert.rejects(mergeEntityProfiles("lockbit", "lockbit-old", { actor: "test-merge" }), /cycle/);
  assert.equal(await mergeEntityProfiles("lockbit", "nobody", { actor: "test-merge" }), null);
});

test("卡片挂主体是一次批量查询，不按条目逐个查", async () => {
  let queries = 0;
  const counted = new Proxy(sql, {
    apply(target, thisArg, args: unknown[]) {
      queries += 1;
      return Reflect.apply(target as unknown as (...a: unknown[]) => unknown, thisArg, args);
    },
  }) as unknown as Db;
  const items = await sql<{ id: string }[]>`SELECT DISTINCT article_id AS id FROM article_entities WHERE article_id LIKE ${`${P}-%`} LIMIT 5`;
  const cards = items.map((item) => ({ id: item.id }) as unknown as FeedItemSummary);
  const attached = await attachEntities(cards, counted);
  assert.equal(queries, 1, `${items.length} 张卡片应当只查一次`);
  assert.ok(attached.every((item) => item.entities === undefined || Array.isArray(item.entities)));
});

test("接口层：已并走的主体 308，未知主体 404，非法参数 400", async () => {
  const Fastify = (await import("fastify")).default;
  const { registerSite } = await import("../apps/api/src/routes/site.ts");
  const app = Fastify();
  registerSite(app);
  after(() => app.close());
  const get = (url: string) => app.inject({ method: "GET", url });

  const merged = await get("/api/site/entities/lockbit-old");
  assert.equal(merged.statusCode, 308);
  assert.equal(merged.headers.location, "/api/site/entities/lockbit");
  assert.equal(merged.json().mergedInto, "lockbit");

  const missing = await get("/api/site/entities/nobody");
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().code, "not_found");

  for (const url of [
    "/api/site/entities?type=threat-actors",
    "/api/site/entities?range=1y",
    "/api/site/entities?page=0",
    "/api/site/entities?page=51",
    "/api/site/entities?page=abc",
    "/api/site/entities?topic=nope",
    "/api/site/entities/lockbit?dim=不存在的维度",
    "/api/site/entities/lockbit?page=0",
  ]) {
    const res = await get(url);
    assert.equal(res.statusCode, 400, url);
    assert.equal(res.json().code, "invalid_request");
  }

  const list = await get("/api/site/entities?type=threat_actor&range=all&page=1");
  assert.equal(list.statusCode, 200, list.body);
  assert.equal(list.headers["cache-control"], "public, max-age=60, s-maxage=60");
  const body = list.json();
  assert.equal(body.type, "threat_actor");
  assert.deepEqual(body.entries.map((e: { slug: string }) => e.slug), ["lockbit", "akira"]);

  const one = await get("/api/site/entities/lockbit?dim=incident");
  assert.equal(one.statusCode, 200, one.body);
  const page = one.json();
  assert.equal(page.name, "LockBit");
  assert.equal(page.filters.dim, "incident");
  // 合并之后 alias 那篇也属于 lockbit；incident 维度里按时间倒序。
  assert.deepEqual(page.items.map((i: { id: string }) => i.id), [`${P}-a2`, `${P}-alias`, `${P}-old`]);
});

test("中文主体的 308：Location 编码成 ASCII，body 保留原始 slug", async () => {
  const id = `${P}-cn`;
  const at = new Date("2026-03-09T05:00:00Z");
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${id}, ${RANSOM_SOURCE}, ${id}, ${`https://example.org/${id}`}, '某医院遭勒索', ${at}, ${at})`;
  await sql`INSERT INTO publications (article_id, source_id, title, url, discovered_at, timeline_at, sort_at, visible_after,
      selected, eligible, visibility, channel, tags)
    VALUES (${id}, ${RANSOM_SOURCE}, '某医院遭勒索', ${`https://example.org/${id}`}, ${at}, ${at}, ${at}, ${at},
      false, true, 'public', 'news', ${["勒索情报"]})`;
  // 同一篇报道里的两个写法：合并之前各自是一行。
  await syncArticleEntities(id, {
    monitored: [
      { name: "某医院", type: "company", slug: "某医院" },
      { name: "某医院旧", type: "company", slug: "某医院旧" },
    ],
  });
  const merged = await mergeEntityProfiles("某医院旧", "某医院", { actor: "test-merge-cn" });
  assert.equal(merged?.into, "某医院");

  const Fastify = (await import("fastify")).default;
  const { registerSite } = await import("../apps/api/src/routes/site.ts");
  const app = Fastify();
  registerSite(app);
  after(() => app.close());

  const res = await app.inject({ method: "GET", url: `/api/site/entities/${encodeURIComponent("某医院旧")}` });
  assert.equal(res.statusCode, 308, res.body);
  // 头里只能是 ASCII：中文原样写进去会让 Node 抛 ERR_INVALID_CHAR（整个进程 500）。
  assert.equal(res.headers.location, `/api/site/entities/${encodeURIComponent("某医院")}`);
  assert.ok(/^[\x20-\x7E]+$/.test(String(res.headers.location)), "Location 必须是 ASCII");
  assert.equal(res.json().mergedInto, "某医院", "body 里保留原始 slug");
});

test("归并链成环或超长：合并与写入都拒绝，不把中间节点当终点", async () => {
  // 33 跳的链：超过 32 跳上限。
  const chain = Array.from({ length: 34 }, (_, i) => `${P}-c${i}`);
  for (const slug of chain) {
    await sql`INSERT INTO entity_profiles (slug, name, entity_type) VALUES (${slug}, ${slug}, 'company')`;
  }
  for (let i = 0; i < chain.length - 1; i++) {
    await sql`UPDATE entity_profiles SET merged_into = ${chain[i + 1]!} WHERE slug = ${chain[i]!}`;
  }
  await assert.rejects(mergeEntityProfiles(`${P}-c33`, `${P}-c0`, { actor: "test-chain" }), /longer than/);
  await assert.rejects(
    syncArticleEntities(`${P}-cn`, { monitored: [{ name: "C0", type: "company", slug: `${P}-c0` }] }),
    /longer than/,
    "写入也不能把链上的中间节点当终点",
  );

  // 两节点互指：环。
  const a = `${P}-loop-a`;
  const b = `${P}-loop-b`;
  await sql`INSERT INTO entity_profiles (slug, name, entity_type) VALUES (${a}, 'A', 'company'), (${b}, 'B', 'company')`;
  await sql`UPDATE entity_profiles SET merged_into = ${b} WHERE slug = ${a}`;
  await sql`UPDATE entity_profiles SET merged_into = ${a} WHERE slug = ${b}`;
  await assert.rejects(mergeEntityProfiles(a, b, { actor: "test-loop" }), /loops/);
});

test("回填脚本：空主体不算候选，游标跨页推进，dry run 只读", async () => {
  const pending = [
    { suffix: "p1", at: "2026-02-04T03:00:00Z" },
    { suffix: "p2", at: "2026-02-03T03:00:00Z" },
    { suffix: "p3", at: "2026-02-02T03:00:00Z" },
    { suffix: "p4", at: "2026-02-01T03:00:00Z" },
  ];
  for (const [index, row] of pending.entries()) {
    const id = `${P}-${row.suffix}`;
    const at = new Date(row.at);
    await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
      VALUES (${id}, ${RANSOM_SOURCE}, ${id}, ${`https://example.org/${id}`}, ${`待回填 ${row.suffix}`}, ${at}, ${at})`;
    await sql`INSERT INTO publications (article_id, source_id, title, url, discovered_at, timeline_at, sort_at, visible_after,
        selected, eligible, visibility, channel, tags)
      VALUES (${id}, ${RANSOM_SOURCE}, ${`待回填 ${row.suffix}`}, ${`https://example.org/${id}`}, ${at}, ${at}, ${at}, ${at},
        false, true, 'public', 'news', ${["勒索情报"]})`;
    // 只写抽取结果，不调用 syncArticleEntities：这正是回填的候选形状。
    await sql`INSERT INTO monitor_facts (article_id, monitor_key, dimension_type, occurred_on, country_codes, keywords, metrics, entities,
        evidence_quotes, model, prompt_version)
      VALUES (${id}, 'ransomware', 'incident', ${row.at.slice(0, 10)}::date, ${["US"]}, ${["LockBit"]}, '{}'::jsonb,
        ${sql.json([{ name: `待回填主体${index + 1}`, type: "company", slug: `${P}-pending-${index + 1}` }] as never)}, '[]'::jsonb, 'stub', 'stub@1')`;
  }
  // 抽取到了事实，但一个主体都没抽到：不是候选。若算候选，它会永远占着第一页。
  const empty = `${P}-empty`;
  const emptyAt = new Date("2026-02-05T03:00:00Z");
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${empty}, ${RANSOM_SOURCE}, ${empty}, ${`https://example.org/${empty}`}, '没有主体的报道', ${emptyAt}, ${emptyAt})`;
  await sql`INSERT INTO publications (article_id, source_id, title, url, discovered_at, timeline_at, sort_at, visible_after,
      selected, eligible, visibility, channel, tags)
    VALUES (${empty}, ${RANSOM_SOURCE}, '没有主体的报道', ${`https://example.org/${empty}`}, ${emptyAt}, ${emptyAt}, ${emptyAt}, ${emptyAt},
      false, true, 'public', 'news', ${["勒索情报"]})`;
  await sql`INSERT INTO monitor_facts (article_id, monitor_key, dimension_type, occurred_on, country_codes, keywords, metrics, entities,
      evidence_quotes, model, prompt_version)
    VALUES (${empty}, 'ransomware', 'incident', '2026-02-05'::date, ${["US"]}, ${["LockBit"]}, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, 'stub', 'stub@1')`;

  const script = path.join(import.meta.dirname, "..", "scripts", "backfill-entities.ts");
  const run = (limit: number) => execFileSync(process.execPath, [script, "--dry-run", "--limit", String(limit)], { encoding: "utf8" });

  const first = run(3);
  assert.ok(first.includes(`${P}-p1`) && first.includes(`${P}-p2`) && first.includes(`${P}-p3`), first);
  assert.ok(!first.includes(`${P}-p4`), "第一批只取 3 条");
  assert.ok(!first.includes(empty), "零主体的报道不该占候选位");

  // 游标越过第一页：第二次跑看得到第 4 条，且不会重复前三批之外的条目。
  const second = run(10);
  assert.ok(second.includes(`${P}-p4`), second);
  assert.ok(!second.includes(empty), "跨页之后仍然不该出现零主体的报道");

  // dry run 只读：候选仍然没有 article_entities 行。
  const [untouched] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM article_entities WHERE article_id LIKE ${`${P}-p%`} OR article_id = ${empty}`;
  assert.equal(untouched!.n, 0);
});

test("总页数封顶在接口上限，不再生成点开必 400 的页码", () => {
  assert.equal(entityPageCount(0), 1);
  assert.equal(entityPageCount(1), 1);
  assert.equal(entityPageCount(1000), 50);
  assert.equal(entityPageCount(1001), 50, "超过 1,000 条不再往下长");
  assert.equal(entityPageCount(99_999), 50);
});

test("回填只认最新一条分析：旧主体残留不算候选，写不出关联的不占 --limit", async () => {
  // 上一段测试留下的候选先清掉：这一段要的是确定的 --limit 1，不跟别的候选抢名额。
  await sql`DELETE FROM articles WHERE id LIKE ${`${P}-p%`} OR id = ${`${P}-empty`}`;

  const SCRIPT = path.join(import.meta.dirname, "..", "scripts", "backfill-entities.ts");
  const linkCount = async (id: string) =>
    (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM article_entities WHERE article_id = ${id}`)[0]!.n;

  /** 建一篇只有发布投影、没有任何主体行的文章：回填的候选形状。 */
  const awaiting = async (suffix: string, at: string): Promise<string> => {
    const id = `${P}-${suffix}`;
    const when = new Date(at);
    await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
      VALUES (${id}, ${RANSOM_SOURCE}, ${id}, ${`https://example.org/${id}`}, ${`待回填 ${suffix}`}, ${when}, ${when})`;
    await sql`INSERT INTO publications (article_id, source_id, title, url, discovered_at, timeline_at, sort_at, visible_after,
        selected, eligible, visibility, channel, tags)
      VALUES (${id}, ${RANSOM_SOURCE}, ${`待回填 ${suffix}`}, ${`https://example.org/${id}`}, ${when}, ${when}, ${when}, ${when},
        false, true, 'public', 'news', ${["勒索情报"]})`;
    return id;
  };

  // 最新、但抽取到的实体全都过不了清洗：候选，却一行也写不出来。
  const bad = await awaiting("bad", "2026-01-25T03:00:00Z");
  await sql`INSERT INTO monitor_facts (article_id, monitor_key, dimension_type, occurred_on, country_codes, keywords, metrics, entities,
      evidence_quotes, model, prompt_version)
    VALUES (${bad}, 'ransomware', 'incident', '2026-01-25'::date, ${["US"]}, ${["LockBit"]}, '{}'::jsonb,
      ${sql.json([{ name: "某组织", type: "bogus_type", slug: "bad slug!" }] as never)}, '[]'::jsonb, 'stub', 'stub@1')`;

  // 中间：旧的一条分析有 subjects，最新那条已经清空——拿旧分析判候选会让它永远占着前排。
  const stale = await awaiting("stale", "2026-01-20T03:00:00Z");
  await sql`INSERT INTO analyses (article_id, input_revision, origin, subjects) VALUES (${stale}, 1, 'model', ${["openai"]})`;
  await sql`INSERT INTO analyses (article_id, input_revision, origin, subjects) VALUES (${stale}, 2, 'model', ${[]}::text[])`;

  // 最旧：最新分析里有两个能归一的主体，这一篇才是真正该被回填的。
  const valid = await awaiting("valid", "2026-01-10T03:00:00Z");
  await sql`INSERT INTO analyses (article_id, input_revision, origin, subjects) VALUES (${valid}, 1, 'model', ${["openai", "microsoft"]})`;

  const run = (limit: number) => execFileSync(process.execPath, [SCRIPT, "--limit", String(limit)], { encoding: "utf8" });

  // 一趟 --limit 1：跳过写不出关联的那篇（不占额度），回填较旧的有效文章。
  const first = run(1);
  assert.match(first, /backfilled 1 article\(s\) after scanning 2 candidate\(s\), 2 entity link\(s\) written/);
  assert.equal(await linkCount(valid), 2, "较旧的有效文章应当被回填");
  assert.equal(await linkCount(bad), 0);
  assert.equal(await linkCount(stale), 0, "旧分析里的主体残留不该让这篇被回填");

  // 再跑一趟：候选只剩写不出关联的那篇，零产出也算扫到底，不跨次停滞、也不清掉已回填的行。
  const again = run(1);
  assert.match(again, /backfilled 0 article\(s\) after scanning 1 candidate\(s\), 0 entity link\(s\) written/);
  assert.equal(await linkCount(valid), 2, "已经回填过的条目不该被重跑清空");
});
