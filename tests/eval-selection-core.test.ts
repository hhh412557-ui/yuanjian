// The selection evaluation (scripts/eval-selection.ts) must judge a custom desk by its own business score.
// A custom desk writes no general score and never takes a seat (analyze.ts: selected = false, score = null),
// so a run that still reads those two fields scores every case as "reject" and reports P/R/F1 of zero no
// matter how good the desk is — a silent pass on a broken prompt. These test the pure judgement instead of
// the model pipeline, so the rule is pinned without paying for calls.
import assert from "node:assert/strict";
import { test } from "node:test";
import { confusion, decisionScore, metrics, predicted, sweepRows, type CaseJudgement } from "../scripts/eval-selection-core.ts";

const DOMAIN = true;
const GENERAL = false;

/** A custom desk's row: relevance from the model, business score in domainScore, general score always null. */
const desk = (relevance: string | null, domainScore: number | null, gold: CaseJudgement["gold"] = "select", threshold = 60): CaseJudgement => ({
  judged: { relevance, score: null, domainScore },
  gold,
  threshold,
});

test("a custom desk is judged by its business score, not the general one it never writes", () => {
  // Above threshold and relevant: selected. Reading `score` (null here) would have said reject.
  assert.equal(predicted({ relevance: "pass", score: null, domainScore: 72 }, 60, DOMAIN), true);
  // Below threshold: rejected even though relevant.
  assert.equal(predicted({ relevance: "pass", score: null, domainScore: 48 }, 60, DOMAIN), false);
  // Relevant but unscored (模型给了 null)：没有分就不能算选中。
  assert.equal(predicted({ relevance: "pass", score: null, domainScore: null }, 60, DOMAIN), false);
  // Scored but not relevant: the desk's own question says no, so the score cannot carry it in.
  assert.equal(predicted({ relevance: "fail", score: null, domainScore: 88 }, 60, DOMAIN), false);
  assert.equal(decisionScore({ relevance: "pass", score: null, domainScore: 72 }, DOMAIN), 72);
});

test("the general desk reads the AI score, exactly as before", () => {
  assert.equal(predicted({ relevance: "pass", score: 72, domainScore: null }, 65, GENERAL), true);
  assert.equal(predicted({ relevance: "pass", score: 64, domainScore: null }, 65, GENERAL), false);
  // A general row carries no business score; reading it would fail every case.
  assert.equal(decisionScore({ relevance: "pass", score: 72, domainScore: 91 }, GENERAL), 72);
});

test("a good custom desk no longer reports zero precision and recall", () => {
  // Two selects above the line, one reject below it, one unscored rejection — a desk doing its job.
  const cases = [desk("pass", 71), desk("pass", 66), desk("pass", 40, "reject"), desk("fail", null, "reject")];
  const m = metrics(confusion(cases, (row) => predicted(row.judged, row.threshold, DOMAIN)));
  assert.equal(m.decisive, 4);
  assert.equal(m.precision, 1);
  assert.equal(m.recall, 1);
  assert.equal(m.f1, 1);
  assert.equal(m.selectedRate, 0.5);
});

test("mistakes count both ways, and either / errored rows stay out of the metrics", () => {
  const cases: CaseJudgement[] = [
    desk("pass", 80, "reject"),          // FP：分很高但不该选
    desk("pass", 30, "select"),          // FN：该选但分不够
    desk("pass", 90, "either"),          // 不参与判定
    { judged: null, gold: "select", threshold: 60 }, // 模型失败
    desk("pass", null, "select"),        // 该选但没分 → FN
  ];
  const tally = confusion(cases, (row) => predicted(row.judged, row.threshold, DOMAIN));
  assert.deepEqual(tally, { tp: 0, fp: 1, fn: 2, tn: 0, either: 1, errors: 1 });
  const m = metrics(tally);
  assert.equal(m.decisive, 3);
  assert.equal(m.precision, 0);
  assert.equal(m.recall, 0);
});

test("the threshold sweep moves the same business score, so a sweeper actually finds a crossing", () => {
  // 两条该选（70 / 62），两条不该选（50 / 58）：58 那条在门槛 54 时混进来，抬到 60 就被挡住。
  const cases = [desk("pass", 70), desk("pass", 62), desk("pass", 50, "reject"), desk("pass", 58, "reject")];
  const rows = sweepRows(cases, 54, 84, DOMAIN, 2);
  assert.equal(rows.length, 16);
  // 54：三条选中，其中一条误判 → 精确率 2/3。
  assert.deepEqual(rows[0], { t: 54, acc: 0.75, P: 0.667, R: 1, F1: 0.8, sel: 0.75 });
  // 60：误判被挡住，四项都满分。
  const at60 = rows.find((r) => r.t === 60)!;
  assert.deepEqual(at60, { t: 60, acc: 1, P: 1, R: 1, F1: 1, sel: 0.5 });
  // 扫到头：一条都不选，召回归零，精确率按 0 处理（分母被 1 兜住，不出现 NaN）。
  assert.deepEqual(rows.at(-1), { t: 84, acc: 0.5, P: 0, R: 0, F1: 0, sel: 0 });
});

test("an empty gold set reports zeroes rather than NaN", () => {
  const m = metrics(confusion([], (row) => predicted(row.judged, row.threshold, DOMAIN)));
  assert.deepEqual(m, { decisive: 0, accuracy: 0, precision: 0, recall: 0, f1: 0, selectedRate: 0, goldSelectRate: 0 });
});
