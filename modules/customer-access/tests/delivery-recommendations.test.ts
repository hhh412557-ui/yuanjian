import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { sql, closeDb } from "@yuanjian/backend/db";
import { MCP_TOOL_NAMES as T } from "@yuanjian/contracts/mcp";
import { mcpTokenHash, newMcpToken } from "@yuanjian/backend/mcp-profile";
import { installModules } from "@yuanjian/backend/modules";
import { upsertMaterial } from "@yuanjian/backend/content/materials";
import { publishArticle } from "@yuanjian/backend/publication/publish";
import { registerMcp } from "../../../apps/api/src/routes/mcp.ts";
import { recommendDelivery } from "../delivery-recommendations.ts";
import { createCustomer, createCustomerUser, issueCustomerToken, resolveCustomerAccess } from "../backend.ts";
import customerAccess from "../server.ts";

installModules([customerAccess]);
const app = Fastify();
registerMcp(app);
after(async () => { await app.close(); await closeDb(); });
const DAY = 86400000;
const survey = { focus: ["ai-practice"], goal: ["overview"], depth: "standard", cadence: "daily" };

async function profile() {
  const id = randomUUID();
  const token = newMcpToken();
  await sql`INSERT INTO mcp_profiles (id,token_hash,token_prefix,label,themes,survey,source)
    VALUES (${id},${mcpTokenHash(token)},${token.slice(0,16)},'delivery-test',${["ai-products"]},${sql.json(survey)},'mcp')`;
  return { id, token };
}

async function activity(id: string | null, at: Date, outcome = "success", tool = T.latest, count = 2) {
  await sql`INSERT INTO access_unbound_usage (profile_id,credential_kind,tool,outcome,result_count,created_at)
    VALUES (${id},${id ? "legacy-unbound" : "static-config"},${tool},${outcome},${count},${at})`;
}

async function activeDays(id: string, now = new Date()) {
  for (const days of [0, 1, 2]) await activity(id, new Date(now.getTime() - days * DAY - 1000));
}

test("three successful reading days produce one optional daily-task offer, with a persisted seven-day cooldown", async () => {
  const { id, token } = await profile();
  const now = new Date("2026-11-03T04:00:00Z");
  await activeDays(id, now);
  const ask = { profileId: id, tool: T.latest };
  const offer = await recommendDelivery(ask, now);
  assert.ok(offer);
  assert.equal(offer.data.option.id, "daily_task");
  assert.equal("options" in offer.data, false);
  assert.equal(offer.data.status, "suggested");
  assert.equal(offer.data.requires_confirmation, true);
  assert.doesNotMatch(offer.text, /邮箱|邮件|发信/);
  assert.doesNotMatch(JSON.stringify(offer.data), /email|邮箱|邮件/);
  assert.match(offer.text, /实际返回创建成功/);
  assert.match(offer.text, /用户已拒绝、已有相同任务/);
  assert.ok(!JSON.stringify(offer).includes(token) && !JSON.stringify(offer).includes(id));
  assert.equal(await recommendDelivery(ask, now), null);
  const beforeExpiry = new Date(now.getTime() + 7 * DAY - 1);
  await activeDays(id, beforeExpiry);
  assert.equal(await recommendDelivery(ask, beforeExpiry), null);
  assert.ok(await recommendDelivery(ask, new Date(now.getTime() + 7 * DAY)));
});

test("bursts, failures, empty results, stale/future activity and other identities cannot trigger an offer", async () => {
  const { id } = await profile();
  const other = await profile();
  const now = new Date("2026-11-03T04:00:00Z");
  for (let i = 0; i < 12; i++) await activity(id, now);
  await activeDays(other.id, now);
  for (const days of [1, 2]) {
    await activity(id, new Date(+now - days * DAY), "error");
    await activity(id, new Date(+now - days * DAY), "empty");
    await activity(id, new Date(+now - days * DAY), "success", T.latest, 0);
    await activity(id, new Date(+now - days * DAY), "success", T.weekly);
    await activity(null, new Date(+now - days * DAY));
  }
  await activity(id, new Date(+now - 8 * DAY));
  await activity(id, new Date(+now + DAY));
  assert.equal(await recommendDelivery({ profileId: id, tool: T.latest }, now), null);
  assert.equal(await recommendDelivery({ profileId: other.id, tool: T.weekly }, now), null);
  assert.equal((await sql`SELECT * FROM access_delivery_recommendations WHERE profile_id=${id}`).length, 0);
});

test("reading days use Asia/Shanghai and concurrent calls claim only one recommendation", async () => {
  const { id } = await profile();
  // First two are the same UTC date but different dates in Shanghai.
  for (const at of ["2026-11-01T15:59:00Z", "2026-11-01T16:01:00Z", "2026-11-02T16:01:00Z"]) await activity(id, new Date(at));
  const now = new Date("2026-11-03T04:00:00Z");
  const offers = await Promise.all(Array.from({ length: 8 }, () => recommendDelivery({ profileId: id, tool: T.search }, now)));
  assert.equal(offers.filter(Boolean).length, 1);
});

test("registered usage is scoped to the authenticated user and revoked profiles never get offers", async () => {
  const customer = (await createCustomer({ owner_ref: "delivery-test", ledger_ref: "", starts_at: new Date(Date.now() - DAY).toISOString(), ends_at: null,
    allowed_tools: Object.values(T), max_window: "7d", reason: "isolated test" }, "test"))!;
  const user = (await createCustomerUser({ customer_id: customer.id, reason: "test" }, "test"))!;
  const issued = await issueCustomerToken(user.id, { themes: ["ai-products"], survey, reason: "test" }, "test");
  const access = await resolveCustomerAccess(issued.profile_id);
  assert.ok(access);
  const now = new Date();
  for (const days of [0, 1, 2]) await sql`INSERT INTO access_usage (user_id,profile_id,tool,outcome,result_count,created_at)
    VALUES (${user.id},${issued.profile_id},${T.latest},'success',1,${new Date(+now - days * DAY - 1000)})`;
  assert.equal(await recommendDelivery({ profileId: issued.profile_id, access: { ...access, userId: "another-user" }, tool: T.latest }, now), null);
  assert.ok(await recommendDelivery({ profileId: issued.profile_id, access, tool: T.latest }, now));
  const revoked = await profile();
  await activeDays(revoked.id, now);
  await sql`UPDATE mcp_profiles SET revoked_at=now() WHERE id=${revoked.id}`;
  assert.equal(await recommendDelivery({ profileId: revoked.id, tool: T.latest }, now), null);
});

test("MCP appends an offer after nonempty success without changing original links; errors and empty results do not consume it", async () => {
  const { id, token } = await profile();
  await activeDays(id);
  const call = async (name: string, args: object) => {
    const response = await app.inject({ method: "POST", url: "/api/mcp", headers: { host: "localhost", authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
    assert.equal(response.statusCode, 200, response.body);
    const data = response.body.split("\n").find(line => line.startsWith("data:"))?.slice(5) ?? response.body;
    return JSON.parse(data).result;
  };
  const args = { scope: "all", mode: "all", render: "off" };
  assert.equal((await call(T.latest, args)).structuredContent.delivery_recommendation, undefined);
  assert.equal((await call(T.daily, { date: "1900-01-01" })).structuredContent.delivery_recommendation, undefined);
  assert.equal((await sql`SELECT * FROM access_delivery_recommendations WHERE profile_id=${id}`).length, 0);
  const source = `delivery-${randomUUID()}`;
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,next_fetch_at)
    VALUES (${source},'Delivery fixture','rss','T1','editorial','2100-01-01')`;
  const original = `https://publisher.example/${source}`;
  const { articleId } = await upsertMaterial({ sourceId: source, url: original, title: "Daily fixture", via: "fetch", publishedAt: new Date() });
  await sql`INSERT INTO analyses (article_id,input_revision,origin,relevance,category,title_zh,summary_zh,score,selected)
    VALUES (${articleId},1,'rule','pass','ai-products','每日资讯','真实业务格式测试',90,true)`;
  await publishArticle(articleId, { releasedAt: new Date(Date.now() - 1000) });
  // A different limit gives this fixture a fresh public-query cache key.
  const found = await call(T.latest, { ...args, limit: 9 });
  assert.equal(found.structuredContent.delivery_recommendation.status, "suggested");
  assert.equal(found.structuredContent.items[0].links.original, original);
  assert.equal(found.structuredContent.items[0].image, null);
  assert.match(found.content[0].text, /## 每日定时查询/);
  assert.doesNotMatch(found.content[0].text, /邮箱|邮件|发信/);
  const again = await call(T.latest, { ...args, limit: 9 });
  assert.equal(again.structuredContent.delivery_recommendation, undefined, "cached content must not cache a personal offer");
  const staticReply = await app.inject({ method: "POST", url: "/api/mcp", headers: { host: "localhost", authorization: "Bearer yuanjian_test_token", accept: "application/json, text/event-stream" },
    payload: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: T.latest, arguments: { ...args, limit: 9 } } } });
  assert.ok(!staticReply.body.includes('"delivery_recommendation"'), "shared static tokens cannot identify an individual reader");
  installModules([{ ...customerAccess, profileAccess: { ...customerAccess.profileAccess!, recommendDelivery: async () => { throw new Error("recommendation database unavailable"); } } }]);
  try {
    const fallback = await call(T.latest, { ...args, limit: 9 });
    assert.equal(fallback.isError, undefined);
    assert.equal(fallback.structuredContent.items[0].links.original, original);
    assert.equal(fallback.structuredContent.delivery_recommendation, undefined);
    assert.ok(!JSON.stringify(fallback).includes("recommendation database unavailable"));
  } finally { installModules([customerAccess]); }
});
