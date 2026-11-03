import assert from "node:assert/strict";
import { test } from "node:test";
import { loadVerifiedMyFeed } from "../app/features/trial/my-feed.ts";

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("does not load personalized content when no verified profile exists", async () => {
  for (const status of [401, 404]) {
    const calls: string[] = [];
    const result = await loadVerifiedMyFeed(async (input) => {
      calls.push(String(input));
      return reply({}, status);
    });
    assert.equal(result.status, "unbound");
    assert.deepEqual(calls, ["/api/site/mcp-profile"]);
  }
});

test("does not load personalized content for a malformed or empty server profile", async () => {
  for (const themes of [undefined, [], ["not-a-valid-theme"]]) {
    const calls: string[] = [];
    const result = await loadVerifiedMyFeed(async (input) => {
      calls.push(String(input));
      return reply({ themes });
    });
    assert.equal(result.status, "unbound");
    assert.deepEqual(calls, ["/api/site/mcp-profile"]);
  }
});

test("uses only verified server themes to load the personalized content", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const result = await loadVerifiedMyFeed(async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === "/api/site/mcp-profile") return reply({ themes: ["ai-models", "petrochemical-fiber", "unknown"] });
    return reply({ items: [{ id: "item-1", title: "测试条目" }], covered: ["ai-models"], missing: ["petrochemical-fiber"] });
  });

  assert.deepEqual(calls.map((call) => call.url), [
    "/api/site/mcp-profile",
    "/api/site/trial-demo?themes=ai-models%2Cpetrochemical-fiber",
  ]);
  assert.ok(calls.every((call) => call.init?.credentials === "same-origin" && call.init.cache === "no-store"));
  assert.equal(result.status, "ready");
  if (result.status === "ready") {
    assert.deepEqual(result.themes, ["ai-models", "petrochemical-fiber"]);
    assert.equal(result.items[0]?.id, "item-1");
  }
});

test("does not request content when profile verification is unavailable", async () => {
  const calls: string[] = [];
  const result = await loadVerifiedMyFeed(async (input) => {
    calls.push(String(input));
    return reply({}, 503);
  });
  assert.equal(result.status, "unavailable");
  assert.deepEqual(calls, ["/api/site/mcp-profile"]);
});
