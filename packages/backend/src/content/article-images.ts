// Pictures belonging to an article, read from its supplied HTML rather than searched for by topic.
import { parseHTML } from "linkedom";
import type { MediaItem } from "./materials.ts";

export function articleImages(html: string, base: string): Array<MediaItem & { kind: "image"; width: number | null; height: number | null }> {
  const { document } = parseHTML(`<html><body>${html}</body></html>`);
  const images: Array<MediaItem & { kind: "image"; width: number | null; height: number | null }> = [];
  const seen = new Set<string>();
  for (const element of document.querySelectorAll("img")) {
    const src = element.getAttribute("data-src") || element.getAttribute("data-original") || element.getAttribute("src");
    if (!src) continue;
    try {
      const url = new URL(src, base);
      if (!/^https?:$/.test(url.protocol) || seen.has(url.href)) continue;
      seen.add(url.href);
      const dimension = (name: string) => {
        const value = Number(element.getAttribute(name));
        return Number.isFinite(value) && value > 0 ? value : null;
      };
      images.push({ kind: "image", url: url.href, width: dimension("width"), height: dimension("height"), alt: element.getAttribute("alt") });
      if (images.length >= 12) break;
    } catch {
      // A malformed source picture must not discard the article.
    }
  }
  return images;
}
