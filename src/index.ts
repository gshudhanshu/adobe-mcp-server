#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AfterEffectsBridge } from "./apps/aftereffects/bridge.js";
import { findAfterEffects } from "./apps/aftereffects/host.js";
import { installPanel, userPanelPath, writeUserPanel } from "./apps/aftereffects/install.js";
import { registerAfterEffectsTools } from "./apps/aftereffects/tools.js";
import { bridgeRoot } from "./core/paths.js";
import { checkForUpdate } from "./core/update.js";

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "dev";

const INSTRUCTIONS = `Controls Adobe After Effects running on this computer.
- Start with ae_status, then ae_project_overview / ae_comp_info to learn the project. Use ids from those results.
- comp defaults to the active comp; layers can be referenced by index, name or { id } (ids survive reordering).
- Every change is one undo step ("MCP: ..."); ae_undo reverts it.
- Write results carry "outcome": verified (read back and matches), partial (see "failed"/"mismatches"), not_applied (error, nothing confirmed) or unknown (AE never answered: inspect before retrying). Only report success for verified.
- Large comps and projects come in pages: pass nextOffset back as offset.
- If ae_status shows a non-English After Effects, use matchNames in property paths.
- After visual changes, use ae_preview_frame to look at the result before saying it is done.
- Prefer the specific tools; use ae_run_script (ExtendScript ES3) only for gaps.`;

async function serve() {
  try { writeUserPanel(); } catch { /* best effort */ }
  void checkForUpdate(VERSION).catch(() => undefined);
  const server = new McpServer({ name: "adobe-mcp-server", version: VERSION }, { instructions: INSTRUCTIONS });
  registerAfterEffectsTools(server, new AfterEffectsBridge());
  await server.connect(new StdioServerTransport());
}

async function doctor() {
  const ae = await findAfterEffects(true);
  const bridge = new AfterEffectsBridge();
  console.log(`adobe-mcp-server ${VERSION}`);
  console.log(`Bridge folder: ${bridgeRoot()}`);
  console.log(`After Effects: ${ae ? `${ae.executable} (${ae.running ? "running" : "not running"})` : "not found"}`);
  console.log(`Panel: ${bridge.panelStatus().alive ? "open" : "not open (optional)"}`);
  if (ae?.running) {
    try {
      const res = await bridge.call<{ appVersion: string; projectName: string }>("status", {}, { timeoutMs: 20_000 });
      console.log(`Round trip: OK in ${res.ms} ms via ${res.transport} (AE ${res.value.appVersion}, project "${res.value.projectName}")`);
    } catch (e) {
      const err = e as Error & { hint?: string };
      console.log(`Round trip: FAILED - ${err.message}${err.hint ? `\n  Hint: ${err.hint}` : ""}`);
      process.exitCode = 1;
    }
  }
}

function install() {
  const res = installPanel();
  for (const p of res.installed) console.log(`Installed panel: ${p}`);
  for (const f of res.failed) console.log(`Could not write to ${f.folder}: ${f.error}`);
  if (res.failed.length) {
    console.log(
      process.platform === "win32"
        ? "\nRun this command from a terminal opened with \"Run as administrator\" to write into Program Files."
        : "\nRe-run with sudo to write into /Applications.",
    );
    process.exitCode = 1;
  }
  if (!res.installed.length && !res.failed.length) console.log("No After Effects installation found.");
  console.log(`\nNo admin rights? Run it floating via File > Scripts > Run Script File... > ${userPanelPath()}`);
  if (res.installed.length) console.log("\nRestart After Effects, then open Window > AdobeMCP.jsx and dock it anywhere.");
}

async function update() {
  const info = await checkForUpdate(VERSION, true);
  console.log(`Installed: v${info.current}`);
  console.log(`Latest:    ${info.latest ? `v${info.latest}` : "unknown (offline?)"}`);
  console.log(info.available ? "\nA newer version is available." : "\nYou are on the latest version.");
  console.log(`\nRefreshing the After Effects panel files...`);
  install();
  console.log(`\nTo update the server: restart your AI app (npx fetches the latest version).\nIn After Effects, click "Reload panel" in the Adobe MCP panel.`);
}

function help() {
  console.log(`adobe-mcp-server ${VERSION}

Usage:
  adobe-mcp-server                 Start the MCP server (stdio). This is what MCP clients run.
  adobe-mcp-server doctor          Check that After Effects can be reached.
  adobe-mcp-server install-panel   Optional: install the dockable panel for faster commands.
  adobe-mcp-server update          Check for a new version and refresh the panel files.

Claude Code:  claude mcp add adobe -- npx -y github:gshudhanshu/adobe-mcp-server`);
}

const cmd = process.argv[2];
const actions: Record<string, () => unknown> = { doctor, "install-panel": install, update, help, "--help": help, "-h": help, "--version": () => console.log(VERSION) };
Promise.resolve(cmd ? (actions[cmd] ?? help)() : serve()).catch((e) => {
  console.error(e);
  process.exit(1);
});
