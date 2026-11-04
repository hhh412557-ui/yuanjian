import { useState } from "react";
import { useRevalidator } from "react-router";
import { SITE } from "@yuanjian/site";
import type { AdminReleases } from "@yuanjian/contracts/admin";
import type { Route } from "./+types/releases";
import { adminGet } from "../../lib/admin.server";
import { releaseLabel } from "../../lib/release.server";
import { AdminPage, Badge, Button, Card } from "../../features/admin/ui";
import { bj } from "../../features/admin/format";

export async function loader({ request }: Route.LoaderArgs) {
  const data = await adminGet<AdminReleases>(request, "/api/admin/releases");
  return { ...data, webRelease: releaseLabel() };
}
export const meta: Route.MetaFunction = () => [{ title: `版本更新 · ${SITE.name} 后台` }];
export const headers: Route.HeadersFunction = () => ({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });

const SCOPES = [{ value: "all", label: "全部记录" }, { value: "local", label: "本地迭代" }, { value: "cloud", label: "云端发布" }] as const;
const known = (value: string | null) => !value || value === "unknown" || value === "dev" ? "未记录" : value;

export default function Releases({ loaderData: d }: Route.ComponentProps) {
  const [scope, setScope] = useState<"all" | "local" | "cloud">("all");
  const refresh = useRevalidator();
  const entries = d.entries.filter(entry => scope === "all" || entry.scope === scope);
  const r = d.runtime;
  return <AdminPage title="版本更新" subtitle="了解每次改了什么、验证到了哪一步，以及出现问题时如何恢复。"
    actions={<Button busy={refresh.state !== "idle"} onClick={() => refresh.revalidate()}>刷新版本信息</Button>}>
    <Card title="当前服务版本" right={<Badge tone={r.dirty || r.source === "unknown" ? "warn" : "muted"}>{r.source === "unknown" ? "版本信息不完整" : r.dirty ? "包含未提交改动" : "已记录构建信息"}</Badge>} className="mb-6">
      <dl className="grid gap-x-6 gap-y-4 text-[13px] sm:grid-cols-2 xl:grid-cols-4">
        {[
          ["API 版本", known(r.release)],
          ["Web 版本标识", known(d.webRelease)],
          ["API 构建时间（北京）", bj(r.builtAt, true)],
          ["API 基础提交", known(r.commitShort)],
        ].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-ink-3">{label}</dt><dd className="mt-1 break-words font-medium text-ink">{value}</dd></div>)}
      </dl>
      <p className="mt-4 text-[12.5px] leading-relaxed text-ink-3">以上信息来自当前访问的服务。下方是历史发布记录，不代表其他环境此刻运行的版本。</p>
      {r.dirty && <p className="mt-1 text-[12.5px] leading-relaxed text-amber">此构建还包含提交之外的本地改动；相同提交号或版本标识，不保证两个构建内容完全相同。</p>}
      {d.webRelease && r.source !== "unknown" && d.webRelease !== r.release && <p role="status" className="mt-2 text-[13px] text-amber">API 与 Web 的版本标识不同，请核对是否完成了两端更新。</p>}
    </Card>
    <div className="mb-4 flex flex-wrap items-center gap-2" role="group" aria-label="发布范围">
      {SCOPES.map(s => <Button key={s.value} size="sm" tone={scope === s.value ? "primary" : "secondary"} aria-pressed={scope === s.value} onClick={() => setScope(s.value)}>{s.label}</Button>)}
      <span className="ml-1 text-[12.5px] text-ink-3">{entries.length} 条记录 · 按日期倒序</span>
    </div>
    <div className="space-y-4">
      {entries.map(entry => <article key={entry.id} aria-labelledby={`release-${entry.id}`} className="rounded-panel bg-surface ring-1 ring-line">
        <div className="border-b border-line p-4 sm:p-5">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-[12.5px]">
            <time dateTime={entry.date} className="num text-ink-3">{entry.date}</time>
            <Badge tone={entry.scope === "cloud" ? "accent" : "muted"}>{entry.scope === "cloud" ? "云端发布记录" : "本地迭代记录"}</Badge>
            <span className="text-ink-3">{entry.status}</span>
          </div>
          <h2 id={`release-${entry.id}`} className="text-[16px] font-semibold text-ink">{entry.title}</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-ink-3">{entry.summary}</p>
        </div>
        <div className="p-4 sm:p-5">
          <ul className="list-disc space-y-2 pl-5 text-[13px] leading-relaxed text-ink-2">{entry.changes.map(change => <li key={change}>{change}</li>)}</ul>
          <details className="mt-4 border-t border-line pt-3">
            <summary className="cursor-pointer text-[13px] font-medium text-accent">验收、注意事项与回滚说明</summary>
            <div className="mt-4 space-y-4 text-[13px] leading-relaxed text-ink-2">
              <section><h3 className="mb-1 font-medium text-ink">验收记录</h3><ul className="list-disc space-y-1 pl-5">{entry.verification.map(check => <li key={check}>{check}</li>)}</ul></section>
              {entry.limitations.length > 0 && <section><h3 className="mb-1 font-medium text-ink">注意事项</h3><ul className="list-disc space-y-1 pl-5">{entry.limitations.map(note => <li key={note}>{note}</li>)}</ul></section>}
              <section><h3 className="mb-1 font-medium text-ink">恢复上一版</h3><p>{entry.rollback.summary}</p>
                <pre className="mt-2 whitespace-pre-wrap break-all rounded-control bg-bg-sunk p-3 text-[12px]"><code>{entry.rollback.command}</code></pre>
              </section>
              <section><h3 className="mb-1 font-medium text-ink">对应项目文档</h3><ul className="space-y-1 break-words text-[12.5px] text-ink-3">{entry.evidence.map(file => <li key={file}>{file}</li>)}</ul></section>
              <p className="break-all text-[12px] text-ink-4">记录编号：{entry.id}</p>
            </div>
          </details>
        </div>
      </article>)}
      {entries.length === 0 && <Card><p className="py-5 text-center text-[13px] text-ink-3">该范围暂无更新记录。</p></Card>}
    </div>
    <p className="mt-5 text-[12.5px] leading-relaxed text-ink-3">每次发布保留独立记录和恢复点。回滚需由运维在对应环境执行，通常只切换应用，保留更新后新增的客户和调用数据。</p>
  </AdminPage>;
}
