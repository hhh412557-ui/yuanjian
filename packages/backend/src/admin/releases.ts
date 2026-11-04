import { readFileSync } from "node:fs";
import path from "node:path";
import type { AdminReleaseEntry, AdminReleases } from "@yuanjian/contracts/admin";
import { REPO_ROOT } from "../config.ts";
import { RELEASE } from "../operations/release.ts";

let entries: AdminReleaseEntry[] | undefined;

/** These are dated release records, not probes of other deployments. */
export function releasesOverview(): AdminReleases {
  entries ??= JSON.parse(readFileSync(path.join(REPO_ROOT, "site/admin-releases.json"), "utf8")) as AdminReleaseEntry[];
  return { runtime: RELEASE, entries };
}
