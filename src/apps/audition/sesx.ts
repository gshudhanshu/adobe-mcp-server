// Audition session files (.sesx) are XML and hold what Audition's scripting can't reach:
// volume, pan, EQ, fades, routing and effect racks. This reads, builds and changes them.
// Everything was checked by letting Audition 27.0.1 open and save the result.
import { resolve } from "node:path";
import { cdata, el, findAll, isElement, kid, kids, parseXml, setText, textOf, writeXml, type XmlElement, type XmlNode } from "../../core/xml.js";
import { EFFECTS, type EffectDef } from "./effects.js";
import { dbToFader, faderToDb, fromUnit, toUnit } from "./units.js";
import type { RackPreset } from "./presets.js";

export const dbToGain = (db: number) => (db <= -100 ? 0 : 10 ** (db / 20));
export const gainToDb = (g: number) => (g <= 0 ? -Infinity : 20 * Math.log10(g));
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface EffectSpec { effect?: string; preset?: string; params?: Record<string, number | string | boolean>; on?: boolean }
export interface EqSpec {
  highPass?: number; lowPass?: number;
  lowShelf?: { freq?: number; gain: number }; highShelf?: { freq?: number; gain: number };
  bands?: { freq: number; gain: number; q?: number }[];
}
export type Point = [seconds: number, value: number];
export interface TrackSpec {
  name?: string; type?: "audio" | "bus"; volume?: number; pan?: number; mute?: boolean; solo?: boolean;
  /** Bus track name or "Mix". */
  output?: string;
  effects?: EffectSpec[]; eq?: EqSpec | null; sends?: { bus: string; volume?: number }[];
  volumePoints?: Point[]; panPoints?: Point[];
  clips?: ClipSpec[];
}
export interface ClipSpec {
  file: string; start?: number; in?: number; out?: number; name?: string;
  volume?: number; pan?: number; mute?: boolean; fadeIn?: number; fadeOut?: number; volumePoints?: Point[];
  effects?: EffectSpec[];
}
export interface SourceFile { path: string; seconds: number; channels: number }

const EQ_ID = "trackEQ";
/** EQ gain: 0.5 is 0 dB, the ends are -48 and +48 dB. */
const gainIn = (db: number) => Math.min(1, Math.max(0, 0.5 + db / 96));
const gainOut = (v: number) => r2((v - 0.5) * 96);

export class Session {
  readonly nodes: XmlNode[];
  readonly root: XmlElement;
  constructor(xml: string, private presets: () => RackPreset[] = () => []) {
    this.nodes = parseXml(xml.replace(/^\uFEFF/, ""));
    const sesx = this.nodes.find((n): n is XmlElement => isElement(n) && n.tag === "sesx");
    const session = sesx && kid(sesx, "session");
    if (!sesx || !session) throw new Error("This is not an Audition session file (.sesx).");
    this.sesx = sesx;
    this.root = session;
  }
  private sesx: XmlElement;

  toString() { return `\uFEFF${writeXml(this.nodes)}`; }

  get sampleRate() { return Number(this.root.attrs.sampleRate); }
  get tracksEl() { const t = kid(this.root, "tracks"); if (!t) throw new Error("The session has no tracks."); return t; }
  /** Audio, bus and the Mix track, in order. */
  get tracks() { return kids(this.tracksEl).filter((t) => ["audioTrack", "busTrack", "masterTrack"].includes(t.tag)); }
  nameOf(t: XmlElement) { return textOf(kid(kid(t, "trackParameters")!, "name")); }

  track(ref: string | number): XmlElement {
    const ts = this.tracks;
    if (typeof ref === "number") {
      if (!ts[ref]) throw new Error(`No track ${ref}; there are ${ts.length} (0-based, the last is Mix).`);
      return ts[ref];
    }
    const hits = ts.filter((t) => this.nameOf(t) === ref);
    if (hits.length !== 1) throw new Error(hits.length ? `${hits.length} tracks are named "${ref}"; use the track's index.` : `No track named "${ref}". Tracks: ${ts.map((t) => this.nameOf(t)).join(", ")}.`);
    return hits[0];
  }
  clip(t: XmlElement, ref: string | number): XmlElement {
    const cs = this.clipsOf(t);
    const hits = typeof ref === "number" ? cs.slice(ref, ref + 1) : cs.filter((c) => c.attrs.name === ref);
    if (hits.length !== 1) throw new Error(`${hits.length ? `${hits.length} clips are` : "No clip is"} ${JSON.stringify(ref)} on track "${this.nameOf(t)}" (${cs.length} clips, 0-based).`);
    return hits[0];
  }
  clipsOf(t: XmlElement) { return kids(t, "audioClip").sort((a, b) => Number(a.attrs.startPoint) - Number(b.attrs.startPoint)); }

  private audio(t: XmlElement) {
    const a = t.tag === "audioClip" ? t : kid(t, "trackAudioParameters");
    if (!a) throw new Error(`Track "${this.nameOf(t)}" has no audio settings.`);
    return a;
  }
  private param(host: XmlElement, id: string, index: number): XmlElement {
    let c = kid(host, "component", { id });
    if (!c) {
      const kind: Record<string, [string, string]> = { Fader: ["Audition.Fader", "volume"], Gain: ["Audition.Fader", "volume"], Pan: ["Audition.StereoPanner", "StereoPanner"], Mute: ["Audition.Mute", "Mute"], EQ: ["Audition.EQ", "EQ"] };
      const [cid, name] = kind[/(Fader|Gain|Pan|Mute|EQ)$/.exec(id)![1]];
      c = el("component", { componentID: cid, id, name, powered: true });
      const at = host.children.findIndex((n) => isElement(n) && !["component", "trackOutput", "trackInput"].includes(n.tag));
      host.children.splice(at < 0 ? host.children.length : at, 0, c);
    }
    let p = kid(c, "parameter", { index: String(index) });
    if (!p) c.children.push(p = el("parameter", { index, parameterValue: 0 }));
    return p;
  }
  private put(host: XmlElement, id: string, index: number, value: number) { this.param(host, id, index).attrs.parameterValue = String(value); }
  private read(host: XmlElement, id: string, index: number, otherwise: number) {
    const c = kid(host, "component", { id }), p = c && kid(c, "parameter", { index: String(index) });
    return p ? Number(p.attrs.parameterValue) : otherwise;
  }

  /** Volume in dB, pan -100 (left) to 100 (right), mute, solo, routing, EQ, effects, fades. */
  set(t: XmlElement, a: Omit<TrackSpec, "clips"> & { fadeIn?: number; fadeOut?: number; replaceEffects?: boolean }) {
    const h = this.audio(t), isClip = t.tag === "audioClip", pre = isClip ? "clip" : "track";
    if (a.name !== undefined) { if (isClip) t.attrs.name = a.name; else setText(kid(kid(t, "trackParameters")!, "name")!, a.name); }
    if (a.volume !== undefined) this.put(h, isClip ? "clipGain" : "trackFader", 0, dbToGain(a.volume));
    if (a.pan !== undefined) this.put(h, `${pre}Pan`, 0, a.pan);
    if (a.mute !== undefined) this.put(h, `${pre}Mute`, 1, a.mute ? 1 : 0);
    if (a.solo !== undefined && !isClip) h.attrs.solo = String(a.solo);
    if (a.volumePoints) this.envelope(h, isClip ? "clipGain" : "trackFader", a.volumePoints.map(([s, v]) => [s, dbToFader(v)]));
    if (a.panPoints) this.envelope(h, `${pre}Pan`, a.panPoints.map(([s, v]) => [s, v / 200 + 0.5]));
    if (a.output !== undefined && !isClip) {
      const o = this.track(a.output);
      if (o.tag === "audioTrack" || o === t) throw new Error(`"${a.output}" can't take another track's output; use a bus or the Mix track.`);
      kid(h, "trackOutput")!.attrs = { outputID: o.attrs.id, type: "trackID" };
    }
    if (a.eq !== undefined && !isClip) this.setEq(h, a.eq);
    if (a.effects) this.setEffects(t, a.effects, a.replaceEffects ?? true);
    if (a.sends && !isClip) this.setSends(t, a.sends);
    if (isClip) {
      const len = Number(t.attrs.endPoint) - Number(t.attrs.startPoint);
      const fade = (tag: string, from: number, to: number) => {
        let f = kid(t, tag);
        if (!f) t.children.push(f = el(tag, { crossFadeLinkType: "linkedAsymmetric", shape: 0, type: "cosine" }));
        f.attrs.startPoint = String(from); f.attrs.endPoint = String(to);
        if (from !== to) { f.attrs.type = "cosine"; f.attrs.shape = "0"; }
      };
      if (a.fadeIn !== undefined) fade("fadeIn", 0, Math.min(len, this.samples(a.fadeIn)));
      if (a.fadeOut !== undefined) fade("fadeOut", Math.max(0, len - this.samples(a.fadeOut)), len);
    }
  }
  /** EQ frequencies run from 20 Hz to half the sample rate. */
  private freqIn(hz: number) { return Math.min(1, Math.max(0, (hz - 20) / (this.sampleRate / 2 - 20))); }
  private freqOut(v: number) { return Math.round(20 + v * (this.sampleRate / 2 - 20)); }
  samples(sec: number) { return Math.round(sec * this.sampleRate); }

  private envelope(h: XmlElement, id: string, points: Point[]) {
    const p = this.param(h, id, 0);
    p.children = points.length ? [el("parameterKeyframes", {}, ...points.sort((a, b) => a[0] - b[0]).map(([s, v]) => el("parameterKeyframe", { sampleOffset: this.samples(s), type: "linear", value: v })))] : [];
  }

  private setEq(h: XmlElement, eq: EqSpec | null) {
    const c = kid(h, "component", { id: EQ_ID });
    if (!c) throw new Error("This track has no equalizer.");
    c.attrs.powered = String(!!eq);
    if (!eq) return;
    const p = (i: number, v: number) => this.put(h, EQ_ID, i, v);
    if (eq.lowShelf) { if (eq.lowShelf.freq) p(0, this.freqIn(eq.lowShelf.freq)); p(1, gainIn(eq.lowShelf.gain)); p(29, 1); }
    if (eq.highShelf) { if (eq.highShelf.freq) p(2, this.freqIn(eq.highShelf.freq)); p(3, gainIn(eq.highShelf.gain)); p(30, 1); }
    if (eq.bands && eq.bands.length > 5) throw new Error("The track equalizer has 5 bands.");
    eq.bands?.forEach((b, i) => {
      p(4 + i * 4, this.freqIn(b.freq)); p(6 + i * 4, gainIn(b.gain)); p(7 + i * 4, 1);
      if (b.q) p(5 + i * 4, b.q / 10000);
    });
    if (eq.highPass !== undefined) { p(37, eq.highPass ? 1 : 0); if (eq.highPass) p(38, this.freqIn(eq.highPass)); }
    if (eq.lowPass !== undefined) { p(40, eq.lowPass ? 1 : 0); if (eq.lowPass) p(41, this.freqIn(eq.lowPass)); }
  }

  /** Post-fader sends to bus tracks (up to 16). Replaces the track's sends. */
  private setSends(t: XmlElement, sends: { bus: string; volume?: number }[]) {
    if (sends.length > 16) throw new Error("A track has 16 sends.");
    const list = el("sendList", {}, ...sends.map((s, slotIndex) => {
      const bus = this.track(s.bus);
      if (bus.tag !== "busTrack" || bus === t) throw new Error(`"${s.bus}" is not a bus track this track can send to.`);
      return el("sendSlot", { preFader: false, sendOutputID: bus.attrs.id, slotIndex },
        el("component", { id: "sendComponent", powered: true }, el("parameter", { index: 0, name: "Power On/Off", parameterValue: 1 }), el("parameter", { index: 1, name: "Level", parameterValue: dbToGain(s.volume ?? 0) })),
        el("component", { id: "sendPan", powered: true }));
    }));
    const old = t.children.findIndex((c) => isElement(c) && c.tag === "sendList");
    const at = old >= 0 ? old : t.children.findIndex((c) => isElement(c) && c.tag === "trackAudioParameters") + 1;
    t.children.splice(at, old >= 0 ? 1 : 0, list);
  }

  setEffects(h: XmlElement, effects: EffectSpec[], replace: boolean) {
    let rack = kid(h, "effectsRack");
    const slots = effects.flatMap((e) => this.slot(e));
    if (replace && rack) rack.children = rack.children.filter((c) => !(isElement(c) && c.tag === "slot"));
    if (!slots.length) return;
    if (!rack) {
      h.children.push(rack = el("effectsRack", { preFader: true }));
    }
    const used = new Set(kids(rack, "slot").map((s) => Number(s.attrs.slotIndex)));
    for (const s of slots) {
      let i = 0;
      while (used.has(i)) i++;
      if (i > 15) throw new Error("A rack holds 16 effects.");
      used.add(i);
      s.attrs.slotIndex = String(i);
      rack.children.push(s);
    }
  }

  private slot(s: EffectSpec): XmlElement[] {
    const on = s.on ?? true;
    if (!s.effect) {
      if (!s.preset) throw new Error("Each effect needs `effect` (a name) or `preset` (a rack preset).");
      const p = findNamed(this.presets().filter((x) => !x.effect), s.preset, "rack preset");
      return p.slots.map((x) => slotXml(x.id, x.name, on && x.on, x.params.map((v, i) => [i, "", v]), x.chunk));
    }
    const def = findEffect(s.effect);
    const values = new Map(def.params.map(([i, , v]) => [i, v]));
    let chunk: string | undefined;
    if (s.preset) {
      const own = findNamed(this.presets().filter((x) => x.effect === def.id), s.preset, `${def.name} preset`);
      chunk = own.slots[0].chunk;
      own.slots[0].params.forEach((v, i) => values.set(i, v));
    }
    for (const [k, v] of Object.entries(s.params ?? {})) {
      if (!def.params.length) throw new Error(`Audition keeps ${def.name}'s settings in a private block, so single settings can't be changed here. Use a preset, or its defaults.`);
      const p = findParam(def, k);
      values.set(p[0], fromUnit(def.name, p[1], v, this.sampleRate));
    }
    return [slotXml(def.id, def.name, on, [...values].map(([i, v]) => [i, def.params.find((p) => p[0] === i)?.[1] ?? "", v]), chunk)];
  }

  effectsOf(h: XmlElement) {
    const rack = kid(h, "effectsRack");
    return (rack ? kids(rack, "slot") : []).map((s) => {
      const c = kid(s, "component")!, def = EFFECTS.find((e) => e.id === c.attrs.componentID);
      const params: Record<string, unknown> = {};
      for (const p of kids(c, "parameter")) {
        const known = def?.params.find((x) => String(x[0]) === p.attrs.index);
        if (known && Math.abs(Number(p.attrs.parameterValue) - known[2]) > 1e-5) params[known[1]] = toUnit(def!.name, known[1], Number(p.attrs.parameterValue), this.sampleRate);
      }
      return { slot: Number(s.attrs.slotIndex), effect: def?.name ?? c.attrs.name, on: s.attrs.powered !== "false" && c.attrs.powered !== "false", ...(Object.keys(params).length ? { changed: params } : {}) };
    });
  }

  addTrack(spec: TrackSpec): XmlElement {
    const bus = spec.type === "bus", ts = this.tracks, mix = ts.find((t) => t.tag === "masterTrack")!;
    const id = Math.max(10000, ...ts.map((t) => Number(t.attrs.id))) + 1;
    const t = el(bus ? "busTrack" : "audioTrack", { automationLaneOpenState: false, id, index: 0, select: false, visible: true },
      el("trackParameters", { trackHeight: 134, trackHue: (id * 47) % 360, trackMinimized: false }, el("name", {}, { text: "Track" })),
      el("trackAudioParameters", { audioChannelType: this.root.attrs.audioChannelType ?? "stereo", automationMode: 1, monitoring: false, recordArmed: false, solo: false, soloSafe: false },
        el("trackOutput", { outputID: mix.attrs.id, type: "trackID" }), el("trackInput", { inputID: bus ? -1 : 1 }), ...channelStrip()));
    this.tracksEl.children.splice(this.tracksEl.children.indexOf(mix), 0, t);
    this.tracks.forEach((x, i) => { x.attrs.index = String(i + 1); });
    this.set(t, { name: spec.name ?? `${bus ? "Bus" : "Track"} ${ts.length}` });
    return t;
  }

  addClip(t: XmlElement, c: ClipSpec, src: SourceFile): XmlElement {
    if (t.tag !== "audioTrack") throw new Error(`Clips go on audio tracks; "${this.nameOf(t)}" is not one.`);
    const files = kid(this.sesx, "files") ?? (() => { const f = el("files"); this.sesx.children.push(f); return f; })();
    let f = kids(files, "file").find((x) => x.attrs.absolutePath === src.path);
    if (!f) files.children.push(f = el("file", { absolutePath: src.path, id: Math.max(-1, ...kids(files, "file").map((x) => Number(x.attrs.id))) + 1, relativePath: "" }));
    const from = c.in ?? 0, start = c.start ?? 0;
    if (c.out !== undefined && c.out > src.seconds + 0.001) throw new Error(`"${c.file}" is ${src.seconds} s long, so out can't be ${c.out}. To repeat it, add the clip several times.`);
    const to = Math.min(c.out ?? src.seconds, src.seconds);
    if (!(to > from)) throw new Error(`"${c.file}": out (${to} s) must be after in (${from} s).`);
    const id = Math.max(-1, ...findAll(this.tracksEl, "audioClip").map((x) => Number(x.attrs.id))) + 1, a = this.samples(from), b = this.samples(to), s = this.samples(start);
    const wide = this.root.attrs.audioChannelType === "mono" ? 1 : 2;
    const clip = el("audioClip", { clipAutoCrossfade: true, crossFadeHeadClipID: -1, crossFadeTailClipID: -1, endPoint: s + b - a, fileID: f.attrs.id, hue: -1, id, lockedInTime: false, looped: false,
      name: c.name ?? src.path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, ""), offline: false, select: false, sourceInPoint: a, sourceOutPoint: b, startPoint: s, zOrder: kids(t, "audioClip").length },
      fader("clipGain"), mute("clipMute"), panner("clipPan"),
      el("fadeIn", { crossFadeLinkType: "linkedAsymmetric", endPoint: 0, shape: 0, startPoint: 0, type: "cosine" }),
      el("fadeOut", { crossFadeLinkType: "linkedAsymmetric", endPoint: b - a, shape: 0, startPoint: b - a, type: "cosine" }),
      el("channelMap", {}, ...Array.from({ length: wide }, (_, i) => el("channel", { index: i, sourceIndex: Math.min(i, src.channels - 1) }))));
    t.children.push(clip);
    this.root.attrs.duration = String(Math.max(Number(this.root.attrs.duration), s + b - a));
    this.set(clip, { ...c, name: undefined });
    return clip;
  }

  /** Which part of which file every clip of a track plays; `folder` is where the session is. */
  sources(t: XmlElement, folder: string): { file: string; start: number; from: number; seconds: number }[] {
    const files = new Map(findAll(this.sesx, "file").map((f) => [f.attrs.id, f.attrs]));
    return this.clipsOf(t).map((c) => {
      const f = files.get(c.attrs.fileID);
      if (!f) throw new Error(`The clip "${c.attrs.name}" has no file.`);
      const n = (k: string) => Number(c.attrs[k]) / this.sampleRate;
      return { file: f.absolutePath || resolve(folder, f.relativePath), start: n("startPoint"), from: n("sourceInPoint"), seconds: n("endPoint") - n("startPoint") };
    });
  }

  /** The file moves to another folder: relative media paths would point elsewhere, the absolute ones stay. */
  moved(from: string, to: string) {
    if (from.toLowerCase() === to.toLowerCase()) return;
    for (const f of findAll(this.sesx, "file")) if (f.attrs.absolutePath) f.attrs.relativePath = "";
  }

  /** What the script API can't report: levels, routing, EQ, effects, fades. */
  describe() {
    const sr = this.sampleRate, names = new Map(this.tracks.map((t) => [t.attrs.id, this.nameOf(t)]));
    const strip = (t: XmlElement, h: XmlElement, pre: string, vol: string) => {
      const pan = Math.round(this.read(h, `${pre}Pan`, 0, 0)), fx = this.effectsOf(t), db = r2(gainToDb(this.read(h, vol, 0, 1)));
      const points = (id: string, f: (v: number) => number) => findAll(kid(h, "component", { id }) ?? [], "parameterKeyframe").map((k) => [r2(Number(k.attrs.sampleOffset) / sr), r2(f(Number(k.attrs.value)))]);
      const vp = points(vol, faderToDb), pp = points(`${pre}Pan`, (v) => (v - 0.5) * 200);
      return { ...(vp.length ? { volumePoints: vp } : {}), ...(pp.length ? { panPoints: pp } : {}), volume: Number.isFinite(db) ? db : "-inf", ...(pan ? { pan } : {}), ...(this.read(h, `${pre}Mute`, 1, 0) ? { mute: true } : {}), ...(fx.length ? { effects: fx } : {}) };
    };
    return {
      sampleRate: sr, bitDepth: Number(this.root.attrs.bitDepth), channels: this.root.attrs.audioChannelType,
      tracks: this.tracks.map((t, index) => {
        const h = this.audio(t), out = kid(h, "trackOutput"), eq = this.describeEq(h);
        const sends = findAll(t, "sendSlot").filter((s) => names.has(s.attrs.sendOutputID)).map((s) => {
          const level = findAll(s, "parameter").find((p) => p.attrs.index === "1");
          return { bus: names.get(s.attrs.sendOutputID), volume: r2(gainToDb(Number(level?.attrs.parameterValue ?? 1))) };
        });
        return {
          index, name: this.nameOf(t), type: { audioTrack: "audio", busTrack: "bus", masterTrack: "mix" }[t.tag], ...strip(t, h, "track", "trackFader"),
          ...(h.attrs.solo === "true" ? { solo: true } : {}), ...(out?.attrs.type === "trackID" ? { output: names.get(out.attrs.outputID) } : {}), ...(eq ? { eq } : {}), ...(sends.length ? { sends } : {}),
          ...(t.tag === "audioTrack" ? { clips: this.clipsOf(t).map((c, i) => {
            const len = Number(c.attrs.endPoint) - Number(c.attrs.startPoint), fi = Number(kid(c, "fadeIn")?.attrs.endPoint ?? 0), fo = len - Number(kid(c, "fadeOut")?.attrs.startPoint ?? len);
            return { index: i, name: c.attrs.name, start: Number(c.attrs.startPoint) / sr, duration: len / sr, ...(c.attrs.sourceInPoint !== "0" ? { in: Number(c.attrs.sourceInPoint) / sr } : {}),
              ...strip(c, c, "clip", "clipGain"), ...(fi > 0 ? { fadeIn: fi / sr } : {}), ...(fo > 0 ? { fadeOut: fo / sr } : {}) };
          }) } : {}),
        };
      }),
    };
  }
  private describeEq(h: XmlElement): EqSpec | null {
    const c = kid(h, "component", { id: EQ_ID });
    if (!c || c.attrs.powered !== "true") return null;
    const p = (i: number) => this.read(h, EQ_ID, i, 0), out: EqSpec = {};
    if (p(37)) out.highPass = this.freqOut(p(38));
    if (p(40)) out.lowPass = this.freqOut(p(41));
    if (Math.abs(gainOut(p(1))) > 0.05) out.lowShelf = { freq: this.freqOut(p(0)), gain: gainOut(p(1)) };
    if (Math.abs(gainOut(p(3))) > 0.05) out.highShelf = { freq: this.freqOut(p(2)), gain: gainOut(p(3)) };
    const bands = [0, 1, 2, 3, 4].filter((i) => p(7 + i * 4) && Math.abs(gainOut(p(6 + i * 4))) > 0.05).map((i) => ({ freq: this.freqOut(p(4 + i * 4)), gain: gainOut(p(6 + i * 4)), q: r2(p(5 + i * 4) * 10000) }));
    if (bands.length) out.bands = bands;
    return out;
  }
}

const fader = (id: string) => el("component", { componentID: "Audition.Fader", id, name: "volume", powered: true }, el("parameter", { index: 0, name: "volume", parameterValue: 1 }), el("parameter", { index: 1, name: "static gain", parameterValue: 1 }));
const mute = (id: string) => el("component", { componentID: "Audition.Mute", id, name: "Mute", powered: true }, el("parameter", { index: 0, parameterValue: 0 }), el("parameter", { index: 1, name: "mute", parameterValue: 0 }));
const panner = (id: string) => el("component", { componentID: "Audition.StereoPanner", id, name: "StereoPanner", powered: true }, el("parameter", { index: 0, name: "Pan", parameterValue: 0 }));
const equalizer = () => {
  const def = EFFECTS.find((e) => e.name === "Parametric Equalizer")!;
  return el("component", { componentID: "Audition.EQ", id: EQ_ID, name: "EQ", powered: false }, ...def.params.map(([index, name, v]) => el("parameter", { index, name, parameterValue: v })));
};
const channelStrip = () => [fader("trackFader"), mute("trackMute"), panner("trackPan"), equalizer()];

function slotXml(id: string, name: string, on: boolean, params: [number, string, number][], chunk?: string): XmlElement {
  return el("slot", { powered: on, slotIndex: 0 }, el("component", { componentID: id, name, powered: on },
    ...params.map(([index, n, v]) => el("parameter", { index, ...(n ? { name: n } : {}), parameterValue: v })), ...(chunk ? [el("presetChunkData", {}, cdata(chunk))] : [])));
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
function findNamed<T extends { name: string }>(list: T[], name: string, what: string): T {
  const hit = list.find((x) => plain(x.name) === plain(name));
  if (!hit) throw new Error(`No ${what} named "${name}". ${list.length ? `There are: ${list.map((x) => x.name).slice(0, 60).join(", ")}.` : "None were found on this computer."}`);
  return hit;
}
export const findEffect = (name: string): EffectDef => findNamed(EFFECTS, name, "effect");
function findParam(def: EffectDef, name: string): [number, string, number] {
  const hit = def.params.find((p) => plain(p[1]) === plain(name)) ?? def.params.filter((p) => plain(p[1]).startsWith(plain(name)))[0];
  if (!hit) throw new Error(`${def.name} has no setting "${name}". It has: ${def.params.map((p) => p[1]).join(", ")}.`);
  return hit;
}

export function newSession(opts: { sampleRate: number; bitDepth: number; channels: "mono" | "stereo" }, presets?: () => RackPreset[]): Session {
  const master = el("masterTrack", { automationLaneOpenState: false, id: 10000, index: 1, select: false, visible: true },
    el("trackParameters", { trackHeight: 134, trackHue: -1, trackMinimized: false }, el("name", {}, { text: "Mix" })),
    el("trackAudioParameters", { audioChannelType: opts.channels, automationMode: 1, monitoring: false, recordArmed: false, solo: false, soloSafe: true },
      el("trackOutput", { outputID: 1, type: "hardwareOutput" }), el("trackInput", { inputID: -1 }), ...channelStrip()));
  // Logarithmic panning with a 0 dB centre: a centred clip keeps its level.
  const state = el("sessionState", { ctiPosition: 0, smpteStart: 0 }, el("mixingOptionState", { defaultPanModeLogarithmic: true, panPower: -3, playOverlappingClips: false }));
  const session = el("session", { appBuild: "27.0.1.2", appVersion: "27.0", audioChannelType: opts.channels, bitDepth: opts.bitDepth, duration: opts.sampleRate * 30, sampleRate: opts.sampleRate }, el("tracks", {}, master), state);
  return new Session(`<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\n<!DOCTYPE sesx>\n${writeXml([el("sesx", { version: "1.9" }, session, el("files"))])}`, presets);
}
