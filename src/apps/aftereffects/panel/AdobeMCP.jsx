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
    // Written while paused, so the background runner (Scripts/Startup) pauses too.
    var pausedFile = new File(root + "/paused");
    if (!jobsDir.exists) { new Folder(base).create(); new Folder(root).create(); jobsDir.create(); }

    // Globals so app.scheduleTask can reach them.
    $.global.__adobeMcpTick = tick;

    // "Reload panel" re-runs the newest copy of this file into the same window.
    var reloadInto = $.global.__adobeMcpReloadInto;
    $.global.__adobeMcpReloadInto = null;
    if (reloadInto) thisObj = reloadInto;
    var w = (thisObj instanceof Panel || thisObj instanceof Window) ? thisObj : new Window("palette", "Adobe MCP", undefined, { resizeable: true });
    w.orientation = "column";
    w.alignChildren = ["fill", "top"];
    w.margins = 10;
    w.spacing = 6;

    var head = w.add("group");
    head.alignment = ["fill", "top"];
    var dot = head.add("statictext", undefined, "●");
    var status = head.add("statictext", undefined, "Listening for MCP commands");
    status.alignment = ["fill", "center"];
    // Everything you can click sits at the top: a short docked panel cuts off the bottom,
    // and the list below takes whatever height is left.
    var buttons = w.add("group");
    buttons.alignment = ["left", "top"];
    var reloadBtn = buttons.add("button", undefined, "Reload panel");
    var checkBtn = buttons.add("button", undefined, "Check for updates");
    var row = w.add("group");
    row.alignment = ["fill", "top"];
    var toggle = row.add("checkbox", undefined, "Enabled");
    toggle.value = !pausedFile.exists;
    function bgOn() { return $.global.__adobeMcpBgTask !== undefined; }
    function listenText() { return bgOn() ? "Listening (background runner on)" : "Listening for MCP commands"; }
    var stats = row.add("statictext", undefined, "No commands yet", { truncate: "end" });
    stats.alignment = ["fill", "center"];
    var updateText = w.add("statictext", undefined, "v" + VERSION, { multiline: true });
    updateText.alignment = ["fill", "top"];
    // What the MCP server(s) asked for, with the result each command reported.
    var recentList = w.add("listbox", undefined, [], { numberOfColumns: 3, showHeaders: true, columnTitles: ["", "Time", "Recent commands"], columnWidths: [22, 64, 400] });
    recentList.alignment = ["fill", "fill"];
    recentList.preferredSize = [260, 110];
    recentList.minimumSize = [100, 40];
    var updateFile = new File(base + "/update.json");
    var userCopy = new File(base + "/AdobeMCP.jsx");

    function fit() { try { w.layout.layout(true); w.layout.resize(); } catch (e) {} }
    function readUpdate() {
        if (!updateFile.exists) return null;
        try { updateFile.encoding = "UTF-8"; updateFile.open("r"); var t = updateFile.read(); updateFile.close(); return eval("(" + t + ")"); }
        catch (e) { return null; }
    }
    function newer(a, b) {
        var pa = String(a).split("."), pb = String(b).split(".");
        for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
            var x = parseInt(pa[i] || "0", 10), y = parseInt(pb[i] || "0", 10);
            if (x !== y) return x > y;
        }
        return false;
    }
    function showUpdate(verbose) {
        var u = readUpdate(), msg = "v" + VERSION;
        if (u && u.available && u.latest) msg = "v" + VERSION + "  \u2192  v" + u.latest + " available. Restart your AI app, then Reload panel.";
        else if (u && u.current && newer(u.current, VERSION)) msg = "v" + VERSION + ": the server has v" + u.current + ". Click Reload panel.";
        else if (verbose) msg = "v" + VERSION + ": up to date" + (u && u.checkedAt ? " (checked " + String(u.checkedAt).substr(0, 10) + ")" : "") + ".";
        updateText.text = msg;
        // Long messages need more than one line.
        updateText.preferredSize = [-1, msg.length > 45 ? 45 : 16];
        fit();
        return u;
    }
    checkBtn.onClick = function () {
        var u = showUpdate(true);
        if (u && u.available) alert("Adobe MCP v" + u.latest + " is available (you have v" + VERSION + ").\n\n" + u.howTo);
    };
    reloadBtn.onClick = function () {
        if (!userCopy.exists) { alert("No panel file at " + userCopy.fsName + ".\nStart your AI app once so the MCP server writes it."); return; }
        try { app.cancelTask($.global.__adobeMcpTask); } catch (e) {}
        while (w.children.length) w.remove(w.children[0]);
        $.global.__adobeMcpReloadInto = w;
        $.evalFile(userCopy);
    };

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

    // Status files the MCP server writes: activity-<pid>.json (see src/core/activity-log.ts).
    var MARKS = { verified: "\u2713", ok: "\u2713", partial: "!", failed: "\u2715" };
    var recentKey = "";
    function pad2(n) { return (n < 10 ? "0" : "") + n; }
    function readActivity(now) {
        var files = new Folder(root).getFiles("activity-*.json");
        var running = null, recent = [], servers = 0;
        for (var i = 0; i < files.length; i++) {
            var a = null;
            try { files[i].encoding = "UTF-8"; files[i].open("r"); a = eval("(" + files[i].read() + ")"); files[i].close(); } catch (e) { try { files[i].close(); } catch (e2) {} }
            if (!a || now - a.updated > 86400000) continue;
            servers++;
            if (a.running && now - a.updated < 15000 && (!running || a.running.since < running.since)) running = a.running;
            for (var j = 0; a.recent && j < a.recent.length; j++) recent.push(a.recent[j]);
        }
        recent.sort(function (x, y) { return y.at - x.at; });
        if (recent.length > 30) recent.length = 30;
        return { running: running, recent: recent, servers: servers };
    }
    function showActivity(now) {
        var act;
        try { act = readActivity(now); } catch (e) { return; }
        if (toggle.value) status.text = act.running ? "Working: " + act.running.cmd : "Listening for MCP commands";
        var key = "";
        for (var k = 0; k < act.recent.length; k++) key += act.recent[k].at + act.recent[k].cmd + "|";
        if (key === recentKey) return;
        recentKey = key;
        recentList.removeAll();
        for (var m = 0; m < act.recent.length; m++) {
            var r = act.recent[m], d = new Date(r.at);
            var item = recentList.add("item", MARKS[r.result] || "\u00b7");
            item.subItems[0].text = pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
            item.subItems[1].text = r.cmd + (r.result === "partial" ? " (partly applied)" : "") + (r.error ? ": " + r.error : "");
        }
    }

    var lastBeat = 0;
    function tick() {
        if (busy) return;
        var now = new Date().getTime();
        if (now - lastBeat > 1000) { if (toggle.value) heartbeat(); showActivity(now); lastBeat = now; }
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
                var failed = "";
                try { $.evalFile(claimed); }
                catch (e) { failed = e.toString(); }
                count++;
                stats.text = failed ? "Error: " + failed : count + (count === 1 ? " command" : " commands") + ", last " + new Date().toLocaleTimeString();
                setDot([0.2, 0.8, 0.3]);
            }
        } finally {
            busy = false;
        }
    }

    toggle.onClick = function () {
        try {
            if (toggle.value) pausedFile.remove();
            else { pausedFile.open("w"); pausedFile.write("paused from the AdobeMCP panel"); pausedFile.close(); }
        } catch (e0) {}
        status.text = toggle.value ? listenText() : "Paused";
        setDot(toggle.value ? [0.2, 0.8, 0.3] : [0.6, 0.6, 0.6]);
        if (!toggle.value) { try { beatFile.remove(); } catch (e) {} }
    };

    w.onResizing = w.onResize = function () { this.layout.resize(); };
    fit();
    if (w instanceof Window && !reloadInto) { w.center(); w.show(); }

    status.text = toggle.value ? listenText() : "Paused";
    if (!toggle.value) setDot([0.6, 0.6, 0.6]);
    showUpdate(false);
    if (toggle.value) heartbeat();
    try { app.cancelTask($.global.__adobeMcpTask); } catch (e) {}
    $.global.__adobeMcpTask = app.scheduleTask("$.global.__adobeMcpTick()", 150, true);
})(this);
