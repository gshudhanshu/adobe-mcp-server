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
      env: { ...process.env, ADOBE_MCP_HOME: home, ADOBE_MCP_NO_UPDATE_CHECK: "1" },
    }),
  );
  try {
    const { tools } = await client.listTools();
    assert.ok(tools.length >= 20, `expected the After Effects tools, got ${tools.length}`);
    const names = new Set();
    let totalBytes = 0;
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
      totalBytes += JSON.stringify(t).length;
    }
    // Keep the whole tool list small enough not to crowd the model's context.
    // About 30k tokens. Users can list fewer apps with ADOBE_MCP_APPS.
    // All four apps together; ADOBE_MCP_APPS lists fewer for clients with tight context.
    assert.ok(totalBytes < 125_000, `tool list is ${totalBytes} bytes`);
  } finally {
    await client.close();
  }
});
