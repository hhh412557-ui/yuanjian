// 单源同日批量常规漏洞的限额（list-guards.ts）：微软 MSRC 一天几十条常规 CVE 会把「漏洞与风险」
// 占满（实测 30 条里 28 条），这里锁住上限、优先级和「折叠了几条」的口径。
import assert from "node:assert/strict";
import { test } from "node:test";
import { planRoutineBatches, ROUTINE_BATCH_LIMIT } from "@yuanjian/backend/publication/list-guards";

const at = new Date("2026-12-09T02:00:00Z"); // 北京 10:00
const row = (id: string, over: Partial<{ category: string | null; source_id: string; score: number | null; text: string; at: Date }> = {}) => ({
  id,
  category: "vulnerability" as string | null,
  source_id: "msrc",
  at,
  score: 60 as number | null,
  text: `例行安全更新 ${id}`,
  ...over,
});

test(`同一来源同一天最多保留 ${ROUTINE_BATCH_LIMIT} 条常规漏洞，其余折叠`, () => {
  const rows = Array.from({ length: 28 }, (_, index) => row(`msrc-${index}`));
  const plan = planRoutineBatches(rows);
  assert.equal(plan.keep.filter(Boolean).length, ROUTINE_BATCH_LIMIT);
  assert.equal(plan.keep.filter((keep) => !keep).length, 22);
});

test("在野利用与高分的条目优先保留，哪怕它排得更靠后", () => {
  const rows = [
    ...Array.from({ length: 10 }, (_, index) => row(`low-${index}`, { score: 40 })),
    row("exploited", { score: 30, text: "CVE-2026-1 已被在野利用，Chromium 紧急修复" }),
    row("high-score", { score: 95 }),
  ];
  const kept = rows.filter((_, index) => planRoutineBatches(rows).keep[index]).map((item) => item.id);
  assert.ok(kept.includes("exploited"), "在野利用的条目不能被限额折叠");
  assert.ok(kept.includes("high-score"), "高分条目优先");
  assert.equal(kept.length, ROUTINE_BATCH_LIMIT);
});

test("不同来源、不同日期、其他分类都不受限额约束", () => {
  const rows = [
    ...Array.from({ length: 8 }, (_, index) => row(`msrc-${index}`)),
    row("other-source", { source_id: "cnvd" }),
    row("other-day", { at: new Date("2026-12-08T02:00:00Z") }),
    row("other-category", { category: "threat-intel" }),
  ];
  const plan = planRoutineBatches(rows);
  const dropped = rows.filter((_, index) => !plan.keep[index]).map((item) => item.id);
  assert.deepEqual(dropped, ["msrc-6", "msrc-7"], "只折叠同一组里超额的条目");
  assert.ok(plan.keep[rows.findIndex((item) => item.id === "other-source")]);
  assert.ok(plan.keep[rows.findIndex((item) => item.id === "other-day")]);
  assert.ok(plan.keep[rows.findIndex((item) => item.id === "other-category")]);
});

test("额度跨批次累计：同一响应里分两批取数也不会超过上限", () => {
  const first = Array.from({ length: 4 }, (_, index) => row(`a-${index}`));
  const firstPlan = planRoutineBatches(first);
  assert.equal(firstPlan.keep.filter(Boolean).length, 4);
  const second = Array.from({ length: 4 }, (_, index) => row(`b-${index}`));
  const secondPlan = planRoutineBatches(second, firstPlan.budget);
  assert.deepEqual(
    second.filter((_, index) => secondPlan.keep[index]).map((item) => item.id),
    ["b-0", "b-1"],
    "第一批用掉 4 个额度，第二批最多再留 2 条",
  );
});

test("按分数挑出保留的条目后，仍按原列表顺序出现", () => {
  const scores = [5, 90, 10, 80, 20, 70, 30, 60, 40, 50];
  const rows = scores.map((score, index) => row(`ordered-${index}`, { score }));
  const kept = rows.filter((_, index) => planRoutineBatches(rows).keep[index]).map((item) => item.id);
  assert.deepEqual(kept, ["ordered-1", "ordered-3", "ordered-5", "ordered-7", "ordered-8", "ordered-9"]);
});
