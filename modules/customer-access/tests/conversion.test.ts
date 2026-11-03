import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import Fastify from "fastify";
import { sql, closeDb } from "@yuanjian/backend/db";
import { config } from "@yuanjian/backend/config";
import { installModules } from "@yuanjian/backend/modules";
import { upsertMcpProfile } from "@yuanjian/backend/mcp-profile";
import { MCP_ONBOARDING_TOOL_NAMES as O, MCP_TOOL_NAMES as T } from "@yuanjian/contracts/mcp";
import { registerMcp } from "../../../apps/api/src/routes/mcp.ts";
import { registerMcpProfile } from "../../../apps/api/src/routes/mcp-profile.ts";
import { registerAdmin } from "../../../apps/api/src/routes/admin.ts";
import { registerAdminAuth } from "../../../apps/api/src/routes/admin-auth.ts";
import { createCustomer, createCustomerUser, createActivationCode, issueCustomerToken } from "../backend.ts";
import { readAccessPolicy } from "../policy.ts";
import { customerMonitoring } from "../monitoring.ts";
import customerAccess from "../server.ts";

process.env.ADMIN_PASSWORD = "conversion-isolated-test-password";
config.adminPassword = process.env.ADMIN_PASSWORD;
installModules([customerAccess]);
const app = Fastify();
registerMcp(app); registerMcpProfile(app); registerAdminAuth(app); registerAdmin(app);
after(async () => { await app.close(); await closeDb(); });
const answers = { themes: ["ai-products"], survey: { focus: ["ai-practice"], goal: ["overview"], depth: "standard", cadence: "daily" } };
const grant = { starts_at: new Date(Date.now()-86400000).toISOString(), ends_at: new Date(Date.now()+86400000).toISOString(), allowed_tools: [T.latest], max_window: "30d", active: true, reason: "isolated test" };
let serial = 0;
async function call(name: string, args: Record<string, unknown> = {}, token?: string) {
  const response = await app.inject({ method: "POST", url: "/api/mcp", remoteAddress: `198.51.100.${++serial}`, headers: { host: "localhost", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) }, payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
  const text = response.body.split("\n").find(line => line.startsWith("data: "))?.slice(6) ?? response.body;
  return { status: response.statusCode, ...JSON.parse(text) };
}
async function adminHeaders() {
  const login = await app.inject({ method: "POST", url: "/api/auth/password", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: new URLSearchParams({ password: process.env.ADMIN_PASSWORD!, return: "/admin" }).toString() });
  assert.equal(login.statusCode, 303);
  assert.equal(login.headers.location, "/admin");
  const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
  const me = await app.inject({ method: "GET", url: "/api/admin/me", headers: { cookie } });
  assert.equal(me.statusCode, 200);
  return { cookie, "x-csrf-token": me.json().csrf as string };
}
async function fixture(plan: "free" | "paid" | "internal") {
  const { active: _active, ...fields } = grant;
  const customer = (await createCustomer({ ...fields, owner_ref: `conversion-${plan}`, ledger_ref: "", plan_code: plan, authorization_ref: plan === "free" ? null : "TEST-APPROVAL" }, "test"))!;
  const user = (await createCustomerUser({ customer_id: customer.id, reason: "test" }, "test"))!;
  const issued = await issueCustomerToken(user.id, { ...answers, reason: "test" }, "test");
  return { customer, user, issued };
}

test("conversion controls stay off by default; explicit stage changes enforce admission and preserve original credentials", async () => {
  assert.deepEqual(await readAccessPolicy(), { mode: "open", revision: "initial" });
  assert.equal((await sql`SELECT 1 FROM settings WHERE key='customer-access.policy'`).length, 0, "reading must not enable or write a policy");
  const anonymous = await upsertMcpProfile({ ...answers, source: "mcp" });
  const free = await fixture("free");
  const paid = await fixture("paid");
  const internal = await fixture("internal");
  const spareUser = (await createCustomerUser({ customer_id: free.customer.id, reason: "test" }, "test"))!;
  const freeCode = await createActivationCode(spareUser.id, { expires_at: new Date(Date.now()+3600000).toISOString(), reason: "test" }, "test");
  assert.equal((await call(T.latest, {}, anonymous.token)).status, 200);
  assert.equal((await call(T.latest, {}, free.issued.token)).status, 200);
  assert.equal((await call(T.latest, {}, "yuanjian_test_token")).status, 200);
  const headers = await adminHeaders();
  const url = "/api/admin/customer-access/policy";
  const payload = { mode: "authorized", revision: "initial", reason: "isolated transition", confirmed: true };
  assert.equal((await app.inject({ method: "PUT", url, payload })).statusCode, 401);
  assert.equal((await app.inject({ method: "PUT", url, headers: { cookie: headers.cookie }, payload })).statusCode, 403);
  assert.equal((await app.inject({ method: "PUT", url, headers, payload: { ...payload, confirmed: false } })).statusCode, 400);
  async function change(mode: string) {
    const current = await readAccessPolicy();
    const result = await app.inject({ method: "PUT", url, headers, payload: { ...payload, mode, revision: current.revision } });
    assert.equal(result.statusCode,200);
  }
  await change("authorized");
  assert.equal((await app.inject({ method: "PUT", url, headers, payload })).statusCode, 409, "stale editor cannot overwrite another stage");
  assert.equal((await call(T.latest, {}, anonymous.token)).status, 401);
  assert.equal((await call(T.latest, {}, "yuanjian_test_token")).status, 403);
  assert.notEqual((await call(T.latest, { window: "30d" }, free.issued.token)).result.isError, true);
  const start = (await call(O.start)).result.structuredContent;
  assert.deepEqual(start.accessChoice.options.map((x: { id: string }) => x.id), ["activation"]);
  assert.equal(start.anonymousTokenTool, null);
  const closedConfirm = await call(O.confirm, answers);
  assert.ok(closedConfirm.error || closedConfirm.result?.isError, "cached anonymous tool cannot mint after closing");
  assert.equal((await app.inject({ method: "POST", url: "/api/site/mcp-profile", payload: answers })).statusCode, 401);
  assert.equal((await app.inject({ method: "GET", url: "/api/site/mcp-access" })).json().anonymous, false);
  const existing = await app.inject({ method: "GET", url: "/api/site/mcp-access", headers: { cookie: `yuaneye_mcp_profile=${free.issued.token}` } });
  assert.equal(existing.json().hasProfile, true);
  await change("paid");
  assert.equal((await call(T.latest, {}, free.issued.token)).status, 401);
  assert.equal((await call(T.latest, {}, paid.issued.token)).status, 200);
  assert.equal((await call(T.latest, {}, internal.issued.token)).status, 200);
  assert.equal((await call(O.redeem, { ...answers, activation_code: freeCode.code })).result.isError, true);
  assert.equal((await sql`SELECT redeemed_at FROM access_activation_codes WHERE user_id=${spareUser.id}`)[0]!.redeemed_at, null);
  const overview = await customerMonitoring({ customer_id: free.customer.id });
  assert.equal(overview.tokens.plan_restricted, 1);
  assert.ok(overview.recent.some(r => r.error_code === "paid_authorization_required"));
  const staticDenials = await customerMonitoring({ scope: "static-config", outcome: "denied" });
  assert.ok(staticDenials.recent.some(r => r.error_code === "static_credentials_disabled" && r.credential_kind === "static-config"));
  const grantUrl = `/api/admin/customer-access/customers/${free.customer.id}/grant`;
  const converted = await app.inject({ method: "PUT", url: grantUrl, headers, payload: { ...grant, plan_code: "paid", authorization_ref: "TEST-ORDER-1" } });
  assert.equal(converted.statusCode, 200);
  assert.equal((await call(T.latest, {}, free.issued.token)).status, 200, "conversion retains the user's existing token");
  const renewed = await app.inject({ method: "PUT", url: grantUrl, headers, payload: grant });
  assert.equal(renewed.json().plan_code,"paid","older renewal callers must not silently downgrade the plan");
  await sql`UPDATE access_grants SET ends_at=now()-interval '1 second' WHERE customer_id=${free.customer.id}`;
  assert.equal((await call(T.latest, {}, free.issued.token)).status,401);
  await app.inject({ method: "PUT", url: grantUrl, headers, payload: grant });
  assert.equal((await call(T.latest, {}, free.issued.token)).status,200);
  await sql`UPDATE mcp_profiles SET revoked_at=now() WHERE id=${free.issued.profile_id}`;
  await app.inject({ method: "PUT", url: grantUrl, headers, payload: grant });
  assert.equal((await call(T.latest, {}, free.issued.token)).status,401,"renewal cannot restore a revoked token");
  await change("open");
  assert.equal((await call(T.latest, {}, anonymous.token)).status,200);
  assert.equal((await call(T.latest, {}, "yuanjian_test_token")).status,200);
  assert.equal((await call(T.latest, {}, free.issued.token)).status,401);
  const convertedUser = (await createCustomerUser({ customer_id: paid.customer.id, reason: "verified owner, convert anonymous user" }, "test"))!;
  assert.equal((await app.inject({ method: "POST", url: `/api/admin/customer-access/users/${convertedUser.id}/bind`, headers, payload: { profile_id: anonymous.profile.id, reason: "verified owner, retain original token" } })).statusCode, 200);
  await change("paid");
  assert.equal((await call(T.latest, { window: "30d" }, anonymous.token)).status, 200, "bound anonymous token inherits the customer's authorization without reissuing");
  await change("open");
  const audit = await sql`SELECT action,reason FROM audit_log WHERE action IN ('customer-access.policy','customer.grant')`;
  assert.ok(audit.length >= 7 && audit.every(r=>r.reason));
});

test("invalid commercial grants cannot be saved, and unreadable policy never reopens access", async () => {
  const headers = await adminHeaders();
  const free = await fixture("free");
  const url = `/api/admin/customer-access/customers/${free.customer.id}/grant`;
  for (const override of [{ plan_code: "paid", authorization_ref: null }, { plan_code: "paid", authorization_ref: "TEST", ends_at: null }, { plan_code: "internal", authorization_ref: "" }]) {
    assert.equal((await app.inject({ method: "PUT", url, headers, payload: { ...grant, ...override } })).statusCode,400);
  }
  const before = (await sql`SELECT value FROM settings WHERE key='customer-access.policy'`)[0]!.value;
  try {
    await sql`UPDATE settings SET value='{"mode":"invalid","revision":"test"}' WHERE key='customer-access.policy'`;
    assert.equal((await call(T.latest, {}, "yuanjian_test_token")).status,503);
    assert.equal((await app.inject({ method: "GET", url: "/api/site/mcp-access" })).statusCode,503);
    assert.equal((await app.inject({ method: "POST", url: "/api/site/mcp-profile", remoteAddress: "203.0.113.1", payload: answers })).statusCode,503);
  } finally { await sql`UPDATE settings SET value=${sql.json(before)} WHERE key='customer-access.policy'`; }
});
