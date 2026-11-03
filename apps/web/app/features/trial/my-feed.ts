import type { TrialDemoItem } from "@yuanjian/contracts/trial-profile";
import { ALL_TRIAL_THEME_IDS } from "./data.ts";

export interface VerifiedMyFeed {
  status: "ready";
  themes: string[];
  items: TrialDemoItem[];
  covered: string[];
  missing: string[];
}

export type MyFeedLoadResult = VerifiedMyFeed | { status: "unbound" } | { status: "unavailable" };

const ALLOWED_THEMES = new Set(ALL_TRIAL_THEME_IDS);

function profileThemes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((theme): theme is string => typeof theme === "string" && ALLOWED_THEMES.has(theme)))];
}

/** Verify the browser-bound profile before requesting any personalized content. */
export async function loadVerifiedMyFeed(fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<MyFeedLoadResult> {
  let profileResponse: Response;
  try {
    profileResponse = await fetcher("/api/site/mcp-profile", {
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
  } catch {
    return { status: "unavailable" };
  }

  if (profileResponse.status === 401 || profileResponse.status === 404) return { status: "unbound" };
  if (!profileResponse.ok) return { status: "unavailable" };

  let themes: string[];
  try {
    const profile = await profileResponse.json() as { themes?: unknown };
    themes = profileThemes(profile.themes);
  } catch {
    return { status: "unavailable" };
  }
  if (!themes.length) return { status: "unbound" };

  try {
    const query = encodeURIComponent(themes.join(","));
    const response = await fetcher(`/api/site/trial-demo?themes=${query}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (!response.ok) return { status: "unavailable" };
    const data = await response.json() as { items?: unknown; covered?: unknown; missing?: unknown };
    return {
      status: "ready",
      themes,
      items: Array.isArray(data.items) ? data.items as TrialDemoItem[] : [],
      covered: Array.isArray(data.covered) ? data.covered.filter((id): id is string => typeof id === "string") : [],
      missing: Array.isArray(data.missing) ? data.missing.filter((id): id is string => typeof id === "string") : [],
    };
  } catch {
    return { status: "unavailable" };
  }
}
