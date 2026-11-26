import assert from "node:assert/strict";
import { after, test } from "node:test";
import { beijingDate, beijingTime } from "@yuanjian/contracts/time";
import { trialTopicsForFocus } from "../app/features/trial/data.ts";
import { topicContextOf } from "../app/features/feed/topic-context.ts";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
after(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

let instance = 0;
async function reader(starred: unknown[] = []) {
  const values = new Map([["yuanjian-starred-items", JSON.stringify(starred)]]);
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    } },
  });
  // Reopening the page starts with an empty snapshot cache.
  const state: typeof import("../app/lib/local-state.ts") = await import(`../app/lib/local-state.ts?test=${instance++}`);
  return { state, values };
}

const displayDate = (value: string) => `${beijingDate(value)} ${beijingTime(value)}`;

test("import keeps bookmarks with invalid dates and persists displayable replacements", async () => {
  const invalid = ["broken", "", "999999-01-01", "+275760-09-13T00:00:00.000Z", null, 42, {}];
  const { state, values } = await reader();
  const before = Date.now();
  const report = state.importBundle(JSON.stringify({ version: 1, starred: invalid.map((date, i) => ({
    id: `import-${i}`, title: `Bookmark ${i}`, savedAt: date, publishedAt: date,
  })) }));
  assert.equal(report.starredAdded, invalid.length);
  const saved = JSON.parse(values.get(state.KEYS.starred)!);
  assert.equal(saved.length, invalid.length);
  for (const item of saved) {
    assert.equal(item.publishedAt, null);
    assert.ok(Date.parse(item.savedAt) >= before && Date.parse(item.savedAt) <= Date.now());
    assert.doesNotThrow(() => displayDate(item.savedAt));
  }
});

test("stored bookmarks with damaged dates remain readable, exportable and removable", async () => {
  const { state } = await reader([{ id: "stored", title: "Keep me", savedAt: "broken", publishedAt: "broken" }]);
  const starred = state.getStarred();
  assert.equal(starred.length, 1);
  assert.equal(starred[0]!.title, "Keep me");
  assert.equal(starred[0]!.publishedAt, null);
  assert.doesNotThrow(() => displayDate(starred[0]!.savedAt));
  assert.strictEqual(state.getStarred(), starred, "React snapshots must stay stable between changes");
  assert.deepEqual(state.exportBundle().starred, starred);
  state.removeStar("stored");
  assert.deepEqual(state.getStarred(), []);
});

test("valid dates are preserved and an import cannot replace an existing bookmark", async () => {
  const existing = { id: "valid", title: "Original", savedAt: "2026-09-29T08:30:00+08:00", publishedAt: "2026-09-28T23:00:00Z" };
  const { state } = await reader([existing]);
  const report = state.importBundle(JSON.stringify({ version: 1, starred: [{ ...existing, title: "Replacement", savedAt: "broken" }] }));
  assert.equal(report.starredAdded, 0);
  const [saved] = state.getStarred();
  assert.equal(saved!.title, existing.title);
  assert.equal(saved!.savedAt, existing.savedAt);
  assert.equal(saved!.publishedAt, existing.publishedAt);
});

// Failure cases before changing storage: another tab's writes must survive a cached-tab edit;
// unreadable bookmarks must not be overwritten and failed writes must not report success.
test("a cached tab merges newer saved bookmarks and read marks before writing", async () => {
  const { state, values } = await reader([{ id: "old", title: "Old" }]);
  state.getStarred();
  state.getReadIds();
  values.set(state.KEYS.starred, JSON.stringify([{ id: "other-tab", title: "Other tab" }, { id: "old", title: "Old" }]));
  values.set(state.KEYS.read, JSON.stringify(["other-tab"]));
  state.toggleStar({ id: "new", title: "New", summary: null, sourceName: "", publishedAt: null, score: null, aiSelected: false });
  state.markRead("new");
  assert.deepEqual(state.getStarred().map((s) => s.id), ["new", "other-tab", "old"]);
  assert.deepEqual(state.getReadIds(), ["new", "other-tab"]);
});

test("failed bookmark writes and damaged existing data do not report a successful toggle", async () => {
  const { state, values } = await reader();
  const item = { id: "new", title: "New", summary: null, sourceName: "", publishedAt: null, score: null, aiSelected: false };
  values.set(state.KEYS.starred, "damaged original data");
  assert.equal(state.toggleStar(item), false);
  assert.equal(values.get(state.KEYS.starred), "damaged original data");
  window.localStorage.setItem = () => { throw new Error("quota"); };
  assert.equal(state.toggleStar(item), false);
});

test("reading goals restore legacy choices and persist multiple selections", async () => {
  const { state, values } = await reader();
  const key = "yuaneye-onboarding-profile-v1";
  const survey = { focus: ["ai-practice"], goal: "overview", depth: "standard", cadence: "daily" };
  values.set(key, JSON.stringify(survey));
  assert.deepEqual(state.getOnboardingProfile().goal, ["overview"]);
  state.saveOnboardingProfile({ focus: ["ai-practice"], goal: ["overview", "risk"], depth: "standard", cadence: "daily" });
  assert.deepEqual(JSON.parse(values.get(key)!).goal, ["overview", "risk"]);
  assert.deepEqual(state.getOnboardingProfile().goal, ["overview", "risk"]);
});

test("customer-industry focus is retained in the onboarding survey", async () => {
  const { state } = await reader();
  state.saveOnboardingProfile({ focus: ["petrochemical-fiber"], goal: ["overview"], depth: "standard", cadence: "daily" });
  assert.deepEqual(state.getOnboardingProfile().focus, ["petrochemical-fiber"]);
  assert.deepEqual(trialTopicsForFocus(["petrochemical-fiber"]), ["petrochemical-fiber"]);
});

// 条目「有用 / 没用」：匿名标识只生成一次，票在刷新后仍亮在原位；存储被拒时不能假装投上了。
test("one browser keeps one voter id and remembers the vote across a reload", async () => {
  const { state } = await reader();
  const voter = state.itemVoterId();
  assert.match(voter, /^[A-Za-z0-9_-]{8,64}$/);
  assert.equal(state.itemVoterId(), voter, "同一浏览器不换身份");
  state.saveItemVote("item-1", { vote: "not_useful", reasonCode: "bad_summary", note: "摘要读不懂", at: "2026-11-25T09:00:00.000Z" });

  // 刷新页面：同一份 storage，新开的模块实例。
  const reopened: typeof import("../app/lib/local-state.ts") = await import(`../app/lib/local-state.ts?reload=${instance++}`);
  assert.equal(reopened.itemVoterId(), voter);
  assert.deepEqual(reopened.getItemVote("item-1"), { vote: "not_useful", reasonCode: "bad_summary", note: "摘要读不懂", at: "2026-11-25T09:00:00.000Z" });

  reopened.saveItemVote("item-1", null);
  assert.equal(reopened.getItemVote("item-1"), null, "取消后回显一起消失");
  assert.equal(reopened.itemVoterId(), voter, "取消投票不换身份");
});

test("a browser that refuses storage cannot identify the voter or persist a vote", async () => {
  const { state, values } = await reader();
  window.localStorage.getItem = () => { throw new Error("blocked"); };
  window.localStorage.setItem = () => { throw new Error("quota"); };
  assert.equal(state.itemVoterId(), "", "存不住标识就不投票");
  state.saveItemVote("item-2", { vote: "useful", reasonCode: null, note: null, at: "2026-11-25T09:00:00.000Z" });
  assert.equal(values.get(state.KEYS.itemVotes) ?? null, null, "一行都没写进 storage");
  assert.equal(state.getItemVote("item-2")?.vote, "useful", "只在这个标签页的内存里");
});

test("a vote the browser cannot persist still shows what the server stored", async () => {
  const { state } = await reader();
  const voter = state.itemVoterId(); // 标识读得出来（本页照常能投）
  state.saveItemVote("item-3", { vote: "useful", reasonCode: null, note: null, at: "2026-11-25T09:00:00.000Z" });

  // 配额满：之后每次写入都失败，但服务端已经收下了这次改票。
  window.localStorage.setItem = () => { throw new Error("quota"); };
  state.saveItemVote("item-3", { vote: "not_useful", reasonCode: "outdated", note: null, at: "2026-11-25T09:05:00.000Z" });
  assert.equal(state.getItemVote("item-3")?.vote, "not_useful", "不能停在旧票上");
  assert.equal(state.getItemVote("item-3")?.reasonCode, "outdated");
  assert.equal(state.itemVoterId(), voter);

  // 取消也一样：写不进去也不能把界面卡回旧态。
  state.saveItemVote("item-3", null);
  assert.equal(state.getItemVote("item-3"), null);
});

test("反馈的主题上下文：主题页取自己的 slug，监控看板映射到它绑定的主题", () => {
  assert.equal(topicContextOf("/topics/ransomware-intelligence"), "ransomware-intelligence");
  assert.equal(topicContextOf("/topics/customs-compliance/page/2"), "customs-compliance");
  // 看板与主题页列的是同一批条目：看板上点的「没用」要记到主题名下，不能成为无主反馈。
  assert.equal(topicContextOf("/monitors/ransomware"), "ransomware-intelligence");
  assert.equal(topicContextOf("/monitors/customs"), "customs-compliance");
  // 认不出来的域名/页面不带主题。
  assert.equal(topicContextOf("/monitors/petrochemical"), null);
  assert.equal(topicContextOf("/monitors/ransomware/extra"), "ransomware-intelligence");
  assert.equal(topicContextOf("/all"), null);
  assert.equal(topicContextOf("/items/some-id"), null);
});
