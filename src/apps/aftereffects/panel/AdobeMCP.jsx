// Adobe MCP for After Effects: optional dockable panel.
// Install into "Scripts/ScriptUI Panels", then open via Window > AdobeMCP.jsx.
// The MCP server works without this panel (through AE's command line);
// with it open, commands run faster and no console window flashes.

(function (thisObj) {
    var VERSION = "__VERSION__";
    // Must match bridgeRoot() in the MCP server (src/core/paths.ts).
    var isWin = $.os.indexOf("Windows") >= 0;
    var base = $.getenv("ADOBE_MCP_HOME") || (isWin ? $.getenv("USERPROFILE") + "/.adobe-mcp" : Folder.userData.fsName + "/adobe-mcp");
    var root = base + "/aftereffects";
    var jobsDir = new Folder(root + "/jobs");
    var beatFile = new File(root + "/panel.json");
    if (!jobsDir.exists) { new Folder(base).create(); new Folder(root).create(); jobsDir.create(); }

    // Globals so app.scheduleTask can reach them.
    $.global.__adobeMcpTick = tick;

    var w = (thisObj instanceof Panel) ? thisObj : new Window("palette", "Adobe MCP", undefined, { resizeable: true });
    w.orientation = "column";
    w.alignChildren = ["fill", "top"];
    w.margins = 10;
    w.spacing = 6;

    var head = w.add("group");
    head.alignment = ["fill", "top"];
    var dot = head.add("statictext", undefined, "●");
    var status = head.add("statictext", undefined, "Listening for MCP commands");
    status.alignment = ["fill", "center"];
    var toggle = w.add("checkbox", undefined, "Enabled");
    toggle.value = true;
    var stats = w.add("statictext", undefined, "Commands run: 0");
    var last = w.add("statictext", undefined, "Last: -", { truncate: "end" });
    last.alignment = ["fill", "top"];
    w.add("statictext", undefined, "v" + VERSION);

    var count = 0;
    var busy = false;

    function setDot(rgb) {
        try { dot.graphics.foregroundColor = dot.graphics.newPen(dot.graphics.PenType.SOLID_COLOR, rgb, 1); } catch (e) {}
    }
    setDot([0.2, 0.8, 0.3]);

    function heartbeat() {
        try {
            beatFile.encoding = "UTF-8";
            beatFile.open("w");
            beatFile.write('{"t":' + new Date().getTime() + ',"version":"' + VERSION + '","ae":"' + app.version + '","enabled":' + toggle.value + '}');
            beatFile.close();
        } catch (e) {}
    }

    var lastBeat = 0;
    function tick() {
        if (busy) return;
        var now = new Date().getTime();
        if (toggle.value && now - lastBeat > 1000) { heartbeat(); lastBeat = now; }
        if (!toggle.value) return;
        var files = jobsDir.getFiles("*.jsx");
        if (!files.length) return;
        busy = true;
        try {
            files.sort(function (a, b) { return a.name < b.name ? -1 : 1; });
            for (var i = 0; i < files.length; i++) {
                var f = files[i];
                // Claim the job atomically; the server may have claimed it for the CLI.
                var claimedName = f.name + ".panel";
                if (!f.rename(claimedName)) continue;
                var claimed = new File(jobsDir.fsName + "/" + claimedName);
                setDot([1, 0.75, 0.1]);
                try { $.evalFile(claimed); }
                catch (e) { last.text = "Error: " + e.toString(); }
                count++;
                stats.text = "Commands run: " + count;
                last.text = "Last: " + new Date().toLocaleTimeString();
                setDot([0.2, 0.8, 0.3]);
            }
        } finally {
            busy = false;
        }
    }

    toggle.onClick = function () {
        status.text = toggle.value ? "Listening for MCP commands" : "Paused";
        setDot(toggle.value ? [0.2, 0.8, 0.3] : [0.6, 0.6, 0.6]);
        if (!toggle.value) { try { beatFile.remove(); } catch (e) {} }
    };

    w.onResizing = w.onResize = function () { this.layout.resize(); };
    w.layout.layout(true);
    if (w instanceof Window) { w.center(); w.show(); }

    heartbeat();
    app.scheduleTask("$.global.__adobeMcpTick()", 150, true);
})(this);
