import * as fs from "node:fs";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { absPath, DESTRUCTIVE, READ, registerAppTools, WRITE } from "../../core/app-tools.js";
import { findSilence, decodePcm } from "../../core/audio.js";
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
    title: "Process a file with effects",
    description: "Run an audio file through a chain of effects or a rack preset and save the result as a new file (.wav, .mp3, .flac ...). Reports loudness before and after (needs ffmpeg).",
    inputSchema: { file: absPath, out: absPath, effects, volume: z.number().max(15).optional().describe("dB, after the effects."), ...format, timeoutSeconds: timeout },
    annotations: WRITE,
  }, handle(async ({ file, out, effects: fx, timeoutSeconds, ...o }) => {
    if (fs.existsSync(out)) throw new Error(`${out} exists. Choose a new name.`);
    return receipt(await work.process(file, out, fx, { ...o, timeoutMs: timeoutSeconds * 1000 }));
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
    title: "Add markers",
    description: "Add markers or ranges (seconds) to an audio file or session. Read them with au_document_info.",
    inputSchema: { doc, markers: z.array(z.object({ start: z.number().min(0), duration: z.number().min(0).optional(), name: z.string().optional(), description: z.string().optional(), type: z.enum(["Cue", "CD Track", "Subclip", "Cart Timer"]).optional() })).min(1) },
    annotations: WRITE,
  }, handle(async (a) => {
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
