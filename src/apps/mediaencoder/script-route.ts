// The me_* commands for the release version of Media Encoder, through its ExtendScript API.
// Results have the same shape as those of the plugin (Media Encoder Beta).
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { gunzipSync } from "node:zlib";
import { BridgeError } from "../../core/errors.js";
import { appDirs } from "../../core/paths.js";
import { unescapeXml } from "../../core/xml.js";
import { mediaEncoderHost, readBeat, type MediaEncoderBridge } from "./bridge.js";
import { lastLogEntry } from "./encoding-log.js";
import type { JobInfo } from "./files.js";
import { choosePreset, describePreset, formatNames, presetIndexFile, readPresetIndex, type Preset, versionFolder } from "./presets.js";

type Args = Record<string, unknown>;
interface AddArgs { source?: string; item?: string; stitch?: string[]; imageFolder?: string; firstImage?: string; preset: string; format?: string; output: string; overwrite?: boolean; range?: number[]; workArea?: string; rotate?: number; includeXmp?: boolean; nativeSequences?: boolean; start?: boolean }
interface Added { job: JobInfo; accepted: string[]; failed: { field: string; error: string }[]; queue: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const STALLED = "The queue says it is running, but no job has begun after 10 seconds. Large sources take a while; otherwise look at Media Encoder's window (me_dialogs), which may be frozen.";
const BETA_ONLY = "Only the plugin for Media Encoder Beta can do that; the release version gives scripts no way to.";

/** The sequences of a saved .prproj, in any bin: [{ id, name }]. */
export function projectSequences(file: string): { id: string; name: string; type: string }[] {
  let b = fs.readFileSync(file);
  if (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b);
  const xml = b.toString("utf8"), out: { id: string; name: string; type: string }[] = [];
  for (const m of xml.matchAll(/<Sequence ObjectUID="([^"]+)"[^>]*>([\s\S]*?)<\/Sequence>/g)) {
    out.push({ id: m[1]!, name: unescapeXml(/<Name>([^<]*)<\/Name>/.exec(m[2]!)?.[1] ?? ""), type: "sequence" });
  }
  return out;
}

export class ScriptRoute {
  private index?: { stamp: string; presets: Preset[] };
  private documents?: string;

  constructor(private readonly bridge: MediaEncoderBridge) {}

  async run(cmd: string, given: Args, timeoutMs?: number): Promise<unknown> {
    // Media Encoder reports paths the way the system writes them: ask with the same ones.
    const args: Args = { ...given };
    for (const k of ["source", "imageFolder", "firstImage", "output", "project", "folder", "destination"]) if (typeof args[k] === "string") args[k] = path.normalize(args[k]);
    if (Array.isArray(args.stitch)) args.stitch = args.stitch.map((f) => path.normalize(String(f)));
    switch (cmd) {
      case "status": return await this.status();
      case "presets": return await this.presets(args as never);
      case "projectItems": return await this.projectItems(args.project as string);
      case "add": return await this.add(args as never);
      case "jobs": return await this.jobs(args, timeoutMs);
      case "setJob": return await this.setJob(args as never);
      case "queue": return await this.queue(args as never);
      case "watchFolders": return await this.watchFolders(args as never);
      default: throw new BridgeError(`Media Encoder's script route has no "${cmd}".`);
    }
  }

  private async status() {
    const r = await this.bridge.call<{ queue: string; jobs: Record<string, number>; current?: JobInfo; documents: string }>("status", {}, { timeoutMs: 30_000 });
    this.documents = r.documents;
    return {
      version: (await mediaEncoderHost.find())?.year, route: "script", runnerVersion: readBeat()?.version, queue: r.queue, jobs: r.jobs, current: r.current,
      note: "jobs counts what was added or started since Media Encoder opened. Older jobs in the queue can't be seen by scripts until they render.",
    };
  }

  // ---------------------------------------------------------------- presets

  /** All presets with their format's name. Media Encoder needs about 10 s to list them once; the answer is kept. */
  private async allPresets(fresh = false): Promise<Preset[]> {
    const file = presetIndexFile((await mediaEncoderHost.find())?.year);
    if (!file) throw new BridgeError("Media Encoder's list of presets was not found.", "Open Media Encoder once, so it writes PresetCache.xml. A full path to an .epr file works without it.");
    const stamp = `${file}|${fs.statSync(file).mtimeMs}`;
    if (!fresh && this.index?.stamp === stamp) return this.index.presets;
    const presets = readPresetIndex(fs.readFileSync(file, "utf8"));
    // The numbers that stand for the formats only change with Media Encoder itself.
    const keys = [...new Set(presets.map((p) => p.key))].sort().join();
    const kept = path.join(appDirs("mediaencoder").root, "formats.json"), hash = createHash("sha1").update(`${path.dirname(file)}|${keys}`).digest("hex");
    let names: Record<string, string> | undefined;
    try { const k = JSON.parse(fs.readFileSync(kept, "utf8")) as { hash: string; names: Record<string, string> }; if (k.hash === hash) names = k.names; } catch { /* first time */ }
    if (!names) {
      const r = await this.bridge.call<{ formats: { name: string; presets: [string, string][] }[] }>("formats", {}, { timeoutMs: 90_000 });
      names = formatNames(r.formats, presets);
      try { fs.writeFileSync(kept, JSON.stringify({ hash, names })); } catch { /* asked again next time */ }
    }
    for (const p of presets) p.format = names[p.key];
    this.index = { stamp, presets };
    return presets;
  }

  private async preset(ref: string, format?: string): Promise<Preset> {
    if (/\.epr$/i.test(ref)) return choosePreset(await this.allPresets().catch(() => []), ref);
    const all = await this.allPresets();
    if (format && !all.some((p) => p.format?.toLowerCase() === format.toLowerCase())) throw this.noFormat(format, all);
    return choosePreset(all, ref, format);
  }
  private formats(all: Preset[]) { return [...new Set(all.map((p) => p.format).filter((f): f is string => !!f))].sort(); }
  private noFormat(f: string, all: Preset[]) { return new BridgeError(`There is no export format named "${f}".`, `Formats: ${this.formats(all).join(", ")}`); }

  private async presets(a: { search?: string; format?: string; type?: string; preset?: string; offset?: number; limit?: number }) {
    if (a.preset) return { preset: describePreset(await this.preset(a.preset, a.format)) };
    const all = await this.allPresets();
    if (!a.search && !a.format && !a.type) return { formats: this.formats(all), hint: "Pass a format or a search word to list presets." };
    if (a.format && !all.some((p) => p.format?.toLowerCase() === a.format!.toLowerCase())) throw this.noFormat(a.format, all);
    const words = (a.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const hits = all.filter((p) => (!a.format || p.format?.toLowerCase() === a.format.toLowerCase()) && (!a.type || p.type === a.type)
      && words.every((w) => `${p.name} ${p.format ?? ""} ${p.folder ?? ""}`.toLowerCase().includes(w)));
    const offset = a.offset ?? 0, limit = a.limit ?? 50;
    return { total: hits.length, presets: hits.slice(offset, offset + limit).map(({ key: _, ...p }) => p), nextOffset: offset + limit < hits.length ? offset + limit : undefined };
  }

  // ------------------------------------------------------------------- jobs

  private async items(project: string): Promise<{ id: string; name?: string; type?: string }[]> {
    if (/\.prproj$/i.test(project)) {
      try { return projectSequences(project); } catch (e) { throw new BridgeError(`This Premiere Pro project can't be read: ${(e as Error).message}`, "Open it in Premiere Pro and save it again."); }
    }
    const r = await this.bridge.call<{ ids: string[] }>("projectItems", { project }, { timeoutMs: 180_000 });
    return r.ids.map((id) => ({ id }));
  }

  private async projectItems(project: string) {
    const items = await this.items(project), named = /\.prproj$/i.test(project);
    return { project, items, note: named ? "Read from the saved file: sequences in every bin." : "Media Encoder gives scripts only the ids of an After Effects project's top-level compositions, in project order." };
  }

  private async item(project: string, ref?: string): Promise<{ id: string; name?: string } | undefined> {
    const isProject = /\.(prproj|aepx?)$/i.test(project);
    if (!isProject) { if (ref) throw new BridgeError("item only works with a .prproj or .aep project."); return undefined; }
    const items = await this.items(project);
    if (!items.length) throw new BridgeError(`There is nothing to render in ${project}.`, "Save the project first: Media Encoder reads the file on disk.");
    if (!ref) return items[0];
    const hits = items.filter((x) => x.id === ref), named = hits.length ? hits : items.filter((x) => x.name === ref);
    if (named.length > 1) throw new BridgeError(`${named.length} items are named "${ref}".`, `Pass the id: ${named.map((x) => x.id).join(", ")}`);
    if (!named.length) throw new BridgeError(`The project has no sequence or composition "${ref}".`, items[0]!.name === undefined ? "Media Encoder gives scripts no names for compositions: pass an id from me_project_items." : `Found: ${items.slice(0, 20).map((x) => x.name).join(", ")}.`);
    return named[0];
  }

  private async add(a: AddArgs) {
    if (a.overwrite && fs.existsSync(a.output)) throw new BridgeError("Media Encoder's release version can't replace a file for a script: it would write a second one with _1 in its name.", "Nothing was added. Choose another output name, or delete the old file first if the user agrees.");
    if (a.includeXmp !== undefined || a.nativeSequences !== undefined) throw new BridgeError("includeXmp and nativeSequences can't be set here.", `${BETA_ONLY} Nothing was added.`);
    if (a.imageFolder && (a.range || a.rotate !== undefined)) throw new BridgeError("range and rotate can't be set for an image sequence.", "Media Encoder gives scripts no way to change such a job. Nothing was added.");
    const preset = await this.preset(a.preset, a.format), item = a.source ? await this.item(a.source, a.item) : undefined;
    if (a.workArea && !item) throw new BridgeError("workArea is for sequences and compositions.", "Use range for a media file. Nothing was added.");
    const r = await this.bridge.call<Added | { refused: true; since: number }>("add", {
      source: a.source, item: item?.id, stitch: a.stitch, imageFolder: a.imageFolder, firstImage: a.firstImage, output: a.output,
      presetPath: preset.path, presetName: preset.name, range: a.range, workArea: a.workArea, rotate: a.rotate,
    }, { write: true, timeoutMs: 180_000 });
    if ("refused" in r) {
      // Its reason arrives as an event, a moment after the call.
      let why = "";
      for (let i = 0; i < 6 && !why; i++) { await sleep(150); why = (await this.bridge.call<{ error?: string }>("failure", { since: r.since })).error ?? ""; }
      throw new BridgeError(`Media Encoder refused the job${why ? `: ${why}` : "."}`, "Nothing was added. Check that the file plays, and that the preset fits it.", "not_applied");
    }
    const applied = ["added to the queue"], failed = [...r.failed];
    let queue = r.queue, job = r.job, stalled: string | undefined;
    if (a.start) {
      const s = await this.start();
      if (s.okay) applied.push("queue started"); else failed.push({ field: "start", error: `the queue is ${s.queue}` });
      queue = s.queue; stalled = s.note;
      job = (await this.bridge.call<{ job: JobInfo }>("jobs", { id: job.id })).job;
    }
    return {
      job, preset: { name: preset.name, format: preset.format, path: preset.path }, ...(item?.name ? { item: item.name } : {}), applied, failed: failed.length ? failed : undefined,
      ...(r.accepted.length ? { notReadBack: { options: r.accepted, note: "Media Encoder took these options but can't report them back. Check the finished file." } } : {}),
      queue, ...(stalled ? { note: stalled } : {}),
    };
  }

  /** Video, audio and error text come from Media Encoder's own log. */
  private withLog(job: JobInfo): JobInfo {
    if (!job.finished) return job;
    const dir = this.documents && versionFolder(path.join(this.documents, "Adobe", "Adobe Media Encoder"), undefined);
    const e = dir && job.output ? lastLogEntry([path.join(dir, "AMEEncodingLog.txt"), path.join(dir, "AMEEncodingErrorLog.txt")], job.output) : undefined;
    return e ? { ...job, video: e.video, audio: e.audio, bitrate: e.bitrate, ...(job.status === "failed" || job.status === "stopped" ? { error: e.ok ? undefined : e.error } : {}) } : job;
  }

  private async jobs(args: Args, timeoutMs = 30_000) {
    if (!args.id) return { ...(await this.bridge.call<Record<string, unknown>>("jobs", args, { timeoutMs })), note: "Jobs added or started since Media Encoder opened. Older jobs in the queue can't be listed by scripts." };
    const r = await this.bridge.call<{ queue: string; job: JobInfo }>("jobs", args, { timeoutMs });
    if (r.job.finished && !this.documents) await this.status();
    return { queue: r.queue, job: this.withLog(r.job) };
  }

  private async setJob(a: { id: string; range?: number[]; workArea?: string; rotate?: number; moveToTop?: boolean; addOutput?: unknown }) {
    if (a.moveToTop || a.addOutput) throw new BridgeError(`${a.moveToTop ? "moveToTop" : "addOutput"} doesn't work here.`, `${BETA_ONLY} Nothing was changed.${a.addOutput ? " For a second format, add another job with the same source." : ""}`);
    const r = await this.bridge.call<Added>("setJob", a as never, { write: true });
    return {
      job: r.job, applied: r.accepted, failed: r.failed.length ? r.failed : undefined,
      ...(r.accepted.length && !r.failed.length ? { outcome: "unknown", notReadBack: { options: r.accepted, note: "Media Encoder took these but can't report them back. Check the finished file." } } : {}),
    };
  }

  // ------------------------------------------------------------------ queue

  private async state(): Promise<string> { return (await this.bridge.call<{ queue: string }>("status")).queue; }
  private async settle(want: string[], ms = 10_000): Promise<string> {
    const end = Date.now() + ms;
    for (;;) { const s = await this.state(); if (want.includes(s) || Date.now() > end) return s; await sleep(200); }
  }
  /**
   * Started means that a job began. Right after a job was added, the queue can say "running" for a
   * moment and stop again without having rendered anything: then ask once more.
   */
  private async start(): Promise<{ okay: boolean; before: string; queue: string; note?: string }> {
    const look = async () => { const r = await this.bridge.call<{ queue: string; jobs: Record<string, number> }>("status"); return { queue: r.queue, begun: (r.jobs.done ?? 0) + (r.jobs.failed ?? 0) + (r.jobs.stopped ?? 0) + (r.jobs.encoding ?? 0) }; };
    const first = await look();
    if (first.queue === "running") return { okay: true, before: first.queue, queue: first.queue };
    let now = first;
    for (let tries = 0; tries < 3; tries++) {
      await this.bridge.call("queue", { op: "start" }, { write: true });
      const t0 = Date.now();
      do {
        await sleep(250);
        now = await look();
        if (now.begun > first.begun || (first.queue === "paused" && now.queue === "running")) return { okay: true, before: first.queue, queue: now.queue };
      } while (now.queue === "running" ? Date.now() - t0 < 10_000 : Date.now() - t0 < 1_000);
      if (now.queue === "running") break;
    }
    return { okay: now.queue === "running", before: first.queue, queue: now.queue, ...(now.queue === "running" ? { note: STALLED } : {}) };
  }

  private async queue(a: { op: string }) {
    if (a.op === "skipCurrent") throw new BridgeError("skipCurrent doesn't work here.", BETA_ONLY);
    if (a.op === "clear") throw new BridgeError("The queue was not cleared.", "Scripts can't see how many of the user's own jobs are in it, so this would delete them unseen. Ask the user to clear it in Media Encoder.");
    if (a.op === "start") {
      const s = await this.start();
      return { was: s.before, queue: s.queue, applied: s.okay ? ["start"] : [], ...(s.note ? { note: s.note } : {}), failed: s.okay ? undefined : [{ field: "start", error: `the queue is ${s.queue}. Is there a job that is ready?` }] };
    }
    const r = await this.bridge.call<{ before: string; queue: string }>("queue", { op: a.op }, { write: true });
    const want = a.op === "pause" ? "paused" : "stopped";
    const queue = r.queue === want ? want : await this.settle([want]);
    if (a.op === "stop" && r.before === "stopped") return { was: r.before, queue, applied: [], note: "The queue was already stopped." };
    return { was: r.before, queue, applied: queue === want ? [a.op] : [], failed: queue === want ? undefined : [{ field: a.op, error: `the queue is ${queue}` }] };
  }

  // ---------------------------------------------------------- watch folders

  private async watchFolders(a: { op: string; folder?: string; destination?: string; preset?: string; format?: string }) {
    if (a.op !== "create") throw new BridgeError(`${a.op} doesn't work here.`, `${BETA_ONLY} The Watch Folders panel in Media Encoder shows them.`);
    const preset = await this.preset(a.preset!, a.format);
    const r = await this.bridge.call<{ available: boolean; created?: boolean }>("watchFolders", { op: "create", folder: a.folder, destination: a.destination, presetPath: preset.path }, { write: true });
    if (!r.available) throw new BridgeError("This Media Encoder gives scripts no access to its watch folders.", "Nothing was changed. Ask the user to add it in Media Encoder: Window > Watch Folders.", "not_applied");
    return { folder: a.folder, destination: a.destination, preset: preset.name, applied: r.created ? ["create"] : [], failed: r.created ? undefined : [{ field: "create", error: "Media Encoder refused the watch folder" }] };
  }
}
