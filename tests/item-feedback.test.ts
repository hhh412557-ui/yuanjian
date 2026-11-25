// 条目级「有用 / 没用」（PRD §3）：一票、切换、取消；下线的条目不收票；后台按主题/信源/评分档读成表，
// 并导出成 eval-selection.ts 能直接吃的校准样本（Gate 2 五条）。
//
// 这里不测界面，只测后端守住的四件事：同一浏览器对同一条只算一票、切票会清掉旧原因与备注、
// 取消是把行删掉、撤回的条目既不收新票也不进样本。
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { exportItemFeedbackJsonl, itemFeedbackStats } from "@yuanjian/backend/admin/item-feedback";
import { closeDb, sql } from "@yuanjian/backend/db";
import { ItemFeedbackRejected, submitItemFeedback, voterHash } from "@yuanjian/backend/site/item-feedback";

const T = tag();
const SOURCE = `test-item-feedback-${T}`;
const VOTER = `voter-${T}`;

before(async () => {
  // editorial 参与模式才有条目页（rules.hasItemPage），否则一次投票都收不到。
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
    VALUES (${SOURCE}, '反馈测试源', 'rss', 'T2', 'editorial', '2100-01-01')
    ON CONFLICT (id) DO NOTHING`;
});
after(async () => {
  await closeDb();
});

/** 一条已发布的条目；visibility 决定它还能不能被读到。 */
async function publish(marker: string, visibility: "public" | "summary-only" | "withdrawn" = "public", score = 72): Promise<string> {
  const id = `${marker}-${T}`;
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${id}, ${SOURCE}, ${id}, ${`https://example.com/${id}`}, ${`条目 ${id}`}, now(), now())`;
  await sql`INSERT INTO publications (article_id, source_id, title, summary, url, channel, visibility, eligible, selected,
      score, domain_score, score_profile, published_at, discovered_at, timeline_at, sort_at)
    VALUES (${id}, ${SOURCE}, ${`条目 ${id}`}, ${`摘要 ${id}`}, ${`https://example.com/${id}`}, 'news', ${visibility}, true, false,
      ${score}, null, null, now(), now(), now(), now())`;
  return id;
}

const vote = (id: string, v: "useful" | "not_useful" | null, extra: { reasonCode?: string | null; note?: string | null; topicSlug?: string | null; voterId?: string; ip?: string } = {}) =>
  submitItemFeedback({ id, voterId: extra.voterId ?? VOTER, vote: v, reasonCode: extra.reasonCode, note: extra.note, topicSlug: extra.topicSlug, ip: extra.ip ?? "203.0.113.10" });

const rowsOf = async (id: string) =>
  sql<Array<{ vote: string; reason_code: string | null; note: string | null; voter_hash: string; topic_slug: string | null }>>`
    SELECT vote, reason_code, note, voter_hash, topic_slug FROM item_feedback WHERE article_id = ${id}`;

test("一次点击记一票，再说一次还是那一票", async () => {
  const id = await publish("first");
  assert.deepEqual({ ...(await vote(id, "useful")) }, { vote: "useful", reasonCode: null, note: null });
  const rows = await rowsOf(id);
  assert.equal(rows.length, 1);
  // 落库的是哈希：库里翻不出一台机器，同一个 voterId 每次算出来却是同一个值。
  assert.equal(rows[0]!.voter_hash, voterHash(VOTER));
  assert.notEqual(rows[0]!.voter_hash, VOTER);

  await vote(id, "useful");
  assert.equal((await rowsOf(id)).length, 1, "重复点同一票不攒行");
});

test("切到「没用」带上原因与备注；切回「有用」时旧原因与备注一并清掉", async () => {
  const id = await publish("switch");
  await vote(id, "not_useful", { reasonCode: "irrelevant", note: "说的不是我们这行", topicSlug: "openai" });
  const [stored] = await rowsOf(id);
  assert.deepEqual({ vote: stored!.vote, reason: stored!.reason_code, note: stored!.note, topic: stored!.topic_slug },
    { vote: "not_useful", reason: "irrelevant", note: "说的不是我们这行", topic: "openai" });

  // 从主信息流改票：没带主题，原来从主题页留下的归属不被抹掉。
  await vote(id, "useful");
  const [after] = await rowsOf(id);
  assert.deepEqual({ vote: after!.vote, reason: after!.reason_code, note: after!.note, topic: after!.topic_slug },
    { vote: "useful", reason: null, note: null, topic: "openai" });
  assert.equal((await rowsOf(id)).length, 1);
});

test("取消投票把那一行删掉，返回空状态", async () => {
  const id = await publish("cancel");
  await vote(id, "not_useful", { reasonCode: "duplicate" });
  assert.deepEqual({ ...(await vote(id, null)) }, { vote: null, reasonCode: null, note: null });
  assert.equal((await rowsOf(id)).length, 0);
  // 再取消一次也是同一个结果：按钮点两下不会报错。
  assert.deepEqual({ ...(await vote(id, null)) }, { vote: null, reasonCode: null, note: null });
});

test("下线的、写错的、超长的都收不进来", async () => {
  const withdrawn = await publish("gone", "withdrawn");
  await assert.rejects(vote(withdrawn, "useful"), (e: Error & { status?: number }) => e instanceof ItemFeedbackRejected && e.status === 404);
  assert.equal((await rowsOf(withdrawn)).length, 0, "读者看不到的条目不该攒票");

  const live = await publish("check");
  await assert.rejects(vote("没有这个条目", "useful"), (e: Error & { status?: number }) => e.status === 404);
  await assert.rejects(vote(live, "useful", { voterId: "" }), (e: Error & { status?: number }) => e.status === 400);
  // 原因只属于「没用」：有用票上带原因不报错，但也不会落库（见下一条）。
  await assert.rejects(vote(live, "not_useful", { reasonCode: "说不通的原因" }), (e: Error & { status?: number }) => e.status === 400);
  await assert.rejects(vote(live, "not_useful", { note: "字".repeat(201) }), (e: Error & { status?: number }) => e.status === 400);
  // 200 字正好收下（PRD 的上限含端点）。
  assert.equal((await vote(live, "not_useful", { note: "字".repeat(200) })).note?.length, 200);
  assert.equal((await rowsOf(live)).length, 1, "坏请求一行都没落");
});

test("后台按主题、信源、评分档读成表，撤回的条目不在里面", async () => {
  await sql`DELETE FROM item_feedback`;
  const a = await publish("stats-a", "public", 88);
  const b = await publish("stats-b", "public", 55);
  await vote(a, "useful", { voterId: `va-${T}`, topicSlug: "openai", ip: "203.0.113.21" });
  await vote(a, "useful", { voterId: `vb-${T}`, topicSlug: "openai", ip: "203.0.113.22" });
  await vote(b, "not_useful", { voterId: `vc-${T}`, reasonCode: "bad_summary", note: "摘要读不懂", ip: "203.0.113.23" });
  // 一条投票后撤回的条目：票还在表里，但不该出现在任何一张表上。
  const gone = await publish("stats-gone");
  await vote(gone, "not_useful", { voterId: `vd-${T}`, reasonCode: "other", ip: "203.0.113.24" });
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${gone}`;

  const stats = await itemFeedbackStats();
  assert.deepEqual({ total: stats.totals.total, useful: stats.totals.useful, not_useful: stats.totals.not_useful },
    { total: 3, useful: 2, not_useful: 1 }, "撤回的那票不算进总数");
  assert.equal(stats.totals.voters, 3);
  assert.equal(stats.totals.useful_rate, 0.667);
  assert.equal(stats.exportable, 3);
  assert.deepEqual(stats.by_source.map((r) => [r.source_id, r.total]), [[SOURCE, 3]]);
  assert.deepEqual(stats.by_topic.map((r) => [r.topic_slug, r.name, r.total]), [["openai", "OpenAI / ChatGPT", 2], [null, "未归属主题", 1]]);
  assert.deepEqual(stats.by_score.map((r) => [r.bucket, r.total]), [["80–100", 2], ["40–59", 1]]);
  assert.deepEqual(stats.by_profile.map((r) => [r.score_profile, r.total]), [[null, 3]]);
  assert.deepEqual(stats.reasons.map((r) => [r.reason_code, r.count]), [["bad_summary", 1]]);
  assert.deepEqual(stats.recent.map((r) => [r.article_id, r.reason_code, r.note]), [[b, "bad_summary", "摘要读不懂"]]);
});

test("导出的 JSONL 与 eval-selection.ts 的金标同形：有用即 select，没用即 reject", async () => {
  const { filename, lines } = await exportItemFeedbackJsonl();
  assert.match(filename, /^item-feedback-\d{8}\.jsonl$/);
  const rows = lines.trim().split("\n").map((line) => JSON.parse(line) as Record<string, any>);
  assert.equal(rows.length, 3, "行数与统计的 exportable 一致");
  assert.deepEqual(rows.map((r) => r.gold.decision).sort(), ["reject", "select", "select"]);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ["caseId", "current", "feedback", "gold", "material", "samplingContext", "sourceFacts"]);
    assert.deepEqual(Object.keys(row.material).sort(), ["bodyOriginal", "bodyZh", "originalTitle", "publishedAt", "sourceName", "title"]);
    assert.deepEqual(Object.keys(row.sourceFacts).sort(), ["firstParty", "language", "sourceKind", "sourceTier"]);
    assert.equal(row.samplingContext.benchmarkSplit, "item-feedback");
  }
  const reject = rows.find((r) => r.gold.decision === "reject")!;
  assert.equal(reject.samplingContext.samplingStratum, "bad_summary", "样本分层记读者选的原因");
  assert.equal(reject.feedback.note, "摘要读不懂");
  assert.equal(reject.current.score, 55);
  const select = rows.find((r) => r.material.sourceName === "反馈测试源")!;
  assert.ok(select.material.bodyZh?.startsWith("摘要"), "样本带的是站点对外那一段中文摘要");
});

test("同一来源一分钟内刷过 30 次就被挡住，且没写进库", async () => {
  const id = await publish("burst");
  const ip = "198.51.100.9";
  for (let i = 0; i < 30; i++) await vote(id, "useful", { voterId: `burst-${T}-${i}`, ip });
  await assert.rejects(vote(id, "useful", { voterId: `burst-${T}-last`, ip }), (e: Error & { status?: number; retryAfter?: number }) =>
    e instanceof ItemFeedbackRejected && e.status === 429 && e.retryAfter === 60);
  assert.equal((await rowsOf(id)).length, 30, "被挡住的那次没有落库");
});

test("同一条目的两张反向票各占一行样本，caseId 唯一", async () => {
  const id = await publish("pair");
  await vote(id, "useful", { voterId: `pa-${T}`, ip: "203.0.113.41" });
  await vote(id, "not_useful", { voterId: `pb-${T}`, reasonCode: "outdated", ip: "203.0.113.42" });

  const { lines } = await exportItemFeedbackJsonl();
  const rows = lines.trim().split("\n").map((line) => JSON.parse(line) as Record<string, any>)
    .filter((row) => row.feedback.articleId === id);
  assert.equal(rows.length, 2, "两个人的票都在样本里");
  assert.equal(new Set(rows.map((row) => row.caseId)).size, 2, "caseId 相撞会在 SelectBench 丢行");
  assert.deepEqual(rows.map((row) => row.gold.decision).sort(), ["reject", "select"]);
  // 行号也带上：同一条目能追回是哪一张票写下的样本。
  const feedbackIds = rows.map((row) => row.feedback.feedbackId);
  assert.equal(new Set(feedbackIds).size, 2);
  for (const row of rows) assert.equal(row.caseId, `${id}#fb-${row.feedback.feedbackId}`);
});

test("接口层：POST /api/site/items/:id/feedback 分得清不存在、坏请求与成交", async () => {
  const Fastify = (await import("fastify")).default;
  const { registerItemFeedback } = await import("../apps/api/src/routes/item-feedback.ts");
  const app = Fastify();
  registerItemFeedback(app);
  after(() => app.close());
  const post = (payload: Record<string, unknown>, id: string) =>
    app.inject({ method: "POST", url: `/api/site/items/${id}/feedback`, headers: { "x-real-ip": "203.0.113.30" }, payload });

  const live = await publish("route");
  const missing = await post({ voterId: `route-${T}`, vote: "useful" }, "no-such-item");
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().code, "not_found");

  // 没写 vote 的请求不是「取消」：取消必须显式写 null。
  const invalid = await post({ voterId: `route-${T}` }, live);
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().code, "invalid_request");

  // 数字/对象不是「没写」：静默当成 undefined 会让一次错请求看起来像成功。
  const badReason = await post({ voterId: `route-${T}`, vote: "not_useful", reasonCode: 42 }, live);
  assert.equal(badReason.statusCode, 400);
  assert.equal(badReason.json().code, "invalid_request");
  const badNote = await post({ voterId: `route-${T}`, vote: "not_useful", note: { text: "摘要不准" } }, live);
  assert.equal(badNote.statusCode, 400);
  const badTopic = await post({ voterId: `route-${T}`, vote: "useful", topicSlug: ["openai"] }, live);
  assert.equal(badTopic.statusCode, 400);
  assert.equal((await rowsOf(live)).length, 0, "坏类型一行都没落");

  const ok = await post({ voterId: `route-${T}`, vote: "not_useful", reasonCode: "outdated", topicSlug: "openai" }, live);
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.headers["cache-control"], "no-store");
  assert.deepEqual(ok.json(), { vote: "not_useful", reasonCode: "outdated", note: null });

  const cleared = await post({ voterId: `route-${T}`, vote: null }, live);
  assert.deepEqual(cleared.json(), { vote: null, reasonCode: null, note: null });
  assert.equal((await rowsOf(live)).length, 0);
});
