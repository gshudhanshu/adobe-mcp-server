// Media Encoder's own log: one block per finished job, with the format it really wrote or why it failed.
import * as fs from "node:fs";

export interface LogEntry { source: string; output: string; preset?: string; video?: string; audio?: string; bitrate?: string; encodingTime?: string; ok: boolean; error?: string }

const FIELDS: Record<string, keyof LogEntry> = { "Source File": "source", "Output File": "output", "Preset Used": "preset", Video: "video", Audio: "audio", Bitrate: "bitrate", "Encoding Time": "encodingTime" };

/** A block is " - Source File: …" lines, then "<date> : File Successfully Encoded" or "… Encoding Failed" and the reason between dashes. */
export function parseEncodingLog(text: string): LogEntry[] {
  const out: LogEntry[] = [];
  let cur: Partial<LogEntry> | null = null, failed: LogEntry | null = null, reason: string[] | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim(), f = /^- ([A-Za-z ]+?): (.*)$/.exec(line);
    if (f && FIELDS[f[1]!]) {
      if (f[1] === "Source File") { cur = {}; failed = null; reason = null; }
      if (cur) (cur as Record<string, unknown>)[FIELDS[f[1]!]!] = f[2]!.trim();
      continue;
    }
    if (/^-{5,}$/.test(line)) {
      if (failed && !reason) reason = [];
      else if (failed && reason) { if (reason.length) failed.error = reason.join(" "); failed = null; reason = null; }
      continue;
    }
    if (reason && line) { reason.push(line); continue; }
    const end = /^\d[^:]*:\d\d:\d\d[^:]*: (.+)$/.exec(line);
    if (end && cur?.output) {
      const e = { source: "", ...cur, output: cur.output, ok: !/fail/i.test(end[1]!) } as LogEntry;
      out.push(e);
      if (!e.ok) failed = e;
      cur = null;
    }
  }
  return out;
}

/** The newest entry for an output file, from the end of the log files (UTF-16). */
export function lastLogEntry(files: string[], output: string, notBefore = 0): LogEntry | undefined {
  for (const file of files) {
    try {
      const s = fs.statSync(file);
      if (s.mtimeMs < notBefore) continue;
      const size = Math.min(s.size, 256 * 1024) & ~1, buf = Buffer.alloc(size), fd = fs.openSync(file, "r");
      try { fs.readSync(fd, buf, 0, size, (s.size & ~1) - size); } finally { fs.closeSync(fd); }
      const hit = parseEncodingLog(buf.toString("utf16le")).reverse().find((e) => e.output.toLowerCase() === output.toLowerCase());
      if (hit) return hit;
    } catch { /* not written yet */ }
  }
  return undefined;
}
