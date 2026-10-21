import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LIST_RANK } from "@yuanjian/site";

const prompt = readFileSync(new URL("../industry/prompts/selection-score.md", import.meta.url), "utf8");

test("opinion analysis keeps a first-class evidence-aware selection weight", () => {
  assert.match(prompt, /\| opinion_analysis \| 2 \| 3 \| 2 \| 2 \| 1 \|/);
  assert.match(prompt, /事实依据、可检验的因果链、可复用框架/);
  assert.match(prompt, /没有新事实、可检验因果、证据链或可复用框架/);
});

test("selected opinion items are placed in the featured priority tier", () => {
  assert.equal(LIST_RANK.ahead.opinion, 2);
});
