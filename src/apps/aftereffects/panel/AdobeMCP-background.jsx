// Adobe MCP for After Effects: background runner.
// Installed into "Scripts/Startup", so it loads when After Effects starts and runs
// MCP commands inside AE without a panel and without bringing AE to the front.
// Same job folder and claim as the AdobeMCP panel: whichever renames a job first runs it.
// Pause it from the panel (Enabled), which writes <root>/paused.

(function () {
    if ($.global.__adobeMcpBgTask !== undefined) { try { app.cancelTask($.global.__adobeMcpBgTask); } catch (e0) {} }
    var VERSION = "__VERSION__";
    // Must match bridgeRoot() in the MCP server (src/core/paths.ts).
    var isWin = $.os.indexOf("Windows") >= 0;
    var base = $.getenv("ADOBE_MCP_HOME") || (isWin ? $.getenv("USERPROFILE") + "/.adobe-mcp" : Folder.userData.fsName + "/adobe-mcp");
    var root = base + "/aftereffects";
    var jobsDir = new Folder(root + "/jobs");
    var beatFile = new File(root + "/panel.json");
    var pausedFile = new File(root + "/paused");
    try { if (!jobsDir.exists) { new Folder(base).create(); new Folder(root).create(); jobsDir.create(); } } catch (e1) {}

    var busy = false, lastBeat = 0;

    function heartbeat() {
        try {
            beatFile.encoding = "UTF-8";
            beatFile.open("w");
            beatFile.write('{"t":' + new Date().getTime() + ',"version":"' + VERSION + '","ae":"' + app.version + '","enabled":true,"runner":"background"}');
            beatFile.close();
        } catch (e) {}
    }

    function tick() {
        if (busy) return;
        if (pausedFile.exists) return;
        var now = new Date().getTime();
        if (now - lastBeat > 1000) { heartbeat(); lastBeat = now; }
        var files = jobsDir.getFiles("*.jsx");
        if (!files.length) return;
        busy = true;
        try {
            files.sort(function (a, b) { return a.name < b.name ? -1 : 1; });
            for (var i = 0; i < files.length; i++) {
                var f = files[i];
                // Claim the job atomically; the panel or the server's command line may take it first.
                var claimedName = f.name + ".panel";
                if (!f.rename(claimedName)) continue;
                try { $.evalFile(new File(jobsDir.fsName + "/" + claimedName)); } catch (e) {}
            }
        } finally {
            busy = false;
        }
    }

    $.global.__adobeMcpBgTick = tick;
    $.global.__adobeMcpBgVersion = VERSION;
    heartbeat();
    $.global.__adobeMcpBgTask = app.scheduleTask("$.global.__adobeMcpBgTick()", 150, true);
})();
