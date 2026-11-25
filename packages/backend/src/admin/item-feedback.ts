// 后台的条目有用性反馈（PRD §3.3）：把 有用/没用 的票数按主题、信源、评分档与分数区间读成表，
// 并导出成 eval-selection.ts 能直接吃的校准样本。
//
// 首期不改线上排序：少量误点或恶意点击不该污染信息流。这里的产出只走「统计洞察 → 导出样本 →
// 校准发版」这一条路，所以查询是只读的，没有写回 publications.score 的入口。
import type {
  AdminItemFeedback, AdminItemFeedbackBucket, AdminItemFeedbackRow,
} from "@yuanjian/contracts/admin";
import { sql } from "../db.ts";
import { publicSourceName } from "../publication/rules.ts";
import { findTopic } from "../publication/topics.ts";

/** 每组的三列计数。做成函数而不是共享常量：postgres.js 的片段一次只能嵌进一条查询。 */
const buckets = () => sql`
  count(*)::int AS total,
  count(*) FILTER (WHERE f.vote = 'useful')::int AS useful,
  count(*) FILTER (WHERE f.vote = 'not_useful')::int AS not_useful`;

/** 分数区间：定制条目看业务分，通用条目看 AI 分（两者都是 0–100，分档同一套）。 */
const scoreBucket = () => sql`
  CASE
    WHEN coalesce(p.domain_score, p.score) IS NULL THEN '未评分'
    WHEN coalesce(p.domain_score, p.score) >= 80 THEN '80–100'
    WHEN coalesce(p.domain_score, p.score) >= 60 THEN '60–79'
    WHEN coalesce(p.domain_score, p.score) >= 40 THEN '40–59'
    ELSE '0–39'
  END`;

/** 面板块的展示顺序：高分在左，未评分垫底。 */
const SCORE_BUCKETS = ["80–100", "60–79", "40–59", "0–39", "未评分"];

/** A bucket's rate to three places, so the page can print it without dividing again. */
function withRate<T extends { total: number; useful: number }>(row: T): T & { useful_rate: number } {
  return { ...row, useful_rate: row.total === 0 ? 0 : +(row.useful / row.total).toFixed(3) };
}

/**
 * The tab's numbers in one read. Every table is a group-by over the same join; withdrawn reports are
 * left out, so a complaint about something the reader can no longer open does not sit in the sample.
 */
export async function itemFeedbackStats(): Promise<AdminItemFeedback> {
  const [totals, byTopic, bySource, byProfile, byScore, reasons, recent] = await Promise.all([
    sql<Array<{ total: number; useful: number; not_useful: number; voters: number }>>`
      SELECT ${buckets()}, count(DISTINCT f.voter_hash)::int AS voters
      FROM item_feedback f JOIN publications p ON p.article_id = f.article_id
      WHERE p.visibility <> 'withdrawn'`,
    sql<Array<AdminItemFeedbackBucket & { topic_slug: string | null }>>`
      SELECT f.topic_slug, ${buckets()}
      FROM item_feedback f JOIN publications p ON p.article_id = f.article_id
      WHERE p.visibility <> 'withdrawn'
      GROUP BY f.topic_slug ORDER BY count(*) DESC, f.topic_slug NULLS LAST LIMIT 20`,
    sql<Array<AdminItemFeedbackBucket & { source_id: string; name: string }>>`
      SELECT p.source_id, s.name, ${buckets()}
      FROM item_feedback f JOIN publications p ON p.article_id = f.article_id
      JOIN sources s ON s.id = p.source_id
      WHERE p.visibility <> 'withdrawn'
      GROUP BY p.source_id, s.name
      ORDER BY count(*) FILTER (WHERE f.vote = 'not_useful') DESC, count(*) DESC LIMIT 10`,
    sql<Array<AdminItemFeedbackBucket & { score_profile: string | null }>>`
      SELECT p.score_profile, ${buckets()}
      FROM item_feedback f JOIN publications p ON p.article_id = f.article_id
      WHERE p.visibility <> 'withdrawn'
      GROUP BY p.score_profile ORDER BY count(*) DESC`,
    sql<Array<AdminItemFeedbackBucket & { bucket: string }>>`
      SELECT ${scoreBucket()} AS bucket, ${buckets()}
      FROM item_feedback f JOIN publications p ON p.article_id = f.article_id
      WHERE p.visibility <> 'withdrawn'
      GROUP BY bucket`,
    sql<Array<{ reason_code: string | null; count: number }>>`
      SELECT f.reason_code, count(*)::int AS count
      FROM item_feedback f JOIN publications p ON p.article_id = f.article_id
      WHERE p.visibility <> 'withdrawn' AND f.vote = 'not_useful'
      GROUP BY f.reason_code ORDER BY count DESC`,
    sql<Array<AdminItemFeedbackRow & { topic_slug: string | null }>>`
      SELECT f.id, f.article_id, p.title, s.name AS source_name, f.topic_slug, f.vote, f.reason_code, f.note,
        p.score, p.domain_score, p.score_profile, f.created_at, f.updated_at
      FROM item_feedback f JOIN publications p ON p.article_id = f.article_id
      JOIN sources s ON s.id = p.source_id
      WHERE p.visibility <> 'withdrawn' AND f.vote = 'not_useful'
      ORDER BY f.updated_at DESC, f.id DESC LIMIT 20`,
  ]);
  const total = totals[0] ?? { total: 0, useful: 0, not_useful: 0, voters: 0 };
  const order = new Map(SCORE_BUCKETS.map((bucket, i) => [bucket, i]));
  return {
    totals: withRate(total),
    by_topic: byTopic.map((row) => ({ ...withRate(row), name: row.topic_slug ? findTopic(row.topic_slug)?.name ?? row.topic_slug : "未归属主题" })),
    by_source: bySource.map((row) => ({ ...withRate(row), name: publicSourceName(row.name) })),
    by_profile: byProfile.map((row) => withRate(row)),
    by_score: byScore.map((row) => withRate(row)).sort((a, b) => (order.get(a.bucket) ?? 99) - (order.get(b.bucket) ?? 99)),
    reasons,
    // bigserial 在 postgres.js 里是字符串：契约与表格都用数字，这里一次转好。
    recent: recent.map((row) => ({ ...row, id: Number(row.id), source_name: publicSourceName(row.source_name) })),
    exportable: total.total,
  };
}

/** One line of the calibration sample: the gold-set shape `scripts/eval-selection.ts` reads. */
interface GoldRow {
  caseId: string;
  material: { title: string; originalTitle: string | null; publishedAt: string | null; sourceName: string; bodyZh: string | null; bodyOriginal: string | null };
  sourceFacts: { sourceKind: string; sourceTier: string; firstParty: boolean; language: string };
  samplingContext: { benchmarkSplit: string; samplingStratum: string };
  gold: { decision: "select" | "reject" };
  /** 供人复核：此刻的分与读者写下的原因（eval 不读这两个键）。 */
  current: { score: number | null; domainScore: number | null; scoreProfile: string | null };
  feedback: { articleId: string; feedbackId: number; reasonCode: string | null; note: string | null; topicSlug: string | null; at: string };
}

/**
 * The calibration sample as JSONL, in the shape `scripts/eval-selection.ts` reads (GoldRow):
 * 有用 → `select`, 没用 → `reject`; `samplingContext.samplingStratum` carries the reason, so a run can
 * be read by 「与业务无关」 versus 「摘要或分类不准」. 没写原因的踩也导出（stratun 记 not_useful），
 * 由复核的人决定要不要用。
 *
 * `caseId` 必须一行一个：同一条目可能有多个人投不同的票，若拿 article_id 当 caseId，导入
 * SelectBench 时会撞 `(run_id, model, case_id)` 唯一键而丢行。票行的 id 拼进去才是唯一样本。
 */
export async function exportItemFeedbackJsonl(): Promise<{ filename: string; lines: string }> {
  const rows = await sql<Array<{
    id: number; article_id: string; vote: "useful" | "not_useful"; reason_code: string | null; note: string | null; topic_slug: string | null; updated_at: Date;
    title: string; original_title: string | null; summary: string | null; published_at: Date | null;
    score: number | null; domain_score: number | null; score_profile: string | null;
    source_kind: string; source_tier: string; first_party: boolean; source_name: string;
  }>>`
    SELECT f.id, f.article_id, f.vote, f.reason_code, f.note, f.topic_slug, f.updated_at,
      p.title, p.original_title, p.summary, p.published_at, p.score, p.domain_score, p.score_profile,
      s.kind AS source_kind, s.tier AS source_tier, (s.tier = 'T1') AS first_party, s.name AS source_name
    FROM item_feedback f JOIN publications p ON p.article_id = f.article_id
    JOIN sources s ON s.id = p.source_id
    WHERE p.visibility <> 'withdrawn'
    ORDER BY f.updated_at DESC, f.id DESC`;
  const lines = rows.map((row) => {
    const feedbackId = Number(row.id);
    const gold: GoldRow = {
      caseId: `${row.article_id}#fb-${feedbackId}`,
      material: {
        title: row.title,
        originalTitle: row.original_title,
        publishedAt: row.published_at ? row.published_at.toISOString() : null,
        sourceName: publicSourceName(row.source_name),
        // 站点对外呈现的就是这条中文摘要；原文正文不导出，样本只用来判断「该不该选」。
        bodyZh: row.summary,
        bodyOriginal: null,
      },
      sourceFacts: { sourceKind: row.source_kind, sourceTier: row.source_tier, firstParty: row.first_party, language: "zh" },
      samplingContext: { benchmarkSplit: "item-feedback", samplingStratum: row.reason_code ?? row.vote },
      gold: { decision: row.vote === "useful" ? "select" : "reject" },
      current: {
        score: row.score === null ? null : Number(row.score),
        domainScore: row.domain_score === null ? null : Number(row.domain_score),
        scoreProfile: row.score_profile,
      },
      feedback: { articleId: row.article_id, feedbackId, reasonCode: row.reason_code, note: row.note, topicSlug: row.topic_slug, at: row.updated_at.toISOString() },
    };
    return JSON.stringify(gold);
  });
  // 北京时间日期做文件名：导出的文件与报告里的日期口径一致。
  const stamp = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
  return { filename: `item-feedback-${stamp}.jsonl`, lines: lines.length ? `${lines.join("\n")}\n` : "" };
}
