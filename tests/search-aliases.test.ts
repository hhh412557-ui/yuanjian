// 实体别名扩展的端到端验证：库里明明有，换个叫法就搜不到（实测 字节跳动 7 条 / ByteDance 0 条，
// 国家电网 1 条 / 国家电网公司 0 条）。别名来自 entity_profiles.aliases，组内「或」，精确词不受影响。
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@yuanjian/backend/db";
import { v1Items, type V1ItemsQuery } from "@yuanjian/backend/publication/v1";
import { applyEntityAliases, searchGroups } from "@yuanjian/backend/publication/pool";

const T = `alias-${tag()}`;
const now = new Date("2026-12-09T04:00:00Z");
const HOUR = 3600_000;
const mine = (ids: string[]) => ids.filter((id) => id.startsWith(`${T}-`));

after(closeDb);

async function add(suffix: string, title: string, searchText: string, ageHours = 1) {
  const id = `${T}-${suffix}`;
  const at = new Date(+now - ageHours * HOUR);
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${id}, ${T}, ${id}, ${`https://example.test/${id}`}, ${title}, ${at}, ${at})`;
  await sql`INSERT INTO publications (article_id, title, source_id, channel, category, tags, url, discovered_at, timeline_at, sort_at,
    selected, eligible, visibility, visible_after, score, search_text)
    VALUES (${id}, ${title}, ${T}, 'news', 'industry', '{}', ${`https://example.test/${id}`},
      ${at}, ${at}, ${at}, false, true, 'public', ${at}, 60, ${searchText.toLowerCase()})`;
  return id;
}

let bytedance = "";
let sgcc = "";
let unrelated = "";

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier) VALUES (${T}, ${T}, 'rss', 'T2')`;
  // 官方名一个，别名一个：两个方向都要能搜到。
  await sql`INSERT INTO entity_profiles (slug, name, entity_type, aliases, source)
    VALUES (${`${T}-bytedance`}, '字节跳动', 'company', ${["ByteDance"]}, 'manual')`;
  await sql`INSERT INTO entity_profiles (slug, name, entity_type, aliases, source)
    VALUES (${`${T}-sgcc`}, '国家电网', 'company', ${["国家电网公司", "国家电网有限公司"]}, 'manual')`;

  bytedance = await add("bytedance", "ByteDance 发布新一代模型", "bytedance 发布新一代模型，推理能力提升");
  sgcc = await add("sgcc", "国家电网完成绿电交易", "国家电网 完成首笔绿电交易，跨区消纳");
  unrelated = await add("unrelated", "某芯片厂扩产", "某芯片厂扩产，投资 fifty 亿美元");
});

const search = async (q: string) => {
  const query: V1ItemsQuery = { mode: "all", window: "7d", by: "timeline", categories: null, q, limit: 30, cursor: null };
  return mine((await v1Items(query, now)).items.map((item) => item.id));
};

test("用中文名搜到只写了英文名的报道（字节跳动 → ByteDance）", async () => {
  assert.deepEqual(await search("字节跳动"), [bytedance]);
});

test("反过来用英文名搜也命中（ByteDance → 字节跳动）", async () => {
  assert.deepEqual(await search("ByteDance"), [bytedance]);
});

test("用官方全称搜到只写了简称的报道（国家电网公司 → 国家电网）", async () => {
  assert.deepEqual(await search("国家电网公司"), [sgcc]);
  assert.deepEqual(await search("国家电网有限公司"), [sgcc]);
});

test("别名扩展不影响精确词：无关查询仍然只命中自己", async () => {
  assert.deepEqual(await search("芯片厂"), [unrelated]);
  assert.deepEqual(await search("字节跳动 芯片"), [], "跨组仍是「与」：没有一条同时讲这两件事");
});

test("检索词组在进入 SQL 前已经带上实体别名", async () => {
  const groups = applyEntityAliases(searchGroups("字节跳动"), new Map([
    ["字节跳动", ["字节跳动", "bytedance"]],
  ]));
  assert.deepEqual(groups, [["字节跳动", "bytedance"]]);
});
