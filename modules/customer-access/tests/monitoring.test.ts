import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { sql, closeDb } from "@yuanjian/backend/db";
import { MCP_TOOL_NAMES as T } from "@yuanjian/contracts/mcp";
import { mcpTokenHash, newMcpToken, upsertMcpProfile } from "@yuanjian/backend/mcp-profile";
import { registerMcp } from "../../../apps/api/src/routes/mcp.ts";
import { registerAdmin } from "../../../apps/api/src/routes/admin.ts";
import { bindCustomerProfile, createCustomer, createCustomerUser, issueCustomerToken, recordCustomerUsage, recordUnboundUsage, resolveCustomerAccess } from "../backend.ts";
import { customerMonitoring } from "../monitoring.ts";
import { installModules } from "@yuanjian/backend/modules";
import customerAccess from "../server.ts";
import { trackRecording, recordingHealth } from "../recording-health.ts";

installModules([customerAccess]);
const app = Fastify();
registerMcp(app);
registerAdmin(app);
after(async () => { await app.close(); await closeDb(); });
const start = new Date(Date.now() - 86400000).toISOString();
const customerBody = { owner_ref: "monitoring-test", ledger_ref: "", starts_at: start, ends_at: null, allowed_tools: Object.values(T), max_window: "7d", reason: "isolated acceptance" };
const survey = { focus: ["ai-practice"], goal: ["overview"], depth: "standard", cadence: "daily" };
async function identity() {
  const customer = (await createCustomer(customerBody, "test"))!;
  const user = (await createCustomerUser({ customer_id: customer.id, reason: "test" }, "test"))!;
  const issued = await issueCustomerToken(user.id, { themes: ["ai-products"], survey, reason: "test" }, "test");
  const access = await resolveCustomerAccess(issued.profile_id);
  assert.ok(access);
  return { customer, user, issued, access };
}
async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  return app.inject({ method: "POST", url: "/api/mcp", headers: { host: "localhost", authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
}

test("customer monitoring reconciles scoped execution, denial and credential lifecycle", async () => {
  const a = await identity();
  const b = await identity();
  const headers = { host: "localhost", authorization: `Bearer ${a.issued.token}`, accept: "application/json, text/event-stream" };
  const init = await app.inject({ method: "POST", url: "/api/mcp", headers,
    payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "monitoring-test", version: "1" } } } });
  assert.equal(init.statusCode, 200);
  await app.inject({ method: "POST", url: "/api/mcp", headers, payload: { jsonrpc: "2.0", id: 2, method: "tools/list" } });
  assert.equal((await customerMonitoring({ customer_id: a.customer.id })).summary.calls, 0, "handshake and tools/list do not count");
  const empty = await call(a.issued.token, T.latest);
  assert.equal(empty.statusCode, 200, empty.body);
  const error = await call(a.issued.token, T.daily, { date: "1900-01-01" });
  assert.equal(error.statusCode, 200, error.body);
  await recordCustomerUsage(a.access, a.issued.profile_id, T.search, "success", { requestId: "accepted-a", resultCount: 3, durationMs: 12 });
  await recordCustomerUsage(b.access, b.issued.profile_id, T.search, "success", { requestId: "accepted-b", resultCount: 1, durationMs: 25 });
  const windowDenied = await call(a.issued.token, T.latest, { window: "30d" });
  assert.match(windowDenied.body, /forbidden/);
  await sql`UPDATE access_grants SET allowed_tools=${[T.latest]} WHERE customer_id=${a.customer.id}`;
  const toolDenied = await call(a.issued.token, T.search, { q: "test" });
  assert.match(toolDenied.body, /forbidden/);
  let result = await customerMonitoring({ customer_id: a.customer.id });
  assert.equal(result.summary.calls, 3);
  assert.equal(result.summary.successes, 1);
  assert.equal(result.summary.empty_results, 1);
  assert.equal(result.summary.errors, 1);
  assert.equal(result.summary.denied, 2);
  assert.equal(result.summary.success_rate, 33.33);
  assert.equal(result.daily.reduce((sum,row) => sum + row.calls, 0), result.summary.calls);
  assert.equal(result.tools.reduce((sum,row) => sum + row.calls, 0), result.summary.calls);
  assert.equal(result.customers.reduce((sum,row) => sum + row.calls, 0), result.summary.calls);
  assert.ok(result.recent.every(row => row.customer_code === a.customer.code));
  assert.ok(result.recent.filter(row => row.outcome !== "denied").every(row => row.request_id && row.duration_ms !== null));
  assert.equal(result.users[0]!.token_state, "valid");
  assert.equal((await customerMonitoring({ customer_id: b.customer.id })).summary.calls, 1);
  assert.equal((await customerMonitoring({ customer_id: a.customer.id, outcome: "denied" })).summary.calls, 0);
  assert.equal((await customerMonitoring({ customer_id: a.customer.id, tool: T.search })).summary.calls, 1);
  const rotated = await upsertMcpProfile({ token: a.issued.token, rotate: true, source: "mcp" });
  assert.equal((await customerMonitoring({ customer_id: a.customer.id })).summary.calls, 3, "rotation retains history");
  await sql`UPDATE mcp_profiles SET revoked_at=now() WHERE id=${a.issued.profile_id}`;
  assert.equal((await call(rotated.token, T.latest)).statusCode, 401);
  result = await customerMonitoring({ customer_id: a.customer.id });
  assert.equal(result.tokens.revoked, 1);
  assert.equal(result.summary.denied, 3, JSON.stringify({ recent: result.recent, health: result.health, window: result.window }));
  assert.ok(result.recent.some(row => row.error_code === "token_revoked"));
  await sql`UPDATE mcp_profiles SET revoked_at=NULL WHERE id=${a.issued.profile_id}`;
  await sql`UPDATE access_customers SET active=false WHERE id=${a.customer.id}`;
  assert.equal((await call(rotated.token, T.latest)).statusCode, 401);
  assert.equal((await customerMonitoring({ customer_id: a.customer.id })).tokens.customer_disabled, 1);
  await sql`UPDATE access_customers SET active=true WHERE id=${a.customer.id}`;
  await sql`UPDATE access_users SET active=false WHERE id=${a.user.id}`;
  assert.equal((await call(rotated.token, T.latest)).statusCode, 401);
  await sql`UPDATE access_users SET active=true WHERE id=${a.user.id}`;
  await sql`UPDATE access_grants SET ends_at=now()-interval '1 second' WHERE customer_id=${a.customer.id}`;
  assert.equal((await call(rotated.token, T.latest)).statusCode, 401);
  result = await customerMonitoring({ customer_id: a.customer.id });
  assert.equal(result.tokens.expired, 1);
  assert.equal(result.summary.calls, 3);
  assert.equal(result.summary.denied, 6, JSON.stringify({ window: result.window, health: result.health,
    rows: await sql`SELECT reason,created_at::text FROM access_denials WHERE customer_id=${a.customer.id}` }));
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/customer-access/monitoring" })).statusCode, 401);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(rotated.token) && !serialized.includes(mcpTokenHash(rotated.token)));
  await assert.rejects(customerMonitoring({ days: -1 }));
  const noActivity = await identity();
  assert.equal((await customerMonitoring({ customer_id: noActivity.customer.id })).summary.success_rate, null);
});

test("monitoring retains microseconds at an exclusive pagination cutoff", async () => {
  const a = await identity();
  const second = new Date(Date.now() - 2000).toISOString().slice(0, 19);
  const until = `${second}.123500Z`;
  for (const fraction of ["123100", "123500", "123900"]) {
    const at = `${second}.${fraction}Z`;
    await sql`INSERT INTO access_denials (customer_id,user_id,profile_id,reason,created_at)
      VALUES (${a.customer.id},${a.user.id},${a.issued.profile_id},'invalid_token',${at}::text::timestamptz)`;
    await sql`INSERT INTO access_usage (user_id,profile_id,tool,outcome,created_at)
      VALUES (${a.user.id},${a.issued.profile_id},${T.latest},'success',${at}::text::timestamptz)`;
    await sql`INSERT INTO access_unbound_usage (profile_id,credential_kind,tool,outcome,created_at)
      VALUES (${a.issued.profile_id},'legacy-unbound',${T.latest},'success',${at}::text::timestamptz)`;
  }
  const data = await customerMonitoring({ customer_id:a.customer.id, until });
  assert.equal(data.window.until, until);
  assert.equal(data.summary.denied, 1);
  assert.equal(data.summary.calls, 1);
  assert.equal(data.recent.length, 2);
  const legacy = await customerMonitoring({ profile_id:a.issued.profile_id, until });
  assert.equal(legacy.summary.calls, 1);
  await sql`DELETE FROM access_usage WHERE profile_id=${a.issued.profile_id}`;
  await sql`DELETE FROM access_unbound_usage WHERE profile_id=${a.issued.profile_id}`;
  await sql`DELETE FROM access_denials WHERE profile_id=${a.issued.profile_id}`;
});

test("unbound calls enter overall totals but stay outside customer rankings; history remains paginated", async () => {
  const before = await customerMonitoring();
  const legacyToken = newMcpToken();
  await sql`INSERT INTO mcp_profiles (id,token_hash,token_prefix,label,themes,survey,source)
    VALUES (${randomUUID()},${mcpTokenHash(legacyToken)},${legacyToken.slice(0,16)},'legacy-test',${["ai-products"]},${sql.json(survey)},'mcp')`;
  assert.equal((await call(legacyToken, T.latest)).statusCode, 200);
  assert.equal((await call("yuanjian_test_token", T.latest)).statusCode, 200);
  const after = await customerMonitoring();
  assert.equal(after.summary.calls, before.summary.calls + 2);
  assert.equal(after.summary.customer_calls, before.summary.customer_calls);
  assert.equal(after.summary.calls, after.summary.customer_calls + after.summary.legacy_calls + after.summary.static_calls);
  assert.equal(after.daily.reduce((sum,row) => sum + row.calls,0), after.summary.calls);
  assert.equal(after.tools.reduce((sum,row) => sum + row.calls,0), after.summary.calls);
  assert.equal(after.unbound.find(row => row.credential_kind === "legacy-unbound")?.calls, 1);
  assert.equal(after.unbound.find(row => row.credential_kind === "static-config")?.calls, 1);
  assert.equal(after.recent.filter(row => row.credential_kind === "legacy-unbound").length, 1);
  assert.equal(after.recent.filter(row => row.credential_kind === "static-config").length, 1);
  const a = await identity();
  for (let i = 0; i < 52; i += 1) await recordCustomerUsage(a.access, a.issued.profile_id, T.search, "success", { requestId: `page-${i}` });
  await sql`UPDATE access_usage SET created_at=now()-interval '1 second' WHERE user_id=${a.user.id}`;
  const first = await customerMonitoring({ user_id: a.user.id });
  const second = await customerMonitoring({ user_id: a.user.id, page: 2, until:first.window.until });
  assert.equal(first.recent.length, 50);
  assert.equal(first.has_more, true);
  assert.equal(second.recent.length, 2);
  assert.equal(second.has_more, false);
  assert.equal(new Set([...first.recent, ...second.recent].map(row => row.id)).size, 52);
  assert.equal(first.unbound.length, 0);
  const failedBefore = recordingHealth().failures;
  await assert.rejects(trackRecording(async () => { throw new Error("simulated write failure"); }));
  assert.equal(recordingHealth().failures, failedBefore + 1);
  assert.equal((await customerMonitoring()).health.status, "incomplete");
});

test("legacy credentials expose truthful inventory, isolated events and revocations, preserving history after binding", async () => {
  const id = randomUUID();
  const idleId = randomUUID();
  const token = newMcpToken();
  const idleToken = newMcpToken();
  for (const [profileId, bearer] of [[id,token],[idleId,idleToken]]) {
    await sql`INSERT INTO mcp_profiles (id,token_hash,token_prefix,label,themes,survey,source,created_at,last_used_at)
      VALUES (${profileId!},${mcpTokenHash(bearer!)},${bearer!.slice(0,16)},'legacy-inventory',${["ai-products"]},${sql.json(survey)},'mcp',now()-interval '100 days',now()-interval '95 days')`;
  }
  const idle = await customerMonitoring({ profile_id: idleId });
  assert.equal(idle.window.scope, "legacy-unbound");
  assert.equal(idle.legacy_profiles.length, 1, "existing profiles show even without collected usage");
  assert.equal(idle.legacy_profiles[0]!.calls, 0);
  assert.equal(idle.legacy_profiles[0]!.success_rate, null);
  assert.ok(idle.legacy_profiles[0]!.last_used_at, "authentication timestamp is independent from collected calls");
  assert.equal(idle.legacy_profiles[0]!.last_call_at, null);
  assert.equal(idle.data_updated_at, null);
  await recordUnboundUsage(id,T.search,"success",{ requestId:"legacy-old",durationMs:10,resultCount:2 });
  await sql`UPDATE access_unbound_usage SET created_at=now()-interval '10 days' WHERE request_id='legacy-old' AND profile_id=${id}`;
  assert.equal((await call(token,T.latest)).statusCode, 200);
  assert.equal((await call(token,T.daily,{ date:"1900-01-01" })).statusCode, 200);
  await recordUnboundUsage(id,T.search,"success",{ requestId:"legacy-success",durationMs:10,resultCount:2 });
  await sql`UPDATE mcp_profiles SET revoked_at=now() WHERE id=${id}`;
  assert.equal((await call(token,T.latest)).statusCode, 401);
  assert.equal((await call("unknown-monitoring-token",T.latest)).statusCode, 401);
  const scoped = await customerMonitoring({ profile_id:id });
  assert.equal(scoped.summary.calls,3);
  assert.equal(scoped.summary.legacy_calls,3);
  assert.equal(scoped.summary.customer_calls,0);
  assert.equal(scoped.summary.static_calls,0);
  assert.equal(scoped.summary.denied,1);
  assert.equal(scoped.summary.active_legacy_profiles,1);
  assert.equal(scoped.summary.active_users,0);
  assert.equal(scoped.legacy_profiles[0]!.denied,1);
  assert.ok(scoped.legacy_profiles[0]!.revoked_at);
  assert.equal(scoped.legacy_profiles[0]!.calls,3);
  assert.equal(scoped.recent.length,4);
  assert.ok(scoped.recent.every(row => row.profile_id === id && row.credential_kind === "legacy-unbound"));
  assert.equal(scoped.daily.reduce((sum,row) => sum + row.calls,0),3);
  assert.equal(scoped.daily.reduce((sum,row) => sum + row.denied,0),1);
  assert.equal(scoped.tools.reduce((sum,row) => sum + row.calls,0),3);
  assert.ok(scoped.data_updated_at);
  assert.equal((await customerMonitoring({ profile_id:id,days:30 })).summary.calls,4);
  assert.equal((await customerMonitoring({ profile_id:id,tool:T.search })).summary.calls,1);
  const errors = await customerMonitoring({ profile_id:id,outcome:"error" });
  assert.equal(errors.summary.calls,1);
  assert.equal(errors.summary.denied,0);
  const denials = await customerMonitoring({ profile_id:id,outcome:"denied" });
  assert.equal(denials.summary.calls,0);
  assert.equal(denials.summary.denied,1);
  const fixed = await customerMonitoring({ scope:"static-config" });
  assert.ok(fixed.recent.every(row => row.credential_kind === "static-config"));
  assert.equal(fixed.legacy_profiles.length,0);
  assert.equal(fixed.summary.denied,0);
  const serialized = JSON.stringify(scoped);
  assert.ok(!serialized.includes(token) && !serialized.includes(mcpTokenHash(token)));
  assert.ok(!serialized.includes(idleToken) && !serialized.includes("token_hash"));
  await assert.rejects(customerMonitoring({ profile_id:id,scope:"customers" }));
  await assert.rejects(customerMonitoring({ profile_id:id,customer_id:randomUUID() }));
  await assert.rejects(customerMonitoring({ scope:"legacy-unbound",user_id:randomUUID() }));
  // A verified owner can bind the existing credential without rotating or rewriting old events.
  const customer = (await createCustomer(customerBody,"test"))!;
  const user = (await createCustomerUser({ customer_id:customer.id,reason:"test" },"test"))!;
  await sql`UPDATE mcp_profiles SET revoked_at=NULL WHERE id=${id}`;
  await bindCustomerProfile(user.id,{ profile_id:id,reason:"identity confirmed in test" },"test");
  assert.equal((await call(token,T.latest)).statusCode,200,"same bearer continues after binding");
  const history = await customerMonitoring({ profile_id:id });
  assert.equal(history.summary.calls,3,"anonymous history stays classified by identity at call time");
  assert.equal(history.legacy_profiles[0]!.customer_code,customer.code);
  const registered = await customerMonitoring({ customer_id:customer.id });
  assert.equal(registered.summary.calls,1);
  assert.equal(registered.legacy_profiles.length,0);
  assert.equal(registered.summary.denied,0,"old anonymous denial is not reassigned");
  for (let i=0;i<52;i+=1) await recordUnboundUsage(idleId,T.search,"success",{ requestId:`legacy-page-${i}` });
  await sql`UPDATE access_unbound_usage SET created_at=now()-interval '1 second' WHERE profile_id=${idleId}`;
  const first = await customerMonitoring({ profile_id:idleId });
  await recordUnboundUsage(idleId,T.latest,"empty",{ requestId:"after-first-page" });
  const second = await customerMonitoring({ profile_id:idleId,page:2,until:first.window.until });
  assert.equal(first.summary.calls,52);
  assert.equal(second.summary.calls,52,"new calls do not shift the next page cutoff");
  assert.equal(first.recent.length,50);
  assert.equal(first.has_more,true);
  assert.equal(second.recent.length,2);
  assert.equal(second.has_more,false);
  assert.equal(new Set([...first.recent,...second.recent].map(row => row.id)).size,52);
});
