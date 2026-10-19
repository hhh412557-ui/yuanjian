// Full browser acceptance against a disposable *_test database and a fresh web build.
// Run: DATABASE_URL=postgres://.../yuanjian_browser_test node scripts/acceptance-profiles.ts
import "../tests/setup.ts";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { startWebServer } from "../apps/web/tests/web-server.ts";
process.env.ADMIN_PASSWORD = "browser-acceptance-only-password";
process.env.MCP_TOKENS = "";
process.env.COLLECT_ENABLED = "false";
process.env.MODEL_CALLS_ENABLED = "false";
const { buildApp } = await import("../apps/api/src/app.ts");
const { closeDb, sql } = await import("@yuanjian/backend/db");
const { stopBoss } = await import("@yuanjian/backend/jobs/queue");
const app = await buildApp();
await app.ready();
const server = await startWebServer(app.server);
const browser = await chromium.launch({ headless: true });
const reader = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const operator = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await reader.newPage();
const admin = await operator.newPage();
const errors: string[] = [];
for (const p of [page, admin]) p.on("pageerror", e => errors.push(e.message));
const out = ".cache/acceptance-20261019";
await mkdir(out, { recursive: true });
let profileId: string | undefined;
async function createProfile() {
  await page.getByRole("button", { name: /AI 产品与技术/ }).click();
  await page.getByRole("button", { name: "下一步" }).click();
  await expect(page.getByRole("button", { name: "下一步" })).toBeDisabled();
  for (const name of [/快速了解行业变化/, /识别风险与合规事项/]) await page.getByRole("button", { name }).click();
  for (const name of [/快速了解行业变化/, /识别风险与合规事项/]) await expect(page.getByRole("button", { name })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "下一步" }).click();
  const pending = page.waitForResponse(r => r.url().endsWith("/api/site/mcp-profile") && r.request().method() === "POST");
  await page.getByRole("button", { name: "确认主题并开始阅读" }).click();
  const response = await pending;
  assert.equal(response.status(), 201);
  const result = await response.json();
  profileId = result.profileId;
  assert.deepEqual(result.survey.goal, ["overview", "risk"]);
  await expect(page.getByText("专属 MCP Token 已生成", { exact: true })).toBeVisible();
  assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(result.token));
  assert.ok((await reader.cookies()).some(c => c.name === "yuaneye_mcp_profile" && c.httpOnly));
  await page.getByRole("button", { name: "进入元见" }).click();
  await expect(page.getByText("先选你关心的，再开始阅读。", { exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("yuaneye-onboarding-v2")!).phase)).toBe("complete");
  return result.token as string;
}
async function action(name: string, confirm: string) {
  const row = admin.getByRole("row").filter({ hasText: profileId! });
  await row.getByRole("button", { name, exact: true }).click();
  const dialog = admin.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: confirm, exact: true })).toBeDisabled();
  await dialog.getByRole("textbox").fill(`browser acceptance ${name}`);
  const pending = admin.waitForResponse(r => r.url().includes(`/api/admin/mcp-profiles/${profileId}`) && ["POST", "DELETE"].includes(r.request().method()));
  await dialog.getByRole("button", { name: confirm, exact: true }).click();
  const response = await pending;
  assert.equal(response.status(), 200);
  await expect(dialog).toHaveCount(0);
  return response.json();
}
async function invalid(token: string) {
  const response = await fetch(`${server.origin}/api/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
  assert.equal(response.status, 401);
}
try {
  await page.goto(server.origin);
  const token = await createProfile();
  await admin.goto(`${server.origin}/admin/mcp-profiles`);
  await admin.getByLabel("管理员密码").fill(process.env.ADMIN_PASSWORD!);
  await admin.getByRole("button", { name: "登录", exact: true }).click();
  await expect(admin.getByRole("heading", { name: "主题 Token", exact: true })).toBeVisible();
  await expect(admin.getByRole("row").filter({ hasText: profileId! })).toBeVisible();
  assert.ok(!(await admin.locator("body").innerText()).includes(token));
  const rotated = await action("轮换", "生成");
  await invalid(token);
  assert.equal((await fetch(`${server.origin}/api/site/mcp-profile`, { headers: { authorization: `Bearer ${rotated.token}` } })).status, 200);
  await expect(admin.getByText("本次轮换生成的 Token", { exact: true })).toBeVisible();
  await admin.reload();
  await expect(admin.getByText("本次轮换生成的 Token", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("先选你关心的，再开始阅读。", { exact: true })).toBeVisible();
  await expect.poll(async () => (await reader.cookies()).some(c => c.name === "yuaneye_mcp_profile")).toBe(false);
  await action("撤销", "撤销");
  await invalid(rotated.token);
  await expect(admin.getByRole("row").filter({ hasText: profileId! }).getByText("已撤销", { exact: true })).toBeVisible();
  await admin.screenshot({ path: `${out}/admin-revoked.png`, fullPage: true });
  const restored = await action("重新生成", "生成");
  await admin.getByRole("button", { name: "隐藏", exact: true }).click();
  await reader.addCookies([{ name: "yuaneye_mcp_profile", value: restored.token, url: server.origin, httpOnly: true, sameSite: "Lax" }]);
  await page.evaluate(() => localStorage.setItem("yuaneye-onboarding-v2", JSON.stringify({ phase: "complete", topics: ["ai-models"] })));
  await page.reload();
  await expect(page.getByText("先选你关心的，再开始阅读。", { exact: true })).toHaveCount(0);
  await action("删除", "删除");
  await invalid(restored.token);
  await page.reload();
  await expect(page.getByText("先选你关心的，再开始阅读。", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("yuaneye-onboarding-v2")!).phase)).toBe("picker");
  await page.screenshot({ path: `${out}/questionnaire-reset.png`, fullPage: true });
  await expect(admin.getByRole("row").filter({ hasText: profileId! })).toHaveCount(0);
  const logs = await sql`SELECT action FROM audit_log WHERE subject = ${`mcp-profile:${profileId}`} ORDER BY id`;
  assert.deepEqual(logs.map(r => r.action), ["mcp-profile.rotate", "mcp-profile.revoke", "mcp-profile.rotate", "mcp-profile.delete"]);
  assert.deepEqual(errors, []);
  console.log("PASS: questionnaire multiselect, admin login/list/rotate/revoke/restore/delete, browser reset, cookie/localStorage, audit; no page errors.");
} finally {
  await browser.close();
  await server.stop();
  await app.close();
  await stopBoss();
  await closeDb();
}
