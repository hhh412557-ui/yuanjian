import { useState, type FormEvent } from "react";
import { Button, Card, Field, Input, Select } from "@yuanjian/web/features/admin/ui";
import { useAdminAction } from "@yuanjian/web/features/admin/action";
import type { CustomerOverview, CustomerRow, GrantPlan } from "../contracts.ts";
import { PLAN_NAMES } from "./access-policy.tsx";

export function localDateTime(value: string) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0,16);
}

export function GrantEditor({ customer, tools, onClose }: { customer: CustomerRow; tools: CustomerOverview["tools"]; onClose: () => void }) {
  const { run, pending } = useAdminAction();
  const [plan, setPlan] = useState<GrantPlan>(customer.plan_code);
  const [reference, setReference] = useState(customer.authorization_ref ?? "");
  const [starts, setStarts] = useState(localDateTime(customer.starts_at));
  const [ends, setEnds] = useState(customer.ends_at ? localDateTime(customer.ends_at) : "");
  const [active, setActive] = useState(customer.grant_active);
  const [window, setWindow] = useState(customer.max_window);
  const [allowed, setAllowed] = useState(customer.allowed_tools);
  const [reason, setReason] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = await run("PUT", `/api/admin/customer-access/customers/${customer.id}/grant`, { plan_code: plan, authorization_ref: reference || null, starts_at: new Date(starts).toISOString(), ends_at: ends ? new Date(ends).toISOString() : null, active, max_window: window, allowed_tools: allowed, reason }, { success: "授权已更新，现有 Token 后续请求使用新权限", label: "grant-update" });
    if (result) onClose();
  }
  return <Card title={`修改授权 / 续期 · ${customer.code}`} className="mb-4">
    <p className="mb-3 text-[13px] text-ink-3">当前可继续使用免费授权。付费和内部类型为后续转换预留，需管理员核验依据后登记，不会发起收款。沿用现有 Token；续期不会恢复已撤销的 Token。</p>
    <form onSubmit={submit} className="grid gap-3 md:grid-cols-2">
      <Field label="授权类型"><Select value={plan} onChange={e => setPlan(e.target.value as GrantPlan)}>{Object.entries(PLAN_NAMES).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</Select></Field>
      <Field label="授权依据编号"><Input required={plan !== "free"} maxLength={160} value={reference} onChange={e => setReference(e.target.value)} placeholder="合同 / 订单 / 审批编号，不填个人敏感信息" /></Field>
      <Field label="授权开始（本机时区）"><Input required type="datetime-local" value={starts} onChange={e => setStarts(e.target.value)} /></Field>
      <Field label="到期时间（付费必填，本机时区）"><Input required={plan === "paid"} type="datetime-local" value={ends} onChange={e => setEnds(e.target.value)} /></Field>
      <Field label="最多可查时间范围"><Select value={window} onChange={e => setWindow(e.target.value as CustomerRow["max_window"])}><option value="7d">近 7 天</option><option value="30d">近 30 天</option><option value="all">全部历史</option></Select></Field>
      <Field label="操作原因"><Input required value={reason} onChange={e => setReason(e.target.value)} maxLength={500} /></Field>
      <label className="flex min-h-11 items-center gap-2 text-[13px]"><input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} />启用这份授权</label>
      <fieldset className="md:col-span-2"><legend className="mb-2 text-[13px]">允许使用的 MCP 工具</legend><div className="flex flex-wrap gap-3">{tools.map(t => <label key={t.name} className="flex min-h-11 items-center gap-2 text-[13px]"><input type="checkbox" checked={allowed.includes(t.name)} onChange={e => setAllowed(e.target.checked ? [...allowed,t.name] : allowed.filter(n => n !== t.name))} />{t.label}</label>)}</div></fieldset>
      <div className="flex gap-2 md:col-span-2"><Button type="submit" tone="primary" disabled={!allowed.length} busy={pending !== null}>保存授权</Button><Button type="button" onClick={onClose} disabled={pending !== null}>取消</Button></div>
    </form>
  </Card>;
}
