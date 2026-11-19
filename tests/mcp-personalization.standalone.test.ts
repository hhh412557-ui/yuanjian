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
