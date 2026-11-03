import { z } from "zod";
import { sql } from "@yuanjian/backend/db";
import { MCP_TOOL_NAMES } from "@yuanjian/contracts/mcp";
import { recordingHealth } from "./recording-health.ts";
import { planAllowed, readAccessPolicy } from "./policy.ts";
import type { MonitoringData, MonitoringLegacyProfile, MonitoringUser, TokenState, UsageTotals } from "./monitoring-contracts.ts";

const querySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(7),
  customer_id: z.string().uuid().optional(),
  user_id: z.string().uuid().optional(),
  scope: z.enum(["all", "customers", "legacy-unbound", "static-config"]).default("all"),
  profile_id: z.string().uuid().optional(),
  tool: z.enum(Object.values(MCP_TOOL_NAMES)).optional(),
  outcome: z.enum(["success", "empty", "error", "denied"]).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  until: z.string().datetime().optional(),
}).refine(f => !(f.profile_id && (f.customer_id || f.user_id || !["all", "legacy-unbound"].includes(f.scope))),
  "匿名凭证不能与客户、使用者或其他来源同时筛选")
  .refine(f => !((f.customer_id || f.user_id) && !["all", "customers"].includes(f.scope)), "客户筛选仅适用于已登记客户");
const PAGE_SIZE = 50;
const iso = (value: Date | string | null | undefined) => value ? new Date(value).toISOString() : null;
const emptyTotals = (): UsageTotals => ({ calls: 0, successes: 0, empty_results: 0, errors: 0, success_rate: null, last_call_at: null });
type Counts = Omit<UsageTotals, "success_rate" | "last_call_at"> & { last_call_at: Date | string | null };
function totals(row: Counts | undefined): UsageTotals {
  if (!row) return emptyTotals();
  return { calls: row.calls, successes: row.successes, empty_results: row.empty_results, errors: row.errors,
    success_rate: row.calls ? Math.round(row.successes / row.calls * 10000) / 100 : null, last_call_at: iso(row.last_call_at) };
}

export async function customerMonitoring(input: unknown = {}): Promise<MonitoringData> {
  const f = querySchema.parse(input);
  const customer = f.customer_id ?? null;
  const user = f.user_id ?? null;
  const tool = f.tool ?? null;
  const outcome = f.outcome ?? null;
  const profile = f.profile_id ?? null;
  const scope = profile ? "legacy-unbound" : customer || user ? "customers" : f.scope;
  const includeCustomers = scope === "all" || scope === "customers";
  const includeLegacy = scope === "all" || scope === "legacy-unbound";
  // One read-only snapshot prevents incoming calls from changing counts between chart queries.
  return await sql.begin(async (tx) => {
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    await tx`SET LOCAL statement_timeout = '10s'`;
    const policy = await readAccessPolicy(tx);
    // Keep PostgreSQL's microseconds: a JS millisecond cutoff can hide a just-committed event.
    const [window] = await tx<{ since: string; until: string }[]>`WITH cutoff AS (
      SELECT least(coalesce(${f.until ?? null}::text::timestamptz,now()),now()) AS at
    ) SELECT to_char((at-(${f.days}*interval '24 hours')) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS since,
      to_char(at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS until FROM cutoff`;
    const { since, until } = window!;
    const untilDate = new Date(until);
    // postgres.js serializes inferred timestamptz parameters through JS Date, losing microseconds.
    // Force text parameters and let PostgreSQL cast them so the advertised pagination cutoff is exact.
    const sinceAt = tx`${since}::text::timestamptz`;
    const untilAt = tx`${until}::text::timestamptz`;
    const identity = tx`${includeCustomers} AND (${customer}::text IS NULL OR c.id=${customer}) AND (${user}::text IS NULL OR u.id=${user})`;
    const usage = tx`a.created_at>=${sinceAt} AND a.created_at<${untilAt} AND ${identity}
      AND (${tool}::text IS NULL OR a.tool=${tool}) AND (${outcome}::text IS NULL OR a.outcome=${outcome})`;
    const denied = tx`d.created_at>=${sinceAt} AND d.created_at<${untilAt}
      AND (${customer}::text IS NULL OR d.customer_id=${customer}) AND (${user}::text IS NULL OR d.user_id=${user})
      AND (${profile}::text IS NULL OR d.profile_id=${profile})
      AND (${scope}='all' OR (${scope}='customers' AND d.user_id IS NOT NULL)
        OR (${scope}='legacy-unbound' AND d.user_id IS NULL AND d.profile_id IS NOT NULL)
        OR (${scope}='static-config' AND d.reason='static_credentials_disabled'))
      AND (${tool}::text IS NULL OR d.tool=${tool}) AND (${outcome}::text IS NULL OR ${outcome}='denied')`;
    const counts = tx`count(*)::int AS calls, count(*) FILTER (WHERE a.outcome='success')::int AS successes,
      count(*) FILTER (WHERE a.outcome='empty')::int AS empty_results, count(*) FILTER (WHERE a.outcome='error')::int AS errors,
      max(a.created_at) AS last_call_at`;
    const source = tx`FROM access_usage a JOIN access_users u ON u.id=a.user_id JOIN access_customers c ON c.id=u.customer_id WHERE ${usage}`;
    const unboundSource = tx`FROM access_unbound_usage a WHERE a.created_at>=${sinceAt} AND a.created_at<${untilAt}
      AND ${customer}::text IS NULL AND ${user}::text IS NULL
      AND (${scope}='all' OR a.credential_kind=${scope}) AND (${profile}::text IS NULL OR a.profile_id=${profile})
      AND (${tool}::text IS NULL OR a.tool=${tool}) AND (${outcome}::text IS NULL OR a.outcome=${outcome})`;
    // Keep event-time ownership: binding a legacy profile later must not move or duplicate its old calls.
    const events = tx`SELECT 'usage:' || a.id AS id,a.created_at,a.profile_id,a.user_id,c.code AS customer_code,u.code AS user_code,
      'customers'::text AS credential_kind,a.tool,a.outcome,a.request_id,a.duration_ms,a.result_count,a.error_code,a.release_id ${source}
      UNION ALL SELECT 'unbound:' || a.id AS id,a.created_at,a.profile_id,NULL::text AS user_id,NULL::text AS customer_code,NULL::text AS user_code,
      a.credential_kind,a.tool,a.outcome,a.request_id,a.duration_ms,a.result_count,a.error_code,a.release_id ${unboundSource}`;
    const allSource = tx`FROM (${events}) a`;
    const [summaryRows, dailyRows, toolRows, customerUsage, userUsage, denialRows, recentRows, customers, users, optionsCustomers, optionsUsers, unbound, legacyProfiles, legacyUsage, legacyDenials] = await Promise.all([
      tx<(Counts & { active_users: number; p95_ms: number | null; timed_calls: number })[]>`SELECT ${counts}, count(DISTINCT a.user_id)::int AS active_users,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY a.duration_ms) AS p95_ms, count(a.duration_ms)::int AS timed_calls ${allSource}`,
      tx<(Counts & { date: string })[]>`SELECT to_char(a.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS date, ${counts} ${allSource} GROUP BY 1 ORDER BY 1`,
      tx<(Counts & { tool: string })[]>`SELECT a.tool, ${counts} ${allSource} GROUP BY a.tool ORDER BY calls DESC, a.tool`,
      tx<(Counts & { id: string; active_users: number })[]>`SELECT c.id, ${counts}, count(DISTINCT a.user_id)::int AS active_users ${source} GROUP BY c.id`,
      tx<(Counts & { id: string; active_days: number; last_success_at: Date | null; last_error_at: Date | null })[]>`SELECT u.id, ${counts},
        count(DISTINCT (a.created_at AT TIME ZONE 'Asia/Shanghai')::date)::int AS active_days,
        max(a.created_at) FILTER (WHERE a.outcome='success') AS last_success_at,
        max(a.created_at) FILTER (WHERE a.outcome='error') AS last_error_at ${source} GROUP BY u.id`,
      tx<{ date: string; denied: number; last_at: Date }[]>`SELECT to_char(d.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS date,
        count(*)::int AS denied, max(d.created_at) AS last_at FROM access_denials d WHERE ${denied} GROUP BY 1`,
      tx<MonitoringData["recent"]>`SELECT * FROM (
        ${events}
        UNION ALL
        SELECT 'denial:' || d.id AS id,d.created_at,d.profile_id,d.user_id,c.code AS customer_code,u.code AS user_code,
          CASE WHEN d.user_id IS NOT NULL THEN 'customers' WHEN d.profile_id IS NOT NULL THEN 'legacy-unbound' WHEN d.reason='static_credentials_disabled' THEN 'static-config' ELSE 'unknown' END AS credential_kind,d.tool,'denied' AS outcome,
          d.request_id, NULL::integer AS duration_ms, NULL::integer AS result_count, d.reason AS error_code, d.release_id
          FROM access_denials d LEFT JOIN access_customers c ON c.id=d.customer_id LEFT JOIN access_users u ON u.id=d.user_id WHERE ${denied}
        ) events ORDER BY created_at DESC, id DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${(f.page - 1) * PAGE_SIZE}`,
      tx<{ id: string; code: string; active: boolean; grant_active: boolean; starts_at: Date | null; ends_at: Date | null; plan_code: string }[]>`
        SELECT c.id,c.code,c.active,coalesce(g.active,false) AS grant_active,g.starts_at,g.ends_at,g.plan_code
        FROM access_customers c LEFT JOIN access_grants g ON g.customer_id=c.id
        WHERE ${includeCustomers} AND (${customer}::text IS NULL OR c.id=${customer})
          AND (${user}::text IS NULL OR EXISTS (SELECT 1 FROM access_users u WHERE u.id=${user} AND u.customer_id=c.id)) ORDER BY c.code`,
      tx<(Omit<MonitoringUser, keyof UsageTotals | "last_success_at" | "last_error_at" | "active_days">)[]>`
        SELECT u.id,u.code,u.customer_id,c.code AS customer_code,u.profile_id,p.token_prefix,g.starts_at,g.ends_at,
          coalesce(g.allowed_tools,'{}'::text[]) AS allowed_tools,g.max_window,coalesce(p.themes,'{}'::text[]) AS themes,p.survey,
          CASE WHEN p.id IS NULL THEN 'not_issued' WHEN p.revoked_at IS NOT NULL THEN 'revoked'
            WHEN NOT c.active THEN 'customer_disabled' WHEN NOT u.active THEN 'user_disabled'
            WHEN NOT coalesce(g.active,false) THEN 'grant_disabled' WHEN g.starts_at>${untilAt} THEN 'not_started'
            WHEN g.ends_at<=${untilAt} THEN 'expired'
            WHEN ${policy.mode}='paid' AND g.plan_code NOT IN ('paid','internal') THEN 'plan_restricted' ELSE 'valid' END AS token_state,
          (SELECT min(a.created_at) FROM access_usage a WHERE a.user_id=u.id AND a.outcome='success') AS first_success_at,
          (SELECT max(ac.redeemed_at) FROM access_activation_codes ac WHERE ac.user_id=u.id) AS activated_at,
          (SELECT max(ac.created_at) FROM access_activation_codes ac WHERE ac.user_id=u.id) AS activation_created_at
        FROM access_users u JOIN access_customers c ON c.id=u.customer_id LEFT JOIN access_grants g ON g.customer_id=c.id
        LEFT JOIN mcp_profiles p ON p.id=u.profile_id WHERE ${identity} ORDER BY u.code`,
      tx<{ id: string; code: string }[]>`SELECT id,code FROM access_customers ORDER BY code`,
      tx<{ id: string; code: string; customer_id: string }[]>`SELECT id,code,customer_id FROM access_users ORDER BY code`,
      tx<(Counts & { credential_kind: "legacy-unbound" | "static-config" })[]>`SELECT a.credential_kind, ${counts}
        ${unboundSource} GROUP BY a.credential_kind`,
      tx<Omit<MonitoringLegacyProfile, keyof UsageTotals | "denied" | "last_denied_at" | "active_days">[]>`
        SELECT p.id,p.label,p.token_prefix,p.themes,p.created_at,p.last_used_at,p.revoked_at,c.code AS customer_code,u.code AS user_code
        FROM mcp_profiles p LEFT JOIN access_users u ON u.profile_id=p.id LEFT JOIN access_customers c ON c.id=u.customer_id
        WHERE ${includeLegacy} AND (${profile}::text IS NULL OR p.id=${profile})
          AND (u.id IS NULL OR EXISTS (SELECT 1 FROM access_unbound_usage a WHERE a.profile_id=p.id)
            OR EXISTS (SELECT 1 FROM access_denials d WHERE d.profile_id=p.id AND d.user_id IS NULL))
        ORDER BY p.created_at DESC,p.id`,
      tx<(Counts & { id: string; active_days: number })[]>`SELECT a.profile_id AS id,${counts},
        count(DISTINCT (a.created_at AT TIME ZONE 'Asia/Shanghai')::date)::int AS active_days
        ${unboundSource} AND a.credential_kind='legacy-unbound' GROUP BY a.profile_id`,
      tx<{ id: string; denied: number; last_at: string }[]>`SELECT d.profile_id AS id,count(*)::int AS denied,max(d.created_at) AS last_at
        FROM access_denials d WHERE ${denied} AND d.user_id IS NULL AND d.profile_id IS NOT NULL GROUP BY d.profile_id`,
    ]);
    const summary = summaryRows[0]!;
    const userCounts = new Map(userUsage.map(row => [row.id, row]));
    const customerCounts = new Map(customerUsage.map(row => [row.id, row]));
    const legacyCounts = new Map(legacyUsage.map(row => [row.id, row]));
    const legacyDenialCounts = new Map(legacyDenials.map(row => [row.id, row]));
    const monitoredLegacy: MonitoringLegacyProfile[] = legacyProfiles.map(row => ({ ...row, ...totals(legacyCounts.get(row.id)),
      created_at: iso(row.created_at)!, last_used_at: iso(row.last_used_at), revoked_at: iso(row.revoked_at),
      denied: legacyDenialCounts.get(row.id)?.denied ?? 0, last_denied_at: iso(legacyDenialCounts.get(row.id)?.last_at),
      active_days: legacyCounts.get(row.id)?.active_days ?? 0,
    })).sort((a,b) => b.calls - a.calls || b.denied - a.denied || a.id.localeCompare(b.id));
    const monitoredUsers: MonitoringUser[] = users.map(row => {
      const usage = userCounts.get(row.id);
      return { ...row, ...totals(usage), starts_at: iso(row.starts_at), ends_at: iso(row.ends_at),
        first_success_at: iso(row.first_success_at), activated_at: iso(row.activated_at), activation_created_at: iso(row.activation_created_at),
        last_success_at: iso(usage?.last_success_at), last_error_at: iso(usage?.last_error_at), active_days: usage?.active_days ?? 0 };
    });
    const tokens: Record<TokenState, number> = { not_issued: 0, valid: 0, revoked: 0, customer_disabled: 0, user_disabled: 0, grant_disabled: 0, not_started: 0, expired: 0, plan_restricted: 0 };
    for (const row of monitoredUsers) tokens[row.token_state] += 1;
    const inPeriod = (row: typeof customers[number]) => row.active && row.grant_active && row.starts_at && row.starts_at <= untilDate && (!row.ends_at || row.ends_at > untilDate) && planAllowed(policy.mode,row.plan_code);
    const dailyMap = new Map(dailyRows.map(row => [row.date, row]));
    const denialMap = new Map(denialRows.map(row => [row.date, row]));
    const shanghaiDate = (stamp: Date) => new Date(stamp.getTime() + 8 * 3600000).toISOString().slice(0, 10);
    const endDate = shanghaiDate(untilDate);
    const daily: MonitoringData["daily"] = [];
    for (let day = new Date(`${shanghaiDate(new Date(since))}T00:00:00Z`); day.toISOString().slice(0, 10) <= endDate; day = new Date(day.getTime() + 86400000)) {
      const date = day.toISOString().slice(0, 10);
      daily.push({ date, ...totals(dailyMap.get(date)), denied: denialMap.get(date)?.denied ?? 0 });
    }
    const updated = [iso(summary.last_call_at), ...denialRows.map(row => iso(row.last_at))].filter((v): v is string => Boolean(v)).sort().at(-1) ?? null;
    return {
      access_mode: policy.mode,
      window: { days: f.days, since, until, scope, profile_id: profile, customer_id: customer, user_id: user, tool, outcome },
      generated_at: new Date().toISOString(), data_updated_at: updated, health: recordingHealth(),
      summary: { ...totals(summary), customers: customers.length, enabled_customers: customers.filter(inPeriod).length,
        users: users.length, active_users: summary.active_users, denied: denialRows.reduce((sum,row) => sum + row.denied,0),
        legacy_profiles: monitoredLegacy.length, active_legacy_profiles: legacyUsage.length,
        customer_calls: customerUsage.reduce((sum,row) => sum + row.calls,0),
        legacy_calls: unbound.find(row => row.credential_kind === "legacy-unbound")?.calls ?? 0,
        static_calls: unbound.find(row => row.credential_kind === "static-config")?.calls ?? 0,
        p95_ms: summary.p95_ms === null ? null : Math.round(summary.p95_ms), timed_calls: summary.timed_calls },
      tokens, daily, tools: toolRows.map(row => ({ tool: row.tool, ...totals(row) })),
      customers: customers.map(row => {
        const memberUsers = monitoredUsers.filter(member => member.customer_id === row.id);
        return { ...row, starts_at: iso(row.starts_at), ends_at: iso(row.ends_at), ...totals(customerCounts.get(row.id)),
          users: memberUsers.length, active_users: customerCounts.get(row.id)?.active_users ?? 0,
          issued_tokens: memberUsers.filter(member => member.profile_id).length, valid_tokens: memberUsers.filter(member => member.token_state === "valid").length };
      }).sort((a,b) => b.calls - a.calls || a.code.localeCompare(b.code)),
      users: monitoredUsers, legacy_profiles: monitoredLegacy, options: { customers: optionsCustomers, users: optionsUsers, tools: Object.values(MCP_TOOL_NAMES) },
      recent: recentRows.slice(0, PAGE_SIZE).map(row => ({ ...row, created_at: iso(row.created_at)! })),
      page: f.page, page_size: PAGE_SIZE, has_more: recentRows.length > PAGE_SIZE,
      unbound: unbound.map(row => ({ credential_kind: row.credential_kind, ...totals(row) })),
    };
  }) as MonitoringData;
}
