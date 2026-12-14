// Live test: Select Subject / Sky, Remove Background, layer masks, layer styles.
// Needs Photoshop with the plugin. Uses Windows' own wallpapers as test photos (pass others as args:
// node test/live/photoshop-ai.mjs <photo-with-subject> <photo-with-sky>). Closes its documents without saving.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const subjectPhoto = process.argv[2] ?? "C:\\Windows\\Web\\Wallpaper\\Spotlight\\img14.jpg";
const skyPhoto = process.argv[3] ?? "C:\\Windows\\Web\\Screen\\img102.jpg";
const dir = resolve("test/.tmp/ps-ai");
mkdirSync(dir, { recursive: true });

const c = new Client({ name: "ps-ai", version: "0" });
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
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + String(detail).slice(0, 240) : ""}`);
}
const V = (r) => r.v?.outcome === "verified";
async function snap(D, name) {
  const p = await call("ps_preview", { ...D, maxSize: 600 });
  if (p.image) writeFileSync(resolve(dir, name), Buffer.from(p.image.data, "base64"));
}

const st = await call("ps_status");
check("status", st.v.connected, `plugin ${st.v.pluginVersion}`);
if (!st.v.connected) process.exit(1);

// --- subject photo
let r = await call("ps_open", { path: subjectPhoto });
const D = { doc: r.v.document?.id };
check("open subject photo", V(r), r.v.document?.title);
const base = (await call("ps_document_info", D)).v.layers?.[0];
await call("ps_layer_op", { ...D, op: "duplicate", layer: base.id, name: "Cutout" });

r = await call("ps_selection", { ...D, op: "subject", layer: "Cutout" });
check("select subject", V(r), JSON.stringify(r.v.selection ?? r.v.mismatches ?? r.text));
r = await call("ps_mask", { ...D, layer: "Cutout", op: "add" });
check("mask from selection", V(r) && r.v.hasMask, JSON.stringify({ hasMask: r.v.hasMask, mism: r.v.mismatches, t: r.err ? r.text : undefined }));
r = await call("ps_mask", { ...D, layer: "Cutout", op: "add" });
check("second mask is an error", r.err, r.text.slice(0, 90));
r = await call("ps_mask", { ...D, layer: "Cutout", op: "disable" });
check("disable mask", V(r) && r.v.maskEnabled === false, JSON.stringify(r.v.mismatches ?? r.v.maskEnabled));
r = await call("ps_mask", { ...D, layer: "Cutout", op: "enable" });
check("enable mask", V(r) && r.v.maskEnabled === true, JSON.stringify(r.v.mismatches ?? r.v.maskEnabled));
r = await call("ps_mask", { ...D, layer: "Cutout", op: "invert" });
check("invert mask", V(r), r.err ? r.text : "");
await call("ps_mask", { ...D, layer: "Cutout", op: "invert" });
await call("ps_selection", { ...D, op: "none" });
await call("ps_set_layer", { ...D, layer: base.id, visible: false });

r = await call("ps_layer_style", { ...D, layer: "Cutout", style: "dropShadow", params: { color: "#000000", opacity: 60, size: 20, distance: 15 } });
check("drop shadow", V(r), JSON.stringify(r.v.styles ?? r.text));
r = await call("ps_layer_style", { ...D, layer: "Cutout", style: "stroke", params: { color: "#ff3366", size: 6 } });
check("stroke (shadow kept)", V(r) && r.v.styles?.dropShadow && r.v.styles?.stroke?.color === "#ff3366", JSON.stringify(r.v.styles ?? r.text));
r = await call("ps_layer_style", { ...D, layer: "Cutout", style: "outerGlow", params: { color: "#ffee88", size: 30 } });
check("outer glow", V(r), JSON.stringify(r.v.styles?.outerGlow ?? r.text));
r = await call("ps_layer_style", { ...D, layer: "Cutout", style: "colorOverlay", params: { color: "#22aa66", opacity: 40 } });
check("color overlay", V(r), JSON.stringify(r.v.styles?.colorOverlay ?? r.text));
r = await call("ps_layer_style", { ...D, layer: "Cutout", style: "innerShadow", params: { size: 8 } });
check("inner shadow", V(r), JSON.stringify(r.v.styles?.innerShadow ?? r.text));
await snap(D, "styled.jpg");
r = await call("ps_layer_style", { ...D, layer: "Cutout", style: "colorOverlay", enabled: false });
check("hide one style", V(r) && r.v.styles?.colorOverlay?.enabled === false, JSON.stringify(r.v.styles?.colorOverlay ?? r.text));
r = await call("ps_layer_style", { ...D, layer: "Cutout", style: "clear" });
check("clear styles", V(r), JSON.stringify(r.v.styles ?? r.text));

r = await call("ps_mask", { ...D, layer: "Cutout", op: "apply" });
check("apply mask", V(r) && !r.v.hasMask, JSON.stringify(r.v.mismatches ?? r.v.hasMask));

await call("ps_set_layer", { ...D, layer: base.id, visible: true });
await call("ps_layer_op", { ...D, op: "delete", layer: "Cutout" });
r = await call("ps_layer_op", { ...D, op: "removeBackground", layer: base.id });
check("remove background", V(r) && r.v.hasMask, JSON.stringify(r.v.mismatches ?? { hasMask: r.v.hasMask, converted: r.v.convertedFromBackground } ?? r.text));
await snap(D, "removed-bg.jpg");
r = await call("ps_mask", { ...D, layer: r.v.layer?.id ?? base.id, op: "delete" });
check("delete mask", V(r) && !r.v.hasMask, JSON.stringify(r.v.mismatches ?? r.v.hasMask));
await call("ps_close", { ...D, save: false });

// --- sky photo
r = await call("ps_open", { path: skyPhoto });
const S = { doc: r.v.document?.id };
r = await call("ps_selection", { ...S, op: "sky" });
check("select sky", V(r) && r.v.selection && r.v.selection.top <= 5, JSON.stringify(r.v.selection ?? r.v.mismatches ?? r.text));
r = await call("ps_selection", { ...S, op: "keep", fill: "#ff00aa", fillOpacity: 50, layer: (await call("ps_document_info", S)).v.layers?.[0]?.id });
await snap(S, "sky.jpg");
await call("ps_close", { ...S, save: false });

console.log(`\n${passed} passed, ${failed} failed. Previews in ${dir}`);
await c.close();
process.exit(failed ? 1 : 0);
