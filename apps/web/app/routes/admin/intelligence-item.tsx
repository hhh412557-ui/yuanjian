import { useState } from "react";
import { Link, useBlocker, useBeforeUnload } from "react-router";
import { SITE } from "@yuanjian/site";
import { CATEGORY_KEYS, CATEGORY_LABELS } from "@yuanjian/contracts/taxonomy";
import type { AdminContentChain } from "@yuanjian/contracts/admin";
import type { Route } from "./+types/intelligence-item";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { AdminPage, Badge, Button, Card, Field, Input, Json, ReasonDialog, Select, Textarea, Time } from "../../features/admin/ui";
import { VISIBILITY_LABEL } from "../../features/admin/labels";

export async function loader({ request, params }: Route.LoaderArgs) {
  return adminGet<AdminContentChain>(request, `/api/admin/content/${encodeURIComponent(params.id)}`);
}
export const meta: Route.MetaFunction = () => [{ title: `维护情报 · ${SITE.name} 后台` }];
export default function IntelligenceItem({ loaderData }: Route.ComponentProps) {
  return <Editor key={`${loaderData.article.id}:${loaderData.override?.version ?? 0}`} c={loaderData} />;
}

function Editor({ c }: { c: AdminContentChain }) {
  const p = c.publication;
  const initial = { title: p?.title ?? c.article.title, summary: p?.summary ?? "", reason: p?.reason ?? "",
    category: p?.category ?? "", tags: (p?.tags ?? []).join(", "), selected: p?.selected ?? false };
  const [fields, setFields] = useState(initial);
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState("");
  const [dialog, setDialog] = useState<null | "restore" | "visibility">(null);
  const [visibility, setVisibility] = useState(p?.visibility ?? "public");
  const { run, busy } = useAdminAction();
  const changed = Object.keys(initial).filter(k => fields[k as keyof typeof fields] !== initial[k as keyof typeof initial]);
  const dirty = changed.length > 0;
  const blocker = useBlocker(dirty && !busy);
  useBeforeUnload(event => { if (dirty) { event.preventDefault(); event.returnValue = ""; } });
  const base = `/api/admin/content/${encodeURIComponent(c.article.id)}`;
  const version = c.override?.version ?? 0;
  const manualKeys = Object.keys(c.override?.fields ?? {});
  const field = (k: keyof typeof fields, value: string | boolean) => { setFields(s => ({ ...s, [k]: value })); setStatus(""); };

  async function save() {
    if (!reason.trim() || !dirty || busy) return;
    const patch: Record<string, unknown> = {};
    for (const k of changed) patch[k] = k === "tags" ? fields.tags.split(/[,，]/).map(t => t.trim()).filter(Boolean) : fields[k as keyof typeof fields];
    setStatus("正在保存…");
    const result = await run("POST", `${base}/override`, { fields: patch, reason: reason.trim(), version }, { success: "情报修改已保存" });
    setStatus(result ? "已保存，正在加载最新内容。" : "保存未完成，输入已保留。请查看错误提示；如有版本冲突，先复制修改内容，再刷新核对。");
  }

  return <AdminPage title="维护情报" subtitle={<span>{c.article.source_name} · <Time at={c.article.discovered_at} /> · {version ? `人工设置 v${version}` : "尚无人工设置"}</span>}
    actions={<><Link className="text-sm text-accent" to="/admin/intelligence">返回列表</Link><Link className="text-sm text-ink-3" to={`/admin/content/${c.article.id}`}>内容诊断</Link></>}>
    <div className="mb-5 flex flex-wrap items-center gap-2">
      <Badge tone={p?.visibility === "withdrawn" ? "warn" : "muted"}>{p ? VISIBILITY_LABEL[p.visibility] ?? p.visibility : "尚未发布"}</Badge>
      {p?.selected && <Badge tone="accent">精选</Badge>}{manualKeys.length > 0 && <Badge tone="info">有人工修正</Badge>}
      {p?.eligible === false && <span className="text-sm text-ink-3">当前不符合公开列表条件，手工精选也不会绕过资格规则。</span>}
      <a className="ml-auto text-sm text-accent" href={c.article.url} target="_blank" rel="noreferrer">核对原文</a>
    </div>
    {c.override && <p className="mb-5 text-sm text-ink-3" role="status">最近修改已保存 · <Time at={c.override.updated_at} /> · {c.override.reason}</p>}
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <form className="space-y-5" onSubmit={e => { e.preventDefault(); void save(); }}>
        <Card title="编辑内容">
          <fieldset disabled={busy} className="space-y-4">
            <Field label="标题"><Input aria-label="标题" value={fields.title} onChange={e => field("title", e.target.value)} required maxLength={300} /></Field>
            <Field label="摘要" hint={`${fields.summary.length}/2000 字符`}><Textarea aria-label="摘要" value={fields.summary} onChange={e => field("summary", e.target.value)} maxLength={2000} rows={6} /></Field>
            <Field label="推荐理由 / 人工解读" hint="说明为什么值得关注，核对依据后再写入；与现有推荐理由使用同一字段。"><Textarea aria-label="推荐理由 / 人工解读" value={fields.reason} onChange={e => field("reason", e.target.value)} maxLength={1000} rows={4} /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="分类"><Select aria-label="编辑分类" value={fields.category} onChange={e => field("category", e.target.value)}><option value="" disabled>未分类</option>{CATEGORY_KEYS.map(k => <option key={k} value={k}>{CATEGORY_LABELS[k]}</option>)}</Select></Field>
              <Field label="标签" hint="用逗号分隔，最多 20 个，每个不超过 60 字符。"><Input aria-label="标签" value={fields.tags} onChange={e => field("tags", e.target.value)} /></Field>
            </div>
            <label className="flex items-center gap-2 text-sm text-ink"><input type="checkbox" checked={fields.selected} onChange={e => field("selected", e.target.checked)} />设为精选</label>
            <Field label="操作原因" hint="必填，记录在后台审计中，不展示给读者。"><Textarea aria-label="操作原因" value={reason} onChange={e => setReason(e.target.value)} required maxLength={1000} rows={2} placeholder="例如：核对原文后修正摘要中的数据" /></Field>
            <div className="flex flex-wrap items-center gap-3"><Button type="submit" tone="primary" busy={busy} disabled={!dirty || !reason.trim() || !fields.title.trim()}>保存修改</Button><span className="text-xs text-ink-3">{dirty ? `${changed.length} 项尚未保存` : "没有未保存的修改"}</span></div>
          </fieldset>
          {status && <p role="status" className="mt-3 text-sm text-ink">{status}</p>}
        </Card>
      </form>
      <aside className="min-w-0 space-y-5">
        <Card title="内容预览" right={<span>保存后生效</span>}>
          <h2 className="break-words text-xl font-semibold leading-snug text-ink">{fields.title || "待填写标题"}</h2>
          <p className="mt-2 text-xs text-ink-3">{c.article.source_name} · {fields.category ? CATEGORY_LABELS[fields.category as keyof typeof CATEGORY_LABELS] ?? fields.category : "未分类"}</p>
          <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-2">{fields.summary || "暂无摘要"}</p>
          {fields.reason && <div className="mt-5"><h3 className="text-sm font-semibold text-ink">为什么值得关注</h3><p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-2">{fields.reason}</p></div>}
          <p className="mt-5 text-xs leading-relaxed text-ink-3">预览用于核对文字。MCP 客户端自行排版，已成刊日报和历史对话不会随保存自动重写。</p>
        </Card>
        <Card title="公开范围与恢复">
          <p className="mb-4 text-sm leading-relaxed text-ink-3">下架会阻止新的公开读取；恢复后仍受原有内容资格和时间范围限制。</p>
          <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy || dirty} onClick={() => setDialog("visibility")}>调整公开范围</Button><Button type="button" disabled={busy || dirty || !manualKeys.length} onClick={() => setDialog("restore")}>清除人工设置</Button></div>
          {dirty && <p className="mt-3 text-xs text-ink-3">请先保存内容，或恢复表单后再调整公开范围。</p>}
          {dirty && <Button type="button" size="sm" className="mt-3" onClick={() => { setFields(initial); setStatus("已放弃本页尚未保存的修改。"); }}>放弃本页修改</Button>}
        </Card>
      </aside>
    </div>
    <div className="mt-6"><Card title="修改记录">
      {c.history.length ? <ol className="divide-y divide-line">{c.history.map((h, i) => <li key={i} className="py-4 first:pt-0 last:pb-0"><div className="flex flex-wrap gap-2 text-sm"><span className="font-medium text-ink">{h.action === "content.override" ? "人工修正" : h.action === "content.visibility" ? "调整公开范围" : h.action}</span><span className="text-ink-3">{h.actor} · <Time at={h.created_at} /></span></div><p className="my-2 text-sm text-ink-2">{h.reason || "未填写原因"}</p><Json label="查看变更前后" value={{ 修改前: h.before, 修改后: h.after }} /></li>)}</ol> : <p className="text-sm text-ink-3">暂无修改记录。</p>}
    </Card></div>
    <ReasonDialog open={dialog === "visibility"} title="调整公开范围" description="提交后立即影响新的公开读取，不删除原始文章。" busy={busy} onClose={() => setDialog(null)} onSubmit={async why => {
      const r = await run("POST", `${base}/visibility`, { visibility, reason: why, version }, { success: "公开范围已更新" }); if (r) setDialog(null); return !!r;
    }}><Field label="公开范围"><Select aria-label="公开范围" value={visibility} onChange={e => setVisibility(e.target.value)}><option value="public">公开</option><option value="summary-only">仅摘要</option><option value="withdrawn">下架</option></Select></Field></ReasonDialog>
    <ReasonDialog open={dialog === "restore"} title="清除人工设置" description="清除本条所有人工内容字段（包括诊断页设置），恢复当前自动处理结果；公开范围保持原样。这不是恢复某一个历史版本。" confirmLabel="确认清除" danger busy={busy} onClose={() => setDialog(null)} onSubmit={async why => {
      const r = await run("POST", `${base}/override`, { fields: {}, clear: manualKeys, reason: why, version }, { success: "人工设置已清除" }); if (r) setDialog(null); return !!r;
    }} />
    {blocker.state === "blocked" && <div role="alertdialog" aria-label="尚有未保存的修改" className="fixed inset-x-4 bottom-6 z-50 mx-auto max-w-xl rounded-card bg-surface p-5 ring-1 ring-line-strong"><p className="mb-3 text-sm text-ink">尚有未保存的修改，离开后会丢失。</p><div className="flex gap-3"><Button onClick={() => blocker.reset()}>继续编辑</Button><Button tone="danger" onClick={() => blocker.proceed()}>放弃并离开</Button></div></div>}
  </AdminPage>;
}
