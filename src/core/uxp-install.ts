import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { hubConfig } from "./hub.js";

/** A UXP plugin shipped in plugins/<dir>, registered under host keys like "PPRO" or "PS". */
export interface UxpPlugin { dir: string; label: string; hostKeys: string[] }

interface Manifest { id: string; name: string; version: string; host: { minVersion: string } | { minVersion: string }[] }
export interface InstallResult { folder: string; registry: string[]; removed: string[] }

function minVersion(m: Manifest): string { return Array.isArray(m.host) ? m.host[0].minVersion : m.host.minVersion; }

/** Where the plugin source ships inside the package (dist/../plugins/<dir>). */
export function pluginSource(p: UxpPlugin): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const d of [path.join(here, "..", "plugins", p.dir), path.join(here, "..", "..", "plugins", p.dir)]) {
    if (fs.existsSync(path.join(d, "manifest.json"))) return d;
  }
  throw new Error(`The ${p.label} plugin files are missing from this package.`);
}

/** Adobe's per-user UXP folder (the same place Creative Cloud installs .ccx plugins). */
export function uxpRoot(): string {
  return process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Application Support", "Adobe", "UXP")
    : path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Adobe", "UXP");
}

function readManifest(p: UxpPlugin): Manifest {
  return JSON.parse(fs.readFileSync(path.join(pluginSource(p), "manifest.json"), "utf8")) as Manifest;
}

/**
 * Install the plugin the way Creative Cloud does for a .ccx: copy it to
 * UXP/Plugins/External/<id>_<version> and list it in UXP/PluginsInfo/v1/<HOST>.json.
 * Also writes hub.json (port + token) next to it so the plugin can connect.
 */
export function installUxpPlugin(p: UxpPlugin): InstallResult {
  const src = pluginSource(p);
  const manifest = readManifest(p);
  const external = path.join(uxpRoot(), "Plugins", "External");
  const folderName = `${manifest.id}_${manifest.version}`;
  const dest = path.join(external, folderName);
  fs.mkdirSync(external, { recursive: true });

  const removed: string[] = [];
  for (const d of fs.readdirSync(external)) {
    if (d.startsWith(manifest.id + "_") && d !== folderName) {
      fs.rmSync(path.join(external, d), { recursive: true, force: true });
      removed.push(d);
    }
  }
  fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(dest, f));
  const cfg = hubConfig();
  fs.writeFileSync(path.join(dest, "hub.json"), JSON.stringify({ port: cfg.port, token: cfg.token }));

  const infoDir = path.join(uxpRoot(), "PluginsInfo", "v1");
  fs.mkdirSync(infoDir, { recursive: true });
  const registry: string[] = [];
  for (const key of p.hostKeys) {
    const file = path.join(infoDir, `${key}.json`);
    let data: { plugins: Record<string, unknown>[] } = { plugins: [] };
    try { data = JSON.parse(fs.readFileSync(file, "utf8")); if (!Array.isArray(data.plugins)) data.plugins = []; } catch { /* new file */ }
    data.plugins = data.plugins.filter((x) => x.pluginId !== manifest.id);
    data.plugins.push({
      hostMinVersion: minVersion(manifest),
      name: manifest.name,
      path: `$localPlugins${path.sep}External${path.sep}${folderName}`,
      pluginId: manifest.id,
      status: "enabled",
      type: "uxp",
      versionString: manifest.version,
    });
    fs.writeFileSync(file, JSON.stringify(data));
    registry.push(file);
  }
  return { folder: dest, registry, removed };
}

/** The bundled plugin's manifest version (what this server would install). */
export function bundledVersion(p: UxpPlugin): string | null {
  try { return readManifest(p).version; } catch { return null; }
}

/**
 * The plugin as data, for the running plugin to install itself from inside the host app.
 * (The server may run in a sandboxed AI app whose writes to AppData the host app can't see.)
 */
export function uxpPackage(p: UxpPlugin) {
  const src = pluginSource(p);
  const manifest = readManifest(p);
  const files: Record<string, string> = {};
  for (const f of fs.readdirSync(src)) files[f] = fs.readFileSync(path.join(src, f), "utf8");
  const cfg = hubConfig();
  files["hub.json"] = JSON.stringify({ port: cfg.port, token: cfg.token });
  return { id: manifest.id, name: manifest.name, version: manifest.version, hostMinVersion: minVersion(manifest), hostKeys: p.hostKeys, files };
}

export function uninstallUxpPlugin(p: UxpPlugin): string[] {
  const manifest = readManifest(p);
  const out: string[] = [];
  const external = path.join(uxpRoot(), "Plugins", "External");
  if (fs.existsSync(external)) {
    for (const d of fs.readdirSync(external)) {
      if (d.startsWith(manifest.id + "_")) { fs.rmSync(path.join(external, d), { recursive: true, force: true }); out.push(path.join(external, d)); }
    }
  }
  for (const key of p.hostKeys) {
    const file = path.join(uxpRoot(), "PluginsInfo", "v1", `${key}.json`);
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8")) as { plugins: { pluginId: string }[] };
      data.plugins = data.plugins.filter((x) => x.pluginId !== manifest.id);
      fs.writeFileSync(file, JSON.stringify(data));
    } catch { /* not there */ }
  }
  return out;
}
