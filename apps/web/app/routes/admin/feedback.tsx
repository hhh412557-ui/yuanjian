import { ADMIN, SITE } from "@yuanjian/site";
import { useState } from "react";
import { Form, useSearchParams } from "react-router";
import type { Route } from "./+types/feedback";
import type { AdminFeedback, AdminFeedbackRow, AdminItemFeedback, AdminItemFeedbackBucket } from "@yuanjian/contracts/admin";
import { ITEM_FEEDBACK_REASONS } from "@yuanjian/contracts/site";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { bj } from "../../features/admin/format";
import { FEEDBACK_STATUS } from "../../features/admin/labels";
import { AdminPage, Badge, Button, Card, DataTable, Empty, FilterChips, Input, Pager, ReasonDialog, Select, Stat, Textarea, Time } from "../../features/admin/ui";
import { safeHttpHref } from "../../lib/safe-url";



/** 两个 Tab 各读各的接口：意见箱是人写的留言，条目反馈是计数信号，混在一张表里谁也读不懂。 */
export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  if (url.searchParams.get("tab") === "item") {
    return { tab: "item" as const, item: await adminGet<AdminItemFeedback>(request, "/api/admin/item-feedback/stats") };
  }
  return { tab: "inbox" as const, inbox: await adminGet<AdminFeedback>(request, `/api/admin/feedback${url.search}`) };
}

export const meta: Route.MetaFunction = () => [{ title: `反馈 · ${SITE.name} 后台` }];

const TONE: Record<string, "accent" | "warn" | "ok" | "muted"> = { new: "accent", triaged: "warn", replied: "ok", resolved: "ok", spam: "muted" };

function FeedbackCard({ f }: { f: AdminFeedbackRow }) {
  const { run, pending } = useAdminAction();
  const [note, setNote] = useState(f.note ?? "");
  const [dialog, setDialog] = useState<null | "ban" | "erase">(null);
  const base = `/api/admin/feedback/${f.id}`;
  const version = new Date(f.updated_at).toISOString();
  const pageHref = safeHttpHref(f.page_url);
  return (
    <article className="rounded-panel bg-surface p-4 ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
        <span className="num font-medium text-ink-2">#{f.id}</span>
        <Badge tone={TONE[f.status] ?? "muted"}>{FEEDBACK_STATUS[f.status] ?? f.status}</Badge>
        <Time at={f.created_at} />
        {f.email && <a className="text-accent" href={`mailto:${f.email}`}>{f.email}</a>}
        {pageHref
          ? <a className="max-w-[320px] truncate hover:text-accent" href={pageHref} target="_blank" rel="noopener noreferrer">{f.page_url}</a>
          : f.page_url && <span className="max-w-[320px] truncate text-ink-4" title="不安全的页面地址，已禁用链接">{f.page_url}</span>}
        {f.from_source > 1 && <Badge tone="info" title="同一来源（IP 与浏览器家族的不可逆标识）">同来源 {f.from_source} 条</Badge>}
        {f.banned && <Badge tone="bad">来源已封禁</Badge>}
        {!f.forwarded_at && f.status === "new" && (
          <Badge tone="warn" title={f.forward_error && f.forward_error !== "pending" ? `还没有转发到内部飞书群：${f.forward_error}` : "还没有转发到内部飞书群"}>未转发</Badge>
        )}
      </div>
      <p className="mt-2.5 whitespace-pre-wrap text-[14px] leading-relaxed text-ink">{f.content}</p>
      {f.screenshot === "local" && (
        <a href={`${base}/screenshot`} target="_blank" rel="noreferrer" className="mt-2 inline-block">
          <img src={`${base}/screenshot`} alt="反馈截图" loading="lazy" className="max-h-48 rounded-control ring-1 ring-line" />
        </a>
      )}
      {f.screenshot === "feishu" && <p className="mt-2 text-[12.5px] text-ink-4">截图已随反馈转到内部飞书群。</p>}
      {f.screenshot === "gone" && <p className="mt-2 text-[12.5px] text-ink-4">截图未能转到飞书，已删除。</p>}
      <div className="mt-3 grid gap-2 sm:grid-cols-[180px_1fr_auto] sm:items-start">
        <Select
          aria-label="处理状态"
          value={f.status}
          disabled={!!pending}
          onChange={(e) => run("PATCH", base, { status: e.target.value, version }, { label: "status", success: "状态已更新" })}
        >
          {Object.entries(FEEDBACK_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        <Textarea rows={1} className="!min-h-[38px]" placeholder="处理备注（仅内部可见）" value={note} onChange={(e) => setNote(e.target.value)} />
        <div className="flex gap-1.5">
          <Button size="md" disabled={note === (f.note ?? "")} busy={pending === "note"} onClick={() => run("PATCH", base, { note: note || null, version }, { label: "note", success: "备注已保存" })}>
            保存备注
          </Button>
          <Button tone="ghost" onClick={() => setDialog(f.banned ? null : "ban")} disabled={f.banned} title="拒绝这个来源的后续反馈">封禁来源</Button>
          <Button tone="ghost" onClick={() => setDialog("erase")} title="按隐私说明删除提交者的资料">删除资料</Button>
        </div>
      </div>
      <ReasonDialog
        open={dialog === "ban"}
        title="封禁这个反馈来源"
        description={`同一来源之后提交反馈会被拒绝。来源标识不可还原成 IP。${ADMIN.banNote ?? ""}`}
        danger
        confirmLabel="封禁"
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => (await run("POST", "/api/admin/feedback-bans", { sourceHash: f.source_hash, reason }, { label: "ban", success: "已封禁" })) !== null}
      />
      <ReasonDialog
        open={dialog === "erase"}
        title="删除提交者资料"
        description="删除正文、邮箱、页面地址和截图，只保留处理记录。不可恢复。"
        danger
        confirmLabel="删除"
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => (await run("POST", `${base}/erase`, { reason }, { label: "erase", success: "资料已删除" })) !== null}
      />
    </article>
  );
}

export default function FeedbackAdmin({ loaderData }: Route.ComponentProps) {
  const [sp] = useSearchParams();
  const onItem = sp.get("tab") === "item";
  return (
    <AdminPage
      title="反馈"
      subtitle={onItem ? "读者对单条情报的「有用 / 没用」，用来校准评分与筛选，不直接改排序。" : ADMIN.feedbackNote}
      actions={
        <FilterChips
          param="tab"
          options={[
            { value: "", label: "意见箱" },
            { value: "item", label: "条目有用性反馈" },
          ]}
        />
      }
    >
      {loaderData.tab === "item" ? <ItemFeedbackView data={loaderData.item} /> : <InboxView data={loaderData.inbox} />}
    </AdminPage>
  );
}

function InboxView({ data }: { data: AdminFeedback }) {
  const { rows, counts, bans, page } = data;
  const [sp] = useSearchParams();
  const { run } = useAdminAction();
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return (
    <>
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <FilterChips
          param="status"
          options={[{ value: "", label: "全部", count: total }, ...Object.entries(FEEDBACK_STATUS).map(([k, v]) => ({ value: k, label: v, count: counts[k] ?? 0 }))]}
        />
        <Form method="get" className="w-full max-w-xs">
          {sp.get("status") && <input type="hidden" name="status" value={sp.get("status")!} />}
          <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="搜索内容、邮箱、页面" aria-label="搜索反馈" />
        </Form>
      </div>
      <div className="space-y-3">
        {rows.length ? rows.map((f) => <FeedbackCard key={`${f.id}-${f.updated_at}`} f={f} />) : <Card><Empty>没有符合条件的反馈</Empty></Card>}
      </div>
      <Pager page={page} hasMore={rows.length === 50} />
      {bans.length > 0 && (
        <Card className="mt-8" title="已封禁的来源">
          <ul className="space-y-2 text-[13px]">
            {bans.map((b) => (
              <li key={b.source_hash} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-mono text-[12px] text-ink-3">{b.source_hash}</span> · {b.reason} · {b.created_by} · {bj(b.created_at, true)}
                </span>
                <Button size="sm" tone="ghost" onClick={() => run("DELETE", `/api/admin/feedback-bans/${encodeURIComponent(b.source_hash)}`, undefined, { label: `unban-${b.source_hash}`, success: "已解除封禁" })}>
                  解除
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

/** 有用率印成百分数；分母为 0 时印「—」而不是 0%，免得空板块看起来像是全被踩。 */
const rate = (b: AdminItemFeedbackBucket) => (b.total === 0 ? "—" : `${Math.round(b.useful_rate * 100)}%`);

const BUCKET_COLUMNS = [
  { key: "total", label: "票数", align: "right" as const, render: (r: AdminItemFeedbackBucket) => r.total.toLocaleString("zh-CN") },
  { key: "useful", label: "有用", align: "right" as const, render: (r: AdminItemFeedbackBucket) => r.useful.toLocaleString("zh-CN") },
  { key: "not_useful", label: "没用", align: "right" as const, render: (r: AdminItemFeedbackBucket) => r.not_useful.toLocaleString("zh-CN") },
  { key: "rate", label: "有用率", align: "right" as const, render: (r: AdminItemFeedbackBucket) => rate(r) },
];

/**
 * 条目有用性反馈（PRD §3.3）。这里只读：不提供任何改写线上排序的按钮——少量误点或恶意点击
 * 不该污染信息流。真正被消费的是「导出校准样本」，拿到 eval-selection.ts 里当金标跑一遍，
 * 再由人决定改不改评分口径。
 */
function ItemFeedbackView({ data }: { data: AdminItemFeedback }) {
  const { totals, by_topic, by_source, by_profile, by_score, reasons, recent, exportable } = data;
  const reasonLabel = (code: string | null) => (code ? ITEM_FEEDBACK_REASONS[code] ?? code : "未选原因");
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="总票数" value={totals.total.toLocaleString("zh-CN")} hint={`${totals.voters.toLocaleString("zh-CN")} 位读者（同一浏览器对同一条只有一票）`} />
        <Stat label="有用" value={totals.useful.toLocaleString("zh-CN")} tone="ok" />
        <Stat label="没用" value={totals.not_useful.toLocaleString("zh-CN")} tone="bad" />
        <Stat label="有用率" value={rate(totals)} hint="有用 ÷ 总票数" />
      </div>

      <Card
        title="导出校准样本"
        right={
          exportable > 0
            ? <a href="/api/admin/item-feedback/export" className="inline-flex h-9 items-center gap-1.5 rounded-control bg-surface px-3.5 text-[13.5px] font-medium text-ink ring-1 ring-line-strong transition-colors hover:bg-bg-sunk">导出 JSONL（{exportable} 条）</a>
            : <Button disabled>还没有可导出的反馈</Button>
        }
      >
        <p className="text-[13px] leading-relaxed text-ink-3">
          一份 JSONL，每行一条：<code className="font-mono text-[12px]">有用 → select</code>、<code className="font-mono text-[12px]">没用 → reject</code>，
          <code className="font-mono text-[12px]">samplingContext.samplingStratum</code> 记读者选的原因，可直接交给
          <code className="font-mono text-[12px]">scripts/eval-selection.ts</code> 当金标跑。撤回的条目不在样本里。
        </p>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="按主题">
          <DataTable
            rows={by_topic}
            rowKey={(r) => r.topic_slug ?? "-"}
            empty="还没有票"
            columns={[{ key: "name", label: "主题", render: (r) => r.name }, ...BUCKET_COLUMNS]}
          />
        </Card>
        <Card title="按信源（踩得最多的在前）">
          <DataTable
            rows={by_source}
            rowKey={(r) => r.source_id}
            empty="还没有票"
            columns={[{ key: "name", label: "信源", render: (r) => r.name }, ...BUCKET_COLUMNS]}
          />
        </Card>
        <Card title="按评分档">
          <DataTable
            rows={by_score}
            rowKey={(r) => r.bucket}
            empty="还没有票"
            columns={[{ key: "name", label: "分数区间", render: (r) => r.bucket }, ...BUCKET_COLUMNS]}
          />
        </Card>
        <Card title="按评分口径">
          <DataTable
            rows={by_profile}
            rowKey={(r) => r.score_profile ?? "-"}
            empty="还没有票"
            columns={[{ key: "name", label: "口径", render: (r) => r.score_profile ?? "全站通用" }, ...BUCKET_COLUMNS]}
          />
        </Card>
      </div>

      <Card title="「没用」的原因">
        <DataTable
          rows={reasons}
          rowKey={(r) => r.reason_code ?? "-"}
          empty="还没有人写原因（跳过原因也算一次踩）"
          columns={[
            { key: "reason", label: "原因", render: (r) => reasonLabel(r.reason_code) },
            { key: "count", label: "次数", align: "right", render: (r) => r.count.toLocaleString("zh-CN") },
          ]}
        />
      </Card>

      <Card title="最近的「没用」">
        <DataTable
          rows={recent}
          rowKey={(r) => r.article_id}
          empty="还没有踩"
          columns={[
            { key: "title", label: "条目", render: (r) => <a className="hover:text-accent" href={`/items/${r.article_id}`} target="_blank" rel="noreferrer">{r.title}</a> },
            { key: "source", label: "信源", render: (r) => r.source_name },
            { key: "reason", label: "原因", render: (r) => reasonLabel(r.reason_code) },
            { key: "note", label: "备注", render: (r) => r.note ?? <span className="text-ink-4">—</span> },
            { key: "score", label: "分", align: "right", render: (r) => (r.domain_score ?? r.score ?? "—").toString() },
            { key: "at", label: "时间", render: (r) => <Time at={r.updated_at} /> },
          ]}
        />
      </Card>
    </div>
  );
}
