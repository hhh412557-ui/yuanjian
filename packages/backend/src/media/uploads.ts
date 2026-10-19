// Pictures the site hosts itself. A pushed item (a fed board's report and its screenshot) arrives as
// bytes with no address of its own, so the store keeps the file and hands back the path the item
// carries: /uploads/media/<name>. The name is the SHA-256 prefix of the stored bytes, so the same
// picture always lands at the same address and a name's content never changes (static.ts serves it
// immutable, and the image proxy is deliberately not involved — it refuses private addresses).
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { config } from "../config.ts";

/** The address prefix an item carries; static.ts serves it straight from the data volume. */
export const HOSTED_MEDIA_PREFIX = "/uploads/media/";

/** Width a card shows, and the webp quality: a 3840×2000 screenshot lands around 45 KB. */
const MAX_WIDTH = 720;
const WEBP_QUALITY = 78;
/** A single pushed picture may not exceed this before decoding it. */
export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;

export interface StoredMedia {
  url: string;
  width: number | null;
  height: number | null;
}

function dir(): string {
  return path.join(config.dataDir, "media");
}

export function hostedMediaFile(name: string): string {
  return path.join(dir(), name);
}

/**
 * Re-encodes an uploaded picture as a bounded webp and stores it content-addressed. Returns the address
 * the item carries (HOSTED_MEDIA_PREFIX + name) and the stored pixel size. Throws on undecodable bytes.
 */
export async function storeMedia(bytes: Buffer): Promise<StoredMedia> {
  if (!bytes.length) throw new Error("empty picture");
  if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`picture exceeds ${MAX_UPLOAD_BYTES} bytes`);
  const image = sharp(bytes, { failOn: "none" }).rotate();
  const { data: body, info } = await image
    .resize({ width: MAX_WIDTH, withoutEnlargement: true })
    .webp({ quality: WEBP_QUALITY, effort: 4 })
    .toBuffer({ resolveWithObject: true });
  const name = `${createHash("sha256").update(body).digest("hex").slice(0, 16)}.webp`;
  const file = hostedMediaFile(name);
  await mkdir(dir(), { recursive: true });
  // Write then rename: a reader never sees a half-written file.
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, body);
  await rename(tmp, file);
  return { url: `${HOSTED_MEDIA_PREFIX}${name}`, width: info.width, height: info.height };
}

/** A data: URL an upload may carry instead of a file (the same picture, inlined). */
export function decodeDataUrl(value: string): Buffer | null {
  const m = /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(value.trim());
  if (!m) return null;
  const bytes = Buffer.from(m[1]!.replace(/\s+/g, ""), "base64");
  return bytes.length ? bytes : null;
}
