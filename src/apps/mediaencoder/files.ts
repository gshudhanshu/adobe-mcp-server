import * as fs from "node:fs";
import * as path from "node:path";
import { BridgeError } from "../../core/errors.js";

/** Stop before Media Encoder is asked to do something that can't work or would replace a file. */
export function checkPaths(o: { sources?: (string | undefined)[]; folders?: (string | undefined)[]; output?: string; overwrite?: boolean }): void {
  for (const s of o.sources ?? []) if (s && !fs.existsSync(s)) throw new BridgeError(`File not found: ${s}`, "Nothing was changed. Check the path.");
  for (const f of o.folders ?? []) if (f && !(fs.existsSync(f) && fs.statSync(f).isDirectory())) throw new BridgeError(`Folder not found: ${f}`, "Nothing was changed. Create it first.");
  if (!o.output) return;
  const dir = path.dirname(o.output);
  if (!fs.existsSync(dir)) throw new BridgeError(`The output folder does not exist: ${dir}`, "Nothing was changed. Create it first.");
  if (!o.overwrite && fs.existsSync(o.output)) throw new BridgeError(`There is already a file at ${o.output}`, "Nothing was changed. Choose another name, or pass overwrite: true if the user wants it replaced.");
}

export interface JobInfo { id: string; status: string; finished?: boolean; output?: string | null; files?: string[]; [k: string]: unknown }

/** What a finished job really left on disk. A job that says "done" without a file is reported as a problem. */
export function checkOutputs(job: JobInfo): { files: { path: string; bytes: number }[]; problem?: string } {
  const list = job.files?.length ? job.files : job.output ? [job.output] : [];
  const files: { path: string; bytes: number }[] = [];
  const missing: string[] = [];
  for (const f of list) {
    try {
      const s = fs.statSync(f);
      if (s.isFile() && s.size > 0) { files.push({ path: f, bytes: s.size }); continue; }
    } catch { /* missing */ }
    missing.push(f);
  }
  if (!job.status.startsWith("done")) return { files, problem: `the job is ${job.status}` };
  return missing.length || !files.length ? { files, problem: missing.length ? `not on disk or empty: ${missing.join(", ")}` : "Media Encoder reported no output file" } : { files };
}
