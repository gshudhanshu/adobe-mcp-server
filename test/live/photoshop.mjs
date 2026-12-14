// Live test for the Photoshop tools. Needs Photoshop running with the plugin installed.
// Works only in a new document it creates (and closes at the end without saving).
// Usage: node test/live/photoshop.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const dir = resolve("test/.tmp/ps");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const img = resolve(dir, "pattern.png");
execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=1", "-frames:v", "1", img]);

const c = new Client({ name: "ps-live", version: "0" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: { ...process.env, ADOBE_MCP_APPS: "ps", ADOBE_MCP_NO_UPDATE_CHECK: "1" } }));
let passed = 0, failed = 0;
async function call(name, args = {}) {
  const r = await c.callTool({ name, arguments: args });
  const text = r.content.find((x) => x.type === "text")?.text ?? "";
  const image = r.content.find((x) => x.type === "image");
  let v; try { v = JSON.parse(text); } catch { v = text; }
  return { err: !!r.isError, v, text, image };
}
function check(label, ok, detail) {
  if (ok) passed++; else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + String(detail).slice(0, 220) : ""}`);
}
const V = (r) => r.v?.outcome === "verified";

const st = await call("ps_status");
check("status", st.v.connected, `Photoshop ${st.v.appVersion}, plugin ${st.v.pluginVersion}`);
if (!st.v.connected) process.exit(1);

let r = await call("ps_new_document", { name: "MCP Test", width: 800, height: 600, resolution: 72 });
check("new document", V(r) && r.v.document.width === 800, JSON.stringify(r.v.document ?? r.text));
const docId = r.v.document?.id;
const D = { doc: docId };

r = await call("ps_add_layer", { ...D, type: "solid", name: "BG", color: "#203a5a" });
check("solid layer", V(r) && r.v.layer.name === "BG", r.v.layer?.kind ?? r.text);
r = await call("ps_add_layer", { ...D, type: "text", name: "Title", text: "Hello MCP", fontSize: 60, color: "#ffcc00", position: [100, 200] });
check("text layer", V(r) && r.v.layer.text?.contents === "Hello MCP", JSON.stringify(r.v.layer?.text ?? r.text));
r = await call("ps_set_layer", { ...D, layer: "Title", text: { contents: "Hello Photoshop", color: "#ff3366" }, opacity: 80, position: [60, 120] });
check("set text, color, opacity, position", V(r), JSON.stringify({ text: r.v.layer?.text, opacity: r.v.layer?.opacity, bounds: r.v.layer?.bounds, mism: r.v.mismatches, failed: r.v.failed }));
r = await call("ps_set_layer", { ...D, layer: "BG", blendMode: "multiply", name: "Background Color" });
check("blend mode + rename", V(r) && r.v.layer.name === "Background Color", `${r.v.layer?.blendMode}`);

r = await call("ps_add_layer", { ...D, type: "pixel", name: "Paint" });
check("pixel layer", V(r), r.v.layer?.kind);
r = await call("ps_selection", { ...D, op: "rect", bounds: [50, 50, 250, 200], layer: "Paint", fill: "#33ddaa" });
check("select + fill", V(r), JSON.stringify(r.v.selection ?? r.text));
await call("ps_selection", { ...D, op: "none" });
r = await call("ps_filter", { ...D, layer: "Paint", filter: "gaussianBlur", params: { radius: 8 } });
check("gaussian blur (pixels changed)", V(r), JSON.stringify(r.v.mismatches ?? r.v.layer?.bounds ?? r.text));
r = await call("ps_filter", { ...D, layer: "Paint", filter: "nope" });
check("bad filter is an error", r.err, r.text.slice(0, 80));

r = await call("ps_add_layer", { ...D, type: "adjustment", adjustment: "hueSaturation", params: { hue: 30, saturation: 10 }, name: "Hue" });
check("hue/saturation adjustment", V(r) && r.v.layer.name === "Hue", r.v.layer?.kind ?? r.text);
r = await call("ps_add_layer", { ...D, type: "adjustment", adjustment: "brightnessContrast", params: { brightness: 20, contrast: 10 } });
check("brightness/contrast adjustment", V(r), r.v.layer?.name ?? r.text);

r = await call("ps_layer_op", { ...D, op: "duplicate", layer: "Paint", name: "Paint 2" });
check("duplicate", V(r) && r.v.layer.name === "Paint 2", r.text.slice(0, 120));
r = await call("ps_layer_op", { ...D, op: "moveTo", layer: "Paint 2", target: "Background Color", placement: "below" });
check("move below", V(r), JSON.stringify(r.v.mismatches ?? r.v.layer?.path ?? r.text));
r = await call("ps_add_layer", { ...D, type: "group", name: "Group A", layers: ["Paint 2"] });
check("group from layers", V(r) && r.v.layer.children === 1, r.text.slice(0, 160));
r = await call("ps_layer_op", { ...D, op: "delete", layer: "Group A/Paint 2" });
check("delete by path", V(r), r.text.slice(0, 120));
r = await call("ps_layer_op", { ...D, op: "delete", layer: "No Such Layer" });
check("missing layer is an error", r.err, r.text.slice(0, 80));

r = await call("ps_place_image", { ...D, path: img, name: "Pattern", position: [450, 300], width: 200 });
check("place image", V(r), JSON.stringify(r.v.layer?.bounds ?? r.text));

r = await call("ps_canvas", { ...D, op: "resizeCanvas", width: 900, height: 700 });
check("resize canvas", V(r), `${r.v.document?.width}x${r.v.document?.height}`);
r = await call("ps_history", { ...D, op: "undo" });
check("undo", V(r), JSON.stringify(r.v.current ?? r.text));
r = await call("ps_document_info", D);
check("undo restored size", r.v.width === 800 && r.v.height === 600, `${r.v.width}x${r.v.height}, ${r.v.totalTopLayers} layers`);
r = await call("ps_history", D);
check("history lists MCP steps", (r.v.states || []).some((s) => /^MCP: /.test(s.name)), (r.v.states || []).map((s) => s.name).slice(-4).join(" | "));

r = await call("ps_preview", { ...D, maxSize: 600 });
if (r.image) writeFileSync(resolve(dir, "preview.jpg"), Buffer.from(r.image.data, "base64"));
check("preview image", !!r.image && r.image.data.length > 1000, r.text);

r = await call("ps_run_js", { code: "const d = helpers.findDoc(args.id); return { layers: d.layers.length };", args: { id: docId } });
check("run js", !r.err && r.v.layers > 0, r.text);

const psd = resolve(dir, "test.psd"), png = resolve(dir, "test.png");
r = await call("ps_save", { ...D, path: psd });
check("save psd", V(r) && existsSync(psd) && statSync(psd).size > 1000, `${r.v.bytes} bytes`);
r = await call("ps_save", { ...D, path: png });
check("save png copy", V(r) && existsSync(png), `${r.v.bytes} bytes`);

r = await call("ps_close", { ...D, save: false });
check("close", V(r), r.text.slice(0, 100));

console.log(`\n${passed} passed, ${failed} failed. Preview: ${resolve(dir, "preview.jpg")}`);
await c.close();
process.exit(failed ? 1 : 0);
