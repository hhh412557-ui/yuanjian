// External collection scripts push items here. They use the ingest token (never an admin session); with
// INGEST_RATE_LIMIT set, each client's pushes are also limited in the process, for a site with no proxy in
// front that limits them. The site's modules' reporting clients use the same token (authorized below).
import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { credential } from "@yuanjian/backend/config";
import { IngestError, ingestItems } from "@yuanjian/backend/ingest/items";
import { decodeDataUrl, MAX_UPLOAD_BYTES, storeMedia } from "@yuanjian/backend/media/uploads";

const PLACEHOLDER = /^(|changeme|change-me|placeholder|xxx+|todo|test|dev|your[-_]?token.*)$/i;

/** Constant-time check; an empty or placeholder server token rejects everything. */
export function authorized(req: FastifyRequest): boolean {
  const expected = credential("auth", "INGEST_TOKEN") ?? "";
  if (PLACEHOLDER.test(expected) || expected.length < 16) return false;
  const given = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim() ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Pushes per client and minute (INGEST_RATE_LIMIT); 0 leaves the limit to a proxy in front. */
const RATE_LIMIT = Math.max(0, Math.floor(Number(process.env.INGEST_RATE_LIMIT) || 0));
const windows = new Map<string, number[]>();
function limited(key: string, perMinute: number): boolean {
  const now = Date.now();
  const list = (windows.get(key) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= perMinute) return true;
  list.push(now);
  windows.set(key, list);
  return false;
}

export function unauthorized(reply: FastifyReply) {
  return reply.code(401).header("Cache-Control", "no-store").type("text/plain; charset=utf-8").send("Unauthorized");
}

export function registerIngest(app: FastifyInstance) {
  // Pictures a push carries: the client uploads the bytes and gets back the address to put in an item's
  // media[]. Separate from /items so a large batch of screenshots can go up one at a time and retry.
  app.post("/api/ingest/media", { bodyLimit: Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 1024 }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!authorized(req)) return unauthorized(reply);
    if (RATE_LIMIT > 0 && limited(`media:${req.ip}`, RATE_LIMIT)) return reply.code(429).header("Retry-After", "60").send({ ok: false, error: "rate limited" });
    const body = (req.body ?? {}) as { data?: unknown; url?: unknown };
    const bytes = typeof body.data === "string" ? decodeDataUrl(body.data) : null;
    if (!bytes) return reply.code(400).send({ ok: false, error: "data (base64 data: URL) required" });
    try {
      const stored = await storeMedia(bytes);
      return { ok: true, ...stored };
    } catch (error) {
      req.log.warn({ err: error }, "ingest media rejected");
      return reply.code(422).send({ ok: false, error: error instanceof Error ? error.message : "unusable picture" });
    }
  });

  app.post("/api/ingest/items", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!authorized(req)) return unauthorized(reply);
    if (RATE_LIMIT > 0 && limited(`items:${req.ip}`, RATE_LIMIT)) return reply.code(429).header("Retry-After", "60").send({ ok: false, error: "rate limited" });
    try {
      return await ingestItems((req.body ?? {}) as never);
    } catch (error) {
      if (error instanceof IngestError) return reply.code(error.status).send({ ok: false, error: error.message });
      req.log.error({ err: error }, "ingest items failed");
      return reply.code(500).send({ ok: false, error: "internal error" });
    }
  });
}
