// Media Encoder's presets, read from its own index file and from the .epr files.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { BridgeError } from "../../core/errors.js";
import { unescapeXml } from "../../core/xml.js";

export interface Preset { id: string; name: string; format?: string; type: "system" | "custom"; folder?: string; path: string; ingest?: boolean; key: string }

const tag = (xml: string, name: string) => { const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml); return m ? unescapeXml(m[1]!) : undefined; };
/** "($$$/AME/.../PresetName=MP3 128 kbps)" holds the English text after the first "=". */
export const plainText = (s: string | undefined) => (s === undefined ? "" : /^\(\$\$\$\/[^=]*=([\s\S]*)\)$/.exec(s)?.[1] ?? s).trim();

/** The newest settings folder, or the one of the version that is open ("2027" keeps its files in "27.x"). */
export function versionFolder(base: string, year?: string): string | null {
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(base).filter((d) => /^\d+\.\d+$/.test(d)).sort((a, b) => Number(b) - Number(a)); } catch { /* none */ }
  const want = year && /^20\d\d$/.test(year) ? `${Number(year) - 2000}.` : "";
  const d = dirs.find((x) => want && x.startsWith(want)) ?? dirs[0];
  return d ? path.join(base, d) : null;
}
export function presetIndexFile(year?: string): string | null {
  const base = process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Preferences", "Adobe", "Adobe Media Encoder")
    : path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Adobe", "Adobe Media Encoder");
  const dir = versionFolder(base, year), file = dir && path.join(dir, "PresetCache.xml");
  return file && fs.existsSync(file) ? file : null;
}

/** Every preset in PresetCache.xml. The format's name is not in there, only its number (`key`). */
export function readPresetIndex(xml: string): Preset[] {
  const out: Preset[] = [];
  for (const m of xml.matchAll(/<Key [^>]*>([\s\S]*?)<\/Key>/g)) {
    const b = m[1]!, file = tag(b, "PresetPath"), id = tag(b, "PresetID");
    if (!file || !id) continue;
    const folder = tag(b, "FolderDisplayPath") || undefined;
    out.push({
      id, name: plainText(tag(b, "PresetName")), folder, path: file, key: `${tag(b, "PresetFileType")}_${tag(b, "PresetClassID")}`,
      type: /[\\/]systempresets[\\/]/i.test(file) ? "system" : "custom", ...(tag(b, "IngestPreset") === "true" ? { ingest: true } : {}),
    });
  }
  return out;
}

/** Which format each number stands for, learned from the presets Media Encoder lists per format. */
export function formatNames(formats: { name: string; presets: [string, string][] }[], index: Preset[]): Record<string, string> {
  const keyOf = new Map(index.map((p) => [p.id.toLowerCase(), p.key])), out: Record<string, string> = {};
  for (const f of formats) for (const [id] of f.presets) { const k = keyOf.get(id.toLowerCase()); if (k && !out[k]) out[k] = f.name; }
  return out;
}

/** One preset by .epr path, id or name (exact first, then ignoring case). */
export function choosePreset(all: Preset[], ref: string, format?: string): Preset {
  const low = ref.trim().toLowerCase().replace(/^\{(.*)\}$/, "$1"), norm = (p: string) => p.toLowerCase().replace(/\//g, "\\");
  if (/\.epr$/i.test(ref)) {
    const known = all.find((p) => norm(p.path) === norm(ref));
    if (known) return known;
    const xml = readEpr(ref);
    return { id: tag(xml, "PresetID") ?? "", name: plainText(tag(xml, "PresetName")) || path.basename(ref, path.extname(ref)), type: "custom", path: ref, key: `${tag(xml, "ExporterFileType")}_${tag(xml, "ExporterClassID")}` };
  }
  let hits = all.filter((p) => p.id.toLowerCase() === low);
  if (!hits.length) hits = all.filter((p) => p.name === ref);
  if (!hits.length) hits = all.filter((p) => p.name.toLowerCase() === low);
  if (format) hits = hits.filter((p) => p.format?.toLowerCase() === format.toLowerCase());
  if (!hits.length) throw new BridgeError(`There is no preset named "${ref}"${format ? ` for ${format}` : ""}.`, "Use me_presets with a search word to see the names.");
  if (new Set(hits.map((p) => norm(p.path))).size > 1) {
    throw new BridgeError(`Several presets are named "${ref}": ${hits.slice(0, 6).map((p) => `${p.format ?? "?"} (${p.id})`).join(", ")}.`, "Pass the format, or the id instead of the name.");
  }
  return hits[0]!;
}

function readEpr(file: string): string {
  let xml = "";
  try { xml = fs.readFileSync(file, "utf8"); } catch { /* reported below */ }
  if (!/<PremiereData[\s>]/.test(xml) || !tag(xml, "ExporterFileType")) throw new BridgeError(`This is not a readable preset file: ${file}`, "Check the path, or use me_presets to find one by name.");
  return xml;
}

const TICKS = 254_016_000_000;
/** The settings people ask for, from an .epr file. A setting the preset takes from the source reads "match source". */
export function presetSettings(xml: string): Record<string, unknown> {
  const p = new Map<string, { value: string; off: boolean }>();
  for (const m of xml.matchAll(/<ExporterParam [^>]*>([\s\S]*?)<\/ExporterParam>/g)) {
    const id = tag(m[1]!, "ParamIdentifier"), value = tag(m[1]!, "ParamValue");
    if (id && value !== undefined && !p.has(id)) p.set(id, { value, off: tag(m[1]!, "ParamIsDisabled") === "true" });
  }
  const num = (id: string) => { const v = p.get(id); const n = v ? parseFloat(v.value) : NaN; return Number.isFinite(n) ? n : undefined; };
  const auto = (id: string, v: unknown) => (p.get(id)?.off ? "match source" : v);
  const fps = num("ADBEVideoFPS"), video = tag(xml, "DoVideo") !== "false", audio = tag(xml, "DoAudio") !== "false";
  const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  return clean({
    video: video && p.has("ADBEVideoWidth") ? clean({
      width: auto("ADBEVideoWidth", num("ADBEVideoWidth")), height: auto("ADBEVideoHeight", num("ADBEVideoHeight")),
      fps: fps ? auto("ADBEVideoFPS", Math.round((TICKS / fps) * 1000) / 1000) : undefined,
      targetMbps: num("ADBEVideoTargetBitrate"), maxMbps: num("ADBEVideoMaxBitrate"),
    }) : video,
    audio: audio && p.has("ADBEAudioRatePerSecond") ? clean({ sampleRate: num("ADBEAudioRatePerSecond"), channels: num("ADBEAudioNumChannels"), kbps: num("ADBEAudioBitrate") }) : audio,
    maximumRenderQuality: tag(xml, "UseMaximumRenderQuality") === "true" || undefined,
  });
}
/** One preset in full. */
export function describePreset(p: Preset): Record<string, unknown> {
  const xml = readEpr(p.path);
  return { name: p.name, id: p.id, format: p.format, type: p.type, folder: p.folder, path: p.path, comments: plainText(tag(xml, "PresetComments") || tag(xml, "PresetUserComments")) || undefined, settings: presetSettings(xml) };
}
