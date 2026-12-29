#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AfterEffectsBridge } from "./apps/aftereffects/bridge.js";
import { findAfterEffects } from "./apps/aftereffects/host.js";
import { installPanel, uninstallPanel, userBackgroundPath, userPanelPath, writeUserPanel } from "./apps/aftereffects/install.js";
import { registerAfterEffectsTools } from "./apps/aftereffects/tools.js";
import { installPremierePlugin, uninstallPremierePlugin } from "./apps/premiere/install.js";
import { registerPremiereTools } from "./apps/premiere/tools.js";
import { installPhotoshopPlugin, uninstallPhotoshopPlugin } from "./apps/photoshop/install.js";
import { installIllustratorPanel, panelInstalled as aiPanelInstalled, uninstallIllustratorPanel } from "./apps/illustrator/install.js";
import { beatIsCurrent, mediaEncoderHost, readBeat, RUNNER_HOWTO } from "./apps/mediaencoder/bridge.js";
import { betaInstalled, installMediaEncoderPlugin, installMediaEncoderRunner, uninstallMediaEncoderPlugin, uninstallMediaEncoderRunner } from "./apps/mediaencoder/install.js";
import { registerMediaEncoderTools } from "./apps/mediaencoder/tools.js";
import { registerPhotoshopTools } from "./apps/photoshop/tools.js";
import { IllustratorBridge } from "./apps/illustrator/bridge.js";
import { illustratorHost } from "./apps/illustrator/host.js";
import { registerIllustratorTools } from "./apps/illustrator/tools.js";
import { AnimateBridge, animateHost } from "./apps/animate/bridge.js";
import { installAnimateRunner, runnerInstalled as anRunnerInstalled, uninstallAnimateRunner } from "./apps/animate/install.js";
import { registerAnimateTools } from "./apps/animate/tools.js";
import { auditionHost, AuditionBridge } from "./apps/audition/bridge.js";
import { registerAuditionTools } from "./apps/audition/tools.js";
import { InDesignBridge, indesignHost } from "./apps/indesign/bridge.js";
import { registerInDesignTools } from "./apps/indesign/tools.js";
import { Hub } from "./core/hub.js";
import { bridgeRoot } from "./core/paths.js";
import { slimTransport } from "./core/slim-tools.js";
import { checkForUpdate } from "./core/update.js";

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "dev";

const INSTRUCTIONS = `Controls Adobe After Effects (ae_* tools), Premiere Pro (pr_* tools), Photoshop (ps_* tools), Illustrator (ai_* tools), InDesign (id_* tools), Animate (an_* tools), Audition (au_* tools) and Media Encoder (me_* tools) running on this computer.
- Illustrator: start with ai_status, then ai_document_info / ai_list_items for item uuids. Coordinates are points from the active artboard's top-left, y down. Each ai_* change is one undo step (ai_history). Use ai_preview to look at the result.
- Photoshop: start with ps_status, then ps_document_info for layer ids. Each change is one history step (ps_history undoes it). Use ps_preview to look at the result.
- InDesign: start with id_status, then id_document_info / id_list_items for item ids. Points from the page's top left, or "10 mm"; pages count from 1. Look with id_preview, and fix overset text before exporting.
- Animate: start with an_status, then an_document_info / an_timeline / an_items for ids. doc (an open document), scene or symbol pick what to work on; default: what is on screen. Frames, layers and scenes count from 1; pixels from the stage's top left. an_animate sets keyframes with tweens in one call; look with an_preview. Animate has no undo for scripts: save first (an_save) before large changes to the user's file.
- Audition: start with au_status. au_new_session builds a session in one call; au_mix changes levels, EQ and effects into a new session file; au_duck lowers music under speech; au_process runs files through effects or to a loudness target; au_mixdown exports.
- Media Encoder: start with me_status, then me_presets for a preset name. me_add_job queues a render, me_wait checks the finished file on disk. The queue is shared with the user: ask before stopping or clearing it.
- Premiere: start with pr_status, then pr_list_sequences. Pass sequence ids explicitly; results that fell back to the open sequence say usedActiveSequence. Use pr_preview_frame to look at the edit.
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
  const apps = await enabledApps();
  if (apps.has("ae")) registerAfterEffectsTools(server, new AfterEffectsBridge());
  if (apps.has("ai")) registerIllustratorTools(server, new IllustratorBridge());
  if (apps.has("id")) registerInDesignTools(server, new InDesignBridge());
  if (apps.has("an")) registerAnimateTools(server, new AnimateBridge());
  if (apps.has("au")) registerAuditionTools(server, new AuditionBridge());
  if (apps.has("pr") || apps.has("ps") || apps.has("me")) {
    const hub = new Hub();
    void hub.start(); // listen early so the plugins can connect before the first call
    if (apps.has("pr")) registerPremiereTools(server, hub, VERSION);
    if (apps.has("ps")) registerPhotoshopTools(server, hub, VERSION);
    if (apps.has("me")) registerMediaEncoderTools(server, hub, VERSION);
  }
  await server.connect(slimTransport(new StdioServerTransport()));
}

/**
 * ADOBE_MCP_APPS=ae,pr,ps,ai,me,id,an,au picks the apps whose tools are listed. Without it: the
 * first four always, InDesign, Animate, Audition and Media Encoder only where they are installed, to keep the list short.
 */
async function enabledApps(): Promise<Set<string>> {
  const v = process.env.ADOBE_MCP_APPS?.trim();
  if (v) return new Set(v.split(/[\s,]+/).map((x) => x.toLowerCase()));
  const apps = new Set(["ae", "pr", "ps", "ai"]);
  if (await indesignHost.find().catch(() => null)) apps.add("id");
  if (await animateHost.find().catch(() => null)) apps.add("an");
  if (await auditionHost.find().catch(() => null)) apps.add("au");
  if (await mediaEncoderHost.find().catch(() => null)) apps.add("me");
  return apps;
}

async function doctor() {
  const ae = await findAfterEffects(true);
  const bridge = new AfterEffectsBridge();
  console.log(`adobe-mcp-server ${VERSION}`);
  console.log(`Bridge folder: ${bridgeRoot()}`);
  console.log(`After Effects: ${ae ? `${ae.executable} (${ae.running ? "running" : "not running"})` : "not found"}`);
  console.log(`Background runner or panel: ${bridge.panelStatus().alive ? "active" : "not active (optional; without it, commands bring After Effects to the front)"}`);
  const hub = new Hub();
  await hub.start();
  const pr = await hub.waitFor("premiere", 4000);
  console.log(`Premiere plugin: ${pr ? `connected (Premiere ${pr.appVersion}, plugin ${pr.pluginVersion}) via hub port ${hub.port} [${hub.mode}]` : `not connected (hub port ${hub.port}). Install with "adobe-mcp-server install premiere", restart Premiere, open Window > UXP Plugins > Adobe MCP.`}`);
  const ps = await hub.waitFor("photoshop", 1500);
  console.log(`Photoshop plugin: ${ps ? `connected (Photoshop ${ps.appVersion}, plugin ${ps.pluginVersion})` : `not connected. Install with "adobe-mcp-server install photoshop", then restart Photoshop.`}`);
  const me = await hub.waitFor("mediaencoder", 1500);
  const meApp = await mediaEncoderHost.find(true);
  console.log(`Media Encoder: ${meApp ? `${meApp.executable} (${meApp.running ? "running" : "not running"})` : "not found"}`);
  if (me) console.log(`Media Encoder plugin: connected (Media Encoder ${me.appVersion}, plugin ${me.pluginVersion})`);
  else if (meApp) console.log(`Media Encoder background runner: ${meApp.running && beatIsCurrent(readBeat(), meApp) ? "active" : `not active. ${RUNNER_HOWTO}`}`);
  hub.stop();
  const ai = await illustratorHost.find(true);
  console.log(`Illustrator: ${ai ? `${ai.executable} (${ai.running ? "running" : "not running"})` : "not found"}`);
  if (ai?.running) {
    try {
      const t0 = Date.now();
      const r = await new IllustratorBridge().call<{ appVersion: string; documents: unknown[] }>("status", {}, { timeoutMs: 20_000 });
      console.log(`Illustrator round trip: OK in ${Date.now() - t0} ms (Illustrator ${r.appVersion}, ${r.documents.length} documents open)`);
    } catch (e) {
      const err = e as Error & { hint?: string };
      console.log(`Illustrator round trip: FAILED - ${err.message}${err.hint ? `\n  Hint: ${err.hint}` : ""}`);
      process.exitCode = 1;
    }
  }
  for (const [label, host, app] of [["InDesign", indesignHost, () => new InDesignBridge()], ["Animate", animateHost, () => new AnimateBridge()], ["Audition", auditionHost, () => new AuditionBridge()]] as const) {
    const found = await host.find(true);
    if (label === "Animate" && found && !anRunnerInstalled()) console.log("Animate background runner: not installed (optional; without it, commands bring Animate to the front). Install with \"adobe-mcp-server install animate\".");
    console.log(`${label}: ${found ? `${found.executable} (${found.running ? "running" : "not running"})` : "not found"}`);
    if (!found?.running) continue;
    try {
      const t0 = Date.now();
      const r = await app().call<{ appVersion: string }>("status", {}, { timeoutMs: 20_000 });
      console.log(`${label} round trip: OK in ${Date.now() - t0} ms (${label} ${r.appVersion})`);
    } catch (e) {
      const err = e as Error & { hint?: string };
      console.log(`${label} round trip: FAILED - ${err.message}${err.hint ? `\n  Hint: ${err.hint}` : ""}`);
      process.exitCode = 1;
    }
  }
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
  for (const p of res.installed) console.log(`Installed ${/Startup/.test(p) ? "background runner" : "panel"}: ${p}`);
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
  if (res.installed.length) {
    console.log("\nRestart After Effects. Commands then run in the background, without bringing AE to the front.");
    console.log(`To start that now without restarting: File > Scripts > Run Script File... > ${userBackgroundPath()}`);
    console.log("The panel (Window > AdobeMCP.jsx) is optional: it shows status and recent commands.");
  }
}

function installPr() {
  const r = installPremierePlugin();
  console.log(`Installed the Premiere Pro plugin:\n  ${r.folder}`);
  for (const f of r.registry) console.log(`Registered in ${f}`);
  if (r.removed.length) console.log(`Removed old versions: ${r.removed.join(", ")}`);
  console.log("\nRestart Premiere Pro, then open Window > UXP Plugins > Adobe MCP once (dock it anywhere).");
}

function installPs() {
  const r = installPhotoshopPlugin();
  console.log(`Installed the Photoshop plugin:\n  ${r.folder}`);
  for (const f of r.registry) console.log(`Registered in ${f}`);
  if (r.removed.length) console.log(`Removed old versions: ${r.removed.join(", ")}`);
  console.log("\nRestart Photoshop. The plugin loads on its own (its panel is under Plugins > Adobe MCP).");
}

function installMe() {
  const c = installMediaEncoderRunner();
  console.log(`Installed the Media Encoder background runner:\n  ${c.folder}`);
  sayUnsigned(c.unsigned);
  if (betaInstalled()) {
    const r = installMediaEncoderPlugin();
    console.log(`Installed the plugin for Media Encoder Beta:\n  ${r.folder}`);
    for (const f of r.registry) console.log(`Registered in ${f}`);
    if (r.removed.length) console.log(`Removed old versions: ${r.removed.join(", ")}`);
    console.log("In Media Encoder Beta, open the Adobe MCP panel once from the Window menu.");
  }
  console.log("\nRestart Media Encoder when nothing is rendering. There is no panel to open.");
}

/** Adobe apps installed on this computer, by their install folder names. */
function installedApps(): Set<string> {
  const base = process.platform === "win32" ? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Adobe") : "/Applications";
  const found = new Set<string>();
  let names: string[] = [];
  try { names = fs.readdirSync(base); } catch { /* none */ }
  for (const n of names) {
    if (/^Adobe After Effects/i.test(n)) found.add("ae");
    else if (/^Adobe Premiere Pro/i.test(n)) found.add("pr");
    else if (/^Adobe Photoshop(?! Elements| Lightroom)/i.test(n)) found.add("ps");
    else if (/^Adobe Illustrator/i.test(n)) found.add("ai");
    else if (/^Adobe Media Encoder/i.test(n)) found.add("me");
    else if (/^Adobe Animate/i.test(n)) found.add("an");
  }
  return found;
}

/** `install` with no app name: set up every Adobe app found here. */
function installAll() {
  const apps = installedApps();
  const steps: [string, string, () => void][] = [
    ["ps", "Photoshop", installPs],
    ["pr", "Premiere Pro", installPr],
    ["ai", "Illustrator", installAiPanel],
    ["an", "Animate", installAn],
    ["me", "Media Encoder", installMe],
    ["ae", "After Effects", install],
  ];
  const done: string[] = [], failed: string[] = [];
  for (const [key, label, fn] of steps) {
    if (!apps.has(key)) { console.log(`\n== ${label}: not found, skipped`); continue; }
    console.log(`\n== ${label}`);
    const before = process.exitCode;
    try { fn(); } catch (e) { console.log(`Failed: ${(e as Error).message}`); process.exitCode = 1; }
    (process.exitCode && process.exitCode !== before ? failed : done).push(label);
  }
  console.log(`\n== Done${done.length ? `: ${done.join(", ")}` : ""}${failed.length ? `. Not finished: ${failed.join(", ")} (see above)` : ""}.`);
  if (!apps.size) console.log("No Adobe apps were found. Name one: install aftereffects | premiere | photoshop | illustrator | animate | mediaencoder");
  else console.log("Restart each app to load its panel.");
}

function installApp() {
  const which = (process.argv[3] ?? "").toLowerCase();
  if (["", "all"].includes(which)) return installAll();
  if (["premiere", "pr", "premierepro"].includes(which)) return installPr();
  if (["photoshop", "ps"].includes(which)) return installPs();
  if (["mediaencoder", "me", "ame", "media-encoder"].includes(which)) return installMe();
  if (["aftereffects", "ae", "after-effects"].includes(which)) return install();
  if (["illustrator", "ai"].includes(which)) return installAiPanel();
  if (["animate", "an"].includes(which)) return installAn();
  console.log("Usage: adobe-mcp-server install [all | aftereffects | premiere | photoshop | illustrator | animate | mediaencoder]");
  process.exitCode = 1;
}

function sayUnsigned(u: { set: string[]; failed: string[] }) {
  if (u.set.length) console.log(`Allowed unsigned CEP extensions for your user (PlayerDebugMode=1):\n  ${u.set.join("\n  ")}`);
  if (u.failed.length) console.log(`Could not set PlayerDebugMode for CSXS ${u.failed.join(", ")}; it may not load.`);
}

function installAn() {
  const r = installAnimateRunner();
  console.log(`Installed the Animate background runner:\n  ${r.folder}`);
  sayUnsigned(r.unsigned);
  console.log("\nRestart Animate. The an_* tools then run in the background, without bringing Animate to the front. They also work without it.");
}

function installAiPanel() {
  const r = installIllustratorPanel();
  console.log(`Installed the Illustrator status panel:\n  ${r.folder}`);
  sayUnsigned(r.unsigned);
  console.log("\nThe panel is optional: ai_* tools work without it. Restart Illustrator, then open Window > Extensions > Adobe MCP and dock it anywhere.");
}

function uninstallApp() {
  const which = (process.argv[3] ?? "").toLowerCase();
  if (["illustrator", "ai"].includes(which)) {
    const removed = uninstallIllustratorPanel();
    console.log(removed.length ? `Removed:\n  ${removed.join("\n  ")}\nRestart Illustrator.` : "The Illustrator panel was not installed.");
    return;
  }
  if (["animate", "an"].includes(which)) {
    const removed = uninstallAnimateRunner();
    console.log(removed.length ? `Removed:\n  ${removed.join("\n  ")}\nRestart Animate.` : "The Animate background runner was not installed.");
    return;
  }
  if (["mediaencoder", "me", "ame", "media-encoder"].includes(which)) {
    const removed = [...uninstallMediaEncoderRunner(), ...uninstallMediaEncoderPlugin()];
    console.log(removed.length ? `Removed:\n  ${removed.join("\n  ")}\nRestart Media Encoder when nothing is rendering.` : "The Media Encoder runner was not installed.");
    return;
  }
  if (["photoshop", "ps"].includes(which)) {
    const removed = uninstallPhotoshopPlugin();
    console.log(removed.length ? `Removed:\n  ${removed.join("\n  ")}\nRestart Photoshop.` : "The Photoshop plugin was not installed.");
    return;
  }
  if (["aftereffects", "ae", "after-effects"].includes(which)) {
    const r = uninstallPanel();
    for (const f of r.installed) console.log(`Removed: ${f}`);
    for (const f of r.failed) console.log(`Could not remove from ${f.folder}: ${f.error}`);
    if (r.failed.length) { console.log(process.platform === "win32" ? "\nRun this from a terminal opened with \"Run as administrator\"." : "\nRe-run with sudo."); process.exitCode = 1; }
    console.log(r.installed.length ? "Restart After Effects." : r.failed.length ? "" : "The After Effects panel and background runner were not installed.");
    return;
  }
  if (!["premiere", "pr", "premierepro"].includes(which)) { console.log("Usage: adobe-mcp-server uninstall aftereffects | premiere | photoshop | illustrator | animate | mediaencoder"); process.exitCode = 1; return; }
  const removed = uninstallPremierePlugin();
  console.log(removed.length ? `Removed:\n  ${removed.join("\n  ")}\nRestart Premiere Pro.` : "The Premiere plugin was not installed.");
}

async function update() {
  const info = await checkForUpdate(VERSION, true);
  console.log(`Installed: v${info.current}`);
  console.log(`Latest:    ${info.latest ? `v${info.latest}` : "unknown (offline?)"}`);
  console.log(info.available ? "\nA newer version is available." : "\nYou are on the latest version.");
  console.log(`\nRefreshing the After Effects panel files...`);
  install();
  try {
    const r = installPremierePlugin();
    console.log(`\nRefreshed the Premiere Pro plugin (${r.folder}). Restart Premiere to load it.`);
  } catch (e) { console.log(`\nPremiere plugin not refreshed: ${(e as Error).message}`); }
  if (aiPanelInstalled()) {
    try { installIllustratorPanel(); console.log("\nRefreshed the Illustrator panel. Restart Illustrator to load it."); }
    catch (e) { console.log(`\nIllustrator panel not refreshed: ${(e as Error).message}`); }
  }
  if (anRunnerInstalled()) {
    try { installAnimateRunner(); console.log("\nRefreshed the Animate background runner. Restart Animate to load it."); }
    catch (e) { console.log(`\nAnimate background runner not refreshed: ${(e as Error).message}`); }
  }
  console.log(`\nTo update the server: restart your AI app (npx fetches the latest version).\nIn After Effects, click "Reload panel" in the Adobe MCP panel.`);
}

function help() {
  console.log(`adobe-mcp-server ${VERSION}

Usage:
  adobe-mcp-server                 Start the MCP server (stdio). This is what MCP clients run.
  adobe-mcp-server doctor          Check that After Effects, Premiere Pro, Photoshop, Illustrator, InDesign, Animate, Audition and Media Encoder can be reached.
  adobe-mcp-server install          Set up every Adobe app found (run as administrator for the docked After Effects panel).
  adobe-mcp-server install premiere   Install the Premiere Pro plugin (required for pr_* tools).
  adobe-mcp-server install photoshop  Install the Photoshop plugin (required for ps_* tools).
  adobe-mcp-server install mediaencoder  Install the Media Encoder background runner (required for me_* tools), and the plugin for Media Encoder Beta.
  adobe-mcp-server install-panel   Optional: install the After Effects background runner and panel (faster, stays in the background).
  adobe-mcp-server install illustrator  Optional: a dockable Illustrator panel showing what the AI is doing.
  adobe-mcp-server install animate  Optional: run Animate commands in the background (otherwise each one brings Animate to the front).
  adobe-mcp-server uninstall aftereffects|premiere|photoshop|illustrator|animate|mediaencoder  Remove a plugin or panel.
  adobe-mcp-server update          Check for a new version and refresh the panel files.

Claude Code:  claude mcp add adobe -- npx -y adobe-mcp-server@latest`);
}

const cmd = process.argv[2];
const actions: Record<string, () => unknown> = { doctor, "install-panel": install, install: installApp, uninstall: uninstallApp, update, help, "--help": help, "-h": help, "--version": () => console.log(VERSION) };
Promise.resolve(cmd ? (actions[cmd] ?? help)() : serve()).catch((e) => {
  console.error(e);
  process.exit(1);
});
