// adobe-mcp-server: Audition operations (ExtendScript / ES3). Called as AIMCP_OPS[name](args).
// Times are seconds in the tools and samples in Audition. Audition switches the active
// document and finishes edits only after a script ends, so the server calls these in steps.

var AIMCP_OPS = (function () {
    var A = AIMCP, O = {}, fail = A.fail, round = A.round;

    function isSession(d) { return d.reflect.name === "MultitrackDocument"; }
    function isWave(d) { return d.reflect.name === "WaveDocument"; }
    function sec(d, samples) { return round(samples / d.sampleRate, 6); }
    function samples(d, s) { return Math.round(s * d.sampleRate); }

    function doc(ref) {
        var ds = app.documents, i, names = [], hits = [];
        if (!ds.length) fail("No document is open in Audition.", "Open one with au_open.");
        if (ref === undefined || ref === null || ref === "") return app.activeDocument || ds[0];
        if (typeof ref === "number") {
            if (ref < 0 || ref >= ds.length) fail("No document at index " + ref + ".", "There are " + ds.length + " open documents (0-based).");
            return ds[ref];
        }
        for (i = 0; i < ds.length; i++) {
            if (ds[i].id === ref) return ds[i];
            if (ds[i].displayName === ref) hits.push(ds[i]);
            names.push(ds[i].displayName);
        }
        if (hits.length > 1) fail(hits.length + " open documents are named \"" + ref + "\".", "Pass the id from au_status.");
        if (!hits.length) fail("No open document named \"" + ref + "\".", "Open documents: " + names.join(", "));
        return hits[0];
    }
    function wave(ref) { var d = doc(ref); if (!isWave(d)) fail("\"" + d.displayName + "\" is a session, not an audio file.", "Use au_mixdown to turn a session into an audio file."); return d; }
    function session(ref) { var d = doc(ref); if (!isSession(d)) fail("\"" + d.displayName + "\" is an audio file, not a multitrack session.", "Open a .sesx file or create one with au_session."); return d; }

    function kind(d) { if (isSession(d)) return "session"; return isWave(d) ? "audio" : "compound"; }
    function brief(d, i) {
        var o = { index: i, id: d.id, name: d.displayName, type: kind(d), dirty: d.dirty, path: d.path || null };
        if (o.type !== "compound") { o.seconds = sec(d, d.duration); o.sampleRate = d.sampleRate; }
        if (o.type === "audio" && d.isBusy) { o.busy = true; o.progress = d.busyProgress; }
        if (app.activeDocument && app.activeDocument.id === d.id) o.active = true;
        return o;
    }
    function markers(d) {
        var out = [], i, m, o;
        for (i = 0; i < d.markers.length; i++) {
            m = d.markers[i];
            o = { index: i, name: m.name, start: sec(d, m.start), type: m.type };
            if (m.length) o.duration = sec(d, m.length);
            if (m.description) o.description = m.description;
            out.push(o);
        }
        return out;
    }
    function trackType(t) {
        if (t.type === AudioTrack.AUDIOTRACKTYPE_CLIP) return "audio";
        return t.type === AudioTrack.AUDIOTRACKTYPE_BUS ? "bus" : "mix";
    }
    function clipInfo(d, c, i) {
        var o = { index: i, id: c.id, name: c.name, start: sec(d, c.startTime), duration: sec(d, c.duration) };
        try { if (c.link) o.source = c.link.path || c.link.displayName; } catch (e) {}
        if (c.selected) o.selected = true;
        return o;
    }
    function trackInfo(d, t, i) {
        var o = { index: i, id: t.id, name: t.name, type: trackType(t), clips: [] }, k;
        if (t.mute) o.mute = true;
        if (t.solo) o.solo = true;
        if (t.armed) o.armed = true;
        for (k = 0; t.audioClips && k < t.audioClips.length; k++) o.clips.push(clipInfo(d, t.audioClips[k], k));
        if (!o.clips.length) delete o.clips;
        return o;
    }
    function info(d) {
        var o = brief(d), i;
        o.playhead = sec(d, d.playheadPosition);
        o.markers = markers(d);
        if (o.type === "audio") {
            o.bitDepth = d.audioFormat.bitDepth;
            o.channels = d.audioFormat.channelLayout.length;
            try { o.format = d.fileFormat.title; } catch (e) {}
        } else {
            o.tracks = [];
            for (i = 0; i < d.audioTracks.length; i++) o.tracks.push(trackInfo(d, d.audioTracks[i], i));
        }
        return o;
    }
    function trackIndex(d, t) { for (var i = 0; i < d.audioTracks.length; i++) if (d.audioTracks[i].id === t.id) return i; }
    function track(d, ref) {
        var ts = d.audioTracks, i, hits = [], names = [];
        for (i = 0; i < ts.length; i++) {
            if (typeof ref === "number" ? i === ref : ts[i].name === ref) hits.push(ts[i]);
            names.push(i + " " + ts[i].name);
        }
        if (hits.length > 1) fail(hits.length + " tracks are named \"" + ref + "\".", "Pass the track's index.");
        if (!hits.length) fail("No track " + A.stringify(ref) + ".", "Tracks: " + names.join(", "));
        return hits[0];
    }
    function clip(d, t, ref) {
        var cs = t.audioClips, i, hits = [];
        for (i = 0; i < cs.length; i++) if (typeof ref === "number" ? i === ref : (cs[i].id === ref || cs[i].name === ref)) hits.push(cs[i]);
        if (hits.length > 1) fail(hits.length + " clips on that track are named \"" + ref + "\".", "Pass the clip's index or id.");
        if (!hits.length) fail("No clip " + A.stringify(ref) + " on track \"" + t.name + "\".", "The track has " + cs.length + " clips (0-based).");
        return hits[0];
    }

    // ------------------------------------------------------------------ reading
    O.status = function () {
        var ds = [], i, t = app.transport;
        for (i = 0; i < app.documents.length; i++) ds.push(brief(app.documents[i], i));
        return { appVersion: app.version, build: app.buildNumber, documents: ds, playing: t.isPlaying, recording: t.isRecording };
    };
    O.documentInfo = function (a) { return info(doc(a.doc)); };
    O.brief = function (a) { return brief(doc(a.doc)); };
    O.commands = function (a) {
        var out = [], k, q = String(a.search || "").toLowerCase().split(/\s+/), i, ok, hay;
        for (k in Application) {
            if (k.indexOf("COMMAND_") !== 0) continue;
            hay = (k + " " + Application[k]).toLowerCase(); ok = true;
            for (i = 0; i < q.length; i++) if (hay.indexOf(q[i]) < 0) ok = false;
            if (ok) out.push({ id: Application[k], enabled: app.isCommandEnabled(Application[k]) });
        }
        return { total: out.length, commands: out.slice(a.offset || 0, (a.offset || 0) + (a.limit || 100)) };
    };

    // ------------------------------------------------------------------ files
    O.open = function (a) {
        var i, p, o, d;
        for (i = 0; i < app.documents.length; i++) {
            p = String(app.documents[i].path || "").replace(/\\/g, "/").toLowerCase();
            for (var k = 0; k < a.names.length; k++) if (p && p === a.names[k]) { o = brief(app.documents[i], i); o.alreadyOpen = true; return o; }
        }
        d = app.openDocument(new DocumentOpenParameter(a.path));
        if (!d) fail("Audition could not open " + a.path + ".");
        return brief(d);
    };
    O.activate = function (a) { var d = doc(a.doc); if (!app.activeDocument || app.activeDocument.id !== d.id) d.activate(); return brief(d); };
    function status(r) {
        // DocumentSaveStatus-like object: every flag is false on success.
        if (r === true) return;
        if (!r) fail("Audition refused to save.");
        var k, bad = [];
        for (k in r) if (r.hasOwnProperty(k) && r[k] === true) bad.push(k);
        if (bad.length) fail("Audition could not save: " + bad.join(", ") + ".");
    }
    function layout(n) {
        var L = AudioChannelLayout;
        if (n === 1) return L.createCommonAudioChannelLayout(L.CHANNELLAYOUT_MONO);
        if (n === 6) return L.createCommonAudioChannelLayout(L.CHANNELLAYOUT_51);
        return L.createCommonAudioChannelLayout(L.CHANNELLAYOUT_STEREO);
    }
    O.save = function (a) {
        var d = doc(a.doc), p, s;
        if (isSession(d)) {
            if (a.path) status(d.saveAsDocument(a.path, new MultitrackSaveAsParameter(false, true)));
            else status(d.saveDocument(new MultitrackSaveParameter(false)));
            return { id: d.id };
        }
        if (!a.path) { status(d.saveDocument(null)); return { id: d.id }; }
        p = a.copy ? new WaveDocumentExportParameters() : new WaveDocumentSaveAsParameters();
        p.fileFormat = new AudioFileFormat(AudioFileFormat["FORMAT_" + a.format]);
        p.includeMetadata = true;
        s = new SampleTypeConvertParameters();
        if (a.sampleRate) s.sampleRate = a.sampleRate;
        if (a.bitDepth) s.bitDepth = a.bitDepth;
        if (a.channels) s.channelLayout = layout(a.channels);
        p.sampleTypeConversion = s;
        status(a.copy ? d.exportDocument(a.path, p) : d.saveAsDocument(a.path, p));
        return { id: d.id };
    };
    O.close = function (a) {
        var d = doc(a.doc), n = d.displayName;
        if (d.dirty && !a.discard) fail("\"" + n + "\" has unsaved changes.", "Save it with au_save, or pass discard: true.");
        shut(d);
        return { closed: n };
    };
    function shut(d) {
        if (d.dirty) d.dirty = false; // otherwise Audition asks; it refuses this on a clean document
        d.closeDocument();
    }
    O.closeMany = function (a) {
        // Pick them first: once one closes, reading the list again throws.
        var i, k, hits = [];
        for (i = 0; i < app.documents.length; i++) for (k = 0; k < a.ids.length; k++) if (app.documents[i].id === a.ids[k]) hits.push(app.documents[i]);
        for (i = hits.length - 1; i >= 0; i--) shut(hits[i]);
        return { closed: hits.length };
    };

    // ------------------------------------------------------------------ editing
    // The document must already be active (O.activate in an earlier call).
    O.command = function (a) {
        var ids = [], i;
        for (i = 0; i < app.documents.length; i++) ids.push(app.documents[i].id);
        if (a.doc !== undefined) { var d = doc(a.doc); if (app.activeDocument.id !== d.id) fail("\"" + d.displayName + "\" is not the active document yet."); }
        if (!app.isCommandEnabled(a.id)) fail("Audition can't run \"" + a.id + "\" right now.", "The command is greyed out in its menu, or the name is wrong (au_command op list).");
        return { ran: a.id, result: app.invokeCommand(a.id) !== false, before: ids };
    };
    O.select = function (a) {
        var d = doc(a.doc), C = Application;
        app.invokeCommand(C.COMMAND_EDIT_CLEARTIMESELECTION);
        d.playheadPosition = samples(d, a.start);
        app.invokeCommand(C.COMMAND_EDIT_SETINPOINTTOCTI);
        d.playheadPosition = samples(d, a.end);
        app.invokeCommand(C.COMMAND_EDIT_SETOUTPOINTTOCTI);
        return { start: a.start, end: a.end };
    };
    O.favorite = function (a) { var d = wave(a.doc); if (!d.applyFavorite(a.name)) fail("Audition refused the favorite \"" + a.name + "\"."); return { id: d.id }; };
    O.addMarkers = function (a) {
        var d = doc(a.doc), rc = A.receipt(), before = d.markers.length, i;
        function one(m) {
            A.attempt(rc, "marker " + (m.name || m.start), function () {
                if (!d.addMarker(samples(d, m.start), samples(d, m.duration || 0), m.name || "", m.type || "Cue", m.description || "")) fail("Audition refused it.");
            });
        }
        for (i = 0; i < a.markers.length; i++) one(a.markers[i]);
        rc.countBefore = before;
        return rc;
    };
    O.transport = function (a) {
        var t = app.transport, d = app.documents.length ? doc(a.doc) : null;
        if (a.loop !== undefined) t.loop = a.loop;
        if (a.at !== undefined) { if (!d) fail("No document is open."); d.playheadPosition = samples(d, a.at); }
        if (a.op !== "seek" && !t[a.op]()) fail("Audition did not " + a.op + ".");
        return { ok: true };
    };
    O.transportState = function (a) { var t = app.transport, d = doc(a.doc); return { playing: t.isPlaying, paused: t.isPaused, recording: t.isRecording, loop: t.loop, playhead: sec(d, d.playheadPosition) }; };

    // ------------------------------------------------------------------ sessions
    O.tracks = function (a) {
        var d = session(a.doc), rc = A.receipt(), t, n = d.audioTracks.length;
        if (a.op === "add") {
            A.attempt(rc, "add " + (a.type || "audio") + " track", function () {
                t = d.audioTracks.add(layout(a.channels || 2), a.type === "bus" ? AudioTrack.AUDIOTRACKTYPE_BUS : AudioTrack.AUDIOTRACKTYPE_CLIP);
                if (!t) fail("Audition returned no track.");
            });
            if (!t) return rc;
            A.check(rc, "tracks", n + 1, d.audioTracks.length);
        } else {
            t = track(d, a.track);
            if (a.op === "remove") {
                if (trackType(t) === "mix") fail("The Mix track can't be removed.");
                if (t.audioClips && t.audioClips.length && !a.withClips) fail("Track \"" + t.name + "\" has " + t.audioClips.length + " clips.", "Pass withClips: true to remove it with them.");
                rc.removed = t.id; // the list can't be read again in this script: the tool checks it
                A.attempt(rc, "remove track", function () { d.audioTracks.remove(t); });
                return rc;
            }
        }
        var keys = ["name", "mute", "solo", "armed"], i;
        function put(k) { A.attempt(rc, k, function () { t[k] = a[k]; }); A.check(rc, k, a[k], t[k]); }
        for (i = 0; i < keys.length; i++) if (a[keys[i]] !== undefined) put(keys[i]);
        rc.track = null;
        for (i = 0; i < d.audioTracks.length; i++) if (d.audioTracks[i].id === t.id) rc.track = trackInfo(d, d.audioTracks[i], i);
        return rc;
    };
    O.clips = function (a) {
        var d = session(a.doc), rc = A.receipt(), t = track(d, a.track), c, w, n, i;
        if (trackType(t) !== "audio") fail("Clips go on audio tracks; \"" + t.name + "\" is a " + trackType(t) + " track.");
        n = t.audioClips.length;
        if (a.op === "add") {
            w = wave(a.source);
            if (w.sampleRate !== d.sampleRate) fail("\"" + w.displayName + "\" is " + w.sampleRate + " Hz and the session is " + d.sampleRate + " Hz.", "Save a copy at the session's rate with au_save (copy, sampleRate), open it and add that.");
            A.attempt(rc, "add clip", function () { t.audioClips.add(w); });
            A.check(rc, "clips", n + 1, t.audioClips.length);
            for (i = 0; i < t.audioClips.length; i++) if (!c || t.audioClips[i].link && t.audioClips[i].link.id === w.id) c = t.audioClips[i];
            if (c && a.start !== undefined) { A.attempt(rc, "start", function () { c.startTime = samples(d, a.start); }); A.check(rc, "start", a.start, sec(d, c.startTime), Math.abs(sec(d, c.startTime) - a.start) < 0.001); }
        } else {
            c = clip(d, t, a.clip);
            if (a.op === "remove") { A.attempt(rc, "remove clip", function () { t.audioClips.remove(c); }); A.check(rc, "clips", n - 1, t.audioClips.length); }
            else if (a.op === "move") { A.attempt(rc, "start", function () { c.startTime = samples(d, a.start); }); A.check(rc, "start", a.start, sec(d, c.startTime), Math.abs(sec(d, c.startTime) - a.start) < 0.001); }
            else if (a.op === "select") {
                A.attempt(rc, "select", function () { d.audioClipSelection.clear(); d.audioClipSelection.add(c); });
                A.check(rc, "selected", true, c.selected);
            }
        }
        rc.track = trackInfo(d, t, trackIndex(d, t));
        return rc;
    };
    return O;
})();
