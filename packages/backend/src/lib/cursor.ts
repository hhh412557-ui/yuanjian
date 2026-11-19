// Opaque cursors: prefix + base64url(JSON). Public cursors that carry a position use an HMAC so a
// client can replay one it received, but cannot edit its anchor or watermark.
import { createHmac, timingSafeEqual } from "node:crypto";
import { credential, isProduction } from "../config.ts";
import { shortHash, stableJson } from "./ids.ts";

export class InvalidCursorError extends Error {}

export function encodeCursor(prefix: string, payload: Record<string, unknown>): string {
  return `${prefix}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
}

export function decodeCursor<T extends Record<string, unknown>>(prefix: string, cursor: string): T {
  if (!cursor.startsWith(`${prefix}.`)) throw new InvalidCursorError("unknown cursor format");
  try {
    const json = Buffer.from(cursor.slice(prefix.length + 1), "base64url").toString("utf8");
    const value = JSON.parse(json);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
    return value as T;
  } catch {
    throw new InvalidCursorError("malformed cursor");
  }
}

function signingKey(): string {
  const key = credential("auth", "SESSION_SECRET");
  if (key) return key;
  if (isProduction) throw new Error("SESSION_SECRET is required for signed cursors");
  return "yuanjian-cursor-development-only";
}

function signature(prefix: string, body: string): Buffer {
  return createHmac("sha256", signingKey()).update(`cursor-v1\n${prefix}\n${body}`).digest();
}

export function encodeSignedCursor(prefix: string, payload: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${prefix}.${body}.${signature(prefix, body).toString("base64url")}`;
}

export function decodeSignedCursor<T extends Record<string, unknown>>(prefix: string, cursor: string): T {
  const parts = cursor.split(".");
  if (parts.length !== 3 || parts[0] !== prefix || !parts[1] || !parts[2]) throw new InvalidCursorError("unknown cursor format");
  const expected = signature(prefix, parts[1]);
  let supplied: Buffer;
  try {
    supplied = Buffer.from(parts[2], "base64url");
  } catch {
    throw new InvalidCursorError("malformed cursor");
  }
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new InvalidCursorError("invalid cursor signature");
  try {
    const value = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
    return value as T;
  } catch {
    throw new InvalidCursorError("malformed cursor");
  }
}

export function queryBinding(query: unknown): string {
  return shortHash(stableJson(query), 12);
}
