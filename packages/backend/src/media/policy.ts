/**
 * Web pages publish pictures only from the threat-intelligence intake. MCP may show one original
 * picture for a public article, with its source link; publication/mcp-images bounds the whole reply
 * to three pictures. This does not grant full-text publication or change website media policy.
 */
export const THREAT_INTEL_SOURCE_ID = "ext-threat-intel";

export function sourceMayPublishMedia(sourceId: string | null | undefined, surface: "web" | "mcp" = "web"): boolean {
  return surface === "mcp" ? !!sourceId : sourceId === THREAT_INTEL_SOURCE_ID;
}

/** Site-hosted uploads bypass the external image proxy and are served by the API static route. */
export function hostedMediaUrl(url: string | null | undefined, siteUrl?: string): string | null {
  if (!url) return null;
  if (url.startsWith("/uploads/")) return url;
  if (siteUrl && url.startsWith(`${siteUrl}/uploads/`)) return url.slice(siteUrl.length);
  return null;
}
