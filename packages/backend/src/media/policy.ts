/**
 * Current media policy: only the threat-intelligence intake is allowed to publish article pictures.
 * Other sources may still carry upstream media internally, but the public read layer must not render it
 * until their own source and licensing path is approved.
 */
export const THREAT_INTEL_SOURCE_ID = "ext-threat-intel";

export function sourceMayPublishMedia(sourceId: string | null | undefined): boolean {
  return sourceId === THREAT_INTEL_SOURCE_ID;
}

/** Site-hosted uploads bypass the external image proxy and are served by the API static route. */
export function hostedMediaUrl(url: string | null | undefined, siteUrl?: string): string | null {
  if (!url) return null;
  if (url.startsWith("/uploads/")) return url;
  if (siteUrl && url.startsWith(`${siteUrl}/uploads/`)) return url.slice(siteUrl.length);
  return null;
}
