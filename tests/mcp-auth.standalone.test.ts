import "./setup.ts";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { after, test } from "node:test";
import Fastify from "fastify";
import { MCP_ONBOARDING_TOOL_NAMES, MCP_TOOL_NAMES } from "@yuanjian/contracts/mcp";

process.env.MCP_TOKENS = "Alice:yuanjian_aaa:vulnerability|threat-intel;Bob:yuanjian_bbb:ai-products;Carol:yuanjian_all:*";
const { registerMcp } = await import("../apps/api/src/routes/mcp.ts");

const records: string[] = [];
const stream = new Writable({ write(chunk, _encoding, callback) { records.push(String(chunk)); callback(); } });
const app = Fastify({ logger: { level: "info", stream } });
registerMcp(app);
after(() => app.close());

const initialize = (id: number) => ({ jsonrpc: "2.0", id, method: "initialize", params: {
  protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "auth-check", version: "1.0.0" },
} });

function resultBody(body: string) {
  const data = body.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
  return JSON.parse(data ?? body) as { result?: { instructions?: string; tools?: Array<{ name: string }>; content?: Array<{ text?: string }>; structuredContent?: Record<string, unknown> } };
}

async function post(payload: Record<string, unknown>, authorization?: string) {
  return await app.inject({ method: "POST", url: "/api/mcp", headers: {
    host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream",
    ...(authorization ? { authorization } : {}),
  }, payload: JSON.stringify(payload) });
}

test("MCP bootstraps topics without a token, then binds an authenticated caller profile", async () => {
  const noToken = await post(initialize(1));
  assert.equal(noToken.statusCode, 200, noToken.body);
  const bootstrap = resultBody(noToken.body);
  assert.match(bootstrap.result?.instructions ?? "", /首次使用问卷/);
  assert.match(bootstrap.result?.instructions ?? "", /匿名体验和激活码授权两种选择/);
  assert.match(bootstrap.result?.instructions ?? "", /无需激活码或客户身份/);
  assert.match(bootstrap.result?.instructions ?? "", /漏洞与补丁/);
  assert.match(bootstrap.result?.instructions ?? "", /yuanjian_redeem_customer_token/);

  const onboardingTools = await post({ jsonrpc: "2.0", id: 15, method: "tools/list", params: {} });
  assert.equal(onboardingTools.statusCode, 200, onboardingTools.body);
  assert.deepEqual((resultBody(onboardingTools.body).result?.tools ?? []).map((tool) => tool.name).sort(), Object.values(MCP_ONBOARDING_TOOL_NAMES).sort());

  const questionnaire = await post({ jsonrpc: "2.0", id: 16, method: "tools/call", params: { name: MCP_ONBOARDING_TOOL_NAMES.start, arguments: {} } });
  assert.equal(questionnaire.statusCode, 200, questionnaire.body);
  const questionnaireResult = resultBody(questionnaire.body).result;
  const questionnaireText = questionnaireResult?.content?.map((item) => item.text ?? "").join("\n") ?? "";
  assert.match(questionnaireText, /第 1 问请选择接入方式/);
  assert.match(questionnaireText, /不要自动降级为匿名/);
  assert.match(questionnaireText, /相关主题/);
  assert.match(questionnaireText, /阅读目标/);
  assert.match(questionnaireText, /信息深度/);
  assert.match(questionnaireText, /阅读频率/);
  assert.match(questionnaireText, /安全研究、报告与工具.*可复现的技术分析/);
  const survey = questionnaireResult?.structuredContent?.survey as { focus: unknown[]; goals: unknown[]; depths: unknown[]; cadences: unknown[]; themes: unknown[] };
  assert.ok(survey.focus.length && survey.goals.length && survey.depths.length && survey.cadences.length && survey.themes.length);
  assert.equal(questionnaireResult?.structuredContent?.customerTokenTool, MCP_ONBOARDING_TOOL_NAMES.redeem);
  assert.equal(questionnaireResult?.structuredContent?.anonymousTokenTool, MCP_ONBOARDING_TOOL_NAMES.confirm);
  assert.equal((questionnaireResult?.structuredContent?.customerInfo as { required: boolean }).required, false);

  const wrongToken = await post(initialize(2), "Bearer wrong-token");
  assert.equal(wrongToken.statusCode, 401);
  assert.equal(wrongToken.headers["www-authenticate"], 'Bearer realm="mcp"');

  const alice = await post(initialize(3), "Bearer yuanjian_aaa");
  assert.equal(alice.statusCode, 200, alice.body);
  const aliceBody = resultBody(alice.body);
  assert.match(aliceBody.result?.instructions ?? "", /vulnerability.*threat-intel/);

  const tools = await post({ jsonrpc: "2.0", id: 4, method: "tools/list", params: {} }, "Bearer yuanjian_aaa");
  assert.equal(tools.statusCode, 200, tools.body);
  const names = (resultBody(tools.body).result?.tools ?? []).map((tool) => tool.name).sort();
  assert.deepEqual(names, Object.values(MCP_TOOL_NAMES).sort());

  const bob = await post(initialize(5), "Bearer yuanjian_bbb");
  assert.equal(bob.statusCode, 200, bob.body);
  assert.match(resultBody(bob.body).result?.instructions ?? "", /ai-products/);

  // 通配 token（MCP_TOKENS 里写 `*`）：工具全开，且不声明任何优先关注方向 —— 等价于无限制调用。
  const carol = await post(initialize(6), "Bearer yuanjian_all");
  assert.equal(carol.statusCode, 200, carol.body);
  assert.doesNotMatch(resultBody(carol.body).result?.instructions ?? "", /当前调用者优先关注/);
  const carolTools = await post({ jsonrpc: "2.0", id: 7, method: "tools/list", params: {} }, "Bearer yuanjian_all");
  assert.deepEqual((resultBody(carolTools.body).result?.tools ?? []).map((tool) => tool.name).sort(), Object.values(MCP_TOOL_NAMES).sort());

  await new Promise<void>((resolve) => setImmediate(resolve));
  const logText = records.join("");
  assert.match(logText, /"caller":"Alice"/);
  assert.match(logText, /"caller":"Bob"/);
  assert.doesNotMatch(logText, /yuanjian_aaa|yuanjian_bbb|yuanjian_all/);
});

test("window=30d/all is gated to unrestricted (wildcard) tokens", async () => {
  const call = (id: number, authorization: string) => post({
    jsonrpc: "2.0", id, method: "tools/call",
    params: { name: "yuanjian_get_latest", arguments: { window: "all", limit: 3 } },
  }, authorization);
  const body = (response: { body: string }) => JSON.parse(response.body.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? "{}") as {
    result?: { isError?: boolean; structuredContent?: { error?: { code?: string; message?: string } } };
  };

  // 主题限定 token：参数枚举放行，但网关明确拒绝，不许悄悄降级成 7 天。
  const denied = body(await call(20, "Bearer yuanjian_aaa"));
  assert.equal(denied.result?.isError, true);
  assert.equal(denied.result?.structuredContent?.error?.code, "invalid_request");
  assert.match(denied.result?.structuredContent?.error?.message ?? "", /不限期 token/);

  // 通配 token：通过网关，继续走取数（测试环境没有可用数据库，落到 internal_error 即为放行）。
  const allowed = body(await call(21, "Bearer yuanjian_all"));
  assert.notEqual(allowed.result?.structuredContent?.error?.code, "invalid_request");
});
