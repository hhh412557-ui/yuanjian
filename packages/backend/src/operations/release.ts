// Build identity: which commit this process was actually built from.
//
// The image is built on a machine that may have no `.git` at all (the deploy tarball excludes it), so the
// commit cannot be discovered at runtime. It is stamped into /app/BUILD_INFO.json while the image is built
// (Dockerfile build args) and read once per process here. YUANJIAN_RELEASE stays as a manual label that can
// rename a release without touching the commit, which keeps "/api/health" honest even when someone renames.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

type BuildInfo = {
  version?: string;
  commit?: string;
  branch?: string;
  builtAt?: string;
  dirty?: boolean;
};

export type ReleaseInfo = {
  /** Human-facing label: `YUANJIAN_RELEASE`, else `<version>+<commitShort>`, else `dev`. */
  release: string;
  /** Full commit sha, or `unknown` when the image was built without one. */
  commit: string;
  commitShort: string;
  branch: string;
  builtAt: string;
  dirty: boolean;
  /** Where the identity came from. `unknown` means the image carries no stamp: fix the build, not the label. */
  source: "build-info" | "env" | "unknown";
};

const UNKNOWN = "unknown";

function readBuildInfo(): BuildInfo | null {
  const candidates = [
    process.env.YUANJIAN_BUILD_INFO,
    resolve(process.cwd(), "BUILD_INFO.json"),
    fileURLToPath(new URL("../../../../BUILD_INFO.json", import.meta.url)),
  ].filter((path): path is string => Boolean(path));
  for (const path of candidates) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (parsed && typeof parsed === "object") return parsed as BuildInfo;
    } catch {
      // Missing or malformed: try the next candidate, then fall back to the env var alone.
    }
  }
  return null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

const info = readBuildInfo();
const commit = text(info?.commit) || text(process.env.YUANJIAN_COMMIT);
const commitShort = commit ? commit.slice(0, 7) : UNKNOWN;
const version = text(info?.version);
const envRelease = text(process.env.YUANJIAN_RELEASE);

export const RELEASE: ReleaseInfo = {
  release: envRelease || (version && commit ? `${version}+${commitShort}` : commit ? commitShort : "dev"),
  commit: commit || UNKNOWN,
  commitShort,
  branch: text(info?.branch) || UNKNOWN,
  builtAt: text(info?.builtAt) || UNKNOWN,
  dirty: info?.dirty === true,
  source: info ? "build-info" : envRelease ? "env" : "unknown",
};

/** One line for logs and the admin runs view: `v4.0.0+e558cb0 (feat/x, built 2026-10-22T07:00:00Z)` */
export function releaseLine(): string {
  const parts = [RELEASE.release, `(${RELEASE.branch}, built ${RELEASE.builtAt})`];
  if (RELEASE.dirty) parts.push("[dirty]");
  return parts.join(" ");
}
