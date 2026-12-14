// Optional status panel for Illustrator: a CEP extension (Window > Extensions > Adobe MCP).
// Illustrator has no third-party UXP panels yet, so CEP is the only way to dock one.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const AI_PANEL_ID = "io.github.gshudhanshu.adobemcp.illustrator";
/** CEP runtimes Illustrator 2019 to 2026 use (CSXS.9 to CSXS.12), plus the next one. */
const CSXS_VERSIONS = [9, 10, 11, 12, 13];

export function panelSource(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const d of [path.join(here, "..", "plugins", "illustrator"), path.join(here, "..", "..", "..", "plugins", "illustrator")]) {
    if (fs.existsSync(path.join(d, "CSXS", "manifest.xml"))) return d;
  }
  throw new Error("The Illustrator panel files are missing from this package.");
}

/** Adobe's per-user CEP extensions folder. */
export function cepRoot(): string {
  return process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Application Support", "Adobe", "CEP", "extensions")
    : path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Adobe", "CEP", "extensions");
}

export function panelFolder(): string {
  return path.join(cepRoot(), AI_PANEL_ID);
}

export function panelInstalled(): boolean {
  return fs.existsSync(path.join(panelFolder(), "CSXS", "manifest.xml"));
}

/**
 * CEP loads only signed extensions unless PlayerDebugMode is 1 for its runtime version.
 * This is a per-user setting (HKCU on Windows, a user defaults domain on macOS).
 */
function allowUnsigned(): { set: string[]; failed: string[] } {
  const set: string[] = [], failed: string[] = [];
  for (const v of CSXS_VERSIONS) {
    try {
      if (process.platform === "win32") {
        execFileSync("reg", ["add", `HKCU\\Software\\Adobe\\CSXS.${v}`, "/v", "PlayerDebugMode", "/t", "REG_SZ", "/d", "1", "/f"], { stdio: "ignore", windowsHide: true });
        set.push(`HKCU\\Software\\Adobe\\CSXS.${v}`);
      } else if (process.platform === "darwin") {
        execFileSync("defaults", ["write", `com.adobe.CSXS.${v}`, "PlayerDebugMode", "1"], { stdio: "ignore" });
        set.push(`com.adobe.CSXS.${v}`);
      }
    } catch { failed.push(String(v)); }
  }
  return { set, failed };
}

export interface PanelInstall { folder: string; unsigned: { set: string[]; failed: string[] } }

export function installIllustratorPanel(): PanelInstall {
  const src = panelSource();
  const dest = panelFolder();
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
  return { folder: dest, unsigned: allowUnsigned() };
}

export function uninstallIllustratorPanel(): string[] {
  const dest = panelFolder();
  if (!fs.existsSync(dest)) return [];
  fs.rmSync(dest, { recursive: true, force: true });
  return [dest];
}
