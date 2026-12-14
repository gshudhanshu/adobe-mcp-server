// Live test for the After Effects workaround tools.
// Needs After Effects with an EMPTY untitled project (File > Close Project). It refuses to run
// against any other project, because it adds comps and Collect Files re-saves the project.
// Usage: node test/live/ae-workarounds.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const dir = resolve("test/.tmp/ae-wk");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const tone = resolve(dir, "tone.wav");
// 4 s tone that pulses twice a second, so audio keyframes have something to show.
execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-af", "volume='0.2+0.8*gt(sin(2*PI*2*t),0)':eval=frame", tone]);

const c = new Client({ name: "ae-wk", version: "0" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: { ...process.env, ADOBE_MCP_APPS: "ae", ADOBE_MCP_NO_UPDATE_CHECK: "1" } }));
let passed = 0, failed = 0;
async function call(name, args = {}) {
  const r = await c.callTool({ name, arguments: args });
  const text = r.content.find((x) => x.type === "text")?.text ?? "";
  let v; try { v = JSON.parse(text); } catch { v = text; }
  return { err: !!r.isError, v, text };
}
function check(label, ok, detail) {
  if (ok) passed++; else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`);
}

const st = await call("ae_status");
if (!st.v.connected) { console.log("After Effects is not connected."); process.exit(1); }
if (st.v.projectPath || st.v.numItems > 0) {
  console.log(`Refusing to run: After Effects has "${st.v.projectName}" open (${st.v.numItems} items). Close it first (File > Close Project).`);
  process.exit(1);
}

await call("ae_create_comp", { name: "WK", width: 1280, height: 720, duration: 15, frameRate: 30 });
for (const n of ["A", "B", "C", "D"]) await call("ae_add_layer", { comp: "WK", type: "solid", name: n, color: "#3366aa", width: 400, height: 300 });
await call("ae_add_layer", { comp: "WK", type: "text", name: "T", text: "Hi" });

// Split
let r = await call("ae_split_layer", { comp: "WK", layer: "A", time: 2, name: "A2" });
check("split layer", r.v.outcome === "verified" && r.v.first?.outPoint === 2 && r.v.second?.inPoint === 2, `first ${r.v.first?.inPoint}-${r.v.first?.outPoint}, second ${r.v.second?.inPoint}-${r.v.second?.outPoint}`);
r = await call("ae_split_layer", { comp: "WK", layer: "A", time: 9 });
check("split outside the layer is an error", r.err, r.text.slice(0, 90));

// Sequence
r = await call("ae_sequence_layers", { comp: "WK", layers: ["B", "C", "D"], start: 0, overlap: 1 });
// solids span the comp (15 s), so: B 0-15, C 14-29, D 28-43
const ins = (r.v.layers || []).map((l) => l.inPoint);
check("sequence layers", r.v.outcome === "verified" && ins.join() === "0,14,28", `inPoints ${ins.join(", ")}`);

// Layer styles
r = await call("ae_layer_style", { comp: "WK", layer: "T", style: "dropShadow" });
check("layer style on (drop shadow)", r.v.outcome === "verified" && r.v.active, `via ${r.v.via}, ${r.v.properties?.length} props`);
r = await call("ae_layer_style", { comp: "WK", layer: "B", style: "stroke" });
check("layer style on (stroke on solid)", r.v.outcome === "verified" && r.v.active, `via ${r.v.via}, path ${r.v.path}`);
const sp = (r.v.properties || []).find((p) => /size/i.test(p.name));
if (sp) {
  const s2 = await call("ae_set_layer", { comp: "WK", layer: "B", properties: { [`ADBE Layer Styles/frameFX/enabled/${sp.matchName}`]: 12 } });
  check("set a style value with ae_set_layer", s2.v.outcome === "verified", s2.text.slice(0, 160));
}
r = await call("ae_layer_style", { comp: "WK", layer: "T", style: "dropShadow", enabled: false });
check("layer style off", r.v.outcome === "verified" && !r.v.active, `active ${r.v.active}`);

// Menu commands
await call("ae_import", { paths: [tone], addToComp: "WK" });
r = await call("ae_layer_command", { comp: "WK", command: "audioToKeyframes", layers: ["tone.wav"] });
check("convert audio to keyframes", r.v.outcome === "verified" && r.v.newLayers?.length === 1, JSON.stringify(r.v.amplitude ?? r.v.mismatches ?? r.text.slice(0, 120)));
r = await call("ae_layer_command", { comp: "WK", command: "createShapesFromText", layers: ["T"] });
check("create shapes from text", r.v.outcome === "verified" && r.v.newLayers?.length === 1, r.v.newLayers?.[0]?.name ?? JSON.stringify(r.v.mismatches ?? r.text.slice(0, 120)));

// Label colors: change label 16, then put it back
const before = await call("ae_label_colors");
const l16 = before.v.labels?.[15];
check("read label colors", before.v.labels?.length === 16, JSON.stringify(l16));
if (l16) {
  r = await call("ae_label_colors", { set: [{ label: 16, name: "MCP Test", color: "#12ab34" }] });
  const got = r.v.labels?.[15];
  check("set label 16", r.v.outcome === "verified" && got?.name === "MCP Test" && /12AB34$/i.test(got?.color ?? ""), JSON.stringify(got));
  const orig = l16.color ? "#" + l16.color.slice(-6) : undefined;
  r = await call("ae_label_colors", { set: [{ label: 16, name: l16.name ?? "", ...(orig ? { color: orig } : {}) }] });
  check("restore label 16", JSON.stringify(r.v.labels?.[15]) === JSON.stringify(l16), JSON.stringify(r.v.labels?.[15]));
}

// Color settings
r = await call("ae_color_settings", { listProfiles: true });
check("read color settings", r.v.settings && "bitsPerChannel" in r.v.settings, JSON.stringify(r.v.settings));
r = await call("ae_color_settings", { bitsPerChannel: 32, linearBlending: true });
check("32 bpc + linear blending", r.v.outcome === "verified", JSON.stringify(r.v.settings));
r = await call("ae_color_settings", { engine: "ocio" });
check("OCIO engine", r.v.outcome === "verified" && r.v.settings?.engine === "ocio", JSON.stringify(r.v.settings ?? r.text.slice(0, 200)));
r = await call("ae_color_settings", { engine: "adobe", bitsPerChannel: 8, linearBlending: false });
check("back to Adobe engine", r.v.settings?.engine === "adobe", JSON.stringify(r.v.settings));

// Collect files
await call("ae_save_project", { path: resolve(dir, "wk.aep") });
r = await call("ae_collect_files", { folder: resolve(dir, "collected"), projectName: "wk-collected" });
const footage = existsSync(resolve(dir, "collected/Footage")) ? readdirSync(resolve(dir, "collected/Footage")) : [];
check("collect files", r.v.outcome === "verified" && existsSync(resolve(dir, "collected/wk-collected.aep")) && footage.includes("tone.wav"), `copied ${r.v.copied?.length}, footage: ${footage.join(", ")}`);

console.log(`\n${passed} passed, ${failed} failed`);
await c.close();
process.exit(failed ? 1 : 0);
