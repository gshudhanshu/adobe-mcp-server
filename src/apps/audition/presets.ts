// The rack and effect presets of the Audition on this computer (its own and the user's).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isElement, kids, parseXml, textOf, type XmlElement } from "../../core/xml.js";

export interface PresetSlot { id: string; name: string; on: boolean; params: number[]; chunk?: string }
/** effect: the effect's id for a single effect's preset; absent for a whole rack. */
export interface RackPreset { name: string; effect?: string; slots: PresetSlot[] }

type Value = string | Value[] | { [k: string]: Value };
function value(e: XmlElement): Value {
  if (e.tag === "prop.list") {
    const o: Record<string, Value> = {};
    for (const p of kids(e, "prop.pair")) { const [k, v] = kids(p); if (k && v) o[textOf(k)] = value(v); }
    return o;
  }
  if (e.tag === "true" || e.tag === "false") return e.tag;
  const c = kids(e);
  if (e.tag === "prop.map") return c[0] ? value(c[0]) : {};
  return c.length ? c.map(value) : textOf(e);
}
const map = (v: Value | undefined): Record<string, Value> => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

function slot(id: string, name: string, on: boolean, settings: Value | undefined): PresetSlot {
  const s = map(settings), list = Array.isArray(s.ParamList) ? s.ParamList : [];
  // The first entry is an empty type marker.
  const params = list.filter((x): x is string => typeof x === "string" && x !== "").map(Number).filter(Number.isFinite);
  return { id, name, on, params, ...(typeof s.ChunkData === "string" && s.ChunkData ? { chunk: s.ChunkData } : {}) };
}

export function parsePresets(xml: string): RackPreset[] {
  const root = parseXml(xml.replace(/^\uFEFF/, "")).find((n): n is XmlElement => isElement(n) && n.tag === "prop.map");
  const all = root ? map(value(root)) : {}, out: RackPreset[] = [];
  for (const [id, group] of Object.entries(all)) {
    for (const [name, preset] of Object.entries(map(map(group).Presets))) {
      if (id === "EffectsRackPresetID") {
        const list = map(map(map(preset).CustomData).EffectsList), n = (k: string) => Number(k.split("_")[1]);
        const slots = Object.keys(list).sort((a, b) => n(a) - n(b)).map((k) => map(list[k])).filter((s) => s.EffectID)
          .map((s) => slot(String(s.EffectID), String(s.DisplayName ?? ""), s.EffectPower !== "false", s.EffectSettings));
        if (slots.length) out.push({ name, slots });
      } else if (/^[0-9a-f]{8}-/.test(id)) out.push({ name, effect: id, slots: [slot(id, "", true, preset)] });
    }
  }
  return out;
}

let cache: { file: string; at: number; list: RackPreset[] } | null = null;
export function readPresets(year?: string): RackPreset[] {
  const base = process.platform === "win32" ? path.join(process.env.APPDATA ?? "", "Adobe", "Audition") : path.join(os.homedir(), "Library", "Preferences", "Adobe", "Audition");
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(base).filter((d) => /^\d+\.\d+$/.test(d)).sort((a, b) => parseFloat(b) - parseFloat(a)); } catch { return []; }
  const want = year && `${Number(year) - 2000}.`;
  dirs.sort((a, b) => Number(!!want && b.startsWith(want)) - Number(!!want && a.startsWith(want)));
  for (const d of dirs) {
    const file = path.join(base, d, "EffectPresets.xml");
    try {
      const at = fs.statSync(file).mtimeMs;
      if (cache?.file === file && cache.at === at) return cache.list;
      cache = { file, at, list: parsePresets(fs.readFileSync(file, "utf8")) };
      return cache.list;
    } catch { /* not there */ }
  }
  return [];
}
