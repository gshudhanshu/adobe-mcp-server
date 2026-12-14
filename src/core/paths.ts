import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Root folder shared with the Adobe apps. In-app panels compute the same path:
 *   Windows: %USERPROFILE%\.adobe-mcp
 *     (not %APPDATA%: packaged apps such as Claude Desktop get a private,
 *      redirected copy of AppData that After Effects cannot see)
 *   macOS:   ~/Library/Application Support/adobe-mcp
 */
export function bridgeRoot(): string {
  if (process.env.ADOBE_MCP_HOME) return process.env.ADOBE_MCP_HOME;
  if (process.platform === "win32") {
    return path.join(process.env.USERPROFILE ?? os.homedir(), ".adobe-mcp");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "adobe-mcp");
  }
  return path.join(os.homedir(), ".adobe-mcp");
}

export interface AppDirs {
  root: string;
  jobs: string;
  results: string;
  previews: string;
  heartbeat: string;
}

/** Per-app working folders, created on demand. */
export function appDirs(app: string): AppDirs {
  const root = path.join(bridgeRoot(), app);
  const dirs: AppDirs = {
    root,
    jobs: path.join(root, "jobs"),
    results: path.join(root, "results"),
    previews: path.join(root, "previews"),
    heartbeat: path.join(root, "panel.json"),
  };
  for (const d of [dirs.jobs, dirs.results, dirs.previews]) fs.mkdirSync(d, { recursive: true });
  return dirs;
}

/** Forward slashes are safe in ExtendScript on both platforms. */
export function jsxPath(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Encode a JS value as an ExtendScript literal (JSON plus line-separator escapes). */
export function jsxLiteral(value: unknown): string {
  return (JSON.stringify(value ?? null) ?? "null").replace(/[\u2028\u2029]/g, (c) => (c === "\u2028" ? "\\u2028" : "\\u2029"));
}
