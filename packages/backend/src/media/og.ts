// 1200×630 share images. satori lays out text with Noto Sans SC (assets/og-fonts) and emits glyphs
// as paths, so rasterising with sharp needs no system fonts. Output is cached on disk by content.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import satori from "satori";
import sharp from "sharp";
import { config, REPO_ROOT } from "../config.ts";
import { SITE } from "@yuanjian/site";

export const OG_TEMPLATE_VERSION = "og-2026-09-29.1";
const WIDTH = 1200;
const HEIGHT = 630;
const CACHE_DIR = path.join(config.dataDir, "ogcache");

export interface OgCard {
  kicker: string;
  title: string;
  subtitle?: string | null;
  meta?: string | null;
  /** Small emphasised figure on the right (e.g. an item score). */
  badge?: { value: string; label: string } | null;
  accent?: "teal" | "hot" | "amber";
}

let fontsPromise: Promise<Array<{ name: string; data: Buffer; weight: 400 | 700; style: "normal" }>> | null = null;

function fonts() {
  fontsPromise ??= Promise.all([
    readFile(path.join(REPO_ROOT, "assets/og-fonts/noto-sans-sc-400.ttf")),
    readFile(path.join(REPO_ROOT, "assets/og-fonts/noto-sans-sc-700.ttf")),
  ]).then(([regular, bold]) => [
    { name: "Noto Sans SC", data: regular, weight: 400, style: "normal" },
    { name: "Noto Sans SC", data: bold, weight: 700, style: "normal" },
  ]);
  return fontsPromise;
}

export type Node = { type: string; props: Record<string, unknown> & { style?: Record<string, unknown>; children?: unknown } };
export const h = (type: string, style: Record<string, unknown>, children?: unknown, extra: Record<string, unknown> = {}): Node => ({ type, props: { style, children, ...extra } });

/** The site's host as shown on cards. */
export const SITE_HOST = new URL(config.siteUrl).host;

/** Width over height of an SVG: its viewBox, else its width and height. */
function aspect(svg: string): number {
  const box = /<svg[^>]*\sviewBox="([^"]+)"/.exec(svg)?.[1]?.trim().split(/[\s,]+/).map(Number);
  if (box?.length === 4 && box[2]! > 0 && box[3]! > 0) return box[2]! / box[3]!;
  const width = Number.parseFloat(/<svg[^>]*\swidth="([^"]+)"/.exec(svg)?.[1] ?? "");
  const height = Number.parseFloat(/<svg[^>]*\sheight="([^"]+)"/.exec(svg)?.[1] ?? "");
  return width > 0 && height > 0 ? width / height : 1;
}

const wordmarks = new Map<string, Promise<{ src: string; aspect: number } | null>>();

/**
 * A wordmark of the site (site/brand/<file>, e.g. wordmark-dark.svg for the dark cards) as an
 * image of the given height; null when the pack has none, and the card sets the name in type instead.
 */
export async function brandMark(file: string, height: number): Promise<Node | null> {
  let mark = wordmarks.get(file);
  if (!mark) {
    mark = readFile(path.join(REPO_ROOT, "site/brand", file), "utf8").then(
      (svg) => ({ src: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, aspect: aspect(svg) }),
      () => null,
    );
    wordmarks.set(file, mark);
  }
  const found = await mark;
  return found && h("img", { height }, undefined, { src: found.src, height, width: Math.round(height * found.aspect) });
}

/** The site name as a wordmark: bold, with the accent dot the cards use. */
export function nameMark(size: number, color: string, dot: string): Node {
  return h("div", { display: "flex", alignItems: "center" }, [
    h("div", { width: size * 0.36, height: size * 0.36, borderRadius: 999, backgroundColor: dot, marginRight: size * 0.28 }),
    h("div", { display: "flex", fontSize: size, fontWeight: 700, color, letterSpacing: 0.5 }, SITE.name),
  ]);
}

const ACCENTS = { teal: "#2ce2e8", hot: "#ff7a5f", amber: "#e2b454" } as const;

export function clamp(text: string, max: number) {
  const chars = [...text.replace(/\s+/g, " ").trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}

async function tree(card: OgCard): Promise<Node> {
  const accent = ACCENTS[card.accent ?? "teal"];
  const title = clamp(card.title, 64);
  const titleSize = [...title].length > 40 ? 50 : [...title].length > 24 ? 58 : 66;
  return h(
    "div",
    {
      width: WIDTH,
      height: HEIGHT,
      display: "flex",
      flexDirection: "column",
      padding: "64px 72px",
      fontFamily: "Noto Sans SC",
      color: "#e6eded",
      backgroundColor: "#0a1012",
      backgroundImage: "radial-gradient(circle at 88% 8%, rgba(44,226,232,0.28), rgba(10,16,18,0) 46%), radial-gradient(circle at 0% 100%, rgba(23,107,117,0.35), rgba(10,16,18,0) 50%)",
    },
    [
      h("div", { display: "flex", alignItems: "center", justifyContent: "space-between" }, [
        (await brandMark("wordmark-dark.svg", 40)) ?? nameMark(34, "#e6eded", "#2ce2e8"),
        h("div", { display: "flex", fontSize: 24, color: "#82939a" }, SITE_HOST),
      ]),
      h("div", { display: "flex", marginTop: 56, alignItems: "center" }, [
        h("div", { width: 10, height: 10, borderRadius: 999, backgroundColor: accent, marginRight: 14 }),
        h("div", { display: "flex", fontSize: 28, fontWeight: 700, color: accent, letterSpacing: 1 }, clamp(card.kicker, 30)),
      ]),
      h("div", { display: "flex", flex: 1, marginTop: 22, gap: 40 }, [
        h("div", { display: "flex", flexDirection: "column", flex: 1 }, [
          h("div", { display: "flex", fontSize: titleSize, fontWeight: 700, lineHeight: 1.25, color: "#ffffff" }, title),
          // Long titles take three lines; the summary then gets one line so nothing reaches the footer.
          card.subtitle ? h("div", { display: "flex", marginTop: 22, fontSize: 28, lineHeight: 1.5, color: "#b1bec0" }, clamp(card.subtitle, [...title].length > 40 ? 26 : [...title].length > 24 ? 50 : 78)) : null,
        ].filter(Boolean)),
        card.badge
          ? h("div", { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", width: 170, height: 170, borderRadius: 999, border: `6px solid ${accent}` }, [
              h("div", { display: "flex", fontSize: 58, fontWeight: 700, color: "#ffffff" }, card.badge.value),
              h("div", { display: "flex", fontSize: 22, color: "#82939a" }, card.badge.label),
            ])
          : null,
      ].filter(Boolean)),
      card.meta ? h("div", { display: "flex", fontSize: 24, color: "#82939a", borderTop: "1px solid rgba(230,237,237,0.12)", paddingTop: 22 }, clamp(card.meta, 70)) : null,
    ].filter(Boolean),
  );
}

/**
 * Palette PNG at full quality with dithering: the flat card and its soft glow look the same as a
 * truecolour PNG at about half the bytes (117 → 62 KB for a typical article card). Share crawlers
 * keep getting PNG.
 */
const OG_PNG = { compressionLevel: 9, palette: true, quality: 100, dither: 1, effort: 10 } as const;

const inflight = new Map<string, Promise<Buffer>>();

/**
 * PNG bytes of a share image, from the disk cache (`name`.png) when it was rendered before. Concurrent
 * requests share one render; the file is written aside and moved into place, never read half-written.
 */
export function renderPng(name: string, size: { width: number; height: number }, tree: () => Promise<Node>): Promise<Buffer> {
  let job = inflight.get(name);
  if (!job) {
    job = render(path.join(CACHE_DIR, `${name}.png`), size, tree).finally(() => inflight.delete(name));
    inflight.set(name, job);
  }
  return job;
}

async function render(file: string, size: { width: number; height: number }, tree: () => Promise<Node>): Promise<Buffer> {
  try {
    return await readFile(file);
  } catch {
    // not cached yet
  }
  const svg = await satori(await tree() as never, { ...size, fonts: await fonts() });
  const png = await sharp(Buffer.from(svg)).png(OG_PNG).toBuffer();
  await mkdir(CACHE_DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, png);
  await rename(tmp, file);
  return png;
}

export function ogEtag(card: OgCard): string {
  return createHash("sha256").update(OG_TEMPLATE_VERSION).update(JSON.stringify(card)).digest("hex").slice(0, 24);
}

/** PNG bytes for a card, from the disk cache when this exact card was rendered before. */
export async function renderOg(card: OgCard): Promise<{ png: Buffer; etag: string }> {
  const etag = ogEtag(card);
  return { png: await renderPng(etag, { width: WIDTH, height: HEIGHT }, () => tree(card)), etag };
}

const MCP_CARD_TEMPLATE_VERSION = "mcp-card-2026-10-30.4";
const MCP_CARD_WIDTH = 1200;
const MCP_CARD_HEIGHT = 280;

/** Static counterpart of the about page's source river: many strands, a selection gate, one brief. */
function mcpFlowBackground(): string {
  const lanes = [52, 87, 122, 157, 192, 227];
  const strands = lanes.flatMap((lane, group) => Array.from({ length: 9 }, (_, i) => {
    const offset = (i - 4) * 1.5;
    const start = 18 + (group * 9 + i) * 4.6;
    const bend = Math.sin((group * 9 + i) * 1.7) * 14;
    return `<path d="M -20 ${start} C 90 ${start + bend}, 132 ${start - bend}, 240 ${start} S 510 ${lane + offset}, 680 ${lane + offset} H 860"/>`;
  })).join("");
  const selected = [0, 2, 5].flatMap(group => Array.from({ length: 9 }, (_, i) => {
    const offset = (i - 4) * 1.5;
    return `<path d="M 860 ${lanes[group]! + offset} C 932 ${lanes[group]! + offset}, 982 ${128 + offset * 0.18}, 1042 ${128 + offset * 0.18} H 1108"/>`;
  })).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="280" viewBox="0 0 1200 280">
    <defs>
      <clipPath id="corners"><rect width="1200" height="280" rx="24"/></clipPath>
      <linearGradient id="strands"><stop stop-color="#638a99" stop-opacity="0.05"/><stop offset="0.13" stop-color="#638a99" stop-opacity="0.32"/><stop offset="0.52" stop-color="#6e88a2" stop-opacity="0.10"/><stop offset="1" stop-color="#607e93" stop-opacity="0.26"/></linearGradient>
      <linearGradient id="kept"><stop stop-color="#62a9bc" stop-opacity="0.32"/><stop offset="0.7" stop-color="#29949d" stop-opacity="0.62"/><stop offset="1" stop-color="#29949d" stop-opacity="0.8"/></linearGradient>
      <linearGradient id="veil"><stop stop-color="white" stop-opacity="0"/><stop offset="0.22" stop-color="white" stop-opacity="0.08"/><stop offset="0.31" stop-color="white" stop-opacity="0.65"/><stop offset="0.70" stop-color="white" stop-opacity="0.65"/><stop offset="0.85" stop-color="white" stop-opacity="0"/></linearGradient>
      <filter id="mist" x="-10%" y="-100%" width="120%" height="300%"><feGaussianBlur stdDeviation="14"/></filter>
    </defs>
    <g clip-path="url(#corners)">
      <path d="M -50 240 C 230 255, 500 200, 720 110 S 1050 52, 1250 94" fill="none" stroke="#b0e2e6" stroke-width="48" opacity="0.24" filter="url(#mist)"/>
      <path d="M -30 65 C 240 20, 540 55, 750 165 S 1050 230, 1250 150" fill="none" stroke="#d1ccef" stroke-width="38" opacity="0.20" filter="url(#mist)"/>
      <g fill="none" stroke="url(#strands)" stroke-width="0.9">${strands}</g>
      <g fill="none" stroke="#72949f" stroke-width="1" opacity="0.25"><path d="M860 20V41 M860 64V111 M860 134V216 M860 239V260"/><path d="M856 41h8 M856 64h8 M856 111h8 M856 134h8 M856 216h8 M856 239h8"/></g>
      <g fill="none" stroke="url(#kept)" stroke-width="1">${selected}</g>
      <rect x="1108" y="102" width="36" height="52" rx="7" fill="white" fill-opacity="0.62" stroke="#488c97" stroke-opacity="0.40"/>
      <path d="M1117 114h9 M1117 124h18" stroke="#227e8a" stroke-opacity="0.65" stroke-width="2.2"/>
      <path d="M1117 133h7 m4 0h7 M1117 140h7 m4 0h7 M1117 147h7 m4 0h7" stroke="#6c949d" stroke-opacity="0.40"/>
      <rect width="1200" height="280" fill="url(#veil)"/>
    </g>
  </svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

/** Compact horizontal card for MCP clients; the normal OG share card remains 1200x630. */
async function mcpTree(card: OgCard): Promise<Node> {
  const accent = { teal: "#007f82", hot: "#bb4942", amber: "#966722" }[card.accent ?? "teal"];
  const title = clamp(card.title, 44);
  const subtitle = card.subtitle ? clamp(card.subtitle, 48) : null;
  return h("div", {
    width: MCP_CARD_WIDTH,
    height: MCP_CARD_HEIGHT,
    display: "flex",
    alignItems: "stretch",
    padding: "26px 38px",
    gap: 28,
    borderRadius: 24,
    overflow: "hidden",
    border: "1px solid #d8e6ed",
    backgroundColor: "#f2f7fb",
    backgroundImage: "linear-gradient(118deg, #e7f8f6 0%, #f7f9fe 43%, #f1edfb 72%, #e5f4f7 100%)",
    fontFamily: "Noto Sans SC",
    color: "#172128",
  }, [
    h("img", { position: "absolute", top: 0, left: 0, width: MCP_CARD_WIDTH, height: MCP_CARD_HEIGHT }, undefined, { src: mcpFlowBackground(), width: MCP_CARD_WIDTH, height: MCP_CARD_HEIGHT }),
    h("div", { position: "relative", width: 164, display: "flex", flexDirection: "column", justifyContent: "space-between", paddingRight: 24, borderRight: "1px solid rgba(181,204,212,0.45)" }, [
      nameMark(30, "#172128", accent),
      h("div", { display: "flex", alignItems: "center", color: accent, fontSize: 17, fontWeight: 700 }, [
        h("div", { width: 8, height: 8, borderRadius: 999, backgroundColor: accent, marginRight: 9 }),
        clamp(card.kicker, 12),
      ]),
    ]),
    h("div", { position: "relative", display: "flex", flexDirection: "column", justifyContent: "center", flex: 1 }, [
      h("div", { display: "flex", fontSize: 34, fontWeight: 700, lineHeight: 1.18, color: "#172128" }, title),
      subtitle ? h("div", { display: "flex", marginTop: 8, fontSize: 18, lineHeight: 1.3, color: "#52636d" }, subtitle) : null,
      card.meta ? h("div", { display: "flex", marginTop: 10, paddingTop: 8, borderTop: "1px solid #e0e6e9", fontSize: 14, color: "#697983" }, clamp(card.meta, 48)) : null,
    ].filter(Boolean)),
    h("div", { position: "relative", width: 143, display: "flex", flexDirection: "column", justifyContent: "flex-end", alignItems: "flex-end", fontSize: 14, color: "#647982" }, [
      "MCP · 公开情报",
      h("div", { display: "flex", marginTop: 8, color: accent, fontWeight: 700 }, "元见情报"),
    ]),
  ]);
}
export function mcpOgEtag(card: OgCard): string {
  return createHash("sha256").update(MCP_CARD_TEMPLATE_VERSION).update(JSON.stringify(card)).digest("hex").slice(0, 24);
}

export async function renderMcpOg(card: OgCard): Promise<{ png: Buffer; etag: string }> {
  const etag = mcpOgEtag(card);
  return { png: await renderPng(`mcp-${etag}`, { width: MCP_CARD_WIDTH, height: MCP_CARD_HEIGHT }, () => mcpTree(card)), etag };
}
