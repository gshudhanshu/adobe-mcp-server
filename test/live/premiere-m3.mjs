// Live test for Premiere M3 (effects, audio, transitions, graphics, export).
// Usage: node test/live/premiere-m3.mjs <work folder with clipA.mp4 and clipB.mp4> [mogrt path]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const mogrt = process.argv[3] ?? "C:\\Program Files\\Adobe\\Adobe Premiere Pro 2027\\Essential Graphics\\[AE] Sports Package\\Sports Lower Third Side.mogrt";
const client = new Client({ name: "premiere-m3", version: "0" });
await client.connect(new StdioClientTransport({
  command: process.execPath, args: ["dist/index.js"],
  env: { ...process.env, ADOBE_MCP_APPS: "pr", ADOBE_MCP_NO_UPDATE_CHECK: "1" },
}));
async function call(name, args = {}, quiet = false, max = 1500) {
  const t0 = Date.now();
  const res = await client.callTool({ name, arguments: args });
  const text = res.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  for (const c of res.content) if (c.type === "image") { const f = join(dir, `m3-${Date.now()}.jpg`); writeFileSync(f, Buffer.from(c.data, "base64")); console.log("[image -> " + f + "]"); }
  if (!quiet) console.log(`\n=== ${name} ${JSON.stringify(args).slice(0, 160)} (${Date.now() - t0} ms)${res.isError ? " ERROR" : ""}\n${text.slice(0, max)}`);
  try { return JSON.parse(text); } catch { return text; }
}
for (let i = 0; i < 60; i++) {
  const s = await call("pr_status", {}, true);
  if (s.connected) { console.log("connected", s.appVersion, s.pluginVersion); break; }
  await new Promise((r) => setTimeout(r, 4000));
}
const proj = join(dir, "m3-test.prproj");
rmSync(proj, { force: true });
await call("pr_open_project", { path: proj, create: true }, true);
const imp = await call("pr_import", { paths: [join(dir, "clipA.mp4"), join(dir, "clipB.mp4")] }, true);
const [A, B] = imp.applied.map((i) => i.id);
const seq = (await call("pr_create_sequence", { name: "M3 Seq", itemIds: [A, B] }, true)).id;
const V = { track: "V1", start: 0 }, AU = { track: "A1", start: 0 };

await call("pr_list_effects", { filter: "blur", limit: 5 });
await call("pr_list_effects", { kind: "audio", limit: 5 });
await call("pr_list_effects", { kind: "transition", limit: 8 });
await call("pr_clip_effects", { sequence: seq, clip: V }, false, 3000);
await call("pr_clip_effects", { sequence: seq, clip: AU }, false, 2000);
await call("pr_effect", { sequence: seq, clip: V, component: "AE.ADBE Gaussian Blur 2" });
await call("pr_set_params", { sequence: seq, clip: V, component: "AE.ADBE Gaussian Blur 2", params: [{ param: "Blurriness", value: 40 }] });
await call("pr_set_params", { sequence: seq, clip: V, component: "AE.ADBE Motion", params: [{ param: "Scale", keyframes: [{ time: 0, value: 100 }, { time: 2, value: 150 }], interpolation: "linear" }, { param: "Position", value: [0.4, 0.5] }] });
await call("pr_set_params", { sequence: seq, clip: V, component: "AE.ADBE Opacity", params: [{ param: "Opacity", value: 80 }] });
await call("pr_volume", { sequence: seq, clip: AU, db: -6 });
await call("pr_volume", { sequence: seq, clip: { track: "A1", start: 4 }, keyframes: [{ time: 0, db: 0 }, { time: 2.5, db: -30 }] });
await call("pr_transition", { sequence: seq, clip: V, at: "end", duration: 1 });
await call("pr_transition", { sequence: seq, clip: { track: "V1", start: 4 }, at: "end", name: "AE.ADBE Dip To Black", duration: 0.5 });
await call("pr_transition", { sequence: seq, clip: { track: "V1", start: 4 }, action: "remove", at: "end" });
await call("pr_preview_frame", { sequence: seq, time: 3.8, maxSize: 640 });
await call("pr_effect", { sequence: seq, clip: V, action: "add", component: "AE.ADBE Not A Real Effect" });
await call("pr_export", { sequence: seq, output: join(dir, "m3-export.mp4") });
await call("pr_export", { sequence: seq, output: join(dir, "x.mp4"), preset: "No Such Preset" });
const mg = await call("pr_insert_mogrt", { sequence: seq, path: mogrt, time: 1, videoTrack: "V2" }, false, 3000);
const textCtl = (mg.controls || []).find((c) => typeof c.value === "string" && c.value.trim());
if (textCtl) await call("pr_insert_mogrt", { sequence: seq, path: mogrt, time: 1, videoTrack: "V3", text: { [textCtl.name]: "Adobe MCP" } }, false, 3000);
await new Promise((r) => setTimeout(r, 3000));
await call("pr_clip_effects", { sequence: seq, clip: { track: "V2", start: 1 } }, false, 4000);
await call("pr_status", {});
await call("pr_effect", { sequence: seq, clip: V, action: "remove", component: "AE.ADBE Gaussian Blur 2" });
await call("pr_clip_effects", { sequence: seq, clip: V }, false, 3000);

await call("pr_export", { sequence: seq, output: join(dir, "m3-after-template.mp4"), waitSec: 20 });
await call("pr_export_status", { output: join(dir, "m3-after-template.mp4"), waitSec: 5 });
await call("pr_transcript", { itemId: A });
await call("pr_save_project", {});
await client.close();
