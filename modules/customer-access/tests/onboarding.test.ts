import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import Fastify from "fastify";
import { sql, closeDb } from "@yuanjian/backend/db";
import { installModules } from "@yuanjian/backend/modules";
import { findMcpProfileByToken } from "@yuanjian/backend/mcp-profile";
import { MCP_ONBOARDING_TOOL_NAMES as O, MCP_TOOL_NAMES as T } from "@yuanjian/contracts/mcp";
import { registerMcp } from "../../../apps/api/src/routes/mcp.ts";
import { registerMcpProfile } from "../../../apps/api/src/routes/mcp-profile.ts";
import { createCustomer, createCustomerUser, createActivationCode, resolveCustomerAccess } from "../backend.ts";
import { customerMonitoring } from "../monitoring.ts";
import customerAccess from "../server.ts";

installModules([customerAccess]);
const app = Fastify();
registerMcp(app);
registerMcpProfile(app);
after(async () => { await app.close(); await closeDb(); });
const answers = { themes: ["ai-products"], survey: { focus: ["ai-practice"], goal: ["overview"], depth: "standard", cadence: "daily" } };
let address = 0;
async function call(name: string, args: Record<string, unknown>, token?: string) {
  const response = await app.inject({ method: "POST", url: "/api/mcp", remoteAddress: `192.0.2.${++address}`,
    headers: { host: "localhost", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
  const data = response.body.split("\n").find(line => line.startsWith("data: "))?.slice(6) ?? response.body;
  return { response, result: JSON.parse(data).result };
}
async function activation() {
  const customer = (await createCustomer({ owner_ref: "optional-onboarding-test", ledger_ref: "", reason: "test",
    starts_at: new Date(Date.now() - 60_000).toISOString(), ends_at: new Date(Date.now() + 86400_000).toISOString(),
    max_window: "30d", allowed_tools: [T.latest] }, "test"))!;
  const user = (await createCustomerUser({ customer_id: customer.id, reason: "test" }, "test"))!;
  const code = await createActivationCode(user.id, { expires_at: new Date(Date.now() + 3600_000).toISOString(), reason: "test" }, "test");
  return { customer, user, code: code.code };
}
const profileCount = async () => Number((await sql`SELECT count(*) AS n FROM mcp_profiles`)[0]!.n);

test("anonymous questionnaire issues a monitored basic credential without a customer or code", async () => {
  const start = (await call(O.start, {})).result.structuredContent;
  assert.deepEqual(start.accessChoice.options.map((item: { id: string }) => item.id), ["anonymous", "activation"]);
  assert.equal(start.customerInfo.required, false);
  const before = await profileCount();
  assert.equal((await call(O.confirm, { themes: answers.themes })).result.isError, true, "incomplete survey cannot issue a credential");
  assert.equal((await call(O.confirm, { ...answers, themes: ["*"] })).result.isError, true);
  assert.equal((await call(O.confirm, { ...answers, max_window: "all" })).result.isError, true);
  assert.equal(await profileCount(), before);
  const issued = (await call(O.confirm, answers)).result;
  assert.notEqual(issued.isError, true);
  const { token, profileId, accessMode } = issued.structuredContent;
  assert.equal(accessMode, "anonymous");
  assert.ok(await findMcpProfileByToken(token));
  assert.equal(await resolveCustomerAccess(profileId), null);
  assert.equal((await call(T.latest, { window: "7d" }, token)).result.isError, undefined);
  assert.equal((await call(T.latest, { window: "30d" }, token)).result.structuredContent.error.code, "invalid_request");
  const report = await customerMonitoring({ origin: "legacy" });
  assert.ok(report.recent.some(row => row.profile_id === profileId), "new anonymous calls enter monitoring");
  await sql`UPDATE mcp_profiles SET revoked_at=now() WHERE id=${profileId}`;
  assert.equal((await call(T.latest, {}, token)).response.statusCode, 401);
});

test("activation code grants only configured permissions, once, with expiry enforced", async () => {
  const fixture = await activation();
  const before = await profileCount();
  const bad = await call(O.redeem, { ...answers, activation_code: "invalid-activation-code" });
  assert.equal(bad.result.isError, true);
  assert.equal(await profileCount(), before, "failed activation must not silently issue an anonymous token");
  const issued = (await call(O.redeem, { ...answers, activation_code: fixture.code })).result;
  assert.notEqual(issued.isError, true);
  const { token, profileId, grant } = issued.structuredContent;
  assert.equal(grant.max_window, "30d");
  assert.deepEqual(grant.allowed_tools, [T.latest]);
  assert.ok(await resolveCustomerAccess(profileId));
  assert.equal((await call(T.latest, { window: "30d" }, token)).result.isError, undefined);
  assert.equal((await call(T.latest, { window: "all" }, token)).result.structuredContent.error.code, "forbidden");
  assert.equal((await call(T.search, { q: "AI" }, token)).result.structuredContent.error.code, "forbidden");
  assert.equal((await call(O.redeem, { ...answers, activation_code: fixture.code })).result.isError, true);
  assert.equal(await profileCount(), before + 1);
  await sql`UPDATE access_grants SET ends_at=now()-interval '1 second' WHERE customer_id=${fixture.customer.id}`;
  assert.equal((await call(T.latest, {}, token)).response.statusCode, 401);
});

test("web questionnaire accepts anonymous or activation mode and keeps existing authorization on preference edits", async () => {
  const post = (payload: object, cookie?: string) => app.inject({ method: "POST", url: "/api/site/mcp-profile",
    remoteAddress: `192.0.2.${++address}`, headers: { host: "localhost", ...(cookie ? { cookie } : {}) }, payload });
  const anonymous = await post(answers);
  assert.equal(anonymous.statusCode, 201);
  assert.ok(anonymous.json().token);
  assert.match(String(anonymous.headers["set-cookie"]), /HttpOnly/);
  const before = await profileCount();
  for (const activation_code of ["", "invalid-activation-code"]) {
    const failed = await post({ ...answers, activation_code });
    assert.equal(failed.statusCode, 400);
    assert.equal(failed.json().token, undefined);
  }
  assert.equal(await profileCount(), before);
  const fixture = await activation();
  const activated = await post({ ...answers, activation_code: fixture.code, max_window: "all", allowed_tools: Object.values(T) });
  assert.equal(activated.statusCode, 201);
  const result = activated.json();
  assert.equal(result.accessMode, "activation");
  assert.equal(result.grant.max_window, "30d");
  assert.deepEqual(result.grant.allowed_tools, [T.latest]);
  const cookie = String(activated.headers["set-cookie"]).split(";")[0]!;
  const edited = await post(answers, cookie);
  assert.equal(edited.statusCode, 200);
  assert.equal(edited.json().issued, false);
  const access = await resolveCustomerAccess(result.profileId);
  assert.ok(access);
  assert.equal(access.maxWindow, "30d");
  assert.equal((await post({ ...answers, activation_code: fixture.code })).statusCode, 400);
  assert.equal(await profileCount(), before + 1);
});
