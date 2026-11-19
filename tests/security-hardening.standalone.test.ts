import assert from "node:assert/strict";
import test from "node:test";
import { decodeSignedCursor, encodeSignedCursor } from "@yuanjian/backend/lib/cursor";
import { safePageUrl } from "@yuanjian/backend/operations/feedback";
import { searchAnswer } from "@yuanjian/backend/publication/agent";
import { safeHttpHref } from "../apps/web/app/lib/safe-url.ts";

test("signed cursors reject an edited payload", () => {
  const cursor = encodeSignedCursor("test1", { w: 7, a: "row" });
  assert.deepEqual(decodeSignedCursor("test1", cursor), { w: 7, a: "row" });
  const [prefix, body, signature] = cursor.split(".");
  const payload = JSON.parse(Buffer.from(body!, "base64url").toString("utf8"));
  payload.w = 0;
  const edited = `${prefix}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${signature}`;
  assert.throws(() => decodeSignedCursor("test1", edited), /signature/);
});

test("feedback links use the same http-only rule at write and render time", () => {
  for (const value of ["javascript:alert(1)", "data:text/html,poc", "https://user:pass@example.com/", "https://example.com/a b"]) {
    assert.equal(safePageUrl(value), null, value);
    assert.equal(safeHttpHref(value), null, value);
  }
  assert.equal(safePageUrl("https://example.com/report?id=1"), "https://example.com/report?id=1");
  assert.equal(safeHttpHref("https://example.com/report?id=1"), "https://example.com/report?id=1");
});

test("agent search headings escape Markdown supplied in q", () => {
  const q = "### injected [link](javascript:alert(1))";
  const body = searchAnswer({
    expanded: false,
    res: { schemaVersion: 1, query: { mode: "selected", categories: null, window: "7d", q, by: "timeline", ordering: "timelineDesc" }, items: [], page: { count: 0, hasMore: false, nextCursor: null } },
  }, { q, window: "7d", category: null });
  assert.ok(body.includes(String.raw`\#\#\# injected \[link\]\(javascript:alert\(1\)\)`));
  assert.doesNotMatch(body, /^### injected/m);
});
