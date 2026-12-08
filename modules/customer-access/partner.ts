// 合作方（元明等个人智能体产品）服务端专用：按外部用户标识直发元见 MCP 凭证。
//
// 和 MCP 会话里的人工兑换不同，这条通道：
//   · 不需要激活码：元见按 external_customer_ref / external_user_ref 自动建客户与使用者；
//   · 幂等：同一外部用户重复调用返回同一把 key（密文存在 mcp_profiles.token_sealed）；
//   · 独立鉴权（PARTNER_KEYS）与独立限流，不占面向浏览器的 5 次/小时签发配额；
//   · key 就是 MCP Bearer Token，取数链路与现有客户完全一致，停用或到期即时生效。
import { randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { sql, type Db } from "@yuanjian/backend/db";
import { audit } from "@yuanjian/backend/audit";
import { credential, config } from "@yuanjian/backend/config";
import { mcpTokenHash, newMcpToken, normalizeSurvey, normalizeThemes } from "@yuanjian/backend/mcp-profile";
import { MCP_TOOL_NAMES } from "@yuanjian/contracts/mcp";
import type { AccessMode, GrantPlan } from "./contracts.ts";
import { planAllowed, readAccessPolicy } from "./policy.ts";
import { seal, sealingReady, unseal } from "./sealing.ts";

export interface PartnerKey {
  code: string;
  secret: string;
  cidrs: string[];
}

export function partnerError(status: number, code: string, detail: string) {
  return Object.assign(new Error(detail), { statusCode: status, code });
}

/** PARTNER_KEYS=yuanming:secret:cidr|cidr;other:secret（第三段省略时不限制来源地址）。 */
export function parsePartnerKeys(raw: string | undefined): PartnerKey[] {
  if (!raw?.trim()) return [];
  return raw.split(";").map((entry, index) => {
    const first = entry.indexOf(":");
    if (first <= 0) throw new Error(`PARTNER_KEYS 第 ${index + 1} 段必须是 code:secret:cidr|cidr`);
    const rest = entry.slice(first + 1);
    const second = rest.indexOf(":");
    const code = entry.slice(0, first).trim();
    const secret = (second < 0 ? rest : rest.slice(0, second)).trim();
    const cidrs = (second < 0 ? "" : rest.slice(second + 1)).split("|").map((item) => item.trim()).filter(Boolean);
    if (!code || !secret) throw new Error(`PARTNER_KEYS 第 ${index + 1} 段缺少 code 或 secret`);
    return { code, secret, cidrs };
  });
}

let cachedRaw: string | null = null;
let cachedKeys: PartnerKey[] = [];
function partnerKeys(): PartnerKey[] {
  const raw = credential("auth", "PARTNER_KEYS") ?? "";
  if (raw !== cachedRaw) {
    try {
      cachedKeys = parsePartnerKeys(raw);
    } catch (error) {
      throw partnerError(503, "partner_misconfigured", `PARTNER_KEYS 配置有误：${(error as Error).message}`);
    }
    cachedRaw = raw;
  }
  return cachedKeys;
}

function ipv4(value: string): number | null {
  const address = value.replace(/^::ffff:/i, "");
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return null;
  return (((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0);
}

/** IPv4 支持 a.b.c.d/n；其余按完整地址比较，`*` 表示不限来源。 */
export function ipAllowed(ip: string, cidr: string): boolean {
  if (cidr === "*") return true;
  const [base = "", bitsRaw] = cidr.split("/");
  const target = ipv4(ip);
  const net = ipv4(base);
  if (target === null || net === null) return ip.trim() === base.trim();
  const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (target & mask) === (net & mask);
}

/** 认 Bearer 密钥，再核对来源地址。密钥不落日志，比较用定长常量时间。 */
export function authenticatePartner(authorization: string | undefined, ip: string): PartnerKey {
  const token = (authorization ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) throw partnerError(401, "unauthorized", "缺少 Partner 密钥。");
  const keys = partnerKeys();
  if (!keys.length) throw partnerError(503, "partner_disabled", "元见尚未开通 Partner 接入。");
  const given = Buffer.from(token);
  for (const entry of keys) {
    const expected = Buffer.from(entry.secret);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) continue;
    if (entry.cidrs.length && !entry.cidrs.some((cidr) => ipAllowed(ip, cidr))) throw partnerError(403, "ip_not_allowed", "调用来源不在 Partner 白名单内。");
    return entry;
  }
  throw partnerError(401, "unauthorized", "Partner 密钥无效。");
}

/** 进程内滑动窗口。多实例各算各的，够挡住单机批量开卡，不替代网关限流。 */
const windows = new Map<string, number[]>();
export function partnerRateLimited(code: string, perMinute: number): boolean {
  if (perMinute <= 0) return false;
  const now = Date.now();
  const list = (windows.get(code) ?? []).filter((at) => now - at < 60_000);
  if (list.length >= perMinute) {
    windows.set(code, list);
    return true;
  }
  list.push(now);
  windows.set(code, list);
  return false;
}

export function partnerRateLimit(): number {
  const raw = credential("auth", "PARTNER_RATE_LIMIT_PER_MINUTE");
  const parsed = raw ? Number.parseInt(raw, 10) : 600;
  return Number.isFinite(parsed) ? parsed : 600;
}

function ready(): void {
  if (!sealingReady()) throw partnerError(503, "partner_disabled", "元见尚未配置 PARTNER_TOKEN_KEY，无法保存可重取凭证。");
}

/**
 * 合作方发码规范：元明发给用户的 key / 授权码，是绑定表、审计和对账的唯一键。
 * 只约束可见 ASCII 与长度，不绑定前缀和校验位——元明换发码算法时不必找元见改代码。
 * 目的是挡住三类脏数据：空格与换行（拆行、抄错）、中文（编码歧义）、超长（索引与日志膨胀）。
 */
const partnerRef = z.string().trim()
  .min(8, "授权码至少 8 位")
  .max(80, "授权码最多 80 位")
  .regex(/^[A-Za-z0-9._:@+/=-]+$/, "授权码只能包含字母、数字和 - _ . : @ + / = 这几个符号");

/** 合作方不传主题时的默认关注面；只影响排序与筛选，不改变授权范围。 */
const DEFAULT_THEMES = ["ai-models", "ai-products", "sec-threat"];

const toolAlias: Record<string, string> = {
  latest: MCP_TOOL_NAMES.latest,
  search: MCP_TOOL_NAMES.search,
  hot: MCP_TOOL_NAMES.hot,
  story: MCP_TOOL_NAMES.story,
  daily: MCP_TOOL_NAMES.daily,
  weekly: MCP_TOOL_NAMES.weekly,
  monthly: MCP_TOOL_NAMES.monthly,
};

const FALLBACK_TOOLS = [MCP_TOOL_NAMES.latest, MCP_TOOL_NAMES.search, MCP_TOOL_NAMES.hot, MCP_TOOL_NAMES.story, MCP_TOOL_NAMES.daily];

/**
 * 新客户建档时的默认档位。刻意全部走环境变量而不是写死：
 * 合作方套餐还没定下来时，运维改配置即可，不需要改代码或重新发版。
 */
export function partnerDefaults(): { plan: GrantPlan; maxWindow: "7d" | "30d" | "all"; tools: string[]; endsAt: string | null } {
  const windows3 = new Set(["7d", "30d", "all"]);
  const rawWindow = credential("auth", "PARTNER_DEFAULT_MAX_WINDOW")?.trim();
  const maxWindow = (rawWindow && windows3.has(rawWindow) ? rawWindow : "7d") as "7d" | "30d" | "all";
  const rawPlan = credential("auth", "PARTNER_DEFAULT_PLAN")?.trim();
  const plan: GrantPlan = rawPlan === "paid" || rawPlan === "internal" ? rawPlan : "free";
  const rawTools = credential("auth", "PARTNER_DEFAULT_TOOLS")?.trim();
  const known = new Set(Object.values(MCP_TOOL_NAMES));
  const picked = rawTools
    ? [...new Set(rawTools.split(",").map((item) => item.trim()).filter(Boolean).map((item) => toolAlias[item] ?? item).filter((item) => known.has(item)))]
    : [];
  const tools = picked.length ? picked : FALLBACK_TOOLS;
  const endsAt = credential("auth", "PARTNER_DEFAULT_ENDS_AT")?.trim() || null;
  if (plan === "paid" && !endsAt) throw partnerError(503, "partner_misconfigured", "PARTNER_DEFAULT_PLAN=paid 时必须同时配置 PARTNER_DEFAULT_ENDS_AT。");
  if (endsAt && Number.isNaN(Date.parse(endsAt))) throw partnerError(503, "partner_misconfigured", "PARTNER_DEFAULT_ENDS_AT 不是合法时间。");
  return { plan, maxWindow, tools, endsAt };
}

export const keyInputSchema = z.strictObject({
  external_user_ref: partnerRef,
  external_customer_ref: z.string().trim().min(1).max(160).optional(),
  themes: z.array(z.string()).min(1).max(12).optional(),
  survey: z.unknown().optional(),
  label: z.string().trim().max(120).optional(),
});

/** 查状态、轮换、吊销的入参：标识一律走请求体，授权码不进 URL 与访问日志。 */
const keyRefSchema = z.strictObject({
  external_user_ref: partnerRef,
  reason: z.string().trim().max(200).optional(),
});
const usageQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).optional(),
  external_customer_ref: z.string().trim().max(160).optional(),
});

interface BindingRow {
  binding_id: string;
  external_customer_ref: string;
  external_user_ref: string;
  customer_id: string;
  user_id: string;
  profile_id: string;
  label: string | null;
  user_code: string;
  customer_code: string;
  user_active: boolean;
  customer_active: boolean;
  grant_active: boolean;
  starts_at: Date;
  ends_at: Date | null;
  max_window: string;
  allowed_tools: string[];
  plan_code: string;
  token_sealed: string | null;
  token_prefix: string;
  revoked_at: Date | null;
}

const BINDING_COLUMNS = (partnerCode: string, externalUserRef: string) => sql`
  SELECT b.id AS binding_id,b.external_customer_ref,b.external_user_ref,b.customer_id,b.user_id,b.profile_id,b.label,
    u.code AS user_code,c.code AS customer_code,
    u.active AS user_active,c.active AS customer_active,g.active AS grant_active,
    g.starts_at,g.ends_at,g.max_window,g.allowed_tools,g.plan_code,
    p.token_sealed,p.token_prefix,p.revoked_at
  FROM partner_bindings b
  JOIN access_users u ON u.id=b.user_id
  JOIN access_customers c ON c.id=b.customer_id
  LEFT JOIN access_grants g ON g.customer_id=b.customer_id
  JOIN mcp_profiles p ON p.id=b.profile_id
  WHERE b.partner_code=${partnerCode} AND b.external_user_ref=${externalUserRef}`;

/** 只读查询，不加锁：查状态、返回绑定结果时用。 */
async function findBinding(db: Db, partnerCode: string, externalUserRef: string): Promise<BindingRow | undefined> {
  const [row] = await db<BindingRow[]>`${BINDING_COLUMNS(partnerCode, externalUserRef)}`;
  return row;
}

/** 事务内加锁查询：签发、轮换、吊销时用，避免并发重复建档。 */
async function lockBinding(db: Db, partnerCode: string, externalUserRef: string): Promise<BindingRow | undefined> {
  const [row] = await db<BindingRow[]>`${BINDING_COLUMNS(partnerCode, externalUserRef)} FOR UPDATE OF b`;
  return row;
}

function assertBindingLive(row: BindingRow, mode: AccessMode, options: { allowRevoked?: boolean } = {}): void {
  if (!row.user_active || !row.customer_active) throw partnerError(403, "customer_disabled", "对应的元见客户或使用者已停用。");
  if (!row.grant_active) throw partnerError(403, "grant_inactive", "对应的元见授权不存在或已停用。");
  if (new Date(row.starts_at).getTime() > Date.now()) throw partnerError(403, "grant_not_started", "对应的元见授权尚未开始。");
  if (row.ends_at && new Date(row.ends_at).getTime() <= Date.now()) throw partnerError(403, "grant_expired", "对应的元见授权已到期。");
  if (!planAllowed(mode, row.plan_code)) throw partnerError(403, "paid_authorization_required", "当前接入阶段只开放付费或内部授权。");
  if (!options.allowRevoked && row.revoked_at) throw partnerError(403, "token_revoked", "凭证已吊销，请轮换后再取。");
}

function grantOf(row: BindingRow) {
  return {
    plan_code: row.plan_code,
    max_window: row.max_window,
    allowed_tools: row.allowed_tools,
    starts_at: new Date(row.starts_at).toISOString(),
    ends_at: row.ends_at ? new Date(row.ends_at).toISOString() : null,
  };
}

function credentialOf(
  token: string,
  state: "issued" | "reissued",
  row: { profile_id: string; user_code: string; customer_code: string; external_user_ref: string; external_customer_ref: string; label: string | null },
  grant: ReturnType<typeof grantOf>,
) {
  return {
    key: token,
    token_state: state,
    profile_id: row.profile_id,
    user_code: row.user_code,
    customer_code: row.customer_code,
    external_user_ref: row.external_user_ref,
    external_customer_ref: row.external_customer_ref,
    label: row.label,
    grant,
    mcp: { url: `${config.siteUrl}/api/mcp`, header: "Authorization", value: `Bearer ${token}` },
  };
}

function newCustomerCode(): string {
  return `C-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

function newUserCode(): string {
  return `U-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

/** 首次调用：建客户（按外部账号幂等）、建使用者、建授权、签发并加封 key。 */
async function issueOnce(tx: Db, partnerCode: string, input: z.infer<typeof keyInputSchema>) {
  const existing = await lockBinding(tx, partnerCode, input.external_user_ref);
  if (existing) {
    const customerRef = input.external_customer_ref ?? existing.external_customer_ref;
    if (customerRef !== existing.external_customer_ref) throw partnerError(409, "customer_ref_mismatch", "该用户已绑定到另一个外部账号，不能跨账号迁移；需要迁移请先在后台解绑。");
    assertBindingLive(existing, (await readAccessPolicy(tx)).mode);
    const token = existing.token_sealed ? unseal(existing.token_sealed) : null;
    if (!token) throw partnerError(409, "credential_unrecoverable", "这枚 key 已无法解密（密钥轮换过），请调用 rotate 重新签发。");
    await tx`UPDATE partner_bindings SET last_pull_at=now() WHERE id=${existing.binding_id}`;
    return credentialOf(token, "reissued", existing, grantOf(existing));
  }

  const externalCustomerRef = input.external_customer_ref ?? input.external_user_ref;
  const defaults = partnerDefaults();

  const [mapped] = await tx<{ customer_id: string }[]>`
    SELECT customer_id FROM partner_customers WHERE partner_code=${partnerCode} AND external_customer_ref=${externalCustomerRef}`;
  let customerId = mapped?.customer_id;
  if (!customerId) {
    customerId = randomUUID();
    await tx`INSERT INTO access_customers (id,code,owner_ref,ledger_ref) VALUES (${customerId},${newCustomerCode()},${`partner:${partnerCode}:${externalCustomerRef}`},'')`;
    await tx`INSERT INTO access_grants (customer_id,plan_code,authorization_ref,starts_at,ends_at,allowed_tools,max_window,updated_by)
      VALUES (${customerId},${defaults.plan},${defaults.plan === "free" ? null : `partner:${partnerCode}`},now(),${defaults.endsAt},${defaults.tools},${defaults.maxWindow},${`partner:${partnerCode}`})`;
    await tx`INSERT INTO partner_customers (partner_code,external_customer_ref,customer_id) VALUES (${partnerCode},${externalCustomerRef},${customerId})`;
  }

  const themes = normalizeThemes(input.themes ?? DEFAULT_THEMES);
  const focus = [...new Set(themes.map((theme) => theme.startsWith("sec-") ? "security-risk" : theme === "petrochemical-fiber" ? "petrochemical-fiber" : "ai-practice"))];
  const survey = normalizeSurvey(input.survey ?? { focus, goal: ["overview"], depth: "standard", cadence: "daily" });

  const userId = randomUUID();
  const userCode = newUserCode();
  await tx`INSERT INTO access_users (id,code,customer_id,verified_by) VALUES (${userId},${userCode},${customerId},${`partner:${partnerCode}`})`;

  const token = newMcpToken();
  const profileId = randomUUID();
  const label = input.label ?? input.external_user_ref;
  await tx`INSERT INTO mcp_profiles (id,token_hash,token_prefix,label,themes,survey,source,token_sealed)
    VALUES (${profileId},${mcpTokenHash(token)},${token.slice(0, 16)},${label},${themes},${tx.json({ focus: survey.focus, goal: survey.goal, depth: survey.depth, cadence: survey.cadence })},'mcp',${seal(token)})`;
  await tx`UPDATE access_users SET profile_id=${profileId} WHERE id=${userId}`;
  const bindingId = randomUUID();
  await tx`INSERT INTO partner_bindings (id,partner_code,external_customer_ref,external_user_ref,customer_id,user_id,profile_id,label,last_pull_at)
    VALUES (${bindingId},${partnerCode},${externalCustomerRef},${input.external_user_ref},${customerId},${userId},${profileId},${label},now())`;
  // 审计目标用绑定 ID，不把授权码再抄一份进审计表。
  await audit(`partner:${partnerCode}`, "partner.key.issue", `binding:${bindingId}`, null, null,
    { external_customer_ref: externalCustomerRef, profile_id: profileId, token_prefix: token.slice(0, 16), themes, plan_code: defaults.plan }, { db: tx });

  const row = await findBinding(tx, partnerCode, input.external_user_ref);
  if (!row) throw partnerError(503, "temporarily_unavailable", "签发完成但读取绑定失败，请重试。");
  return credentialOf(token, "issued", row, grantOf(row));
}

/** 取 key：首次建档并签发，之后返回同一把。并发冲突时重试一次，走「已存在」分支。 */
export async function issuePartnerKey(partnerCode: string, body: unknown) {
  ready();
  const input = keyInputSchema.parse(body);
  const mode = (await readAccessPolicy()).mode;
  if (mode === "paid") {
    // 付费阶段下 free 客户会被拒绝，提前说清，避免元明在联调时看到莫名 403。
    const defaults = partnerDefaults();
    if (!planAllowed(mode, defaults.plan)) throw partnerError(403, "paid_authorization_required", "元见当前处于付费授权阶段，Partner 默认档位不是付费/内部授权。");
  }
  try {
    return await sql.begin((tx) => issueOnce(tx, partnerCode, input));
  } catch (error) {
    if ((error as { code?: string }).code !== "23505") throw error;
    return sql.begin((tx) => issueOnce(tx, partnerCode, input));
  }
}

/** 查状态：不返回明文 key，供元明对账和排查“用户为什么查不到情报”。 */
export async function partnerKeyStatus(partnerCode: string, body: unknown) {
  const ref = keyRefSchema.parse(body ?? {}).external_user_ref;
  const row = await findBinding(sql, partnerCode, ref);
  if (!row) throw partnerError(404, "binding_not_found", "这枚外部用户标识还没有绑定元见 key。");
  const [usage] = await sql<{ calls: number; last_call_at: Date | null }[]>`
    SELECT count(*)::int AS calls, max(created_at) AS last_call_at FROM access_usage WHERE user_id=${row.user_id}`;
  const policy = await readAccessPolicy();
  return {
    external_user_ref: row.external_user_ref,
    external_customer_ref: row.external_customer_ref,
    profile_id: row.profile_id,
    user_code: row.user_code,
    customer_code: row.customer_code,
    label: row.label,
    key_prefix: row.token_prefix,
    key_state: row.revoked_at ? "revoked" : row.token_sealed ? "active" : "unrecoverable",
    grant: grantOf(row),
    usable: !row.revoked_at && row.user_active && row.customer_active && row.grant_active
      && new Date(row.starts_at).getTime() <= Date.now()
      && (!row.ends_at || new Date(row.ends_at).getTime() > Date.now())
      && planAllowed(policy.mode, row.plan_code),
    usage: { calls: usage?.calls ?? 0, last_call_at: usage?.last_call_at ? new Date(usage.last_call_at).toISOString() : null },
  };
}

/** 轮换：旧 key 立即失效。重装、换机、疑似泄漏、密文解不开时用。 */
export async function rotatePartnerKey(partnerCode: string, body: unknown) {
  ready();
  const input = keyRefSchema.parse(body ?? {});
  const ref = input.external_user_ref;
  return sql.begin(async (tx) => {
    const row = await lockBinding(tx, partnerCode, ref);
    if (!row) throw partnerError(404, "binding_not_found", "这枚外部用户标识还没有绑定元见 key。");
    assertBindingLive(row, (await readAccessPolicy(tx)).mode, { allowRevoked: true });
    const token = newMcpToken();
    await tx`UPDATE mcp_profiles SET token_hash=${mcpTokenHash(token)},token_prefix=${token.slice(0, 16)},token_sealed=${seal(token)},revoked_at=NULL,updated_at=now() WHERE id=${row.profile_id}`;
    await tx`UPDATE partner_bindings SET last_pull_at=now() WHERE id=${row.binding_id}`;
    await audit(`partner:${partnerCode}`, "partner.key.rotate", `binding:${row.binding_id}`, input.reason ?? null,
      { token_prefix: row.token_prefix }, { token_prefix: token.slice(0, 16), profile_id: row.profile_id }, { db: tx });
    return credentialOf(token, "issued", row, grantOf(row));
  });
}

/** 吊销：退订、封禁、key 泄漏且不再补发。授权本身不动，恢复时轮换即可。 */
export async function revokePartnerKey(partnerCode: string, body: unknown) {
  const input = keyRefSchema.parse(body ?? {});
  const ref = input.external_user_ref;
  return sql.begin(async (tx) => {
    const row = await lockBinding(tx, partnerCode, ref);
    if (!row) throw partnerError(404, "binding_not_found", "这枚外部用户标识还没有绑定元见 key。");
    await tx`UPDATE mcp_profiles SET revoked_at=now(),updated_at=now() WHERE id=${row.profile_id}`;
    await audit(`partner:${partnerCode}`, "partner.key.revoke", `binding:${row.binding_id}`, input.reason ?? null,
      { profile_id: row.profile_id, revoked_at: row.revoked_at }, { revoked_at: new Date().toISOString() }, { db: tx });
    return { revoked: true, profile_id: row.profile_id, user_code: row.user_code, external_user_ref: ref };
  });
}

/** 按外部账号/用户汇总调用量：只回聚合，不回任何一条情报内容。 */
export async function partnerUsage(partnerCode: string, query: unknown) {
  const input = usageQuerySchema.parse(query ?? {});
  const days = input.days ?? 30;
  const rows = await sql`
    SELECT b.external_customer_ref,b.external_user_ref,u.code AS user_code,
      count(s.id)::int AS calls,
      count(s.id) FILTER (WHERE s.outcome='success')::int AS successes,
      count(s.id) FILTER (WHERE s.outcome='empty')::int AS empty_results,
      count(s.id) FILTER (WHERE s.outcome='error')::int AS errors,
      max(s.created_at) AS last_call_at
    FROM partner_bindings b
    JOIN access_users u ON u.id=b.user_id
    LEFT JOIN access_usage s ON s.user_id=b.user_id AND s.created_at > now() - make_interval(days => ${days})
    WHERE b.partner_code=${partnerCode}
      AND (${input.external_customer_ref ?? null}::text IS NULL OR b.external_customer_ref=${input.external_customer_ref ?? null})
    GROUP BY b.external_customer_ref,b.external_user_ref,u.code
    ORDER BY calls DESC
    LIMIT 500`;
  return { days, rows };
}

/** 后台只读视图：谁绑了谁，最近一次取 key 是什么时候。 */
export async function partnerBindings() {
  return sql`
    SELECT b.id,b.partner_code,b.external_customer_ref,b.external_user_ref,b.customer_id,b.user_id,b.profile_id,b.label,
      b.created_at,b.last_pull_at,u.code AS user_code,c.code AS customer_code,
      p.token_prefix,p.revoked_at,u.active AS user_active,c.active AS customer_active,
      g.max_window,g.allowed_tools,g.plan_code,g.ends_at
    FROM partner_bindings b
    JOIN access_users u ON u.id=b.user_id
    JOIN access_customers c ON c.id=b.customer_id
    JOIN mcp_profiles p ON p.id=b.profile_id
    LEFT JOIN access_grants g ON g.customer_id=b.customer_id
    ORDER BY b.created_at DESC
    LIMIT 500`;
}

/** 解绑：换账号、账号合并、迁移到另一合作方时用。只删绑定关系，不删凭证与调用记录。 */
export async function unbindPartnerBinding(bindingId: string, reason: string) {
  const id = z.string().uuid().parse(bindingId);
  const why = z.string().trim().min(1, "请填写解绑原因").max(500).parse(reason);
  return sql.begin(async (tx) => {
    const [row] = await tx<{ profile_id: string; external_user_ref: string }[]>`SELECT profile_id,external_user_ref FROM partner_bindings WHERE id=${id} FOR UPDATE`;
    if (!row) return null;
    await tx`DELETE FROM partner_bindings WHERE id=${id}`;
    await audit("admin", "partner.unbind", `binding:${id}`, why, row, null, { db: tx });
    return { unbound: true, profile_id: row.profile_id, external_user_ref: row.external_user_ref };
  });
}

/** 联调用：确认密钥、来源地址、加密密钥、默认档位是否就绪。 */
export async function partnerWhoami(partner: PartnerKey, ip: string) {
  const defaults = partnerDefaults();
  return {
    partner_code: partner.code,
    ip,
    sealing: sealingReady(),
    defaults,
    mcp: { url: `${config.siteUrl}/api/mcp`, header: "Authorization" },
    endpoints: [
      "POST /api/partner/v1/keys",
      "POST /api/partner/v1/keys/status",
      "POST /api/partner/v1/keys/rotate",
      "POST /api/partner/v1/keys/revoke",
      "GET /api/partner/v1/usage",
    ],
  };
}
