import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { hubConfig } from "../../core/hub.js";

/** Where the plugin source ships inside the package (dist/../plugins/premiere). */
export function pluginSource(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const p of [path.join(here, "..", "plugins", "premiere"), path.join(here, "..", "..", "..", "plugins", "premiere")]) {
    if (fs.existsSync(path.join(p, "manifest.json"))) return p;
  }
  throw new Error("The Premiere plugin files are missing from this package.");
}

/** Adobe's per-user UXP folder (the same place Creative Cloud installs .ccx plugins). */
export function uxpRoot(): string {
  return process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Application Support", "Adobe", "UXP")
    : path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Adobe", "UXP");
}

// UXP keeps one registry file per host app. Premiere's key is "PPRO" (Photoshop's is "PS").
const HOST_KEYS = ["PPRO"];

interface Manifest { id: string; name: string; version: string; host: { minVersion: string } }

export interface InstallResult { folder: string; registry: string[]; removed: string[] }

/**
 * Install the plugin the way Creative Cloud does for a .ccx: copy it to
 * UXP/Plugins/External/<id>_<version> and list it in UXP/PluginsInfo/v1/<HOST>.json.
 * Also writes hub.json (port + token) next to it so the plugin can connect.
 */
export function installPremierePlugin(): InstallResult {
  const src = pluginSource();
  const manifest = JSON.parse(fs.readFileSync(path.join(src, "manifest.json"), "utf8")) as Manifest;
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
  for (const key of HOST_KEYS) {
    const file = path.join(infoDir, `${key}.json`);
    let data: { plugins: Record<string, unknown>[] } = { plugins: [] };
    try { data = JSON.parse(fs.readFileSync(file, "utf8")); if (!Array.isArray(data.plugins)) data.plugins = []; } catch { /* new file */ }
    data.plugins = data.plugins.filter((p) => p.pluginId !== manifest.id);
    data.plugins.push({
      hostMinVersion: manifest.host.minVersion,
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
export function bundledPluginVersion(): string | null {
  try { return (JSON.parse(fs.readFileSync(path.join(pluginSource(), "manifest.json"), "utf8")) as Manifest).version; } catch { return null; }
}

/**
 * The plugin as data, for the running plugin to install itself from inside Premiere.
 * (The server may run in a sandboxed AI app whose writes to AppData Premiere can't see.)
 */
export function pluginPackage() {
  const src = pluginSource();
  const manifest = JSON.parse(fs.readFileSync(path.join(src, "manifest.json"), "utf8")) as Manifest;
  const files: Record<string, string> = {};
  for (const f of fs.readdirSync(src)) files[f] = fs.readFileSync(path.join(src, f), "utf8");
  const cfg = hubConfig();
  files["hub.json"] = JSON.stringify({ port: cfg.port, token: cfg.token });
  return { id: manifest.id, name: manifest.name, version: manifest.version, hostMinVersion: manifest.host.minVersion, hostKeys: HOST_KEYS, files };
}

export function uninstallPremierePlugin(): string[] {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginSource(), "manifest.json"), "utf8")) as Manifest;
  const out: string[] = [];
  const external = path.join(uxpRoot(), "Plugins", "External");
  if (fs.existsSync(external)) {
    for (const d of fs.readdirSync(external)) {
      if (d.startsWith(manifest.id + "_")) { fs.rmSync(path.join(external, d), { recursive: true, force: true }); out.push(path.join(external, d)); }
    }
  }
  for (const key of HOST_KEYS) {
    const file = path.join(uxpRoot(), "PluginsInfo", "v1", `${key}.json`);
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8")) as { plugins: { pluginId: string }[] };
      data.plugins = data.plugins.filter((p) => p.pluginId !== manifest.id);
      fs.writeFileSync(file, JSON.stringify(data));
    } catch { /* not there */ }
  }
  return out;
}
