// Minimal MCP client for live tests against a running After Effects.
// Usage: node test/live/client.mjs '<json array of [tool, args]>'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

// FOCUS_CHECK=1: report when a command brings another program to the front (Windows).
const FG_PS = `Add-Type 'using System; using System.Runtime.InteropServices; public class Fg { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); }'; $p = 0; [void][Fg]::GetWindowThreadProcessId([Fg]::GetForegroundWindow(), [ref]$p); (Get-Process -Id $p).ProcessName`;
const front = () => process.env.FOCUS_CHECK && process.platform === "win32"
  ? execFileSync("powershell.exe", ["-NoProfile", "-Command", FG_PS], { encoding: "utf8" }).trim() : null;

const calls = JSON.parse(process.argv[2] ?? "[]");
const client = new Client({ name: "live-test", version: "0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"] }));

if (!calls.length) {
  const { tools } = await client.listTools();
  console.log(tools.map((t) => t.name).join("\n"));
}
for (const [name, args] of calls) {
  const before = front();
  const t0 = Date.now();
  const res = await client.callTool({ name, arguments: args ?? {} });
  const ms = Date.now() - t0;
  const after = front();
  const focus = before === null ? "" : before === after ? ` [front: ${after}, unchanged]` : ` [FOCUS CHANGED: ${before} -> ${after}]`;
  console.log(`\n=== ${name} (${ms} ms)${res.isError ? " ERROR" : ""}${focus}`);
  for (const c of res.content) {
    if (c.type === "text") console.log(c.text.length > 1500 ? c.text.slice(0, 1500) + " ..." : c.text);
    else if (c.type === "image") {
      const file = `test/live/out-${name}-${Date.now()}.${c.mimeType.split("/")[1]}`;
      writeFileSync(file, Buffer.from(c.data, "base64"));
      console.log(`[image ${c.mimeType}, ${Math.round(c.data.length * 0.75 / 1024)} KB -> ${file}]`);
    }
  }
}
await client.close();
