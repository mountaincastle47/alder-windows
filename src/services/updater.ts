import { fetchJson } from "./http";
import pkg from "../../package.json";

export const CURRENT_VERSION: string = pkg.version;
const RELEASES_LATEST_URL =
  "https://api.github.com/repos/mountaincastle47/alder-windows/releases/latest";

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  downloadUrl?: string;
}

export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export async function checkForUpdate(): Promise<UpdateCheckResult> {
  const json = await fetchJson<any>(RELEASES_LATEST_URL, {
    headers: { Accept: "application/vnd.github+json" },
    timeoutMs: 6000,
  });
  const tag = String(json?.tag_name || CURRENT_VERSION);
  const latestVersion = tag.replace(/^v/i, "");
  const releaseUrl =
    String(json?.html_url || "") ||
    "https://github.com/mountaincastle47/alder-windows/releases/latest";
  const exeAsset = Array.isArray(json?.assets)
    ? json.assets.find((a: any) => typeof a?.name === "string" && a.name.endsWith(".exe"))
    : undefined;
  return {
    hasUpdate: compareSemver(latestVersion, CURRENT_VERSION) > 0,
    currentVersion: CURRENT_VERSION,
    latestVersion,
    releaseUrl,
    downloadUrl: exeAsset?.browser_download_url,
  };
}
