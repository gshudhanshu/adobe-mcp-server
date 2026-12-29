// Installing CEP extensions: folders in Adobe's per-user extensions folder.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

/** CEP runtimes the Adobe apps of 2019 to 2027 use (CSXS.9 to CSXS.12), plus the next one. */
const CSXS_VERSIONS = [9, 10, 11, 12, 13];

/** The extension's files in this package (plugins/<name>). */
export function cepSource(name: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const up of [[".."], ["..", ".."], ["..", "..", ".."]]) {
    const d = path.join(here, ...up, "plugins", name);
    if (fs.existsSync(path.join(d, "CSXS", "manifest.xml"))) return d;
  }
  throw new Error(`The ${name} extension files are missing from this package.`);
}

/** Adobe's per-user CEP extensions folder. */
export function cepRoot(): string {
  return process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Application Support", "Adobe", "CEP", "extensions")
    : path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Adobe", "CEP", "extensions");
}

export const cepFolder = (id: string) => path.join(cepRoot(), id);
export const cepInstalled = (id: string) => fs.existsSync(path.join(cepFolder(id), "CSXS", "manifest.xml"));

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

export interface CepInstall { folder: string; unsigned: { set: string[]; failed: string[] } }

export function installCep(id: string, name: string): CepInstall {
  const src = cepSource(name), dest = cepFolder(id);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
  return { folder: dest, unsigned: allowUnsigned() };
}

export function uninstallCep(id: string): string[] {
  const dest = cepFolder(id);
  if (!fs.existsSync(dest)) return [];
  fs.rmSync(dest, { recursive: true, force: true });
  return [dest];
}
