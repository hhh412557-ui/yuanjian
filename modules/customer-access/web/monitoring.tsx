import { Form, Link, isRouteErrorResponse, useNavigate, useNavigation, useRevalidator, useRouteError, useSearchParams } from "react-router";
import { SITE } from "@yuanjian/site";
import { adminGet } from "@yuanjian/web/lib/admin.server";
import { AdminPage, Badge, Button, ButtonLink, Card, DataTable, Empty, Select, Stat, Time } from "@yuanjian/web/features/admin/ui";
import type { CallOutcome, MonitoringData, MonitoringScope, TokenState } from "../monitoring-contracts.ts";

export async function loader({ request }: { request: Request }): Promise<MonitoringData> {
  const incoming = new URL(request.url).searchParams;
  const query = new URLSearchParams();
  for (const name of ["days", "scope", "profile_id", "customer_id", "user_id", "tool", "outcome", "page", "until"]) {
    const value = incoming.get(name);
    if (value) query.set(name, value);
  }
  return adminGet<MonitoringData>(request, `/api/admin/customer-access/monitoring?${query}`);
}

export const meta = () => [{ title: `客户监控 · ${SITE.name} 后台` }];
const number = (value: number) => value.toLocaleString("zh-CN");
const percent = (value: number | null) => value === null ? "暂无数据" : `${value.toFixed(1)}%`;
const dateTime = (value: string | null) => value ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "—";
const toolLabel = (value: string) => value.replace(`${SITE.mcpPrefix}_`, "");
const legacyLabel = (id: string) => `匿名凭证 ${id.slice(0, 8)}`;
const SCOPE_LABELS: Record<MonitoringScope, string> = { all: "全部来源", customers: "已登记客户", "legacy-unbound": "匿名旧凭证", "static-config": "固定凭证" };
const TOKEN_LABELS: Record<TokenState, string> = {
  not_issued: "未签发", valid: "有效", revoked: "已撤销", customer_disabled: "客户停用",
  user_disabled: "使用者停用", grant_disabled: "授权停用", not_started: "授权未开始", expired: "授权到期",
  plan_restricted: "当前阶段不开放免费授权",
};
const OUTCOME_LABELS: Record<CallOutcome, string> = { success: "成功", empty: "空结果", error: "执行错误", denied: "拒绝访问" };
const REASONS: Record<string, string> = {
  anonymous_access_closed: "匿名体验已关闭", static_credentials_disabled: "固定凭证已停用", paid_authorization_required: "需要付费或内部授权",
  invalid_token: "无效或无法归属的凭证", token_revoked: "Token 已撤销", customer_disabled: "客户已停用",
  user_disabled: "使用者已停用", grant_disabled: "授权已停用", grant_not_started: "授权尚未开始", grant_expired: "授权已到期",
  tool_not_allowed: "工具不在授权范围", window_not_allowed: "查询窗口超出授权", internal_error: "服务执行失败",
  busy: "搜索繁忙", invalid_request: "请求参数不符合要求", not_found: "未找到指定内容",
};
function Outcome({ value }: { value: CallOutcome }) {
  return <Badge tone={value === "success" ? "ok" : value === "empty" ? "muted" : value === "denied" ? "warn" : "bad"}>{OUTCOME_LABELS[value]}</Badge>;
}
function TokenStatus({ value }: { value: TokenState }) {
  return <Badge tone={value === "valid" ? "ok" : value === "not_issued" ? "muted" : "warn"}>{TOKEN_LABELS[value]}</Badge>;
}

function Trend({ daily }: { daily: MonitoringData["daily"] }) {
  const max = Math.max(1, ...daily.map(row => row.calls));
  return <Card title="调用趋势" right="按北京时间分日；首尾日可能不足 24 小时">
    <div className="mb-4 flex flex-wrap gap-4 text-xs text-ink-2">
      <span>成功 · 绿色</span><span>空结果 · 灰色</span><span>执行错误 · 红色</span>
      <a href="#recent-calls" className="text-accent underline underline-offset-4">查看调用明细</a>
    </div>
    <div className="flex h-44 items-end gap-1 border-b border-line" role="img" aria-label="每日调用堆叠柱状图，完整数值见下方每日数据表">
      {daily.map(row => <div key={row.date} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1" style={{ height: "100%" }} title={`${row.date}：成功 ${row.successes}，空结果 ${row.empty_results}，错误 ${row.errors}，拒绝 ${row.denied}`}>
        <span className="num text-[11px] text-ink-3">{daily.length <= 8 ? number(row.calls) : ""}</span>
        <div className="flex w-full max-w-12 flex-col-reverse overflow-hidden rounded-t-sm bg-bg-sunk" style={{ height: `${row.calls / max * 80}%`, minHeight: row.calls ? 2 : 0 }}>
          <div className="bg-ok" style={{ flex: row.successes }} />
          <div className="bg-ink-4" style={{ flex: row.empty_results }} />
          <div className="bg-hot" style={{ flex: row.errors }} />
        </div>
      </div>)}
    </div>
    <div className="mt-2 flex justify-between text-xs text-ink-3"><span>{daily[0]?.date}</span><span>{daily.at(-1)?.date}</span></div>
    <details className="mt-4 text-sm text-ink-2">
      <summary className="cursor-pointer py-2 focus-visible:outline-2 focus-visible:outline-accent">展开每日数据（含拒绝访问）</summary>
      <DataTable rows={daily} rowKey={row => row.date} dense columns={[
        { key: "date", label: "日期", render: row => row.date },
        { key: "calls", label: "有效调用", align: "right", render: row => number(row.calls) },
        { key: "success", label: "成功", align: "right", render: row => number(row.successes) },
        { key: "empty", label: "空结果", align: "right", render: row => number(row.empty_results) },
        { key: "error", label: "错误", align: "right", render: row => number(row.errors) },
        { key: "denied", label: "拒绝", align: "right", render: row => number(row.denied) },
      ]} />
    </details>
  </Card>;
}

export default function CustomerMonitoring({ loaderData: data }: { loaderData: MonitoringData }) {
  const [search] = useSearchParams();
  const revalidator = useRevalidator();
  const navigate = useNavigate();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle" || revalidator.state !== "idle";
  const link = (name: string, value: string) => {
    const next = new URLSearchParams(search);
    next.set(name, value);
    next.delete("page");
    next.delete("until");
    if (name === "customer_id") next.delete("user_id");
    if (name === "scope" || name === "profile_id") {
      next.delete("customer_id"); next.delete("user_id"); next.delete("profile_id");
      if (name === "profile_id") { next.set("scope", "legacy-unbound"); next.set("profile_id", value); }
    }
    if (name === "customer_id" || name === "user_id") { next.set("scope", "customers"); next.delete("profile_id"); }
    return `?${next}`;
  };
  const pageLink = (page: number) => {
    const next = new URLSearchParams(search);
    next.set("page",String(page)); next.set("until",data.window.until);
    return `?${next}`;
  };
  const refresh = () => {
    if (search.has("until") || search.has("page")) {
      const next = new URLSearchParams(search);
      next.delete("until"); next.delete("page"); navigate(`?${next}`);
    } else revalidator.revalidate();
  };
  const maxToolCalls = Math.max(1, ...data.tools.map(row => row.calls));
  const s = data.summary;
  const showCustomers = data.window.scope === "all" || data.window.scope === "customers";
  const showLegacy = data.window.scope === "all" || data.window.scope === "legacy-unbound";
  return <AdminPage title="客户监控" subtitle="已登记客户与匿名旧凭证统一监测，查看调用质量、使用情况和拒绝原因。"
    actions={<><ButtonLink to="/admin/customers">管理授权</ButtonLink><Button busy={busy} onClick={refresh}>刷新数据</Button></>}>
    <div className="space-y-5" aria-busy={busy}>
      <Card>
        <nav aria-label="调用来源" className="mb-4 flex flex-wrap gap-2">{Object.entries(SCOPE_LABELS).map(([value,label]) =>
          <Link key={value} to={link("scope",value)} aria-current={data.window.scope === value ? "page" : undefined}
            className={`rounded-control border px-4 py-3 text-sm ${data.window.scope === value ? "border-accent bg-accent-soft text-accent" : "border-line text-ink-2 hover:text-ink"}`}>{label}</Link>)}</nav>
        <Form method="get" key={search.toString()} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <input type="hidden" name="scope" value={data.window.scope} />
          {data.window.profile_id && <input type="hidden" name="profile_id" value={data.window.profile_id} />}
          <label className="text-xs text-ink-2">时间范围<Select name="days" defaultValue={String(data.window.days)} className="mt-1 min-h-11"><option value="1">最近 24 小时</option><option value="7">最近 7 天</option><option value="30">最近 30 天</option><option value="90">最近 90 天</option></Select></label>
          {showCustomers && <label className="text-xs text-ink-2">客户<Select name="customer_id" defaultValue={data.window.customer_id ?? ""} className="mt-1 min-h-11"><option value="">不限客户</option>{data.options.customers.map(row => <option key={row.id} value={row.id}>{row.code}</option>)}</Select></label>}
          {showCustomers && <label className="text-xs text-ink-2">独立使用者<Select name="user_id" defaultValue={data.window.user_id ?? ""} className="mt-1 min-h-11"><option value="">不限使用者</option>{data.options.users.map(row => <option key={row.id} value={row.id}>{row.code}</option>)}</Select></label>}
          <label className="text-xs text-ink-2">MCP 工具<Select name="tool" defaultValue={data.window.tool ?? ""} className="mt-1 min-h-11"><option value="">全部工具</option>{data.options.tools.map(name => <option key={name} value={name}>{toolLabel(name)}</option>)}</Select></label>
          <label className="text-xs text-ink-2">调用结果<Select name="outcome" defaultValue={data.window.outcome ?? ""} className="mt-1 min-h-11"><option value="">全部结果</option>{Object.entries(OUTCOME_LABELS).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</Select></label>
          <div className="flex items-end gap-2"><Button type="submit" tone="primary" busy={busy} className="min-h-11">查询</Button><Link to="/admin/customer-monitoring" className="px-2 py-3 text-sm text-accent">重置</Link></div>
        </Form>
        {data.window.profile_id && <p className="mt-3 text-sm text-ink-2">正在查看：{legacyLabel(data.window.profile_id)} <Link className="ml-3 text-accent underline" to={link("scope","legacy-unbound")}>查看全部匿名旧凭证</Link></p>}
        <p className="mt-3 text-xs leading-6 text-ink-3">统计区间：{dateTime(data.window.since)} 至 {dateTime(data.window.until)}（不含截止时刻）。北京时间。</p>
        <p className="text-xs leading-6 text-ink-3">本次读取：{dateTime(data.generated_at)} · 最近入库事件：{dateTime(data.data_updated_at)}。无新调用不等于采集故障。</p>
        {search.has("until") && <p className="text-xs leading-6 text-ink-3">翻页沿用首次查询的截止时间；点击“刷新数据”查看新调用。</p>}
      </Card>
      {data.health.failures > 0 && <div role="alert" className="rounded-panel border border-hot/30 bg-hot-soft p-4 text-sm text-hot">本 API 进程发现 {number(data.health.failures)} 次监控写入失败，当前统计可能不完整。最近失败：{dateTime(data.health.last_failure_at)}。请检查 API 日志与数据库迁移。</div>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="有效客户 / 已建客户" value={`${number(s.enabled_customers)} / ${number(s.customers)}`} hint={`已建使用者 ${number(s.users)} 人；状态按当前授权判断`} />
        <Stat label="活跃已登记使用者" value={number(s.active_users)} hint="筛选区间内至少执行一次情报查询" />
        <Stat label="有效调用" value={number(s.calls)} hint="成功 + 空结果 + 执行错误" />
        <Stat label="内容成功率" value={percent(s.success_rate)} hint="成功 ÷ 有效调用；拒绝单独统计" />
        <Stat label="成功 / 空结果" value={`${number(s.successes)} / ${number(s.empty_results)}`} hint="空结果不等于服务故障" />
        <Stat label="执行错误" value={number(s.errors)} tone={s.errors ? "bad" : undefined} hint={<Link className="underline" to={link("outcome", "error")}>查看错误明细</Link>} />
        <Stat label="拒绝访问" value={number(s.denied)} tone={s.denied ? "warn" : undefined} hint={<Link className="underline" to={link("outcome", "denied")}>查看授权与凭证拒绝原因</Link>} />
        <Stat label="P95 服务端处理耗时" value={s.p95_ms === null ? "暂无数据" : `${number(s.p95_ms)} ms`} hint={`${number(s.timed_calls)} 次有耗时记录；不含客户端网络耗时`} />
      </div>
      <div id="recent-calls" className="scroll-mt-5">
        <Card title="调用与拒绝明细" pad={false} right={`第 ${data.page} 页 · 每页 ${data.page_size} 条`}>
          <DataTable rows={data.recent} rowKey={row => row.id} empty="当前筛选条件下没有调用记录。" columns={[
            { key: "time", label: "服务端时间", render: row => <span className="whitespace-nowrap text-xs">{dateTime(row.created_at)}</span> },
            { key: "identity", label: "调用来源 / 身份", render: row => row.credential_kind === "customers"
              ? <><div>{row.customer_code}</div><div className="text-xs text-ink-3">{row.user_code}</div></>
              : row.credential_kind === "legacy-unbound" && row.profile_id
                ? <><Link className="text-accent" to={link("profile_id",row.profile_id)}>{legacyLabel(row.profile_id)}</Link><div className="text-xs text-ink-3">调用时未登记客户</div></>
                : <span>{row.credential_kind === "static-config" ? "固定凭证 · 身份未区分" : "无法识别的凭证"}</span> },
            { key: "tool", label: "工具", render: row => row.tool ? toolLabel(row.tool) : "认证请求" },
            { key: "outcome", label: "结果", render: row => <Outcome value={row.outcome} /> },
            { key: "ms", label: "耗时 / 返回数", render: row => `${row.duration_ms ?? "—"} ms / ${row.result_count ?? "—"}` },
            { key: "reason", label: "错误或拒绝原因", render: row => row.error_code ? (REASONS[row.error_code] ?? row.error_code) : "—" },
            { key: "trace", label: "排查线索", render: row => <details className="max-w-48 text-xs"><summary className="cursor-pointer py-1 text-accent">请求与版本</summary><p className="mt-2 break-all">请求：{row.request_id ?? "历史记录未采集"}</p><p className="mt-1 break-all">版本：{row.release_id ?? "历史记录未采集"}</p></details> },
          ]} />
          {(data.page > 1 || data.has_more) && <nav aria-label="调用明细分页" className="mt-4 flex items-center justify-center gap-2 text-sm">
            {data.page > 1 && <ButtonLink to={pageLink(data.page-1)} size="sm">上一页</ButtonLink>}
            <span className="num px-2 text-ink-3">第 {data.page} 页</span>
            {data.has_more && <ButtonLink to={pageLink(data.page+1)} size="sm">下一页</ButtonLink>}
          </nav>}
        </Card>
      </div>
      <Card title="调用来源构成" right="以下调用已计入总览与趋势">
        <div className="grid gap-4 sm:grid-cols-3">
          <div><p className="text-xs text-ink-3">已登记客户调用</p><p className="num mt-1 text-xl">{number(s.customer_calls)}</p></div>
          <div><p className="text-xs text-ink-3">匿名旧凭证调用</p><p className="num mt-1 text-xl">{number(s.legacy_calls)}</p><p className="mt-1 text-xs text-ink-3">有调用记录的凭证 {number(s.active_legacy_profiles)} 个 · 当前列表 {number(s.legacy_profiles)} 个</p></div>
          <div><p className="text-xs text-ink-3">固定凭证调用</p><p className="num mt-1 text-xl">{number(s.static_calls)}</p><p className="mt-1 text-xs text-ink-3">按来源合计，现有记录无法区分具体固定凭证。</p></div>
        </div>
        <p className="mt-3 text-xs leading-6 text-ink-3">匿名凭证可能被多人共用，凭证数量不代表真实人数。匿名调用不计入已登记客户排行；完全无法识别的拒绝仅在“全部来源”展示。</p>
      </Card>
      {showCustomers && <Card title="已登记客户凭证状态" right="按客户 / 使用者筛选；不随调用结果筛选变化">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">{Object.entries(TOKEN_LABELS).map(([state,label]) => <div key={state}><div className="text-xs text-ink-3">{label}</div><div className="num mt-1 text-xl font-semibold text-ink">{data.tokens[state as TokenState]}</div></div>)}</div>
        <p className="mt-3 text-xs text-ink-3">有效性同时检查客户、使用者、授权期限和撤销状态。授权到期时间见使用者列表；本期暂未设置提前到期告警阈值。</p>
      </Card>}
      <div className="grid gap-5 xl:grid-cols-2">
        <Trend daily={data.daily} />
        <Card title="工具调用分布" right="点击工具筛选明细">
          {!data.tools.length ? <Empty>当前范围暂无有效调用。</Empty> : <div className="space-y-4">{data.tools.map(row => <div key={row.tool}>
            <div className="mb-1 flex justify-between gap-3 text-sm"><Link to={link("tool",row.tool)} className="text-accent underline-offset-4 hover:underline">{toolLabel(row.tool)}</Link><span className="num text-ink-2">{number(row.calls)} 次 · 成功率 {percent(row.success_rate)}</span></div>
            <div className="h-2 overflow-hidden rounded-full bg-bg-sunk"><div className="h-full rounded-full bg-accent" style={{ width: `${row.calls / maxToolCalls * 100}%` }} /></div>
            <div className="mt-1 text-xs text-ink-3">成功 {row.successes} / 空结果 {row.empty_results} / 错误 {row.errors}</div>
          </div>)}</div>}
        </Card>
      </div>
      {showCustomers && <Card title="客户活跃排行" pad={false} right="仅统计调用时已登记的客户">
        <DataTable rows={data.customers} rowKey={row => row.id} columns={[
          { key: "customer", label: "客户代号", render: row => <Link className="text-accent" to={link("customer_id",row.id)}>{row.code}</Link> },
          { key: "users", label: "活跃 / 使用者", render: row => `${row.active_users} / ${row.users}` },
          { key: "tokens", label: "有效 / 已签发凭证", render: row => `${row.valid_tokens} / ${row.issued_tokens}` },
          { key: "calls", label: "有效调用", align: "right", render: row => number(row.calls) },
          { key: "rate", label: "成功率", align: "right", render: row => percent(row.success_rate) },
          { key: "errors", label: "错误", align: "right", render: row => number(row.errors) },
          { key: "last", label: "最近有效调用", render: row => <Time at={row.last_call_at} /> },
        ]} />
      </Card>}
      {showCustomers && <Card title="独立使用者与 Token" pad={false}>
        <DataTable rows={data.users} rowKey={row => row.id} columns={[
          { key: "user", label: "使用者 / 客户", render: row => <><Link className="text-accent" to={link("user_id",row.id)}>{row.code}</Link><div className="mt-1 text-xs text-ink-3">{row.customer_code}</div></> },
          { key: "token", label: "凭证状态", render: row => <><TokenStatus value={row.token_state} /><div className="mt-1 text-xs text-ink-3">{row.token_prefix ? `${row.token_prefix}…` : "尚未签发"}</div></> },
          { key: "ends", label: "授权期限", render: row => <><div className="text-xs">起：{dateTime(row.starts_at)}</div><div className="mt-1 text-xs">止：{row.ends_at ? dateTime(row.ends_at) : "未设到期"}</div></> },
          { key: "usage", label: "有效调用 / 成功率", render: row => <>{number(row.calls)} / {percent(row.success_rate)}<div className="mt-1 text-xs text-ink-3">活跃 {row.active_days} 天</div></> },
          { key: "first", label: "首次成功 / 最近调用", render: row => <><Time at={row.first_success_at} /><div className="mt-1"><Time at={row.last_call_at} /></div></> },
          { key: "details", label: "接入信息", render: row => <details className="min-w-36 text-xs"><summary className="cursor-pointer py-1 text-accent">激活、权限与偏好</summary><div className="mt-2 space-y-2 leading-5">
            <p>激活码生成：{dateTime(row.activation_created_at)}</p><p>激活码兑换：{dateTime(row.activated_at)}</p><p>最近成功：{dateTime(row.last_success_at)}</p><p>最近错误：{dateTime(row.last_error_at)}</p>
            <p>可用工具：{row.allowed_tools.map(toolLabel).join("、") || "无"}</p><p>查询窗口：{row.max_window ?? "未授权"}</p><p>主题：{row.themes.join("、") || "未配置"}</p>
            <pre className="max-w-64 whitespace-pre-wrap break-words text-xs">{row.survey ? JSON.stringify(row.survey, null, 2) : "未填写问卷"}</pre>
          </div></details> },
        ]} />
      </Card>}
      {showLegacy && <Card title={`匿名旧凭证（${number(data.legacy_profiles.length)}）`} right="按凭证记录；身份待确认">
        <p className="mb-4 text-xs leading-6 text-ink-3">已有旧凭证自动进入列表，无需重新激活。调用次数仅覆盖已采集的记录；0 次表示当前筛选范围内没有记录，不代表从未使用。最近认证也可能只是连接或读取工具列表。</p>
        <DataTable rows={data.legacy_profiles} rowKey={row => row.id} empty="当前范围没有匿名旧凭证。可重置筛选查看全部。" columns={[
          { key: "profile", label: "匿名凭证 / 原备注", render: row => <><Link className="text-accent" to={link("profile_id",row.id)}>{legacyLabel(row.id)}</Link><div className="mt-1 text-xs text-ink-3">{row.label || "未填写"}</div></> },
          { key: "status", label: "凭证 / 身份状态", render: row => <><Badge tone={row.revoked_at || (data.access_mode !== "open" && !row.customer_code) ? "warn" : "muted"}>{row.revoked_at ? "已撤销" : data.access_mode !== "open" && !row.customer_code ? "匿名访问已关闭" : "未撤销"}</Badge><div className="mt-1 text-xs text-ink-3">{row.customer_code ? `现已登记：${row.customer_code} / ${row.user_code}` : "身份待确认"}</div><div className="mt-1 text-xs text-ink-3">{row.token_prefix}…</div></> },
          { key: "calls", label: "调用 / 成功率", render: row => <>{number(row.calls)} / {percent(row.success_rate)}<div className="mt-1 text-xs text-ink-3">活跃 {row.active_days} 天</div></> },
          { key: "results", label: "成功 / 空结果 / 错误", render: row => `${row.successes} / ${row.empty_results} / ${row.errors}` },
          { key: "denied", label: "拒绝", render: row => <>{number(row.denied)}<div className="mt-1 text-xs"><Time at={row.last_denied_at} /></div></> },
          { key: "last", label: "最近调用 / 认证", render: row => <><Time at={row.last_call_at} /><div className="mt-1 text-xs text-ink-3"><Time at={row.last_used_at} /></div></> },
          { key: "info", label: "接入信息", render: row => <details className="max-w-64 text-xs"><summary className="cursor-pointer py-2 text-accent">查看主题与时间</summary><div className="mt-2 space-y-2 break-words"><p>创建：{dateTime(row.created_at)}</p><p>撤销：{dateTime(row.revoked_at)}</p><p>主题：{row.themes.join("、") || "未配置"}</p><p>本表未提供独立到期时间；现已登记的凭证请在客户授权中核对期限。</p><p className="break-all">编号：{row.id}</p></div></details> },
        ]} />
      </Card>}
      <p className="text-xs leading-6 text-ink-3">监控记录情报工具执行尝试；连接、初始化和问卷不计入阅读用量。当前进程自 {dateTime(data.health.process_started_at)} 起成功写入 {number(data.health.writes)} 条，失败 {number(data.health.failures)} 条；进程重启后诊断计数重新开始。历史数据没有采集的耗时显示“—”。</p>
    </div>
  </AdminPage>;
}

export function ErrorBoundary() {
  const error = useRouteError();
  const invalid = isRouteErrorResponse(error) && error.status === 400;
  return <AdminPage title="客户监控"><Card title={invalid ? "筛选条件无效" : "监控数据暂不可确认"}>
    <p className="mb-4 text-sm text-ink-2">{invalid ? "请重置筛选，重新选择时间范围、客户和使用者。" : "监控接口未能完成读取。请检查数据库连接和迁移状态，再重新加载。此时不能把缺失数据解释为零调用。"}</p>
    <ButtonLink to="/admin/customer-monitoring">重新加载监控</ButtonLink>
  </Card></AdminPage>;
}
