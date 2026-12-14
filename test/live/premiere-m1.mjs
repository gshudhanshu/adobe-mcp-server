// Live test for Premiere M1. Needs Premiere Pro running with the plugin installed.
// Usage: node test/live/premiere-m1.mjs <work folder containing clipA.mp4 and clipB.mp4>
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const client = new Client({ name: "premiere-m1", version: "0" });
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
  if (!quiet) console.log(`\n=== ${name} ${JSON.stringify(args).slice(0, 120)} (${Date.now() - t0} ms)${res.isError ? " ERROR" : ""}\n${text.slice(0, 1400)}`);
  try { return JSON.parse(text); } catch { return text; }
}

// Wait for the plugin (Premiere may still be starting).
for (let i = 0; i < 60; i++) {
  const s = await call("pr_status", {}, true);
  if (s.connected) { console.log("connected", JSON.stringify(s)); break; }
  await new Promise((r) => setTimeout(r, 4000));
}

const proj = join(dir, "m1-test.prproj");
rmSync(proj, { force: true });
await call("pr_open_project", { path: proj, create: true });
const imp = await call("pr_import", { paths: [join(dir, "clipA.mp4"), join(dir, "clipB.mp4")] });
const ids = (imp.applied ?? []).map((i) => i.id);
const seq = await call("pr_create_sequence", { name: "M1 Seq", itemIds: ids });
await call("pr_list_sequences");
await call("pr_project_overview");
await call("pr_sequence_info", { sequence: seq.id, effects: true });
await call("pr_sequence_info", { sequence: seq.id, limit: 1 });
await call("pr_sequence_info", { sequence: "No such sequence" });
await call("pr_preview_frame", { sequence: seq.id, time: 1, maxSize: 640 });
await call("pr_preview_frame", { sequence: seq.id, time: 5.5, maxSize: 640 });
await call("pr_status");
// Save, so Premiere can be closed later without a "save changes?" prompt.
await call("pr_save_project");
await client.close();
