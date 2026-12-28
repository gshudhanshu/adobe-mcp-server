// Commands must wait until an app has finished starting: process there, main window there, enabled.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";

const out = await build({
  stdin: { contents: 'export * from "./src/core/startup.ts"; export * from "./src/core/cancel.ts"; export * from "./src/core/plugin-start.ts"; export { getAppDialogs } from "./src/core/dialogs.ts";', resolveDir: ".", loader: "ts" },
  bundle: true, platform: "node", format: "esm", write: false, packages: "external",
});
const { waitUntilStarted, describeStartup, noteLaunch, withSignal, throwIfCancelled, waitForPlugin, pluginStatus, getAppDialogs } =
  await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));

const win = process.platform === "win32";
const dir = mkdtempSync(join(tmpdir(), "adobe-mcp-start-"));
const name = `McpFakeApp${process.pid}`;
const app = { process: name, mainClass: "WindowsForms10*", label: "Fake App", key: "fake" };
const children = [];

before(() => {
  if (!win) return;
  // Loads like an Adobe app: first no window, then a disabled one, then ready. Off screen, never in front.
  const cs = `using System; using System.Threading; using System.Windows.Forms; using System.Drawing;
using System.Runtime.InteropServices;
class F : Form { [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(int ex, string cls, string text, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr p);
 [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
 protected override bool ShowWithoutActivation { get { return true; } }
 [STAThread] static void Main(string[] a) { Thread.Sleep(int.Parse(a[0]));
  if (a.Length > 2) { // a question before the main window, like "quit unexpectedly"
    var d = CreateWindowEx(0x08000080, "#32770", "Fake App", 0x80C80000, -9000, -9000, 300, 200, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    CreateWindowEx(0, "STATIC", a[2], 0x50000000, 5, 5, 250, 30, d, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    CreateWindowEx(0, "BUTTON", "&Start normally", 0x50000000, 5, 60, 90, 25, d, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    ShowWindow(d, 4); Application.Run(); }
  var f = new F { Text = "Fake App", StartPosition = FormStartPosition.Manual, Location = new Point(-9000, -9000), ShowInTaskbar = false };
  var t = new System.Windows.Forms.Timer { Interval = int.Parse(a[1]) }; t.Tick += (s, e) => { f.Enabled = true; t.Stop(); };
  f.Shown += (s, e) => { f.Enabled = false; t.Start(); }; Application.Run(f); } }`;
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Add-Type -TypeDefinition $env:CS -ReferencedAssemblies System.Windows.Forms,System.Drawing -OutputType WindowsApplication -OutputAssembly '${join(dir, name + ".exe").replace(/'/g, "''")}'`,
  ], { env: { ...process.env, CS: cs }, windowsHide: true });
});
after(async () => {
  for (const c of children) c.kill();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dir, { recursive: true, force: true });
});

const start = (noWindowMs, disabledMs, question) => {
  const c = spawn(join(dir, name + ".exe"), [String(noWindowMs), String(disabledMs), ...(question ? [question] : [])], { stdio: "ignore" });
  children.push(c);
  return c;
};

test("a closed app is reported at once", { skip: !win }, async () => {
  const t0 = Date.now();
  assert.deepEqual(await waitUntilStarted(app, 20_000), { state: "notRunning" });
  assert.ok(Date.now() - t0 < 8000);
});

test("waits through the start, then answers instantly for the same copy", { skip: !win }, async () => {
  noteLaunch(app); // our own launch: the process may take a moment to appear
  const waiting = waitUntilStarted(app, 40_000);
  await new Promise((r) => setTimeout(r, 1000));
  const t0 = Date.now();
  const child = start(2000, 3000);
  const r = await waiting;
  assert.equal(r.state, "ready");
  assert.equal(r.pid, child.pid);
  assert.ok(Date.now() - t0 > 4900, "returned before the window was enabled");
  const t1 = Date.now();
  assert.equal((await waitUntilStarted(app, 40_000)).state, "ready");
  assert.ok(Date.now() - t1 < 50, "the second call must not look again");
  child.kill();
  await new Promise((res) => child.once("exit", res));
  assert.equal((await waitUntilStarted(app, 5000)).state, "notRunning", "a closed copy is not remembered as ready");
});

test("an app that needs longer is reported as still starting, with nothing sent", { skip: !win }, async () => {
  const child = start(30_000, 0);
  const s = await waitUntilStarted(app, 3000);
  assert.equal(s.state, "loading");
  const d = describeStartup("Fake App", "fa", s);
  assert.match(d.message, /still starting.*Nothing was sent/);
  await assert.rejects(waitForPlugin({ waitFor: async () => undefined }, app, 2000), /still starting/);
  assert.equal((await pluginStatus({ waitFor: async () => undefined }, app, 2000)).starting.starting, true);
  child.kill();
  await new Promise((res) => child.once("exit", res));
});

test("a question during the start is reported, not waited out", { skip: !win }, async () => {
  const child = start(500, 0, "Fake App quit unexpectedly last time.");
  const t0 = Date.now();
  const s = await waitUntilStarted(app, 30_000);
  assert.equal(s.state, "dialog", JSON.stringify(s));
  assert.match(s.description, /quit unexpectedly/);
  assert.ok(Date.now() - t0 < 20_000, "should not use up the whole wait");
  const seen = await getAppDialogs({ ...app, startup: true });
  assert.equal(seen.blocked, true, "the dialogs tool must see the same question");
  assert.ok(seen.dialogs[0].text.some((t) => /quit unexpectedly/.test(t)));
  child.kill();
  await new Promise((res) => child.once("exit", res));
});

test("a closed app with a plugin does not make the caller wait", { skip: !win }, async () => {
  const t0 = Date.now();
  assert.equal(await waitForPlugin({ waitFor: async () => undefined }, app), undefined);
  assert.ok(Date.now() - t0 < 5000);
});

test("startup dialogs name the tool that shows them", () => {
  const d = describeStartup("Illustrator", "ai", { state: "dialog", description: 'Illustrator is showing a dialog "Adobe Illustrator".' });
  assert.match(d.hint, /ai_dialogs/);
  assert.equal(describeStartup("Illustrator", "ai", { state: "ready" }), null);
  assert.equal(describeStartup("Illustrator", "ai", { state: "notRunning" }), null);
});

test("a call the client gave up on is not sent after the wait", () => {
  const c = new AbortController();
  withSignal(c.signal, () => throwIfCancelled("Photoshop"));
  c.abort();
  assert.throws(() => withSignal(c.signal, () => throwIfCancelled("Photoshop")), /cancelled/);
  throwIfCancelled("Photoshop"); // outside a call: nothing to cancel
});
