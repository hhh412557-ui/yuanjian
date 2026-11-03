import { useEffect, useState, type FormEvent } from "react";
import { SITE } from "@yuanjian/site";
import { adminGet } from "@yuanjian/web/lib/admin.server";
import { AdminPage, Badge, Button, Card, DataTable, Empty, Field, Input, Select, Time } from "@yuanjian/web/features/admin/ui";
import { useAdminAction } from "@yuanjian/web/features/admin/action";
import type { AccessMode, CustomerOverview, CustomerRow, CustomerUserRow } from "../contracts.ts";
import { AccessPolicyCard, PLAN_NAMES } from "./access-policy.tsx";
import { GrantEditor, localDateTime } from "./grant-editor.tsx";

export async function loader({ request }: { request: Request }): Promise<CustomerOverview> {
  return adminGet<CustomerOverview>(request, "/api/admin/customer-access");
}

export const meta = () => [{ title: `客户授权 · ${SITE.name} 后台` }];

function isoDate(value: string) { return new Date(value).toISOString(); }

function grantStatus(customer: CustomerRow | undefined, mode: AccessMode, now: string) {
  if (!customer || !customer.active || !customer.grant_active) return "已停用";
  if (Date.parse(customer.starts_at) > Date.parse(now)) return "未生效";
  if (customer.ends_at && Date.parse(customer.ends_at) <= Date.parse(now)) return "已到期";
  if (mode === "paid" && customer.plan_code === "free") return "阶段限制";
  return "有效";
}

function StatusBadge({ status }: { status: string }) {
  return <Badge tone={status === "有效" ? "ok" : "bad"}>{status}</Badge>;
}

function CreateCustomer({ data }: { data: CustomerOverview }) {
  const { run, pending } = useAdminAction();
  const [owner, setOwner] = useState("");
  const [ledger, setLedger] = useState("");
  const [starts, setStarts] = useState(localDateTime(new Date().toISOString()));
  const [ends, setEnds] = useState("");
  const [maxWindow, setMaxWindow] = useState("7d");
  const [reason, setReason] = useState("");
  const [tools, setTools] = useState(data.tools.map((tool) => tool.name));
  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = await run("POST", "/api/admin/customer-access/customers", {
      owner_ref: owner, ledger_ref: ledger, starts_at: isoDate(starts), ends_at: ends ? isoDate(ends) : null,
      max_window: maxWindow, allowed_tools: tools, reason,
    }, { label: "customer-create", success: "客户和免费授权已创建" });
    if (result) { setOwner(""); setLedger(""); setReason(""); }
  }
  return <Card title="新增客户与免费授权">
    <form className="grid gap-3 md:grid-cols-2 xl:grid-cols-4" onSubmit={submit}>
      <Field label="客户内部称呼"><Input required maxLength={80} value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="例如：某试用客户" /></Field>
      <Field label="台账备注（可选）"><Input maxLength={160} value={ledger} onChange={(e) => setLedger(e.target.value)} placeholder="合同/来源备注，不填敏感身份" /></Field>
      <Field label="授权开始"><Input required type="datetime-local" value={starts} onChange={(e) => setStarts(e.target.value)} /></Field>
      <Field label="到期时间（可空）"><Input type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} /></Field>
      <Field label="最多可查时间范围"><Select value={maxWindow} onChange={(e) => setMaxWindow(e.target.value)}><option value="7d">近 7 天</option><option value="30d">近 30 天</option><option value="all">不限制</option></Select></Field>
      <Field label="操作原因"><Input required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="写入后台审计记录" /></Field>
      <div className="md:col-span-2 xl:col-span-4">
        <div className="mb-1 text-[12.5px] font-medium text-ink-2">允许使用的 MCP 工具</div>
        <div className="flex flex-wrap gap-x-4 gap-y-2">{data.tools.map((tool) => <label key={tool.name} className="flex items-center gap-1.5 text-[12.5px] text-ink-2"><input type="checkbox" checked={tools.includes(tool.name)} onChange={(e) => setTools(e.target.checked ? [...tools, tool.name] : tools.filter((name) => name !== tool.name))} />{tool.label}</label>)}</div>
      </div>
      <div className="md:col-span-2 xl:col-span-4"><Button type="submit" tone="primary" busy={pending === "customer-create"} disabled={!tools.length}>创建客户</Button></div>
    </form>
  </Card>;
}

function AddUser({ customers }: { customers: CustomerRow[] }) {
  const { run, pending } = useAdminAction();
  const [customerId, setCustomerId] = useState(customers[0]?.id ?? "");
  const [reason, setReason] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = await run("POST", "/api/admin/customer-access/users", { customer_id: customerId, reason }, { label: "customer-user-create", success: "独立使用者编号已创建" });
    if (result) setReason("");
  }
  return <Card title="新增独立使用者">
    {customers.length ? <form className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={submit}>
      <Field label="所属客户"><Select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>{customers.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.owner_ref}</option>)}</Select></Field>
      <Field label="操作原因"><Input required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="例如：新增试用人员" /></Field>
      <Button type="submit" tone="primary" busy={pending === "customer-user-create"}>生成使用者编号</Button>
    </form> : <Empty>先创建客户，才能添加使用者。</Empty>}
  </Card>;
}

function CustomerRowActions({ customer, onEdit }: { customer: CustomerRow; onEdit: () => void }) {
  const { run, pending } = useAdminAction();
  const [reason, setReason] = useState("");
  const active = customer.active && customer.grant_active;
  return <div className="flex min-w-[230px] items-center justify-end gap-2">
    <Button size="sm" onClick={onEdit}>修改授权 / 续期</Button>
    <Input aria-label="操作原因" className="max-w-36" placeholder="变更原因" value={reason} onChange={(e) => setReason(e.target.value)} />
    <Button size="sm" tone={active ? "ghost" : "secondary"} disabled={!reason.trim()} busy={pending !== null} onClick={async () => {
      const result = await run("PATCH", `/api/admin/customer-access/customers/${customer.id}/status`, { active: !customer.active, reason }, { label: `customer-status-${customer.id}`, success: customer.active ? "客户已停用" : "客户已启用" });
      if (result) setReason("");
    }}>{customer.active ? "停用" : "启用"}</Button>
  </div>;
}

function UserActions({ user, themes, onToken, onActivation }: { user: CustomerUserRow; themes: CustomerOverview["themes"]; onToken: (token: string) => void; onActivation: (code: string) => void }) {
  const { run, pending } = useAdminAction();
  const [reason, setReason] = useState("");
  const [theme, setTheme] = useState(themes[0]?.id ?? "ai-products");
  const [profileId, setProfileId] = useState("");
  return <div className="flex min-w-[300px] flex-wrap items-center justify-end gap-1.5">
    <Input aria-label="操作原因（必填）" className="max-w-40" placeholder="先填写操作原因" value={reason} onChange={(e) => setReason(e.target.value)} />
    <Select aria-label="默认画像主题" className="max-w-36" value={theme} onChange={(e) => setTheme(e.target.value)}>{themes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select>
    {!user.profile_id && <details className="w-full text-[12px]"><summary className="cursor-pointer py-2 text-accent">绑定已有匿名 Token</summary><p className="mb-2 text-ink-3">核实归属后，从主题 Token 管理复制画像 ID。绑定后沿用原 Token，历史匿名记录保留。不要填写完整 Token。</p><Input aria-label="待绑定画像 ID" value={profileId} onChange={e => setProfileId(e.target.value)} placeholder="画像 UUID" /><Button size="sm" disabled={!profileId.trim() || !reason.trim()} busy={pending === `bind-${user.id}`} onClick={async () => { const result = await run("POST", `/api/admin/customer-access/users/${user.id}/bind`, { profile_id: profileId.trim(), reason }, { label: `bind-${user.id}`, success: "画像已绑定，原 Token 沿用客户授权" }); if (result) { setProfileId(""); setReason(""); } }}>确认绑定</Button></details>}
    {!user.profile_id && <Button size="sm" busy={pending === `activation-${user.id}`} disabled={!reason.trim()} onClick={async () => {
      const result = await run<{ code?: string; data?: { code?: string } }>("POST", `/api/admin/customer-access/users/${user.id}/activation`, { expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), reason }, { label: `activation-${user.id}`, success: "一次性激活码已生成，有效期 24 小时" });
      const activationCode = result?.code ?? result?.data?.code;
      if (activationCode) { onActivation(activationCode); setReason(""); }
    }}>生成激活码</Button>}
    {!user.profile_id && <Button size="sm" busy={pending === `issue-${user.id}`} disabled={!reason.trim()} onClick={async () => {
      const result = await run<{ token: string }>("POST", `/api/admin/customer-access/users/${user.id}/token`, { themes: [theme], reason }, { label: `issue-${user.id}`, success: "Token 已签发；请当场交付给对应使用者" });
      if (result?.token) { onToken(result.token); setReason(""); }
    }}>签发 Token</Button>}
    <Button size="sm" tone={user.active ? "ghost" : "secondary"} disabled={!reason.trim()} busy={pending === `user-status-${user.id}`} onClick={async () => {
      const result = await run("PATCH", `/api/admin/customer-access/users/${user.id}/status`, { active: !user.active, reason }, { label: `user-status-${user.id}`, success: user.active ? "使用者已停用" : "使用者已启用" });
      if (result) setReason("");
    }}>{user.active ? "停用" : "启用"}</Button>
  </div>;
}

export default function CustomersAdmin({ loaderData: data }: { loaderData: CustomerOverview }) {
  const [editing, setEditing] = useState<CustomerRow | null>(null);
  const [issuedToken, setIssuedToken] = useState("");
  const [activation, setActivation] = useState<{ code: string; customer: string; user: string } | null>(null);
  useEffect(() => {
    if (activation) document.getElementById("customer-activation-result")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [activation]);
  useEffect(() => {
    if (editing) document.getElementById("customer-grant-editor")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [editing]);
  return <AdminPage title="客户授权" subtitle="按客户和独立使用者管理 MCP 凭证与授权期限。客户身份信息只保存内部代号；Token 只在签发时显示一次。">
    <AccessPolicyCard key={data.policy.revision} data={data} />
    {editing && <div id="customer-grant-editor" className="scroll-mt-4"><GrantEditor key={`${editing.id}:${editing.updated_at}`} customer={editing} tools={data.tools} onClose={() => setEditing(null)} /></div>}
    {activation && <div id="customer-activation-result" className="scroll-mt-4"><Card title="一次性激活码（仅本次显示）" className="mb-4"><p className="mb-2 text-[12.5px] text-ink-3">请将以下三项通过私密渠道交给对应使用者。激活码有效期 24 小时，只能兑换一次。</p><div className="mb-2 grid gap-1 text-[12.5px] text-ink-2 sm:grid-cols-3"><span>客户代号：<strong>{activation.customer}</strong></span><span>使用者编号：<strong>{activation.user}</strong></span><span>有效期：24 小时</span></div><div className="flex flex-wrap gap-2"><code className="break-all rounded-control bg-bg-sunk p-2 font-mono text-[12px]">{activation.code}</code><Button size="sm" onClick={() => navigator.clipboard.writeText(activation.code)}>复制激活码</Button><Button size="sm" tone="ghost" onClick={() => setActivation(null)}>隐藏</Button></div></Card></div>}
    {issuedToken && <Card title="新 Token（仅本次显示）" className="mb-4"><p className="mb-2 text-[12.5px] text-ink-3">请复制并交付给对应使用者。离开或刷新页面后无法再次查看；遗失时应轮换。</p><div className="flex flex-wrap gap-2"><code className="break-all rounded-control bg-bg-sunk p-2 font-mono text-[12px]">{issuedToken}</code><Button size="sm" onClick={() => navigator.clipboard.writeText(issuedToken)}>复制</Button><Button size="sm" tone="ghost" onClick={() => setIssuedToken("")}>隐藏</Button></div></Card>}
    <div className="mb-4 grid gap-2 sm:grid-cols-3"><Card title="客户">{data.customers.length} 个</Card><Card title="独立使用者">{data.users.length} 个</Card><Card title="未绑定旧画像">{data.legacy_unbound} 个</Card></div>
    {data.static_credentials > 0 && <p className="mb-4 rounded-control bg-amber/10 px-3 py-2 text-[12.5px] text-ink-2">另有 {data.static_credentials} 个环境变量配置的旧凭证，尚未逐个绑定身份；它们不计入客户授权名单。</p>}
    <div className="mb-4 grid gap-4"><CreateCustomer data={data} /><AddUser customers={data.customers} /></div>
    <Card title={`客户与授权（${data.customers.length}）`} pad={false} className="mb-4">{data.customers.length ? <DataTable<CustomerRow> rows={data.customers} rowKey={(c) => c.id} columns={[
      { key: "customer", label: "客户", render: (c) => <div><strong>{c.code}</strong><div className="text-[11px] text-ink-4">{c.owner_ref}{c.ledger_ref ? ` · ${c.ledger_ref}` : ""}</div></div> },
      { key: "plan", label: "授权类型", render: (c) => <div><Badge tone="accent">{PLAN_NAMES[c.plan_code]}</Badge>{c.authorization_ref && <div className="text-[11px] text-ink-4">{c.authorization_ref}</div>}</div> },
      { key: "status", label: "状态", render: (c) => <StatusBadge status={grantStatus(c, data.policy.mode, data.now)} /> },
      { key: "period", label: "授权期限", render: (c) => <span><Time at={c.starts_at} /> — <Time at={c.ends_at} /></span> },
      { key: "scope", label: "查询范围/工具", render: (c) => `${c.max_window} · ${c.allowed_tools.length} 项` },
      { key: "actions", label: "操作", align: "right", render: (c) => <CustomerRowActions customer={c} onEdit={() => setEditing(c)} /> },
    ]} /> : <Empty>暂无客户，先创建一个免费授权客户。</Empty>}</Card>
    <Card title={`独立使用者与调用记录（${data.users.length}）`} pad={false}>{data.users.length ? <DataTable<CustomerUserRow> rows={data.users} rowKey={(u) => u.id} columns={[
      { key: "identity", label: "使用者", render: (u) => <div><strong>{u.code}</strong><div className="text-[11px] text-ink-4">客户 {u.customer_code}</div></div> },
      { key: "token", label: "Token", render: (u) => u.profile_id ? <div><code>{u.token_prefix}…</code><div className="text-[11px] text-ink-4">{u.revoked_at ? "已撤销" : "已绑定"}</div></div> : <span className="text-ink-4">未签发</span> },
      { key: "status", label: "授权", render: (u) => <StatusBadge status={!u.active ? "已停用" : u.revoked_at ? "凭证已撤销" : grantStatus(data.customers.find(c => c.id === u.customer_id), data.policy.mode, data.now)} /> },
      { key: "usage", label: "调用统计", render: (u) => <span>{u.queries} 次 · 成功 {u.successes} · 空结果 {u.empty_results} · 失败 {u.errors}<div className="text-[11px] text-ink-4"><Time at={u.last_query_at} /></div></span> },
      { key: "last", label: "最近凭证使用", render: (u) => <Time at={u.last_used_at} /> },
      { key: "actions", label: "操作", align: "right", render: (u) => <UserActions user={u} themes={data.themes} onToken={setIssuedToken} onActivation={(code) => setActivation({ code, customer: u.customer_code, user: u.code })} /> },
    ]} /> : <Empty>暂无使用者。</Empty>}</Card>
  </AdminPage>;
}
