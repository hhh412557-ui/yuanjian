// 对石化化纤行业源逐个触发「立即抓取」。
//
// 用途：2026-10-26 演示前修复。行业源此前只读列表页标题，详情页没进去，导致摘要为空、
// publications.eligible=false，内容进不了公开池。本次改动打开了 detail 抓取，但已入库的
// 条目 processing_state 已经是 analyzed，不会自动重跑。重新抓一次列表页，存量条目会被
// revise 并重新分析，摘要与正文随之补齐。
//
// 用法（本地）：
//   node scripts/industry-refetch.mjs            # 全部行业源
//   node scripts/industry-refetch.mjs web-ccfa-news web-tk-company-news
// 密码优先取环境变量 ADMIN_PASSWORD，没有则自动从仓库根目录的 .env 读取，
// 所以 PowerShell / CMD / bash 下都不用先 export。需要本地 API 在 127.0.0.1:3001。

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.YUANJIAN_API_BASE ?? "http://127.0.0.1:3001";

/** 环境变量优先；否则回落到 .env 的 ADMIN_PASSWORD（去掉可能的引号与行尾注释）。 */
function resolvePassword() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  try {
    const text = readFileSync(path.join(ROOT, ".env"), "utf8");
    const line = text.split(/\r?\n/).find((l) => /^\s*ADMIN_PASSWORD\s*=/.test(l));
    if (!line) return "";
    return line
      .replace(/^\s*ADMIN_PASSWORD\s*=/, "")
      .trim()
      .replace(/^["']|["']$/g, "");
  } catch {
    return "";
  }
}

const DEFAULT_IDS = [
  "web-ccfa-news",
  "web-ccfa-notices",
  "web-ccfa-statistics",
  "web-ccfa-pta-spot",
  "web-cpei-dynamics",
  "web-cpei-notices",
  "web-mem-work-dynamics",
  "web-mem-policy",
  "web-nea-news",
  "web-mee-policy",
  "web-stats-data-release",
  "web-ccsa-accident-briefs",
  "web-tk-company-news",
];

async function login() {
  const password = resolvePassword();
  if (!password) throw new Error("找不到 ADMIN_PASSWORD：既没有环境变量，也没在 .env 里读到");
  const res = await fetch(`${BASE}/api/auth/password`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password, returnTo: "/admin" }),
    redirect: "manual",
  });
  const raw = res.headers.get("set-cookie") ?? "";
  const cookie = raw.split(";")[0];
  if (!cookie.startsWith("yuanjian_admin=")) throw new Error(`登录失败：HTTP ${res.status}（密码取自 ${process.env.ADMIN_PASSWORD ? "环境变量" : ".env"}）`);
  const me = await (await fetch(`${BASE}/api/admin/me`, { headers: { cookie } })).json();
  return { cookie, csrf: me.csrf };
}

async function main() {
  const ids = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_IDS;
  const { cookie, csrf } = await login();
  for (const id of ids) {
    const res = await fetch(`${BASE}/api/admin/sources/${id}/fetch`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": csrf, "content-type": "application/json" },
      body: "{}",
    });
    const text = await res.text();
    console.log(`${res.status === 200 ? "OK  " : "FAIL"} ${id} HTTP ${res.status} ${res.status === 200 ? "" : text.slice(0, 120)}`);
  }
  console.log("\n抓取任务已入队。worker 完成后用下面的命令看结果：");
  console.log(`  curl -s "${BASE}/api/site/trial-demo?themes=petrochemical-fiber"`);
}

main().catch((error) => {
  console.error(String(error.message ?? error));
  process.exit(1);
});
