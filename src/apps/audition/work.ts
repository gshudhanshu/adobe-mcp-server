// Steps that take Audition several scripts: it switches documents, finishes edits and
// writes files only after a script has ended.
import * as fs from "node:fs";
import * as path from "node:path";
import { hasFfmpeg, measureLoudness, requireFfmpeg } from "../../core/audio.js";
import { BridgeError } from "../../core/errors.js";
import { auditionHost, type AuditionBridge } from "./bridge.js";
import { readPresets, type RackPreset } from "./presets.js";
import { newSession, Session, type EffectSpec, type SourceFile } from "./sesx.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface AuDoc { index: number; id: string; name: string; type: "session" | "audio" | "compound"; dirty: boolean; path: string | null; seconds?: number; sampleRate?: number; busy?: boolean; progress?: number; active?: boolean }
interface Status { documents: AuDoc[]; playing: boolean; recording: boolean }
export interface SaveOptions { sampleRate?: number; bitDepth?: 16 | 24 | 32; channels?: 1 | 2; copy?: boolean }

const FORMATS: Record<string, string> = {
  ".wav": "WAVE_PCM", ".aif": "AIFF", ".aiff": "AIFF", ".flac": "FLAC_FREE_LOSSLESS_AUDIO_CODEC", ".mp3": "MP3_AUDIO",
  ".ogg": "XIPH_OGG_CONTAINER", ".ape": "MONKEYS_AUDIO_APE", ".aac": "MPEG_2AAC", ".wma": "WINDOWS_MEDIA_AUDIO_WMA",
};

export class AuditionWork {
  constructor(readonly bridge: AuditionBridge) {}

  status() { return this.bridge.call<Status>("status", {}, { timeoutMs: 30_000 }); }
  async presets(): Promise<RackPreset[]> { return readPresets((await auditionHost.find())?.year); }

  /** Make a document active and wait until Audition has done it. */
  async activate(doc?: string | number): Promise<AuDoc> {
    let d = await this.bridge.call<AuDoc>("activate", { doc }, { timeoutMs: 30_000 });
    for (let i = 0; i < 15; i++) {
      if (d.active) return d;
      d = await this.brief(d.id);
    }
    throw new BridgeError("Audition did not switch to that document.", "Check that no dialog is open (au_dialogs).");
  }
  brief(doc?: string | number) { return this.bridge.call<AuDoc>("brief", { doc }, { timeoutMs: 30_000 }); }

  /** Wait until an audio document has finished loading or processing. */
  async settle(id: string, timeoutMs = 120_000): Promise<AuDoc> {
    const end = Date.now() + timeoutMs;
    for (let wait = 100; ; wait = Math.min(1000, wait * 1.5)) {
      const d = await this.brief(id);
      if (!d.busy) return d;
      if (Date.now() > end) throw new BridgeError(`Audition is still working on "${d.name}" after ${Math.round(timeoutMs / 1000)} s.`, "It keeps going: check au_status later.", "unknown");
      await sleep(wait);
    }
  }

  async open(file: string): Promise<AuDoc & { alreadyOpen?: boolean }> {
    if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
    const names = [...new Set([file, realpath(file)].map((p) => path.resolve(p).replace(/\\/g, "/").toLowerCase()))];
    const d = await this.bridge.call<AuDoc & { alreadyOpen?: boolean }>("open", { path: file, names }, { timeoutMs: 180_000, write: true });
    return d.alreadyOpen || (d.type === "audio" && !d.busy) ? d : d.type === "session" ? d : this.settle(d.id);
  }

  /** Save, then wait for the file itself: Audition reports success before it is written. */
  async save(doc: string | number | undefined, file: string | undefined, o: SaveOptions = {}) {
    const d = await this.brief(doc), target = file ?? d.path;
    if (!target) throw new Error(`"${d.name}" has never been saved. Pass a path.`);
    const ext = path.extname(target).toLowerCase();
    if (d.type === "session") {
      if (ext !== ".sesx") throw new Error("A session is saved as .sesx. For audio use au_mixdown.");
      if (o.copy) throw new Error("copy is for audio files. A session saved to a new path becomes that file.");
    } else if (file && !FORMATS[ext]) throw new Error(`Audition can't save ${ext || "a file without extension"}. Use ${Object.keys(FORMATS).join(", ")}.`);
    if (file && !fs.existsSync(path.dirname(file))) throw new Error(`The folder ${path.dirname(file)} does not exist.`);
    const before = stamp(target);
    if (!file && !d.dirty) return { path: target, bytes: before?.size, unchanged: true };
    if (d.busy) await this.settle(d.id);
    await this.bridge.call("save", { doc: d.id, path: file, format: FORMATS[ext], ...o }, { timeoutMs: 180_000, write: true });
    const end = Date.now() + 300_000;
    let last = -1;
    for (;;) {
      const now = stamp(target);
      const fresh = now && (!before || now.at !== before.at || now.size !== before.size);
      if (fresh && now.size > 0 && now.size === last && !locked(target)) return { path: target, bytes: now.size };
      last = fresh ? now.size : -1;
      if (!fresh && Date.now() > end - 285_000 && !(await this.brief(d.id)).busy) throw new BridgeError(`Audition reported success, but ${target} was not written.`, "The folder may be read-only, or Audition does not support this format with these settings.", "not_applied");
      if (Date.now() > end) throw new BridgeError(`Audition is still writing ${target}.`, "Check the file later.", "unknown");
      await sleep(250);
    }
  }

  /** Mix a session (or its selected clips) to a new, unsaved audio document. */
  async mixdown(doc: string | number | undefined, selectedClips: boolean, timeoutMs: number): Promise<AuDoc> {
    const d = await this.activate(doc), id = d.id;
    if (d.type !== "session") throw new Error(`"${d.name}" is not a session.`);
    const { before } = await this.bridge.call<{ before: string[] }>("command", { doc: id, id: selectedClips ? "Multitrack.MixdownSelectedClipsToNewFile" : "Multitrack.MixdownAllToNewFile" }, { timeoutMs: 30_000, write: true });
    const end = Date.now() + timeoutMs;
    for (let wait = 300; Date.now() < end; wait = Math.min(1500, wait * 1.3)) {
      await sleep(wait);
      let docs: AuDoc[];
      // While it mixes, Audition can be too busy to answer.
      try { docs = (await this.status()).documents; } catch (e) { if ((await auditionHost.find(true))?.running && Date.now() < end) continue; throw crashed(e); }
      const made = docs.find((x) => !before.includes(x.id) && x.type === "audio");
      if (made && !made.busy) return made;
    }
    throw new BridgeError(`The mixdown of "${d.name}" has not finished after ${Math.round(timeoutMs / 1000)} s.`, "It keeps going in Audition (AI effects such as Sound Lift are slow). Look for the new document in au_status, then save it with au_save.", "unknown");
  }

  /** Close our own temporary documents. */
  async close(...ids: (string | undefined)[]) { await this.bridge.call("closeMany", { ids: ids.filter(Boolean) }, { timeoutMs: 30_000, write: true }); }

  /** Length, rate and channels of a file, as Audition reads it. */
  async source(file: string): Promise<SourceFile & { sampleRate: number; opened: boolean; id: string; bitDepth: number }> {
    const d = await this.open(file);
    if (d.type !== "audio") throw new Error(`${file} is not an audio file.`);
    const i = await this.bridge.call<{ channels: number; bitDepth: number; seconds: number; sampleRate: number }>("documentInfo", { doc: d.id });
    return { path: file, seconds: i.seconds, channels: i.channels, sampleRate: i.sampleRate, bitDepth: i.bitDepth, opened: !d.alreadyOpen, id: d.id };
  }

  /**
   * Put one file through an effect rack: a throwaway session, mixed down and saved.
   * `keep` plays only those parts, one after the other. `targetLufs` sets the loudness, with a
   * limiter on the output when the peaks would pass `ceiling`.
   */
  async process(file: string, out: string, effects: EffectSpec[], o: SaveOptions & { volume?: number; timeoutMs: number; keep?: { start: number; end: number; at: number }[]; targetLufs?: number; ceiling?: number }) {
    if (path.resolve(file).toLowerCase() === path.resolve(out).toLowerCase()) throw new Error("Write to a new file: the original is kept.");
    if (o.targetLufs !== undefined) requireFfmpeg();
    const src = await this.source(file), presets = await this.presets(), rubbish: string[] = [], docs: string[] = src.opened ? [src.id] : [];
    const stem = path.join(this.bridge.previewsDir, `process-${Date.now()}`), ceiling = o.ceiling ?? -1;
    try {
      if (src.channels > 2) throw new Error("Only mono and stereo files can be processed.");
      const before = await loudness(file);
      let gain = o.volume ?? 0, limit = false, measured = before, lastOff = Infinity, note: string | undefined;
      if (o.targetLufs !== undefined) {
        if (before?.lufs == null) throw new Error(`${file} is silent, so it has no loudness to set.`);
        // Effects change the level, so with them the first pass only measures.
        if (!effects.length && !o.keep) gain = o.targetLufs - before.lufs;
        if (!effects.length) limit = (before.truePeakDb ?? 0) + gain > ceiling;
      }
      for (let pass = 1; ; pass++) {
        const s = newSession({ sampleRate: src.sampleRate, bitDepth: 32, channels: src.channels === 1 ? "mono" : "stereo" }, () => presets);
        const t = s.addTrack({ name: "Process" });
        if (o.keep) for (const k of o.keep) s.addClip(t, { file, start: k.at, in: k.start, out: k.end, fadeIn: 0.005, fadeOut: 0.005 }, src);
        else s.addClip(t, { file }, src);
        s.set(t, { effects });
        // The gain goes on the output, after the effects, and the limiter after it.
        const boost: EffectSpec[] = gain ? [{ effect: "Amplify", params: { Left: `${r2(gain)} dB`, Right: `${r2(gain)} dB` } }] : [];
        const limiter: EffectSpec[] = limit ? [{ effect: "Hard Limiter", params: { "Maximum Amplitude": `${ceiling} dB`, "Input Boost": "0 dB", "Limit True Peak": true } }] : [];
        if (boost.length || limiter.length) s.set(s.track("Mix"), { effects: [...boost, ...limiter] });
        const tmp = `${stem}-${pass}.sesx`;
        rubbish.push(tmp);
        fs.writeFileSync(tmp, s.toString());
        const session = await this.open(tmp);
        docs.push(session.id);
        const mix = await this.mixdown(session.id, false, o.timeoutMs);
        docs.push(mix.id);
        if (o.targetLufs !== undefined) {
          const probe = `${stem}-${pass}.wav`;
          rubbish.push(probe);
          await this.save(mix.id, probe, { copy: true });
          measured = await loudness(probe);
          if (measured?.lufs == null) throw new Error("The result is silent.");
          const off = o.targetLufs - measured.lufs, hot = (measured.truePeakDb ?? -99) + (limit ? 0 : off) > ceiling + 0.1;
          // Pushing harder into the limiter only squashes the sound once it stops getting louder.
          const stuck = limit && pass > 1 && off > 0.3 && off > lastOff * 0.6;
          if (stuck) note = `The peaks are too high for ${o.targetLufs} LUFS under ${ceiling} dB; this is as loud as it gets without squashing the sound.`;
          if (!stuck && pass < 4 && (Math.abs(off) > 0.3 || (hot && !limit))) {
            lastOff = limit ? off : Infinity; gain += off; limit ||= hot;
            await this.close(mix.id, session.id);
            continue;
          }
        }
        const saved = await this.save(mix.id, out, { bitDepth: o.bitDepth ?? (src.bitDepth === 16 || src.bitDepth === 24 ? src.bitDepth : 32), sampleRate: o.sampleRate, channels: o.channels });
        const after = await loudness(out), mismatches: unknown[] = [];
        if (o.targetLufs !== undefined && after?.lufs != null && Math.abs(after.lufs - o.targetLufs) > 0.7) mismatches.push({ what: "loudness", want: o.targetLufs, got: after.lufs });
        return { ...saved, seconds: mix.seconds, before, after, effects: s.effectsOf(t), ...(gain ? { gainDb: r2(gain) } : {}), ...(limit ? { limitedTo: ceiling } : {}), ...(note ? { note } : {}), applied: ["file"], failed: [], mismatches };
      }
    } finally {
      await this.close(...docs).catch(() => undefined);
      for (const f of rubbish) try { fs.unlinkSync(f); } catch { /* still in use */ }
    }
  }

  /** Read a session's file. Unsaved changes in Audition are not in it, so refuse those. */
  async readSession(ref: string | number | undefined): Promise<{ file: string; session: Session; doc?: AuDoc }> {
    const presets = await this.presets();
    if (typeof ref === "string" && path.isAbsolute(ref)) return { file: ref, session: new Session(fs.readFileSync(ref, "utf8"), () => presets) };
    const doc = await this.brief(ref);
    if (doc.type !== "session") throw new Error(`"${doc.name}" is not a session.`);
    if (!doc.path || doc.dirty) throw new Error(`"${doc.name}" has unsaved changes. Save it with au_save first: this tool works on the session's file.`);
    return { file: doc.path, session: new Session(fs.readFileSync(doc.path, "utf8"), () => presets), doc };
  }
}

export async function loudness(file: string) {
  if (!hasFfmpeg()) return undefined;
  try { const l = await measureLoudness(file); return { lufs: l.integratedLufs, truePeakDb: l.truePeakDbtp, range: l.rangeLu }; } catch { return undefined; }
}

function crashed(e: unknown) {
  return new BridgeError("Audition closed itself during the mixdown.", "One of the effects may have crashed it. Start it with au_launch (it may ask about recovering the session), then try again without the last effect.", "not_applied");
}
const r2 = (n: number) => Math.round(n * 100) / 100;
const realpath = (p: string) => { try { return fs.realpathSync.native(p); } catch { return p; } };
/** Audition keeps a file it is writing open; Windows then refuses to open it for writing. */
const locked = (p: string) => { try { fs.closeSync(fs.openSync(p, "r+")); return false; } catch { return true; } };
const stamp = (p: string) => { try { const s = fs.statSync(p); return { at: s.mtimeMs, size: s.size }; } catch { return null; } };
