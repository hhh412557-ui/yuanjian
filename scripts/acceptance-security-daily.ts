// Uses a disposable *_test database, the real report composer/API and a built web server.
import "../tests/setup.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { startWebServer } from "../apps/web/tests/web-server.ts";
process.env.MODEL_CALLS_ENABLED = "false";
process.env.COLLECT_ENABLED = "false";
const { sql, closeDb } = await import("@yuanjian/backend/db");
const { stopBoss } = await import("@yuanjian/backend/jobs/queue");
const { buildApp } = await import("../apps/api/src/app.ts");
const { composeDaily } = await import("@yuanjian/backend/reports/compose");
const { beijingAt } = await import("@yuanjian/contracts/time");
const { EDITION_TIMES } = await import("@yuanjian/site");
const app = await buildApp(); await app.ready();
const server = await startWebServer(app.server);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors: string[] = [];
page.on("pageerror", e => errors.push(e.message));
const dir = ".cache/security-daily-20261019"; await mkdir(dir, { recursive: true });
const date = "2026-10-18";
try {
  await sql`INSERT INTO sources(id,name,kind,tier,participation_mode) VALUES ('security-browser','浏览器验收测试来源','rss','T1','editorial') ON CONFLICT(id) DO NOTHING`;
  const at = new Date(+beijingAt(date, EDITION_TIMES.daily) - 3600000);
  const rows = [
    { id: "browser-daily-ai", title: "AI 模型更新（验收样例）", category: "ai-models", body: "AI 模型更新。" },
    { id: "browser-daily-security", title: "边界设备漏洞出现攻击活动（验收样例）", category: "vulnerability", body: "厂商确认漏洞已被利用。厂商已发布修复补丁。" },
    { id: "browser-daily-policy", title: "数据安全通报发布（验收样例）", category: "security-advisory", body: "通报说明数据安全检查的适用范围。" },
  ];
  for (const r of rows) {
    const url = `https://example.org/${r.id}`;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,body_text,timeline_at,discovered_at) VALUES (${r.id},'security-browser',${r.id},${url},${r.title},${r.body},${at},${at}) ON CONFLICT(id) DO NOTHING`;
    await sql`INSERT INTO publications(article_id,source_id,title,summary,url,category,channel,score,selected,eligible,seat,visibility,timeline_at,discovered_at,sort_at,visible_after,body_mode) VALUES (${r.id},'security-browser',${r.title},${r.body},${url},${r.category},'news',85,true,true,true,'public',${at},${at},${at},${at},'summary') ON CONFLICT(article_id) DO NOTHING`;
  }
  await composeDaily(date, "refresh acceptance sample"); await composeDaily(date, "refresh acceptance sample", "security-daily");
  await page.goto(`${server.origin}/daily/${date}`);
  await expect(page.locator("#report-start")).toContainText("AI 日报");
  await expect(page.getByRole("heading", { name: rows[0]!.title })).toBeVisible();
  // Latest and dated routes must resolve to the same independently archived security issue.
  await page.getByRole("navigation", { name: "日报主题" }).getByRole("link", { name: "网安日报" }).click();
  await expect(page).toHaveURL(`${server.origin}/security-daily`);
  await expect(page.getByRole("status")).toContainText(date);
  await page.goto(`${server.origin}/security-daily/${date}`);
  await expect(page.locator("#report-start")).toContainText("网安 日报");
  await expect(page.getByRole("heading", { name: rows[1]!.title })).toBeVisible();
  await expect(page.getByText("来源报告已被利用：", { exact: true })).toBeVisible();
  assert.equal(await page.getByRole("heading", { name: rows[0]!.title }).count(), 0);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `${server.origin}/security-daily/${date}`);
  await expect(page.locator('link[type="application/rss+xml"][title="元见 网安日报"]')).toHaveAttribute("href", "/feed/security-daily.xml");
  await page.screenshot({ path: `${dir}/security-daily-desktop.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("navigation", { name: "日报主题" })).toBeVisible();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.screenshot({ path: `${dir}/security-daily-mobile.png`, fullPage: true });
  await page.goto(`${server.origin}/security-daily/archive`);
  await expect(page.locator(`a[href="/security-daily/${date}"]:visible`).first()).toBeVisible();
  assert.equal(await page.locator(`a[href="/daily/${date}"]`).count(), 0);
  await page.goto(`${server.origin}/security-daily/2026-02-30`);
  assert.ok(await page.getByText(/不存在|找不到|404/).count());
  const smoke = await promisify(execFile)(process.execPath, ["scripts/smoke.ts", "--base", server.origin], { env: { ...process.env, MCP_TOKEN: "yuanjian_test_token" }, maxBuffer: 1024 * 1024 });
  assert.match(smoke.stdout, /all checks passed/);
  assert.deepEqual(errors, []);
  console.log("PASS: independent dated AI/security issues, theme switch, source evidence, canonical/RSS, desktop/mobile, invalid date.");
} finally { await browser.close(); await server.stop(); await app.close(); await stopBoss(); await closeDb(); }
