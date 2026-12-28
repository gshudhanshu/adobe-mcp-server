// Audio-driven editing for Premiere: silence and beat analysis, jump cuts, edit by transcript,
// music ducking, syncing clips by their sound, and vertical / square versions.
// The analysis runs in this server (ffmpeg + src/core/audio.ts); Premiere only applies the result.
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  decodePcm, duckKeyframes, findBeats, findOffset, findSilence, invert, keptAfterCuts, measureLoudness,
  normalizeRanges, requireFfmpeg, type Range, type SilenceOpts,
} from "../../core/audio.js";
import type { Hub } from "../../core/hub.js";
import { PLUGIN_APPS, waitForPlugin } from "../../core/plugin-start.js";
import { handle, ok, receipt } from "../../core/respond.js";

const APP = "premiere";
const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const RATE = 8000;
const LIST_MAX = 400;

type Clip = { track: string; index: number; name: string; start: number; end: number; inPoint: number; outPoint: number; itemId?: string; disabled?: boolean };
type SeqInfo = { id: string; name: string; duration?: number; width?: number; height?: number; clips: Clip[] };

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const cap = <T>(a: T[]) => (a.length > LIST_MAX ? { list: a.slice(0, LIST_MAX), truncated: a.length } : { list: a });

const sequence = z.string().optional().describe("Sequence id or exact name; omit for the open sequence.");
const clipRef = z.object({
  track: z.string().regex(/^[VAva]\d+$/),
  start: z.number().optional(),
  index: z.number().int().positive().optional(),
}).describe('A timeline clip, e.g. { track: "A1", start: 0 }.');
const silence = z.object({
  thresholdDb: z.number().min(-90).max(0).optional().describe("Quieter than this (dBFS) is silence. Default: picked from the recording."),
  minSilence: z.number().min(0.05).optional().describe("Shortest pause to count, seconds (default 0.5)."),
  padding: z.number().min(0).optional().describe("Seconds of pause kept next to speech (default 0.12)."),
}).describe("Silence detection settings.");
const ranges = z.array(z.object({ start: z.number().min(0), end: z.number().min(0) }));

export function registerPremiereAudioTools(server: McpServer, hub: Hub) {
  const call = async (cmd: string, args: Record<string, unknown>, timeoutMs = 120_000) => {
    await waitForPlugin(hub, PLUGIN_APPS.premiere);
    return (await hub.call(APP, cmd, args, timeoutMs)) as Record<string, unknown>;
  };

  const mediaPath = async (itemId: string) => {
    const m = await call("media", { itemId, op: "info" });
    if (!m.path) throw new Error(`Project item ${itemId} has no media file (sequences, graphics and titles have none).`);
    if (m.offline) throw new Error(`The media of ${m.name} is offline. Relink it first (pr_media).`);
    return m.path as string;
  };

  const sequenceInfo = async (seq?: string): Promise<SeqInfo> => {
    const clips: Clip[] = [];
    let offset = 0, head: Record<string, unknown> = {};
    for (;;) {
      const r = await call("sequenceInfo", { sequence: seq, markers: false, offset, limit: 1000 }, 120_000);
      head = r;
      clips.push(...(r.clips as Clip[]));
      if (typeof r.nextOffset !== "number") break;
      offset = r.nextOffset;
    }
    const end = clips.reduce((m, c) => Math.max(m, c.end ?? 0), 0);
    return { id: head.id as string, name: head.name as string, duration: (head.duration as number) ?? end, width: head.width as number, height: head.height as number, clips };
  };

  /** Speech on the given audio tracks, in timeline seconds, from each clip's own media. */
  const timelineSpeech = async (info: SeqInfo, tracks: string[], opts: SilenceOpts) => {
    const want = new Set(tracks.map((t) => t.toUpperCase()));
    const speech: Range[] = [];
    const skipped: unknown[] = [];
    const thresholds: number[] = [];
    for (const c of info.clips) {
      if (!want.has(c.track) || c.disabled) continue;
      if (!c.itemId) { skipped.push({ track: c.track, start: c.start, problem: "no project item" }); continue; }
      let file: string;
      try { file = await mediaPath(c.itemId); } catch (e) { skipped.push({ track: c.track, start: c.start, problem: (e as Error).message }); continue; }
      const len = c.end - c.start;
      const pcm = await decodePcm(file, { start: c.inPoint, duration: len, rate: RATE });
      const r = findSilence(pcm, RATE, opts);
      thresholds.push(r.thresholdDb);
      for (const s of r.speech) speech.push({ start: c.start + s.start, end: Math.min(c.end, c.start + s.end) });
    }
    return { speech: normalizeRanges(speech, 0, Infinity), skipped, thresholds };
  };

  /** Transcript words of a project item, in source seconds. */
  const transcriptWords = async (itemId: string) => {
    const words: { text: string; start: number; end: number }[] = [];
    let offset = 0;
    for (;;) {
      const r = await call("transcript", { itemId, words: true, offset, limit: 1000 }, 120_000);
      if (!r.hasTranscript) throw new Error(`Clip ${itemId} has no transcript yet. Create one with pr_transcript (transcribe: true) first.`);
      for (const s of (r.segments as { words?: { text: string; start: number | null; end: number | null }[] }[])) {
        for (const w of s.words ?? []) if (w.start !== null && w.end !== null) words.push({ text: w.text, start: w.start, end: w.end });
      }
      if (typeof r.nextOffset !== "number") break;
      offset = r.nextOffset;
    }
    if (!words.length) throw new Error("The transcript has no word timings.");
    return words;
  };

  const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, "");
  /** Ranges of the words/phrases to remove, in source seconds. */
  const wordRanges = (words: { text: string; start: number; end: number }[], remove: string[]) => {
    const phrases = remove.map((p) => p.split(/\s+/).map(norm).filter(Boolean)).filter((p) => p.length);
    const toks = words.map((w) => norm(w.text));
    const out: (Range & { text: string })[] = [];
    for (let i = 0; i < words.length; i++) {
      for (const ph of phrases) {
        if (ph.every((t, k) => toks[i + k] === t)) {
          out.push({ start: words[i].start, end: words[i + ph.length - 1].end, text: words.slice(i, i + ph.length).map((w) => w.text).join(" ") });
        }
      }
    }
    return out;
  };

  // ------------------------------------------------------------------ analysis
  server.registerTool(
    "pr_analyze_audio",
    {
      title: "Analyze audio: silence, beats, loudness",
      description:
        "Find pauses and speech, beats and tempo, or loudness (LUFS, true peak) in a clip's media (itemId), any file (path), or the clips on a sequence's audio track (times are then on the timeline). markers: true adds sequence markers at beats or pauses. Needs ffmpeg.",
      inputSchema: {
        itemId: z.string().optional(),
        path: z.string().optional().describe("Absolute path of any audio or video file, e.g. an export to check."),
        sequence,
        track: z.string().regex(/^[Aa]\d+$/).optional().describe("With a sequence: the audio track (default A1)."),
        analyses: z.array(z.enum(["silence", "beats", "loudness"])).default(["silence"]),
        silence: silence.optional(),
        sensitivity: z.number().min(0).max(1).optional().describe("Beats: 0-1, higher finds more onsets (default 0.5)."),
        markers: z.boolean().default(false).describe("Sequence only: add markers at beats (or at pauses)."),
      },
      annotations: { ...WRITE },
    },
    handle(async (args) => {
      requireFfmpeg();
      const sources = [args.itemId, args.path, args.sequence !== undefined || args.track ? "seq" : undefined].filter(Boolean).length;
      if (sources > 1) throw new Error("Give one of itemId, path or sequence/track.");
      const out: Record<string, unknown> = {};
      const want = new Set(args.analyses);
      if (args.itemId || args.path) {
        const file = args.path ?? (await mediaPath(args.itemId!));
        if (args.path && !path.isAbsolute(args.path)) throw new Error("path must be absolute.");
        out.file = file;
        if (want.has("loudness")) out.loudness = await measureLoudness(file);
        if (want.has("silence") || want.has("beats")) {
          const pcm = await decodePcm(file, { rate: want.has("beats") ? 22050 : RATE });
          const rate = want.has("beats") ? 22050 : RATE;
          if (want.has("silence")) {
            const r = findSilence(pcm, rate, args.silence ?? {});
            const s = cap(r.silences), sp = cap(r.speech);
            out.silence = { duration: r.duration, thresholdDb: r.thresholdDb, noiseFloorDb: r.noiseFloorDb, silentSeconds: r3(r.silences.reduce((t, x) => t + x.end - x.start, 0)), silences: s.list, speech: sp.list, truncated: s.truncated };
          }
          if (want.has("beats")) {
            const b = findBeats(pcm, rate, { sensitivity: args.sensitivity });
            out.beats = { bpm: b.bpm, confidence: b.confidence, count: b.beats.length, beats: cap(b.beats).list, onsets: cap(b.onsets).list, truncated: b.beats.length > LIST_MAX ? b.beats.length : undefined };
          }
        }
        if (args.markers) out.hint = "markers needs a sequence: analyze the sequence's track instead.";
        out.times = "seconds from the start of the media";
        return ok(out);
      }
      // A sequence track: analyze each clip's media and map it onto the timeline.
      const info = await sequenceInfo(args.sequence);
      const track = (args.track ?? "A1").toUpperCase();
      const clips = info.clips.filter((c) => c.track === track && !c.disabled);
      if (!clips.length) throw new Error(`Track ${track} of "${info.name}" has no clips.`);
      out.sequence = { id: info.id, name: info.name };
      out.track = track;
      out.times = "seconds on the timeline";
      const beatsAll: number[] = [], perClip: unknown[] = [];
      let silences: Range[] = [];
      if (want.has("silence")) {
        const sp = await timelineSpeech(info, [track], args.silence ?? {});
        const end = Math.max(...clips.map((c) => c.end));
        silences = invert(sp.speech, 0, end);
        out.silence = { silences: cap(silences).list, speech: cap(sp.speech).list, silentSeconds: r3(silences.reduce((t, x) => t + x.end - x.start, 0)), thresholdDb: sp.thresholds, skipped: sp.skipped.length ? sp.skipped : undefined };
      }
      for (const c of clips) {
        if (!c.itemId) continue;
        const file = await mediaPath(c.itemId).catch(() => null);
        if (!file) continue;
        const len = c.end - c.start;
        const entry: Record<string, unknown> = { start: c.start, name: c.name };
        if (want.has("loudness")) entry.loudness = await measureLoudness(file, { start: c.inPoint, duration: len });
        if (want.has("beats")) {
          const b = findBeats(await decodePcm(file, { start: c.inPoint, duration: len, rate: 22050 }), 22050, { sensitivity: args.sensitivity });
          entry.bpm = b.bpm;
          for (const t of b.beats) beatsAll.push(r3(c.start + t));
        }
        if (Object.keys(entry).length > 2) perClip.push(entry);
      }
      if (perClip.length) out.clips = perClip;
      if (want.has("beats")) out.beats = { count: beatsAll.length, beats: cap(beatsAll).list, truncated: beatsAll.length > LIST_MAX ? beatsAll.length : undefined };
      if (args.markers) {
        const add = want.has("beats")
          ? beatsAll.map((t) => ({ time: t, name: "Beat", color: 3 }))
          : silences.map((s) => ({ time: s.start, duration: r3(s.end - s.start), name: "Pause", color: 1 }));
        if (add.length) {
          const m = await call("markers", { sequence: info.id, add: add.slice(0, 2000) }, 300_000);
          out.markersAdded = m.added ?? add.length;
        }
      }
      return ok(out);
    }),
  );

  // ------------------------------------------------------------ cutting
  server.registerTool(
    "pr_cut_ranges",
    {
      title: "Jump cuts and edit by transcript",
      description:
        "Cut parts out of a clip (itemId; source seconds) or a sequence (timeline seconds) and build the result as a NEW sequence; the original is not changed. Cut explicit `remove` ranges, the pauses (silence), and/or transcript words or phrases (words, e.g. [\"um\", \"uh\", \"you know\"]; needs the clip's transcript from pr_transcript). dryRun: true returns the plan only. From a sequence, the kept pieces are nested copies of it.",
      inputSchema: {
        itemId: z.string().optional(),
        sequence,
        remove: ranges.optional().describe("Ranges to cut, seconds."),
        silence: z.union([z.literal(true), silence]).optional().describe("Cut pauses: true, or settings."),
        track: z.string().regex(/^[Aa]\d+$/).optional().describe("Sequence: audio track for silence and words (default A1)."),
        words: z.array(z.string()).optional().describe("Words or phrases to cut wherever they are said."),
        minKeep: z.number().min(0).default(0.2).describe("Drop kept pieces shorter than this (seconds)."),
        name: z.string().optional().describe("New sequence name (default: '<source> - cut')."),
        dryRun: z.boolean().default(false),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      if (args.itemId && args.sequence !== undefined) throw new Error("Give itemId or sequence, not both.");
      if (!args.remove?.length && !args.silence && !args.words?.length) throw new Error("Nothing to cut: give remove, silence or words.");
      const cuts: (Range & { why: string; text?: string })[] = [];
      let total: number, sourceName: string;
      const silOpts: SilenceOpts = args.silence === true || !args.silence ? {} : args.silence;
      if (args.itemId) {
        const file = await mediaPath(args.itemId);
        total = probeDuration(file);
        sourceName = path.basename(file).replace(/\.[^.]+$/, "");
        if (args.silence) {
          requireFfmpeg();
          const r = findSilence(await decodePcm(file, { rate: RATE }), RATE, silOpts);
          for (const s of r.silences) cuts.push({ ...s, why: "pause" });
        }
        if (args.words?.length) for (const w of wordRanges(await transcriptWords(args.itemId), args.words)) cuts.push({ start: w.start, end: w.end, why: "word", text: w.text });
      } else {
        const info = await sequenceInfo(args.sequence);
        total = info.clips.reduce((m, c) => Math.max(m, c.end), 0);
        sourceName = info.name;
        const track = (args.track ?? "A1").toUpperCase();
        if (args.silence) {
          requireFfmpeg();
          const sp = await timelineSpeech(info, [track], silOpts);
          const pad = silOpts.padding ?? 0.12;
          for (const s of invert(sp.speech, 0, total)) {
            // Gaps between clips count as silence; keep the padding next to speech.
            const a = s.start === 0 ? 0 : s.start, b = s.end >= total ? total : s.end;
            if (b - a >= (silOpts.minSilence ?? 0.5) - 2 * pad) cuts.push({ start: a, end: b, why: "pause" });
          }
        }
        if (args.words?.length) {
          const clips = info.clips.filter((c) => c.track === track && c.itemId && !c.disabled);
          const cache = new Map<string, Awaited<ReturnType<typeof transcriptWords>>>();
          for (const c of clips) {
            if (!cache.has(c.itemId!)) cache.set(c.itemId!, await transcriptWords(c.itemId!));
            for (const w of wordRanges(cache.get(c.itemId!)!, args.words)) {
              if (w.end <= c.inPoint || w.start >= c.outPoint) continue;
              cuts.push({ start: c.start + Math.max(w.start, c.inPoint) - c.inPoint, end: c.start + Math.min(w.end, c.outPoint) - c.inPoint, why: "word", text: w.text });
            }
          }
        }
        args.sequence = info.id;
      }
      for (const r of args.remove ?? []) cuts.push({ start: r.start, end: r.end, why: "requested" });
      let merged = normalizeRanges(cuts, 0, total);
      // Kept slivers between cuts are jarring: cut them too.
      let kept = keptAfterCuts(merged, total).filter((k) => k.end - k.start >= args.minKeep);
      merged = invert(kept, 0, total);
      kept = keptAfterCuts(merged, total);
      const newDuration = r3(kept.reduce((t, k) => t + k.end - k.start, 0));
      const plan = {
        source: args.itemId ? { itemId: args.itemId } : { sequence: args.sequence },
        sourceDuration: r3(total),
        newDuration,
        removedSeconds: r3(total - newDuration),
        cuts: cap(cuts.sort((a, b) => a.start - b.start).map((c) => ({ start: r3(c.start), end: r3(c.end), why: c.why, text: c.text }))).list,
        cutCount: merged.length,
        kept: cap(kept).list,
        keptCount: kept.length,
      };
      if (!kept.length) throw new Error("Everything would be cut. Check the ranges or the silence threshold.");
      if (args.dryRun) return ok({ ...plan, dryRun: true });
      const res = await call("assembleRanges", {
        itemId: args.itemId, sequence: args.itemId ? undefined : args.sequence,
        ranges: kept.map((k) => ({ start: k.start, end: k.end })),
        name: args.name ?? `${sourceName} - cut`,
      }, 1_800_000);
      return receipt({ ...res, plan: { ...plan, kept: undefined, cuts: plan.cuts.slice(0, 50) } });
    }),
  );

  // ------------------------------------------------------------ ducking
  server.registerTool(
    "pr_duck",
    {
      title: "Duck music under speech",
      description:
        "Lower music clips while someone speaks: finds speech on the dialogue tracks and writes volume keyframes on the music tracks' clips (replacing their old volume keyframes). dryRun: true returns the ranges and keyframes only.",
      inputSchema: {
        sequence,
        music: z.array(z.string().regex(/^[Aa]\d+$/)).min(1).describe('Music tracks, e.g. ["A2"].'),
        dialogue: z.array(z.string().regex(/^[Aa]\d+$/)).default(["A1"]),
        duckDb: z.number().min(-60).max(0).default(-14).describe("Music level during speech, dB."),
        baseDb: z.number().min(-60).max(15).default(0).describe("Music level between speech, dB."),
        attack: z.number().min(0).max(3).default(0.25).describe("Seconds to fade down before speech."),
        release: z.number().min(0).max(5).default(0.6).describe("Seconds to come back up after."),
        minGap: z.number().min(0).max(10).default(1).describe("Pauses shorter than this stay ducked."),
        silence: silence.optional(),
        dryRun: z.boolean().default(false),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      requireFfmpeg();
      const info = await sequenceInfo(args.sequence);
      const sp = await timelineSpeech(info, args.dialogue, { minSilence: 0.3, padding: 0, ...(args.silence ?? {}) });
      if (!sp.speech.length) throw new Error(`No speech found on ${args.dialogue.join(", ")}.`);
      const music = new Set(args.music.map((t) => t.toUpperCase()));
      const targets = info.clips.filter((c) => music.has(c.track) && !c.disabled);
      if (!targets.length) throw new Error(`No clips on ${args.music.join(", ")}.`);
      const applied: unknown[] = [], failed: unknown[] = [], mismatches: unknown[] = [];
      const plans = targets.map((c) => {
        const d = duckKeyframes(sp.speech, c.start, c.end, { duckDb: args.duckDb, baseDb: args.baseDb, attack: args.attack, release: args.release, minGap: args.minGap });
        return { clip: c, keyframes: d.keyframes.map((k) => ({ time: r3(k.time - c.start), db: k.db })), ranges: d.ranges };
      });
      if (args.dryRun) {
        return ok({ dryRun: true, speech: cap(sp.speech).list, clips: plans.map((p) => ({ track: p.clip.track, start: p.clip.start, keyframes: cap(p.keyframes).list })) });
      }
      for (const p of plans) {
        const ref = { track: p.clip.track, start: p.clip.start };
        if (!p.keyframes.length) {
          // No speech under this clip: one flat level.
          try { await call("volume", { sequence: info.id, clip: ref, db: args.baseDb }); applied.push({ clip: ref, keyframes: 0, db: args.baseDb }); }
          catch (e) { failed.push({ clip: ref, problem: (e as Error).message }); }
          continue;
        }
        try {
          const r = await call("volume", { sequence: info.id, clip: ref, keyframes: p.keyframes, replace: true }, 300_000);
          applied.push({ clip: ref, keyframes: p.keyframes.length });
          for (const m of (r.mismatches as unknown[]) ?? []) mismatches.push({ clip: ref, ...(m as object) });
        } catch (e) { failed.push({ clip: ref, problem: (e as Error).message }); }
      }
      return receipt({ sequence: { id: info.id, name: info.name }, speechRanges: sp.speech.length, applied, failed, mismatches, skipped: sp.skipped.length ? sp.skipped : undefined });
    }),
  );

  // ------------------------------------------------------------- sync
  server.registerTool(
    "pr_sync_audio",
    {
      title: "Sync clips by their audio",
      description:
        "Line clips up with a reference clip by matching their sound (camera scratch audio to a separate recorder, or several cameras). Each clip is moved (with its linked parts) so its audio lines up with the reference on the timeline. Clips with a weak match are left alone. dryRun: true only reports the offsets.",
      inputSchema: {
        sequence,
        reference: clipRef.describe("The clip to line up with (e.g. the recorder's audio)."),
        clips: z.array(clipRef).min(1).describe("Clips to move."),
        maxOffset: z.number().min(0.1).optional().describe("Largest shift to consider, seconds."),
        minConfidence: z.number().min(0).max(1).default(0.35),
        dryRun: z.boolean().default(false),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      requireFfmpeg();
      const info = await sequenceInfo(args.sequence);
      const find = (ref: z.infer<typeof clipRef>) => {
        const t = ref.track.toUpperCase();
        const on = info.clips.filter((c) => c.track === t).sort((a, b) => a.start - b.start);
        const c = ref.index !== undefined ? on[ref.index - 1] : on.find((x) => Math.abs(x.start - (ref.start ?? -1)) < 0.02);
        if (!c) throw new Error(`No clip ${ref.index !== undefined ? "number " + ref.index : "at " + ref.start + "s"} on ${t}.`);
        if (!c.itemId) throw new Error(`The clip on ${t} at ${c.start}s has no media.`);
        return c;
      };
      const ref = find(args.reference);
      const refLen = Math.min(ref.end - ref.start, 1800);
      const refPcm = await decodePcm(await mediaPath(ref.itemId!), { start: ref.inPoint, duration: refLen, rate: RATE });
      const results: Record<string, unknown>[] = [], applied: unknown[] = [], failed: unknown[] = [];
      for (const cr of args.clips) {
        let c: Clip;
        try { c = find(cr); } catch (e) { failed.push({ clip: cr, problem: (e as Error).message }); continue; }
        const len = Math.min(c.end - c.start, 120);
        const pcm = await decodePcm(await mediaPath(c.itemId!), { start: c.inPoint, duration: len, rate: RATE });
        const m = findOffset(refPcm, pcm, RATE, { maxOffset: args.maxOffset });
        const to = r3(ref.start + m.offset);
        const row = { clip: { track: c.track, start: c.start, name: c.name }, offsetInReference: m.offset, newStart: to, shift: r3(to - c.start), confidence: m.confidence };
        results.push(row);
        if (args.dryRun) continue;
        if (m.confidence < args.minConfidence) { failed.push({ ...row, problem: "match too weak; not moved" }); continue; }
        if (to < 0) { failed.push({ ...row, problem: "would start before 0s; move the reference later first" }); continue; }
        if (Math.abs(to - c.start) < 0.5 / 60) { applied.push({ ...row, moved: false }); continue; }
        try {
          await call("moveClip", { sequence: info.id, clip: { track: c.track, start: c.start }, to, linked: true });
          applied.push({ ...row, moved: true });
        } catch (e) { failed.push({ ...row, problem: (e as Error).message }); }
      }
      if (args.dryRun) return ok({ dryRun: true, reference: { track: ref.track, start: ref.start, name: ref.name }, results });
      return receipt({ reference: { track: ref.track, start: ref.start, name: ref.name }, applied, failed, hint: "Check with pr_preview_frame, or listen in Premiere: a few frames' offset can come from different microphone distances." });
    }),
  );

  // ------------------------------------------------------------ reframe
  server.registerTool(
    "pr_reframe",
    {
      title: "Vertical or square version",
      description:
        "Make a 9:16, 1:1 or 4:5 copy of a sequence: duplicates it at the new frame size, then scales each video clip to fill the frame and centers it on `focus` (x/y 0-1 of the source picture, default the center; keyframes follow a moving subject). Premiere's Auto Reframe is not in its API, so look at frames (pr_preview_frame) to choose focus points.",
      inputSchema: {
        sequence,
        aspect: z.enum(["9:16", "1:1", "4:5", "16:9"]).default("9:16"),
        width: z.number().int().min(16).max(8192).optional().describe("Override the frame size (with height)."),
        height: z.number().int().min(16).max(8192).optional(),
        name: z.string().optional(),
        focus: z.array(z.object({
          clip: clipRef,
          x: z.number().min(0).max(1).optional(),
          y: z.number().min(0).max(1).optional(),
          keyframes: z.array(z.object({ time: z.number().min(0).describe("Seconds from the clip's start."), x: z.number().min(0).max(1), y: z.number().min(0).max(1).optional() })).optional(),
        })).optional().describe("Per clip of the ORIGINAL sequence (by its track and start)."),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      const src = await sequenceInfo(args.sequence);
      let W = args.width, H = args.height;
      if (!W || !H) {
        const short = Math.min(src.width ?? 1080, src.height ?? 1920);
        const [a, b] = args.aspect.split(":").map(Number);
        if (a < b) { W = short; H = Math.round((short * b) / a / 2) * 2; } else { H = short; W = Math.round((short * a) / b / 2) * 2; }
      }
      const res = await call("cloneSequence", { sequence: src.id, name: args.name ?? `${src.name} ${args.aspect}`, width: W, height: H }, 300_000);
      const made = res.sequence as { id: string; name: string; width: number; height: number };
      const failed: unknown[] = [...((res.failed as unknown[]) ?? [])];
      const applied: unknown[] = [], mismatches: unknown[] = [];
      if (made.width !== W || made.height !== H) {
        return receipt({ sequence: made, applied, failed: [...failed, { problem: `Frame size is ${made.width}x${made.height}, not ${W}x${H}; clips were not reframed.` }] });
      }
      const copy = await sequenceInfo(made.id);
      const sizes = new Map<string, { w: number; h: number } | null>();
      for (const c of copy.clips.filter((x) => x.track.startsWith("V") && !x.disabled)) {
        const ref = { track: c.track, start: c.start };
        if (!c.itemId) { failed.push({ clip: ref, problem: "no media" }); continue; }
        if (!sizes.has(c.itemId)) {
          const file = await mediaPath(c.itemId).catch(() => null);
          sizes.set(c.itemId, file ? probeSize(file) : null);
        }
        const sz = sizes.get(c.itemId);
        if (!sz) { failed.push({ clip: ref, name: c.name, problem: "unknown picture size (graphic, title or nested sequence); set it with pr_set_params" }); continue; }
        const scale = Math.max(W! / sz.w, H! / sz.h);
        const f = (args.focus ?? []).find((x) => x.clip.track.toUpperCase() === c.track && (x.clip.start === undefined || Math.abs(x.clip.start - c.start) < 0.02));
        const pos = (fx = 0.5, fy = 0.5) => {
          // Put source point (fx, fy) at the frame center, without showing an edge.
          const sw = sz.w * scale, sh = sz.h * scale;
          const cx = Math.min(sw / 2, Math.max(W! - sw / 2, W! / 2 + (0.5 - fx) * sw));
          const cy = Math.min(sh / 2, Math.max(H! - sh / 2, H! / 2 + (0.5 - fy) * sh));
          return [r3(cx / W!), r3(cy / H!)];
        };
        const params: Record<string, unknown>[] = [{ param: "Scale", value: r3(scale * 100) }];
        if (f?.keyframes?.length) params.push({ param: "Position", keyframes: f.keyframes.map((k) => ({ time: k.time, value: pos(k.x, k.y ?? f.y ?? 0.5) })) });
        else params.push({ param: "Position", value: pos(f?.x, f?.y) });
        try {
          const r = await call("setParams", { sequence: made.id, clip: ref, component: "AE.ADBE Motion", params });
          applied.push({ clip: ref, name: c.name, scale: r3(scale * 100), focus: f ? { x: f.x, y: f.y, keyframes: f.keyframes?.length } : "center" });
          for (const m of (r.mismatches as unknown[]) ?? []) mismatches.push({ clip: ref, ...(m as object) });
        } catch (e) { failed.push({ clip: ref, problem: (e as Error).message }); }
      }
      return receipt({ sequence: made, from: res.from, applied, failed, mismatches, hint: "Check a few frames with pr_preview_frame on the new sequence. Titles and graphics keep their old layout." });
    }),
  );
}

function probeDuration(file: string): number {
  const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  const d = Number(out.trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error(`Could not read the length of ${file}.`);
  return d;
}

/** Display size of a video's picture (rotation applied), or null if it has none. */
function probeSize(file: string): { w: number; h: number } | null {
  try {
    const out = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:stream_side_data=rotation:stream_tags=rotate", "-of", "json", file], { encoding: "utf8", timeout: 30_000, windowsHide: true });
    const s = JSON.parse(out).streams?.[0];
    if (!s?.width || !s?.height) return null;
    const rot = Math.abs(Number(s.tags?.rotate ?? s.side_data_list?.find((d: { rotation?: number }) => d.rotation !== undefined)?.rotation ?? 0)) % 180;
    return rot === 90 ? { w: s.height, h: s.width } : { w: s.width, h: s.height };
  } catch {
    return null;
  }
}
