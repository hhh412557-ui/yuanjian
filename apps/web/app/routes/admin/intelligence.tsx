import { Form, Link, useNavigation } from "react-router";
import { SITE } from "@yuanjian/site";
import { CATEGORY_KEYS, CATEGORY_LABELS } from "@yuanjian/contracts/taxonomy";
import type { AdminIntelligence } from "@yuanjian/contracts/admin";
import type { Route } from "./+types/intelligence";
import { adminGet } from "../../lib/admin.server";
import { AdminPage, Badge, Button, Card, DataTable, Field, Input, Pager, Select, Time } from "../../features/admin/ui";
import { VISIBILITY_LABEL } from "../../features/admin/labels";

export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<AdminIntelligence>(request, `/api/admin/intelligence${new URL(request.url).search}`);
}
export const meta: Route.MetaFunction = () => [{ title: `情报维护 · ${SITE.name} 后台` }];

export default function Intelligence({ loaderData: d }: Route.ComponentProps) {
  const { filters: f } = d;
  const navigation = useNavigation();
  return <AdminPage title="情报维护" subtitle="核对原文、修正表达、调整精选和公开范围。每次修改都有记录。">
    <Form key={JSON.stringify(f)} method="get" className="mb-6 space-y-3">
      <div className="flex flex-wrap gap-2">
        <Input name="q" aria-label="搜索情报" defaultValue={f.q} placeholder="搜索标题、原文链接或内容 ID" className="min-w-0 flex-1 basis-72" />
        <Button type="submit" tone="primary" busy={navigation.state !== "idle"}>查询</Button>
        <Link to="/admin/intelligence" className="self-center px-3 text-sm text-accent">重置</Link>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Field label="发现时间"><Select aria-label="发现时间" name="window" defaultValue={f.window}>
          <option value="24h">最近 24 小时</option><option value="7d">最近 7 天</option><option value="30d">最近 30 天</option><option value="all">全部时间</option>
        </Select></Field>
        <Field label="分类"><Select aria-label="分类" name="category" defaultValue={f.category}><option value="">全部分类</option>{CATEGORY_KEYS.map(k => <option key={k} value={k}>{CATEGORY_LABELS[k]}</option>)}</Select></Field>
        <Field label="信源"><Select aria-label="信源" name="source" defaultValue={f.source}><option value="">全部信源</option>{d.sources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="状态"><Select aria-label="状态" name="state" defaultValue={f.state}>
          <option value="all">全部状态</option><option value="selected">已精选</option><option value="unselected">未精选</option><option value="manual">有人工修正</option><option value="withdrawn">已下架</option><option value="failed">处理失败</option>
        </Select></Field>
      </div>
    </Form>
    <Card pad={false} title={`情报列表（${d.total}）`} right={<span>按发现时间倒序 · 每页 30 条</span>}>
      <DataTable rows={d.rows} rowKey={r => r.id} empty="没有符合条件的情报。可扩大时间范围或重置筛选。" columns={[
        { key: "title", label: "情报", render: r => <div className="min-w-[260px] max-w-xl"><Link className="font-medium text-ink hover:text-accent" to={`/admin/intelligence/${r.id}`}>{r.title}</Link><p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-3">{r.summary || "暂无摘要，可进入内容诊断查看处理进度。"}</p></div> },
        { key: "source", label: "来源 / 分类", render: r => <div className="min-w-28">{r.source}<div className="mt-1 text-xs text-ink-3">{r.category ? CATEGORY_LABELS[r.category as keyof typeof CATEGORY_LABELS] ?? r.category : "未分类"}</div></div> },
        { key: "state", label: "状态", render: r => <div className="flex min-w-24 flex-wrap gap-1">{r.selected && <Badge tone="accent">精选</Badge>}{r.manual && <Badge tone="info">人工修正</Badge>}<Badge tone={r.visibility === "withdrawn" ? "warn" : "muted"}>{r.visibility ? VISIBILITY_LABEL[r.visibility] ?? r.visibility : "未发布"}</Badge>{r.eligible === false && <Badge>不进公开列表</Badge>}{r.processing_state === "failed" && <Badge tone="bad">处理失败</Badge>}</div> },
        { key: "time", label: "发现时间", render: r => <Time at={r.discovered_at} /> },
        { key: "action", label: "操作", render: r => <Link className="whitespace-nowrap text-accent" to={`/admin/intelligence/${r.id}`}>维护情报</Link> },
      ]} />
    </Card>
    <Pager page={f.page} hasMore={d.hasMore} />
  </AdminPage>;
}
