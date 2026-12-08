// 可重取凭证的信封加密：明文只在签发那一刻出现，之后库里保存的是 AES-256-GCM 密文。
// 只有配置了 PARTNER_TOKEN_KEY（32 字节 base64）时才能写入/打开；没配置时 Partner 通道整体关闭，
// 不会退化成明文存储，也不会把「取不到 key」误报成「key 不存在」。
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { credential } from "@yuanjian/backend/config";

const PREFIX = "yj1";
let initialized = false;
let lastRaw: string | null = null;
let cached: Buffer | null = null;

/** 32 字节密钥；未配置或长度不对时返回 null（Partner 通道据此拒绝服务）。 */
export function tokenKey(): Buffer | null {
  const raw = credential("auth", "PARTNER_TOKEN_KEY");
  if (initialized && raw === lastRaw) return cached;
  initialized = true;
  lastRaw = raw;
  cached = null;
  if (raw) {
    try {
      const decoded = Buffer.from(raw.trim(), "base64");
      if (decoded.length === 32) cached = decoded;
    } catch {
      cached = null;
    }
  }
  return cached;
}

export function sealingReady(): boolean {
  return tokenKey() !== null;
}

/** 返回 `yj1.<iv>.<tag>.<密文>`，每段 base64url；同一明文每次加密结果不同。 */
export function seal(plain: string): string {
  const key = tokenKey();
  if (!key) throw Object.assign(new Error("PARTNER_TOKEN_KEY 未配置，无法保存可重取凭证"), { statusCode: 503 });
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [PREFIX, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

/** 解不开（密钥换过、密文被改、格式不认识）一律返回 null，由调用方决定是轮换还是报错。 */
export function unseal(sealed: string): string | null {
  const key = tokenKey();
  if (!key) return null;
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== PREFIX) return null;
  const [, iv, tag, body] = parts as [string, string, string, string];
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
