// Live test for Premiere M2 (editing). Needs Premiere Pro running with the plugin installed.
// Usage: node test/live/premiere-m2.mjs <work folder containing clipA.mp4 (4s) and clipB.mp4 (3s)>
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const client = new Client({ name: "premiere-m2", version: "0" });
await client.connect(new StdioClientTransport({
  command: process.execPath, args: ["dist/index.js"],
  env: { ...process.env, ADOBE_MCP_APPS: "pr", ADOBE_MCP_NO_UPDATE_CHECK: "1" },
}));

async function call(name, args = {}, quiet = false) {
  const t0 = Date.now();
  const res = await client.callTool({ name, arguments: args });
  let text = "";
  for (const c of res.content) {
    if (c.type === "text") text = c.text;
    else if (c.type === "image") {
      const f = `test/live/out-${name}-${Date.now()}.jpg`;
      writeFileSync(f, Buffer.from(c.data, "base64"));
      console.log(`[image -> ${f}]`);
    }
  }
  if (!quiet) console.log(`\n=== ${name} ${JSON.stringify(args).slice(0, 140)} (${Date.now() - t0} ms)${res.isError ? " ERROR" : ""}\n${text.slice(0, 1200)}`);
  try { return JSON.parse(text); } catch { return text; }
}

/** Print the timeline compactly: track -> [start-end name] */
async function timeline(seq, label) {
  const info = await call("pr_sequence_info", { sequence: seq }, true);
  const by = {};
  for (const c of info.clips) (by[c.track] ??= []).push(`${c.start}-${c.end} ${c.name}${c.disabled ? " (off)" : ""}`);
  console.log(`\n--- timeline ${label}`);
  for (const k of Object.keys(by)) console.log(`  ${k}: ${by[k].join(" | ")}`);
  return info;
}

for (let i = 0; i < 60; i++) {
  const s = await call("pr_status", {}, true);
  if (s.connected) { console.log("connected", JSON.stringify(s)); break; }
  await new Promise((r) => setTimeout(r, 4000));
}

const proj = join(dir, "m2-test.prproj");
rmSync(proj, { force: true });
await call("pr_open_project", { path: proj, create: true }, true);
const imp = await call("pr_import", { paths: [join(dir, "clipA.mp4"), join(dir, "clipB.mp4")] }, true);
const [A, B] = imp.applied.map((i) => i.id);
const seq = (await call("pr_create_sequence", { name: "M2 Seq", itemIds: [A, B] }, true)).id;
await timeline(seq, "start");

await call("pr_place_clip", { sequence: seq, itemId: B, time: 7, mode: "overwrite" });
await call("pr_place_clip", { sequence: seq, itemId: A, time: 4, mode: "insert" });
await timeline(seq, "after overwrite at 7 + insert at 4");

await call("pr_move_clip", { sequence: seq, clip: { track: "V1", start: 11 }, to: 15 });
await call("pr_trim_clip", { sequence: seq, clip: { track: "V1", start: 0 }, end: 3 });
await call("pr_set_clip", { sequence: seq, clip: { track: "V1", start: 4 }, enabled: false });
await call("pr_duplicate_clip", { sequence: seq, clip: { track: "V1", start: 8 }, offset: 0, trackOffset: 1 });
await timeline(seq, "after move, trim, disable, duplicate");

await call("pr_remove_clips", { sequence: seq, clips: [{ track: "V1", start: 4 }], ripple: true });
await timeline(seq, "after ripple delete");

await call("pr_trim_clip", { sequence: seq, clip: { track: "V1", start: 0, name: "wrong name" }, end: 2 });
await call("pr_move_clip", { sequence: seq, clip: { track: "V9", start: 0 }, to: 1 });

await call("pr_markers", { sequence: seq, add: [{ time: 1, name: "Intro", comment: "hello" }, { time: 2.5, name: "Ch 1", type: "chapter", color: 3 }, { time: 5, name: "temp" }] });
await call("pr_markers", { sequence: seq, remove: [5] });
await call("pr_razor", { sequence: seq, time: 1.5 });
await timeline(seq, "final");
await call("pr_preview_frame", { sequence: seq, time: 1, maxSize: 480 });
await call("pr_save_project", {});
await client.close();
