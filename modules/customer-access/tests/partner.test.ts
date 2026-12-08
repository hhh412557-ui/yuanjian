import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { sql, closeDb } from "@yuanjian/backend/db";
import { installModules } from "@yuanjian/backend/modules";
import { MCP_TOOL_NAMES as T } from "@yuanjian/contracts/mcp";
import { registerMcp } from "../../../apps/api/src/routes/mcp.ts";
import { registerPartner } from "../../../apps/api/src/routes/partner.ts";
import customerAccess from "../server.ts";

const SECRET = "ym_test_secret_0123456789abcdef";
const OTHER = "other_test_secret_0123456789abcdef";
process.env.PARTNER_KEYS = `yuanming:${SECRET}:*;other:${OTHER}:*`;
process.env.PARTNER_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.PARTNER_DEFAULT_MAX_WINDOW = "7d";
process.env.PARTNER_DEFAULT_TOOLS = "latest,search,hot,story,daily";
process.env.PARTNER_DEFAULT_PLAN = "free";

const app = Fastify();
installModules([customerAccess]);
registerPartner(app);
registerMcp(app);
after(async () => { await app.close(); await closeDb(); });

let address = 0;
async function partner(method: "GET" | "POST", url: string, payload?: Record<string, unknown>, secret = SECRET) {
  return app.inject({ method, url, headers: { authorization: `Bearer ${secret}` }, payload });
}

async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const response = await app.inject({ method: "POST", url: "/api/mcp", remoteAddress: `198.51.100.${++address}`,
    headers: { host: "localhost", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
  const data = response.body.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? response.body;
  return { status: response.statusCode, result: JSON.parse(data).result };
}

const ref = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;

test("首次取 key 建档并签发，重复调用返回同一把", async () => {
  const userRef = ref("YM-U");
  const customerRef = ref("YM-CUST");
  const first = await partner("POST", "/api/partner/v1/keys", { external_user_ref: userRef, external_customer_ref: customerRef, themes: ["ai-agents", "sec-ransomware"] });
  assert.equal(first.statusCode, 200, first.body);
  const issued = first.json();
  assert.equal(issued.token_state, "issued");
  assert.match(issued.key, /^yuanjian_/);
  assert.equal(issued.grant.max_window, "7d");
  assert.equal(issued.grant.plan_code, "free");
  assert.equal(issued.grant.allowed_tools.length, 5);
  assert.equal(issued.mcp.url.endsWith("/api/mcp"), true);

  // 同一外部用户第二次来拿：不新建、不换 key。
  const second = await partner("POST", "/api/partner/v1/keys", { external_user_ref: userRef });
  assert.equal(second.statusCode, 200, second.body);
  assert.equal(second.json().token_state, "reissued");
  assert.equal(second.json().key, issued.key);
  assert.equal(second.json().profile_id, issued.profile_id);

  const rows = await sql`SELECT count(*)::int AS n FROM partner_bindings WHERE external_user_ref=${userRef}`;
  assert.equal(rows[0]!.n, 1, "同一外部用户只有一条绑定");

  // 明文只以密文形式存在，且密文不等于 key。
  const [profile] = await sql`SELECT token_sealed, source FROM mcp_profiles WHERE id=${issued.profile_id}`;
  assert.ok(String(profile!.token_sealed).startsWith("yj1."));
  assert.equal(String(profile!.token_sealed).includes(issued.key), false);
  assert.equal(profile!.source, "mcp");

  // 元明的授权码可能带 + / = 等字符：走请求体，不经过 URL 编码，也不用担心被访问日志记下来。
  const codeRef = `YM-CODE-${randomUUID()}/a+b=c`;
  const byCode = await partner("POST", "/api/partner/v1/keys", { external_user_ref: codeRef });
  assert.equal(byCode.statusCode, 200, byCode.body);
  const again = await partner("POST", "/api/partner/v1/keys", { external_user_ref: codeRef });
  assert.equal(again.json().key, byCode.json().key);
  const lookup = await partner("POST", "/api/partner/v1/keys/status", { external_user_ref: codeRef });
  assert.equal(lookup.json().external_user_ref, codeRef);
});

test("拿到的 key 就是 MCP Bearer，可直接取数", async () => {
  const userRef = ref("YM-U");
  const issued = (await partner("POST", "/api/partner/v1/keys", { external_user_ref: userRef, themes: ["ai-models"] })).json();
  const call = await tool(issued.key, T.latest, { window: "7d", limit: 2 });
  assert.notEqual(call.status, 401);
  assert.notEqual(call.result?.isError, true, JSON.stringify(call.result).slice(0, 300));
  // free 档位没有 30 天窗口，越权请求必须明确报错而不是静默降级（MCP 用 JSON-RPC，错误体在 result 里）。
  const wide = await tool(issued.key, T.latest, { window: "30d", limit: 2 });
  assert.ok(["forbidden", "invalid_request"].includes(wide.result?.structuredContent?.error?.code), JSON.stringify(wide.result).slice(0, 200));
});

test("轮换让旧 key 立即失效，吊销让新 key 也失效", async () => {
  const userRef = ref("YM-U");
  const issued = (await partner("POST", "/api/partner/v1/keys", { external_user_ref: userRef })).json();

  const rotated = await partner("POST", "/api/partner/v1/keys/rotate", { external_user_ref: userRef, reason: "user_reinstall" });
  assert.equal(rotated.statusCode, 200, rotated.body);
  const fresh = rotated.json();
  assert.notEqual(fresh.key, issued.key);
  assert.equal((await tool(issued.key, T.latest, { limit: 1 })).status, 401, "旧 key 立即 401");
  assert.notEqual((await tool(fresh.key, T.latest, { limit: 1 })).status, 401, "新 key 可用");

  const status = await partner("POST", "/api/partner/v1/keys/status", { external_user_ref: userRef });
  assert.equal(status.json().usable, true);
  assert.equal(status.json().key_state, "active");
  assert.equal("key" in status.json(), false, "查状态不返回明文");

  const revoked = await partner("POST", "/api/partner/v1/keys/revoke", { external_user_ref: userRef, reason: "unsubscribed" });
  assert.equal(revoked.json().revoked, true);
  assert.equal((await tool(fresh.key, T.latest, { limit: 1 })).status, 401);
  assert.equal((await partner("POST", "/api/partner/v1/keys/status", { external_user_ref: userRef })).json().usable, false);
});

test("跨外部账号不能改写归属，密钥与来源也要对得上", async () => {
  const userRef = ref("YM-U");
  const first = (await partner("POST", "/api/partner/v1/keys", { external_user_ref: userRef, external_customer_ref: "YM-CUST-A" })).json();
  const crossed = await partner("POST", "/api/partner/v1/keys", { external_user_ref: userRef, external_customer_ref: "YM-CUST-B" });
  assert.equal(crossed.statusCode, 409, crossed.body);
  assert.equal(crossed.json().code, "customer_ref_mismatch");

  // 另一个合作方看不到也不受影响。
  const other = await partner("POST", "/api/partner/v1/keys", { external_user_ref: userRef }, OTHER);
  assert.equal(other.statusCode, 200);
  assert.notEqual(other.json().key, first.key, "不同合作方各自签发，互不覆盖");

  assert.equal((await partner("POST", "/api/partner/v1/keys", { external_user_ref: ref("X") }, "wrong_secret_0123456789abcdef")).statusCode, 401);
  const anonymous = await app.inject({ method: "POST", url: "/api/partner/v1/keys", payload: { external_user_ref: ref("X") } });
  assert.equal(anonymous.statusCode, 401);
});

test("授权码格式不合规范时直接拒绝，不落任何绑定", async () => {
  for (const bad of ["short", "YM CODE 12", "元明-CODE-1234", "A".repeat(81)]) {
    const res = await partner("POST", "/api/partner/v1/keys", { external_user_ref: bad });
    assert.equal(res.statusCode, 400, `${bad} 应被拒绝`);
    assert.equal(res.json().code, "invalid_request");
  }
  const [row] = await sql`SELECT count(*)::int AS n FROM partner_bindings WHERE external_user_ref=${"short"}`;
  assert.equal(row!.n, 0);
});

test("用量按外部账号聚合，只回计数不回内容", async () => {
  const customerRef = ref("YM-CUST");
  const issued = (await partner("POST", "/api/partner/v1/keys", { external_user_ref: ref("YM-U"), external_customer_ref: customerRef })).json();
  await tool(issued.key, T.latest, { limit: 1 });
  const usage = await partner("GET", `/api/partner/v1/usage?days=7&external_customer_ref=${encodeURIComponent(customerRef)}`);
  assert.equal(usage.statusCode, 200, usage.body);
  const row = usage.json().rows.find((item: { external_customer_ref: string }) => item.external_customer_ref === customerRef);
  assert.ok(row, "用量里能看到这个外部账号");
  assert.ok(row.calls >= 1);
  assert.equal("items" in row, false, "不返回任何情报内容");
});
