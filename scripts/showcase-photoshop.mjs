// Builds the website's Photoshop showcase through the MCP tools, exactly as an AI agent would.
// Needs Photoshop with the plugin. Writes site/img/shoe-after.jpg and site/data/ps-showcase-log.json.
// Usage: node scripts/showcase-photoshop.mjs [photo]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdirSync, writeFileSync } from "node:fs";

const photo = process.argv[2] ?? (await import("node:path")).resolve("site/img/shoe-before.jpg"); // a sample photo made with ChatGPT
const c = new Client({ name: "showcase", version: "0" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: { ...process.env, ADOBE_MCP_APPS: "ps", ADOBE_MCP_NO_UPDATE_CHECK: "1" } }));
// Photoshop's gradient layer has no tool of its own yet, so this one step uses the script tool.
const BACKDROP = `const stop = (r, g, b, at) => ({ _obj: "colorStop", color: { _obj: "RGBColor", red: r, grain: g, blue: b }, type: { _enum: "colorStopType", _value: "userStop" }, location: at, midpoint: 50 });
const full = (at) => ({ _obj: "transferSpec", opacity: { _unit: "percentUnit", _value: 100 }, location: at, midpoint: 50 });
await helpers.play([{ _obj: "make", _target: [{ _ref: "contentLayer" }], using: { _obj: "contentLayer", name: "Backdrop", type: { _obj: "gradientLayer", type: { _enum: "gradientType", _value: "radial" }, angle: { _unit: "angleUnit", _value: 90 }, scale: { _unit: "percentUnit", _value: 130 }, gradient: { _obj: "gradientClassEvent", name: "Peach", gradientForm: { _enum: "gradientForm", _value: "customStops" }, interfaceIconFrameDimmed: 4096, colors: [stop(255, 236, 214, 0), stop(255, 176, 144, 4096)], transparency: [full(0), full(4096)] } } } }]);
return { layers: app.activeDocument.layers.map((l) => l.name) };`;
const log = [];
async function call(name, args = {}) {
  const r = await c.callTool({ name, arguments: args });
  const t = r.content.find((x) => x.type === "text")?.text ?? "";
  const img = r.content.find((x) => x.type === "image");
  let v; try { v = JSON.parse(t); } catch { v = t; }
  // Keep only file names: the log is published on the website.
  const shown = { ...args }; if (shown.path) shown.path = shown.path.split(/[\\/]/).pop();
  if (shown.code) { shown.code = "(gradient backdrop)"; delete shown.args; }
  log.push({ tool: name, args: shown, outcome: v?.outcome ?? (r.isError ? "error" : "read"), mismatches: v?.mismatches });
  console.log(`${name}: ${r.isError ? "ERROR " + t.slice(0, 200) : v?.outcome ?? "ok"}`);
  if (r.isError) process.exitCode = 1;
  return { v, img };
}

let r = await call("ps_open", { path: photo });
const D = { doc: r.v.document.id };
const base = (await call("ps_document_info", D)).v.layers[0].id;
await call("ps_layer_op", { ...D, op: "duplicate", layer: base, name: "Shoe" });
await call("ps_layer_op", { ...D, op: "removeBackground", layer: "Shoe" });
await call("ps_set_layer", { ...D, layer: base, visible: false });
await call("ps_run_js", { undoName: "Gradient backdrop", args: D, code: BACKDROP });
await call("ps_layer_op", { ...D, op: "moveTo", layer: "Backdrop", target: "Shoe", placement: "below" });
await call("ps_add_layer", { ...D, type: "text", name: "Headline", text: "FASTER", font: "Impact", fontSize: 520, color: "#15242c", position: [60, 499] });
await call("ps_set_layer", { ...D, layer: "Headline", position: [56, 58] });
await call("ps_layer_op", { ...D, op: "moveTo", layer: "Headline", target: "Shoe", placement: "below" });
await call("ps_add_layer", { ...D, type: "pixel", name: "Ground shadow" });
await call("ps_layer_op", { ...D, op: "moveTo", layer: "Ground shadow", target: "Shoe", placement: "below" });
await call("ps_selection", { ...D, op: "ellipse", bounds: [480, 976, 1380, 1006], feather: 13, layer: "Ground shadow", fill: "#7a2f1a", fillOpacity: 55 });
await call("ps_selection", { ...D, op: "none" });
await call("ps_set_layer", { ...D, layer: "Shoe", scale: [88], rotate: 20, position: [215, 338] });
await call("ps_layer_style", { ...D, layer: "Shoe", style: "dropShadow", params: { color: "#5a1f10", opacity: 45, size: 50, distance: 30, angle: 100 } });
await call("ps_add_layer", { ...D, type: "adjustment", adjustment: "vibrance", params: { vibrance: 12 }, name: "Vibrance" });
r = await call("ps_preview", { ...D, maxSize: 1536 });
mkdirSync("site/img", { recursive: true });
mkdirSync("site/data", { recursive: true });
if (r.img) writeFileSync("site/img/shoe-after.jpg", Buffer.from(r.img.data, "base64"));
writeFileSync("site/data/ps-showcase-log.json", JSON.stringify(log, null, 1));
await c.close();
