import assert from "node:assert/strict";
import { test } from "node:test";
import { v1ItemsCacheKey } from "@yuanjian/backend/publication/v1";
import { mergeProfileItems, resolveScope } from "@yuanjian/backend/mcp-personalization";
import { categoriesForThemes, relevanceForThemes, type CallerProfile } from "@yuanjian/backend/mcp-profile";

const profile: CallerProfile = {
  label: "演示用户",
  themes: ["ai-products"],
  categories: ["ai-products"],
  industryRelevance: [],
  cadence: "daily",
  depth: "quick",
  goal: ["overview"],
};

test("scope resolution gives explicit category and all-scope priority over the profile", () => {
  assert.deepEqual(resolveScope({}, profile), { categories: ["ai-products"], industryRelevance: [], scope: "profile", applied: true });
  assert.deepEqual(resolveScope({ scope: "all" }, profile), { categories: null, industryRelevance: [], scope: "all", applied: false });
  assert.deepEqual(resolveScope({ category: "vulnerability", scope: "profile" }, profile), { categories: ["vulnerability"], industryRelevance: [], scope: "all", applied: false });
  assert.deepEqual(resolveScope({}, null), { categories: null, industryRelevance: [], scope: "all", applied: false });
});

test("industry themes travel as a relevance profile, including when mixed with normal themes", () => {
  const customs: CallerProfile = {
    ...profile, themes: ["customs-compliance"], categories: [], industryRelevance: ["customs-compliance"],
  };
  assert.deepEqual(resolveScope({}, customs), {
    categories: [], industryRelevance: ["customs-compliance"], scope: "profile", applied: true,
  });
  const mixed: CallerProfile = {
    ...profile, themes: ["ai-models", "customs-compliance"], categories: ["ai-models"], industryRelevance: ["customs-compliance"],
  };
  assert.deepEqual(resolveScope({}, mixed), {
    categories: ["ai-models"], industryRelevance: ["customs-compliance"], scope: "profile", applied: true,
  });
  // 显式 category / scope=all 仍然完整覆盖 profile，行业档不能偷偷留下。
  assert.deepEqual(resolveScope({ category: "ai-models" }, customs), { categories: ["ai-models"], industryRelevance: [], scope: "all", applied: false });
  assert.deepEqual(resolveScope({ scope: "all" }, customs), { categories: null, industryRelevance: [], scope: "all", applied: false });
});

test("customs theme resolves to a relevance profile instead of a coarse category", () => {
  assert.deepEqual(categoriesForThemes(["customs-compliance"]), []);
  assert.deepEqual(relevanceForThemes(["customs-compliance"]), ["customs-compliance"]);
  assert.deepEqual(categoriesForThemes(["petrochemical-fiber"]), []);
  assert.deepEqual(relevanceForThemes(["petrochemical-fiber"]), ["petrochemical"]);
  assert.deepEqual(categoriesForThemes(["ai-models"]), ["ai-models"]);
  assert.deepEqual(relevanceForThemes(["ai-models"]), []);
  assert.deepEqual(relevanceForThemes(["customs-compliance", "petrochemical-fiber"]), ["customs-compliance", "petrochemical"]);
});

test("profile results stay first and supplement all-public results when sparse", () => {
  const merged = mergeProfileItems(
    [{ id: "profile-1" }, { id: "profile-2" }],
    [{ id: "profile-2" }, { id: "public-1" }, { id: "public-2" }],
    4,
  );
  assert.deepEqual(merged.items.map((item) => item.id), ["profile-1", "profile-2", "public-1", "public-2"]);
  assert.deepEqual(merged, {
    items: [{ id: "profile-1" }, { id: "profile-2" }, { id: "public-1" }, { id: "public-2" }],
    matched: 2,
    relaxed: true,
    supplemented: 2,
  });
});

// 实测缺陷：get_latest 文案写「从新到旧」，画像 2 条 + 补足 3 条拼出来的顺序是
// 12-09 08:00 → 12-08 22:20 → 12-09 09:05 → 08:20 → 02:00，读者一眼看出不对。
test("profile items and supplements come back in strict time order", () => {
  const merged = mergeProfileItems(
    [
      { id: "profile-1", publishedAt: "2026-12-09T08:00:00+08:00" },
      { id: "profile-2", publishedAt: "2026-12-08T22:20:00+08:00" },
    ],
    [
      { id: "profile-2", publishedAt: "2026-12-08T22:20:00+08:00" },
      { id: "public-1", publishedAt: "2026-12-09T09:05:00+08:00" },
      { id: "public-2", publishedAt: "2026-12-09T08:20:00+08:00" },
      { id: "public-3", publishedAt: "2026-12-09T02:00:00+08:00" },
    ],
    5,
  );
  assert.deepEqual(merged.items.map((item) => item.id), ["public-1", "public-2", "profile-1", "public-3", "profile-2"]);
  const times = merged.items.map((item) => Date.parse(item.publishedAt ?? ""));
  for (let index = 1; index < times.length; index++) assert.ok(times[index - 1]! >= times[index]!, "严格按时间倒序");
  // 排序只改展示顺序，统计口径不变。
  assert.equal(merged.matched, 2);
  assert.equal(merged.supplemented, 3);
  assert.equal(merged.relaxed, true);
});

test("an item without a publication time falls back to its discovery time", () => {
  const merged = mergeProfileItems(
    [{ id: "undated", publishedAt: null, discoveredAt: "2026-12-09T10:00:00+08:00" }],
    [{ id: "published", publishedAt: "2026-12-09T09:00:00+08:00" }],
    2,
  );
  assert.deepEqual(merged.items.map((item) => item.id), ["undated", "published"]);
});

test("v1 cache keys isolate category sets and normalize their order", () => {
  const base = { mode: "selected" as const, window: "24h" as const, by: "timeline" as const, q: null, limit: 10, cursor: null };
  const aiThenSecurity = v1ItemsCacheKey({ ...base, categories: ["ai-products", "vulnerability"] });
  const securityThenAi = v1ItemsCacheKey({ ...base, categories: ["vulnerability", "ai-products"] });
  const aiOnly = v1ItemsCacheKey({ ...base, categories: ["ai-products"] });
  assert.equal(aiThenSecurity, securityThenAi);
  assert.notEqual(aiThenSecurity, aiOnly);
});

test("v1 cache keys isolate industry relevance profiles", () => {
  const base = { mode: "all" as const, window: "7d" as const, by: "timeline" as const, categories: null, q: null, limit: 10, cursor: null };
  assert.notEqual(v1ItemsCacheKey({ ...base, industryRelevance: ["customs-compliance"] }), v1ItemsCacheKey(base));
  assert.notEqual(v1ItemsCacheKey({ ...base, industryRelevance: ["customs-compliance"] }), v1ItemsCacheKey({ ...base, industryRelevance: ["petrochemical"] }));
});
