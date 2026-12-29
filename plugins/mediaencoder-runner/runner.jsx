// Adobe MCP for Media Encoder: background runner.
// A hidden extension loads it when Media Encoder starts. It runs the MCP server's job files
// inside Media Encoder, without a panel and without bringing it to the front.
// The commands themselves come with each job file, so this file rarely changes.

(function () {
    var old = $.global.__adobeMcpMeRunner;
    if (old) { try { app.cancelTask(old.main); } catch (e0) {} try { app.cancelTask(old.guard); } catch (e00) {} }
    var VERSION = "0.8.0";
    // Must match bridgeRoot() in the MCP server (src/core/paths.ts).
    var isWin = $.os.indexOf("Windows") >= 0;
    var base = $.getenv("ADOBE_MCP_HOME") || (isWin ? $.getenv("USERPROFILE") + "/.adobe-mcp" : Folder.userData.fsName + "/adobe-mcp");
    var root = base + "/mediaencoder";
    var jobsDir = new Folder(root + "/jobs");
    var beatFile = new File(root + "/runner.json");
    try { if (!jobsDir.exists) { new Folder(base).create(); new Folder(root).create(); jobsDir.create(); } } catch (e1) {}

    var session = now(), lastBeat = 0;
    var R = $.global.__adobeMcpMeRunner = { main: 0, guard: 0, ticked: 0, guarded: 0, busySince: 0, revived: 0 };
    // A script error Media Encoder can't pass on ends a job without the lines after it: don't wait for it forever.
    var STUCK_MS = 60000;
    function now() { return new Date().getTime(); }

    // Jobs left from before Media Encoder was opened: their server has given up on them.
    try { var left = jobsDir.getFiles("*.jsx*"); for (var k = 0; k < left.length; k++) if (session - left[k].modified.getTime() > 30000) left[k].remove(); } catch (e3) {}

    function heartbeat() {
        try {
            beatFile.encoding = "UTF-8";
            beatFile.open("w");
            beatFile.write('{"t":' + now() + ',"session":' + session + ',"version":"' + VERSION + '","revived":' + R.revived + '}');
            beatFile.close();
        } catch (e) {}
    }

    function tick() {
        R.ticked = now();
        if (R.guarded && R.ticked - R.guarded > 6000) startGuard();
        if (R.busySince && R.ticked - R.busySince < STUCK_MS) return;
        if (R.ticked - lastBeat > 1000) { heartbeat(); lastBeat = R.ticked; }
        var files = jobsDir.getFiles("*.jsx");
        if (!files.length) return;
        R.busySince = R.ticked;
        files.sort(function (a, b) { return a.name < b.name ? -1 : 1; });
        for (var i = 0; i < files.length; i++) {
            // Renamed first, so a job can never run twice.
            var claimed = files[i].name + ".run";
            if (!files[i].rename(claimed)) continue;
            var f = new File(jobsDir.fsName + "/" + claimed);
            try { $.evalFile(f); } catch (e) {}
            try { f.remove(); } catch (e2) {}
        }
        R.busySince = 0;
    }

    // Media Encoder sometimes drops a repeating task without a word (seen when the queue ends).
    // Two tasks watch each other, and the extension's page watches both.
    function startMain() { try { app.cancelTask(R.main); } catch (e) {} R.main = app.scheduleTask("$.global.__adobeMcpMeRunner.tick()", 150, true); R.ticked = now(); }
    function startGuard() { try { app.cancelTask(R.guard); } catch (e) {} R.guard = app.scheduleTask("$.global.__adobeMcpMeRunner.watch('g')", 2000, true); R.guarded = now(); }
    R.tick = tick;
    R.watch = function (who) {
        var t = now(), did = "";
        if (who === "g") R.guarded = t;
        else if (t - R.guarded > 6000) { startGuard(); did += "guard "; }
        if (t - R.ticked > 3000 && !(R.busySince && t - R.busySince < STUCK_MS)) { R.busySince = 0; R.revived++; startMain(); did += "main"; }
        return did || "ok";
    };

    heartbeat();
    startMain();
    startGuard();
})();
