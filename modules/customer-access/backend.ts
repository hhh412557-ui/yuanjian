import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { sql, type Db } from "@yuanjian/backend/db";
import { audit } from "@yuanjian/backend/audit";
import { config } from "@yuanjian/backend/config";
import { mcpTokenHash, newMcpToken, normalizeSurvey, normalizeThemes } from "@yuanjian/backend/mcp-profile";
import type { ProfileAccess, ProfileDenialEvent, ProfileUsageEvent } from "@yuanjian/backend/modules";
import { MCP_TOOL_NAMES } from "@yuanjian/contracts/mcp";
import { TRIAL_THEME_COPY } from "@yuanjian/contracts/trial-profile";
import type { CustomerOverview, CustomerRow, CustomerUserRow } from "./contracts.ts";
import { trackRecording } from "./recording-health.ts";
import { planAllowed, readAccessPolicy } from "./policy.ts";

const toolNames = Object.values(MCP_TOOL_NAMES);
const reason = z.string().trim().min(1, "请填写操作原因").max(500);
const id = z.string().uuid();
const stamp = z.string().datetime({ offset: true });
const grantFields = {
  plan_code: z.enum(["free", "paid", "internal"]).optional(),
  authorization_ref: z.string().trim().max(160).nullable().optional(),
  starts_at: stamp,
  ends_at: stamp.nullable(),
  allowed_tools: z.array(z.enum(toolNames as [string, ...string[]])).min(1).max(toolNames.length),
  max_window: z.enum(["7d", "30d", "all"]),
};
const createSchema = z.strictObject({ owner_ref: z.string().trim().min(1).max(80), ledger_ref: z.string().trim().max(160), ...grantFields, reason });
const grantSchema = z.strictObject({ ...grantFields, active: z.boolean(), reason });
const statusSchema = z.strictObject({ active: z.boolean(), reason });
const userSchema = z.strictObject({ customer_id: z.string().trim().min(1).max(80), reason });
const issueSchema = z.strictObject({ themes: z.array(z.string()).min(1), reason, survey: z.unknown().optional() });
const bindSchema = z.strictObject({ profile_id: id, reason });
const activationSchema = z.strictObject({ expires_at: stamp, reason });
const redeemSchema = z.strictObject({ customer_code: z.string().trim().min(1).max(80).optional(), user_code: z.string().trim().min(1).max(80).optional(), activation_code: z.string().trim().min(12).max(200), themes: z.array(z.string()).min(1), survey: z.unknown() });

function reject(message: string): never { throw Object.assign(new Error(message), { statusCode: 400 }); }
function code(prefix: string): string { return `${prefix}-${randomBytes(6).toString("hex").toUpperCase()}`; }
function activationCode(): string { return `yjact_${randomBytes(24).toString("base64url")}`; }
function activationHash(value: string): string { return createHash("sha256").update(value).digest("hex"); }
function checkDates(input: { starts_at: string; ends_at: string | null }) {
  if (input.ends_at && Date.parse(input.ends_at) <= Date.parse(input.starts_at)) reject("截止时间必须晚于开始时间");
}

function checkPlan(input: { plan_code: string; authorization_ref: string | null; ends_at: string | null }) {
  if (input.plan_code === "paid" && (!input.authorization_ref || !input.ends_at)) reject("付费授权需要填写授权依据编号和到期时间；标记授权不会自动收款");
  if (input.plan_code === "internal" && !input.authorization_ref) reject("内部授权需要填写审批依据编号");
}

export async function customerOverview(): Promise<CustomerOverview> {
  const [customers, users, legacy, policy] = await Promise.all([
    sql<CustomerRow[]>`SELECT c.id, c.code, c.owner_ref, c.ledger_ref, c.active,
      g.plan_code, g.authorization_ref, g.active AS grant_active, g.starts_at, g.ends_at, g.allowed_tools, g.max_window, g.updated_by, g.updated_at
      FROM access_customers c JOIN access_grants g ON g.customer_id=c.id ORDER BY c.created_at DESC`,
    sql<CustomerUserRow[]>`SELECT u.id, u.code, u.customer_id, c.code AS customer_code, u.active, u.profile_id,
      p.token_prefix, p.revoked_at, p.last_used_at, u.verified_by, u.verified_at,
      coalesce(s.queries,0)::int AS queries, coalesce(s.successes,0)::int AS successes,
      coalesce(s.empty_results,0)::int AS empty_results, coalesce(s.errors,0)::int AS errors, s.last_query_at
      FROM access_users u JOIN access_customers c ON c.id=u.customer_id
      LEFT JOIN mcp_profiles p ON p.id=u.profile_id
      LEFT JOIN (SELECT user_id, count(*) AS queries, count(*) FILTER (WHERE outcome='success') AS successes,
        count(*) FILTER (WHERE outcome='empty') AS empty_results, count(*) FILTER (WHERE outcome='error') AS errors,
        max(created_at) AS last_query_at FROM access_usage GROUP BY user_id) s ON s.user_id=u.id
      ORDER BY u.created_at DESC`,
    sql<{ count: number }[]>`SELECT count(*)::int AS count FROM mcp_profiles p WHERE NOT EXISTS (SELECT 1 FROM access_users u WHERE u.profile_id=p.id)`,
    readAccessPolicy(),
  ]);
  return JSON.parse(JSON.stringify({ customers, users, policy, legacy_unbound: legacy[0]!.count,
    static_credentials: config.mcpTokens.length,
    tools: Object.entries(MCP_TOOL_NAMES).map(([label, name]) => ({ name, label })),
    themes: TRIAL_THEME_COPY.map(({ id, name }) => ({ id, name })), now: new Date().toISOString() })) as CustomerOverview;
}

export async function createCustomer(body: unknown, actor: string) {
  const input = createSchema.parse(body);
  checkDates(input);
  const plan = input.plan_code ?? "free";
  const reference = input.authorization_ref || null;
  checkPlan({ plan_code: plan, authorization_ref: reference, ends_at: input.ends_at });
  return sql.begin(async (tx) => {
    const [customer] = await tx`INSERT INTO access_customers (id,code,owner_ref,ledger_ref)
      VALUES (${randomUUID()},${code("C")},${input.owner_ref},${input.ledger_ref}) RETURNING id,code,owner_ref,ledger_ref,active`;
    await tx`INSERT INTO access_grants (customer_id,plan_code,authorization_ref,starts_at,ends_at,allowed_tools,max_window,updated_by)
      VALUES (${customer!.id},${plan},${reference},${input.starts_at},${input.ends_at},${[...new Set(input.allowed_tools)]},${input.max_window},${actor})`;
    await audit(actor,"customer.create",`customer:${customer!.id}`,input.reason,null,{...customer,...input,plan_code:plan,authorization_ref:reference},{db:tx});
    return customer;
  });
}

export async function updateGrant(customerId: string, body: unknown, actor: string) {
  id.parse(customerId);
  const input = grantSchema.parse(body);
  checkDates(input);
  return sql.begin(async (tx) => {
    const [before] = await tx`SELECT * FROM access_grants WHERE customer_id=${customerId} FOR UPDATE`;
    if (!before) return null;
    const plan = input.plan_code ?? before.plan_code;
    const reference = input.authorization_ref === undefined ? before.authorization_ref : input.authorization_ref || null;
    checkPlan({ plan_code: plan, authorization_ref: reference, ends_at: input.ends_at });
    const [after] = await tx`UPDATE access_grants SET active=${input.active},starts_at=${input.starts_at},ends_at=${input.ends_at},
      plan_code=${plan},authorization_ref=${reference},
      allowed_tools=${[...new Set(input.allowed_tools)]},max_window=${input.max_window},updated_by=${actor},updated_at=now()
      WHERE customer_id=${customerId} RETURNING *`;
    await audit(actor,"customer.grant",`customer:${customerId}`,input.reason,before,after,{db:tx});
    return after;
  });
}

export async function setAccessStatus(kind: "customer" | "user", targetId: string, body: unknown, actor: string) {
  id.parse(targetId);
  const input = statusSchema.parse(body);
  return sql.begin(async (tx) => {
    const rows = kind === "customer"
      ? await tx`SELECT id,code,active FROM access_customers WHERE id=${targetId} FOR UPDATE`
      : await tx`SELECT id,code,active FROM access_users WHERE id=${targetId} FOR UPDATE`;
    const [before] = rows;
    if (!before) return null;
    if (kind === "customer") await tx`UPDATE access_customers SET active=${input.active} WHERE id=${targetId}`;
    else await tx`UPDATE access_users SET active=${input.active} WHERE id=${targetId}`;
    const after = { ...before, active: input.active };
    await audit(actor,`${kind}.status`,`${kind}:${targetId}`,input.reason,before,after,{db:tx});
    return after;
  });
}

export async function createCustomerUser(body: unknown, actor: string) {
  const input = userSchema.parse(body);
  return sql.begin(async (tx) => {
    const [customer] = await tx`SELECT id,active FROM access_customers
      WHERE id::text=${input.customer_id} OR code=${input.customer_id} FOR UPDATE`;
    if (!customer) reject("客户不存在");
    if (!customer.active) reject("客户已停用，请先启用");
    const [user] = await tx`INSERT INTO access_users (id,code,customer_id,verified_by)
      VALUES (${randomUUID()},${code("U")},${customer.id},${actor}) RETURNING *`;
    await audit(actor,"customer-user.create",`user:${user!.id}`,input.reason,null,user,{db:tx});
    return user;
  });
}

async function enabledUser(db: Db, userId: string) {
  const [user] = await db`SELECT u.id,u.code,u.profile_id,g.plan_code FROM access_users u
    JOIN access_customers c ON c.id=u.customer_id JOIN access_grants g ON g.customer_id=c.id
    WHERE u.id=${userId} AND u.active AND c.active AND g.active AND g.starts_at<=now() AND (g.ends_at IS NULL OR g.ends_at>now())
    FOR UPDATE OF u,c,g`;
  if (!user) reject("使用者、客户或授权未启用/未生效/已到期");
  if (!planAllowed((await readAccessPolicy(db)).mode,user.plan_code)) reject("当前仅开放付费或内部授权，请联系服务维护人调整授权");
  return user;
}

export async function issueCustomerToken(userId: string, body: unknown, actor: string) {
  id.parse(userId);
  const input = issueSchema.parse(body);
  const themes = normalizeThemes(input.themes);
  return sql.begin(async (tx) => {
    const user = await enabledUser(tx,userId);
    if (user.profile_id) reject("该使用者已有凭证，请在主题 Token 页面轮换，不能重复签发");
    const token = newMcpToken();
    const profileId = randomUUID();
    const focus = [...new Set(themes.map(t => t.startsWith("sec-") ? "security-risk" : t === "petrochemical-fiber" ? "petrochemical-fiber" : "ai-practice"))];
    const survey = normalizeSurvey(input.survey ?? {focus,goal:["overview"],depth:"standard",cadence:"daily"});
    await tx`INSERT INTO mcp_profiles (id,token_hash,token_prefix,label,themes,survey,source)
      VALUES (${profileId},${mcpTokenHash(token)},${token.slice(0,16)},${user.code},${themes},${tx.json({ focus: survey.focus, goal: survey.goal, depth: survey.depth, cadence: survey.cadence })},'web')`;
    await tx`UPDATE access_users SET profile_id=${profileId} WHERE id=${userId}`;
    await audit(actor,"customer-user.issue",`user:${userId}`,input.reason,null,{profile_id:profileId,token_prefix:token.slice(0,16),themes},{db:tx});
    return {token,profile_id:profileId,user_code:user.code};
  });
}

export async function createActivationCode(userId: string, body: unknown, actor: string) {
  id.parse(userId);
  const input = activationSchema.parse(body);
  if (Date.parse(input.expires_at) <= Date.now()) reject("激活码到期时间必须晚于当前时间");
  return sql.begin(async (tx) => {
    const user = await enabledUser(tx, userId);
    const raw = activationCode();
    const [row] = await tx`INSERT INTO access_activation_codes (id,user_id,code_hash,code_prefix,expires_at,created_by)
      VALUES (${randomUUID()},${user.id},${activationHash(raw)},${raw.slice(0,14)},${input.expires_at},${actor})
      RETURNING id,code_prefix,expires_at`;
    await audit(actor,"customer-user.activation.create",`user:${userId}`,input.reason,null,row,{db:tx});
    return { ...row, code: raw, user_code: user.code };
  });
}

export async function redeemCustomerActivation(body: unknown) {
  const input = redeemSchema.parse(body);
  return sql.begin(async (tx) => {
    const [activation] = await tx`SELECT a.id,a.active,a.expires_at,a.redeemed_at,
        u.id AS user_id,u.code AS user_code,u.profile_id,c.code AS customer_code,
        u.active AS user_active,c.active AS customer_active,g.active AS grant_active,
        g.starts_at,g.ends_at,g.max_window,g.allowed_tools,g.plan_code
      FROM access_activation_codes a JOIN access_users u ON u.id=a.user_id
      JOIN access_customers c ON c.id=u.customer_id JOIN access_grants g ON g.customer_id=c.id
      WHERE a.code_hash=${activationHash(input.activation_code)} FOR UPDATE OF a,u,c,g`;
    if (!activation || (input.customer_code && activation.customer_code !== input.customer_code) || (input.user_code && activation.user_code !== input.user_code)) reject("激活码无效，或与提供的客户/使用者信息不匹配");
    if (!activation.active || activation.redeemed_at) reject("激活码已使用或已停用");
    if (new Date(activation.expires_at).getTime() <= Date.now()) reject("激活码已过期，请联系服务维护人重新生成");
    if (!activation.user_active || !activation.customer_active || !activation.grant_active || new Date(activation.starts_at).getTime() > Date.now() || (activation.ends_at && new Date(activation.ends_at).getTime() <= Date.now())) reject("客户、使用者或免费授权当前未生效");
    if (!planAllowed((await readAccessPolicy(tx)).mode,activation.plan_code)) reject("当前仅开放付费或内部授权，此激活码对应的免费授权尚未转换");
    if (activation.profile_id) reject("该使用者已有凭证，请直接配置现有 Token");
    const token = newMcpToken();
    const profileId = randomUUID();
    const themes = normalizeThemes(input.themes);
    const survey = normalizeSurvey(input.survey);
    await tx`INSERT INTO mcp_profiles (id,token_hash,token_prefix,label,themes,survey,source)
      VALUES (${profileId},${mcpTokenHash(token)},${token.slice(0,16)},${activation.user_code},${themes},${tx.json({ focus: survey.focus, goal: survey.goal, depth: survey.depth, cadence: survey.cadence })},'mcp')`;
    await tx`UPDATE access_users SET profile_id=${profileId} WHERE id=${activation.user_id}`;
    await tx`UPDATE access_activation_codes SET redeemed_at=now(),active=false WHERE id=${activation.id}`;
    await audit("customer:self-serve","customer-user.activation.redeem",`activation:${activation.id}`,null,null,{profile_id:profileId,token_prefix:token.slice(0,16),themes},{db:tx});
    return { token, profile_id: profileId, user_code: activation.user_code,
      grant: { max_window: activation.max_window as "7d" | "30d" | "all", allowed_tools: activation.allowed_tools as string[],
        starts_at: new Date(activation.starts_at).toISOString(), ends_at: activation.ends_at ? new Date(activation.ends_at).toISOString() : null } };
  });
}

export async function bindCustomerProfile(userId: string, body: unknown, actor: string) {
  id.parse(userId);
  const input = bindSchema.parse(body);
  return sql.begin(async (tx) => {
    const user = await enabledUser(tx,userId);
    if (user.profile_id) reject("已有凭证，不允许覆盖归属");
    const [profile] = await tx`SELECT id,revoked_at FROM mcp_profiles WHERE id=${input.profile_id} FOR UPDATE`;
    if (!profile) reject("画像不存在");
    if (profile.revoked_at) reject("凭证已撤销，请核实后在主题 Token 页面处理");
    if ((await tx`SELECT 1 FROM access_users WHERE profile_id=${input.profile_id}`).length) reject("该画像已绑定其他使用者");
    await tx`UPDATE access_users SET profile_id=${input.profile_id} WHERE id=${userId}`;
    await tx`UPDATE mcp_profiles SET label=${user.code},updated_at=now() WHERE id=${input.profile_id}`;
    await audit(actor,"customer-user.bind",`user:${userId}`,input.reason,null,{profile_id:input.profile_id},{db:tx});
    return {bound:true};
  });
}

/** null is an explicitly unbound legacy profile; false is a bound but denied identity. */
export async function resolveCustomerAccess(profileId: string): Promise<ProfileAccess | null | false> {
  const policy = await readAccessPolicy();
  const [row] = await sql`SELECT u.id,u.customer_id,u.active AS user_active,c.active AS customer_active,
    g.active AS grant_active,g.starts_at,g.ends_at,g.max_window,g.allowed_tools,g.plan_code,
    (g.starts_at<=now() AND (g.ends_at IS NULL OR g.ends_at>now())) AS in_period
    FROM access_users u JOIN access_customers c ON c.id=u.customer_id LEFT JOIN access_grants g ON g.customer_id=c.id
    WHERE u.profile_id=${profileId}`;
  if (!row) return policy.mode === "open" ? null : false;
  if (!row.user_active || !row.customer_active || !row.grant_active || !row.in_period || !planAllowed(policy.mode,row.plan_code)) return false;
  return { userId:row.id,customerId:row.customer_id,maxWindow:row.max_window,allowedTools:row.allowed_tools };
}

export async function recordCustomerUsage(access: ProfileAccess, profileId: string, tool: string, outcome: "success" | "empty" | "error", event: ProfileUsageEvent = {}) {
  const startedAt = event.startedAt ? new Date(event.startedAt) : null;
  const completedAt = event.completedAt ? new Date(event.completedAt) : null;
  await trackRecording(() => sql`INSERT INTO access_usage
    (user_id,profile_id,tool,outcome,request_id,started_at,completed_at,duration_ms,result_count,error_code,retry,client_name,client_version,release_id)
    VALUES (${access.userId},${profileId},${tool},${outcome},${event.requestId ?? null},${startedAt},${completedAt},${event.durationMs ?? null},${event.resultCount ?? null},${event.errorCode ?? null},${event.retry ?? false},${event.clientName ?? null},${event.clientVersion ?? null},${event.releaseId ?? null})`);
}

export async function recordCustomerDenial(event: ProfileDenialEvent) {
  await trackRecording(() => sql`INSERT INTO access_denials
    (profile_id,user_id,customer_id,tool,reason,status_code,request_id,release_id)
    VALUES (${event.profileId ?? null},${event.userId ?? null},${event.customerId ?? null},${event.tool ?? null},${event.reason},${event.statusCode ?? null},${event.requestId ?? null},${event.releaseId ?? null})`);
}

/** Look up a rejected credential by digest, without ever retaining the bearer value. */
export async function identifyCustomerDenial(tokenHash: string): Promise<ProfileDenialEvent> {
  const [row] = await sql`SELECT p.id AS profile_id, p.revoked_at, u.id AS user_id, u.customer_id,
    u.active AS user_active, c.active AS customer_active, g.active AS grant_active, g.starts_at, g.ends_at,g.plan_code
    FROM mcp_profiles p LEFT JOIN access_users u ON u.profile_id=p.id
    LEFT JOIN access_customers c ON c.id=u.customer_id LEFT JOIN access_grants g ON g.customer_id=c.id
    WHERE p.token_hash=${tokenHash}`;
  if (!row) return { reason: "invalid_token" };
  const policy = await readAccessPolicy();
  const reason = row.revoked_at ? "token_revoked"
    : row.user_id && !row.customer_active ? "customer_disabled"
    : row.user_id && !row.user_active ? "user_disabled"
    : row.user_id && !row.grant_active ? "grant_disabled"
    : row.starts_at && new Date(row.starts_at).getTime() > Date.now() ? "grant_not_started"
    : row.ends_at && new Date(row.ends_at).getTime() <= Date.now() ? "grant_expired"
    : !row.user_id && policy.mode !== "open" ? "anonymous_access_closed"
    : row.user_id && !planAllowed(policy.mode,row.plan_code) ? "paid_authorization_required" : "invalid_token";
  return { profileId: row.profile_id, userId: row.user_id, customerId: row.customer_id, reason };
}

export async function recordUnboundUsage(profileId: string | null, tool: string, outcome: "success" | "empty" | "error", event: ProfileUsageEvent) {
  await trackRecording(() => sql`INSERT INTO access_unbound_usage
    (profile_id,credential_kind,tool,outcome,request_id,duration_ms,result_count,error_code,release_id)
    VALUES (${profileId},${profileId ? "legacy-unbound" : "static-config"},${tool},${outcome},${event.requestId ?? null},
      ${event.durationMs ?? null},${event.resultCount ?? null},${event.errorCode ?? null},${event.releaseId ?? null})`);
}
