// Builds the website's Photoshop showcase through the MCP tools, exactly as an AI agent would.
// Needs Photoshop with the plugin. Writes site/img/ps-showcase.jpg and site/data/ps-showcase-log.json.
// Usage: node scripts/showcase-photoshop.mjs [photo]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdirSync, writeFileSync } from "node:fs";

const photo = process.argv[2] ?? (await import("node:path")).resolve("test/.tmp/vase.png"); // from scripts/make-showcase-photo.py
const c = new Client({ name: "showcase", version: "0" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: { ...process.env, ADOBE_MCP_APPS: "ps", ADOBE_MCP_NO_UPDATE_CHECK: "1" } }));
const log = [];
async function call(name, args = {}) {
  const r = await c.callTool({ name, arguments: args });
  const t = r.content.find((x) => x.type === "text")?.text ?? "";
  const img = r.content.find((x) => x.type === "image");
  let v; try { v = JSON.parse(t); } catch { v = t; }
  // Keep only file names: the log is published on the website.
  const shown = { ...args }; if (shown.path) shown.path = shown.path.split(/[\\/]/).pop();
  log.push({ tool: name, args: shown, outcome: v?.outcome ?? (r.isError ? "error" : "read"), mismatches: v?.mismatches });
  console.log(`${name}: ${r.isError ? "ERROR " + t.slice(0, 200) : v?.outcome ?? "ok"}`);
  if (r.isError) process.exitCode = 1;
  return { v, img };
}

let r = await call("ps_open", { path: photo });
const D = { doc: r.v.document.id };
await call("ps_canvas", { ...D, op: "resizeImage", width: 1600, height: 1000 });
const base = (await call("ps_document_info", D)).v.layers[0].id;
await call("ps_layer_op", { ...D, op: "duplicate", layer: base, name: "Vase" });
await call("ps_selection", { ...D, op: "subject", layer: "Vase" });
await call("ps_mask", { ...D, layer: "Vase", op: "add" });
await call("ps_selection", { ...D, op: "none" });
await call("ps_add_layer", { ...D, type: "solid", name: "Backdrop", color: "#ecdcc8" });
await call("ps_layer_op", { ...D, op: "moveTo", layer: "Backdrop", target: "Vase", placement: "below" });
await call("ps_set_layer", { ...D, layer: base, visible: false });
await call("ps_layer_style", { ...D, layer: "Vase", style: "dropShadow", params: { color: "#4a2f1c", opacity: 40, size: 45, distance: 35, angle: 120 } });
await call("ps_set_layer", { ...D, layer: "Vase", scale: [85], position: [930, 110] });
await call("ps_add_layer", { ...D, type: "text", name: "Title", text: "Vessel", fontSize: 150, color: "#173f44", position: [110, 470] });
await call("ps_add_layer", { ...D, type: "text", name: "Caption", text: "Cut out, shadowed and set by an AI agent", fontSize: 30, color: "#4a2f1c", position: [116, 540] });
await call("ps_add_layer", { ...D, type: "adjustment", adjustment: "vibrance", params: { vibrance: 25 }, name: "Vibrance" });
r = await call("ps_preview", { ...D, maxSize: 1600 });
mkdirSync("site/img", { recursive: true });
mkdirSync("site/data", { recursive: true });
if (r.img) writeFileSync("site/img/ps-showcase.jpg", Buffer.from(r.img.data, "base64"));
writeFileSync("site/data/ps-showcase-log.json", JSON.stringify(log, null, 1));
await c.close();
