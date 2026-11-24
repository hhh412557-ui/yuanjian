import assert from "node:assert/strict";
import { test } from "node:test";
import { PUBLIC_API_CATEGORY_KEYS } from "@yuanjian/contracts/taxonomy";
import { trialTheme, TRIAL_SURVEY_FOCUS } from "@yuanjian/contracts/trial-profile";
import { TRIAL_THEME_IDS, TRIAL_THEME_TO_CATEGORY } from "@yuanjian/contracts/trial-themes";

test("trial theme mapping covers all themes with public API categories", () => {
  // 11 月的两波客户档各加了一个主题：customs-compliance（关税与合规）、sec-research（研究报告）。
  assert.equal(TRIAL_THEME_IDS.length, 14);
  assert.equal(new Set(TRIAL_THEME_IDS).size, 14);
  assert.deepEqual(Object.keys(TRIAL_THEME_TO_CATEGORY).sort(), [...TRIAL_THEME_IDS].sort());

  for (const themeId of TRIAL_THEME_IDS) {
    assert.ok(
      (PUBLIC_API_CATEGORY_KEYS as readonly string[]).includes(TRIAL_THEME_TO_CATEGORY[themeId]),
      `${themeId} must map to a public API category`,
    );
  }
  const industryFocus = TRIAL_SURVEY_FOCUS.find((focus) => focus.id === "petrochemical-fiber");
  assert.deepEqual(industryFocus?.themes, ["petrochemical-fiber"]);
  assert.equal(TRIAL_THEME_TO_CATEGORY["petrochemical-fiber"], "industry");
  const industryTheme = trialTheme("petrochemical-fiber");
  assert.equal(industryTheme?.group, "industry");
  // 浙杭嘉经信源不进石化小样：它们服务「AI 与数字化政策」板块（zj-digital-policy）。
  // CISA 漏洞通告同样不进石化小样。
  assert.deepEqual(industryTheme?.sourceIds, [
    "web-ccfa-news", "web-ccfa-notices", "web-ccfa-statistics",
    "web-cpei-dynamics", "web-cpei-notices", "web-ccsa-accident-briefs",
    "web-mem-work-dynamics", "web-mem-policy", "web-nea-news", "web-mee-policy", "web-stats-data-release",
    "web-tk-company-news", "web-hengli-company-news", "web-rongsheng-company-news",
    "json-cninfo-tongkun", "json-cninfo-hengyi", "json-cninfo-rongsheng", "json-cninfo-xinfengming",
    "json-shfe-daily-futures", "web-ccfa-pta-spot", "web-ndrc-news", "web-ndrc-policy",
    "web-hengyi-company-news", "web-xinfengming-company-news",
    "rss-bbc-chinese", "rss-guardian-world", "rss-npr-news",
  ]);
});
