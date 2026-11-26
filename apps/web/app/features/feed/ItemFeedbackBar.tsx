// 条目「有用 / 没用」（PRD §3）：卡片与详情页共用的一条轻量反馈。
//
// 三件约束：
//   · 服务端渲染安全——票是浏览器自己的事（localStorage 里的 voterId 与本地回显），首帧一律按
//     「还没投」渲染，挂载后才亮起按钮，因此不会与服务端 HTML 打架；
//   · 一次点击就是一次写入——点「没用」立刻记票并展开原因胶囊，原因与备注再各自补一次 PUT 语义的
//     重复提交（同一条同一个人只有一行，切来切去不会攒出多票）；
//   · 卡片上整块是链接的点击层（after:absolute inset-0），按钮必须 relative z-10 才能被点到。
import { useState } from "react";
import { useLocation } from "react-router";
import type { ItemFeedbackState, ItemFeedbackVote } from "@yuanjian/contracts/site";
import { ITEM_FEEDBACK_REASONS } from "@yuanjian/contracts/site";
import { itemVoterId, saveItemVote, useItemVote } from "../../lib/local-state";
import { topicContextOf } from "./topic-context";

/** 与后端的 FEEDBACK_NOTE_MAX 一致；界面上先挡住，省得白跑一趟。 */
const NOTE_MAX = 200;

export interface ItemFeedbackBarProps {
  /** The report being judged. */
  id: string;
  /** Cards are tight: no lead-in sentence, smaller controls. */
  compact?: boolean;
  className?: string;
}

export function ItemFeedbackBar({ id, compact = false, className = "" }: ItemFeedbackBarProps) {
  const { pathname } = useLocation();
  // 主题页取自己的 slug；监控看板经 MONITOR_TOPIC_SLUGS 映射到它绑定的主题（见 topic-context.ts）。
  const topicSlug = topicContextOf(pathname);
  const stored = useItemVote(id);
  const vote = stored?.vote ?? null;
  /** null 跟着票走：还没给原因的踩自动展开，给了就收起；true/false 是读者这次自己收放的。 */
  const [panel, setPanel] = useState<boolean | null>(null);
  /** 备注草稿；null 表示照存下来的那份显示。 */
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const note = draft ?? stored?.note ?? "";
  const open = vote === "not_useful" && (panel ?? !stored?.reasonCode);

  async function send(next: ItemFeedbackVote | null, reasonCode: string | null, noteText: string | null) {
    if (pending) return;
    const voterId = itemVoterId();
    if (!voterId) {
      setError("这个浏览器不允许保存本地标识，反馈暂时发不出去。");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const res = await fetch(`/api/site/items/${encodeURIComponent(id)}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ voterId, vote: next, reasonCode, note: noteText, topicSlug }),
      });
      if (!res.ok) {
        setError(res.status === 429 ? "点得有点快，过一分钟再试。" : "没能提交，稍后再试一次。");
        return;
      }
      const state = (await res.json()) as ItemFeedbackState;
      // 以接口回写的状态为准：切票时原因与备注会被服务端清掉，这里跟着清。存不进浏览器
      // （配额满/隐私模式）也照样更新本页的显示——票已经在服务端，界面不能停在旧态。
      saveItemVote(id, state.vote ? { vote: state.vote, reasonCode: state.reasonCode, note: state.note, at: new Date().toISOString() } : null);
      setDraft(null);
    } catch {
      setError("网络不通，稍后再试一次。");
    } finally {
      setPending(false);
    }
  }

  const size = compact ? "h-7 px-2.5 text-[12px]" : "h-8 px-3 text-[12.5px]";
  const base = `relative z-10 inline-flex shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${size}`;
  const idle = "border-line-soft bg-bg-sunk text-ink-3 hover:border-line-strong hover:text-ink";
  const on = "border-accent/45 bg-accent-soft text-accent";
  const reason = stored?.reasonCode ?? null;

  return (
    <div className={`relative z-10 ${className}`} data-item-feedback={id}>
      <div className="flex flex-wrap items-center gap-2">
        {!compact && <span className="text-[12.5px] text-ink-4">这条对你有用吗？</span>}
        <button
          type="button"
          aria-pressed={vote === "useful"}
          disabled={pending}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (vote === "useful") {
              setPanel(false);
              void send(null, null, null);
            } else {
              setPanel(false);
              void send("useful", null, null);
            }
          }}
          className={`${base} ${vote === "useful" ? on : idle}`}
        >
          有用
        </button>
        <button
          type="button"
          aria-pressed={vote === "not_useful"}
          disabled={pending}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (vote === "not_useful") {
              setPanel(false);
              void send(null, null, null);
            } else {
              setPanel(true);
              void send("not_useful", reason, note.trim() ? note.trim() : null);
            }
          }}
          className={`${base} ${vote === "not_useful" ? on : idle}`}
        >
          没用
        </button>
        {open && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setPanel(false);
            }}
            className="relative z-10 text-[12px] text-ink-4 hover:text-ink-2"
          >
            收起
          </button>
        )}
      </div>

      {open && (
        <div className="mt-2 rounded-control border border-line-soft bg-bg-sunk px-2.5 py-2">
          <p className="text-[12px] leading-relaxed text-ink-4">哪里不对？（可不选）</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {Object.entries(ITEM_FEEDBACK_REASONS).map(([code, label]) => (
              <button
                key={code}
                type="button"
                aria-pressed={reason === code}
                disabled={pending}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void send("not_useful", code, note.trim() ? note.trim() : null);
                }}
                className={`relative z-10 inline-flex h-6 items-center rounded-full border px-2.5 text-[12px] transition-colors disabled:opacity-50 ${reason === code ? on : idle}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="mt-2 flex items-end gap-2">
            <textarea
              value={note}
              rows={2}
              maxLength={NOTE_MAX}
              placeholder="想补充两句？（可不填）"
              onChange={(e) => setDraft(e.target.value)}
              className="relative z-10 min-h-[38px] w-full resize-none rounded-control border border-line-soft bg-surface px-2 py-1.5 text-[13px] leading-[1.6] text-ink outline-none placeholder:text-ink-4 focus:border-accent/45"
            />
            <div className="flex shrink-0 flex-col items-end gap-1">
              <span className="mono text-[11px] text-ink-4">
                {note.length}/{NOTE_MAX}
              </span>
              <button
                type="button"
                disabled={pending || !note.trim() || note.trim() === (stored?.note ?? "")}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void send("not_useful", reason, note.trim() ? note.trim() : null);
                }}
                className="relative z-10 inline-flex h-7 items-center rounded-full border border-line-soft bg-surface px-2.5 text-[12px] text-ink-3 transition-colors hover:border-line-strong hover:text-ink disabled:opacity-50"
              >
                保存备注
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PRD §3.1：点「有用」后给一句回执。卡片上省掉，免得每条都多一行。 */}
      {vote === "useful" && !compact && <p role="status" className="mt-1 text-[12px] text-ink-4">已记录，用于优化推荐。</p>}
      {error && <p className="mt-1 text-[12px] text-hot">{error}</p>}
    </div>
  );
}
