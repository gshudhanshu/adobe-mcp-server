// Minimal MCP client for live tests against a running After Effects.
// Usage: node test/live/client.mjs '<json array of [tool, args]>'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeFileSync } from "node:fs";

const calls = JSON.parse(process.argv[2] ?? "[]");
const client = new Client({ name: "live-test", version: "0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"] }));

if (!calls.length) {
  const { tools } = await client.listTools();
  console.log(tools.map((t) => t.name).join("\n"));
}
for (const [name, args] of calls) {
  const t0 = Date.now();
  const res = await client.callTool({ name, arguments: args ?? {} });
  const ms = Date.now() - t0;
  console.log(`\n=== ${name} (${ms} ms)${res.isError ? " ERROR" : ""}`);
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
