import { useState } from "react";
import { SITE } from "@yuanjian/site";
import type { Route } from "./+types/mcp-profiles";
import type { AdminMcpProfileRow, AdminMcpProfiles } from "@yuanjian/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { AdminPage, Badge, Button, Card, DataTable, Empty, ReasonDialog, Time } from "../../features/admin/ui";

export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<AdminMcpProfiles>(request, "/api/admin/mcp-profiles");
}

export const meta: Route.MetaFunction = () => [{ title: `主题 Token · ${SITE.name} 后台` }];

function CopyToken({ token }: { token: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 break-all rounded-control bg-bg-sunk px-3 py-2 font-mono text-[12px] text-ink">{token}</code>
      <Button
        size="sm"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(token);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1800);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? "已复制" : "复制"}
      </Button>
    </div>
  );
}

function ProfileActions({ profile, onRotated }: { profile: AdminMcpProfileRow; onRotated: (token: string) => void }) {
  const { run, pending } = useAdminAction();
  const [dialog, setDialog] = useState<"revoke" | "rotate" | "delete" | null>(null);
  const key = `mcp-profile-${profile.id}`;

  return (
    <>
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button size="sm" onClick={() => setDialog("rotate")}>
          {profile.status === "revoked" ? "重新生成" : "轮换"}
        </Button>
        {profile.status === "active" && <Button size="sm" tone="ghost" onClick={() => setDialog("revoke")}>撤销</Button>}
        <Button size="sm" tone="ghost" onClick={() => setDialog("delete")}>删除</Button>
      </div>
      <ReasonDialog
        open={dialog === "rotate"}
        title={`${profile.status === "revoked" ? "恢复并生成" : "轮换"} Token`}
        description="旧 Token 会立即失效。新 Token 只在本次操作结果中显示一次，请马上保存到 MCP 客户端。"
        confirmLabel="生成"
        busy={pending === `${key}-rotate`}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          const result = await run<{ token: string }>("POST", `/api/admin/mcp-profiles/${encodeURIComponent(profile.id)}/rotate`, { reason }, { label: `${key}-rotate`, success: "Token 已轮换，旧 Token 已失效" });
          if (!result?.token) return false;
          onRotated(result.token);
          return true;
        }}
      />
      <ReasonDialog
        open={dialog === "revoke"}
        title="撤销主题 Token"
        description="撤销后，使用该 Token 的 MCP 调用和当前网页画像校验都会失效。"
        confirmLabel="撤销"
        danger
        busy={pending === `${key}-revoke`}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => (await run("POST", `/api/admin/mcp-profiles/${encodeURIComponent(profile.id)}/revoke`, { reason }, { label: `${key}-revoke`, success: "Token 已撤销" })) !== null}
      />
      <ReasonDialog
        open={dialog === "delete"}
        title="删除主题画像和 Token"
        description="删除后不可恢复，网页端会在下一次校验时回到主题问卷。"
        confirmLabel="删除"
        danger
        busy={pending === `${key}-delete`}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => (await run("DELETE", `/api/admin/mcp-profiles/${encodeURIComponent(profile.id)}`, { reason }, { label: `${key}-delete`, success: "主题画像和 Token 已删除" })) !== null}
      />
    </>
  );
}

export default function McpProfilesAdmin({ loaderData: data }: Route.ComponentProps) {
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  return (
    <AdminPage
      title="主题 Token"
      subtitle="管理网页问卷和 MCP 初始化生成的主题画像凭证。列表只显示脱敏前缀；原 Token 仅在首次生成或轮换时返回。"
    >
      {issuedToken && (
        <Card
          className="mb-5 border-accent/30"
          title="本次轮换生成的 Token"
          right={<Button size="sm" tone="ghost" onClick={() => setIssuedToken(null)}>隐藏</Button>}
        >
          <p className="mb-3 text-[12.5px] leading-relaxed text-ink-3">旧凭证已经失效。请把下面的新凭证保存到对应 Agent 的 MCP Authorization，离开或刷新页面后不再展示。</p>
          <CopyToken token={issuedToken} />
        </Card>
      )}
      <Card title={`画像 Token（${data.total}）`} pad={false}>
        {data.rows.length ? (
          <DataTable
            rows={data.rows}
            rowKey={(p) => p.id}
            columns={[
              {
                key: "profile",
                label: "用户画像",
                className: "min-w-[180px]",
                render: (p) => <div><div className="font-medium text-ink">{p.label}</div><div className="mt-0.5 font-mono text-[11px] text-ink-4">{p.id}</div></div>,
              },
              { key: "token", label: "Token 前缀", render: (p) => <code className="font-mono text-[12px] text-ink-2">{p.token_prefix}…</code> },
              {
                key: "themes",
                label: "主题画像",
                className: "min-w-[260px]",
                render: (p) => p.themes.length ? <div className="flex flex-wrap gap-1">{p.themes.map((theme) => <Badge key={theme} tone="accent">{theme}</Badge>)}</div> : <span className="text-ink-4">—</span>,
              },
              {
                key: "status",
                label: "状态",
                render: (p) => <Badge tone={p.status === "active" ? "ok" : "bad"}>{p.status === "active" ? "有效" : "已撤销"}</Badge>,
              },
              { key: "source", label: "来源", render: (p) => p.source === "web" ? "网页问卷" : "MCP 引导" },
              { key: "used", label: "最近使用", render: (p) => <Time at={p.last_used_at} /> },
              { key: "created", label: "创建时间", render: (p) => <Time at={p.created_at} /> },
              { key: "actions", label: "操作", align: "right", className: "min-w-[190px]", render: (p) => <ProfileActions profile={p} onRotated={setIssuedToken} /> },
            ]}
          />
        ) : (
          <Empty>还没有主题画像 Token</Empty>
        )}
      </Card>
    </AdminPage>
  );
}
