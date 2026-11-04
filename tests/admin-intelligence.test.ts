import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@yuanjian/backend/db";
import { listIntelligence } from "@yuanjian/backend/admin/intelligence";
import { contentChain, overrideFields, setVisibility } from "@yuanjian/backend/admin/content";
import { upsertMaterial } from "@yuanjian/backend/content/materials";
import { publishArticle } from "@yuanjian/backend/publication/publish";
import { loadItemDetail } from "@yuanjian/backend/publication/detail";
import { stopBoss } from "@yuanjian/backend/jobs/queue";
import { buildApp } from "../apps/api/src/app.ts";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MCP_TOOL_NAMES } from "@yuanjian/contracts/mcp";

const source = `maintenance-${tag()}`;
await sql`INSERT INTO sources (id, name, kind, tier, participation_mode) VALUES (${source}, '维护测试', 'rss', 'T1', 'editorial')`;
const app = await buildApp();
after(async () => { await app.close(); await stopBoss(); await closeDb(); });
async function article(title = "自动标题") {
  const { articleId: id } = await upsertMaterial({ sourceId: source, url: `https://example.org/${tag()}`, title, via: "fetch", publishedAt: new Date() });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected)
    VALUES (${id}, 1, 'rule', 'pass', 'ai-models', ${title}, '自动摘要', '自动理由', 90, true)`;
  await publishArticle(id, { releasedAt: new Date(Date.now() - 1000) });
  return id;
}

test("inventory lists new content without a search, paginates and combines literal filters", async () => {
  const ids = [];
  for (let n = 0; n < 32; n++) ids.push(await article(`分页条目 ${n}`));
  const first = await listIntelligence({ source, q: "分页条目", window: "7d", category: "ai-models" });
  const second = await listIntelligence({ source, q: "分页条目", page: 2 });
  assert.equal(first.total, 32); assert.equal(first.rows.length, 30); assert.equal(first.hasMore, true);
  assert.equal(second.rows.length, 2); assert.equal(second.hasMore, false);
  assert.equal(new Set([...first.rows, ...second.rows].map(r => r.id)).size, 32);
  assert.equal((await listIntelligence({ source, q: "%" })).total, 0);
  assert.equal((await listIntelligence({ source, q: ids[0] })).total, 1);
  await sql`UPDATE articles SET discovered_at=now()-interval '40 days' WHERE id=${ids[0]!}`;
  assert.equal((await listIntelligence({ source, q: ids[0], window: "7d" })).total, 0);
  assert.equal((await listIntelligence({ source, q: ids[0], window: "all" })).total, 1);
  await assert.rejects(listIntelligence({ page: "-1" }));
  await assert.rejects(listIntelligence({ category: "made-up" }));
});

test("maintenance projects corrections, guards stale writes and restores automatic fields independently of withdrawal", async () => {
  const id = await article();
  await overrideFields(id, { fields: { title: "人工标题", summary: "核实后的摘要", reason: "人工解读" }, version: 0, reason: "核对原文" }, "operator-test");
  const detail = await loadItemDetail(id);
  assert.equal(detail.kind, "found");
  if (detail.kind === "found") { assert.equal(detail.row.title, "人工标题"); assert.equal(detail.row.summary, "核实后的摘要"); assert.equal(detail.row.reason, "人工解读"); }
  assert.equal((await listIntelligence({ source, q: id, state: "manual" })).total, 1);
  await assert.rejects(overrideFields(id, { fields: { title: "陈旧页面的标题" }, version: 0, reason: "过期" }, "operator-other"), { code: "conflict" });
  await assert.rejects(overrideFields(id, { fields: { title: "无原因" }, version: 1, reason: " " }, "operator-test"));
  await setVisibility(id, { visibility: "withdrawn", version: 1, reason: "待核实" }, "operator-test");
  assert.equal((await loadItemDetail(id)).kind, "not_found");
  assert.equal((await listIntelligence({ source, q: id, state: "withdrawn" })).total, 1);
  await overrideFields(id, { fields: {}, clear: ["title", "summary", "reason"], version: 2, reason: "恢复自动结果" }, "operator-test");
  assert.equal((await loadItemDetail(id)).kind, "not_found");
  assert.equal((await listIntelligence({ source, q: id, state: "manual" })).total, 0);
  await setVisibility(id, { visibility: "public", version: 3, reason: "核实完成" }, "operator-test");
  const restored = await loadItemDetail(id);
  assert.equal(restored.kind, "found");
  if (restored.kind === "found") assert.equal(restored.row.title, "自动标题");
  const chain = await contentChain(id);
  assert.equal(chain?.history.filter(h => h.actor === "operator-test").length, 4);
});

test("inventory requires administrator authentication", async () => {
  const response = await app.inject({ method: "GET", url: "/api/admin/intelligence" });
  assert.equal(response.statusCode, 401);
});

test("a warmed MCP read immediately observes a subsequent correction, withdrawal and restoration", async () => {
  const id = await article("缓存验收标题");
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const client = new Client({ name: "maintenance-cache-check", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${address}/api/mcp`), { requestInit: { headers: { authorization: "Bearer yuanjian_test_token" } } }));
  const read = async () => {
    const result = await client.callTool({ name: MCP_TOOL_NAMES.latest, arguments: { scope: "all", mode: "all", render: "off", limit: 10 } });
    assert.equal(result.isError, undefined);
    return (result.structuredContent as { items: Array<{ id: string; title: string }> }).items.find(i => i.id === id);
  };
  try {
    assert.equal((await read())?.title, "缓存验收标题");
    await overrideFields(id, { fields: { title: "缓存验收已修正" }, version: 0, reason: "核对" }, "operator-test");
    assert.equal((await read())?.title, "缓存验收已修正");
    await setVisibility(id, { visibility: "withdrawn", version: 1, reason: "下架" }, "operator-test");
    assert.equal(await read(), undefined);
    await setVisibility(id, { visibility: "public", version: 2, reason: "恢复" }, "operator-test");
    assert.equal((await read())?.title, "缓存验收已修正");
  } finally { await client.close(); }
});
