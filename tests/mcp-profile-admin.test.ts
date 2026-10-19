import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MCP_ONBOARDING_TOOL_NAMES, MCP_TOOLS } from "@yuanjian/contracts/mcp";

process.env.ADMIN_PASSWORD = "acceptance-only-admin-password";
process.env.MCP_TOKENS = "";
process.env.MODEL_CALLS_ENABLED = "false";
process.env.COLLECT_ENABLED = "false";
const { buildApp } = await import("../apps/api/src/app.ts");
const { sql, closeDb } = await import("@yuanjian/backend/db");
const { stopBoss } = await import("@yuanjian/backend/jobs/queue");
const app = await buildApp();
const base = await app.listen({ host: "127.0.0.1", port: 0 });
after(async () => { app.server.closeAllConnections(); await app.close(); await stopBoss(); await closeDb(); });
const survey = { focus: ["ai-practice"], goal: ["overview"], depth: "standard", cadence: "daily" };
const issue = () => app.inject({ method: "POST", url: "/api/site/mcp-profile", payload: { themes: ["ai-models"], survey } });
const cookieFor = (token: string) => `yuaneye_mcp_profile=${token}`;
async function clientFor(token?: string) {
  const client = new Client({ name: "profile-acceptance", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), {
    requestInit: { headers: token ? { authorization: `Bearer ${token}` } : {} },
  }));
  return client;
}
async function denied(token: string) {
  const response = await fetch(`${base}/api/mcp`, { method: "POST", headers: {
    authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream",
  }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
  assert.equal(response.status, 401);
  const profile = await app.inject({ method: "GET", url: "/api/site/mcp-profile", headers: { cookie: cookieFor(token) } });
  assert.equal(profile.statusCode, 404);
  assert.match(String(profile.headers["set-cookie"]), /Max-Age=0/);
}
async function admin() {
  const login = await app.inject({ method: "POST", url: "/api/auth/password", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: new URLSearchParams({ password: process.env.ADMIN_PASSWORD!, return: "/admin" }).toString() });
  assert.equal(login.statusCode, 303);
  const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
  const me = await app.inject({ method: "GET", url: "/api/admin/me", headers: { cookie } });
  assert.equal(me.statusCode, 200);
  return { cookie, "x-csrf-token": me.json().csrf as string };
}

test("web credentials support MCP; admin rotation, revocation and deletion invalidate credentials and audit without secrets", async () => {
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/mcp-profiles" })).statusCode, 401);
  const created = await issue();
  assert.equal(created.statusCode, 201);
  const { token, profileId } = created.json();
  assert.match(String(created.headers["set-cookie"]), /HttpOnly/);
  const headers = await admin();
  const list = await app.inject({ method: "GET", url: "/api/admin/mcp-profiles", headers });
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().rows.find((r: { id: string }) => r.id === profileId).status, "active");
  assert.ok(!list.body.includes(token));
  assert.ok(!list.body.includes("token_hash"));
  const endpoint = `/api/admin/mcp-profiles/${profileId}`;
  assert.equal((await app.inject({ method: "POST", url: `${endpoint}/revoke`, headers: { cookie: headers.cookie }, payload: { reason: "test" } })).statusCode, 403);
  const client = await clientFor(token);
  try { assert.equal((await client.listTools()).tools.length, MCP_TOOLS.length); } finally { await client.close(); }
  const rotate = await app.inject({ method: "POST", url: `${endpoint}/rotate`, headers, payload: { reason: "acceptance rotation" } });
  assert.equal(rotate.statusCode, 200);
  const next = rotate.json().token;
  assert.ok(typeof next === "string" && next !== token);
  await denied(token);
  const renewed = await clientFor(next);
  try { assert.equal((await renewed.listTools()).tools.length, MCP_TOOLS.length); } finally { await renewed.close(); }
  assert.equal((await app.inject({ method: "POST", url: `${endpoint}/revoke`, headers, payload: { reason: "acceptance revoke" } })).statusCode, 200);
  await denied(next);
  const restored = await app.inject({ method: "POST", url: `${endpoint}/rotate`, headers, payload: { reason: "acceptance restore" } });
  const finalToken = restored.json().token;
  assert.equal(restored.json().profile.status, "active");
  assert.equal((await app.inject({ method: "DELETE", url: endpoint, headers, payload: { reason: "acceptance delete" } })).statusCode, 200);
  await denied(finalToken);
  assert.equal((await app.inject({ method: "DELETE", url: endpoint, headers, payload: { reason: "already deleted" } })).statusCode, 404);
  const logs = await sql`SELECT action, reason, before, after FROM audit_log WHERE subject = ${`mcp-profile:${profileId}`} ORDER BY id`;
  assert.deepEqual(logs.map(r => r.action), ["mcp-profile.rotate", "mcp-profile.revoke", "mcp-profile.rotate", "mcp-profile.delete"]);
  assert.ok(logs.every(r => r.reason));
  for (const raw of [token, next, finalToken]) assert.ok(!JSON.stringify(logs).includes(raw));
});

test("admin rejects empty or oversized reasons before mutating a profile", async () => {
  const created = (await issue()).json();
  const headers = await admin();
  for (const reason of ["  ", "a".repeat(501)]) {
    const response = await app.inject({ method: "POST", url: `/api/admin/mcp-profiles/${created.profileId}/revoke`, headers, payload: { reason } });
    assert.equal(response.statusCode, 400);
  }
  const [row] = await sql`SELECT revoked_at FROM mcp_profiles WHERE id = ${created.profileId}`;
  assert.equal(row!.revoked_at, null);
});

test("MCP initialization issues a database credential accepted by the browser profile endpoint", async () => {
  const client = await clientFor();
  try {
    const tools = (await client.listTools()).tools.map(t => t.name).sort();
    assert.deepEqual(tools, Object.values(MCP_ONBOARDING_TOOL_NAMES).sort());
    const response = await client.callTool({ name: MCP_ONBOARDING_TOOL_NAMES.confirm, arguments: { themes: ["ai-models"], survey, label: "MCP acceptance" } });
    assert.ok(!response.isError);
    const result = response.structuredContent as { token: string; profileId: string };
    assert.ok(typeof result.token === "string");
    const profile = await app.inject({ method: "GET", url: "/api/site/mcp-profile", headers: { authorization: `Bearer ${result.token}` } });
    assert.equal(profile.statusCode, 200);
    assert.equal(profile.json().source, "mcp");
    assert.equal(profile.json().profileId, result.profileId);
  } finally { await client.close(); }
});
