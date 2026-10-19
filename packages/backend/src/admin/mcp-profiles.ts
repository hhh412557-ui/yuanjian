import type { AdminMcpProfileRow, AdminMcpProfiles, BeforeJson } from "@yuanjian/contracts/admin";
import { audit } from "../audit.ts";
import { sql } from "../db.ts";
import { categoriesForThemes, newMcpToken, mcpTokenHash } from "../mcp-profile.ts";

interface ProfileDbRow {
  id: string;
  label: string;
  token_prefix: string;
  themes: string[];
  source: "web" | "mcp";
  created_at: Date;
  updated_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

function view(row: ProfileDbRow): BeforeJson<AdminMcpProfileRow> {
  return {
    id: row.id,
    label: row.label,
    token_prefix: row.token_prefix,
    themes: [...row.themes],
    categories: categoriesForThemes(row.themes),
    source: row.source,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_used_at: row.last_used_at,
    revoked_at: row.revoked_at,
    status: row.revoked_at ? "revoked" : "active",
  };
}

function requiredReason(reason: string): string {
  const value = reason.trim();
  if (!value) throw Object.assign(new Error("reason is required"), { statusCode: 400 });
  if (value.length > 500) throw Object.assign(new Error("reason is too long"), { statusCode: 400 });
  return value;
}

const PROFILE_COLUMNS = "id, label, token_prefix, themes, source, created_at, updated_at, last_used_at, revoked_at";

export async function listMcpProfiles(): Promise<BeforeJson<AdminMcpProfiles>> {
  const [rows, total] = await Promise.all([
    sql.unsafe<ProfileDbRow[]>(`SELECT ${PROFILE_COLUMNS} FROM mcp_profiles ORDER BY created_at DESC LIMIT 200`),
    sql<{ count: number }[]>`SELECT count(*)::int AS count FROM mcp_profiles`,
  ]);
  return { rows: rows.map(view), total: total[0]?.count ?? 0 };
}

export async function revokeMcpProfile(id: string, reason: string, actor: string): Promise<BeforeJson<AdminMcpProfileRow> | null> {
  const note = requiredReason(reason);
  return sql.begin(async (tx) => {
    const [before] = await tx<ProfileDbRow[]>`SELECT ${sql.unsafe(PROFILE_COLUMNS)} FROM mcp_profiles WHERE id = ${id} FOR UPDATE`;
    if (!before) return null;
    const [after] = await tx<ProfileDbRow[]>`
      UPDATE mcp_profiles SET revoked_at = coalesce(revoked_at, now()), updated_at = now()
      WHERE id = ${id}
      RETURNING ${sql.unsafe(PROFILE_COLUMNS)}`;
    if (!after) return null;
    await audit(actor, "mcp-profile.revoke", `mcp-profile:${id}`, note, view(before), view(after), { db: tx });
    return view(after);
  }) as Promise<BeforeJson<AdminMcpProfileRow> | null>;
}

export async function rotateMcpProfile(id: string, reason: string, actor: string): Promise<{ token: string; profile: BeforeJson<AdminMcpProfileRow> } | null> {
  const note = requiredReason(reason);
  return sql.begin(async (tx) => {
    const [before] = await tx<ProfileDbRow[]>`SELECT ${sql.unsafe(PROFILE_COLUMNS)} FROM mcp_profiles WHERE id = ${id} FOR UPDATE`;
    if (!before) return null;
    const token = newMcpToken();
    const [after] = await tx<ProfileDbRow[]>`
      UPDATE mcp_profiles
      SET token_hash = ${mcpTokenHash(token)}, token_prefix = ${token.slice(0, 16)}, revoked_at = NULL, updated_at = now()
      WHERE id = ${id}
      RETURNING ${sql.unsafe(PROFILE_COLUMNS)}`;
    if (!after) return null;
    await audit(actor, "mcp-profile.rotate", `mcp-profile:${id}`, note, view(before), view(after), { db: tx });
    return { token, profile: view(after) };
  }) as Promise<{ token: string; profile: BeforeJson<AdminMcpProfileRow> } | null>;
}

export async function deleteMcpProfile(id: string, reason: string, actor: string): Promise<{ deleted: true; id: string } | null> {
  const note = requiredReason(reason);
  return sql.begin(async (tx) => {
    const [before] = await tx<ProfileDbRow[]>`SELECT ${sql.unsafe(PROFILE_COLUMNS)} FROM mcp_profiles WHERE id = ${id} FOR UPDATE`;
    if (!before) return null;
    const deleted = await tx`DELETE FROM mcp_profiles WHERE id = ${id}`;
    if (!deleted.count) return null;
    await audit(actor, "mcp-profile.delete", `mcp-profile:${id}`, note, view(before), null, { db: tx });
    return { deleted: true, id };
  }) as Promise<{ deleted: true; id: string } | null>;
}
