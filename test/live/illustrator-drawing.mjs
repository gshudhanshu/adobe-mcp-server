// Live check of the Illustrator drawing tools, in a new document: node test/live/illustrator-drawing.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const FG = `Add-Type 'using System; using System.Runtime.InteropServices; public class Fg { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); }'; $p = 0; [void][Fg]::GetWindowThreadProcessId([Fg]::GetForegroundWindow(), [ref]$p); (Get-Process -Id $p).ProcessName`;
const front = () => process.platform === "win32" ? execFileSync("powershell.exe", ["-NoProfile", "-Command", FG], { encoding: "utf8" }).trim() : "";
const c = new Client({ name: "live", version: "0" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"] }));
const run = async (label, name, args) => {
  const r = await c.callTool({ name, arguments: args });
  const img = r.content.find((x) => x.type === "image");
  if (img) writeFileSync(process.argv[2] ?? "test/live/out-illustrator.jpg", Buffer.from(img.data, "base64"));
  const text = r.content.find((x) => x.type === "text")?.text ?? "";
  console.log(`${label}: ${text.slice(0, 520)}`);
  try { return JSON.parse(text); } catch { return {}; }
};
const id = (r) => r.item?.uuid ?? r.uuid;
const before = front();
const S = { width: 800, height: 600 };
await run("new", "ai_new_document", { ...S });
await run("heart", "ai_draw_path", { d: "M50 90 C 10 60 0 40 0 25 A 25 25 0 0 1 50 25 A 25 25 0 0 1 100 25 C 100 40 90 60 50 90 Z", x: 30, y: 30, scale: 1.5, fill: "#e0245e" });
await run("donut", "ai_draw_path", { d: "M0 60a60 60 0 1 0 120 0a60 60 0 1 0-120 0zM30 60a30 30 0 1 0 60 0a30 30 0 1 0-60 0z", evenOdd: true, x: 230, y: 30, fill: "#1f6feb" });
await run("dashed wave", "ai_draw_path", { points: [{ anchor: [400, 100], out: [440, 20] }, { anchor: [500, 100], in: [460, 180], out: [540, 20] }, { anchor: [600, 100], in: [560, 180] }], stroke: "#222222", strokeWidth: 6, strokeStyle: { dashes: [18, 10], cap: "round", join: "round" } });
const arc = await run("arc for text", "ai_draw_path", { d: "M40 420 A 150 150 0 0 1 340 420", stroke: "#999999", strokeWidth: 1 });
await run("text on path", "ai_add_text", { text: "Text that follows a curve", onPath: id(arc), size: 28 });
const shape = await run("circle for text", "ai_draw_path", { d: "M400 380a90 90 0 1 0 180 0a90 90 0 1 0-180 0z", stroke: "#999999" });
const area = await run("text in shape", "ai_add_text", { text: "This text fills a circle and has too many words to fit inside it, so the rest of the words continue in the next frame, which is threaded to the first one and shows whatever did not fit in here before.", inShape: id(shape), size: 18 });
await run("threaded", "ai_add_text", { threadFrom: id(area), x: 610, y: 290, width: 160, height: 200, size: 18 });
await run("thread twice (refused)", "ai_add_text", { threadFrom: id(area), x: 610, y: 500, width: 100, height: 50 });
await run("no source", "ai_draw_path", {});
await run("bad data", "ai_draw_path", { d: "M0 0 X 3" });
await run("preview", "ai_preview", { maxSize: 900 });
const after = front();
console.log(before === after ? `front window unchanged (${after})` : `FOCUS CHANGED ${before} -> ${after}`);
await c.close();
