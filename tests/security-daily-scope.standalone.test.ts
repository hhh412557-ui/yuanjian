import assert from "node:assert/strict";
import { test } from "node:test";
import { isSecurityDailyCandidate, securityContext, traceableSource } from "../packages/backend/src/reports/security-scope.ts";
test("security scope accepts security categories and rejects unrelated shared research and politics", () => {
  const item = (category: string, title: string) => ({ category, title, summary: null, tags: [] });
  assert.ok(isSecurityDailyCandidate(item("vulnerability", "VPN issue")));
  assert.ok(isSecurityDailyCandidate(item("research", "大模型提示注入安全评估")));
  assert.ok(!isSecurityDailyCandidate(item("research", "AI 芯片速度提升")));
  assert.ok(!isSecurityDailyCandidate(item("current-affairs", "议会审议预算")));
  assert.ok(!traceableSource(""));
  assert.ok(!traceableSource("javascript:alert(1)"));
});
test("status quotes source material only; negatives and speculative claims never become confirmed flags", () => {
  const base = { title: "已被利用", summary: "已发布补丁", sourceUrl: "https://example.org/advisory" };
  assert.equal(securityContext(base).signals.length, 0);
  for (const sourceText of ["尚未发现漏洞被利用。", "漏洞未被利用。", "This vulnerability is not being actively exploited.", "No evidence of actively exploited vulnerabilities.", "漏洞可能已被利用。", "厂商已发布一项新产品。"])
    assert.equal(securityContext({ ...base, sourceText }).signals.length, 0, sourceText);
  const real = securityContext({ ...base, sourceText: "厂商确认漏洞已被利用。修复补丁已发布。" });
  assert.equal(real.signals.length, 2);
  assert.ok(real.signals.every(s => s.sourceUrl === base.sourceUrl));
});

test("English source sentences keep observed zero-day evidence separate from later speculation", () => {
  const sourceText = "During an incident response engagement, Mandiant identified evidence that ARMORY CASTLE exploited this vulnerability as a zero-day, in late August 2026. Organizations should prepare for potential widespread exploitation and may be targeted following disclosure.";
  const result = securityContext({ title: "事件摘要", summary: null, sourceUrl: "https://cloud.google.com/blog/topics/threat-intelligence/armory-castle-exploits-beyondtrust/", sourceText });
  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0]!.label, "来源报告已被利用");
  assert.match(result.signals[0]!.evidence, /exploited this vulnerability as a zero-day/);
  assert.doesNotMatch(result.signals[0]!.evidence, /may be targeted/);
  assert.match(result.action, /优先核对/);
  const negative = securityContext({ title: "Advisory", summary: null, sourceUrl: "https://example.org/advisory", sourceText: "The actor has not exploited this vulnerability as a zero-day." });
  assert.equal(negative.signals.length, 0);
});
