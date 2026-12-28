import * as fs from "node:fs";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { absPath, DESTRUCTIVE, READ, registerAppTools, WRITE } from "../../core/app-tools.js";
import { decodePcm, duckKeyframes, findSilence, keptAfterCuts, normalizeRanges, requireFfmpeg } from "../../core/audio.js";
import { handle, ok, receipt } from "../../core/respond.js";
import { AU_WINDOWS, AuditionBridge, auditionHost } from "./bridge.js";
import { EFFECTS } from "./effects.js";
import { findEffect, newSession, type ClipSpec, type SourceFile, type TrackSpec } from "./sesx.js";
import { rangeOf } from "./units.js";
import { AuditionWork, loudness } from "./work.js";

const ref = z.union([z.string(), z.number().int().min(0)]);
const doc = ref.optional().describe("Document name, id or 0-based index; default: the active one.");
const effects = z.array(z.object({
  effect: z.string().optional(), preset: z.string().optional(), params: z.record(z.union([z.number(), z.string(), z.boolean()])).optional(), on: z.boolean().optional(),
})).max(16).describe('In order, e.g. [{effect:"DeNoise"},{effect:"Hard Limiter",params:{"Maximum Amplitude":"-1 dB"}},{preset:"Podcast Voice"}]. Names and settings: au_effects.');
const shelf = z.object({ freq: z.number().optional(), gain: z.number() });
const points = z.array(z.tuple([z.number(), z.number()])).describe("[[seconds, value], ...]");
const strip = {
  name: z.string().optional(), volume: z.number().max(15).optional().describe("dB."), pan: z.number().min(-100).max(100).optional(), mute: z.boolean().optional(),
  effects: effects.optional(), volumePoints: points.optional(), panPoints: points.optional(),
};
const trackOnly = {
  solo: z.boolean().optional(), output: z.string().optional().describe('Bus name or "Mix".'),
  sends: z.array(z.object({ bus: z.string(), volume: z.number().optional() })).max(16).optional(),
  eq: z.object({ highPass: z.number().optional(), lowPass: z.number().optional(), lowShelf: shelf.optional(), highShelf: shelf.optional(), bands: z.array(z.object({ freq: z.number(), gain: z.number(), q: z.number().optional() })).max(5).optional() }).nullable().optional().describe("Hz and dB; null switches it off."),
};
const fades = { fadeIn: z.number().min(0).optional(), fadeOut: z.number().min(0).optional() };
const format = { sampleRate: z.number().int().min(6000).max(192000).optional(), bitDepth: z.union([z.literal(16), z.literal(24), z.literal(32)]).optional(), channels: z.union([z.literal(1), z.literal(2)]).optional() };
const lufs = z.number().min(-50).max(-5).optional().describe("Set the loudness, e.g. -16 podcast, -14 streaming, -23 broadcast.");
const timeout = z.number().int().min(10).max(3600).default(300);

export function registerAuditionTools(server: McpServer, bridge = new AuditionBridge()) {
  const work = new AuditionWork(bridge);
  const write = async (op: string, args: Record<string, unknown>) => receipt(await bridge.call(op, args, { write: true }));

  registerAppTools(server, {
    prefix: "au", label: "Audition", windows: AU_WINDOWS, env: "AU_MCP_EXECUTABLE", host: auditionHost, bridge, scriptOffEnv: "AU_MCP_DISABLE_SCRIPT",
    scriptNote: "Times are in samples; Audition finishes edits, saves and document switches after the script ends.",
  });

  server.registerTool("au_document_info", {
    title: "Document info",
    description: "An audio file's length, format and markers, or a session's tracks, clips and markers. mix:true adds volume, pan, EQ, effects, sends and fades, read from the session's saved file.",
    inputSchema: { doc, mix: z.boolean().default(false) },
    annotations: READ,
  }, handle(async (a) => {
    const info = await bridge.call<Record<string, unknown>>("documentInfo", a);
    return ok(a.mix ? { ...info, mix: (await work.readSession(a.doc)).session.describe() } : info);
  }));

  server.registerTool("au_open", {
    title: "Open a file",
    description: "Open an audio file, video soundtrack or .sesx session.",
    inputSchema: { path: absPath },
    annotations: WRITE,
  }, handle(async (a) => receipt(await work.open(a.path))));

  server.registerTool("au_save", {
    title: "Save",
    description: "Save a session (.sesx) or audio file (.wav .aif .flac .mp3 .ogg .ape .aac .wma), in place or to a new path, which the document then becomes; copy:true writes a copy instead and can convert the format. The file is checked on disk.",
    inputSchema: { doc, path: absPath.optional(), copy: z.boolean().default(false), ...format },
    annotations: DESTRUCTIVE,
  }, handle(async ({ doc: d, path: p, ...o }) => {
    if (o.copy && !p) throw new Error("Pass a path for the copy.");
    return receipt(await work.save(d, p, o));
  }));

  server.registerTool("au_close", {
    title: "Close",
    description: "Close a document. Refuses when it has unsaved changes unless discard is true.",
    inputSchema: { doc, discard: z.boolean().default(false) },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => write("close", a)));

  server.registerTool("au_new_session", {
    title: "Build a session",
    description: "Write a complete multitrack session and open it: tracks and buses with clips, levels, pan, EQ, effects, sends, fades and automation in one call. Times in seconds, levels in dB. Volume points: seconds on the timeline for tracks, from the clip's start for clips.",
    inputSchema: {
      path: absPath.describe("New .sesx file."),
      sampleRate: z.number().int().default(48000), bitDepth: z.union([z.literal(16), z.literal(24), z.literal(32)]).default(32),
      tracks: z.array(z.object({
        type: z.enum(["audio", "bus"]).optional(), ...strip, ...trackOnly,
        clips: z.array(z.object({ file: absPath, start: z.number().min(0).optional(), in: z.number().min(0).optional().describe("Trim: seconds into the file."), out: z.number().optional(), ...strip, ...fades })).optional(),
      })).min(1),
      master: z.object({ volume: strip.volume, effects: effects.optional(), eq: trackOnly.eq }).optional(),
    },
    annotations: WRITE,
  }, handle(async (a) => {
    if (path.extname(a.path).toLowerCase() !== ".sesx") throw new Error("The path must end in .sesx.");
    if (fs.existsSync(a.path)) throw new Error(`${a.path} exists. Choose a new name, or change it with au_mix.`);
    const presets = await work.presets(), s = newSession({ sampleRate: a.sampleRate, bitDepth: a.bitDepth, channels: "stereo" }, () => presets);
    const specs = a.tracks as TrackSpec[], files = new Map<string, SourceFile>(), opened: string[] = [];
    for (const c of specs.flatMap((t) => t.clips ?? [])) {
      if (files.has(c.file)) continue;
      const src = await work.source(c.file);
      if (src.opened) opened.push(src.id);
      if (src.sampleRate !== a.sampleRate) throw new Error(`${path.basename(c.file)} is ${src.sampleRate} Hz and the session ${a.sampleRate} Hz. Use sampleRate ${src.sampleRate}, or convert it with au_save (copy, sampleRate).`);
      files.set(c.file, src);
    }
    // Buses first, so tracks can be routed to them; the order in the session stays as given.
    const made = specs.map((t) => s.addTrack({ type: t.type, name: t.name }));
    specs.forEach((t, i) => {
      const { clips, name: _n, type: _t, ...rest } = t;
      s.set(made[i], rest);
      for (const c of clips ?? []) s.addClip(made[i], c, files.get(c.file)!);
    });
    if (a.master) s.set(s.track("Mix"), a.master);
    fs.writeFileSync(a.path, s.toString());
    if (opened.length) await work.close(...opened); // the session brings its own copies
    const d = await work.open(a.path);
    return receipt({ ...d, ...(await compare(work, s.describe(), d.id)) });
  }));

  server.registerTool("au_mix", {
    title: "Mix: levels, EQ, effects, fades",
    description: "Change what Audition's scripting can't: volume, pan, EQ, effects, sends, routing, fades and automation of tracks (or a clip). Works on the saved session file, writes the result to a new .sesx and opens it; the original stays as it is.",
    inputSchema: {
      session: ref.optional().describe(".sesx path, or an open saved session; default: the active one."),
      path: absPath.describe("New .sesx file."),
      changes: z.array(z.object({ track: ref.describe('Name or 0-based index; "Mix" is the master.'), clip: ref.optional().describe("Change this clip of the track instead."), ...strip, ...trackOnly, ...fades, addEffects: z.boolean().optional().describe("Add to the rack instead of replacing it.") })).min(1),
    },
    annotations: WRITE,
  }, handle(async (a) => {
    if (path.extname(a.path).toLowerCase() !== ".sesx" || fs.existsSync(a.path)) throw new Error("path must be a new .sesx file.");
    const { file, session: s } = await work.readSession(a.session);
    for (const { track, clip, addEffects, ...c } of a.changes) {
      const t = s.track(track);
      s.set(clip === undefined ? t : s.clip(t, clip), { ...c, replaceEffects: !addEffects } as Parameters<typeof s.set>[1]);
    }
    s.moved(path.dirname(file), path.dirname(a.path));
    fs.writeFileSync(a.path, s.toString());
    const d = await work.open(a.path);
    return receipt({ ...d, from: file, ...(await compare(work, s.describe(), d.id)) });
  }));

  server.registerTool("au_effects", {
    title: "Effects and presets",
    description: "List Audition's effects, or one effect's settings, defaults, units and presets. Settings are 0-1 as Audition stores them; those with a known unit also take text such as \"-3 dB\" or \"120 Hz\". racks:true lists the rack presets (whole chains).",
    inputSchema: { effect: z.string().optional(), racks: z.boolean().default(false) },
    annotations: READ,
  }, handle(async (a) => {
    const presets = await work.presets();
    if (a.racks) return ok({ rackPresets: presets.filter((p) => !p.effect).map((p) => ({ name: p.name, effects: p.slots.map((s) => s.name) })) });
    if (!a.effect) return ok({ effects: EFFECTS.map((e) => ({ name: e.name, ...(e.params.length ? {} : { settings: "presets only" }), ...(presets.some((p) => p.effect === e.id) ? { presets: presets.filter((p) => p.effect === e.id).length } : {}) })) });
    const e = findEffect(a.effect);
    return ok({
      name: e.name, presets: presets.filter((p) => p.effect === e.id).map((p) => p.name),
      settings: e.params.length ? e.params.map(([, name, value]) => { const r = rangeOf(e.name, name); return { name, default: value, ...(r ? { range: `${r[0]} to ${r[1]} ${r[2]}` } : {}) }; })
        : "Audition keeps these in a private block: it runs with its defaults or a preset.",
    });
  }));

  server.registerTool("au_process", {
    title: "Process files: effects and loudness",
    description: "Run audio through effects or a rack preset and/or to a loudness target, and save new files (.wav, .mp3, .flac ...). One file with out, or several with files and outDir (about 15 s each). Reports loudness before and after (needs ffmpeg).",
    inputSchema: {
      file: absPath.optional(), out: absPath.optional(), files: z.array(absPath).min(1).max(50).optional(), outDir: absPath.optional(), extension: z.enum([".wav", ".aif", ".flac", ".mp3", ".ogg", ".aac"]).optional().describe("With outDir; default .wav."),
      effects: effects.optional(), volume: z.number().min(-60).max(40).optional().describe("dB, after the effects."), targetLufs: lufs, ceiling: z.number().min(-20).max(0).default(-1).describe("Highest true peak in dB; limits only if needed."), ...format, timeoutSeconds: timeout,
    },
    annotations: WRITE,
  }, handle(async ({ file, out, files, outDir, extension, effects: fx, timeoutSeconds, ...o }) => {
    if (!fx?.length && o.targetLufs === undefined && o.volume === undefined) throw new Error("Pass effects, targetLufs or volume.");
    if (o.volume !== undefined && o.targetLufs !== undefined) throw new Error("Pass volume or targetLufs, not both.");
    if (!!file === !!files || !!file !== !!out || !!files !== !!outDir) throw new Error("Pass file and out, or files and outDir.");
    const opts = { ...o, timeoutMs: timeoutSeconds * 1000 };
    if (file && out) {
      if (fs.existsSync(out)) throw new Error(`${out} exists. Choose a new name.`);
      return receipt(await work.process(file, out, fx ?? [], opts));
    }
    const jobs = files!.map((f) => ({ f, to: path.join(outDir!, path.basename(f, path.extname(f)) + (extension ?? ".wav")) }));
    const taken = jobs.filter((j, i) => fs.existsSync(j.to) || jobs.some((k, n) => n < i && k.to.toLowerCase() === j.to.toLowerCase())).map((j) => j.to);
    if (taken.length) throw new Error(`These would be overwritten: ${taken.join(", ")}. Choose another outDir.`);
    fs.mkdirSync(outDir!, { recursive: true });
    const rc = { applied: [] as string[], failed: [] as unknown[], mismatches: [] as unknown[], files: [] as unknown[] };
    for (const { f, to } of jobs) {
      try {
        const r = await work.process(f, to, fx ?? [], opts);
        rc.applied.push(path.basename(f)); rc.mismatches.push(...r.mismatches);
        rc.files.push({ path: r.path, before: r.before, after: r.after });
      } catch (e) {
        rc.failed.push({ what: path.basename(f), error: (e as Error).message });
        if (!(await auditionHost.find(true))?.running) { rc.failed.push({ what: "the rest", error: "Audition is not running any more." }); break; }
      }
    }
    return receipt(rc);
  }));

  server.registerTool("au_trim_silence", {
    title: "Shorten pauses",
    description: "Cut long pauses from an audio file and save the result as a new file. Lists what was cut. Needs ffmpeg.",
    inputSchema: {
      file: absPath, out: absPath, minSilence: z.number().min(0.1).default(0.7).describe("Shorter pauses stay as they are."), keep: z.number().min(0).max(5).default(0.3).describe("Seconds of each pause to leave."),
      silenceDb: z.number().optional().describe("Default automatic."), effects: effects.optional(), targetLufs: lufs, timeoutSeconds: timeout,
    },
    annotations: WRITE,
  }, handle(async (a) => {
    requireFfmpeg();
    if (fs.existsSync(a.out)) throw new Error(`${a.out} exists. Choose a new name.`);
    if (a.keep >= a.minSilence) throw new Error("keep must be shorter than minSilence.");
    const src = await work.source(a.file), pcm = await decodePcm(a.file, { rate: 16000 });
    const f = findSilence(pcm, 16000, { thresholdDb: a.silenceDb, minSilence: a.minSilence, padding: a.keep / 2 });
    if (!f.silences.length) { if (src.opened) await work.close(src.id); return ok({ cuts: 0, note: `No pause of ${a.minSilence} s or more, so nothing was written.`, thresholdDb: f.thresholdDb }); }
    const keep = keptAfterCuts(f.silences, src.seconds).filter((k) => k.end - k.start > 0.011);
    if (!keep.length) throw new Error("The whole file counts as silence. Pass a lower silenceDb.");
    if (keep.length > 1000) throw new Error(`${keep.length} pieces are too many. Raise minSilence.`);
    const r = await work.process(a.file, a.out, a.effects ?? [], { keep, targetLufs: a.targetLufs, timeoutMs: a.timeoutSeconds * 1000 });
    if (src.opened) await work.close(src.id).catch(() => undefined);
    return receipt({ ...r, was: src.seconds, cuts: f.silences.length, thresholdDb: f.thresholdDb, cut: f.silences.slice(0, 100) });
  }));

  server.registerTool("au_duck", {
    title: "Lower music under speech",
    description: "Find the speech on the voice tracks of a session and write volume automation that dips the music tracks under it. Saves a new .sesx and opens it. Needs ffmpeg.",
    inputSchema: {
      session: ref.optional().describe(".sesx path, or an open saved session; default: the active one."), path: absPath.describe("New .sesx file."),
      voice: z.array(ref).min(1).describe("Track names or indexes."), music: z.array(ref).min(1), by: z.number().min(1).max(60).default(12).describe("dB to lower."),
      attack: z.number().min(0.01).max(5).default(0.3), release: z.number().min(0.01).max(10).default(0.8), minGap: z.number().min(0).max(30).default(1).describe("Stay down in shorter pauses, seconds."), silenceDb: z.number().optional(),
    },
    annotations: WRITE,
  }, handle(async (a) => {
    requireFfmpeg();
    if (path.extname(a.path).toLowerCase() !== ".sesx" || fs.existsSync(a.path)) throw new Error("path must be a new .sesx file.");
    const { file, session: s } = await work.readSession(a.session), folder = path.dirname(file);
    const speech = [];
    for (const v of a.voice) for (const c of s.sources(s.track(v), folder)) {
      const found = findSilence(await decodePcm(c.file, { start: c.from, duration: c.seconds, rate: 16000 }), 16000, { thresholdDb: a.silenceDb, minSilence: 0.4, padding: 0.05 });
      for (const r of found.speech) speech.push({ start: c.start + r.start, end: Math.min(c.start + r.end, c.start + c.seconds) });
    }
    if (!speech.length) throw new Error("No speech was found on the voice tracks.");
    const heard = normalizeRanges(speech, 0, Infinity), all = s.describe().tracks;
    let ranges: { start: number; end: number }[] = [];
    for (const m of a.music) {
      const t = s.track(m), now = all.find((x) => x.name === s.nameOf(t) && s.track(x.index) === t)!, clips = s.sources(t, folder);
      if (!clips.length) throw new Error(`"${now.name}" has no clips.`);
      if ("volumePoints" in now) throw new Error(`"${now.name}" already has volume automation, which this would replace. Remove it or lower its clips instead.`);
      if (typeof now.volume !== "number") throw new Error(`"${now.name}" is silent.`);
      const end = Math.max(...clips.map((c) => c.start + c.seconds)), d = duckKeyframes(heard, 0, end, { duckDb: now.volume - a.by, baseDb: now.volume, attack: a.attack, release: a.release, minGap: a.minGap });
      if (!d.keyframes.length) throw new Error(`The speech and "${now.name}" never play at the same time.`);
      s.set(t, { volumePoints: d.keyframes.map((k): [number, number] => [k.time, k.db]) });
      ranges = d.ranges;
    }
    s.moved(folder, path.dirname(a.path));
    fs.writeFileSync(a.path, s.toString());
    const d = await work.open(a.path);
    return receipt({ ...d, from: file, lowered: ranges, ...(await compare(work, s.describe(), d.id)) });
  }));

  server.registerTool("au_mixdown", {
    title: "Mix down a session",
    description: "Mix a session to one audio file. Without path the mix opens as a new, unsaved document. Reports loudness (needs ffmpeg).",
    inputSchema: { doc, path: absPath.optional(), selectedClips: z.boolean().default(false), keepOpen: z.boolean().default(false), ...format, timeoutSeconds: timeout },
    annotations: WRITE,
  }, handle(async (a) => {
    if (a.path && fs.existsSync(a.path)) throw new Error(`${a.path} exists. Choose a new name.`);
    const session = await work.activate(a.doc);
    const m = await work.mixdown(session.id, a.selectedClips, a.timeoutSeconds * 1000);
    if (!a.path) return receipt(m);
    const saved = await work.save(m.id, a.path, { sampleRate: a.sampleRate, bitDepth: a.bitDepth, channels: a.channels });
    if (!a.keepOpen) { await work.close(m.id); await work.activate(session.id); }
    return receipt({ ...saved, seconds: m.seconds, loudness: await loudness(a.path) });
  }));

  server.registerTool("au_tracks", {
    title: "Tracks",
    description: "Add, remove or change (name, mute, solo, arm) a track in the open session.",
    inputSchema: {
      doc, op: z.enum(["add", "remove", "set"]), track: ref.optional(), type: z.enum(["audio", "bus"]).optional(), channels: z.union([z.literal(1), z.literal(2), z.literal(6)]).optional(),
      name: z.string().optional(), mute: z.boolean().optional(), solo: z.boolean().optional(), armed: z.boolean().optional(), withClips: z.boolean().optional().describe("remove: even if it has clips."),
    },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    const rc = await bridge.call<{ applied: string[]; failed: unknown[]; mismatches: unknown[]; removed?: number }>("tracks", a, { write: true });
    if (a.op !== "remove") return receipt(rc);
    const { tracks } = await bridge.call<{ tracks: { id: number; name: string }[] }>("documentInfo", { doc: a.doc });
    if (tracks.some((t) => t.id === rc.removed)) rc.mismatches.push({ what: "track", want: "removed", got: "still there" });
    return receipt({ ...rc, tracks: tracks.map((t) => t.name) });
  }));

  server.registerTool("au_clips", {
    title: "Clips",
    description: "Add an open audio file to a track at a time, move, remove or select a clip in the open session. Trims and fades: au_new_session, au_mix.",
    inputSchema: { doc, op: z.enum(["add", "move", "remove", "select"]), track: ref, clip: ref.optional(), source: ref.optional().describe("add: the open audio document."), start: z.number().min(0).optional().describe("Seconds.") },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => write("clips", a)));

  server.registerTool("au_markers", {
    title: "Markers",
    description: "Add markers or ranges (seconds) to an audio file or session, or remove some (names or indexes from au_document_info) or all.",
    inputSchema: { doc, remove: z.union([z.literal("all"), z.array(ref).min(1)]).optional(), markers: z.array(z.object({ start: z.number().min(0), duration: z.number().min(0).optional(), name: z.string().optional(), description: z.string().optional(), type: z.enum(["Cue", "CD Track", "Subclip", "Cart Timer"]).optional() })).min(1).optional() },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    if (!a.markers === !a.remove) throw new Error("Pass markers or remove.");
    if (a.remove) {
      // Audition can only delete them all from a script: put the others back.
      const d = await work.activate(a.doc), read = async () => (await bridge.call<{ markers: { index: number; name: string; start: number; duration?: number; type: string; description?: string }[] }>("documentInfo", { doc: d.id })).markers;
      const old = await read(), gone = (m: (typeof old)[0]) => a.remove === "all" || (a.remove as (string | number)[]).some((x) => (typeof x === "number" ? x === m.index : x === m.name));
      const keep = old.filter((m) => !gone(m)), missing = a.remove === "all" ? [] : a.remove.filter((x) => !old.some((m) => x === m.index || x === m.name));
      if (missing.length) throw new Error(`No marker ${missing.join(", ")}. Markers: ${old.map((m) => `${m.index} ${m.name}`).join(", ") || "none"}.`);
      if (!old.length) return ok({ removed: 0, markers: [] });
      await bridge.call("command", { doc: d.id, id: "Edit.DeleteAllMarkers" }, { write: true });
      if (keep.length) await bridge.call("addMarkers", { doc: d.id, markers: keep.map((m) => ({ ...m, type: { cue: "Cue", "cd track": "CD Track", subclip: "Subclip", "cart timer": "Cart Timer" }[m.type.toLowerCase()] ?? m.type })) }, { write: true });
      const now = await read();
      return receipt({ applied: ["remove"], failed: [], mismatches: now.length === keep.length ? [] : [{ what: "markers", want: keep.length, got: now.length }], removed: old.length - now.length, markers: now });
    }
    const rc = await bridge.call<{ applied: string[]; failed: unknown[]; mismatches: unknown[]; countBefore: number }>("addMarkers", a, { write: true });
    const now = (await bridge.call<{ markers: { start: number; name: string }[] }>("documentInfo", { doc: a.doc })).markers, { countBefore, ...rest } = rc;
    if (now.length !== countBefore + rc.applied.length) rc.mismatches.push({ what: "markers", want: countBefore + rc.applied.length, got: now.length });
    return receipt({ ...rest, markers: now });
  }));

  server.registerTool("au_command", {
    title: "Run a menu command",
    description: "Run one of Audition's 600 menu commands on a document, on a time range (effects and favorites: the whole file unless start and end are given): Edit.Cut, Edit.Copy, Edit.Paste, Edit.Delete, Edit.Crop, Edit.Undo, Effects.Silence, Effects.Reverse, Effects.Invert ... op list searches them; op favorite runs a favorite by name. Commands that open a dialog wait for the user; to process with settings use au_process.",
    inputSchema: { op: z.enum(["run", "list", "favorite"]).default("run"), doc, command: z.string().optional().describe("run: command id. list: search text. favorite: its name."), start: z.number().min(0).optional(), end: z.number().min(0).optional(), useSelection: z.boolean().default(false).describe("Use what is selected in Audition instead of the whole file.") },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    if (a.op === "list") return ok(await bridge.call("commands", { search: a.command ?? "" }));
    if (!a.command) throw new Error("Pass a command.");
    const before = await work.activate(a.doc), id = before.id;
    if ((a.start === undefined) !== (a.end === undefined)) throw new Error("Pass both start and end.");
    // A selection left over from earlier would limit an effect to it without a word.
    const whole = a.start === undefined && !a.useSelection && before.type === "audio" && (a.op === "favorite" || (/^Effects\./.test(a.command) && !/Generate/i.test(a.command)));
    if (whole) await bridge.call("select", { doc: id, start: 0, end: before.seconds }, { write: true });
    if (a.start !== undefined) {
      if (a.end! <= a.start || a.end! > (before.seconds ?? 0) + 0.001) throw new Error(`The range must lie inside 0 to ${before.seconds} s.`);
      await bridge.call("select", { doc: id, start: a.start, end: a.end }, { write: true });
    }
    await bridge.call(a.op === "favorite" ? "favorite" : "command", a.op === "favorite" ? { doc: id, name: a.command } : { doc: id, id: a.command }, { write: true });
    if (/^(File\.Close|File\.Quit)/.test(a.command)) return ok({ ran: a.command });
    const after = before.type === "audio" ? await work.settle(id) : await work.brief(id);
    return ok({ ran: a.command, range: whole ? "whole file" : a.start !== undefined ? [a.start, a.end] : "current selection", before: { seconds: before.seconds, dirty: before.dirty }, after: { seconds: after.seconds, dirty: after.dirty }, active: (await work.status()).documents.find((d) => d.active)?.name });
  }));

  server.registerTool("au_transport", {
    title: "Play, stop, record",
    description: "play, pause, stop, record (onto armed tracks, or into the open audio file) or seek; set loop.",
    inputSchema: { op: z.enum(["play", "pause", "stop", "record", "seek"]), doc, at: z.number().min(0).optional().describe("Playhead, seconds."), loop: z.boolean().optional() },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    await work.activate(a.doc);
    await bridge.call("transport", a, { write: true });
    return ok(await bridge.call("transportState", { doc: a.doc }));
  }));

  server.registerTool("au_analyze", {
    title: "Measure audio",
    description: "Loudness (LUFS), true peak and silent parts of an audio file, or of an open saved document. Needs ffmpeg.",
    inputSchema: { file: absPath.optional(), doc, silenceDb: z.number().optional().describe("Silence threshold; default automatic."), minSilence: z.number().min(0.05).default(0.5) },
    annotations: READ,
  }, handle(async (a) => {
    const file = a.file ?? (await work.brief(a.doc)).path;
    if (!file) throw new Error("That document has never been saved.");
    const l = await loudness(file), rate = 16000, pcm = await decodePcm(file, { rate });
    return ok({ file, loudness: l, ...findSilence(pcm, rate, { thresholdDb: a.silenceDb, minSilence: a.minSilence, padding: 0 }) });
  }));
}

/** Audition opened our file: does it have the tracks and clips we wrote? */
async function compare(work: AuditionWork, want: ReturnType<ReturnType<typeof newSession>["describe"]>, id: string) {
  const got = await work.bridge.call<{ tracks: { name: string; type: string; clips?: { start: number; duration: number }[] }[] }>("documentInfo", { doc: id });
  const mismatches: unknown[] = [];
  if (got.tracks.length !== want.tracks.length) mismatches.push({ what: "tracks", want: want.tracks.length, got: got.tracks.length });
  want.tracks.forEach((w, i) => {
    const g = got.tracks[i];
    if (!g) return;
    if (g.name !== w.name || g.type !== w.type) mismatches.push({ what: `track ${i}`, want: w.name, got: g.name });
    const wc = (w as { clips?: { start: number; duration: number }[] }).clips ?? [], gc = g.clips ?? [];
    if (wc.length !== gc.length) mismatches.push({ what: `clips on ${w.name}`, want: wc.length, got: gc.length });
    wc.forEach((c, k) => { if (gc[k] && (Math.abs(gc[k].start - c.start) > 0.001 || Math.abs(gc[k].duration - c.duration) > 0.001)) mismatches.push({ what: `${w.name} clip ${k}`, want: [c.start, c.duration], got: [gc[k].start, gc[k].duration] }); });
  });
  const short = <T extends { effects?: { effect: string }[] }>(x: T) => (x.effects ? { ...x, effects: x.effects.map((e) => e.effect) } : x);
  return { applied: ["session"], failed: [], mismatches, tracks: want.tracks.map((t) => ({ ...short(t), ...("clips" in t ? { clips: (t.clips as { effects?: { effect: string }[] }[]).map(short) } : {}) })) };
}
