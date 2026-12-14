// Adobe MCP status panel for Illustrator (CEP, Node enabled).
// The MCP server sends commands to Illustrator itself (COM / AppleScript); this panel
// only shows what it is doing, read from <bridge root>/illustrator/activity-<pid>.json.
/* global __adobe_cep__ */
"use strict";

var MARKS = { verified: "✓", ok: "✓", partial: "!", failed: "✕" };
var RUNNING_STALE_MS = 15000;

/** Combine the status files of all live server processes into what the panel shows. */
function summarize(files, now) {
  var live = files.filter(function (f) { return f && f.alive; });
  var running = null, queued = 0, recent = [], version = null;
  live.forEach(function (f) {
    queued += f.queued || 0;
    version = version || f.version;
    if (f.running && now - f.updated < RUNNING_STALE_MS && (!running || f.running.since < running.since)) running = f.running;
    (f.recent || []).forEach(function (r) { recent.push(r); });
  });
  recent.sort(function (a, b) { return b.at - a.at; });
  return { servers: live.length, running: running, queued: queued, recent: recent.slice(0, 30), version: version };
}

function statusText(s, now) {
  if (!s.servers) return { cls: "off", text: "No MCP server is running", detail: "Start your AI app (Claude, Cursor, …) with the Adobe MCP server. This panel is optional; commands work without it." };
  var who = s.servers === 1 ? "1 AI app connected" : s.servers + " AI apps connected";
  if (s.running) {
    var sec = Math.max(0, Math.round((now - s.running.since) / 1000));
    return { cls: "busy", text: "Working: " + s.running.cmd + (sec ? " (" + sec + " s)" : ""), detail: who + (s.queued ? ", " + s.queued + " waiting" : "") };
  }
  return { cls: "on", text: "Ready", detail: who + (s.queued ? ", " + s.queued + " waiting" : "") };
}

function clock(ms) {
  var d = new Date(ms);
  function p(n) { return (n < 10 ? "0" : "") + n; }
  return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
}

if (typeof module !== "undefined" && module.exports) module.exports = { summarize: summarize, statusText: statusText };

// ------------------------------------------------------------------ in Illustrator
if (typeof document !== "undefined" && typeof require === "function") (function () {
  var fs = require("fs"), path = require("path"), os = require("os");

  // Must match bridgeRoot() in the MCP server (src/core/paths.ts).
  function bridgeRoot() {
    if (process.env.ADOBE_MCP_HOME) return process.env.ADOBE_MCP_HOME;
    if (process.platform === "win32") return path.join(process.env.USERPROFILE || os.homedir(), ".adobe-mcp");
    if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "adobe-mcp");
    return path.join(os.homedir(), ".adobe-mcp");
  }
  var dir = path.join(bridgeRoot(), "illustrator");

  function alive(pid) {
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
  }

  function read() {
    var names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return []; }
    return names.filter(function (n) { return /^activity-\d+\.json$/.test(n); }).map(function (n) {
      try {
        var f = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8"));
        f.alive = alive(f.pid);
        return f;
      } catch (e) { return null; }
    });
  }

  function $(id) { return document.getElementById(id); }
  var lastKey = "";

  function render() {
    var now = Date.now();
    var s = summarize(read(), now);
    var st = statusText(s, now);
    $("dot").className = st.cls;
    $("status").textContent = st.text;
    $("detail").textContent = st.detail;
    if (s.version) $("ver").textContent = "Server v" + s.version;

    var key = s.recent.map(function (r) { return r.at + r.cmd; }).join("|");
    if (key === lastKey) return;
    lastKey = key;
    var ol = $("recent");
    ol.textContent = "";
    s.recent.forEach(function (r) {
      var li = document.createElement("li");
      li.className = r.result;
      li.title = r.result + ", " + r.ms + " ms" + (r.error ? "\n" + r.error : "");
      var mark = document.createElement("span"); mark.className = "mark"; mark.textContent = MARKS[r.result] || "·";
      var cmd = document.createElement("span"); cmd.textContent = r.cmd + (r.result === "partial" ? " (partly applied)" : "");
      var t = document.createElement("span"); t.className = "t"; t.textContent = clock(r.at);
      li.appendChild(mark); li.appendChild(cmd); li.appendChild(t);
      if (r.error) { var e = document.createElement("span"); e.className = "err"; e.textContent = r.error; li.appendChild(e); }
      ol.appendChild(li);
    });
    $("empty").style.display = s.recent.length ? "none" : "";
  }

  // Follow Illustrator's UI brightness.
  function theme() {
    try {
      var env = JSON.parse(__adobe_cep__.getHostEnvironment());
      var c = env.appSkinInfo.panelBackgroundColor.color;
      var root = document.documentElement.style;
      root.setProperty("--bg", "rgb(" + Math.round(c.red) + "," + Math.round(c.green) + "," + Math.round(c.blue) + ")");
      var light = (c.red + c.green + c.blue) / 3 > 128;
      root.setProperty("--fg", light ? "#222" : "#ddd");
      root.setProperty("--muted", light ? "#666" : "#999");
      root.setProperty("--rule", light ? "#bbb" : "#444");
      root.setProperty("--ok", light ? "#1a8a3a" : "#4c6");
      root.setProperty("--warn", light ? "#a86a00" : "#fc6");
      root.setProperty("--bad", light ? "#c22" : "#e66");
    } catch (e) { /* keep the dark defaults */ }
  }
  try { __adobe_cep__.addEventListener("com.adobe.csxs.events.ThemeColorChanged", theme); } catch (e) { /* older CEP */ }
  theme();
  render();
  setInterval(render, 1000);
})();
