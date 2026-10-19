// External collection reports (POST /api/ingest/items). Same identity rules and timeline
// rule as every other entrance: old or future-dated items and explicit backfill never count as
// today's news and are never pushed. Unknown sources are created isolated, awaiting an operator.
import { sql } from "../db.ts";
import { upsertMaterial, type MediaItem } from "../content/materials.ts";
import { queueProcessing } from "../jobs/content.ts";
import { normalizeUrl } from "../lib/url.ts";
import { sourceMayPublishMedia } from "../media/policy.ts";

export const MAX_ITEMS = 50;

export class IngestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface ItemIn {
  title?: unknown;
  url?: unknown;
  /** Full text, for items that carry no address (pasted threat intelligence and the like). */
  body?: unknown;
  excerpt?: unknown;
  /** Stable identity for items without a URL; otherwise derived from url + title. */
  identityKey?: unknown;
  /** The item's own pictures, already hosted by the site (/uploads/…) or reachable by URL. */
  media?: unknown;
  publishedAt?: unknown;
  author?: unknown;
  raw?: { _yuanjian?: { backfill?: boolean; baseline?: boolean } } & Record<string, unknown>;
}

/** Pictures a pushed item carries: site-hosted or absolute addresses only, and never more than four. */
function reportedMedia(value: unknown, sourceId: string): MediaItem[] | undefined {
  if (!sourceMayPublishMedia(sourceId)) return undefined;
  if (!Array.isArray(value)) return undefined;
  const media = value
    .filter((m): m is Record<string, unknown> => !!m && typeof m === "object")
    .map((m) => ({
      kind: (m.kind === "video" ? "video" : "image") as MediaItem["kind"],
      url: typeof m.url === "string" ? m.url.trim() : "",
      width: typeof m.width === "number" ? m.width : null,
      height: typeof m.height === "number" ? m.height : null,
      alt: typeof m.alt === "string" ? m.alt.slice(0, 300) : null,
      poster: typeof m.poster === "string" ? m.poster.trim() : null,
    }))
    .filter((m) => m.url.startsWith("/uploads/") || /^https?:\/\//i.test(m.url));
  return media.length ? media.slice(0, 4) : undefined;
}

export async function ingestItems(body: { sourceId?: unknown; sourceName?: unknown; items?: unknown }): Promise<{ ok: true; created: number }> {
  const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : "";
  const items = Array.isArray(body.items) ? (body.items as ItemIn[]) : [];
  if (!sourceId || !items.length) throw new IngestError(400, "sourceId and items[] required");
  if (items.length > MAX_ITEMS) throw new IngestError(413, `items[] exceeds max ${MAX_ITEMS} per request`);

  const [source] = await sql<{ id: string; participation_mode: string; enabled: boolean }[]>`
    INSERT INTO sources (id, name, kind, config, tier, participation_mode, interval_minutes, enabled, health, tags)
    VALUES (${sourceId.slice(0, 120)}, ${typeof body.sourceName === "string" && body.sourceName.trim() ? body.sourceName.trim().slice(0, 200) : sourceId.slice(0, 120)},
            'external', '{}'::jsonb, 'T2', 'isolated', 1440, true, 'ok', ${["ingest:auto-created"]})
    ON CONFLICT (id) DO UPDATE SET last_ok_at = now() WHERE sources.enabled
    RETURNING id, participation_mode, enabled`;
  if (!source) throw new IngestError(409, "source paused");

  const seen = new Set<string>();
  let created = 0;
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const title = typeof it.title === "string" ? it.title.trim() : "";
    const rawUrl = typeof it.url === "string" ? it.url.trim() : "";
    const body = typeof it.body === "string" ? it.body.trim() : "";
    const excerpt = typeof it.excerpt === "string" ? it.excerpt.trim() : "";
    // An item needs a title, and either an address or a body: pasted intelligence arrives as plain text.
    if (!title) continue;
    if (!rawUrl && !body) continue;
    const url = normalizeUrl(rawUrl);
    if (url) {
      if (seen.has(url)) continue;
      seen.add(url);
    }
    const published = typeof it.publishedAt === "string" ? new Date(it.publishedAt) : null;
    const media = reportedMedia(it.media, sourceId);
    const flags = it.raw?._yuanjian ?? {};
    const explicitIdentity = typeof it.identityKey === "string" ? it.identityKey.trim() : "";
    const res = await upsertMaterial({
      sourceId: source!.id,
      // Normalize only for deduplication. Ownership needs the reported origin (including www and
      // scheme), and upsertMaterial already applies the common normalized identity rule.
      url: rawUrl,
      title,
      // Items with no address are identified by their title (or an explicit identityKey) instead.
      identityKey: url ? undefined : explicitIdentity || undefined,
      author: typeof it.author === "string" ? it.author.slice(0, 200) : null,
      publishedAt: published && Number.isFinite(published.getTime()) ? published : null,
      excerpt: excerpt || null,
      bodyText: body || null,
      // Store the supplied text as the body: there is no page to fetch when the item has no address.
      bodyStatus: body ? "ok" : undefined,
      ...(media ? { media } : {}),
      raw: it.raw ?? null,
      via: "ingest",
      backfill: flags.backfill ? "reported-backfill" : flags.baseline ? "reported-baseline" : null,
    });
    if (res.created) created += 1;
    if (res.created || res.revised || res.processingNeeded) await queueProcessing(res.articleId);
  }
  await sql`UPDATE sources SET last_fetch_at = now(), last_ok_at = now() WHERE id = ${source!.id}`;
  await sql`INSERT INTO ingest_events (client, kind, status, summary) VALUES ('ingest-items', 'items', 'ok', ${sql.json({ sourceId: source!.id, received: items.length, created })})`;
  return { ok: true, created };
}
