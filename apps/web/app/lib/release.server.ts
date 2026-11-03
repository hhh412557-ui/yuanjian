// The same build identity the api reports.
//
// SSR stamps it into <meta name="yuanjian-release">, and the client's render recovery compares that value
// with /api/health before reloading. Both sides must therefore resolve the label the same way — the api's
// half lives in packages/backend/src/operations/release.ts, and neither side may read a bare env var.
import { readFileSync } from "node:fs";
import path from "node:path";

type BuildInfo = { version?: string; commit?: string };

function readBuildInfo(file: string | undefined): BuildInfo | null {
  if (!file) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as BuildInfo) : null;
  } catch {
    return null;
  }
}

/** `<version>+<commitShort>`, the manual YUANJIAN_RELEASE label, or null when the image carries no stamp. */
export function releaseLabel(): string | null {
  const env = (process.env.YUANJIAN_RELEASE ?? "").trim();
  if (env) return env;
  const info = readBuildInfo(process.env.YUANJIAN_BUILD_INFO) ?? readBuildInfo(path.join(process.cwd(), "BUILD_INFO.json"));
  const commit = typeof info?.commit === "string" ? info.commit.trim() : "";
  if (!commit) return null;
  const version = typeof info?.version === "string" ? info.version.trim() : "";
  return version ? `${version}+${commit.slice(0, 7)}` : commit.slice(0, 7);
}
