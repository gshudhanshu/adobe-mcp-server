import * as fs from "node:fs";
import * as path from "node:path";
import PANEL from "./panel/AdobeMCP.jsx";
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

export interface InstallResult {
  installed: string[];
  failed: { folder: string; error: string }[];
}

/** A copy outside Program Files that needs no admin rights (run via File > Scripts > Run Script File). */
export function userPanelPath(): string {
  return path.join(bridgeRoot(), "AdobeMCP.jsx");
}

export function writeUserPanel(): string {
  const p = userPanelPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, "\uFEFF" + panelSource(), "utf8");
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
    } catch (e) {
      res.failed.push({ folder, error: (e as Error).message });
    }
  }
  return res;
}
