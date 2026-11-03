import { z } from "zod";
import { randomUUID } from "node:crypto";
import { sql, type Db } from "@yuanjian/backend/db";
import { audit } from "@yuanjian/backend/audit";
import type { AccessMode, AccessPolicy } from "./contracts.ts";

const KEY = "customer-access.policy";
const mode = z.enum(["open", "authorized", "paid"]);
const stored = z.strictObject({ mode, revision: z.string() });
const update = z.strictObject({ mode, revision: z.string(), reason: z.string().trim().min(1).max(500), confirmed: z.literal(true) });

/** No process cache: every new request observes the shared database policy. Missing means the existing free phase. */
export async function readAccessPolicy(db: Db = sql): Promise<AccessPolicy> {
  const [row] = await db`SELECT value FROM settings WHERE key=${KEY}`;
  if (!row) return { mode: "open", revision: "initial" };
  const parsed = stored.safeParse(row.value);
  if (!parsed.success) throw new Error("MCP 接入策略配置无效，请联系管理员检查");
  return parsed.data;
}

export const planAllowed = (mode: AccessMode, plan: string) => mode !== "paid" || plan === "paid" || plan === "internal";

export async function updateAccessPolicy(body: unknown, actor: string) {
  const input = update.parse(body);
  return sql.begin(async tx => {
    await tx`INSERT INTO settings (key,value,updated_by) VALUES (${KEY},'{"mode":"open","revision":"initial"}',${actor}) ON CONFLICT (key) DO NOTHING`;
    await tx`SELECT key FROM settings WHERE key=${KEY} FOR UPDATE`;
    const before = await readAccessPolicy(tx);
    if (before.revision !== input.revision) throw Object.assign(new Error("接入策略已被其他管理员修改，请刷新后重新确认"), { code: "conflict" });
    const after: AccessPolicy = { mode: input.mode, revision: randomUUID() };
    await tx`UPDATE settings SET value=${tx.json({ ...after })},updated_by=${actor},updated_at=now() WHERE key=${KEY}`;
    await audit(actor,"customer-access.policy",`settings:${KEY}`,input.reason,before,after,{db:tx});
    return after;
  });
}
