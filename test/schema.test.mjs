// Starts the built server (dist/index.js) and checks every tool definition for
// things that break MCP clients. Needs `npm run build` first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const DIST = "dist/index.js";

test("tool schemas are client-safe", { skip: !existsSync(DIST) && "run npm run build first" }, async () => {
  // Not the real folder: starting the server rewrites the panel files After Effects uses.
  const home = mkdtempSync(join(tmpdir(), "adobe-mcp-schema-"));
  const client = new Client({ name: "schema-test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [DIST],
      env: { ...process.env, ADOBE_MCP_HOME: home, ADOBE_MCP_APPS: "ae,pr,ps,ai,me,id,an,au", ADOBE_MCP_NO_UPDATE_CHECK: "1" },
    }),
  );
  try {
    const { tools } = await client.listTools();
    assert.ok(tools.length >= 20, `expected the After Effects tools, got ${tools.length}`);
    const names = new Set();
    const bytes = {};
    for (const t of tools) {
      assert.match(t.name, /^[a-z][a-z0-9_]{2,63}$/, `bad tool name ${t.name}`);
      assert.ok(!names.has(t.name), `duplicate tool ${t.name}`);
      names.add(t.name);
      assert.ok(t.description && t.description.length >= 20, `${t.name}: description too short`);
      const s = t.inputSchema;
      assert.equal(s.type, "object", `${t.name}: input schema must be an object`);
      // Top-level combinators break several clients (and Claude's tool API).
      for (const k of ["anyOf", "oneOf", "allOf", "not", "$ref"]) {
        assert.ok(!(k in s), `${t.name}: top-level "${k}" in input schema`);
      }
      assert.ok(t.annotations && typeof t.annotations.readOnlyHint === "boolean", `${t.name}: missing readOnlyHint`);
      const app = t.name.slice(0, 2);
      bytes[app] = (bytes[app] ?? 0) + JSON.stringify(t).length;
    }
    // Keep the whole tool list small enough not to crowd the model's context.
    // About 30k tokens. Users can list fewer apps with ADOBE_MCP_APPS.
    // The four apps that are always listed; InDesign, Animate, Audition and Media Encoder are listed only where installed.
    const { id, an, au, me, ...always } = bytes;
    const total = Object.values(always).reduce((a, b) => a + b, 0);
    assert.ok(total < 118_000, `the default tool list is ${total} bytes`);
    assert.ok(id < 30_000 && an < 33_000 && au < 24_000 && me < 16_000, `InDesign ${id}, Animate ${an}, Audition ${au}, Media Encoder ${me} bytes`);
  } finally {
    await client.close();
  }
});
