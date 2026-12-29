// Media Encoder commands for the release version (ExtendScript, ES3). Loaded with every job file.
//
// What the script API does, found by testing 27.0.1:
// - addFileToBatch, stitchFiles and addDLToBatch always return the SAME object. It points at the job
//   added last, so a setting can only be made right after adding, never on an older job.
// - A new job copies the settings made through that object before (range, rotation, crop, size):
//   every job sets its range and rotation itself, and nothing else is offered.
// - The object's own events and getEncodeProgress() stay silent; the encoder host's events work.
// - getLogOutput() on a waiting job ends the script with an error try/catch can't stop: never call it.
// - addItemToBatch() on a file it can't read opens an error window that belongs to the script's thread. Closed,
//   it stays hidden and never answers, and soon the main window hangs on it: never call it. The calls used
//   below report such a file with an event instead.
// - It ignores a listener whose code is the same as one it already has. So they are added once per
//   session and only pass the event on to ME.on, which a newer server can replace.

var ME = $.global.__adobeMcpMe;
if (!ME || !ME.on) ME = $.global.__adobeMcpMe = { v: 0, jobs: [], next: 1, failures: [], lastSet: null, added: 0, on: {} };
if (ME.v !== 6) {
    ME.v = 6;
    (function () {
        function same(p) { return String(p).replace(/\//g, "\\").toLowerCase(); }
        // clip.mp4 and clip_1.mp4 (or another extension)
        function sameButNumbered(asked, real) {
            var a = same(asked).replace(/\.[^.\\]*$/, ""), r = same(real).replace(/\.[^.\\]*$/, "");
            return r === a || (r.substring(0, a.length) === a && /^_\d+$/.test(r.substring(a.length)));
        }
        // The job an event is about: by its output path, else the first waiting one whose name only got a
        // number. A job that is not ours (the user's, or another app's) is noted from here on.
        function find(e, states) {
            var out = String(e.outputFilePath || ""), i, j;
            for (i = 0; i < ME.jobs.length; i++) { j = ME.jobs[i]; if (states[j.status] && same(j.realOutput || j.output) === same(out)) return j; }
            for (i = 0; i < ME.jobs.length; i++) { j = ME.jobs[i]; if (states[j.status] && !j.realOutput && sameButNumbered(j.output, out)) return j; }
            j = { id: "job-" + ME.next++, source: String(e.sourceFilePath || ""), output: out, realOutput: out, status: "waiting", byMcp: false };
            ME.jobs.push(j);
            return j;
        }
        ME.on.started = function (e) {
            var j = find(e, { waiting: 1 });
            j.status = "encoding"; j.progress = 0; j.realOutput = String(e.outputFilePath); j.startedAt = new Date().getTime();
            ME.current = j;
        };
        // Some progress events say 0 or nothing in between: only go up.
        ME.on.progress = function (e) {
            var v = Number(e.progress);
            if (ME.current && isFinite(v) && v > (ME.current.progress || 0) && v <= 1) ME.current.progress = v;
        };
        ME.on.finished = function (e) {
            // A stopped job is reported twice.
            var i, again = null, open = false;
            for (i = 0; i < ME.jobs.length; i++) if (same(ME.jobs[i].realOutput || ME.jobs[i].output) === same(e.outputFilePath)) { if (ME.jobs[i].endedAt) again = ME.jobs[i]; else open = true; }
            if (again && !open) return;
            var j = find(e, { encoding: 1, waiting: 1 }), okay = String(e.result).toLowerCase() === "true";
            j.status = okay ? "done" : (ME.stopping && new Date().getTime() - ME.stopping < 20000 ? "stopped" : "failed");
            j.realOutput = String(e.outputFilePath || j.output); j.endedAt = new Date().getTime();
            if (ME.current === j) ME.current = null;
            // This job's range and rotation must not reach the next job another script adds.
            if (ME.lastSet === j) { ME.lastSet = null; if (j.options) try { ME.wrapper.setWorkArea(0, 0, 0); ME.wrapper.setRotation(0); } catch (x) {} }
        };
        ME.on.state = function () {};
        ME.on.added = function () { ME.added++; };
        ME.on.refused = function (e) {
            ME.failures.push({ t: new Date().getTime(), source: String(e.srcFilePath), error: String(e.error) });
            if (ME.failures.length > 20) ME.failures.shift();
        };
    })();
}
if (!ME.host) {
    ME.host = app.getEncoderHost(); ME.front = app.getFrontend();
    ME.host.addEventListener("onItemEncodingStarted", function (e) { $.global.__adobeMcpMe.on.started(e); }, false);
    ME.host.addEventListener("onEncodingItemProgressUpdate", function (e) { $.global.__adobeMcpMe.on.progress(e); }, false);
    ME.host.addEventListener("onItemEncodeComplete", function (e) { $.global.__adobeMcpMe.on.finished(e); }, false);
    ME.host.addEventListener("onBatchEncoderStatusChanged", function (e) { $.global.__adobeMcpMe.on.state(e); }, false);
    ME.front.addEventListener("onItemAddedToBatch", function (e) { $.global.__adobeMcpMe.on.added(e); }, false);
    ME.front.addEventListener("onBatchItemCreationFailed", function (e) { $.global.__adobeMcpMe.on.refused(e); }, false);
}

var AIMCP_OPS = (function () {
    var host = app.getEncoderHost(), front = app.getFrontend();
    var AREAS = { sequence: 0, inOut: 1, workArea: 2, "default": 4 };

    function state() { return String(host.getBatchEncoderStatus()); }
    function info(j) {
        return {
            id: j.id, status: j.status, progress: j.status === "encoding" ? AIMCP.round(j.progress || 0) : undefined,
            source: j.source, output: j.realOutput || j.output, askedOutput: j.realOutput && j.realOutput !== j.output ? j.output : undefined,
            preset: j.preset, addedByMcp: j.byMcp || undefined,
            finished: j.status === "done" || j.status === "failed" || j.status === "stopped" || undefined,
            startedAt: j.endedAt ? j.startedAt : undefined,
            encodingSeconds: j.endedAt && j.startedAt ? AIMCP.round((j.endedAt - j.startedAt) / 1000, 1) : undefined
        };
    }
    function need(id) {
        for (var i = 0; i < ME.jobs.length; i++) if (ME.jobs[i].id === id) return ME.jobs[i];
        AIMCP.fail("There is no job " + id + ".", "Use me_jobs. Jobs are forgotten when Media Encoder restarts.");
    }
    // A new job has copied the last one's range and rotation, so both are always set (all). Later only what was asked.
    function applySettings(w, j, args, rc, all) {
        function say(field, okay, asked) { if (!okay) rc.failed.push({ field: field, error: "Media Encoder refused it." }); else if (asked) rc.accepted.push(field); }
        if (args.range) { say("range", w.setWorkArea(3, args.range[0], args.range[1]), true); j.options = true; }
        else if (args.workArea || all) { say("workArea", w.setWorkArea(AREAS[args.workArea || "sequence"], 0, 0), !!args.workArea); if (args.workArea && args.workArea !== "sequence") j.options = true; }
        if (args.rotate !== undefined || all) {
            var angle = (((args.rotate || 0) % 360) + 360) % 360;
            say("rotate", w.setRotation(angle), args.rotate !== undefined);
            if (angle) j.options = true;
        }
    }

    return {
        status: function () {
            var counts = {}, i, s;
            for (i = 0; i < ME.jobs.length; i++) { s = ME.jobs[i].status; counts[s] = (counts[s] || 0) + 1; }
            return { queue: state(), jobs: counts, current: ME.current ? info(ME.current) : undefined, documents: Folder.myDocuments.fsName, appFolder: Folder.startup.fsName };
        },

        jobs: function (args) {
            if (args.id) return { queue: state(), job: info(need(args.id)) };
            var out = [], i;
            for (i = 0; i < ME.jobs.length; i++) if (!args.status || ME.jobs[i].status === args.status) out.push(info(ME.jobs[i]));
            return { queue: state(), total: out.length, jobs: out.slice(0, args.limit || 100) };
        },

        /** Every export format with its presets as [id, name]. */
        formats: function () {
            var names = host.getFormatList(), out = [], i, k, list, at, e, one;
            for (i = 0; i < names.length; i++) {
                list = [];
                try {
                    e = host.createEncoderForFormat(names[i]);
                    one = e ? e.getPresetList() : [];
                    for (k = 0; k < one.length; k++) { at = String(one[k]).indexOf("#"); list.push([String(one[k]).substring(0, at), String(one[k]).substring(at + 1)]); }
                } catch (x) {}
                out.push({ name: String(names[i]), presets: list });
            }
            return { formats: out };
        },

        projectItems: function (args) {
            var ids = front.getDLItemsAtRoot(args.project), out = [];
            for (var i = 0; ids && i < ids.length; i++) out.push(String(ids[i]));
            return { ids: out };
        },

        add: function (args) {
            var rc = { accepted: [], failed: [] }, w = null, done = false, i, before = ME.added, t = new Date().getTime();
            for (i = 0; i < ME.jobs.length; i++) {
                if ((ME.jobs[i].status === "waiting" || ME.jobs[i].status === "encoding") && ME.jobs[i].output.toLowerCase() === args.output.toLowerCase()) AIMCP.fail("Job " + ME.jobs[i].id + " already writes to " + args.output + ".", "Nothing was added. Choose another output name.");
            }
            var j = { id: "job-" + ME.next, source: args.stitch ? args.stitch.length + " files joined" : (args.imageFolder || args.source), output: args.output, preset: args.presetName, status: "waiting", byMcp: true };
            if (args.imageFolder) done = !!front.addFileSequenceToBatch(args.imageFolder, args.firstImage, args.presetPath, args.output);
            else if (args.stitch) w = front.stitchFiles(args.stitch.join(";"), args.format || "", args.presetPath, args.output);
            else if (args.item) w = front.addDLToBatch(args.source, args.format || "", args.presetPath, args.item, args.output);
            else w = front.addFileToBatch(args.source, args.format || "", args.presetPath, args.output);
            // Even a refused job takes the object away from the job before it.
            if (!w) ME.lastSet = null;
            if (!w && !done) return { refused: true, since: t };
            ME.next++;
            ME.jobs.push(j);
            if (w) { ME.wrapper = w; ME.lastSet = j; j.addedCount = before; applySettings(w, j, args, rc, true); }
            return { job: info(j), accepted: rc.accepted, failed: rc.failed, queue: state() };
        },

        /** Why Media Encoder refused a job: its event arrives after the call has returned. */
        failure: function (args) {
            for (var i = ME.failures.length - 1; i >= 0; i--) if (ME.failures[i].t >= args.since) return ME.failures[i];
            return {};
        },

        setJob: function (args) {
            var j = need(args.id), rc = { accepted: [], failed: [] };
            if (j.status !== "waiting") AIMCP.fail("Job " + j.id + " is " + j.status + ", so it can't be changed.");
            // One more "added" event than when this job was added means: only this job came in since.
            if (ME.lastSet !== j || ME.added - j.addedCount > 1) AIMCP.fail("Media Encoder only lets a script change the job that was added last, and that is not " + j.id + ".", "Nothing was changed. Change it in Media Encoder's queue, or add a new job with the right settings.");
            applySettings(ME.wrapper, j, args, rc, false);
            return { job: info(j), accepted: rc.accepted, failed: rc.failed, queue: state() };
        },

        queue: function (args) {
            var before = state();
            if (args.op === "start") { ME.stopping = 0; host.runBatch(); }
            else if (args.op === "pause") { if (before !== "running") AIMCP.fail("The queue is " + before + ", so there is nothing to pause."); host.pauseBatch(); }
            else if (args.op === "stop") { if (before === "stopped") return { before: before, queue: before }; ME.stopping = new Date().getTime(); host.stopBatch(); }
            return { before: before, queue: state() };
        },

        watchFolders: function (args) {
            var w = app.getWatchFolder();
            if (!w) return { available: false };
            if (args.op === "create") return { available: true, created: !!w.createWatchFolder(args.folder, args.destination, args.presetPath) };
            return { available: true };
        }
    };
})();
