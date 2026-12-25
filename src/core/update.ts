import * as fs from "node:fs";
import * as path from "node:path";
import { bridgeRoot } from "./paths.js";

/** The latest release on npm, which is what `npx -y adobe-mcp-server@latest` installs. */
const SOURCE = "https://registry.npmjs.org/adobe-mcp-server/latest";
const CHECK_EVERY_MS = 12 * 3_600_000;

export interface UpdateInfo {
  current: string;
  latest: string | null;
  available: boolean;
  checkedAt: string | null;
  /** How to update, in one line. */
  howTo: string;
}

/** How to update depends on how this server was started: only npx fetches a new version by itself. */
export function howToUpdate(script = process.argv[1] ?? ""): string {
  let file = script;
  try { file = fs.realpathSync(script); } catch { /* keep as given */ }
  const after = "then in After Effects click \"Reload panel\" in the Adobe MCP panel. To refresh every app's plugin at once, run `npx -y adobe-mcp-server@latest install` (as administrator for the docked After Effects panel).";
  const m = /^(.*)[\\/]node_modules[\\/]adobe-mcp-server[\\/]/.exec(file);
  if (m && /[\\/]_npx[\\/]/.test(file)) {
    return `Restart your AI app (with \`adobe-mcp-server@latest\` in its config, npx fetches the new version on start), ${after}`;
  }
  if (m) {
    const root = m[1]!;
    const local = fs.existsSync(path.join(root, "package.json"));
    return `Your AI app runs a fixed copy in ${root}, so restarting alone does not update it. Run \`npm install ${local ? `--prefix "${root}"` : "-g"} adobe-mcp-server@latest\`, restart your AI app, ${after}`;
  }
  return `Your AI app runs a source checkout (${file}). Pull the new version, run \`npm install\` and \`npm run build\`, restart your AI app, ${after}`;
}

/** a > b for dotted numeric versions ("0.10.0" > "0.9.3"). */
export function isNewer(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

function cacheFile() {
  return path.join(bridgeRoot(), "update.json");
}

function readCache(): { latest?: string; checkedAt?: string } {
  try {
    return JSON.parse(fs.readFileSync(cacheFile(), "utf8"));
  } catch {
    return {};
  }
}

/**
 * Check npm for a newer version (at most every 12 h unless forced) and write
 * the answer to <bridge>/update.json, where the in-app panels read it.
 * Set ADOBE_MCP_NO_UPDATE_CHECK=1 to disable the network request.
 */
export async function checkForUpdate(current: string, force = false): Promise<UpdateInfo> {
  const cache = readCache();
  let latest = cache.latest ?? null;
  let checkedAt = cache.checkedAt ?? null;
  const stale = !checkedAt || Date.now() - Date.parse(checkedAt) > CHECK_EVERY_MS;
  if ((force || stale) && process.env.ADOBE_MCP_NO_UPDATE_CHECK !== "1") {
    try {
      const res = await fetch(SOURCE, { signal: AbortSignal.timeout(5_000), headers: { "User-Agent": "adobe-mcp-server" } });
      if (res.ok) {
        latest = String(((await res.json()) as { version?: string }).version ?? latest);
        checkedAt = new Date().toISOString();
      }
    } catch {
      /* offline: keep the cached answer */
    }
  }
  const info: UpdateInfo = {
    current,
    latest,
    available: !!latest && current !== "dev" && isNewer(latest, current),
    checkedAt,
    howTo: howToUpdate(),
  };
  try {
    fs.mkdirSync(bridgeRoot(), { recursive: true });
    fs.writeFileSync(cacheFile(), JSON.stringify(info, null, 1));
  } catch {
    /* read-only home: ignore */
  }
  return info;
}
