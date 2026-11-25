// 条目级「有用 / 没用」反馈（PRD §3）：一个访客对一条情报只有一票，可以切换，也可以取消。
//
// 三件事在这里定：
//   · 存什么——浏览器自己生成的匿名 voterId 只以 HMAC 落库（voter_hash），服务端无法把某个访客
//     认出来，却能保证同一浏览器对同一条只算一票；
//   · 能不能投——条目必须是现在公开的（撤回、未发布的都不收），否则一条已下线的链接会攒出票来，
//     校准样本里全是读者看不到的内容；
//   · 投多快——按 IP 与 voter 各限每分钟 30 次，先于任何数据库读写，刷接口的打不到库上。
//
// 与全站意见箱（operations/feedback.ts）是两套东西：那张表存人写的留言、要转发到内部群；
// 这张表只存计数信号，用来统计与导出校准样本，首期不改线上排序。
import { createHmac } from "node:crypto";
import type { ItemFeedbackState, ItemFeedbackVote } from "@yuanjian/contracts/site";
import { ITEM_FEEDBACK_REASONS } from "@yuanjian/contracts/site";
import { credential } from "../config.ts";
import { sql } from "../db.ts";
import { itemAvailability } from "../publication/availability.ts";

export class ItemFeedbackRejected extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: number;
  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** 与站点其它接口同一个条目 id 形状；不合形状的当作不存在，不去查库。 */
const ARTICLE_ID = /^[a-zA-Z0-9_-]{1,80}$/;
const VOTER_ID = /^[A-Za-z0-9_-]{8,64}$/;
const REASONS = new Set(Object.keys(ITEM_FEEDBACK_REASONS));
/** 「没用」的一句话备注上限（PRD §3.1）。 */
export const FEEDBACK_NOTE_MAX = 200;
const PER_MINUTE = 30;

/**
 * voterId → 落库的 voter_hash。用途串（`item-feedback|`）与全站意见箱分开：两处的来源标识
 * 即使同一台机器也不该能互相比对。
 */
export function voterHash(voterId: string): string {
  const secret = credential("auth", "SESSION_SECRET") ?? "dev-item-feedback-secret";
  return createHmac("sha256", secret).update(`item-feedback|${voterId}`).digest("base64url").slice(0, 24);
}

/** 每来源每分钟的次数；到期即丢，表大了顺手清一遍，与全站意见箱同一套写法。 */
const recent = new Map<string, number[]>();
function rateLimit(key: string): void {
  const now = Date.now();
  const list = (recent.get(key) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= PER_MINUTE) throw new ItemFeedbackRejected(429, "rate_limited", "操作太频繁，请稍后再试。", 60);
  list.push(now);
  recent.set(key, list);
  if (recent.size > 5000) for (const [k, v] of recent) if (v.every((t) => now - t > 60_000)) recent.delete(k);
}

export interface ItemFeedbackInput {
  /** The report the reader voted on. */
  id: string;
  voterId: string;
  /** null takes the vote back (the click that un-highlights the button). */
  vote: ItemFeedbackVote | null;
  reasonCode?: string | null;
  note?: string | null;
  /** The topic the reader was looking at, when they voted from a topic page. */
  topicSlug?: string | null;
  ip: string;
}

function cleanNote(note: string | null | undefined): string | null {
  const value = (note ?? "").trim();
  if (!value) return null;
  if (value.length > FEEDBACK_NOTE_MAX) throw new ItemFeedbackRejected(400, "invalid_request", `备注最多 ${FEEDBACK_NOTE_MAX} 字。`);
  return value;
}

function cleanReason(reason: string | null | undefined): string | null {
  const value = (reason ?? "").trim();
  if (!value) return null;
  if (!REASONS.has(value)) throw new ItemFeedbackRejected(400, "invalid_request", "原因不在可选范围内。");
  return value;
}

/** 主题 slug 只当上下文留痕：形状不对就当作没有，不因为一个上下文值拒掉整次反馈。 */
function cleanTopic(slug: string | null | undefined): string | null {
  const value = (slug ?? "").trim();
  return /^[a-z0-9-]{1,60}$/.test(value) ? value : null;
}

/**
 * Submits, switches or takes back one reader's vote and returns the state it stored. Idempotent by
 * (article_id, voter_hash): voting the same way twice leaves one row, the way the button reads.
 */
export async function submitItemFeedback(input: ItemFeedbackInput): Promise<ItemFeedbackState> {
  if (!ARTICLE_ID.test(input.id)) throw new ItemFeedbackRejected(404, "not_found", "条目不存在。");
  if (!VOTER_ID.test(input.voterId ?? "")) throw new ItemFeedbackRejected(400, "invalid_request", "缺少匿名投票标识。");
  if (input.vote !== null && input.vote !== "useful" && input.vote !== "not_useful") {
    throw new ItemFeedbackRejected(400, "invalid_request", "票型只能是 useful 或 not_useful。");
  }
  const hash = voterHash(input.voterId);
  // 限频先于查库与写入：被刷的时候不该产生任何数据库读。
  rateLimit(`i:${input.ip || "unknown"}`);
  rateLimit(`v:${hash}`);

  const availability = (await itemAvailability([input.id]))[input.id];
  if (availability?.status !== "public" && availability?.status !== "summary-only") {
    throw new ItemFeedbackRejected(404, "not_found", "条目不存在或已下线。");
  }

  if (input.vote === null) {
    await sql`DELETE FROM item_feedback WHERE article_id = ${input.id} AND voter_hash = ${hash}`;
    return { vote: null, reasonCode: null, note: null };
  }
  // 原因与备注只属于「没用」：切到「有用」时一并清掉，免得旧备注挂在新票型上。
  const notUseful = input.vote === "not_useful";
  const reason = notUseful ? cleanReason(input.reasonCode) : null;
  const note = notUseful ? cleanNote(input.note) : null;
  const topic = cleanTopic(input.topicSlug);

  await sql`
    INSERT INTO item_feedback (article_id, topic_slug, vote, reason_code, note, voter_hash)
    VALUES (${input.id}, ${topic}, ${input.vote}, ${reason}, ${note}, ${hash})
    ON CONFLICT (article_id, voter_hash) DO UPDATE SET
      vote = EXCLUDED.vote,
      reason_code = EXCLUDED.reason_code,
      note = EXCLUDED.note,
      -- 主题只在这次带了上下文时更新：从主信息流改票不该抹掉当初从主题页留下的归属。
      topic_slug = coalesce(EXCLUDED.topic_slug, item_feedback.topic_slug),
      updated_at = now()`;
  return { vote: input.vote, reasonCode: reason, note };
}
