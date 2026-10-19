import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@yuanjian/backend/db";
import { normalizeSurvey, upsertMcpProfile, findMcpProfileByToken } from "@yuanjian/backend/mcp-profile";
const survey = { focus: ["ai-practice"], goal: ["overview", "risk"], depth: "standard", cadence: "daily" };
after(closeDb);

test("reading goals persist as multiple choices and legacy database values still read", async () => {
  const issued = await upsertMcpProfile({ source: "web", themes: ["ai-models"], survey });
  assert.deepEqual((await findMcpProfileByToken(issued.token))!.survey.goal, ["overview", "risk"]);
  await sql`UPDATE mcp_profiles SET survey = ${sql.json({ ...survey, goal: "overview" })} WHERE id = ${issued.profile.id}`;
  assert.deepEqual((await findMcpProfileByToken(issued.token))!.survey.goal, ["overview"]);
});

test("reading goals require valid nonempty choices and deduplicate repeated selections", () => {
  assert.deepEqual(normalizeSurvey({ ...survey, goal: ["risk", "risk"] }).goal, ["risk"]);
  for (const goal of [[], null, ["unknown"]]) assert.throws(() => normalizeSurvey({ ...survey, goal }));
});
