import assert from "node:assert/strict";
import { test } from "node:test";
import { isAiDailyCandidate } from "../packages/backend/src/reports/daily-scope.ts";

const item = (category: string | null, title: string, tags: string[] = [], summary: string | null = null) => ({ category, title, tags, summary });

test("AI model and product categories are included without keyword-dependent classification", () => {
  assert.equal(isAiDailyCandidate(item("ai-models", "新模型发布")), true);
  assert.equal(isAiDailyCandidate(item("ai-products", "产品功能更新")), true);
});

test("non-AI current affairs and general political news are excluded", () => {
  assert.equal(isAiDailyCandidate(item("current-affairs", "巴基斯坦宣布省政府进入紧急状态")), false);
  assert.equal(isAiDailyCandidate(item("general-news", "议会通过新的预算案")), false);
});

test("AI industry events and explicit AI policy remain eligible", () => {
  assert.equal(isAiDailyCandidate(item("industry", "OpenAI 完成新一轮融资")), true);
  assert.equal(isAiDailyCandidate(item("current-affairs", "监管机构发布生成式 AI 治理办法")), true);
  // Naming an AI company in a tag is not enough on its own: a PHP vulnerability notice is tagged
  // "OpenAI" merely because a model is credited with finding it. The AI angle has to show up where
  // the subject sits — the title or the summary — which is where AI_TERMS reads.
  assert.equal(isAiDailyCandidate(item("industry", "公司更新产品", ["OpenAI"])), false);
  assert.equal(isAiDailyCandidate(item("industry", "公司更新产品", ["OpenAI"], "本次更新接入 OpenAI 接口")), true);
});

test("shared security categories require an explicit AI connection", () => {
  assert.equal(isAiDailyCandidate(item("vulnerability", "常规 VPN 漏洞修复")), false);
  assert.equal(isAiDailyCandidate(item("research", "面向大模型的提示注入安全评估")), true);
});

test("AI-specific topic tags can identify concise headlines", () => {
  assert.equal(isAiDailyCandidate(item("paper", "新方法发布", ["多模态"])), true);
  assert.equal(isAiDailyCandidate(item("industry", "市场交易动态", ["综合新闻"])), false);
});

test("domestic model vendors are recognised without any English AI term", () => {
  assert.equal(isAiDailyCandidate(item("industry", "智谱发布新一代开源模型")), true);
  assert.equal(isAiDailyCandidate(item("industry", "月之暗面完成新一轮融资")), true);
  assert.equal(isAiDailyCandidate(item("industry", "通义千问开源新版本")), true);
  assert.equal(isAiDailyCandidate(item("industry", "阶跃星辰发布多模态模型")), true);
  assert.equal(isAiDailyCandidate(item("industry", "deepseek 开源新权重")), true);
  // Vendors outside the AI space must still be rejected on a bare headline.
  assert.equal(isAiDailyCandidate(item("industry", "特斯拉发布新车")), false);
  assert.equal(isAiDailyCandidate(item("industry", "茅台三季度营收增长")), false);
});
