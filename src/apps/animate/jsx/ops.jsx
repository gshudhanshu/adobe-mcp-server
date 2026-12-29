// Animate commands (JSFL). Frames and scenes count from 1 outside, from 0 in JSFL.
// JSFL has no JSON and no undo; many properties throw in documents that don't support them.

var AIMCP_OPS = (function () {
    var M = AIMCP, O = {};
    // Animate's own names, as document.type gives them ("timeline" is ActionScript 3.0 and reads "Flash").
    var KINDS = { canvas: "htmlcanvas", as3: "timeline", vr: "vrPanoDoc", vr360: "vr360Doc", webgl: "WebGL glTF Extended (Beta)", webglStandard: "WebGL glTF Standard (Beta)" };
    // createDocument refuses these; the start screen makes them by number.
    var BY_NUMBER = { webgl: 13, webglStandard: 14 };

    // ---- helpers ----

    function quiet(fn, other) { try { var v = fn(); return v === undefined ? other : v; } catch (e) { return other; } }
    function uri(p) { return FLfile.platformPathToURI(p); }
    function isKey(layer, i) { return i < layer.frameCount && layer.frames[i].startFrame === i; }
    function indexOf(list, v) { for (var i = 0; i < list.length; i++) if (list[i] === v) return i; return -1; }
    function r2(n) { return M.round(n, 2); }
    function hex(c) { return c && typeof c === "string" ? c.toLowerCase() : c; }

    function getDoc() {
        var d = fl.getDocumentDOM();
        if (!d) M.fail("No document is open in Animate.", "Call an_new_document or an_open.");
        return d;
    }

    function findDoc(ref) {
        if (ref === undefined || ref === null) return getDoc();
        var i, l = fl.documents;
        for (i = 0; i < l.length; i++) if (l[i].name === ref || l[i].path === ref || l[i].id === ref) return l[i];
        for (i = 0; i < l.length; i++) if (l[i].name.replace(/\.(fla|xfl)$/i, "").toLowerCase() === String(ref).toLowerCase()) return l[i];
        var names = [];
        for (i = 0; i < l.length; i++) names.push(l[i].name);
        M.fail('No open document is called "' + ref + '".', names.length ? "Open: " + names.join(", ") + "." : "Nothing is open.");
    }

    function isCanvas(d) { return /canvas|webgl|^vr/i.test(d.type); }

    function item(d, name) {
        var lib = d.library, i = lib.findItemIndex(name);
        if (i === "" || i === undefined || i === null || i === false || isNaN(Number(i)) || !lib.itemExists(name)) {
            var low = String(name).toLowerCase(), found = [];
            for (var k = 0; k < lib.items.length; k++) {
                var n = lib.items[k].name;
                if (n.toLowerCase() === low || n.toLowerCase().split("/").pop() === low) found.push(lib.items[k]);
            }
            if (found.length === 1) return found[0];
            M.fail((found.length ? "Several library items are" : "No library item is") + ' called "' + name + '".', "Look with an_library.");
        }
        return lib.items[Number(i)];
    }

    function symbol(d, name) {
        var it = item(d, name);
        if (!it.timeline) M.fail('"' + it.name + '" is a ' + it.itemType + ", not a symbol.");
        return it;
    }

    function sceneIndex(d, ref) {
        if (typeof ref === "number") {
            if (ref < 1 || ref > d.timelines.length) M.fail("There is no scene " + ref + ".", "The document has " + d.timelines.length + ".");
            return ref - 1;
        }
        for (var i = 0; i < d.timelines.length; i++) if (d.timelines[i].name === ref) return i;
        M.fail('No scene is called "' + ref + '".');
    }

    /** The timeline a command names: a symbol's, a scene's, or the one on screen. */
    function readTimeline(d, a) {
        if (a.symbol) return symbol(d, a.symbol).timeline;
        if (a.scene !== undefined) return d.timelines[sceneIndex(d, a.scene)];
        return d.getTimeline();
    }

    /** Run fn with that timeline open for editing, then go back to where the user was. */
    function edit(a, fn) {
        var d = getDoc(), before = d.getTimeline(), inside = quiet(function () { return before.libraryItem ? before.libraryItem.name : null; }, null);
        var home = quiet(function () { return d.currentTimeline; }, 0), moved = false, out;
        if (a.symbol) {
            var it = symbol(d, a.symbol);
            if (inside !== it.name) { d.library.editItem(it.name); moved = true; }
        } else if (a.scene !== undefined) {
            var s = sceneIndex(d, a.scene);
            if (inside || home !== s) { if (inside) d.exitEditMode(); d.editScene(s); moved = true; }
        }
        var odm = fl.objectDrawingMode;
        try { out = fn(d, d.getTimeline()); }
        finally {
            quiet(function () { drawMode(odm); });
            if (moved) {
                if (a.symbol) d.exitEditMode();
                if (inside) d.library.editItem(inside); else quiet(function () { d.editScene(home); });
            }
        }
        return out;
    }

    function layerIndex(tl, ref) {
        var i, n = tl.layers.length;
        if (typeof ref === "number") {
            if (ref < 1 || ref > n) M.fail("There is no layer " + ref + ".", "The timeline has " + n + " layers.");
            return ref - 1;
        }
        for (i = 0; i < n; i++) if (tl.layers[i].name === ref) return i;
        // Canvas documents turn "My layer" into "My_layer".
        for (i = 0; i < n; i++) if (tl.layers[i].name === plain(ref)) return i;
        var names = [];
        for (i = 0; i < n && i < 40; i++) names.push(tl.layers[i].name);
        M.fail('No layer is called "' + ref + '".', "Layers: " + names.join(", ") + ".");
    }

    /** Two layers with one name cannot be told apart by name: number the later ones. */
    function uniqueNames(tl) {
        var seen = {};
        for (var i = 0; i < tl.layers.length; i++) {
            var n = tl.layers[i].name, k = 2, m = n;
            while (seen["$" + m]) m = n + "_" + k++;
            if (m !== n) tl.layers[i].name = m;
            seen["$" + tl.layers[i].name] = 1;
        }
    }

    function plain(s) { return String(s).replace(/[^\w$]/g, "_"); }
    function sameName(a, b) { return a === b || plain(a) === b; }

    function frameIndex(layer, f) {
        var i = (f === undefined || f === null ? 1 : f) - 1;
        if (i < 0 || i >= layer.frameCount) M.fail('Layer "' + layer.name + '" has no frame ' + (i + 1) + ".", "It ends at frame " + layer.frameCount + ". Lengthen it with an_frames.");
        return i;
    }

    function drawable(layer) {
        if (layer.layerType === "folder" || layer.layerType === "camera") M.fail('"' + layer.name + '" is a ' + layer.layerType + " layer: it can't hold artwork.");
        if (layer.locked) M.fail('Layer "' + layer.name + '" is locked.', "Unlock it with an_layers.");
        if (!layer.visible) M.fail('Layer "' + layer.name + '" is hidden, so Animate cannot edit it.', "Show it with an_layers.");
    }

    /** Select a layer's frame for drawing: the keyframe that holds frame f. */
    function go(d, tl, li, fi) {
        var L = tl.layers[li];
        drawable(L);
        var k = L.frames[fi].startFrame;
        tl.currentLayer = li;
        tl.currentFrame = k;
        d.selectNone();
        return L.frames[k];
    }

    /** Default layer for new artwork: the named one, or the current one if it can be drawn on. */
    /** The layer to add things to; made is the name of a new one, as long as the timeline. */
    function targetLayer(tl, ref, made) {
        if (made) {
            var n = timelineLength(tl);
            for (var i = 0; i < tl.layers.length; i++) if (tl.layers[i].name === made) M.fail('There already is a layer called "' + made + '".', "Pass it as layer.");
            tl.currentLayer = 0;
            tl.addNewLayer(made, "normal", true);
            lengthen(tl, tl.currentLayer, n);
            return tl.currentLayer;
        }
        if (ref !== undefined && ref !== null) return layerIndex(tl, ref);
        var c = tl.currentLayer, t = tl.layers[c].layerType;
        return t === "folder" || t === "camera" ? (tl.addNewLayer(), tl.currentLayer) : c;
    }

    function timelineLength(tl) {
        var n = 0;
        for (var i = 0; i < tl.layers.length; i++) if (tl.layers[i].layerType !== "folder") n = Math.max(n, tl.layers[i].frameCount);
        return n;
    }

    /** Make one layer at least n frames long. */
    function lengthen(tl, li, n) {
        var have = tl.layers[li].frameCount;
        if (have >= n) return;
        tl.currentLayer = li;
        tl.setSelectedLayers(li);
        if (!have) { tl.insertBlankKeyframe(0); have = tl.layers[li].frameCount; }
        if (n > have) tl.insertFrames(n - have, false, have - 1);
    }

    /** After a timeline grew: layers that ran to the old end still run to the end. */
    function extendOthers(tl, oldLength, skip) {
        var n = timelineLength(tl), out = [];
        if (n <= oldLength) return out;
        for (var i = 0; i < tl.layers.length; i++) {
            var L = tl.layers[i];
            if (i === skip || L.layerType === "folder" || L.frameCount !== oldLength) continue;
            var was = L.locked;
            if (was) L.locked = false;
            lengthen(tl, i, n);
            if (was) L.locked = true;
            out.push(L.name);
        }
        return out;
    }

    function where(tl, li, fi) {
        var o = { layer: tl.layers[li].name, frame: fi + 1 }, k = tl.layers[li].frames[fi].startFrame;
        if (k !== fi) o.keyframe = k + 1;
        return o;
    }

    function each(list, fn) { var o = []; for (var i = 0; i < list.length; i++) o.push(fn(list[i], i)); return o; }
    function many(v) { return v instanceof Array ? v : [v]; }

    // ---- documents ----

    function docLine(d) {
        return { name: d.name, type: kind(d), width: d.width, height: d.height, fps: r2(d.frameRate), path: d.path || null };
    }
    function kind(d) {
        for (var k in KINDS) if (KINDS[k].toLowerCase() === String(d.type).toLowerCase()) return k;
        return d.type === "Flash" ? "as3" : d.type;
    }

    O.status = function () {
        var d = fl.getDocumentDOM(), o = { appVersion: fl.version.replace(/^\w+ /, "").replace(/,/g, "."), language: quiet(function () { return fl.languageCode; }), documents: each(fl.documents, docLine) };
        if (d) {
            var tl = d.getTimeline();
            o.active = d.name;
            o.timeline = { name: tl.name, inSymbol: !!tl.libraryItem, frame: tl.currentFrame + 1, layer: tl.layers.length ? tl.layers[tl.currentLayer].name : null, frames: timelineLength(tl) };
            o.selected = d.selection.length;
        }
        return o;
    };

    /** Bring a document's tab to the front. Animate does this after the script ends. */
    O.activate = function (a) {
        var d = findDoc(a.doc), cur = fl.getDocumentDOM();
        if (cur && cur.id === d.id) return { changed: false };
        fl.setActiveWindow(d);
        return { changed: true, id: d.id };
    };

    O.documentInfo = function () {
        var d = getDoc(), o = docLine(d), i, lib = d.library.items, count = {};
        o.background = hex(quiet(function () { return d.backgroundColor; }));
        o.scenes = each(d.timelines, function (t) { return { name: t.name, frames: timelineLength(t), seconds: r2(timelineLength(t) / d.frameRate), layers: t.layers.length }; });
        for (i = 0; i < lib.length; i++) count[lib[i].itemType] = (count[lib[i].itemType] || 0) + 1;
        o.library = count;
        o.publishProfile = quiet(function () { return d.currentPublishProfile; });
        o.publishProfiles = quiet(function () { return d.publishProfiles; });
        o.script = isCanvas(d) ? "JavaScript (CreateJS)" : "ActionScript 3.0";
        if (!isCanvas(d)) { o.player = quiet(function () { return d.getPlayerVersion(); }); o.documentClass = quiet(function () { return d.docClass; }) || null; }
        o.advancedLayers = quiet(function () { return d.getTimeline().advancedLayersEnabled; });
        o.camera = quiet(function () { return d.getTimeline().camera.cameraEnabled; }, false);
        return o;
    };

    function setDocument(d, a, rc) {
        var P = { width: "width", height: "height", fps: "frameRate", background: "backgroundColor", documentClass: "docClass" };
        for (var k in P) {
            if (a[k] === undefined) continue;
            (function (k, p) {
                if (M.attempt(rc, k, function () { d[p] = a[k]; })) {
                    var got = d[p];
                    M.check(rc, k, a[k], got, typeof a[k] === "number" ? Math.abs(got - a[k]) < 0.01 : String(got).toLowerCase() === String(a[k]).toLowerCase());
                }
            })(k, P[k]);
        }
    }

    O.newDocument = function (a) {
        var want = a.type || "canvas", had = fl.documents.length, rc = M.receipt();
        if (BY_NUMBER[want]) app.welcomeScreen.createDocument('{"presetId":"mcp","docType":' + BY_NUMBER[want] + ',"label":"mcp","width":550,"height":400,"preDefWidth":550,"preDefHeight":400,"units":5,"frameRate":24,"bgColor":"#FFFFFF","outputTypeOptions":[' + BY_NUMBER[want] + '],"displayType":"advanced"}');
        else fl.createDocument(KINDS[want]);
        if (fl.documents.length === had) M.fail("This Animate made no " + want + " document.");
        var d = fl.getDocumentDOM();
        if (kind(d) !== want) { var got = kind(d); d.close(false); M.fail("Animate made a document of type " + got + " instead of " + want + "."); }
        rc.applied.push("created");
        setDocument(d, a, rc);
        rc.document = docLine(d);
        return rc;
    };

    O.setDocument = function (a) {
        var d = getDoc(), rc = M.receipt();
        setDocument(d, a, rc);
        rc.document = docLine(d);
        return rc;
    };

    O.open = function (a) {
        if (!FLfile.exists(uri(a.path))) M.fail("The file " + a.path + " does not exist.");
        for (var i = 0; i < fl.documents.length; i++) {
            if (String(fl.documents[i].path).toLowerCase() === a.path.toLowerCase()) { fl.setActiveWindow(fl.documents[i]); return { alreadyOpen: true, document: docLine(fl.documents[i]) }; }
        }
        var d = fl.openDocument(uri(a.path));
        if (!d) M.fail("Animate could not open " + a.path + ".");
        return { document: docLine(d), scenes: d.timelines.length, libraryItems: d.library.items.length };
    };

    function pause(ms) { var end = new Date().getTime() + ms; while (new Date().getTime() < end) { /* JSFL cannot sleep */ } }

    /** Animate goes on writing a document after the save call has returned: wait until the file stops growing. */
    function written(u) {
        var size = -1, same = 0, end = new Date().getTime() + 30000;
        while (same < 5 && new Date().getTime() < end) {
            var now = FLfile.exists(u) ? FLfile.getSize(u) : -1;
            if (now === size && now > 22) same++; else same = 0;
            size = now;
            pause(20);
        }
        return size;
    }

    O.save = function (a) {
        var d = getDoc();
        if (a.path && a.copy) {
            d.saveAsCopy(uri(a.path));
            if (!FLfile.exists(uri(a.path))) M.fail("Animate did not write " + a.path + ".");
            return { copy: a.path, bytes: written(uri(a.path)), document: d.name };
        }
        if (!a.path && !d.pathURI) M.fail("This document has never been saved.", "Pass a path ending in .fla.");
        // saveDocument answers false even when it worked: look at the file instead.
        var p = a.path || d.path, was = FLfile.exists(uri(p)) ? FLfile.getModificationDate(uri(p)) : null, dirty = unsaved(d);
        if (a.path) fl.saveDocument(d, uri(a.path)); else fl.saveDocument(d);
        if (!FLfile.exists(uri(p)) || (was && dirty && FLfile.getModificationDate(uri(p)) === was && unsaved(d))) M.fail("Animate did not write " + p + ".", "Is the file open elsewhere, or read-only?");
        return { saved: p, bytes: written(uri(p)) };
    };

    O.close = function (a) {
        var d = getDoc(), name = d.name, dirty = unsaved(d);
        if (dirty && !a.discard) M.fail('"' + name + '" has unsaved changes.', "Save it with an_save, or pass discard: true.");
        d.close(false);
        return { closed: name, discarded: dirty, stillOpen: fl.documents.length };
    };
    /** JSFL has no "modified" flag. canRevert() is true when a saved file differs from the document. */
    function unsaved(d) { return d.pathURI ? !!quiet(function () { return d.canRevert(); }, true) : true; }

    O.scenes = function (a) {
        var d = getDoc(), i, rc = M.receipt();
        if (d.getTimeline().libraryItem) d.exitEditMode();
        if (a.op === "add") {
            d.addNewScene(a.name);
            rc.applied.push("added");
            if (a.name) M.check(rc, "name", a.name, d.getTimeline().name);
        } else if (a.op !== "list") {
            i = a.scene === undefined ? d.currentTimeline : sceneIndex(d, a.scene);
            d.editScene(i);
            if (a.op === "rename") { d.renameScene(a.name); M.check(rc, "name", a.name, d.timelines[i].name); rc.applied.push("renamed"); }
            else if (a.op === "duplicate") { d.duplicateScene(); if (a.name) d.renameScene(a.name); rc.applied.push("duplicated"); }
            else if (a.op === "delete") {
                if (d.timelines.length < 2) M.fail("A document needs at least one scene.");
                var n = d.timelines.length;
                d.deleteScene();
                if (d.timelines.length !== n - 1) M.fail("The scene was not deleted.");
                rc.applied.push("deleted");
            } else if (a.op === "move") {
                var to = Math.min(a.to, d.timelines.length) - 1, name = d.timelines[i].name;
                if (to !== i) d.reorderScene(i, to > i ? to + 1 : to);
                M.check(rc, "position", to + 1, sceneIndex(d, name) + 1);
                rc.applied.push("moved");
            } else if (a.op === "show") rc.applied.push("shown");
        }
        rc.scenes = each(d.timelines, function (t) { return t.name; });
        rc.showing = d.getTimeline().name;
        return rc;
    };

    // ---- timeline ----

    function easeOf(f) {
        if (quiet(function () { return f.hasCustomEase; })) {
            var c = quiet(function () { return f.getCustomEase("all"); });
            if (c && c.length === 4) return [r2(c[1].x), r2(c[1].y), r2(c[2].x), r2(c[2].y)];
            return "custom";
        }
        return quiet(function () { return f.tweenEasing; }, 0) || 0;
    }

    /** The keyframes after a change, in short. */
    function keysOf(L, rc) {
        var all = spans(L, 0, 1e6);
        rc.keyframes = all.slice(0, 24);
        if (all.length > 24) rc.moreKeyframes = all.length - 24;
    }

    function spans(L, from, to) {
        var out = [], i = from;
        while (i < L.frameCount && i <= to) {
            var f = L.frames[i], s = { frame: f.startFrame + 1, length: f.duration };
            if (f.elements.length) s.items = f.elements.length; else s.empty = true;
            if (f.tweenType && f.tweenType !== "none") { s.tween = f.tweenType === "motion" ? "classic" : (f.tweenType === "motion object" ? "motion" : f.tweenType); var e = easeOf(f); if (e) s.ease = e; }
            if (f.name) s.label = f.name;
            if (quiet(function () { return f.actionScript; })) s.script = f.actionScript.length > 80 ? f.actionScript.substr(0, 77) + "..." : f.actionScript;
            var snd = quiet(function () { return f.soundName; });
            if (snd) s.sound = snd;
            out.push(s);
            i = f.startFrame + Math.max(1, f.duration);
        }
        return out;
    }

    function layerLine(tl, i, full) {
        var L = tl.layers[i], o = { n: i + 1, name: L.name };
        if (L.layerType !== "normal") o.type = L.layerType;
        if (L.parentLayer) o.parent = L.parentLayer.name;
        if (!L.visible) o.hidden = true;
        if (L.locked) o.locked = true;
        if (L.outline) o.outline = true;
        if (L.layerType !== "folder") {
            o.frames = L.frameCount;
            var rig = quiet(function () { var p = L.getRigParentAtFrame(0); return p ? p.name : null; }, null), z = quiet(function () { return L.getZDepthAtFrame(0); }, 0);
            if (rig) o.rigParent = rig;
            if (z) o.depth = r2(z);
            if (full) o.keyframes = full;
        }
        return o;
    }

    O.timeline = function (a) {
        var d = getDoc(), tl = readTimeline(d, a), out = [], i, n = tl.layers.length, limit = a.limit || 40, first = a.offset || 0, from = (a.from || 1) - 1, to = (a.to || 1e6) - 1;
        var list = a.layers ? each(a.layers, function (l) { return layerIndex(tl, l); }) : null;
        for (i = first; i < n && out.length < limit; i++) if (!list || indexOf(list, i) >= 0) {
            var L = tl.layers[i];
            out.push(layerLine(tl, i, L.layerType === "folder" ? null : spans(L, from, to)));
        }
        var o = { timeline: tl.name, frames: timelineLength(tl), seconds: r2(timelineLength(tl) / d.frameRate), fps: r2(d.frameRate), currentFrame: tl.currentFrame + 1, layers: out };
        if (i < n && !list) o.nextOffset = i;
        return o;
    };

    function parentTo(tl, li, ref, rc) {
        var L = tl.layers[li];
        if (ref === null || ref === "") { L.parentLayer = null; if (/masked|guided/.test(L.layerType)) L.layerType = "normal"; M.check(rc, "parent", null, L.parentLayer ? L.parentLayer.name : null); return; }
        var P = tl.layers[layerIndex(tl, ref)], t = P.layerType, name = L.name;
        if (t === "normal") M.fail('"' + P.name + '" is a normal layer.', "parent takes a folder, mask or guide layer. To make a layer follow another one, pass rigParent.");
        if (t === "mask") L.layerType = "masked";
        if (t === "guide" || t === "guided") L.layerType = "guided";
        L.parentLayer = P;
        L = tl.layers[layerIndex(tl, name)];
        if (!L.parentLayer || L.parentLayer.name !== P.name) {
            // Animate takes a parent only for a layer right below it: move the layer there.
            tl.reorderLayer(layerIndex(tl, name), layerIndex(tl, ref), false);
            L = tl.layers[layerIndex(tl, name)];
            if (!L.parentLayer) { L.parentLayer = tl.layers[layerIndex(tl, ref)]; L = tl.layers[layerIndex(tl, name)]; }
        }
        if (t === "mask" && L.layerType !== "masked") L.layerType = "masked";
        if (t === "guide" && L.layerType !== "guided") L.layerType = "guided";
        M.check(rc, "parent", P.name, L.parentLayer ? L.parentLayer.name : null);
    }

    function setLayer(tl, li, a, rc) {
        var name = tl.layers[li].name;
        function L() { return tl.layers[li]; }
        if (a.type !== undefined) M.attempt(rc, "type", function () { L().layerType = a.type; M.check(rc, "type", a.type, L().layerType); });
        var P = { visible: 1, locked: 1, outline: 1, color: 1 };
        for (var k in P) if (a[k] !== undefined) (function (k) { M.attempt(rc, k, function () { L()[k] = a[k]; M.check(rc, k, hex(a[k]), hex(L()[k])); }); })(k);
        if (a.parent !== undefined) M.attempt(rc, "parent", function () { parentTo(tl, li, a.parent, rc); li = layerIndex(tl, name); });
        if (a.rigParent !== undefined) M.attempt(rc, "rigParent", function () {
            if (!tl.advancedLayersEnabled) tl.advancedLayersEnabled = true;
            var to = a.rigParent === null || a.rigParent === "" ? null : tl.layers[layerIndex(tl, a.rigParent)], f = (a.frame || 1) - 1;
            L().setRigParentAtFrame(to, f);
            var got = L().getRigParentAtFrame(f);
            M.check(rc, "rigParent", to ? to.name : null, got ? got.name : null);
        });
        if (a.depth !== undefined) M.attempt(rc, "depth", function () {
            if (!tl.advancedLayersEnabled) tl.advancedLayersEnabled = true;
            var f = (a.frame || 1) - 1;
            L().setZDepthAtFrame(f, a.depth);
            M.check(rc, "depth", a.depth, r2(L().getZDepthAtFrame(f)));
        });
        if (a.rename !== undefined) M.attempt(rc, "name", function () { L().name = a.rename; M.check(rc, "name", a.rename, L().name, sameName(a.rename, L().name)); });
    }

    O.layers = function (a) {
        return edit(a, function (d, tl) {
            var rc = M.receipt(), i, li, names;
            if (a.op === "add") {
                li = a.above !== undefined ? layerIndex(tl, a.above) : (a.below !== undefined ? layerIndex(tl, a.below) : 0);
                tl.currentLayer = li;
                var type = a.type || "normal", len = timelineLength(tl);
                tl.addNewLayer(a.name || (type === "normal" ? undefined : type), /^(masked|guided)$/.test(type) ? "normal" : type, a.below === undefined);
                li = tl.currentLayer;
                if (a.name) { if (tl.layers[li].name !== a.name) tl.layers[li].name = a.name; M.check(rc, "name", a.name, tl.layers[li].name, sameName(a.name, tl.layers[li].name)); }
                rc.applied.push("added");
                if (type !== "folder") lengthen(tl, li, len);
                var rest = {};
                for (var k in a) if (indexOf(["visible", "locked", "outline", "color", "parent", "rigParent", "depth", "frame"], k) >= 0) rest[k] = a[k];
                var made = tl.layers[li].name;
                setLayer(tl, li, rest, rc);
                li = layerIndex(tl, made);
            } else {
                if (a.layer === undefined) M.fail("Pass layer.");
                if (a.op === "remove") {
                    names = each(many(a.layer), function (l) { return tl.layers[layerIndex(tl, l)].name; });
                    // Animate deletes what a folder holds along with it.
                    var inside = [];
                    for (i = 0; i < tl.layers.length; i++) for (var up = tl.layers[i].parentLayer; up; up = up.parentLayer) if (up.layerType === "folder" && indexOf(names, up.name) >= 0) { if (indexOf(names, tl.layers[i].name) < 0) inside.push(tl.layers[i].name); break; }
                    if (inside.length && !a.withContents) M.fail("Removing the folder would also remove " + inside.join(", ") + ".", "Pass withContents: true, or move them out first (set parent: null).");
                    if (inside.length) rc.alsoRemoved = inside;
                    for (i = 0; i < names.length; i++) {
                        var gone = true;
                        for (var g = 0; g < tl.layers.length; g++) if (tl.layers[g].name === names[i]) gone = false;
                        if (gone) { rc.applied.push("removed " + names[i]); continue; }
                        if (tl.layers.length < 2) M.fail("A timeline needs at least one layer.");
                        var n = tl.layers.length;
                        tl.deleteLayer(layerIndex(tl, names[i]));
                        if (tl.layers.length >= n) rc.failed.push({ what: names[i], error: "The layer was not removed." }); else rc.applied.push("removed " + names[i]);
                    }
                } else if (a.op === "duplicate") {
                    li = layerIndex(tl, a.layer);
                    tl.duplicateLayers(li, li);
                    rc.applied.push("duplicated");
                    if (a.name) { tl.layers[li].name = a.name; M.check(rc, "name", a.name, tl.layers[li].name, sameName(a.name, tl.layers[li].name)); }
                    rc.layer = tl.layers[li].name;
                } else if (a.op === "move") {
                    li = layerIndex(tl, a.layer);
                    var name = tl.layers[li].name, by = layerIndex(tl, a.above !== undefined ? a.above : a.below), other = tl.layers[by].name;
                    if (a.above === undefined && a.below === undefined) M.fail("Pass above or below.");
                    tl.reorderLayer(li, by, a.above !== undefined);
                    var x = layerIndex(tl, name), y = layerIndex(tl, other);
                    M.check(rc, "position", (a.above !== undefined ? "above " : "below ") + other, x < y ? "above " + other : "below " + other);
                    rc.applied.push("moved");
                } else {
                    each(many(a.layer), function (l) { setLayer(tl, layerIndex(tl, l), a, rc); });
                }
            }
            rc.layers = each(tl.layers, function (L, i) { return layerLine(tl, i); });
            if (rc.layers.length > 60) rc.layers = rc.layers.slice(0, 60);
            return rc;
        });
    };

    O.frames = function (a) {
        return edit(a, function (d, tl) {
            var rc = M.receipt(), i, li, L, old = timelineLength(tl);
            if (a.op === "length") {
                for (i = 0; i < tl.layers.length; i++) {
                    L = tl.layers[i];
                    if (L.layerType === "folder" || (a.layer !== undefined && i !== layerIndex(tl, a.layer))) continue;
                    (function (i, L) {
                        M.attempt(rc, L.name, function () {
                            var was = L.locked;
                            if (was) L.locked = false;
                            try {
                                if (L.frameCount < a.count) lengthen(tl, i, a.count);
                                else if (L.frameCount > a.count && a.trim !== false) { tl.currentLayer = i; tl.setSelectedLayers(i); tl.removeFrames(a.count, L.frameCount); }
                            } finally { if (was) L.locked = true; }
                            M.check(rc, L.name, a.count, tl.layers[i].frameCount, a.trim === false ? tl.layers[i].frameCount >= a.count : undefined);
                        });
                    })(i, L);
                }
                rc.frames = timelineLength(tl);
                return rc;
            }
            li = targetLayer(tl, a.layer);
            L = tl.layers[li];
            if (L.locked) M.fail('Layer "' + L.name + '" is locked.', "Unlock it with an_layers.");
            tl.currentLayer = li;
            tl.setSelectedLayers(li);
            var from = (a.frame === undefined ? 1 : a.frame) - 1, to = (a.to === undefined ? from + 1 : a.to) - 1, n = a.to === undefined ? 1 : to - from + 1;
            if (a.op === "keyframe" || a.op === "blankKeyframe") {
                each(a.at || [from + 1], function (f) {
                    M.attempt(rc, a.op + " " + f, function () {
                        lengthen(tl, li, f);
                        if (isKey(tl.layers[li], f - 1) && a.op === "keyframe") return;
                        tl.currentFrame = f - 1;
                        tl.setSelectedFrames(f - 1, f);
                        if (a.op === "keyframe") tl.insertKeyframe(f - 1); else if (isKey(tl.layers[li], f - 1)) tl.convertToBlankKeyframes(f - 1, f); else tl.insertBlankKeyframe(f - 1);
                        if (!isKey(tl.layers[li], f - 1)) M.fail("No keyframe was made at frame " + f + ".");
                    });
                });
            } else if (a.op === "clearKeyframe") {
                each((a.at || [from + 1]).slice(0).sort(function (x, y) { return y - x; }), function (f) {
                    M.attempt(rc, "clearKeyframe " + f, function () {
                        if (f === 1) M.fail("Frame 1 always is a keyframe.");
                        if (!isKey(tl.layers[li], frameIndex(tl.layers[li], f))) M.fail("Frame " + f + " is not a keyframe.");
                        tl.clearKeyframes(f - 1, f);
                        if (isKey(tl.layers[li], f - 1)) M.fail("Frame " + f + " still is a keyframe.");
                    });
                });
            } else if (a.op === "insert") {
                var c0 = L.frameCount, cnt = a.count || 1;
                tl.insertFrames(cnt, false, frameIndex(L, from + 1));
                M.check(rc, "frames", c0 + cnt, tl.layers[li].frameCount);
                rc.applied.push("inserted " + cnt);
            } else if (a.op === "remove") {
                var c1 = L.frameCount;
                if (to >= c1) to = c1 - 1;
                frameIndex(L, from + 1);
                n = to - from + 1;
                tl.removeFrames(from, to + 1);
                M.check(rc, "frames", c1 - n, tl.layers[li].frameCount);
                rc.applied.push("removed " + n);
            } else if (a.op === "copy" || a.op === "move") {
                // Animate's own frame clipboard: the system clipboard is not touched.
                frameIndex(L, to + 1);
                var tli = a.toLayer === undefined ? li : layerIndex(tl, a.toLayer), at = a.toFrame - 1, src = L.name;
                if (a.toFrame === undefined) M.fail("Pass toFrame.");
                if (tl.layers[tli].locked) M.fail('Layer "' + tl.layers[tli].name + '" is locked.');
                tl.setSelectedFrames(from, to + 1);
                if (a.op === "copy") tl.copyFrames(from, to + 1); else tl.cutFrames(from, to + 1);
                tl.currentLayer = tli;
                tl.setSelectedLayers(tli);
                lengthen(tl, tli, at + n);
                // Pasting over part of a span stretches it, so the range has to end at a keyframe.
                if (at + n < tl.layers[tli].frameCount && !isKey(tl.layers[tli], at + n)) tl.insertKeyframe(at + n);
                tl.setSelectedFrames(at, at + n);
                tl.pasteFrames(at, at + n);
                rc.applied.push(a.op + " " + n + " frames of " + src);
                li = tli;
            } else if (a.op === "reverse") {
                frameIndex(L, to + 1);
                tl.reverseFrames(from, to + 1);
                rc.applied.push("reversed");
            } else if (a.op === "label") {
                var f0 = L.frames[frameIndex(L, from + 1)];
                if (!isKey(L, from)) { tl.insertKeyframe(from); f0 = tl.layers[li].frames[from]; }
                f0.name = a.label || "";
                if (a.labelType) f0.labelType = a.labelType;
                M.check(rc, "label", a.label || "", f0.name);
                rc.applied.push("label");
            }
            if (a.extendOthers !== false) { var ext = extendOthers(tl, old, li); if (ext.length) rc.extended = ext; }
            rc.layer = tl.layers[li].name;
            keysOf(tl.layers[li], rc);
            return rc;
        });
    };

    // ---- items ----

    var LOOPS = { loop: "loop", once: "play once", still: "single frame", onceReverse: "play once reverse", loopReverse: "loop reverse" };
    var FILTER_BASE = {
        blur: { blurX: 5, blurY: 5 }, adjustColor: { brightness: 0, contrast: 0, saturation: 0, hue: 0 },
        dropShadow: { blurX: 5, blurY: 5, strength: 100, angle: 45, distance: 5, color: "#000000" }, glow: { blurX: 5, blurY: 5, strength: 100, color: "#ff0000" },
        bevel: { blurX: 5, blurY: 5, strength: 100, angle: 45, distance: 5, shadowColor: "#000000", highlightColor: "#ffffff" }
    };
    var FILTERS = { blur: "blurFilter", dropShadow: "dropShadowFilter", glow: "glowFilter", bevel: "bevelFilter", gradientGlow: "gradientGlowFilter", gradientBevel: "gradientBevelFilter", adjustColor: "adjustColorFilter" };
    var REG = ["top left", "top center", "top right", "center left", "center", "center right", "bottom left", "bottom center", "bottom right"];

    function shortId(e) { return String(e.guid).substr(0, 8).toLowerCase(); }
    function isSymbol(e) { return e.elementType === "instance" && e.instanceType === "symbol"; }
    function what(e) {
        if (e.elementType === "instance") return e.instanceType === "symbol" ? "symbol" : e.instanceType;
        if (e.elementType === "shape") return e.isGroup ? "group" : (e.isDrawingObject || e.isRectangleObject || e.isOvalObject ? "drawing" : "shape");
        return e.elementType;
    }
    function colorOf(f) {
        if (!f || !f.style || f.style === "noFill" || f.style === "noStroke") return null;
        if (f.style === "solid" || f.color) return f.colorArray && f.colorArray.length ? f.style.replace("Gradient", "") + " " + f.colorArray.join(" ").toLowerCase() : hex(f.color);
        return f.style;
    }

    /** An item's box. Animate's own is wrong for a loose shape that is not selected, so that one is measured. */
    function boxOf(e) {
        var b = { left: e.left, top: e.top, width: e.width, height: e.height };
        if (e.elementType !== "shape" || e.isDrawingObject || e.isGroup) return b;
        quiet(function () {
            var es = e.edges, n = es.length, x = [Infinity, -Infinity], y = [Infinity, -Infinity], i, j, p;
            if (!n || n > 3000) return;
            function put(r, v) { if (v < r[0]) r[0] = v; if (v > r[1]) r[1] = v; }
            function curve(r, a, c, z) { var t = (a - c) / (a - 2 * c + z); if (t > 0 && t < 1) put(r, (1 - t) * (1 - t) * a + 2 * t * (1 - t) * c + t * t * z); }
            for (i = 0; i < n; i++) {
                p = [];
                for (j = 0; j < 3; j++) p.push(es[i].getControl(j));
                put(x, p[0].x); put(x, p[2].x); put(y, p[0].y); put(y, p[2].y);
                curve(x, p[0].x, p[1].x, p[2].x); curve(y, p[0].y, p[1].y, p[2].y);
            }
            b = { left: x[0], top: y[0], width: x[1] - x[0], height: y[1] - y[0] };
        });
        return b;
    }

    function describe(e, n, full) {
        var o = { id: shortId(e) };
        if (n) o.n = n;
        o.kind = what(e);
        if (e.name) o.name = e.name;
        if (e.libraryItem) o.item = e.libraryItem.name;
        o.x = r2(e.x); o.y = r2(e.y);
        var bx = boxOf(e);
        o.box = [r2(bx.left), r2(bx.top), r2(bx.width), r2(bx.height)];
        var sx = r2(e.scaleX * 100), sy = r2(e.scaleY * 100);
        if (sx !== 100 || sy !== 100) o.scale = sx === sy ? sx : [sx, sy];
        if (Math.abs(e.rotation) > 0.01) o.rotation = r2(e.rotation); // NaN when skewed
        if (isNaN(e.rotation)) o.skew = [r2(e.skewX), r2(e.skewY)];
        if (e.elementType === "text") {
            o.text = full || e.length < 120 ? e.getTextString() : e.getTextString(0, 117) + "...";
            o.font = quiet(function () { return e.getTextAttr("face"); });
            o.size = quiet(function () { return e.getTextAttr("size"); });
            o.color = hex(quiet(function () { return e.getTextAttr("fillColor"); }));
            if (e.textType !== "static") o.textType = e.textType;
        }
        if (isSymbol(e)) {
            if (e.symbolType !== "movie clip") o.symbolType = e.symbolType;
            var a = quiet(function () { return e.colorAlphaPercent; }, 100);
            if (a !== 100) o.alpha = a;
            var c = quiet(function () { return [e.colorRedPercent, e.colorGreenPercent, e.colorBluePercent, e.colorRedAmount, e.colorGreenAmount, e.colorBlueAmount]; });
            if (c && c.join() !== "100,100,100,0,0,0") o.colorEffect = { percent: c.slice(0, 3), add: c.slice(3) };
            var b = quiet(function () { return e.blendMode; }, "normal");
            if (b && b !== "normal") o.blend = b;
            var fs = quiet(function () { return e.filters; });
            if (fs && fs.length) o.filters = each(fs, function (f) { return f.name.replace("Filter", ""); });
            if (e.symbolType === "graphic") o.play = [quiet(function () { return e.loop; }), quiet(function () { return e.firstFrame + 1; })];
            if (quiet(function () { return e.visible; }, true) === false) o.hidden = true;
        }
        if (e.elementType === "shape" && !e.isGroup) {
            var fill = null, i;
            for (i = 0; i < Math.min(e.contours.length, 12) && !fill; i++) fill = colorOf(quiet(function () { return e.contours[i].fill; }));
            if (fill) o.fill = fill;
            var st = quiet(function () { return e.edges[0].stroke; });
            if (colorOf(st)) { o.stroke = colorOf(st); o.strokeWidth = r2(st.thickness); }
        }
        if (e.isGroup) o.members = quiet(function () { return e.members.length; });
        if (e.locked) o.locked = true;
        return o;
    }

    function findOn(tl, li, fi, ref) {
        var es = tl.layers[li].frames[fi].elements, i;
        if (typeof ref === "number") return ref >= 1 && ref <= es.length ? es[ref - 1] : null;
        for (i = 0; i < es.length; i++) if (es[i].name && es[i].name === ref) return es[i];
        for (i = 0; i < es.length; i++) if (String(es[i].guid).substr(0, String(ref).length).toLowerCase() === String(ref).toLowerCase() && String(ref).length >= 6) return es[i];
        return null;
    }

    /** The items a command names: [{li, fi, e, n}], fi being the keyframe that holds them. */
    function findItems(tl, a) {
        var out = [], refs = a.items === undefined ? (a.item === undefined ? null : [a.item]) : a.items, f = (a.frame || 1) - 1, layers = [], i, k;
        if (a.layer !== undefined) layers = [layerIndex(tl, a.layer)]; else for (i = 0; i < tl.layers.length; i++) layers.push(i);
        if (refs === "all" || refs === null) {
            if (a.layer === undefined) M.fail("Pass items, or a layer to take everything on it.");
            frameIndex(tl.layers[layers[0]], f + 1);
        }
        function add(li, e) {
            var L = tl.layers[li], es = L.frames[f].elements, n = 0;
            for (var q = 0; q < es.length; q++) if (es[q] === e || es[q].guid === e.guid) n = q + 1;
            out.push({ li: li, fi: L.frames[f].startFrame, e: e, n: n, guid: e.guid });
        }
        if (refs === "all" || refs === null) { each(tl.layers[layers[0]].frames[f].elements, function (e) { add(layers[0], e); }); return out; }
        for (i = 0; i < refs.length; i++) {
            if (typeof refs[i] === "number" && a.layer === undefined) M.fail("Item numbers need a layer.", "Use the ids from an_items.");
            for (k = 0; k < layers.length; k++) {
                if (tl.layers[layers[k]].layerType === "folder" || f >= tl.layers[layers[k]].frameCount) continue;
                var e = findOn(tl, layers[k], f, refs[i]);
                if (e) { add(layers[k], e); break; }
            }
            if (k === layers.length) {
                // Not an id or instance name: the one placed copy of a library item will do.
                var hits = [];
                for (k = 0; k < layers.length; k++) if (tl.layers[layers[k]].layerType !== "folder" && f < tl.layers[layers[k]].frameCount) each(tl.layers[layers[k]].frames[f].elements, function (el) {
                    if (el.libraryItem && (el.libraryItem.name === refs[i] || el.libraryItem.name.split("/").pop() === refs[i])) hits.push([layers[k], el]);
                });
                if (hits.length === 1) { add(hits[0][0], hits[0][1]); continue; }
                if (hits.length) M.fail(hits.length + ' copies of "' + refs[i] + '" are at frame ' + (f + 1) + ".", "Use the id of one, from an_items.");
            }
            if (k === layers.length) M.fail('No item "' + refs[i] + '" at frame ' + (f + 1) + (a.layer === undefined ? "" : ' on layer "' + a.layer + '"') + ".", "Ids change when a keyframe is made or an item is converted. List them again with an_items.");
        }
        return out;
    }

    /** The same item again: Animate hands out new objects after most edits. */
    function again(tl, h) {
        var es = tl.layers[h.li].frames[h.fi].elements;
        for (var i = 0; i < es.length; i++) if (es[i].guid === h.guid) { h.e = es[i]; h.n = i + 1; return es[i]; }
        return h.e;
    }

    function select(d, tl, list) {
        var fi = list[0].fi;
        for (var i = 0; i < list.length; i++) {
            drawable(tl.layers[list[i].li]);
            if (list[i].e.locked) M.fail("Item " + shortId(list[i].e) + " is locked.", "Unlock it with an_set_item {locked: false}.");
            if (list[i].fi !== fi) M.fail("The items are on different keyframes.", "Change them one keyframe at a time.");
        }
        tl.currentLayer = list[0].li;
        tl.currentFrame = fi;
        d.selectNone();
        d.selection = each(list, function (h) { return again(tl, h); });
        // A loose shape together with other items is not taken as a list, only one by one.
        if (d.selection.length !== list.length) { d.selectNone(); each(list, function (h) { again(tl, h).selected = true; }); }
        if (d.selection.length !== list.length) M.fail("Animate selected " + d.selection.length + " of " + list.length + " items.");
    }

    O.items = function (a) {
        var d = getDoc(), tl = readTimeline(d, a), out = [], f = (a.frame || 1) - 1, limit = a.limit || 100, skip = a.offset || 0, seen = 0;
        for (var li = 0; li < tl.layers.length; li++) {
            if (a.layer !== undefined && layerIndex(tl, a.layer) !== li) continue;
            var L = tl.layers[li];
            if (L.layerType === "folder" || f >= L.frameCount) continue;
            var fr = L.frames[f], es = fr.elements, list = [];
            for (var i = 0; i < es.length; i++) { if (seen++ < skip) continue; if (seen - skip > limit) break; list.push(describe(es[i], i + 1, a.full)); }
            var o = { layer: L.name, keyframe: fr.startFrame + 1, items: list };
            if (fr.tweenType !== "none" && fr.startFrame !== f) o.note = "In a tween: values are those of the keyframe.";
            if (list.length || a.layer !== undefined) out.push(o);
        }
        var r = { timeline: tl.name, frame: f + 1, layers: out, total: seen };
        if (seen > skip + limit) r.nextOffset = skip + limit;
        return r;
    };

    // ---- paint ----

    function solid(c) { return { style: "solid", color: c }; }
    function paint(fill, e) {
        if (fill === null || fill === "none") return { style: "noFill" };
        if (typeof fill === "string") return solid(fill);
        if (fill.bitmap) return { style: "bitmap", bitmapPath: fill.bitmap, bitmapIsClipped: fill.repeat === false, matrix: { a: 20, b: 0, c: 0, d: 20, tx: e.left, ty: e.top } };
        // The gradient square is 1638.4 px wide; the matrix fits it to the item.
        var n = fill.colors.length, pos = [], i, bx = boxOf(e), cx = bx.left + bx.width / 2, cy = bx.top + bx.height / 2;
        for (i = 0; i < n; i++) pos.push(Math.round(255 * (fill.stops ? fill.stops[i] / 100 : i / (n - 1))));
        var w = bx.width, h = bx.height, r = (fill.angle || 0) * Math.PI / 180, m;
        if (fill.type === "radial") m = { a: w / 1638.4, b: 0, c: 0, d: h / 1638.4, tx: cx, ty: cy };
        else {
            var len = (Math.abs(w * Math.cos(r)) + Math.abs(h * Math.sin(r))) / 1638.4;
            m = { a: len * Math.cos(r), b: len * Math.sin(r), c: -len * Math.sin(r), d: len * Math.cos(r), tx: cx, ty: cy };
        }
        return { style: fill.type === "radial" ? "radialGradient" : "linearGradient", colorArray: fill.colors, posArray: pos, focalPoint: 0, linearRGB: false, overflow: "extend", matrix: m };
    }
    function pen(s) {
        if (s === null || s.color === null || s === "none" || s.color === "none") return { style: "noStroke" };
        var t = s.style || "solid", o = { style: t, thickness: s.width || 1, color: s.color || "#000000" };
        if (t === "solid") { o.capType = s.cap || "round"; o.joinType = s.join || "round"; o.miterLimit = s.miter || 3; o.scaleType = "normal"; o.strokeHinting = false; }
        if (t === "dashed") { o.dash1 = (s.dash || [6, 6])[0]; o.dash2 = (s.dash || [6, 6])[1]; }
        return o;
    }
    function strokeSpec(s) { return s.stroke === undefined || s.stroke === null ? null : (typeof s.stroke === "string" ? { color: s.stroke, width: s.strokeWidth } : s.stroke); }

    /**
     * Object drawing keeps shapes apart; merge drawing melts them into the shape below.
     * setCustomStroke silently switches Animate to merge drawing while the property still
     * says "object", and setting the same value again does nothing: so switch it both ways.
     */
    function drawMode(objects) { fl.objectDrawingMode = !objects; fl.objectDrawingMode = objects; }

    /** Draw with the toolbar colours set for this shape only. */
    function withPaint(d, fn) {
        d.selectNone();
        var f = quiet(function () { return d.getCustomFill("toolbar"); }), s = quiet(function () { return d.getCustomStroke("toolbar"); });
        try { return fn(); }
        finally { d.selectNone(); if (f) quiet(function () { d.setCustomFill(f); }); if (s) quiet(function () { d.setCustomStroke(s); }); }
    }

    function trace(p, subs) {
        for (var i = 0; i < subs.length; i++) {
            var s = subs[i], pt = s.points, n = pt.length, m = s.closed ? n : n - 1;
            if (i) p.newContour();
            p.addPoint(pt[0].a[0], pt[0].a[1]);
            for (var k = 0; k < m; k++) {
                var u = pt[k], v = pt[(k + 1) % n];
                var straight = u.r[0] === u.a[0] && u.r[1] === u.a[1] && v.l[0] === v.a[0] && v.l[1] === v.a[1];
                if (straight) p.addPoint(v.a[0], v.a[1]);
                else p.addCubicCurve(u.a[0], u.a[1], u.r[0], u.r[1], v.l[0], v.l[1], v.a[0], v.a[1]);
            }
        }
    }

    /** Which way a path runs, in degrees: at its start, its end or the point nearest to x, y. */
    function heading(sub, where, x, y) {
        var pt = sub.points, n = pt.length, m = sub.closed ? n : n - 1, all = [], k, i, t, best = 0, far = Infinity;
        for (k = 0; k < m; k++) {
            var a = pt[k].a, b = pt[k].r, c = pt[(k + 1) % n].l, z = pt[(k + 1) % n].a;
            for (i = k ? 1 : 0; i <= 60; i++) { t = i / 60; all.push(each([0, 1], function (q) { return (1 - t) * (1 - t) * (1 - t) * a[q] + 3 * (1 - t) * (1 - t) * t * b[q] + 3 * (1 - t) * t * t * c[q] + t * t * t * z[q]; })); }
        }
        if (where === "end") best = all.length - 1;
        else if (where !== "start") for (i = 0; i < all.length; i++) { var g = Math.pow(all[i][0] - x, 2) + Math.pow(all[i][1] - y, 2); if (g < far) { far = g; best = i; } }
        var p = all[Math.max(0, best - 1)], q = all[Math.min(all.length - 1, best + 1)];
        return Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI;
    }

    function drawShape(d, tl, fr, s) {
        var before = {}, i, es = fr.elements, st = strokeSpec(s), noFill = s.fill === undefined || s.fill === null || s.fill === "none", noStroke = !st || st.color === "none";
        if (noFill && noStroke) { if (s.type === "line") { st = { color: "#000000", width: s.strokeWidth }; noStroke = false; } else M.fail("A shape needs a fill or a stroke."); }
        for (i = 0; i < es.length; i++) before[es[i].guid] = 1;
        d.setCustomFill(noFill ? solid("#000000") : (typeof s.fill === "string" ? solid(s.fill) : solid("#888888")));
        d.setCustomStroke(noStroke ? { style: "noStroke" } : pen(st));
        drawMode(!s.merge);
        var box = { left: s.x, top: s.y, right: s.x + s.width, bottom: s.y + s.height };
        if (s.type === "rectangle") { if (s.primitive) d.addNewPrimitiveRectangle(box, s.radius || 0, noFill, noStroke); else d.addNewRectangle(box, s.radius || 0, noFill, noStroke); }
        else if (s.type === "oval") { if (s.primitive) d.addNewPrimitiveOval(box, noFill, noStroke); else d.addNewOval(box, noFill, noStroke); }
        else { var p = fl.drawingLayer.newPath(); trace(p, s.subpaths); p.makeShape(noFill, noStroke); }
        var made = null;
        es = tl.layers[tl.currentLayer].frames[tl.currentFrame].elements;
        for (i = 0; i < es.length; i++) if (!before[es[i].guid]) made = es[i];
        if (!made && s.merge) for (i = 0; i < es.length; i++) if (es[i].elementType === "shape" && !es[i].isDrawingObject && !es[i].isGroup) made = es[i];
        if (!made) M.fail("Animate drew nothing for this " + s.type + ".");
        d.selectNone();
        made.selected = true;
        if (!noFill && typeof s.fill !== "string") d.setCustomFill(paint(s.fill, made));
        if (s.rotation) made.rotation = s.rotation;
        d.selectNone();
        return made;
    }

    function freshName(d, base) {
        if (!d.library.itemExists(base)) return base;
        for (var i = 2; ; i++) if (!d.library.itemExists(base + " " + i)) return base + " " + i;
    }

    /** Turn the selection into a library symbol and return the new instance. */
    function toSymbol(d, a) {
        if (d.library.itemExists(a.name)) M.fail('The library already has "' + a.name + '".', "Use another name, or place it with an_library.");
        var it = d.convertToSymbol(a.type || "movie clip", a.name, a.registration || "center");
        if (!it) M.fail("Animate did not make the symbol.");
        var e = d.selection[0];
        if (a.instanceName && e) e.name = a.instanceName;
        return e;
    }

    O.draw = function (a) {
        return edit(a, function (d, tl) {
            var li = targetLayer(tl, a.layer, a.newLayer), fi = frameIndex(tl.layers[li], a.frame), fr = go(d, tl, li, fi), rc = M.receipt(), made = [], i;
            withPaint(d, function () {
                each(a.shapes, function (s, n) {
                    M.attempt(rc, s.type + " " + (n + 1), function () { made.push(drawShape(d, tl, fr, s)); fr = tl.layers[li].frames[tl.currentFrame]; });
                });
            });
            if (made.length && (a.toSymbol || a.group)) M.attempt(rc, a.toSymbol ? "toSymbol" : "group", function () {
                var g = each(made, function (e) { return e.guid; }), es = fr.elements, sel = [];
                for (i = 0; i < es.length; i++) if (indexOf(g, es[i].guid) >= 0) sel.push(es[i]);
                d.selectNone(); d.selection = sel;
                if (a.toSymbol) made = [toSymbol(d, a.toSymbol)]; else { d.group(); made = [d.selection[0]]; }
            });
            d.selectNone();
            var w = where(tl, li, fi);
            rc.layer = w.layer; rc.frame = w.frame; if (w.keyframe) rc.keyframe = w.keyframe;
            rc.items = each(made, function (e) { var es = tl.layers[li].frames[fi].elements; for (var k = 0; k < es.length; k++) if (es[k].guid === e.guid) return describe(es[k], k + 1); return describe(e, null); });
            return rc;
        });
    };

    // ---- text ----

    var TEXT = { font: "face", size: "size", color: "fillColor", bold: "bold", italic: "italic", align: "alignment", lineSpacing: "lineSpacing", letterSpacing: "letterSpacing", indent: "indent", leftMargin: "leftMargin", rightMargin: "rightMargin", url: "url", position: "characterPosition" };

    function setText(d, e, p, rc) {
        var from = p.characters ? p.characters[0] : undefined, to = p.characters ? p.characters[1] : undefined;
        if (p.textType !== undefined) M.attempt(rc, "textType", function () { e.textType = p.textType; M.check(rc, "textType", p.textType, e.textType); });
        if (p.text !== undefined) M.attempt(rc, "text", function () { e.setTextString(p.text); M.check(rc, "text", p.text.replace(/\r\n?|\n/g, "\r"), e.getTextString().replace(/\r\n?|\n/g, "\r")); });
        for (var k in TEXT) if (p[k] !== undefined) (function (k) {
            M.attempt(rc, k, function () {
                if (k === "font" && !fl.isFontInstalled(p.font)) M.fail('The font "' + p.font + '" is not installed.', "Animate would use another font without a word.");
                if (from === undefined) e.setTextAttr(TEXT[k], p[k]); else e.setTextAttr(TEXT[k], p[k], from, to);
                var got = from === undefined ? e.getTextAttr(TEXT[k]) : e.getTextAttr(TEXT[k], from, to);
                M.check(rc, k, hex(p[k]), hex(got), typeof p[k] === "number" ? Math.abs(got - p[k]) < 0.06 : undefined);
            });
        })(k);
        if (p.textWidth !== undefined) M.attempt(rc, "textWidth", function () {
            d.selectNone(); e.selected = true;
            d.setTextRectangle({ left: e.left, top: e.top, right: e.left + p.textWidth, bottom: e.top + (p.textHeight || e.height) });
            d.selectNone();
        });
    }

    O.addText = function (a) {
        return edit(a, function (d, tl) {
            var li = targetLayer(tl, a.layer, a.newLayer), fi = frameIndex(tl.layers[li], a.frame), fr = go(d, tl, li, fi), rc = M.receipt(), had = {}, i, es = fr.elements, e = null;
            for (i = 0; i < es.length; i++) had[es[i].guid] = 1;
            d.addNewText({ left: a.x, top: a.y, right: a.x + (a.textWidth || 300), bottom: a.y + 40 }, a.text);
            es = tl.layers[li].frames[tl.currentFrame].elements;
            for (i = 0; i < es.length; i++) if (!had[es[i].guid]) e = es[i];
            if (!e) M.fail("Animate added no text.");
            var g = e.guid, p = {};
            for (var k in a) if (k !== "text" && k !== "newLayer") p[k] = a[k];
            setText(d, e, p, rc);
            if (a.name) M.attempt(rc, "name", function () { if (e.textType === "static") e.textType = "dynamic"; e.name = a.name; M.check(rc, "name", a.name, e.name); });
            // Alignment and size move the box: put its top left where it was asked for.
            var dx = a.x - e.left, dy = a.y - e.top;
            if (a.anchor === "center") dx = a.x - (e.left + e.width / 2);
            if (a.anchor === "right") dx = a.x - (e.left + e.width);
            if (dx || dy) { e.x += dx; e.y += dy; }
            rc.applied.push("text");
            M.check(rc, "text", a.text.replace(/\r\n?|\n/g, "\r"), e.getTextString().replace(/\r\n?|\n/g, "\r"));
            if (a.toSymbol) M.attempt(rc, "toSymbol", function () { d.selectNone(); e.selected = true; e = toSymbol(d, a.toSymbol); g = e.guid; });
            d.selectNone();
            es = tl.layers[li].frames[tl.currentFrame].elements;
            for (i = 0; i < es.length; i++) if (es[i].guid === g) rc.item = describe(es[i], i + 1);
            rc.layer = tl.layers[li].name;
            return rc;
        });
    };

    // ---- set ----

    function near(a, b, t) { return Math.abs(a - b) <= (t || 0.11); }

    /** Position, size, turn, colour: what a keyframe can hold. */
    function setLook(d, e, p, rc) {
        function put(k, fn) { return M.attempt(rc, k, fn); }
        if (p.width !== undefined) put("width", function () { e.width = p.width; M.check(rc, "width", p.width, r2(e.width), near(p.width, e.width, 0.6)); });
        if (p.height !== undefined) put("height", function () { e.height = p.height; M.check(rc, "height", p.height, r2(e.height), near(p.height, e.height, 0.6)); });
        if (p.scale !== undefined) put("scale", function () {
            var s = p.scale instanceof Array ? p.scale : [p.scale, p.scale], rot = isNaN(e.rotation) ? 0 : e.rotation;
            e.scaleX = s[0] / 100; e.scaleY = s[1] / 100;
            if (rot && p.rotation === undefined && !near(e.rotation, rot)) e.rotation = rot;
            M.check(rc, "scale", s, [r2(e.scaleX * 100), r2(e.scaleY * 100)], near(Math.abs(s[0]), Math.abs(e.scaleX * 100), 0.5) && near(Math.abs(s[1]), Math.abs(e.scaleY * 100), 0.5));
        });
        if (p.skew !== undefined) put("skew", function () { e.skewX = p.skew[0]; e.skewY = p.skew[1]; M.check(rc, "skew", p.skew, [r2(e.skewX), r2(e.skewY)], near(e.skewX, p.skew[0]) && near(e.skewY, p.skew[1])); });
        if (p.rotation !== undefined) put("rotation", function () {
            var want = ((p.rotation + 180) % 360 + 360) % 360 - 180;
            e.rotation = want;
            var diff = Math.abs(((e.rotation - want) % 360 + 540) % 360 - 180);
            M.check(rc, "rotation", p.rotation, r2(e.rotation), diff < 0.2);
        });
        if (p.pivot !== undefined) put("pivot", function () { e.setTransformationPoint({ x: p.pivot[0], y: p.pivot[1] }); });
        if (p.x !== undefined) put("x", function () { e.x = p.x; M.check(rc, "x", p.x, r2(e.x), near(p.x, e.x)); });
        if (p.y !== undefined) put("y", function () { e.y = p.y; M.check(rc, "y", p.y, r2(e.y), near(p.y, e.y)); });
        if (p.left !== undefined) put("left", function () { e.x += p.left - e.left; M.check(rc, "left", p.left, r2(e.left), near(p.left, e.left, 0.2)); });
        if (p.top !== undefined) put("top", function () { e.y += p.top - e.top; M.check(rc, "top", p.top, r2(e.top), near(p.top, e.top, 0.2)); });
        if (p.alpha !== undefined || p.tint !== undefined || p.brightness !== undefined) {
            if (!isSymbol(e)) rc.failed.push({ what: "alpha/tint/brightness", error: "Only symbol instances have a colour effect. Convert the item with an_item_op toSymbol, or use a colour with alpha (#rrggbbaa)." });
            else {
                if (p.alpha !== undefined) put("alpha", function () { e.colorMode = "advanced"; e.colorAlphaPercent = p.alpha; e.colorAlphaAmount = 0; M.check(rc, "alpha", p.alpha, e.colorAlphaPercent, near(p.alpha, e.colorAlphaPercent, 1)); });
                if (p.tint !== undefined || p.brightness !== undefined) put(p.tint !== undefined ? "tint" : "brightness", function () {
                    var pc = 100, add = [0, 0, 0];
                    if (p.tint) { var t = p.tint.amount === undefined ? 100 : p.tint.amount, c = p.tint.color; pc = 100 - t; add = [parseInt(c.substr(1, 2), 16), parseInt(c.substr(3, 2), 16), parseInt(c.substr(5, 2), 16)]; add = each(add, function (v) { return Math.round(v * t / 100); }); }
                    else if (p.brightness) { pc = 100 - Math.abs(p.brightness); if (p.brightness > 0) add = each(add, function () { return Math.round(255 * p.brightness / 100); }); }
                    e.colorMode = "advanced";
                    e.colorRedPercent = pc; e.colorGreenPercent = pc; e.colorBluePercent = pc;
                    e.colorRedAmount = add[0]; e.colorGreenAmount = add[1]; e.colorBlueAmount = add[2];
                    M.check(rc, "colour", [pc].concat(add), [e.colorRedPercent, e.colorRedAmount, e.colorGreenAmount, e.colorBlueAmount], near(pc, e.colorRedPercent, 1) && near(add[0], e.colorRedAmount, 1) && near(add[1], e.colorGreenAmount, 1) && near(add[2], e.colorBlueAmount, 1));
                });
            }
        }
        if (p.filters !== undefined) put("filters", function () {
            var canvas = isCanvas(d), list = each(p.filters, function (f) {
                if (!FILTERS[f.type]) M.fail('There is no "' + f.type + '" filter.', "One of " + keys(FILTERS).join(", ") + ".");
                // Everything is set: Animate fills gaps with whatever was used last.
                var o = { name: FILTERS[f.type] }, base = FILTER_BASE[f.type] || {}, k;
                for (k in base) o[k] = base[k];
                if (!canvas && f.type !== "adjustColor") { o.quality = "high"; if (f.type !== "blur") o.knockout = false; if (f.type === "glow" || f.type === "dropShadow") o.inner = false; if (f.type === "dropShadow") o.hideObject = false; }
                for (k in f) if (k !== "type" && k !== "blur" && !(canvas && /^(quality|knockout|inner|hideObject)$/.test(k))) o[k] = f[k];
                if (f.blur !== undefined) { o.blurX = f.blur; o.blurY = f.blur; }
                return o;
            });
            if (!isSymbol(e) && e.elementType !== "text") M.fail("Only symbol instances and text can have filters.", "Convert the item with an_item_op toSymbol.");
            d.selectNone(); e.selected = true;
            if (list.length) d.setFilters(list); else d.removeAllFilters();
            var got = d.getFilters() || [];
            d.selectNone();
            if (list.length && !got.length && e.symbolType === "graphic") M.fail("Animate puts no filters on a graphic symbol.", "Set symbolType: \"movie clip\" in the same call.");
            M.check(rc, "filters", each(list, function (f) { return f.name; }), each(got, function (f) { return f.name; }), got.length === list.length);
        });
    }
    function keys(o) { var l = []; for (var k in o) l.push(k); return l; }

    O.setItem = function (a) {
        return edit(a, function (d, tl) {
            var list = findItems(tl, a), rc = M.receipt(), p = a.set, multi = list.length > 1;
            if (!list.length) M.fail("There is nothing on that layer at that frame.");
            if (list[0].e.locked && p.locked === false) each(list, function (h) { h.e.locked = false; });
            select(d, tl, list);
            d.selectNone();
            each(list, function (h) {
                var sub = M.receipt(), e = again(tl, h);
                function put(k, fn) { return M.attempt(sub, k, fn); }
                if (p.swap !== undefined) put("swap", function () { var it = item(d, p.swap); e.libraryItem = it; M.check(sub, "swap", it.name, e.libraryItem.name); });
                if (p.symbolType !== undefined) put("symbolType", function () { e.symbolType = p.symbolType; M.check(sub, "symbolType", p.symbolType, e.symbolType); });
                if (e.elementType === "text") setText(d, e, p, sub);
                setLook(d, e, p, sub);
                if (p.name !== undefined) put("name", function () {
                    if (e.elementType === "text" && e.textType === "static") M.fail("Static text has no instance name.", 'Pass textType: "dynamic" too.');
                    e.name = p.name; M.check(sub, "name", p.name, e.name);
                    if (e.name !== p.name) M.fail("This item can't have an instance name.", "Only symbols and dynamic text can.");
                });
                if (p.blend !== undefined) put("blend", function () { e.blendMode = p.blend; M.check(sub, "blend", p.blend, e.blendMode); });
                if (p.visible !== undefined) put("visible", function () { e.visible = p.visible; M.check(sub, "visible", p.visible, e.visible); });
                if (p.cacheAsBitmap !== undefined) put("cacheAsBitmap", function () { e.cacheAsBitmap = p.cacheAsBitmap; M.check(sub, "cacheAsBitmap", p.cacheAsBitmap, e.cacheAsBitmap); });
                if (p.play !== undefined) put("play", function () {
                    if (e.symbolType !== "graphic") M.fail("Only graphic symbols have this setting.", 'Pass symbolType: "graphic" too.');
                    e.loop = LOOPS[p.play]; M.check(sub, "play", LOOPS[p.play], e.loop);
                });
                if (p.firstFrame !== undefined) put("firstFrame", function () { e.firstFrame = p.firstFrame - 1; M.check(sub, "firstFrame", p.firstFrame, e.firstFrame + 1); });
                if (p.lastFrame !== undefined) put("lastFrame", function () { e.lastFrame = p.lastFrame - 1; M.check(sub, "lastFrame", p.lastFrame, e.lastFrame + 1); });
                if (e.elementType !== "text" && (p.fill !== undefined || p.stroke !== undefined || p.strokeWidth !== undefined)) put("paint", function () {
                    if (e.elementType !== "shape" || e.isGroup) M.fail("Only drawings have a fill and stroke.", "Open the symbol: pass symbol: \"its library name\" and change what is inside.");
                    withPaint(d, function () {
                        e.selected = true;
                        if (p.fill !== undefined) d.setCustomFill(paint(p.fill, e));
                        if (p.stroke !== undefined || p.strokeWidth !== undefined) {
                            var s = strokeSpec(p) || {};
                            if (p.stroke === null || p.stroke === "none") s = { color: "none" };
                            else if (!s.color) s.color = colorOf(quiet(function () { return e.edges[0].stroke; })) || "#000000";
                            if (p.strokeWidth !== undefined) s.width = p.strokeWidth;
                            d.setCustomStroke(pen(s));
                        }
                    });
                });
                if (p.primitive !== undefined) put("primitive", function () { e.selected = true; for (var k in p.primitive) { if (e.isOvalObject) d.setOvalObjectProperty(k, p.primitive[k]); else d.setRectangleObjectProperty(k, p.primitive[k]); } d.selectNone(); });
                if (p.locked) put("locked", function () { e.locked = true; M.check(sub, "locked", true, e.locked); });
                each(["applied", "failed", "mismatches"], function (k) { each(sub[k], function (v) { rc[k].push(multi ? (typeof v === "string" ? h.guid.substr(0, 8).toLowerCase() + " " + v : (v.item = h.guid.substr(0, 8).toLowerCase(), v)) : v); }); });
            });
            if (multi && !rc.failed.length && !rc.mismatches.length) rc.applied = [keys(p).join(", ") + " on " + list.length + " items"];
            rc.items = each(list, function (h) { again(tl, h); return describe(h.e, h.n); }).slice(0, 40);
            return rc;
        });
    };

    var ARRANGE = { front: "front", back: "back", forward: "forward", backward: "backward" };
    var ALIGN = { left: "left", center: "horizontal center", right: "right", top: "top", middle: "vertical center", bottom: "bottom" };
    var SPREAD = { left: "left edge", center: "horizontal center", right: "right edge", top: "top edge", middle: "vertical center", bottom: "bottom edge" };

    /** What the items on a keyframe look like, to tell whether a command did anything. */
    function signature(es) {
        return each(es, function (e) {
            var m = e.matrix, v = 0;
            quiet(function () { if (e.elementType === "shape") v = e.vertices.length + "/" + e.edges.length + "/" + e.contours.length; });
            var b = boxOf(e);
            return [e.guid, what(e), r2(b.left), r2(b.top), r2(b.width), r2(b.height), v, m ? [r2(m.a), r2(m.b), r2(m.c), r2(m.d)].join() : ""].join(":");
        }).join("|");
    }

    /** The edge or middle of a box that align works on. */
    function edgeOf(b, to) {
        if (to === "center") return (b.left + b.right) / 2;
        if (to === "middle") return (b.top + b.bottom) / 2;
        return b[to];
    }

    // These leave things alone when there is nothing to do; all the others must change something.
    var MAY_KEEP = { align: 1, distribute: 1, space: 1, match: 1, smooth: 1, straighten: 1, optimize: 1, resetTransform: 1, front: 1, back: 1, forward: 1, backward: 1 };

    O.itemOp = function (a) {
        return edit(a, function (d, tl) {
            var list = findItems(tl, a), rc = M.receipt(), li, fi, op = a.op, n0;
            if (!list.length) M.fail("There is nothing on that layer at that frame.");
            select(d, tl, list);
            li = list[0].li; fi = list[0].fi;
            n0 = tl.layers[li].frames[fi].elements.length;
            var before = signature(tl.layers[li].frames[fi].elements);
            // Ungrouping leaves an empty shape behind until Animate tidies up.
            function empty(e) { return e.elementType === "shape" && !e.isGroup && !e.edges.length; }
            function count() { var n = 0; each(tl.layers[li].frames[fi].elements, function (e) { if (!empty(e)) n++; }); return n; }
            function sel() { var out = []; each(d.selection, function (e) { if (!empty(e)) out.push(describe(e, null)); }); return out; }
            if (op === "delete") {
                d.deleteSelection();
                each(list, function (h) { var es = tl.layers[h.li].frames[h.fi].elements; for (var i = 0; i < es.length; i++) if (es[i].guid === h.guid) M.fail("Item " + h.guid.substr(0, 8).toLowerCase() + " was not deleted."); });
            } else if (op === "duplicate") {
                d.duplicateSelection();
                if (count() <= n0 && list.length === 1) M.fail("Animate made no copy.");
                if (a.dx || a.dy) d.moveSelectionBy({ x: a.dx || 0, y: a.dy || 0 });
                rc.items = sel();
            } else if (op === "group") { d.group(); if (!d.selection.length || !d.selection[0].isGroup) M.fail("Animate made no group."); rc.items = sel(); }
            else if (op === "ungroup") { each(list, function (h) { if (!h.e.isGroup) M.fail("Item " + shortId(h.e) + " is a " + what(h.e) + ", not a group.", "breakApart splits symbols, text and drawings."); }); d.unGroup(); rc.items = sel(); }
            else if (op === "breakApart") { d.breakApart(); rc.items = sel(); }
            else if (op === "toSymbol") { if (!a.name) M.fail("Pass name."); toSymbol(d, a); rc.items = sel(); }
            else if (op === "toLayers") { var had = tl.layers.length; d.distributeToLayers(); if (tl.layers.length === had) M.fail("Animate made no layers."); uniqueNames(tl); rc.layers = each(tl.layers, function (L, i) { return layerLine(tl, i); }); }
            else if (ARRANGE[op]) { d.arrange(ARRANGE[op]); }
            else if (op === "align") { if (!ALIGN[a.to]) M.fail("Pass to: left, center, right, top, middle or bottom."); d.align(ALIGN[a.to], a.toStage !== false); rc.items = sel();
                if (a.toStage !== false) each(d.selection, function (e) {
                    var want = edgeOf({ left: 0, top: 0, right: d.width, bottom: d.height }, a.to), got = edgeOf({ left: e.left, top: e.top, right: e.left + e.width, bottom: e.top + e.height }, a.to);
                    if (list.length === 1) M.check(rc, a.to, r2(want), r2(got), Math.abs(want - got) < 0.6);
                });
            }
            else if (op === "distribute") { if (!SPREAD[a.to]) M.fail("Pass to: left, center, right, top, middle or bottom."); d.distribute(SPREAD[a.to], !!a.toStage); rc.items = sel(); }
            else if (op === "space") { d.space(a.to === "vertical" ? "vertical" : "horizontal", !!a.toStage); rc.items = sel(); }
            else if (op === "match") { d.match(a.to !== "height", a.to !== "width", !!a.toStage); rc.items = sel(); }
            else if (op === "flip") { d.scaleSelection(a.to === "vertical" ? 1 : -1, a.to === "vertical" ? -1 : 1, "center"); rc.items = sel(); }
            else if (op === "union" || op === "intersect" || op === "punch" || op === "crop") {
                if (op !== "union" && list.length < 2) M.fail(op + " needs two or more drawings.");
                each(list, function (h) { if (h.e.elementType !== "shape" || h.e.isGroup) M.fail(op + " works on drawings only."); });
                d[op](); rc.items = sel();
            }
            else if (op === "linesToFills") { d.convertLinesToFills(); rc.items = sel(); }
            else if (op === "smooth") { d.smoothSelection(); rc.items = sel(); }
            else if (op === "straighten") { d.straightenSelection(); rc.items = sel(); }
            else if (op === "optimize") { d.optimizeCurves(a.amount === undefined ? 50 : a.amount, true); rc.items = sel(); }
            else if (op === "trace") { if (list[0].e.instanceType !== "bitmap") M.fail("trace works on a bitmap."); d.traceBitmap(a.amount === undefined ? 50 : a.amount, a.minArea || 8, "normal", "normal"); rc.items = sel(); }
            else if (op === "toBitmap") { d.convertSelectionToBitmap(); rc.items = sel(); }
            else if (op === "resetTransform") { d.resetTransformation(); rc.items = sel(); }
            if (op !== "delete" && op !== "toLayers" && signature(tl.layers[li].frames[fi].elements) === before) {
                if (!MAY_KEEP[op]) M.fail("Animate changed nothing.", op === "ungroup" ? "Is it a group?" : (op === "breakApart" ? "Drawings cannot be broken apart further." : undefined));
                rc.unchanged = true;
            }
            rc.applied.push(op);
            rc.count = count();
            d.selectNone();
            return rc;
        });
    };

    // ---- tweens ----

    function setEase(f, ease, rc) {
        if (!ease) return;
        if (ease.points) M.attempt(rc, "ease", function () {
            f.hasCustomEase = true;
            f.setCustomEase("all", ease.points);
            var got = f.getCustomEase("all");
            M.check(rc, "ease", ease.points.length, got ? got.length : 0);
        });
        else M.attempt(rc, "ease", function () {
            quiet(function () { if (f.hasCustomEase) f.hasCustomEase = false; });
            f.tweenEasing = ease.amount;
            M.check(rc, "ease", ease.amount, f.tweenEasing);
        });
    }

    function setTurns(f, dir, times) {
        f.motionTweenRotate = dir;
        if (dir === "clockwise" || dir === "counter-clockwise") f.motionTweenRotateTimes = times;
    }

    O.tween = function (a) {
        return edit(a, function (d, tl) {
            var li = layerIndex(tl, a.layer), L = tl.layers[li], rc = M.receipt(), i = frameIndex(L, a.frame), last = a.to === undefined ? i : frameIndex(L, a.to), type = a.type;
            drawable(L);
            tl.currentLayer = li;
            tl.setSelectedLayers(li);
            i = L.frames[i].startFrame;
            while (i <= last && i < tl.layers[li].frameCount) {
                (function (i) {
                    var f = tl.layers[li].frames[i], tag = "frame " + (i + 1), next = i + f.duration;
                    if (type !== undefined) M.attempt(rc, tag + " " + type, function () {
                        if (type !== "none" && !f.elements.length) M.fail("The keyframe is empty.");
                        if ((type === "classic" || type === "shape") && next >= tl.layers[li].frameCount) M.fail("There is no keyframe after frame " + (i + 1) + ".", "A tween runs from one keyframe to the next. Add one with an_frames.");
                        if (type === "classic") { each(f.elements, function (e) { if (e.elementType !== "instance") M.fail("A classic tween needs a symbol; this keyframe holds a " + what(e) + ".", "Convert it with an_item_op toSymbol before making the second keyframe."); }); if (f.elements.length !== 1) M.fail("A classic tween needs exactly one item on the layer; there are " + f.elements.length + "."); }
                        if (type === "shape") each(f.elements, function (e) { if (e.elementType !== "shape") M.fail("A shape tween needs drawings; this keyframe holds a " + what(e) + ".", "Break it apart with an_item_op breakApart."); });
                        if (type === "motion") { tl.currentFrame = i; tl.setSelectedFrames(i, i + 1); tl.createMotionObject(); }
                        else if (type === "none" && f.tweenType === "motion object") { tl.setSelectedFrames(i, i + 1); tl.removeMotionObject(); }
                        else f.tweenType = type === "classic" ? "motion" : type;
                        f = tl.layers[li].frames[i];
                        M.check(rc, tag, type === "classic" ? "motion" : (type === "motion" ? "motion object" : type), f.tweenType);
                    });
                    if (f.tweenType === "none") return;
                    setEase(f, a.ease, rc);
                    if (a.turns !== undefined) M.attempt(rc, "turns", function () { setTurns(f, a.turns === 0 ? "none" : (a.turns > 0 ? "clockwise" : "counter-clockwise"), Math.abs(a.turns)); });
                    if (a.orient !== undefined) M.attempt(rc, "orient", function () { f.motionTweenOrientToPath = a.orient; M.check(rc, "orient", a.orient, f.motionTweenOrientToPath); });
                    if (a.snap !== undefined) M.attempt(rc, "snap", function () { f.motionTweenSnap = a.snap; });
                    if (a.blend !== undefined) M.attempt(rc, "blend", function () { f.shapeTweenBlend = a.blend; M.check(rc, "blend", a.blend, f.shapeTweenBlend); });
                })(i);
                i += Math.max(1, tl.layers[li].frames[i].duration);
            }
            if (a.toFrames) M.attempt(rc, "toFrames", function () {
                var f = tl.layers[li].frames[tl.layers[li].frames[(a.frame || 1) - 1].startFrame];
                if (f.tweenType === "motion object") f.convertToFrameByFrameAnimation();
                else {
                    var s = f.startFrame, e = s + f.duration;
                    tl.convertToKeyframes(s, e);
                    // Animate leaves a one-frame tween on each of them.
                    for (var k = s; k < e; k++) if (tl.layers[li].frames[k].tweenType === "motion") tl.layers[li].frames[k].tweenType = "none";
                    M.check(rc, "keyframes", e - s, spans(tl.layers[li], s, e - 1).length);
                }
            });
            rc.layer = tl.layers[li].name;
            keysOf(tl.layers[li], rc);
            return rc;
        });
    };

    /** Put a library item on the stage without Animate's own call, which overwrites the clipboard. */
    function place(d, tl, li, fi, it, x, y, blank) {
        go(d, tl, li, fi);
        var had = {}, i, e = null;
        function newest() { var es = tl.layers[li].frames[tl.currentFrame].elements, r = null; for (i = 0; i < es.length; i++) if (!had[es[i].guid]) r = es[i]; return r; }
        each(tl.layers[li].frames[tl.currentFrame].elements, function (o) { had[o.guid] = 1; });
        if (it.timeline) {
            var tmp = freshName(d, "__adobe_mcp");
            withPaint(d, function () {
                d.setCustomFill(solid("#000000"));
                drawMode(true);
                d.addNewRectangle({ left: 0, top: 0, right: 10, bottom: 10 }, 0, false, true);
                e = newest(); e.selected = true;
                d.convertToSymbol(it.symbolType, tmp, "top left");
                e = newest();
                e.libraryItem = it;
                d.library.deleteItem(tmp);
            });
            e = newest();
        } else if (it.itemType === "bitmap" && blank) {
            var folder = it.name, n = d.library.items.length;
            d.importFile(uri(blank), false, false, false);
            e = newest();
            if (e && e.libraryItem && e.libraryItem.name !== folder) { var t = e.libraryItem.name; e.libraryItem = it; if (d.library.items.length > n) d.library.deleteItem(t); e = newest(); }
        }
        if (!e || !e.libraryItem || e.libraryItem.name !== it.name) { d.library.addItemToDocument({ x: x, y: y }, it.name); e = newest(); }
        if (!e) M.fail('"' + it.name + '" could not be placed.');
        e.x = x; e.y = y;
        d.selectNone();
        return e;
    }

    O.place = function (a) {
        return edit(a, function (d, tl) {
            var it = item(d, a.item), rc = M.receipt(), li, fi;
            li = targetLayer(tl, a.layer, a.newLayer);
            fi = frameIndex(tl.layers[li], a.frame);
            var e = place(d, tl, li, fi, it, a.x === undefined ? d.width / 2 : a.x, a.y === undefined ? d.height / 2 : a.y, a.blank);
            rc.applied.push("placed");
            var h = { li: li, fi: tl.layers[li].frames[fi].startFrame, e: e, guid: e.guid };
            if (a.set) { var look = { x: e.x, y: e.y }; for (var k in a.set) look[k] = a.set[k]; setLook(d, e, look, rc); }
            if (a.name) { e.name = a.name; M.check(rc, "name", a.name, e.name); }
            again(tl, h);
            rc.layer = tl.layers[li].name;
            rc.item = describe(h.e, h.n);
            return rc;
        });
    };

    O.animate = function (a) {
        return edit(a, function (d, tl) {
            var rc = M.receipt(), old = timelineLength(tl), li, lead = null, ks = a.keys, i, first = ks[0].frame - 1, last = ks[ks.length - 1].frame - 1, e;
            function put(o, sub) { each(["failed", "mismatches"], function (k) { each(sub[k], function (v) { v.frame = o; rc[k].push(v); }); }); }
            if (a.from) {
                var it = item(d, a.from);
                tl.currentLayer = 0;
                tl.addNewLayer(a.layer || it.name.split("/").pop(), "normal", true);
                li = tl.currentLayer;
                lengthen(tl, li, first + 1);
                if (first) tl.insertBlankKeyframe(first);
                e = place(d, tl, li, first, it, ks[0].x === undefined ? d.width / 2 : ks[0].x, ks[0].y === undefined ? d.height / 2 : ks[0].y, a.blank);
                if (a.name) e.name = a.name;
            } else {
                var h = findItems(tl, { item: a.item, layer: a.layer, frame: a.frame === undefined ? Math.min(ks[0].frame, a.layer === undefined ? ks[0].frame : Math.max(1, tl.layers[layerIndex(tl, a.layer)].frameCount)) : a.frame })[0];
                if (!h) M.fail("There is nothing to animate on that layer at frame " + ks[0].frame + ".");
                li = h.li;
                var es = tl.layers[li].frames[h.fi].elements;
                if (es.length > 1) M.fail('Layer "' + tl.layers[li].name + '" holds ' + es.length + " items; a tween needs a layer of its own.", "Separate them with an_item_op toLayers, or pass from: a library symbol to put it on a new layer.");
                drawable(tl.layers[li]);
                if (!isSymbol(h.e)) {
                    select(d, tl, [h]);
                    var nm = freshName(d, a.symbolName || tl.layers[li].name);
                    toSymbol(d, { name: nm, type: "movie clip", registration: "center" });
                    rc.converted = 'The item is now the library symbol "' + nm + '": tweens need one.';
                }
            }
            d.selectNone();
            tl.currentLayer = li;
            tl.setSelectedLayers(li);
            if (!a.from && first < tl.layers[li].frameCount && !isKey(tl.layers[li], first) && tl.layers[li].frames[first].tweenType === "none") lead = tl.layers[li].frames[first].startFrame;
            lengthen(tl, li, last + 1);
            for (i = 0; i < ks.length; i++) if (!isKey(tl.layers[li], ks[i].frame - 1)) {
                tl.currentFrame = ks[i].frame - 1;
                tl.setSelectedFrames(ks[i].frame - 1, ks[i].frame);
                tl.insertKeyframe(ks[i].frame - 1);
                if (!isKey(tl.layers[li], ks[i].frame - 1)) M.fail("No keyframe was made at frame " + ks[i].frame + ".");
            }
            // Before its first keyframe the item looks as it does there, as in other animation apps.
            if (lead !== null && a.before !== false) {
                var s0 = {}, el0 = tl.layers[li].frames[lead].elements[0];
                for (var k0 in ks[0]) if (k0 !== "frame" && k0 !== "ease" && k0 !== "hold") s0[k0] = ks[0][k0];
                tl.currentFrame = lead;
                setLook(d, el0, s0, M.receipt());
                rc.before = "Frames " + (lead + 1) + "-" + first + " look like the first keyframe.";
            }
            // A value holds until a later key changes it.
            var state = {};
            if (a.path) { var pts = a.path[0].points, z = a.path[0].closed ? pts[0] : pts[pts.length - 1]; if (ks[0].x === undefined) { ks[0].x = pts[0].a[0]; ks[0].y = pts[0].a[1]; } if (ks[ks.length - 1].x === undefined) { ks[ks.length - 1].x = z.a[0]; ks[ks.length - 1].y = z.a[1]; } }
            for (i = 0; i < ks.length; i++) {
                for (var k in ks[i]) if (k !== "frame" && k !== "ease" && k !== "hold") state[k] = ks[i][k];
                var fr = tl.layers[li].frames[ks[i].frame - 1], sub = M.receipt();
                if (!fr.elements.length) { rc.failed.push({ what: "frame " + ks[i].frame, error: "The keyframe is empty." }); continue; }
                tl.currentFrame = ks[i].frame - 1;
                setLook(d, fr.elements[0], state, sub);
                put(ks[i].frame, sub);
                if (!sub.failed.length) rc.applied.push("frame " + ks[i].frame);
            }
            for (i = 0; i < ks.length - 1; i++) {
                var f = tl.layers[li].frames[ks[i].frame - 1], s2 = M.receipt(), hold = ks[i].hold || a.tween === false;
                f.tweenType = hold ? "none" : "motion";
                M.check(s2, "tween", hold ? "none" : "motion", f.tweenType);
                if (!hold) {
                    setEase(f, ks[i].ease || a.ease, s2);
                    var r0 = prior(ks, i, "rotation"), r1 = prior(ks, i + 1, "rotation"), turn = r1 - r0;
                    if (Math.abs(turn) > 180) M.attempt(s2, "turns", function () { setTurns(f, turn > 0 ? "clockwise" : "counter-clockwise", Math.floor(Math.abs(turn) / 360 + 1e-6)); });
                }
                put(ks[i].frame, s2);
            }
            if (a.path) M.attempt(rc, "path", function () {
                var target = tl.layers[li].name, mark = "__mcp" + new Date().getTime();
                tl.layers[li].name = mark;
                tl.currentLayer = li;
                tl.addNewLayer(target + "_path", "guide", true);
                var gi = tl.currentLayer;
                lengthen(tl, gi, last + 1);
                if (first) tl.insertBlankKeyframe(first);
                go(d, tl, gi, first);
                withPaint(d, function () { d.setCustomStroke({ style: "solid", thickness: 1, color: "#00aaff" }); drawMode(true); var p = fl.drawingLayer.newPath(); trace(p, a.path); p.makeShape(true, false); });
                li = layerIndex(tl, mark);
                tl.layers[li].layerType = "guided";
                tl.layers[li].parentLayer = tl.layers[gi];
                li = layerIndex(tl, mark);
                if (tl.layers[li].layerType !== "guided") tl.layers[li].layerType = "guided";
                M.check(rc, "guide", "guided", tl.layers[li].layerType);
                tl.layers[li].name = target;
                for (i = 0; i < ks.length - 1; i++) { var g = tl.layers[li].frames[ks[i].frame - 1]; quiet(function () { g.motionTweenSnap = true; }); if (a.orient) g.motionTweenOrientToPath = true; }
                // Between keyframes Animate turns the item along the path, on them it does not: turn those here, or it jumps.
                if (a.orient) each(ks, function (k, n) {
                    var e = tl.layers[li].frames[k.frame - 1].elements[0], s3 = M.receipt();
                    if (!e) return;
                    tl.currentFrame = k.frame - 1;
                    setLook(d, e, { rotation: heading(a.path[0], n === 0 ? "start" : (n === ks.length - 1 ? "end" : ""), e.x, e.y) + prior(ks, n, "rotation"), x: e.x, y: e.y }, s3);
                    put(k.frame, s3);
                });
            });
            if (a.extendOthers !== false) { var ext = extendOthers(tl, old, li); if (ext.length) rc.extended = ext; }
            // Another layer may be longer than this animation: keep the item on screen until the end.
            if (a.holdToEnd !== false && tl.layers[li].frameCount < timelineLength(tl) && last + 1 >= tl.layers[li].frameCount) lengthen(tl, li, timelineLength(tl));
            var other = [], want = {};
            each(ks, function (k) { want[k.frame - 1] = 1; });
            for (i = first + 1; i < last; i++) if (isKey(tl.layers[li], i) && !want[i]) other.push(i + 1);
            if (other.length) { rc.otherKeyframes = other; rc.note = "The layer has more keyframes between yours: they keep their own values."; }
            tl.currentFrame = first;
            rc.layer = tl.layers[li].name;
            rc.keyframes = each(ks, function (k) { var el = tl.layers[li].frames[k.frame - 1].elements[0], o = el ? describe(el, 1) : {}; return { frame: k.frame, id: o.id, x: o.x, y: o.y, scale: o.scale, rotation: o.rotation, alpha: o.alpha, ease: easeOf(tl.layers[li].frames[k.frame - 1]) || undefined }; });
            return rc;
        });
    };
    function prior(ks, i, k) { for (; i >= 0; i--) if (ks[i][k] !== undefined) return ks[i][k]; return 0; }

    // ---- library ----

    function itemLine(it, full) {
        var o = { name: it.name, type: it.itemType }, t = it.itemType;
        if (it.timeline) { o.frames = timelineLength(it.timeline); o.layers = it.timeline.layers.length; }
        if (t === "bitmap") { o.width = quiet(function () { return it.hPixels; }); o.height = quiet(function () { return it.vPixels; }); }
        if (quiet(function () { return it.linkageExportForAS; }, false)) o.linkage = quiet(function () { return it.linkageClassName; });
        if (full) {
            if (t === "bitmap" || t === "sound") {
                o.source = quiet(function () { return it.sourceFilePath; }) || undefined;
                o.compression = quiet(function () { return it.compressionType; });
            }
            if (t === "bitmap") o.smoothing = quiet(function () { return it.allowSmoothing; });
            if (t === "sound") { o.bitRate = quiet(function () { return it.bitRate; }); o.sampleRate = quiet(function () { return it.sampleRate; }); }
            if (it.timeline) { var g = quiet(function () { return it.scalingGrid ? it.scalingGridRect : null; }, null); if (g) o.nineSlice = g; o.source = quiet(function () { return it.sourceFilePath; }) || undefined; }
        }
        return o;
    }

    function unusedNames(d) { return each(quiet(function () { return d.library.unusedItems; }, []) || [], function (i) { return i.name; }); }

    O.library = function (a) {
        var d = getDoc(), lib = d.library, rc = M.receipt(), i, out = [], op = a.op, names = a.items ? each(a.items, function (n) { return item(d, n).name; }) : [];
        if (op === "list" || op === "unused") {
            var un = op === "unused" ? unusedNames(d) : null, skip = a.offset || 0, seen = 0, limit = a.limit || 150;
            for (i = 0; i < lib.items.length; i++) {
                var it = lib.items[i];
                if (un && (indexOf(un, it.name) < 0 || it.itemType === "folder")) continue;
                if (a.type && it.itemType !== a.type) continue;
                if (a.find && it.name.toLowerCase().indexOf(a.find.toLowerCase()) < 0) continue;
                if (names.length && indexOf(names, it.name) < 0) continue;
                if (seen++ < skip || out.length >= limit) continue;
                out.push(itemLine(it, names.length > 0));
            }
            var r = { items: out, total: seen };
            if (seen > skip + limit) r.nextOffset = skip + limit;
            return r;
        }
        if (op === "newFolder") { if (!lib.itemExists(a.folder)) lib.newFolder(a.folder); if (!lib.itemExists(a.folder)) M.fail("Animate did not make the folder."); rc.applied.push("folder"); return rc; }
        if (op === "newSymbol") {
            if (!a.name) M.fail("Pass name.");
            if (lib.itemExists(a.name)) M.fail('The library already has "' + a.name + '".');
            lib.addNewItem(a.symbolType || "movie clip", a.name);
            rc.applied.push("symbol");
            rc.items = [itemLine(item(d, a.name))];
            return rc;
        }
        if (!names.length) M.fail("Pass items.");
        if (op === "rename") {
            var base = a.name.split("/").pop(), folder = names[0].indexOf("/") < 0 ? "" : names[0].substr(0, names[0].lastIndexOf("/") + 1);
            if (lib.itemExists(folder + base)) M.fail('The library already has "' + folder + base + '".');
            lib.selectItem(names[0]);
            lib.renameItem(base);
            M.check(rc, "name", folder + base, lib.itemExists(folder + base) ? folder + base : names[0]);
            rc.applied.push("renamed");
            names = [folder + base];
        } else if (op === "duplicate") {
            var had = {};
            for (i = 0; i < lib.items.length; i++) had[lib.items[i].name] = 1;
            lib.duplicateItem(names[0]);
            var copy = null;
            for (i = 0; i < lib.items.length; i++) if (!had[lib.items[i].name]) copy = lib.items[i].name;
            if (!copy) M.fail("Animate made no copy.");
            if (a.name) { lib.selectItem(copy); lib.renameItem(a.name); copy = copy.indexOf("/") < 0 ? a.name : copy.substr(0, copy.lastIndexOf("/") + 1) + a.name; }
            M.check(rc, "copy", true, lib.itemExists(copy));
            rc.applied.push("duplicated");
            names = [copy];
        } else if (op === "delete") {
            var free = unusedNames(d), used = [];
            each(names, function (n) { if (indexOf(free, n) < 0 && item(d, n).itemType !== "folder") used.push(n); });
            var holds = [];
            each(names, function (n) { if (item(d, n).itemType === "folder") for (i = 0; i < lib.items.length; i++) if (lib.items[i].name.indexOf(n + "/") === 0 && indexOf(names, lib.items[i].name) < 0) holds.push(lib.items[i].name); });
            if ((used.length || holds.length) && !a.evenIfUsed) M.fail((used.length ? "Still used in the document: " + used.join(", ") + ". " : "") + (holds.length ? "The folder still holds " + holds.join(", ") + "." : ""), "Deleting removes them from the stage too. Pass evenIfUsed: true to do it.");
            each(names, function (n) { M.attempt(rc, "deleted " + n, function () { if (lib.itemExists(n)) lib.deleteItem(n); if (lib.itemExists(n)) M.fail("It is still there."); }); });
            return rc;
        } else if (op === "move") {
            if (a.folder && !lib.itemExists(a.folder)) lib.newFolder(a.folder);
            names = each(names, function (n) { var to = (a.folder ? a.folder + "/" : "") + n.split("/").pop(); M.attempt(rc, "moved " + n, function () { if (to === n) return; if (lib.itemExists(to)) M.fail('"' + to + '" exists already.'); lib.moveToFolder(a.folder || "", n, false); if (!lib.itemExists(to)) M.fail("It was not moved."); }); return lib.itemExists(to) ? to : n; });
        } else if (op === "update") {
            each(names, function (n) { M.attempt(rc, "updated " + n, function () { if (lib.updateItem(n) === false) M.fail("Animate could not update it from its source file."); }); });
        } else if (op === "exportFile") {
            var x = item(d, names[0]);
            if (!x.exportToFile) M.fail("Only bitmaps and sounds can be saved to a file.");
            if (x.itemType === "bitmap") x.exportToFile(uri(a.path), a.quality || 100); else x.exportToFile(uri(a.path));
            if (!FLfile.exists(uri(a.path))) M.fail("Animate did not write " + a.path + ".", x.itemType === "sound" ? "Imported sounds are written as .wav or .mp3, as they were imported." : undefined);
            rc.applied.push("exported"); rc.path = a.path; rc.bytes = FLfile.getSize(uri(a.path));
        } else if (op === "set") {
            each(names, function (n) {
                var it = item(d, n), s = a.set || {};
                for (var k in s) (function (k) {
                    M.attempt(rc, (names.length > 1 ? n + " " : "") + k, function () {
                        if (k === "linkage") { it.linkageExportForAS = !!s.linkage; if (s.linkage) { it.linkageExportInFirstFrame = true; it.linkageClassName = s.linkage; M.check(rc, k, s.linkage, it.linkageClassName); } return; }
                        if (k === "nineSlice") { it.scalingGrid = !!s.nineSlice; if (s.nineSlice) it.scalingGridRect = s.nineSlice; return; }
                        var map = { smoothing: "allowSmoothing", compression: "compressionType", baseClass: "linkageBaseClass" }, p = map[k] || k;
                        it[p] = s[k];
                        M.check(rc, k, s[k], it[p], String(it[p]) === String(s[k]));
                    });
                })(k);
            });
        }
        rc.items = each(names, function (n) { return itemLine(item(d, n), true); });
        return rc;
    };

    /** Import files. A name the library has already would make Animate ask, so it is handled here. */
    O.importFiles = function (a) {
        return edit(a, function (d, tl) {
            var rc = M.receipt(), lib = d.library, got = [], i, li = null, old = timelineLength(tl);
            var onStage = a.toStage || a.frames;
            if (onStage) {
                if (a.newLayer) { tl.currentLayer = 0; tl.addNewLayer(a.newLayer, "normal", true); li = tl.currentLayer; lengthen(tl, li, a.frames ? 1 : old); }
                else li = targetLayer(tl, a.layer);
            }
            var at = (a.frame || 1) - 1;
            each(a.files, function (f, n) {
                M.attempt(rc, f, function () {
                    if (!FLfile.exists(uri(f))) M.fail("The file does not exist.");
                    var had = {}, name = f.replace(/\\/g, "/").split("/").pop(), aside = null, k;
                    for (k = 0; k < lib.items.length; k++) had[lib.items[k].name] = 1;
                    if (lib.itemExists(name)) {
                        if (a.reuse) { got.push(name); return; }
                        aside = freshName(d, "__adobe_mcp " + name);
                        lib.selectItem(name); lib.renameItem(aside);
                    }
                    var fresh = [];
                    try {
                        d.importFile(uri(f), true, false, false);
                        for (k = 0; k < lib.items.length; k++) if (!had[lib.items[k].name] && lib.items[k].name !== aside && lib.items[k].itemType !== "folder") fresh.push(lib.items[k].name);
                        if (aside && indexOf(fresh, name) < 0 && lib.itemExists(name)) fresh.push(name);
                        if (aside && lib.itemExists(name)) {
                            var dot = name.lastIndexOf("."), nn = freshName(d, (dot > 0 ? name.substr(0, dot) : name) + " copy" + (dot > 0 ? name.substr(dot) : ""));
                            lib.selectItem(name); lib.renameItem(nn);
                            for (k = 0; k < fresh.length; k++) if (fresh[k] === name) fresh[k] = nn;
                        }
                    } finally { if (aside && lib.itemExists(aside)) { lib.selectItem(aside); lib.renameItem(name); } }
                    if (!fresh.length) M.fail("Animate imported nothing from it.", "Animate reads png, jpg, gif, bmp, svg, ai, psd, wav, mp3, aif and swf.");
                    // The item that stands for the file: a symbol made from it, or the media itself.
                    var main = fresh[0];
                    for (k = 0; k < fresh.length; k++) if (fresh[k].split("/").pop().indexOf(name.replace(/\.\w+$/, "")) === 0 && fresh[k].indexOf("/") < 0) { main = fresh[k]; break; }
                    if (a.folder) { if (!lib.itemExists(a.folder)) lib.newFolder(a.folder); lib.moveToFolder(a.folder, main, false); main = a.folder + "/" + main.split("/").pop(); }
                    got.push(main);
                });
            });
            rc.items = each(got, function (n) { return itemLine(item(d, n), true); });
            if (onStage && got.length) {
                var hold = a.frames || 0, placed = [];
                each(got, function (n, q) {
                    var it = item(d, n);
                    if (it.itemType === "sound" || it.itemType === "folder") return;
                    M.attempt(rc, "placed " + n, function () {
                        var f0 = hold ? at + q * hold : at;
                        if (hold) { lengthen(tl, li, f0 + hold); if (q && !isKey(tl.layers[li], f0)) tl.insertBlankKeyframe(f0); else if (isKey(tl.layers[li], f0) && f0) tl.convertToBlankKeyframes(f0, f0 + 1); else if (f0) tl.insertBlankKeyframe(f0); }
                        frameIndex(tl.layers[li], f0 + 1);
                        var e = place(d, tl, li, f0, it, 0, 0, a.blank);
                        if (a.x !== undefined) e.x += a.x - e.left; else e.x += (d.width - e.width) / 2 - e.left;
                        if (a.y !== undefined) e.y += a.y - e.top; else e.y += (d.height - e.height) / 2 - e.top;
                        placed.push({ layer: tl.layers[li].name, frame: f0 + 1, id: shortId(e), box: [r2(e.left), r2(e.top), r2(e.width), r2(e.height)] });
                    });
                });
                rc.placed = placed.slice(0, 20);
                if (hold) { var ext = extendOthers(tl, old, li); if (ext.length) rc.extended = ext; rc.frames = timelineLength(tl); }
            }
            return rc;
        });
    };

    // ---- code, sound, camera ----

    function eachTimeline(d, fn) {
        var i;
        for (i = 0; i < d.timelines.length; i++) fn(d.timelines[i], { scene: d.timelines[i].name });
        for (i = 0; i < d.library.items.length; i++) if (d.library.items[i].timeline) fn(d.library.items[i].timeline, { symbol: d.library.items[i].name });
    }

    O.script = function (a) {
        if (a.op === "list") {
            var d0 = getDoc(), out = [];
            eachTimeline(d0, function (tl, w) {
                for (var li = 0; li < tl.layers.length; li++) {
                    var L = tl.layers[li];
                    for (var i = 0; i < L.frameCount; i += Math.max(1, L.frames[i].duration)) {
                        var c = quiet(function () { return L.frames[i].actionScript; });
                        if (c && out.length < 100) { var o = { layer: L.name, frame: i + 1, code: a.full || c.length < 400 ? c : c.substr(0, 397) + "..." }; for (var k in w) o[k] = w[k]; out.push(o); }
                    }
                }
            });
            return { language: isCanvas(d0) ? "JavaScript (CreateJS)" : "ActionScript 3.0", scripts: out };
        }
        return edit(a, function (d, tl) {
            var rc = M.receipt(), old = timelineLength(tl), fi = (a.frame || 1) - 1, li = -1, i, name = a.layer === undefined ? "Actions" : a.layer;
            if (typeof name === "number") li = layerIndex(tl, name); else for (i = 0; i < tl.layers.length; i++) if (tl.layers[i].name === name) { li = i; break; }
            if (li < 0) {
                if (name !== "Actions") layerIndex(tl, name); // says which layers there are
                tl.currentLayer = 0;
                tl.addNewLayer("Actions", "normal", true);
                li = tl.currentLayer;
                lengthen(tl, li, old);
                rc.newLayer = "Actions";
            }
            if (tl.layers[li].layerType === "folder" || tl.layers[li].layerType === "camera") M.fail("Code goes on a normal layer.");
            lengthen(tl, li, fi + 1);
            tl.currentLayer = li;
            tl.setSelectedLayers(li);
            if (!isKey(tl.layers[li], fi)) { tl.currentFrame = fi; if (tl.layers[li].frames[fi].elements.length) tl.insertKeyframe(fi); else tl.insertBlankKeyframe(fi); if (a.code) tl.layers[li].frames[fi].actionScript = ""; }
            var f = tl.layers[li].frames[fi];
            f.actionScript = a.append && f.actionScript ? f.actionScript + "\n" + a.code : a.code;
            rc.applied.push("code");
            var norm = function (s) { return String(s).replace(/\r\n?/g, "\n").replace(/\s+$/, ""); };
            M.check(rc, "code", true, a.append ? norm(f.actionScript).indexOf(norm(a.code)) >= 0 : norm(f.actionScript) === norm(a.code));
            if (isCanvas(d) && /(^|[^.\w$])(stop|play|gotoAndStop|gotoAndPlay)\s*\(/.test(a.code)) rc.warning = 'In a Canvas document these are methods of the timeline: write this.stop(), this.gotoAndPlay("label").';
            rc.layer = tl.layers[li].name; rc.frame = fi + 1;
            return rc;
        });
    };

    O.sound = function (a) {
        return edit(a, function (d, tl) {
            var rc = M.receipt(), old = timelineLength(tl), fi = (a.frame || 1) - 1, li;
            if (a.item) { var it = item(d, a.item); if (it.itemType !== "sound") M.fail('"' + it.name + '" is a ' + it.itemType + ", not a sound."); }
            if (a.layer === undefined) {
                if (!a.item) M.fail("Pass layer.");
                tl.currentLayer = 0;
                tl.addNewLayer(it.name.split("/").pop().replace(/\.\w+$/, ""), "normal", true);
                li = tl.currentLayer;
                lengthen(tl, li, Math.max(old, fi + 1));
            } else { li = layerIndex(tl, a.layer); lengthen(tl, li, fi + 1); }
            tl.currentLayer = li;
            tl.setSelectedLayers(li);
            if (!isKey(tl.layers[li], fi)) { if (a.op === "remove") M.fail("Frame " + (fi + 1) + " is not a keyframe."); tl.currentFrame = fi; if (tl.layers[li].frames[fi].elements.length) tl.insertKeyframe(fi); else tl.insertBlankKeyframe(fi); }
            var f = tl.layers[li].frames[fi];
            if (a.op === "remove") { f.soundLibraryItem = null; M.check(rc, "sound", "", f.soundName || ""); rc.applied.push("removed"); return rc; }
            if (a.item) M.attempt(rc, "item", function () { f.soundLibraryItem = it; M.check(rc, "item", it.name.split("/").pop(), String(f.soundName).split("/").pop()); });
            if (a.sync) M.attempt(rc, "sync", function () { f.soundSync = a.sync; M.check(rc, "sync", a.sync, f.soundSync); });
            if (a.loops !== undefined) M.attempt(rc, "loops", function () { if (a.loops === 0) f.soundLoopMode = "loop"; else { f.soundLoopMode = "repeat"; f.soundLoop = a.loops; M.check(rc, "loops", a.loops, f.soundLoop); } });
            if (a.effect) M.attempt(rc, "effect", function () { f.soundEffect = a.effect; M.check(rc, "effect", a.effect, f.soundEffect); });
            if (a.sync === "stream" && a.length) { lengthen(tl, li, fi + a.length); var ext = extendOthers(tl, old, li); if (ext.length) rc.extended = ext; }
            rc.layer = tl.layers[li].name; rc.frame = fi + 1;
            return rc;
        });
    };

    /** Sounds on the main timeline, saved as files, for mixing them into a video. */
    O.soundFiles = function (a) {
        var d = getDoc(), tl = readTimeline(d, a), out = [], seen = {};
        each(tl.layers, function (L) {
            if (L.layerType === "folder") return;
            for (var i = 0; i < L.frameCount; i += Math.max(1, L.frames[i].duration)) {
                var f = L.frames[i], it = quiet(function () { return f.soundLibraryItem; });
                if (!it || quiet(function () { return f.soundSync; }) === "stop") continue;
                if (!seen[it.name]) {
                    var p = a.dir + "/snd" + out.length + (/\.mp3$/i.test(it.name) ? ".mp3" : ".wav");
                    quiet(function () { it.exportToFile(uri(p)); });
                    if (!FLfile.exists(uri(p))) { p = null; var src = quiet(function () { return it.sourceFilePath; }); if (src && FLfile.exists(src)) p = FLfile.uriToPlatformPath(src); }
                    seen[it.name] = p || "-";
                }
                out.push({ item: it.name, file: seen[it.name] === "-" ? null : seen[it.name], frame: i + 1, length: f.duration, sync: quiet(function () { return f.soundSync; }), loops: quiet(function () { return f.soundLoopMode === "loop" ? 0 : f.soundLoop; }, 1) });
            }
        });
        return out;
    };

    function cameraLayer(tl) { for (var i = 0; i < tl.layers.length; i++) if (tl.layers[i].layerType === "camera") return i; return -1; }

    O.camera = function (a) {
        return edit(a, function (d, tl) {
            var rc = M.receipt(), c = tl.camera, ci, old = timelineLength(tl), i, state = {};
            function read(i) {
                var o = { frame: i + 1, zoom: r2(c.getZoom(i)), rotation: r2(c.getRotation(i)) }, L = tl.layers[ci];
                if (isKey(L, i) && L.frames[i].tweenType !== "none") { o.tween = true; var e = easeOf(L.frames[i]); if (e) o.ease = e; }
                return o;
            }
            if (a.op === "off") { if (c.cameraEnabled) c.cameraEnabled = false; M.check(rc, "camera", false, c.cameraEnabled); rc.applied.push("off"); return rc; }
            if (a.op === "get") {
                if (!c.cameraEnabled) return { enabled: false };
                ci = cameraLayer(tl);
                var out = [], L0 = tl.layers[ci];
                for (i = 0; i < L0.frameCount; i += Math.max(1, L0.frames[i].duration)) out.push(read(i));
                return { enabled: true, layer: L0.name, keyframes: out };
            }
            if (!tl.advancedLayersEnabled) tl.advancedLayersEnabled = true;
            if (!c.cameraEnabled) c.cameraEnabled = true;
            ci = cameraLayer(tl);
            if (ci < 0) M.fail("Animate made no camera.", isCanvas(d) ? undefined : "The camera needs an ActionScript 3.0 or Canvas document with advanced layers on.");
            var ks = a.keys;
            lengthen(tl, ci, ks[ks.length - 1].frame);
            for (i = 0; i < ks.length; i++) {
                (function (k) {
                    var f = k.frame - 1, sub = M.receipt();
                    tl.currentLayer = ci;
                    tl.setSelectedLayers(ci);
                    if (!isKey(tl.layers[ci], f)) { tl.currentFrame = f; tl.setSelectedFrames(f, f + 1); tl.insertKeyframe(f); }
                    for (var p in k) if (p !== "frame" && p !== "ease") state[p] = k[p];
                    M.attempt(sub, "view", function () {
                        c.resetPosition(f); c.resetRotation(f); c.resetZoom(f);
                        if (state.zoom !== undefined) { c.setZoom(f, state.zoom); M.check(sub, "zoom", state.zoom, r2(c.getZoom(f)), near(state.zoom, c.getZoom(f), 0.5)); }
                        if (state.rotation !== undefined) { c.setRotation(f, state.rotation); M.check(sub, "rotation", state.rotation, r2(c.getRotation(f)), near(state.rotation, c.getRotation(f), 0.2)); }
                        c.resetPosition(f);
                        // Animate moves the picture, not the camera: centre on a point by moving that point to the middle.
                        var b = c.getPosition(f), x = state.center ? d.width / 2 - state.center[0] : 0, y = state.center ? d.height / 2 - state.center[1] : 0;
                        if (x || y) { c.setPosition(f, x, y); var g = c.getPosition(f); M.check(sub, "position", [x, y], [r2(g.x - b.x), r2(g.y - b.y)], near(g.x - b.x, x, 0.6) && near(g.y - b.y, y, 0.6)); }
                    });
                    if (k.tint) M.attempt(sub, "tint", function () { c.tintEnabled = true; var h = k.tint.color; c.setTint(f, k.tint.amount === undefined ? 50 : k.tint.amount, parseInt(h.substr(1, 2), 16), parseInt(h.substr(3, 2), 16), parseInt(h.substr(5, 2), 16)); });
                    if (k.adjust) M.attempt(sub, "adjust", function () { c.colorFilterEnabled = true; c.setColorFilter(f, k.adjust.brightness || 0, k.adjust.contrast || 0, k.adjust.saturation || 0, k.adjust.hue || 0); });
                    if (!sub.failed.length) rc.applied.push("frame " + k.frame);
                    each(["failed", "mismatches"], function (q) { each(sub[q], function (v) { v.frame = k.frame; rc[q].push(v); }); });
                })(ks[i]);
            }
            for (i = 0; i < ks.length - 1; i++) { var fr = tl.layers[ci].frames[ks[i].frame - 1]; fr.tweenType = ks[i].hold ? "none" : "motion"; if (!ks[i].hold) setEase(fr, ks[i].ease || a.ease, rc); }
            var ext = extendOthers(tl, old, ci);
            if (ext.length) rc.extended = ext;
            if (tl.layers[ci].frameCount < timelineLength(tl)) lengthen(tl, ci, timelineLength(tl));
            rc.keyframes = each(ks, function (k) { return read(k.frame - 1); });
            return rc;
        });
    };

    // ---- output ----

    /**
     * Pictures of single frames. Animate draws editing marks (the centre of a symbol made from
     * text) into a PNG unless the layers are locked; locking also shows masks as they publish.
     */
    /** Animate's picture export leaves out filters and blending of items that are not inside a symbol. */
    function needsNesting(tl) {
        for (var i = 0; i < tl.layers.length; i++) {
            var L = tl.layers[i];
            if (L.layerType === "folder" || L.layerType === "guide" || L.layerType === "camera" || !L.visible) continue;
            for (var f = 0; f < L.frameCount; f += L.frames[f].duration) {
                var es = L.frames[f].elements;
                for (var k = 0; k < es.length; k++) {
                    if (quiet(function () { return es[k].filters && es[k].filters.length > 0; }, false)) return true;
                    if (quiet(function () { return es[k].blendMode && es[k].blendMode !== "normal"; }, false)) return true;
                }
            }
        }
        return false;
    }

    /** In a temporary copy: the whole timeline as one graphic symbol on the stage. Only a camera stays outside. */
    function nestAll(d, tl) {
        var n = timelineLength(tl), first = 0, i;
        for (i = 0; i < tl.layers.length; i++) if (tl.layers[i].layerType === "camera") first = i + 1;
        var name = freshName(d, "__adobe_mcp_all");
        tl.copyLayers(first, tl.layers.length - 1);
        d.library.addNewItem("graphic", name);
        var it = symbol(d, name), was = it.timeline.layers.length;
        it.timeline.pasteLayers(0);
        if (it.timeline.layers.length > was) it.timeline.deleteLayer(it.timeline.layers.length - 1);
        show(d, tl, it, first, n, 0, 0);
        return n;
    }

    /** Put one symbol alone on the timeline, playing through. */
    function show(d, tl, it, first, n, x, y) {
        tl.currentFrame = 0;
        tl.currentLayer = tl.layers.length - 1;
        tl.addNewLayer("__adobe_mcp_view", "normal", false);
        var li = layerIndex(tl, "__adobe_mcp_view"), i;
        // Animate keeps a camera layer even when its camera is off.
        for (i = tl.layers.length - 1; i >= first; i--) if (i !== li && tl.layers[i].layerType !== "camera") { tl.deleteLayer(i); if (i < li) li--; }
        lengthen(tl, li, n);
        var e = place(d, tl, li, 0, it, x, y);
        e.symbolType = "graphic"; e.loop = "loop"; e.firstFrame = 0;
        return e;
    }

    function shoot(d, tl, a, n) {
        var locks = [], i, was = tl.currentFrame;
        // Locked, because Animate draws the centre mark of some symbols otherwise.
        for (i = 0; i < tl.layers.length; i++) { locks.push(tl.layers[i].locked); if (!locks[i] && tl.layers[i].layerType !== "folder") quiet(function () { tl.layers[i].locked = true; }); }
        try {
            d.selectNone();
            if (a.all) d.exportPNG(uri(a.all), true, false);
            else each(a.frames, function (f, q) {
                tl.currentFrame = f - 1;
                d.exportPNG(uri(a.files[q]), true, true);
                if (!FLfile.exists(uri(a.files[q]))) M.fail("Animate wrote no picture of frame " + f + ".");
            });
        } finally {
            for (i = 0; i < tl.layers.length; i++) if (!locks[i] && tl.layers[i].layerType !== "folder") quiet(function () { tl.layers[i].locked = false; });
            tl.currentFrame = was;
        }
    }

    O.frameImages = function (a) {
        var it = a.symbol ? symbol(getDoc(), a.symbol) : null;
        return edit({ scene: it ? undefined : a.scene }, function (d, tl) {
            var src = it ? it.timeline : tl, n = timelineLength(src), out = { timeline: src.name, frames: n, fps: d.frameRate, background: hex(quiet(function () { return d.backgroundColor; })), width: d.width, height: d.height, scenes: d.timelines.length };
            each(a.frames || [], function (f) { if (f > n) M.fail("The timeline ends at frame " + n + "."); });
            if (!it && !needsNesting(tl)) { shoot(d, tl, a, n); return out; }
            if (!a.copy) M.fail("A temporary file is needed to draw this.");
            var scene = quiet(function () { return d.currentTimeline; }, 0), copy = uri(a.copy);
            if (!d.saveAsCopy(copy, false) || !FLfile.exists(copy)) M.fail("Animate could not write a temporary copy to draw from.");
            written(copy);
            // Opening fails now and then, and Animate can then hand back the document in front: never touch that one.
            var t = null, tries = 0, isCopy = function (x) { return !!x && x.id !== d.id && x.pathURI !== d.pathURI && String(x.name).indexOf("copy-") === 0; };
            while (tries++ < 3 && !isCopy(t)) { if (tries > 1) pause(250); t = quiet(function () { return fl.openDocument(copy); }, null); }
            if (!isCopy(t)) {
                if (it) M.fail("Animate could not open the temporary copy it draws a symbol from.", "Try again.");
                shoot(d, tl, a, n);
                out.warning = "Filters and blend modes are missing: Animate could not open the temporary copy it draws them from. Try again.";
                return out;
            }
            try {
                if (it) {
                    var one = symbol(t, a.symbol), e = show(t, t.getTimeline(), one, 0, n, 0, 0), box = [e.left, e.top, e.left + e.width, e.top + e.height], tt = t.getTimeline(), at = tt.layers[layerIndex(tt, "__adobe_mcp_view")], f, step = Math.max(1, Math.ceil(n / 60));
                    quiet(function () { if (tt.camera && tt.camera.cameraEnabled) tt.camera.cameraEnabled = false; });
                    // The symbol may move: fit the picture to all of it.
                    for (f = 0; f < n; f += step) { tt.currentFrame = f; e = at.frames[0].elements[0]; box = [Math.min(box[0], e.left), Math.min(box[1], e.top), Math.max(box[2], e.left + e.width), Math.max(box[3], e.top + e.height)]; }
                    var pad = 10, w = Math.min(8000, Math.max(1, Math.ceil(box[2] - box[0] + pad * 2))), h = Math.min(8000, Math.max(1, Math.ceil(box[3] - box[1] + pad * 2)));
                    t.width = w; t.height = h; e = at.frames[0].elements[0]; e.x = pad - box[0]; e.y = pad - box[1];
                    out.width = w; out.height = h;
                } else {
                    if (scene) quiet(function () { t.editScene(scene); });
                    nestAll(t, t.getTimeline());
                }
                shoot(t, t.getTimeline(), a, n);
            } finally {
                t.close(false);
                quiet(function () { FLfile.remove(copy); });
            }
            return out;
        });
    };

    O.exportFile = function (a) {
        var d = getDoc(), r = { format: a.format }, it, x;
        if (a.format === "svg") return edit(a, function (d, tl) { var was = tl.currentFrame; tl.currentFrame = (a.frame || 1) - 1; d.selectNone(); d.exportSVG(uri(a.path), true, true); tl.currentFrame = was; return r; });
        if (a.format === "swf") { d.exportSWF(uri(a.path), true); return r; }
        if (a.format === "spritesheet") {
            x = new SpriteSheetExporter();
            x.beginExport();
            each(a.symbols, function (n) { it = item(d, n); if (it.itemType === "bitmap") x.addBitmap(it); else x.addSymbol(symbol(d, n)); });
            x.algorithm = "maxRects"; x.autoSize = true;
            if (a.maxSize) { x.maxSheetWidth = a.maxSize; x.maxSheetHeight = a.maxSize; }
            x.borderPadding = a.padding || 0; x.shapePadding = a.padding || 0;
            x.allowTrimming = a.trim !== false; x.stackDuplicateFrames = true; x.allowRotate = false;
            x.layoutFormat = a.layout || "JSON";
            x.exportSpriteSheet(uri(a.path.replace(/\.png$/i, "")), { format: "png", bitDepth: 32, backgroundColor: "#00000000" }, true);
            if (x.overflowed) M.fail("The frames do not fit on one sheet.", "Pass a larger maxSize or fewer symbols.");
            r.width = x.sheetWidth; r.height = x.sheetHeight;
            return r;
        }
        if (a.format === "atlas") {
            it = symbol(d, a.symbols[0]);
            x = new TextureAtlasExporter();
            quiet(function () { x.autoSize = true; });
            if (a.resolution) quiet(function () { x.resolution = String(a.resolution); });
            x.filePath = uri(a.path); // without it a saved document's atlas goes next to the .fla
            x.exportTextureAtlas(it, uri(a.path));
            return r;
        }
        if (a.format === "symbolFrames") {
            it = symbol(d, a.symbols[0]);
            it.exportToPNGSequence(uri(a.path), a.from || 1, a.to || timelineLength(it.timeline));
            return r;
        }
        M.fail("Unknown format " + a.format + ".");
    };

    function outputText(a) { quiet(function () { fl.outputPanel.save(uri(a.log), false, false); }); var t = FLfile.exists(uri(a.log)) ? FLfile.read(uri(a.log)) : ""; quiet(function () { FLfile.remove(uri(a.log)); }); return t || ""; }

    O.publish = function (a) {
        var d = getDoc(), r = {};
        if (!d.pathURI) M.fail("Save the document first: Animate publishes next to the .fla file.", "Call an_save with a path.");
        if (a.profile) { var ps = d.publishProfiles; if (indexOf(ps, a.profile) < 0) M.fail('There is no publish profile "' + a.profile + '".', "Profiles: " + ps.join(", ") + "."); d.currentPublishProfile = a.profile; }
        var as3 = !isCanvas(d), before = outputText(a);
        if (as3) quiet(function () { fl.compilerErrors.clear(); });
        d.publish();
        if (as3) { quiet(function () { fl.compilerErrors.save(uri(a.log)); }); r.compiler = FLfile.exists(uri(a.log)) ? FLfile.read(uri(a.log)) : null; quiet(function () { FLfile.remove(uri(a.log)); }); }
        var after = outputText(a);
        r.output = after.indexOf(before) === 0 ? after.substr(before.length) : after;
        r.document = d.path; r.profile = d.currentPublishProfile; r.type = kind(d);
        return r;
    };

    O.profile = function (a) {
        var d = getDoc();
        if (!a.xml) return { profile: d.currentPublishProfile, xml: d.exportPublishProfileString() };
        var n = d.publishProfiles.length;
        d.importPublishProfileString(a.xml);
        return { profile: d.currentPublishProfile, profiles: d.publishProfiles, added: d.publishProfiles.length - n, xml: d.exportPublishProfileString() };
    };

    return O;
})();
