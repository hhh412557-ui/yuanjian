// 勒索情报板块：专用档上线后这批条目不再坐全站精选的座位（analyze.ts：专用档 selected 恒 false、
// 通用 score 恒 null），若板块仍按精选口径筛，一整个板块会归零。所以它改走「列出」（listed: true）：
// 该标签下的全部公开条目都进板块，排序用本档业务分。这里钉住四件事：
//   · 没精选的勒索条目进得来；
//   · 别的条目不因为放宽口径混进来（含撤回件），标签主题的精选口径也没被连带放宽；
//   · 排序是 北京日 → 本档业务分 → 时间，不是按时间把最该看的埋在当天末尾；
//   · 没分（或只有分没有轴）的条目仍然照常显示，只是不挂分数。
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@yuanjian/backend/db";
import { findTopic, loadTopicPage, topicMembership } from "@yuanjian/backend/publication/topics";

after(closeDb);

const RANSOM = findTopic("ransomware-intelligence")!;
const NETSEC = findTopic("network-security")!;

interface Row {
  suffix: string;
  title: string;
  at: string;
  tags: string[];
  selected?: boolean;
  visibility?: string;
  /** 专用档业务分；null 表示还没回填。 */
  domain?: number | null;
  /** 有分没有轴：详情页画不出拆解，卡片也就不该挂分数。 */
  axes?: boolean;
  /** 不挂在勒索信源上，走另一个源。 */
  other?: boolean;
}

test("a desk that keeps no seat still fills its board, newest day first and best score first", async () => {
  const prefix = `rm-board-${tag()}`;
  const rmSource = `${prefix}-rm`;
  const otherSource = `${prefix}-other`;
  const now = new Date("2026-01-03T00:00:00Z");
  const axes = { sourceCredibility: 3, eventImpact: 4, dataSubstance: 3, novelty: 4, actionability: 4 };

  const rows: Row[] = [
    // 同一天：分值高者在前，即使它发得更早。
    { suffix: "a", title: "LockBit 声称攻击某制造企业", at: "2026-01-01T02:00:00Z", tags: ["勒索情报", "网络安全"], domain: 82, axes: true },
    { suffix: "b", title: "Akira 新增两名受害者", at: "2026-01-01T06:00:00Z", tags: ["勒索情报"], domain: 74, axes: true },
    // 只有分没有轴：仍按分排在 b 之后，但页面上不挂分数。
    { suffix: "noaxes", title: "Clop 公布新一批泄露站点", at: "2026-01-01T05:00:00Z", tags: ["勒索情报"], domain: 65 },
    // 完全没回填：排在当天最后，照样收录。
    { suffix: "unscored", title: "某医院披露勒索事件", at: "2026-01-01T07:00:00Z", tags: ["勒索情报"] },
    // 次日的低分条目压过前一日的高分条目：北京日优先。
    { suffix: "nextday", title: "RansomHub 新变种活动", at: "2026-01-02T01:00:00Z", tags: ["勒索情报"], domain: 40, axes: true },
    // 撤回件：分再高也不进板块。
    { suffix: "withdrawn", title: "已撤回的勒索报道", at: "2026-01-01T03:00:00Z", tags: ["勒索情报"], domain: 99, axes: true, visibility: "withdrawn" },
    // 对照组：别的主题的精选条目，不该被勒索板块收走。
    { suffix: "other", title: "某厂商发布安全公告", at: "2026-01-01T04:00:00Z", tags: ["网络安全"], selected: true, other: true },
  ];

  await sql`INSERT INTO sources (id, name, kind, tier, tags) VALUES (${rmSource}, ${rmSource}, 'rss', 'T2', ${["勒索情报"]})`;
  await sql`INSERT INTO sources (id, name, kind, tier, tags) VALUES (${otherSource}, ${otherSource}, 'rss', 'T2', ${["网络安全"]})`;
  for (const row of rows) {
    const id = `${prefix}-${row.suffix}`;
    const at = new Date(row.at);
    const sourceId = row.other ? otherSource : rmSource;
    await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
      VALUES (${id}, ${sourceId}, ${id}, ${`https://example.org/${id}`}, ${row.title}, ${at}, ${at})`;
    await sql`INSERT INTO publications (article_id, source_id, title, url, discovered_at, timeline_at, sort_at, visible_after,
        selected, eligible, visibility, channel, tags, score_profile, domain_score, score_axes)
      VALUES (${id}, ${sourceId}, ${row.title}, ${`https://example.org/${id}`}, ${at}, ${at}, ${at}, ${at},
        ${row.selected ?? false}, true, ${row.visibility ?? "public"}, 'news', ${row.tags},
        ${row.domain == null ? null : "ransomware-monitor"}, ${row.domain ?? null},
        ${row.domain != null && row.axes ? sql.json(axes as never) : null})`;
  }

  const membership = new Map((await sql<{ id: string; topics: string[] }[]>`
    SELECT p.article_id AS id, ${topicMembership([RANSOM, NETSEC], now)} AS topics
    FROM publications p WHERE p.source_id IN (${rmSource}, ${otherSource})`).map((r) => [r.id, new Set(r.topics)]));
  const inTopic = (suffix: string) => membership.get(`${prefix}-${suffix}`) ?? new Set<string>();

  for (const suffix of ["a", "b", "noaxes", "unscored", "nextday"]) {
    assert.ok(inTopic(suffix).has(RANSOM.slug), `${suffix}: 没坐精选座位的条目仍归属勒索板块`);
  }
  assert.ok(!inTopic("withdrawn").has(RANSOM.slug), "撤回件不进板块");
  assert.ok(!inTopic("other").has(RANSOM.slug), "没有勒索标签的条目不进板块");
  // 放宽的只是「列出」这一档：别的标签主题仍按精选口径筛，带网络安全标签但没精选的条目不算进去。
  assert.ok(!inTopic("a").has(NETSEC.slug), "勒索板块的放宽没有连带放宽网络安全主题的精选口径");
  assert.ok(inTopic("other").has(NETSEC.slug), "对照组的精选条目照旧归属");

  const page = await loadTopicPage(RANSOM.slug, 1, now);
  assert.ok(page);
  assert.equal(page.topic.total, 5);
  assert.equal(page.topic.poolTotal, 5);
  assert.deepEqual(page.items.map((i) => i.id), ["nextday", "a", "b", "noaxes", "unscored"].map((s) => `${prefix}-${s}`),
    "北京日 → 业务分 → 时间：次日的低分条目在前，同一天的高分条目在前");

  const score = (suffix: string) => page.items.find((i) => i.id === `${prefix}-${suffix}`)!.domainScore;
  assert.deepEqual(score("nextday"), { profile: "ransomware-monitor", score: 40, axes });
  assert.equal(score("a")?.score, 82);
  // 只有分没有轴：排序用得上分，展示不挂分（详情页画不出拆解，挂上去只是空表格）。
  assert.equal(score("noaxes"), null);
  // 完全没回填：照样在列表里，只是没有分数。
  assert.equal(score("unscored"), null);
});
