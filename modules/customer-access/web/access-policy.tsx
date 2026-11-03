import { useState, type FormEvent } from "react";
import { Button, Card, Field, Input, Select } from "@yuanjian/web/features/admin/ui";
import { useAdminAction } from "@yuanjian/web/features/admin/action";
import type { AccessMode, CustomerOverview } from "../contracts.ts";

export const MODE_NAMES = { open: "匿名 + 激活码并行", authorized: "仅客户授权", paid: "仅付费 / 内部授权" };
export const PLAN_NAMES = { free: "免费试用", paid: "付费授权", internal: "内部授权" };

export function AccessPolicyCard({ data }: { data: CustomerOverview }) {
  const { run, pending } = useAdminAction();
  const [mode, setMode] = useState<AccessMode>(data.policy.mode);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = await run("PUT", "/api/admin/customer-access/policy", { mode, revision: data.policy.revision, reason, confirmed }, { success: "接入策略已保存，后续请求按新策略核验", label: "access-policy" });
    if (result) { setReason(""); setConfirmed(false); }
  }
  return <Card title="MCP 接入阶段" className="mb-4">
    <p className="text-[14px] text-ink">当前：<strong>{MODE_NAMES[data.policy.mode]}</strong></p>
    <p className="mt-2 text-[13px] text-ink-3">{data.policy.mode === "open" ? "免费体验阶段：匿名获取 Token 与激活码授权继续并行。后续限制能力已预留，尚未启用。" : "按当前授权模式核验每次调用；已有授权仍受有效期和停用状态约束。"}</p>
    <details className="mt-3"><summary className="cursor-pointer py-2 text-[13px] text-accent">后续阶段切换（手动启用）</summary>
      <form onSubmit={submit} className="mt-3 space-y-3">
        <div className="grid gap-3 md:grid-cols-2"><Field label="目标接入阶段"><Select value={mode} onChange={e => { setMode(e.target.value as AccessMode); setConfirmed(false); }}><option value="open">匿名 + 激活码并行（当前免费阶段）</option><option value="authorized">仅客户授权（关闭新旧匿名和固定凭证）</option><option value="paid">仅付费 / 内部授权（同时停止免费客户访问）</option></Select></Field><Field label="变更原因"><Input required value={reason} onChange={e => setReason(e.target.value)} maxLength={500} placeholder="填写正式切换原因" /></Field></div>
        <div role="status" className="rounded-control border border-line bg-bg-sunk p-3 text-[13px] leading-6">
          {mode === "open" ? "继续开放匿名签发、新旧匿名 Token 和历史固定 Token；客户仍需满足有效期和工具范围。重新开放会恢复未撤销的匿名和固定凭证。" : "停止从 MCP 和网页签发匿名 Token；拒绝新旧匿名 Token 及环境变量固定 Token。初始化和激活码兑换入口仍可达。"}
          {mode === "paid" && <p>免费客户也将被拒绝，只有有效的付费或内部授权可调用。正式切换前，先登记需要保留的客户和同事授权。</p>}
          <p>库存：匿名画像 {data.legacy_unbound} 个（含已撤销），固定凭证 {data.static_credentials} 个；免费客户 {data.customers.filter(c => c.plan_code === "free").length} 个，付费客户 {data.customers.filter(c => c.plan_code === "paid").length} 个，内部客户 {data.customers.filter(c => c.plan_code === "internal").length} 个。包含未生效和停用记录，不代表在线人数。</p>
        </div>
        <label className="flex min-h-11 items-center gap-2 text-[13px]"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />已核对影响范围，确认正式切换接入阶段</label>
        <Button type="submit" tone="primary" disabled={mode === data.policy.mode || !confirmed || !reason.trim()} busy={pending !== null}>保存接入阶段</Button>
      </form>
    </details>
  </Card>;
}
