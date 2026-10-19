import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MCP_TOOL_NAMES } from "@yuanjian/contracts/mcp";
import { sql, closeDb } from "@yuanjian/backend/db";
import { stopBoss } from "@yuanjian/backend/jobs/queue";
import { composeDaily, composeDueReports } from "@yuanjian/backend/reports/compose";
import { dailyMemory } from "@yuanjian/backend/reports/edition";
import { loadReport, dailyWithNotes, feedIssues } from "@yuanjian/backend/publication/reports";
import { buildApp } from "../apps/api/src/app.ts";
import { beijingAt } from "@yuanjian/contracts/time";
import { EDITION_TIMES } from "@yuanjian/site";
process.env.MODEL_CALLS_ENABLED = "false";
const app = await buildApp();
after(async () => { app.server.closeAllConnections(); await app.close(); await stopBoss(); await closeDb(); });
const date = "2026-10-15";
const end = beijingAt(date, EDITION_TIMES.daily);
const start = new Date(+end - 86400000);
let n = 0;
async function article(options: { title: string; category: string; source?: string; score?: number; selected?: boolean; url?: string; body?: string; story?: number; fact?: number; at?: Date }) {
  const id = `security-test-${++n}`;
  const source = options.source ?? `security-source-${n}`;
  const at = options.at ?? new Date(+start + 1000 * n);
  await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,enabled) VALUES (${source},${source},'rss','T1','editorial',true) ON CONFLICT(id) DO NOTHING`;
  const url = options.url ?? `https://example.org/${id}`;
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,body_text,discovered_at,timeline_at) VALUES (${id},${source},${id},${url},${options.title},${options.body ?? options.title},${at},${at})`;
  if (options.fact) await sql`INSERT INTO fact_articles(fact_id,article_id,role) VALUES (${options.fact},${id},'report')`;
  await sql`INSERT INTO publications(article_id,source_id,title,summary,url,category,channel,tags,score,selected,eligible,seat,visibility,timeline_at,discovered_at,sort_at,visible_after,body_mode,story_id,fact_id)
    VALUES (${id},${source},${options.title},${options.title},${url},${options.category},'news','{}',${options.score ?? 80},${options.selected ?? true},true,true,'public',${at},${at},${at},${at},'summary',${options.story ?? null},${options.fact ?? null})`;
  return id;
}

test("same-day AI and security editions keep their own contents, numbering, history, originals and risk evidence", async () => {
  const empty = await app.inject({ method: "GET", url: "/api/site/reports/security-daily/2026-10-13" });
  assert.equal(empty.statusCode, 404);
  const ai = await article({ title: "New AI model released", category: "ai-models" });
  const sec = await article({ title: "VPN 漏洞被利用", category: "vulnerability", score: 60, body: "厂商确认漏洞已被利用。厂商已发布修复补丁。" });
  await article({ title: "普通政策新闻", category: "current-affairs" });
  await article({ title: "芯片研究的新结果", category: "research" });
  await article({ title: "缺乏出处的勒索传闻", category: "threat-intel", url: "" });
  const [story] = await sql`INSERT INTO stories(public_id,title) VALUES (${randomUUID()},'同一攻击事件') RETURNING id`;
  const [fact] = await sql`INSERT INTO facts(public_id,story_id,title) VALUES (${randomUUID()},${story!.id},'攻击事件') RETURNING id`;
  await article({ title: "攻击事件报道一", category: "threat-intel", story: story!.id, fact: fact!.id });
  await article({ title: "攻击事件报道二", category: "threat-intel", story: story!.id, fact: fact!.id });
  for (let i = 0; i < 5; i++) await article({ title: `单源漏洞 ${i}`, category: "vulnerability", source: "batch-source" });
  for (let i = 0; i < 9; i++) await article({ title: `安全研究工具 ${i}`, category: "research" });
  await composeDaily(date);
  await composeDaily(date, undefined, "security-daily");
  const normal = await loadReport("daily", date);
  const security = await loadReport("security-daily", date);
  assert.ok(normal && security);
  assert.equal(normal.issueNumber, 1);
  assert.equal(security.issueNumber, 1);
  const aiItems = normal.sections.flatMap(s => s.items);
  const items = security.sections.flatMap(s => s.items);
  assert.ok(aiItems.some(i => i.itemId === ai));
  assert.ok(!aiItems.some(i => i.itemId === sec));
  assert.ok(!items.some(i => i.itemId === ai));
  assert.ok(items.length <= 8);
  assert.ok(items.every(i => /^https?:\/\//.test(i.sourceUrl)));
  assert.ok(items.filter(i => i.sourceName === "batch-source").length <= 2);
  assert.equal(items.filter(i => i.title.startsWith("攻击事件报道")).length, 1);
  assert.equal(security.leadItemId, sec, "explicit exploitation outranks routine higher-scored news");
  const risk = items.find(i => i.itemId === sec)!.security!;
  assert.equal(risk.signals.length, 2);
  assert.ok(risk.signals.every(s => s.sourceUrl && s.evidence));
  assert.ok(!(await dailyMemory("2026-10-16", "security-daily")).keys.has(`a:${ai}`));
  assert.ok(!(await dailyMemory("2026-10-16")).keys.has(`a:${sec}`));
  const before = (await sql`SELECT content,revision FROM reports WHERE kind='daily' AND key=${date}`)[0];
  await composeDaily(date, "security correction", "security-daily");
  assert.deepEqual((await sql`SELECT content,revision FROM reports WHERE kind='daily' AND key=${date}`)[0], before);
  assert.equal((await sql`SELECT revision FROM reports WHERE kind='security-daily' AND key=${date}`)[0]!.revision, 2);
});

test("HTTP, RSS and MCP choose security explicitly, preserve AI defaults and reject invalid or missing issues", async () => {
  for (const path of ["/api/site/reports/security-daily/latest-page", `/api/site/reports/security-daily/${date}`, `/api/site/reports/security-daily/months/2026-10`, `/api/site/reports/security-daily/navigation/${date}`, "/feed/security-daily.xml", "/api/v1/dailies?topic=security", `/api/v1/dailies/${date}?topic=security`, "/api/v1/agent/daily?topic=security"]) {
    const res = await app.inject({ method: "GET", url: path });
    assert.equal(res.statusCode, 200, path);
    assert.ok(!res.body.includes("New AI model released"), path);
  }
  const latest = (await app.inject({ method: "GET", url: "/api/v1/dailies/latest?topic=security" })).json();
  assert.equal(latest.report.topic, "security");
  assert.ok(latest.report.links.yuanjian.endsWith(`/security-daily/${date}`));
  assert.ok((await app.inject({ method: "GET", url: "/api/v1/dailies/latest" })).body.includes("New AI model released"));
  for (const path of ["/api/v1/dailies/2026-02-30?topic=security", "/api/v1/dailies/latest?topic=unknown"]) assert.equal((await app.inject({ method: "GET", url: path })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/dailies/2026-10-13?topic=security" })).statusCode, 404);
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  const client = new Client({ name: "daily-acceptance", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { requestInit: { headers: { authorization: "Bearer yuanjian_test_token" } } }));
    const security = await client.callTool({ name: MCP_TOOL_NAMES.daily, arguments: { date, topic: "security" } });
    assert.ok(!security.isError);
    assert.ok(JSON.stringify(security).includes("网安日报"));
    assert.ok(!JSON.stringify(security).includes("New AI model released"));
    const ai = await client.callTool({ name: MCP_TOOL_NAMES.daily, arguments: { date } });
    assert.ok(JSON.stringify(ai).includes("New AI model released"));
    const missing = await client.callTool({ name: MCP_TOOL_NAMES.daily, arguments: { date: "2026-10-13", topic: "security" } });
    assert.equal(missing.isError, true);
  } finally { await client.close(); }
});

test("withdrawal removes security evidence, headline, original links and media across readers", async () => {
  const report = await loadReport("security-daily", date);
  const id = report!.leadItemId!;
  const original = report!.sections.flatMap(s => s.items).find(i => i.itemId === id)!.sourceUrl;
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${id}`;
  const next = await loadReport("security-daily", date);
  assert.notEqual(next!.leadItemId, id);
  const removed = next!.sections.flatMap(s => s.items).find(i => i.itemId === id)!;
  assert.equal(removed.available, false);
  assert.equal(removed.security, undefined);
  assert.ok(!JSON.stringify(await dailyWithNotes(date, "security")).includes(original));
  assert.ok(!JSON.stringify(await feedIssues("security-daily", 30)).includes(id));
});

test("AI-only input cannot prove a quiet security day; empty security issues require security judgments", async () => {
  const quietDate = "2026-10-17";
  const at = new Date(+beijingAt(quietDate, EDITION_TIMES.daily) - 3600000);
  await article({ title: "AI product", category: "ai-products", at, selected: false });
  await assert.rejects(composeDaily(quietDate, undefined, "security-daily"), /nothing judged/);
  await article({ title: "低价值漏洞跟进", category: "vulnerability", at, selected: false });
  await composeDaily(quietDate, undefined, "security-daily");
  const quiet = await loadReport("security-daily", quietDate);
  assert.equal(quiet!.metrics.totalEvents, 0);
  assert.match(quiet!.lead!.leadParagraph, /不代表不存在安全风险/);
});

test("a backlog of AI dailies cannot starve the current security issue", async () => {
  const due = "2026-10-19";
  const at = new Date(+beijingAt(due, EDITION_TIMES.daily) - 3600000);
  await article({ title: "安全工具新进展", category: "research", at });
  await article({ title: "AI 模型新进展", category: "ai-models", at });
  for (const [kind, key] of [["weekly", "2026-W42"], ["monthly", "2026-09"]]) {
    await sql`INSERT INTO reports(kind,key,window_start,window_end,content,generated_at) VALUES (${kind!},${key!},${at},${at},'{}',now()) ON CONFLICT(kind,key) DO NOTHING`;
  }
  const result = await composeDueReports(new Date(+beijingAt(due, EDITION_TIMES.daily) + 60000), 2);
  assert.deepEqual(result.generated, [`daily:${due}`, `security-daily:${due}`]);
  assert.equal((await loadReport("security-daily", due))!.sections.flatMap(s => s.items).length, 1);
});
