// One picture from the cited article; never borrow an image from a neighbouring story or a web search.
import net from "node:net";
import { stat } from "node:fs/promises";
import { sql } from "../db.ts";
import { config } from "../config.ts";
import { articleImages } from "../content/article-images.ts";
import type { MediaItem } from "../content/materials.ts";
import { isNonArticleImage } from "../lib/image-url.ts";
import { proxiedImage } from "../media/imgproxy.ts";
import { hostedMediaUrl, sourceMayPublishMedia } from "../media/policy.ts";
import { hostedMediaFile } from "../media/uploads.ts";
import { imageIsPrepared } from "../media/images.ts";
import { enqueue, QUEUES } from "../jobs/queue.ts";
import { storyReportCondition } from "./scope.ts";

export const MCP_IMAGE_LIMIT = 3;
export interface McpSourceImage {
  url: string;
  originalUrl: string;
  sourceUrl: string;
  alt: string;
  width?: number;
  height?: number;
}
export type McpImages = ReadonlyMap<string, McpSourceImage>;
export interface McpImageItem { id: string; title: string; original: string | null }
interface ImageRow { id: string; url: string; source_id: string; media: MediaItem[] | null; body_html: string | null; post_media: MediaItem[] | null }

// Known presentation chrome is not news evidence. Unknown URLs are fetched only by the guarded proxy.
const CHROME = /(?:^|[\/_.\-\s])(?:logo\w*|favicon\w*|avatar\w*|icon\w*|spacer|pixel|tracking|placeholder|banner-ad|ads?|advert\w*|qrcode|qr-code|subscribe|newsletter)(?:[\/_.\-\s]|$)|二维码|扫码关注|广告位|网站标志/i;
const INFORMATION = /价格|走势|趋势|图表|产品|现场|chart|price|benchmark|product/i;

export function sourcePicture(media: readonly MediaItem[], item: McpImageItem, used: ReadonlySet<string>): McpSourceImage | null {
  if (!item.original) return null;
  const ordered = [...media].sort((a, b) => Number(INFORMATION.test(b?.alt ?? "")) - Number(INFORMATION.test(a?.alt ?? "")));
  for (const picture of ordered) {
    if (!picture || picture.kind !== "image" || typeof picture.url !== "string") continue;
    let originalUrl: string;
    let hosted: string | null;
    try {
      hosted = hostedMediaUrl(picture.url, config.siteUrl);
      const url = new URL(hosted ?? picture.url, hosted ? config.siteUrl : item.original);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) continue;
      if (hosted && !/^\/uploads\/media\/[a-zA-Z0-9_-]+\.(?:webp|png|jpe?g|gif|avif)$/.test(url.pathname)) continue;
      const host = url.hostname.replace(/^\[|\]$/g, "");
      if (!hosted && (net.isIP(host) || !host.includes(".") || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host))) continue;
      if (/^\/og\//.test(url.pathname) || CHROME.test(`${decodeURIComponent(url.pathname)} ${picture.alt ?? ""}`)) continue;
      url.hash = "";
      originalUrl = url.href;
    } catch {
      continue;
    }
    if (used.has(originalUrl) || isNonArticleImage(originalUrl)) continue;
    const width = Number(picture.width) || 0;
    const height = Number(picture.height) || 0;
    if ((width > 0 && width < 240) || (height > 0 && height < 120)) continue;
    const url = hosted ? new URL(hosted, config.siteUrl).href : proxiedImage(originalUrl, "thumb", true);
    if (!url) continue;
    return {
      url: url.replace(/\(/g, "%28").replace(/\)/g, "%29"), originalUrl, sourceUrl: item.original, alt: `${item.title}（原文配图）`,
      ...(width > 0 ? { width } : {}), ...(height > 0 ? { height } : {}),
    };
  }
  return null;
}

/** Already authorized result IDs only. A query never crawls pages or calls a model to find pictures. */
export async function mcpImageCandidates(items: readonly McpImageItem[]): Promise<Map<string, McpSourceImage>> {
  const images = new Map<string, McpSourceImage>();
  const ids = [...new Set(items.filter((item) => item.original).map((item) => item.id))];
  if (!ids.length) return images;
  const rows = await sql<ImageRow[]>`
    SELECT p.article_id AS id, p.url, p.source_id, a.media, left(a.body_html, 120000) AS body_html,
      a.x_post->'media' AS post_media
    FROM publications p JOIN articles a ON a.id = p.article_id JOIN sources s ON s.id = p.source_id
    WHERE p.article_id = ANY(${ids}) AND ${storyReportCondition(new Date())}`;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const used = new Set<string>();
  for (const item of items) {
    const row = byId.get(item.id);
    if (!row || row.url !== item.original || !sourceMayPublishMedia(row.source_id, "mcp")) continue;
    const own = [...(Array.isArray(row.media) ? row.media : []), ...(Array.isArray(row.post_media) ? row.post_media : [])];
    const picture = sourcePicture(own, item, used)
      ?? (row.body_html ? sourcePicture(articleImages(row.body_html, row.url), item, used) : null);
    if (!picture) continue;
    images.set(item.id, picture);
    used.add(picture.originalUrl);
  }
  return images;
}

/** Ready pictures only: upstream timeouts never delay a text answer or turn into broken image links. */
export async function loadMcpImages(items: readonly McpImageItem[], enabled = true): Promise<Map<string, McpSourceImage>> {
  const images = new Map<string, McpSourceImage>();
  if (!enabled) return images;
  let scheduled = 0;
  for (const [id, image] of await mcpImageCandidates(items)) {
    const hosted = hostedMediaUrl(image.originalUrl, config.siteUrl);
    const ready = hosted
      ? await stat(hostedMediaFile(hosted.split("/").pop()!)).then((info) => info.isFile() && info.size > 0, () => false)
      : await imageIsPrepared(image.originalUrl, "thumb");
    if (ready) {
      images.set(id, image);
      if (images.size >= MCP_IMAGE_LIMIT) break;
    } else if (scheduled < 6) {
      scheduled += 1;
      try {
        await enqueue(QUEUES.prepareMedia, { articleId: id }, { singletonKey: `media:${id}`, singletonSeconds: 3600 });
      } catch {
        console.warn(JSON.stringify({ level: "warn", msg: "MCP image preparation unavailable", articleId: id }));
      }
    }
  }
  return images;
}
