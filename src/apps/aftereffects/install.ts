import * as fs from "node:fs";
import * as path from "node:path";
import PANEL from "./panel/AdobeMCP.jsx";
import BACKGROUND from "./panel/AdobeMCP-background.jsx";
import { bridgeRoot } from "../../core/paths.js";

declare const __VERSION__: string;

/** All "ScriptUI Panels" folders of installed After Effects versions. */
export function panelFolders(): string[] {
  const out: string[] = [];
  const bases =
    process.platform === "win32"
      ? [path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Adobe")]
      : process.platform === "darwin"
        ? ["/Applications"]
        : [];
  for (const base of bases) {
    if (!fs.existsSync(base)) continue;
    for (const d of fs.readdirSync(base)) {
      if (!/^Adobe After Effects/i.test(d)) continue;
      const scripts =
        process.platform === "win32"
          ? path.join(base, d, "Support Files", "Scripts", "ScriptUI Panels")
          : path.join(base, d, "Scripts", "ScriptUI Panels");
      if (fs.existsSync(path.dirname(scripts))) out.push(scripts);
    }
  }
  return out;
}

export function panelSource(): string {
  return PANEL.replace("__VERSION__", typeof __VERSION__ === "string" ? __VERSION__ : "dev");
}

export function backgroundSource(): string {
  return BACKGROUND.replace("__VERSION__", typeof __VERSION__ === "string" ? __VERSION__ : "dev");
}

/** The background runner goes into "Scripts/Startup", next to "ScriptUI Panels". */
export function startupFolder(panelFolder: string): string {
  return path.join(path.dirname(panelFolder), "Startup");
}
export const BACKGROUND_FILE = "AdobeMCP-background.jsx";

/** A copy anyone can run once (File > Scripts > Run Script File) to start it without restarting AE. */
export function userBackgroundPath(): string {
  return path.join(bridgeRoot(), BACKGROUND_FILE);
}

/** Installed in at least one After Effects. */
export function backgroundInstalled(): boolean {
  return panelFolders().some((f) => fs.existsSync(path.join(startupFolder(f), BACKGROUND_FILE)));
}

export interface InstallResult {
  installed: string[];
  failed: { folder: string; error: string }[];
}

/** A copy outside Program Files that needs no admin rights (run via File > Scripts > Run Script File). */
export function userPanelPath(): string {
  return path.join(bridgeRoot(), "AdobeMCP.jsx");
}

/** Copies of the panel and the background runner outside Program Files, kept current at every start. */
export function writeUserPanel(): string {
  const p = userPanelPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, "\uFEFF" + panelSource(), "utf8");
  fs.writeFileSync(userBackgroundPath(), "\uFEFF" + backgroundSource(), "utf8");
  return p;
}

/** Copy the panel into every installed After Effects. */
export function installPanel(): InstallResult {
  const res: InstallResult = { installed: [], failed: [] };
  try { writeUserPanel(); } catch { /* best effort */ }
  for (const folder of panelFolders()) {
    try {
      fs.mkdirSync(folder, { recursive: true });
      const target = path.join(folder, "AdobeMCP.jsx");
      fs.writeFileSync(target, "\uFEFF" + panelSource(), "utf8");
      res.installed.push(target);
      // The background runner: loads with After Effects, so commands never need AE in front.
      const startup = startupFolder(folder);
      fs.mkdirSync(startup, { recursive: true });
      const bg = path.join(startup, BACKGROUND_FILE);
      fs.writeFileSync(bg, "\uFEFF" + backgroundSource(), "utf8");
      res.installed.push(bg);
    } catch (e) {
      res.failed.push({ folder, error: (e as Error).message });
    }
  }
  return res;
}

/** Remove the panel and the background runner from every installed After Effects. */
export function uninstallPanel(): InstallResult {
  const res: InstallResult = { installed: [], failed: [] };
  for (const folder of panelFolders()) {
    for (const f of [path.join(folder, "AdobeMCP.jsx"), path.join(startupFolder(folder), BACKGROUND_FILE)]) {
      if (!fs.existsSync(f)) continue;
      try { fs.rmSync(f); res.installed.push(f); } catch (e) { res.failed.push({ folder: path.dirname(f), error: (e as Error).message }); }
    }
  }
  return res;
}
