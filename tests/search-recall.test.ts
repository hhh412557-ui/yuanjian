// 中文复合词检索的实测缺陷：库里有「大模型安全」「越狱」这类条目，搜「AI安全」「AI 安全」
// 「大模型安全」「越狱」却全 0 命中。这里用真正的读取层（v1Items）验证切分与同义词扩展在 SQL 上成立，
// 同时守住精确词（编号、专有名词）不被带偏。
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@yuanjian/backend/db";
import { v1Items, type V1ItemsQuery } from "@yuanjian/backend/publication/v1";

const T = `srch-${tag()}`;
const now = new Date("2026-12-09T02:00:00Z");
const HOUR = 3600_000;
const mine = (ids: string[]) => ids.filter((id) => id.startsWith(`${T}-`));

after(closeDb);
/** 一条条目：标题与 search_text 决定它命中什么。 */
async function add(suffix: string, title: string, searchText = title, ageHours = 1) {
  const id = `${T}-${suffix}`;
  const at = new Date(+now - ageHours * HOUR);
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${id}, ${T}, ${id}, ${`https://example.test/${id}`}, ${title}, ${at}, ${at})`;
  await sql`INSERT INTO publications (article_id, title, source_id, channel, category, tags, url, discovered_at, timeline_at, sort_at,
    selected, eligible, visibility, visible_after, score, search_text)
    VALUES (${id}, ${title}, ${T}, 'news', 'security-advisory', '{}', ${`https://example.test/${id}`},
      ${at}, ${at}, ${at}, false, true, 'public', ${at}, 60, ${searchText.toLowerCase()})`;
  return id;
}

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier) VALUES (${T}, ${T}, 'rss', 'T2')`;
  await add("model-safety", "大模型安全治理新规发布", "大模型安全治理新规发布 智能体越狱风险提示");
  await add("jailbreak", "越狱攻击新手法：绕过防护的提示注入", "越狱攻击新手法：绕过防护的提示注入 jailbreak");
  await add("metaverse", "元宇宙监管政策更新", "元宇宙监管政策更新 沉浸式内容合规");
  await add("cve", "CVE-2026-145693：Chromium 高危漏洞", "cve-2026-145693：chromium 高危漏洞");
  await add("other-cve", "CVE-2026-9999：Edge 常规更新", "cve-2026-9999：edge 常规更新");
  await add("deepseek", "DeepSeek 发布新模型", "deepseek 发布新模型 推理能力提升");
});

const search = async (q: string) => {
  const query: V1ItemsQuery = { mode: "all", window: "7d", by: "timeline", categories: null, q, limit: 30, cursor: null };
  return mine((await v1Items(query, now)).items.map((item) => item.id));
};

test("「AI安全」命中写「大模型安全」的条目", async () => {
  const ids = await search("AI安全");
  assert.ok(ids.includes(`${T}-model-safety`));
  assert.ok(!ids.includes(`${T}-metaverse`), "不相关的条目不能因为拆词被带进来");
});

test("「AI 安全」带空格的写法结果一致", async () => {
  assert.deepEqual(await search("AI 安全"), await search("AI安全"));
});

test("「大模型安全」不再 0 命中", async () => {
  const ids = await search("大模型安全");
  assert.ok(ids.includes(`${T}-model-safety`));
});

test("「越狱」召回同一现象的不同叫法", async () => {
  const ids = await search("越狱");
  assert.ok(ids.includes(`${T}-model-safety`));
  assert.ok(ids.includes(`${T}-jailbreak`));
  assert.ok(!ids.includes(`${T}-metaverse`));
});

test("「提示注入」也能找到写「越狱」的条目", async () => {
  const ids = await search("提示注入");
  assert.ok(ids.includes(`${T}-jailbreak`));
});

test("「元宇宙监管」只命中讲这两件事的条目", async () => {
  assert.deepEqual(await search("元宇宙监管"), [`${T}-metaverse`]);
});

test("编号整段保留：CVE-2026-145693 不会命中相近编号，也不会被拆碎", async () => {
  assert.deepEqual(await search("CVE-2026-145693"), [`${T}-cve`]);
});

test("专有名词保持精确：DeepSeek 只命中它自己", async () => {
  assert.deepEqual(await search("DeepSeek"), [`${T}-deepseek`]);
});
