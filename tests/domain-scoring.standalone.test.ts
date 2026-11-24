// 专用评分档的自检：权重表、信源路由与「业务分由后端复算」这条防错线。
// 这三件事任何一处错了，客户看到的业务分就是错的，而且错得很安静（分照样有，只是不对），
// 所以这里把它们钉成用例，而不是只靠提示词里的约定。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SCORING_PROFILES, averageDomainScore, domainScore, isScoringProfile, weightProblems, type ScoringProfileKey } from "../industry/scoring-profiles.ts";
import { scoringProfileOf } from "../packages/backend/src/editorial/scoring-route.ts";

const DOMAIN_PROFILES: ScoringProfileKey[] = ["customs-compliance", "ransomware-monitor", "petrochemical"];

test("every domain profile has a weight table that sums to ten on every row", () => {
  for (const key of DOMAIN_PROFILES) {
    const profile = SCORING_PROFILES[key];
    assert.deepEqual(weightProblems(profile), [], key);
    // 五轴齐全且是整数范围 0–10 的轴名，界面要按这个顺序画条形图。
    assert.equal(profile.axes.length, 5, key);
    assert.ok(Object.keys(profile.types).length >= 4, key);
    assert.equal(profile.prompt, `score-${key === "customs-compliance" ? "customs" : key === "ransomware-monitor" ? "ransomware" : "petrochemical"}.md`, key);
  }
  // 通用档没有五轴与权重表：它走 selection-score.md，门槛在 industry/selection.ts。
  assert.equal(SCORING_PROFILES.general.axes.length, 0);
  assert.equal(SCORING_PROFILES.general.prompt, null);
  assert.deepEqual(SCORING_PROFILES.general.thresholds, {});
});

test("a weight table that does not sum to ten is reported, not silently accepted", () => {
  const broken = {
    ...SCORING_PROFILES["customs-compliance"],
    types: { tariff_rate: { label: "坏的", weights: { impact: 9, binding: 2, relevance: 2, urgency: 1, actionability: 2 } } },
  };
  const problems = weightProblems(broken);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /权重和为 16/);
});

test("the business score is recomputed from the axes, so a model's own arithmetic cannot move it", () => {
  const customs = SCORING_PROFILES["customs-compliance"];
  const axes = { impact: 8, binding: 9, relevance: 8, urgency: 7, actionability: 8 };
  // tariff_rate 权重 3/2/2/1/2 → 8×3 + 9×2 + 8×2 + 7×1 + 8×2 = 24+18+16+7+16 = 81
  assert.equal(domainScore(customs, "tariff_rate", axes), 81);
  // 同一条材料换个类型就是另一个分：权重表在起作用，不是把五轴平均。
  assert.equal(domainScore(customs, "customs_procedure", axes), 8 * 2 + 9 * 2 + 8 * 1 + 7 * 2 + 8 * 3);
  assert.throws(() => domainScore(customs, "no_such_type", axes), /没有内容类型/);
  assert.throws(() => domainScore(customs, "tariff_rate", { impact: 8 }), /缺少轴/);
});

test("two calls are averaged axis by axis, then recomputed: the reported number never wins", () => {
  const ransomware = SCORING_PROFILES["ransomware-monitor"];
  const averaged = averageDomainScore(ransomware, [
    // 模型自算 78，但按权重表复算 ransomware_incident（3/2/2/2/1）应是 8×3+9×2+7×2+6×2+5×1 = 73
    { itemType: "ransomware_incident", axes: { severity: 8, credibility: 9, scope: 7, exploitability: 6, defensibility: 5 }, reported: 78, recomputed: 73 },
    { itemType: "ransomware_incident", axes: { severity: 8, credibility: 9, scope: 7, exploitability: 6, defensibility: 5 }, reported: 76, recomputed: 73 },
  ]);
  assert.deepEqual(averaged.axes, { severity: 8, credibility: 9, scope: 7, exploitability: 6, defensibility: 5 });
  assert.equal(averaged.score, 73, "复算值");
  assert.equal(averaged.reported, 77, "自算均值只留作诊断");
  // 两次分项不一致时先各自取均值再四舍五入，业务分从均值复算，不出现半分的轴。
  const split = averageDomainScore(ransomware, [
    { itemType: "actor_campaign", axes: { severity: 7, credibility: 7, scope: 7, exploitability: 7, defensibility: 7 }, reported: 70, recomputed: 70 },
    { itemType: "actor_campaign", axes: { severity: 8, credibility: 6, scope: 8, exploitability: 6, defensibility: 8 }, reported: 70, recomputed: 70 },
  ]);
  assert.deepEqual(split.axes, { severity: 8, credibility: 7, scope: 8, exploitability: 7, defensibility: 8 });
  assert.equal(split.score, domainScore(ransomware, "actor_campaign", split.axes));
});

test("each prompt carries the same weight table the code recomputes with", () => {
  // 提示词与代码各写一份权重表是必须的（模型要看着表算），代价是可能漂：这里逐行比对，
  // 漂了就在测试里报出来，而不是等到线下校准时发现分数对不上。
  const files: Record<string, string> = {
    "customs-compliance": "score-customs.md",
    "ransomware-monitor": "score-ransomware.md",
    petrochemical: "score-petrochemical.md",
  };
  for (const [key, file] of Object.entries(files)) {
    const profile = SCORING_PROFILES[key as ScoringProfileKey];
    const text = readFileSync(new URL(`../industry/prompts/${file}`, import.meta.url), "utf8");
    for (const [type, spec] of Object.entries(profile.types)) {
      // | tariff_rate | 3 | 2 | 2 | 1 | 2 |
      const row = text.split("\n").find((line) => new RegExp(`^\\|\\s*\\\`?${type}\\\`?\\s*\\|`).test(line.trim()));
      assert.ok(row, `${file} 缺少类型 ${type} 的权重行`);
      const cells = row!.split("|").slice(2, 7).map((cell) => Number(cell.trim()));
      assert.deepEqual(cells, profile.axes.map((axis) => spec.weights[axis.key]), `${file} 的 ${type} 权重与代码不一致`);
    }
  }
});

test("sources route to the profile their topic already binds them to", () => {
  for (const key of DOMAIN_PROFILES) assert.equal(isScoringProfile(key), true, key);
  assert.equal(isScoringProfile("zj-digital-policy"), false, "预留档还没登记，不能悄悄当成专用档");

  // 关务：整源放行的与按标题筛的都要路由到同一个档——同一条主题里的材料不能一半按关税评、一半按注意力评。
  for (const id of ["rss-us-cbp-newsroom", "web-eu-tax-customs-news", "web-jp-customs-news", "rss-wto-news", "web-th-customs-news", "web-sg-iras-newsroom"]) {
    assert.equal(scoringProfileOf({ id }), "customs-compliance", id);
  }
  // 石化化纤：协会源、竞品源、行情适配器、政务源都在同一档里。
  for (const id of ["web-ccfa-news", "json-cninfo-tongkun", "web-mem-work-dynamics", "json-shfe-daily-futures", "web-ndrc-policy"]) {
    assert.equal(scoringProfileOf({ id }), "petrochemical", id);
  }
  // 勒索：没有行业相关性档，按信源标签路由。
  assert.equal(scoringProfileOf({ id: "rss-unit42", tags: ["厂商研究", "勒索情报"] }), "ransomware-monitor");
  // 主站 AI / 综合新闻／普通网安的源一律通用档：Phase 1 不能顺手改掉主站的评分口径。
  for (const id of ["rss-openai-blog", "rss-ithome", "rss-cisa-advisories", "json-nvd-cve"]) {
    assert.equal(scoringProfileOf({ id, tags: ["海外媒体"] }), "general", id);
  }
  // 标签不是「勒索情报」的安全源也不进勒索档：威胁情报、漏洞披露各有各的口径。
  assert.equal(scoringProfileOf({ id: "rss-the-hacker-news", tags: ["海外媒体", "威胁情报"] }), "general");
  // 浙杭嘉经信这类政策源属于预留档 policy-compliance，现在退回通用档，不能串进石化。
  assert.equal(scoringProfileOf({ id: "web-zj-jxt-policy" }), "general");
});
