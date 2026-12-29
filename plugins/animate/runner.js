// Adobe MCP background runner for Animate. Runs in a hidden CEP window.
// The MCP server writes job files (.jsfl) into its folder. This claims each one by renaming it
// and has Animate run it. A job writes its own result file. The heartbeat file tells the server
// that the runner is up; without it the server starts Animate's program with the job instead.
(function () {
  "use strict";
  var fs = require("fs"), os = require("os"), path = require("path");
  var VERSION = "0.7.0";
  // Must match bridgeRoot() in the MCP server (src/core/paths.ts).
  var root = path.join(process.env.ADOBE_MCP_HOME || (process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Application Support", "adobe-mcp")
    : path.join(os.homedir(), ".adobe-mcp")), "animate");
  var jobs = path.join(root, "jobs"), beat = path.join(root, "runner.json");
  var busy = false, busySince = 0, lastBeat = 0, me = process.pid + "-" + Date.now();

  function heartbeat() {
    try { fs.writeFileSync(beat, JSON.stringify({ t: Date.now(), version: VERSION, id: me })); } catch (e) {}
  }

  function uri(file) {
    // JSFL wants file:///C|/folder/name on Windows and file:///Macintosh... on a Mac: let Animate convert it.
    return "FLfile.platformPathToURI(" + JSON.stringify(file).replace(/[\u007f-\uffff]/g, function (c) {
      return "\\u" + ("000" + c.charCodeAt(0).toString(16)).slice(-4);
    }) + ")";
  }

  function next() {
    if (busy) return;
    var files;
    try { files = fs.readdirSync(jobs).filter(function (f) { return /\d-[0-9a-f]+\.jsfl$/.test(f); }).sort(); } catch (e) { return; }
    for (var i = 0; i < files.length; i++) {
      var from = path.join(jobs, files[i]), to = path.join(jobs, files[i].replace(/\.jsfl$/, ".run.jsfl"));
      try { fs.renameSync(from, to); } catch (e) { continue; } // someone else took it
      run(to);
      return;
    }
  }

  function run(file) {
    busy = true; busySince = Date.now();
    window.__adobe_cep__.evalScript("fl.runScript(" + uri(file) + ")", function () {
      busy = false;
      try { fs.unlinkSync(file); } catch (e) {}
      next();
    });
  }

  function tick() {
    var now = Date.now();
    if (now - lastBeat > 1000) { lastBeat = now; heartbeat(); }
    // A script that never reports back (a dialog, an app error) must not stop the runner for good.
    if (busy && now - busySince > 15 * 60000) busy = false;
    next();
  }

  function start() {
    try { fs.mkdirSync(jobs, { recursive: true }); } catch (e) {}
    heartbeat();
    try { fs.watch(jobs, next); } catch (e) {}
    setInterval(tick, 100);
  }
  start();
})();
