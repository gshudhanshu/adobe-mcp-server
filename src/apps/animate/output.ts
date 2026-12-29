// Files made from an Animate timeline: frames, video, GIF and what publishing writes.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { ffmpegPath, requireFfmpeg } from "../../core/audio.js";

export interface PlacedSound { item: string; file: string | null; frame: number; length: number; sync?: string; loops?: number }
export interface VideoSpec {
  dir: string; pattern: string; start: number; count: number; fps: number; width: number; height: number;
  background: string; out: string; scale?: number; sounds?: PlacedSound[]; firstFrame?: number; loop?: boolean;
}

/** ffmpeg arguments for frames on the stage colour (Animate's pictures are transparent where the stage is empty). */
export function videoArgs(v: VideoSpec): string[] {
  const seconds = v.count / v.fps, gif = /\.gif$/i.test(v.out), alpha = /\.(mov|webm)$/i.test(v.out);
  const args = ["-y", "-v", "error", "-framerate", String(v.fps), "-start_number", String(v.start), "-i", path.join(v.dir, v.pattern)];
  const size = v.scale && v.scale !== 1 ? `scale=iw*${v.scale}:-2:flags=lanczos,` : "";
  if (gif) {
    return [...args, "-filter_complex", `color=c=${v.background.replace("#", "0x")}:s=${v.width}x${v.height}:r=${v.fps}[bg];[bg][0:v]overlay=shortest=1,${size}split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a`,
      "-loop", v.loop === false ? "-1" : "0", "-t", String(seconds), v.out];
  }
  if (alpha) {
    const codec = /\.mov$/i.test(v.out) ? ["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le"] : ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "20"];
    return [...args, "-vf", `${size}pad=ceil(iw/2)*2:ceil(ih/2)*2:color=black@0`, ...codec, "-t", String(seconds), v.out];
  }
  const sounds = (v.sounds ?? []).filter((s) => s.file);
  for (const s of sounds) args.push(...(s.loops === 0 ? ["-stream_loop", "-1"] : s.loops && s.loops > 1 ? ["-stream_loop", String(s.loops - 1)] : []), "-i", s.file as string);
  const mix = sounds.map((s, i) => {
    // A stream sound stops with its frames; an event sound plays to its end.
    const at = (s.frame - (v.firstFrame ?? 1)) / v.fps, skip = Math.max(0, -at), cut = s.sync === "stream" ? `,atrim=0:${(s.length / v.fps).toFixed(4)}` : "";
    return `[${i + 1}:a]aresample=48000,aformat=channel_layouts=stereo${cut}${skip ? `,atrim=${skip.toFixed(4)},asetpts=PTS-STARTPTS` : ""},adelay=${Math.round(Math.max(0, at) * 1000)}:all=1[s${i}]`;
  });
  const video = `color=c=${v.background.replace("#", "0x")}:s=${v.width}x${v.height}:r=${v.fps}[bg];[bg][0:v]overlay=shortest=1,${size}pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p[v]`;
  const audio = sounds.length ? `;${mix.join(";")};${sounds.map((_, i) => `[s${i}]`).join("")}amix=inputs=${sounds.length}:normalize=0:duration=longest,apad[a]` : "";
  return [...args, "-filter_complex", video + audio, "-map", "[v]", ...(sounds.length ? ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"] : []),
    "-c:v", "libx264", "-crf", "16", "-preset", "medium", "-movflags", "+faststart", "-t", String(seconds), v.out];
}

export async function makeVideo(v: VideoSpec): Promise<void> {
  requireFfmpeg();
  const p = spawn(ffmpegPath(), videoArgs(v), { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  p.stderr.on("data", (d) => { err += d; });
  const code = await new Promise<number | null>((resolve, reject) => { p.on("error", reject); p.on("close", resolve); });
  if (code !== 0) throw new Error(`ffmpeg could not write ${v.out}: ${err.trim().split("\n").slice(-2).join(" ")}`);
}

/** Files in a folder (and its subfolders, two deep) written since a moment. */
export function writtenSince(dir: string, since: number, deep = 2): { path: string; bytes: number }[] {
  const out: { path: string; bytes: number }[] = [];
  let list: fs.Dirent[] = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const f of list) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) { if (deep > 0) out.push(...writtenSince(p, since, deep - 1)); continue; }
    if (/^RECOVER_|\.fla$/i.test(f.name)) continue;
    try { const s = fs.statSync(p); if (s.mtimeMs >= since) out.push({ path: p, bytes: s.size }); } catch { /* gone */ }
  }
  return out;
}

/** "3 Error(s), 1 Warning(s)" and the lines before it. */
export function compilerReport(text: string | null | undefined): { errors: number; warnings: number; messages: string[] } {
  const lines = (text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean), sum = /(\d+) Error\(s\), (\d+) Warning\(s\)/.exec(text ?? "");
  return { errors: Number(sum?.[1] ?? 0), warnings: Number(sum?.[2] ?? 0), messages: lines.filter((l) => !/\d+ Error\(s\), \d+ Warning\(s\)/.test(l)).slice(0, 40) };
}

/** Change values in a publish profile: <Property name="loop">true</Property> or <Quality>80</Quality>. */
export function changeProfile(xml: string, settings: Record<string, string | number | boolean>): { xml: string; unknown: string[] } {
  const unknown: string[] = [], esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  for (const [k, v] of Object.entries(settings)) {
    if (!/^\w+$/.test(k)) { unknown.push(k); continue; }
    const prop = new RegExp(`(<Property name="${k}">)[^<]*(</Property>)`, "g"), tag = new RegExp(`(<${k}>)[^<]*(</${k}>)`, "g");
    const asProp = prop.test(xml), asTag = tag.test(xml);
    prop.lastIndex = tag.lastIndex = 0;
    if (!asProp && !asTag) { unknown.push(k); continue; }
    if (asProp) xml = xml.replace(prop, (_m, a, b) => a + esc(String(v)) + b);
    if (asTag) xml = xml.replace(tag, (_m, a, b) => a + esc(typeof v === "boolean" ? (v ? "1" : "0") : String(v)) + b);
  }
  return { xml, unknown };
}

/** The current value of every setting in a profile. */
export function profileSettings(xml: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of xml.matchAll(/<Property name="(\w+)">([^<]*)<\/Property>|<(\w+)>([^<]*)<\/\3>/g)) out[m[1] ?? m[3]] = (m[2] ?? m[4]).trim();
  return out;
}

/** Is a saved .fla complete? It is a zip file, whose table of contents is written last. */
export function flaComplete(file: string): boolean {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size, n = Math.min(size, 66_000), buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, size - n);
    return buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])) >= 0;
  } finally { fs.closeSync(fd); }
}
