// adobe-mcp-server: Illustrator operations (ExtendScript / ES3). Called as AIMCP_OPS[name](args).
// Writes return { applied: [...], failed: [...], mismatches: [...] } plus what they read back.

var AIMCP_OPS = (function () {
    var A = AIMCP, O = {};
    var fail = A.fail, r2 = A.r2;

    function receipt() { return { applied: [], failed: [], mismatches: [] }; }
    function attempt(rc, label, fn) {
        try { fn(); rc.applied.push(label); } catch (e) { rc.failed.push({ what: label, error: String(e.message || e) }); }
    }

    // ------------------------------------------------------------ status & info
    O.status = function () {
        var docs = [];
        for (var i = 0; i < app.documents.length; i++) {
            var d = app.documents[i];
            var info = { index: i, name: d.name, saved: d.saved, colorSpace: String(d.documentColorSpace).replace("DocumentColorSpace.", "") };
            // Illustrator answers artboards.length for the active document only.
            if (d === app.activeDocument) info.artboards = d.artboards.length;
            docs.push(info);
        }
        return {
            appVersion: app.version,
            documents: docs,
            activeDocument: app.documents.length ? app.activeDocument.name : null,
        };
    };

    O.documentInfo = function (a) {
        var d = A.doc(a.doc);
        var o = {
            name: d.name,
            path: (function () { try { return d.fullName.exists ? d.fullName.fsName : null; } catch (e) { return null; } })(),
            saved: d.saved,
            colorSpace: String(d.documentColorSpace).replace("DocumentColorSpace.", ""),
            units: String(d.rulerUnits).replace("RulerUnits.", ""),
            activeArtboard: d.artboards.getActiveArtboardIndex(),
            artboards: [], layers: [],
            counts: { items: d.pageItems.length, paths: d.pathItems.length, compoundPaths: d.compoundPathItems.length, groups: d.groupItems.length,
                text: d.textFrames.length, placed: d.placedItems.length, raster: d.rasterItems.length, symbols: d.symbolItems.length },
            swatches: d.swatches.length,
            selected: d.selection ? d.selection.length : 0,
            coordinates: "Points. x, y are from the top-left of the active artboard, y grows downward.",
        };
        for (var i = 0; i < d.artboards.length; i++) {
            o.artboards.push({ index: i, name: d.artboards[i].name, rect: A.rectOut(d.artboards[i].artboardRect) });
        }
        for (var j = 0; j < d.layers.length; j++) o.layers.push(A.layerInfo(d.layers[j]));
        if (a.fonts) {
            var seen = {}, fonts = [];
            for (var t = 0; t < d.textFrames.length && t < 500; t++) {
                try { var n = d.textFrames[t].textRange.characterAttributes.textFont.name; if (!seen[n]) { seen[n] = 1; fonts.push(n); } } catch (e) {}
            }
            o.fontsUsed = fonts;
        }
        return o;
    };

    O.listItems = function (a) {
        var d = A.doc(a.doc);
        var limit = a.limit || 200, depth = a.depth === undefined ? 1 : a.depth, out = [], total = 0;
        function want(it) {
            if (a.type && A.kind(it) !== a.type) return false;
            if (a.name && String(it.name).toLowerCase().indexOf(String(a.name).toLowerCase()) < 0) return false;
            return true;
        }
        if (a.selection) {
            var sel = d.selection || [];
            for (var s = 0; s < sel.length; s++) if (sel[s].uuid !== undefined && want(sel[s])) { total++; if (out.length < limit) out.push(A.info(sel[s], depth)); }
            return { total: total, items: out };
        }
        var filtered = !!(a.type || a.name);
        function walkLayer(l) {
            for (var i = 0; i < l.pageItems.length; i++) {
                var it = l.pageItems[i];
                if (filtered) walkItem(it); else { total++; if (out.length < limit) out.push(A.info(it, depth)); }
            }
            for (var k = 0; k < l.layers.length; k++) walkLayer(l.layers[k]);
        }
        function walkItem(it) {
            if (want(it)) { total++; if (out.length < limit) out.push(A.info(it, 0)); }
            if (it.typename === "GroupItem") for (var i = 0; i < it.pageItems.length; i++) walkItem(it.pageItems[i]);
        }
        if (a.layer !== undefined) walkLayer(A.layer(d, a.layer));
        else for (var j = 0; j < d.layers.length; j++) walkLayer(d.layers[j]);
        return { total: total, shown: out.length, items: out, note: total > out.length ? "Raise limit or filter by layer, type or name to see more." : undefined };
    };

    // ------------------------------------------------------------ documents
    O.newDocument = function (a) {
        var cs = String(a.colorSpace || "RGB").toUpperCase() === "CMYK" ? DocumentColorSpace.CMYK : DocumentColorSpace.RGB;
        var d = app.documents.add(cs, a.width || 1920, a.height || 1080, a.artboards || 1);
        var rc = receipt();
        var b = d.artboards[0].artboardRect;
        if (Math.abs((b[2] - b[0]) - (a.width || 1920)) > 0.5 || Math.abs((b[1] - b[3]) - (a.height || 1080)) > 0.5) rc.mismatches.push({ what: "size", want: [a.width, a.height], got: [b[2] - b[0], b[1] - b[3]] });
        rc.applied.push("created " + d.name);
        rc.document = { index: 0, name: d.name, colorSpace: String(d.documentColorSpace).replace("DocumentColorSpace.", ""), artboards: d.artboards.length, size: { width: r2(b[2] - b[0]), height: r2(b[1] - b[3]) } };
        return rc;
    };

    O.open = function (a) {
        var f = new File(a.path);
        if (!f.exists) fail("File not found: " + a.path);
        var d = app.open(f);
        var rc = receipt(); rc.applied.push("opened " + d.name);
        rc.document = { name: d.name, artboards: d.artboards.length, colorSpace: String(d.documentColorSpace).replace("DocumentColorSpace.", "") };
        return rc;
    };

    O.save = function (a) {
        var d = A.use(a.doc), rc = receipt();
        if (!a.path) {
            try { d.fullName.fsName; } catch (e) { fail("This document has never been saved.", "Pass `path` (ending in .ai, .pdf or .svg)."); }
            d.save(); rc.applied.push("saved"); rc.path = d.fullName.fsName; rc.bytes = new File(rc.path).length;
            return rc;
        }
        var f = new File(a.path), ext = String(a.path).split(".").pop().toLowerCase();
        if (!f.parent.exists) fail("Folder does not exist: " + f.parent.fsName);
        if (ext === "ai") { var o = new IllustratorSaveOptions(); d.saveAs(f, o); }
        else if (ext === "pdf") { var p = new PDFSaveOptions(); p.preserveEditability = a.editable !== false; d.saveAs(f, p); }
        else if (ext === "svg") { var e2 = new ExportOptionsSVG(); e2.embedRasterImages = true; e2.fontType = SVGFontType.OUTLINEFONT; d.exportFile(f, ExportType.SVG, e2); }
        else if (ext === "eps") { d.saveAs(f, new EPSSaveOptions()); }
        else fail("Can't save as ." + ext + ".", "Use .ai, .pdf, .svg or .eps; for images use ai_export.");
        var written = new File(a.path);
        if (!written.exists || written.length === 0) { rc.failed.push({ what: "file", error: "Illustrator reported success but no file was written." }); return rc; }
        rc.applied.push("saved " + ext); rc.path = written.fsName; rc.bytes = written.length;
        return rc;
    };

    O.close = function (a) {
        var d = A.doc(a.doc), name = d.name;
        if (!d.saved && !a.discard) fail("\"" + name + "\" has unsaved changes.", "Save it first (ai_save), or pass discard:true to close without saving.");
        d.close(SaveOptions.DONOTSAVECHANGES);
        var rc = receipt(); rc.applied.push("closed " + name); rc.closed = name;
        return rc;
    };

    // ------------------------------------------------------------ export & preview
    O["export"] = function (a) {
        var d = A.use(a.doc), rc = receipt(), fmt = String(a.format).toLowerCase(), files = [];
        var base = String(a.path).replace(/\.(png|jpe?g|svg|pdf)$/i, "");
        var dir = new File(base).parent;
        if (!dir.exists) fail("Folder does not exist: " + dir.fsName);
        var boards = [];
        if (a.artboard === "all") for (var i = 0; i < d.artboards.length; i++) boards.push(i);
        else boards.push(a.artboard === undefined ? d.artboards.getActiveArtboardIndex() : a.artboard);
        if (boards[0] < 0 || boards[0] >= d.artboards.length) fail("No artboard " + boards[0] + ".", "The document has " + d.artboards.length + " artboards (0-based).");
        var scale = (a.scale || 1) * 100;
        if (fmt === "pdf") {
            fail("ai_export can't write a PDF copy.", "Use ai_save with a .pdf path: like File > Save As, the open document then becomes that PDF (editing data is kept). Illustrator's scripting has no 'save a copy', and Export for Screens fails intermittently.");
        }
        if (fmt === "svg") {
            // exportFile(SVG) without "use artboards" turns the open document into the SVG
            // and clips to the artwork. With saveMultipleArtboards it clips to the artboard,
            // leaves the document alone, and names the file itself (-01, _Name): export each
            // artboard under a unique name, then rename it.
            for (var e = 0; e < boards.length; e++) {
                var stem = "aimcp-" + new Date().getTime() + "-" + e;
                var so = new ExportOptionsSVG();
                so.saveMultipleArtboards = true; so.artboardRange = String(boards[e] + 1);
                so.embedRasterImages = true; so.fontType = SVGFontType.OUTLINEFONT; so.coordinatePrecision = 3;
                d.exportFile(new File(dir.fsName + "/" + stem + ".svg"), ExportType.SVG, so);
                var made = dir.getFiles(stem + "*.svg");
                var target = new File((boards.length > 1 ? base + "-" + (boards[e] + 1) : base) + ".svg");
                if (!made.length) { rc.failed.push({ what: target.fsName, error: "Illustrator wrote nothing for artboard " + boards[e] + "." }); continue; }
                if (target.exists) target.remove();
                made[0].rename(decodeURI(target.name));
                files.push(target);
            }
        } else if (fmt === "png" || fmt === "jpg" || fmt === "jpeg") {
            var prev = d.artboards.getActiveArtboardIndex();
            for (var b = 0; b < boards.length; b++) {
                d.artboards.setActiveArtboardIndex(boards[b]);
                var name = boards.length > 1 ? base + "-" + (boards[b] + 1) : base;
                var f;
                if (fmt === "png") {
                    var o = new ExportOptionsPNG24(); o.artBoardClipping = true; o.horizontalScale = o.verticalScale = scale; o.transparency = a.transparent !== false; o.antiAliasing = true;
                    f = new File(name + ".png"); d.exportFile(f, ExportType.PNG24, o);
                } else {
                    var j = new ExportOptionsJPEG(); j.artBoardClipping = true; j.horizontalScale = j.verticalScale = scale; j.qualitySetting = a.quality || 90; j.antiAliasing = true;
                    f = new File(name + ".jpg"); d.exportFile(f, ExportType.JPEG, j);
                }
                files.push(f);
            }
            d.artboards.setActiveArtboardIndex(prev);
        } else fail("Unknown format \"" + a.format + "\".", "Use png, jpg, svg or pdf.");
        rc.files = [];
        for (var k = 0; k < files.length; k++) {
            var g = new File(files[k].fsName);
            if (g.exists && g.length > 0) { rc.files.push({ path: g.fsName, bytes: g.length }); rc.applied.push("wrote " + g.name); }
            else rc.failed.push({ what: files[k].fsName, error: "Illustrator reported success but no file was written." });
        }
        return rc;
    };

    function findFiles(folder, prefix) {
        var out = [], l = folder.getFiles();
        for (var i = 0; i < l.length; i++) {
            if (l[i] instanceof Folder) out = out.concat(findFiles(l[i], prefix));
            else if (decodeURI(l[i].name).indexOf(prefix) === 0) out.push(l[i]);
        }
        return out;
    }
    O.preview = function (a) {
        var d = A.use(a.doc);
        var prev = d.artboards.getActiveArtboardIndex();
        var idx = a.artboard === undefined ? prev : a.artboard;
        A.setArtboard(d, idx);
        var rect = d.artboards[idx].artboardRect;
        d.artboards.setActiveArtboardIndex(prev);
        var w = rect[2] - rect[0], h = rect[1] - rect[3];
        var res = Math.max(72, Math.min(600, 72 * (a.maxSize || 1024) / Math.max(w, h)));
        var o = new ImageCaptureOptions(); o.resolution = res; o.antiAliasing = true; o.transparency = false;
        var f = new File(a.out);
        // imageCapture takes document coordinates regardless of the coordinate system.
        app.coordinateSystem = CoordinateSystem.DOCUMENTCOORDINATESYSTEM;
        try { rect = d.artboards[idx].artboardRect; d.imageCapture(f, rect, o); }
        finally { app.coordinateSystem = CoordinateSystem.ARTBOARDCOORDINATESYSTEM; }
        if (!f.exists) fail("Illustrator did not write the preview.");
        return { path: f.fsName, artboard: idx, artboardSize: { width: r2(w), height: r2(h) } };
    };

    // ------------------------------------------------------------ artboards & layers
    O.artboards = function (a) {
        var d = A.use(a.doc), rc = receipt(), op = a.op, ab;
        if (op === "add") {
            var keep = d.artboards.getActiveArtboardIndex();
            ab = d.artboards.add(A.rectIn(a.x || 0, a.y || 0, a.width || 1920, a.height || 1080));
            if (a.name) ab.name = a.name;
            rc.applied.push("added artboard " + (d.artboards.length - 1));
            rc.index = d.artboards.length - 1;
            d.artboards.setActiveArtboardIndex(keep); // a new artboard becomes active; coordinates stay on the old one
        } else {
            var idx = a.index === undefined ? d.artboards.getActiveArtboardIndex() : a.index;
            if (idx < 0 || idx >= d.artboards.length) fail("No artboard " + idx + ".", "The document has " + d.artboards.length + " artboards (0-based).");
            ab = d.artboards[idx];
            if (op === "remove") {
                if (d.artboards.length === 1) fail("Can't remove the only artboard.");
                d.artboards.remove(idx); rc.applied.push("removed artboard " + idx); ab = null;
            } else if (op === "resize") {
                var cur = A.rectOut(ab.artboardRect);
                ab.artboardRect = A.rectIn(a.x === undefined ? cur.x : a.x, a.y === undefined ? cur.y : a.y, a.width || cur.width, a.height || cur.height);
                rc.applied.push("resized artboard " + idx);
            } else if (op === "rename") {
                ab.name = a.name; rc.applied.push("renamed artboard " + idx);
                if (ab.name !== a.name) rc.mismatches.push({ what: "name", want: a.name, got: ab.name });
            } else if (op === "setActive") {
                d.artboards.setActiveArtboardIndex(idx); rc.applied.push("active artboard " + idx);
            } else if (op === "fitToArt") {
                d.artboards.setActiveArtboardIndex(idx);
                if (a.items) { d.selection = null; d.selection = A.items(d, a.items); d.fitArtboardToSelectedArt(idx); }
                else { d.selectObjectsOnActiveArtboard(); if (!d.selection || !d.selection.length) fail("There is no artwork on artboard " + idx + "."); d.fitArtboardToSelectedArt(idx); }
                d.selection = null;
                rc.applied.push("fitted artboard " + idx);
            } else fail("Unknown artboard op \"" + op + "\".");
        }
        rc.activeArtboard = d.artboards.getActiveArtboardIndex();
        rc.artboards = [];
        for (var i = 0; i < d.artboards.length; i++) rc.artboards.push({ index: i, name: d.artboards[i].name, rect: A.rectOut(d.artboards[i].artboardRect) });
        if (op === "resize") {
            var got = rc.artboards[a.index === undefined ? d.artboards.getActiveArtboardIndex() : a.index].rect;
            if (a.width && !A.near(got.width, a.width)) rc.mismatches.push({ what: "width", want: a.width, got: got.width });
            if (a.height && !A.near(got.height, a.height)) rc.mismatches.push({ what: "height", want: a.height, got: got.height });
        }
        return rc;
    };

    O.layers = function (a) {
        var d = A.use(a.doc), rc = receipt(), op = a.op, l;
        if (op === "add") {
            l = a.parent !== undefined ? A.layer(d, a.parent).layers.add() : d.layers.add();
            if (a.name) l.name = a.name;
            rc.applied.push("added layer " + l.name);
        } else {
            l = A.layer(d, a.layer);
            if (op === "rename") { l.name = a.name; rc.applied.push("renamed"); if (l.name !== a.name) rc.mismatches.push({ what: "name", want: a.name, got: l.name }); }
            else if (op === "delete") {
                if (d.layers.length === 1 && l.parent === d) fail("Can't delete the only layer.");
                var n = l.name;
                // Illustrator refuses to delete or change hidden or locked layers.
                l.locked = false; l.visible = true;
                l.remove(); l = null; rc.applied.push("deleted " + n);
            }
            else if (op === "lock" || op === "unlock") { l.locked = op === "lock"; rc.applied.push(op); if (l.locked !== (op === "lock")) rc.mismatches.push({ what: "locked", want: op === "lock", got: l.locked }); }
            else if (op === "hide" || op === "show") { l.visible = op === "show"; rc.applied.push(op); if (l.visible !== (op === "show")) rc.mismatches.push({ what: "visible", want: op === "show", got: l.visible }); }
            else if (op === "activate") { d.activeLayer = l; rc.applied.push("active layer " + l.name); }
            else if (op === "moveItems" || op === "reorder") {
                // Hidden layers count as locked: show it for the change, then hide it again.
                var wasHidden = !l.visible, wasLocked = l.locked;
                l.visible = true; l.locked = false;
                try { layerMove(d, l, a, rc); } finally { l.locked = wasLocked; l.visible = !wasHidden; }
            } else fail("Unknown layer op \"" + op + "\".");
        }
        if (l && op !== "delete") rc.layer = A.layerInfo(l);
        rc.layers = [];
        for (var j = 0; j < d.layers.length; j++) rc.layers.push(d.layers[j].name);
        return rc;
    };

    function layerMove(d, l, a, rc) {
        var op = a.op;
        if (op === "moveItems") {
        var items = A.items(d, a.items);
        for (var i = 0; i < items.length; i++) items[i].move(l, ElementPlacement.PLACEATBEGINNING);
        for (var k = 0; k < items.length; k++) if (items[k].layer !== l) rc.mismatches.push({ what: items[k].uuid, want: l.name, got: items[k].layer.name });
        rc.applied.push("moved " + items.length + " items to " + l.name);
        } else {
        var place = { front: ZOrderMethod.BRINGTOFRONT, back: ZOrderMethod.SENDTOBACK, forward: ZOrderMethod.BRINGFORWARD, backward: ZOrderMethod.SENDBACKWARD }[a.to];
        if (!place) fail("Use to: front, back, forward or backward.");
        l.zOrder(place); rc.applied.push("moved layer " + a.to);
        }
    }

    // ------------------------------------------------------------ creating art
    function styleNew(d, item, a, rc) {
        var p = A.firstPath(item) || item;
        if (a.fill !== undefined) attempt(rc, "fill", function () { if (a.fill === null || a.fill === "none") p.filled = false; else { p.filled = true; p.fillColor = A.colorIn(d, a.fill); } });
        if (a.stroke !== undefined) attempt(rc, "stroke", function () { if (a.stroke === null || a.stroke === "none") p.stroked = false; else { p.stroked = true; p.strokeColor = A.colorIn(d, a.stroke); } });
        if (a.strokeWidth !== undefined) attempt(rc, "strokeWidth", function () { p.stroked = true; p.strokeWidth = a.strokeWidth; });
        strokeStyle(p, a, rc, "");
        if (a.opacity !== undefined) attempt(rc, "opacity", function () { item.opacity = a.opacity; });
        if (a.name) attempt(rc, "name", function () { item.name = a.name; });
        // read back
        if (a.fill !== undefined && !A.sameColor(a.fill, p.filled ? A.colorOut(p.fillColor) : null)) rc.mismatches.push({ what: "fill", want: a.fill, got: p.filled ? A.colorOut(p.fillColor) : null });
        if (a.stroke !== undefined && !A.sameColor(a.stroke, p.stroked ? A.colorOut(p.strokeColor) : null)) rc.mismatches.push({ what: "stroke", want: a.stroke, got: p.stroked ? A.colorOut(p.strokeColor) : null });
        if (a.strokeWidth !== undefined && !A.near(p.strokeWidth, a.strokeWidth, 0.01)) rc.mismatches.push({ what: "strokeWidth", want: a.strokeWidth, got: p.strokeWidth });
    }

    var CAPS = { butt: "BUTTENDCAP", round: "ROUNDENDCAP", projecting: "PROJECTINGENDCAP" };
    var JOINS = { miter: "MITERENDJOIN", round: "ROUNDENDJOIN", bevel: "BEVELENDJOIN" };
    function hasStrokeStyle(a) {
        return a.dashes !== undefined || a.dashOffset !== undefined || a.cap !== undefined || a.join !== undefined || a.miterLimit !== undefined;
    }
    // Dashes, caps, joins and miter limit, each read back.
    function strokeStyle(p, a, rc, tag) {
        if (!hasStrokeStyle(a)) return;
        if (a.dashes !== undefined) attempt(rc, tag + "dashes", function () { p.strokeDashes = a.dashes || []; });
        if (a.dashOffset !== undefined) attempt(rc, tag + "dashOffset", function () { p.strokeDashOffset = a.dashOffset; });
        if (a.cap !== undefined) attempt(rc, tag + "cap", function () { p.strokeCap = StrokeCap[CAPS[a.cap]]; });
        if (a.join !== undefined) attempt(rc, tag + "join", function () { p.strokeJoin = StrokeJoin[JOINS[a.join]]; });
        if (a.miterLimit !== undefined) attempt(rc, tag + "miterLimit", function () { p.strokeMiterLimit = a.miterLimit; });
        var got = A.strokeStyleOut(p);
        if (a.dashes !== undefined) {
            var want = a.dashes || [], have = got.dashes || [], same = want.length === have.length;
            for (var i = 0; same && i < want.length; i++) same = A.near(want[i], have[i], 0.01);
            if (!same) rc.mismatches.push({ what: tag + "dashes", want: want, got: have });
        }
        if (a.dashOffset !== undefined && !A.near(got.dashOffset || 0, a.dashOffset, 0.01)) rc.mismatches.push({ what: tag + "dashOffset", want: a.dashOffset, got: got.dashOffset || 0 });
        if (a.cap !== undefined && got.cap !== a.cap) rc.mismatches.push({ what: tag + "cap", want: a.cap, got: got.cap });
        if (a.join !== undefined && got.join !== a.join) rc.mismatches.push({ what: tag + "join", want: a.join, got: got.join });
        if (a.miterLimit !== undefined && !A.near(got.miterLimit, a.miterLimit, 0.01)) rc.mismatches.push({ what: tag + "miterLimit", want: a.miterLimit, got: got.miterLimit });
    }

    function container(d, a) {
        if (a.group !== undefined) { var g = A.item(d, a.group); if (g.typename !== "GroupItem") fail("Item " + g.uuid + " is not a group."); return g; }
        return A.layer(d, a.layer);
    }

    O.addShape = function (a) {
        var d = A.use(a.doc), rc = receipt();
        A.setArtboard(d, a.artboard);
        var c = container(d, a);
        if (c.locked) fail("Layer \"" + c.name + "\" is locked.", "Unlock it with ai_layers op unlock, or pass another layer.");
        var s = a.shape, it, x = a.x || 0, y = a.y || 0, w = a.width, h = a.height;
        if ((s === "rectangle" || s === "ellipse") && (!w || !h)) fail("A " + s + " needs width and height.");
        if (s === "rectangle") it = a.radius ? c.pathItems.roundedRectangle(-y, x, w, h, a.radius, a.radius) : c.pathItems.rectangle(-y, x, w, h);
        else if (s === "ellipse") it = c.pathItems.ellipse(-y, x, w, h);
        else if (s === "polygon" || s === "star") {
            var rad = a.radius || (w ? w / 2 : 50);
            var cx = x + (w ? w / 2 : rad), cy = y + (h ? h / 2 : rad);
            if (a.center) { cx = a.center[0]; cy = a.center[1]; }
            it = s === "polygon" ? c.pathItems.polygon(cx, -cy, rad, a.sides || 6) : c.pathItems.star(cx, -cy, rad, a.innerRadius || rad / 2, a.points || 5);
        } else if (s === "line" || s === "path") {
            var pts = a.points;
            if (s === "line") { if (!a.from || !a.to) fail("A line needs from:[x,y] and to:[x,y]."); pts = [a.from, a.to]; }
            if (!pts || pts.length < 2) fail("A path needs at least two points [[x,y], ...].");
            var flipped = [];
            for (var i = 0; i < pts.length; i++) flipped.push([pts[i][0], -pts[i][1]]);
            it = c.pathItems.add();
            it.setEntirePath(flipped);
            it.closed = s === "path" && a.closed === true;
        } else fail("Unknown shape \"" + s + "\".", "Use rectangle, ellipse, polygon, star, line or path.");
        rc.applied.push("created " + s);
        // New paths take Illustrator's current style (the last thing drawn): set every
        // part explicitly. Defaults: black fill, no stroke; lines: 1 pt black stroke.
        var none = function (c) { return c === null || c === "none"; };
        var st = { fill: a.fill, stroke: a.stroke, strokeWidth: a.strokeWidth, opacity: a.opacity === undefined ? 100 : a.opacity, name: a.name,
            dashes: a.dashes, dashOffset: a.dashOffset, cap: a.cap, join: a.join, miterLimit: a.miterLimit };
        if (s === "line") { st.fill = null; if (st.stroke === undefined) st.stroke = "#000000"; }
        else {
            if (st.fill === undefined) st.fill = st.stroke !== undefined && !none(st.stroke) ? null : "#000000";
            if (st.stroke === undefined) st.stroke = null;
        }
        if (!none(st.stroke) && st.strokeWidth === undefined) st.strokeWidth = 1;
        styleNew(d, it, st, rc);
        rc.item = A.info(it);
        if (s === "rectangle" || s === "ellipse") {
            var b = rc.item.bounds;
            if (!A.near(b.x, x) || !A.near(b.y, y) || !A.near(b.width, w) || !A.near(b.height, h)) rc.mismatches.push({ what: "bounds", want: { x: x, y: y, width: w, height: h }, got: b });
        }
        return rc;
    };

    // Bezier paths: a.subpaths = [{ points: [{ a:[x,y], l:[x,y], r:[x,y] }], closed }], y down.
    // One subpath makes a path; several make a compound path.
    O.drawPath = function (a) {
        var d = A.use(a.doc), rc = receipt();
        A.setArtboard(d, a.artboard);
        var c = container(d, a);
        if (c.locked) fail("Layer \"" + c.name + "\" is locked.", "Unlock it with ai_layers op unlock, or pass another layer.");
        var subs = a.subpaths, compound = subs.length > 1, holder = compound ? c.compoundPathItems.add() : null, made = [];
        function flip(p) { return [p[0], -p[1]]; }
        for (var i = 0; i < subs.length; i++) {
            var sp = subs[i], path = compound ? holder.pathItems.add() : c.pathItems.add(), anchors = [];
            for (var k = 0; k < sp.points.length; k++) anchors.push(flip(sp.points[k].a));
            path.setEntirePath(anchors);
            for (var j = 0; j < sp.points.length; j++) {
                var src = sp.points[j], pp = path.pathPoints[j];
                pp.leftDirection = flip(src.l);
                pp.rightDirection = flip(src.r);
                // Smooth when both handles are out and in line with the anchor.
                var lx = src.l[0] - src.a[0], ly = src.l[1] - src.a[1], rx = src.r[0] - src.a[0], ry = src.r[1] - src.a[1];
                var smooth = (lx || ly) && (rx || ry) && Math.abs(lx * ry - ly * rx) < 0.01 * Math.sqrt((lx * lx + ly * ly) * (rx * rx + ry * ry)) && (lx * rx + ly * ry) < 0;
                pp.pointType = smooth ? PointType.SMOOTH : PointType.CORNER;
            }
            path.closed = sp.closed === true;
            if (a.evenOdd) path.evenodd = true;
            made.push(path);
        }
        var it = compound ? holder : made[0];
        rc.applied.push(compound ? "created compound path (" + subs.length + " subpaths)" : "created path");
        var none = function (x) { return x === null || x === "none"; };
        var st = { fill: a.fill, stroke: a.stroke, strokeWidth: a.strokeWidth, opacity: a.opacity === undefined ? 100 : a.opacity, name: a.name,
            dashes: a.dashes, dashOffset: a.dashOffset, cap: a.cap, join: a.join, miterLimit: a.miterLimit };
        if (st.fill === undefined) st.fill = st.stroke !== undefined && !none(st.stroke) ? null : "#000000";
        if (st.stroke === undefined) st.stroke = null;
        if (!none(st.stroke) && st.strokeWidth === undefined) st.strokeWidth = 1;
        // Members of a compound path share its look: style each so none keeps the default.
        for (var m = 0; m < made.length; m++) styleNew(d, made[m], { fill: st.fill, stroke: st.stroke, strokeWidth: st.strokeWidth,
            dashes: st.dashes, dashOffset: st.dashOffset, cap: st.cap, join: st.join, miterLimit: st.miterLimit }, rc);
        if (st.opacity !== undefined) attempt(rc, "opacity", function () { it.opacity = st.opacity; });
        if (st.name) attempt(rc, "name", function () { it.name = st.name; });
        // read back the anchor counts
        for (var q = 0; q < made.length; q++) {
            if (made[q].pathPoints.length !== subs[q].points.length) rc.mismatches.push({ what: "subpath " + q + " points", want: subs[q].points.length, got: made[q].pathPoints.length });
            if (made[q].closed !== (subs[q].closed === true)) rc.mismatches.push({ what: "subpath " + q + " closed", want: subs[q].closed === true, got: made[q].closed });
        }
        rc.item = A.info(it);
        rc.item.subpaths = made.length;
        return rc;
    };

    O.addText = function (a) {
        var d = A.use(a.doc), rc = receipt();
        A.setArtboard(d, a.artboard);
        var c = container(d, a);
        if (c.locked) fail("Layer \"" + c.name + "\" is locked.", "Unlock it with ai_layers op unlock, or pass another layer.");
        var font = a.font ? A.font(a.font) : null; // fail before creating anything
        var t, x = a.x || 0, y = a.y || 0, mode = "point";
        // Shapes the text goes along or inside become the text's path, as in Illustrator.
        function shapeRef(ref, what) {
            var it = A.item(d, ref);
            if (it.typename !== "PathItem") fail("The " + what + " must be a single path (got " + A.kind(it) + ").", "Draw one with ai_add_shape or ai_draw_path; release compound paths first.");
            return it;
        }
        var base = null;
        if (a.threadFrom !== undefined) {
            base = A.item(d, a.threadFrom);
            if (base.typename !== "TextFrame" || base.kind !== TextType.AREATEXT) fail("threadFrom must be an area text frame.", "Thread from text made with width/height or inShape.");
        }
        if (a.onPath !== undefined) {
            var tp = shapeRef(a.onPath, "path for onPath");
            t = c.textFrames.pathText(tp, a.start === undefined ? 0 : a.start, tp.pathPoints.length - (tp.closed ? 0 : 1), TextOrientation.HORIZONTAL);
            mode = "path";
        } else if (a.inShape !== undefined || (a.width && a.height)) {
            var box = a.inShape !== undefined ? shapeRef(a.inShape, "shape for inShape") : c.pathItems.rectangle(-y, x, a.width, a.height);
            t = c.textFrames.areaText(box);
            // areaText's own baseFrame argument links the frames but leaves the overflow behind; nextFrame moves it.
            if (base) {
                var after = null; try { after = base.nextFrame; } catch (e0) {}
                // An unlinked frame names itself as its next frame.
                if (after && after.uuid !== base.uuid) { t.remove(); fail("Item " + base.uuid + " already continues in " + after.uuid + ".", "Thread from the last frame, " + after.uuid + "."); }
                base.nextFrame = t;
            }
            mode = "area";
        } else {
            if (base) fail("A threaded frame needs a box.", "Pass width and height, or inShape.");
            t = c.textFrames.pointText([x, -y]);
        }
        if (!base) t.contents = String(a.text);
        else if (a.text !== undefined) fail("A threaded frame shows the overflow of threadFrom; it has no text of its own.", "Leave out text.");
        var ca = t.textRange.characterAttributes;
        if (font) attempt(rc, "font", function () { ca.textFont = font; });
        if (a.size) attempt(rc, "size", function () { ca.size = a.size; });
        if (a.color !== undefined) attempt(rc, "color", function () { ca.fillColor = A.colorIn(d, a.color); });
        if (a.align) attempt(rc, "align", function () { var j = A.justify(a.align); for (var p = 0; p < t.paragraphs.length; p++) t.paragraphs[p].paragraphAttributes.justification = j; });
        if (a.leading) attempt(rc, "leading", function () { ca.autoLeading = false; ca.leading = a.leading; });
        if (a.tracking !== undefined) attempt(rc, "tracking", function () { ca.tracking = a.tracking; });
        if (a.name) attempt(rc, "name", function () { t.name = a.name; });
        // Point text is anchored at its baseline: move it so x, y is its top-left, like other items.
        if (mode === "point") A.moveTo(t, x, y);
        rc.applied.push(mode === "path" ? "created text on a path" : (base ? "created a frame threaded from " + base.uuid : (mode === "area" ? "created area text" : "created text")));
        rc.item = A.info(t);
        var ti = rc.item.text;
        var wantKind = { point: "pointtext", area: "areatext", path: "pathtext" }[mode];
        if (ti.kind !== wantKind) rc.mismatches.push({ what: "kind", want: wantKind, got: ti.kind });
        if (base) {
            var prev = null; try { prev = t.previousFrame; } catch (e) {}
            if (!prev || prev.uuid !== base.uuid) rc.mismatches.push({ what: "thread", want: base.uuid, got: prev ? prev.uuid : null });
            else {
                ti.threadedFrom = base.uuid;
                if (!ti.contents) { rc.notes = ["The frame is empty: all the text fits in " + base.uuid + "."]; }
            }
        } else if (ti.contents !== String(a.text).replace(/\n/g, "\r")) rc.mismatches.push({ what: "contents", want: a.text, got: ti.contents });
        if (font && ti.font !== font.name) rc.mismatches.push({ what: "font", want: font.name, got: ti.font });
        if (a.size && !(base && !ti.contents) && !A.near(ti.size, a.size, 0.05)) rc.mismatches.push({ what: "size", want: a.size, got: ti.size });
        if (a.color !== undefined && !A.sameColor(a.color, ti.color)) rc.mismatches.push({ what: "color", want: a.color, got: ti.color });
        if (a.align && ti.align !== String(A.justify(a.align)).replace("Justification.", "").toLowerCase()) rc.mismatches.push({ what: "align", want: a.align, got: ti.align });
        return rc;
    };

    O.placeImage = function (a) {
        var d = A.use(a.doc), rc = receipt();
        A.setArtboard(d, a.artboard);
        var f = new File(a.path);
        if (!f.exists) fail("File not found: " + a.path);
        var c = container(d, a);
        var it;
        if (/\.svg$/i.test(a.path) && a.editable) it = c.groupItems.createFromFile(f);
        else { it = c.placedItems.add(); it.file = f; }
        if (a.width && a.height) { it.width = a.width; it.height = a.height; }
        else if (a.width) { var k = a.width / it.width; it.width = a.width; it.height = it.height * k; }
        else if (a.height) { var k2 = a.height / it.height; it.height = a.height; it.width = it.width * k2; }
        A.moveTo(it, a.x || 0, a.y || 0);
        if (a.name) it.name = a.name;
        if (a.embed && it.typename === "PlacedItem") {
            // embed() replaces the placed item with a raster/group: find the new one by position.
            var before = d.pageItems.length; it.embed();
            it = d.selection && d.selection.length ? d.selection[0] : c.pageItems[0];
            rc.applied.push("embedded");
            if (d.pageItems.length < before - 1) rc.mismatches.push({ what: "embed", error: "item count dropped" });
        }
        rc.applied.push("placed " + f.name);
        rc.item = A.info(it);
        var b = rc.item.bounds;
        if (!A.near(b.x, a.x || 0, 1) || !A.near(b.y, a.y || 0, 1)) rc.mismatches.push({ what: "position", want: [a.x || 0, a.y || 0], got: [b.x, b.y] });
        if (a.width && !A.near(b.width, a.width, 1)) rc.mismatches.push({ what: "width", want: a.width, got: b.width });
        return rc;
    };

    // ------------------------------------------------------------ changing art
    O.setItem = function (a) {
        var d = A.use(a.doc), items = A.items(d, a.items), rc = receipt(), out = [];
        for (var i = 0; i < items.length; i++) {
            var it = items[i], tag = items.length > 1 ? it.uuid + ": " : "";
            var was = A.boundsOf(it);
            if (a.locked === false) attempt(rc, tag + "unlock", function () { it.locked = false; });
            if (a.hidden === false) attempt(rc, tag + "show", function () { it.hidden = false; });
            if (it.locked && (a.x !== undefined || a.y !== undefined || a.width !== undefined || a.height !== undefined || a.rotate)) {
                rc.failed.push({ what: tag + "transform", error: "Item is locked. Pass locked:false to unlock it first." });
            } else {
                if (a.width !== undefined || a.height !== undefined || a.scale !== undefined) attempt(rc, tag + "size", function () {
                    var sx = 100, sy = 100;
                    if (a.scale !== undefined) { sx = sy = a.scale; }
                    if (a.width !== undefined) sx = a.width / was.width * 100;
                    if (a.height !== undefined) sy = a.height / was.height * 100;
                    if (a.width !== undefined && a.height === undefined && a.keepRatio !== false) sy = sx;
                    if (a.height !== undefined && a.width === undefined && a.keepRatio !== false) sx = sy;
                    it.resize(sx, sy, true, true, true, true, a.scaleStrokes ? (sx + sy) / 2 : 100, Transformation.TOPLEFT);
                });
                if (a.rotate) attempt(rc, tag + "rotate", function () { it.rotate(-a.rotate, true, true, true, true, Transformation.CENTER); });
                if (a.x !== undefined || a.y !== undefined || a.dx !== undefined || a.dy !== undefined) attempt(rc, tag + "position", function () {
                    var b = A.boundsOf(it);
                    A.moveTo(it, a.x !== undefined ? a.x : b.x + (a.dx || 0), a.y !== undefined ? a.y : b.y + (a.dy || 0));
                });
            }
            if (a.opacity !== undefined) attempt(rc, tag + "opacity", function () { it.opacity = a.opacity; });
            if (a.blendMode !== undefined) attempt(rc, tag + "blendMode", function () { it.blendingMode = A.blend(a.blendMode); });
            if (a.name !== undefined) attempt(rc, tag + "name", function () { it.name = a.name; });
            if (a.hidden === true) attempt(rc, tag + "hide", function () { it.hidden = true; });
            if (a.zOrder) attempt(rc, tag + "zOrder", function () {
                var z = { front: ZOrderMethod.BRINGTOFRONT, back: ZOrderMethod.SENDTOBACK, forward: ZOrderMethod.BRINGFORWARD, backward: ZOrderMethod.SENDBACKWARD }[a.zOrder];
                if (!z) fail("Use zOrder: front, back, forward or backward.");
                it.zOrder(z);
            });
            // Fill and stroke apply to paths, compound paths and (as character color) text.
            if (a.fill !== undefined || a.stroke !== undefined || a.strokeWidth !== undefined || hasStrokeStyle(a)) {
                var paths = [];
                if (it.typename === "PathItem") paths.push(it);
                else if (it.typename === "CompoundPathItem") paths.push(it.pathItems[0]);
                else if (it.typename === "GroupItem") {
                    // Every path in the group, so a group's fill really reaches its children.
                    for (var gp = 0; gp < it.pathItems.length; gp++) paths.push(it.pathItems[gp]);
                    for (var gc = 0; gc < it.compoundPathItems.length; gc++) if (it.compoundPathItems[gc].pathItems.length) paths.push(it.compoundPathItems[gc].pathItems[0]);
                }
                if (it.typename === "TextFrame") {
                    if (a.fill !== undefined) attempt(rc, tag + "text color", function () { it.textRange.characterAttributes.fillColor = A.colorIn(d, a.fill); });
                    if (a.stroke !== undefined) attempt(rc, tag + "text stroke", function () { it.textRange.characterAttributes.strokeColor = A.colorIn(d, a.stroke); });
                    if (a.strokeWidth !== undefined) attempt(rc, tag + "text strokeWidth", function () { it.textRange.characterAttributes.strokeWeight = a.strokeWidth; });
                } else if (!paths.length) {
                    rc.failed.push({ what: tag + "fill/stroke", error: A.kind(it) + " items have no fill or stroke of their own." });
                } else {
                    for (var pi = 0; pi < paths.length; pi++) styleNew(d, paths[pi], { fill: a.fill, stroke: a.stroke, strokeWidth: a.strokeWidth,
                        dashes: a.dashes, dashOffset: a.dashOffset, cap: a.cap, join: a.join, miterLimit: a.miterLimit }, rc);
                }
            }
            if (it.typename === "TextFrame") {
                var ca = it.textRange.characterAttributes;
                if (a.text !== undefined) attempt(rc, tag + "text", function () { it.contents = String(a.text); });
                if (a.font !== undefined) { var f = A.font(a.font); attempt(rc, tag + "font", function () { it.textRange.characterAttributes.textFont = f; }); }
                if (a.size !== undefined) attempt(rc, tag + "size", function () { it.textRange.characterAttributes.size = a.size; });
                if (a.align !== undefined) attempt(rc, tag + "align", function () { var j = A.justify(a.align); for (var p = 0; p < it.paragraphs.length; p++) it.paragraphs[p].paragraphAttributes.justification = j; });
            } else if (a.text !== undefined || a.font !== undefined || a.size !== undefined || a.align !== undefined) {
                rc.failed.push({ what: tag + "text", error: "Item " + it.uuid + " is not a text frame." });
            }
            // ---- read back
            var info = A.info(it), b2 = info.bounds;
            if (a.x !== undefined && !A.near(b2.x, a.x)) rc.mismatches.push({ what: tag + "x", want: a.x, got: b2.x });
            if (a.y !== undefined && !A.near(b2.y, a.y)) rc.mismatches.push({ what: tag + "y", want: a.y, got: b2.y });
            if (a.width !== undefined && !a.rotate && !A.near(b2.width, a.width)) rc.mismatches.push({ what: tag + "width", want: a.width, got: b2.width });
            if (a.height !== undefined && !a.rotate && !A.near(b2.height, a.height)) rc.mismatches.push({ what: tag + "height", want: a.height, got: b2.height });
            if (a.opacity !== undefined && !A.near(it.opacity, a.opacity, 0.5)) rc.mismatches.push({ what: tag + "opacity", want: a.opacity, got: r2(it.opacity) });
            if (a.name !== undefined && it.name !== a.name) rc.mismatches.push({ what: tag + "name", want: a.name, got: it.name });
            if (a.hidden !== undefined && it.hidden !== a.hidden) rc.mismatches.push({ what: tag + "hidden", want: a.hidden, got: it.hidden });
            if (a.locked === false && it.locked) rc.mismatches.push({ what: tag + "locked", want: false, got: true });
            if (it.typename === "TextFrame" && info.text) {
                if (a.text !== undefined && info.text.contents !== String(a.text).replace(/\n/g, "\r")) rc.mismatches.push({ what: tag + "text", want: a.text, got: info.text.contents });
                if (a.size !== undefined && !A.near(info.text.size, a.size, 0.05)) rc.mismatches.push({ what: tag + "size", want: a.size, got: info.text.size });
                if (a.fill !== undefined && !A.sameColor(a.fill, info.text.color)) rc.mismatches.push({ what: tag + "text color", want: a.fill, got: info.text.color });
            }
            if (a.locked === true) attempt(rc, tag + "lock", function () { it.locked = true; });
            out.push(info);
        }
        rc.items = out;
        return rc;
    };

    var MENU = {
        group: "group", ungroup: "ungroup", clippingMask: "makeMask", releaseMask: "releaseMask",
        compoundPath: "compoundPath", releaseCompound: "noCompoundPath", outlineText: "outline", expand: "expandStyle",
    };

    O.itemOp = function (a) {
        var d = A.use(a.doc), rc = receipt(), op = a.op;
        var items = A.items(d, a.items);
        var before = d.pageItems.length;
        if (op === "delete") {
            var n = items.length;
            for (var i = items.length - 1; i >= 0; i--) items[i].remove();
            rc.applied.push("deleted " + n);
            rc.itemsBefore = before; rc.itemsAfter = d.pageItems.length;
            return rc;
        }
        if (op === "duplicate") {
            var dups = [];
            for (var k = 0; k < items.length; k++) {
                var dup = items[k].duplicate();
                if (a.dx || a.dy) dup.translate(a.dx || 0, -(a.dy || 0));
                dups.push(dup);
            }
            rc.applied.push("duplicated " + dups.length);
            rc.items = []; for (var q = 0; q < dups.length; q++) rc.items.push(A.info(dups[q]));
            return rc;
        }
        if (op === "select") {
            d.selection = null; d.selection = items;
            rc.applied.push("selected " + items.length);
            rc.selected = d.selection ? d.selection.length : 0;
            if (rc.selected !== items.length) rc.mismatches.push({ what: "selection", want: items.length, got: rc.selected });
            return rc;
        }
        if (op === "align" || op === "distribute") return alignItems(d, items, a, rc);
        var cmd = MENU[op];
        if (!cmd) fail("Unknown op \"" + op + "\".", "Use group, ungroup, duplicate, delete, select, clippingMask, releaseMask, compoundPath, releaseCompound, outlineText, expand, align or distribute.");
        if (op === "clippingMask" && items.length < 2) fail("A clipping mask needs at least two items: the topmost one becomes the mask.");
        if (op === "outlineText") for (var t = 0; t < items.length; t++) if (items[t].typename !== "TextFrame") fail("Item " + items[t].uuid + " is not text.");
        d.selection = null; d.selection = items;
        app.executeMenuCommand(cmd);
        var sel = d.selection || [];
        rc.items = [];
        for (var s = 0; s < sel.length && s < 200; s++) if (sel[s].uuid !== undefined) rc.items.push(A.info(sel[s], op === "group" || op === "clippingMask" ? 1 : 0));
        // Read back: did the menu command do what it should?
        var types = {}; for (var y = 0; y < rc.items.length; y++) types[rc.items[y].type] = (types[rc.items[y].type] || 0) + 1;
        var ok = true;
        if (op === "group") ok = rc.items.length === 1 && rc.items[0].type === "group";
        else if (op === "clippingMask") ok = rc.items.length === 1 && rc.items[0].type === "clipGroup";
        else if (op === "compoundPath") ok = rc.items.length === 1 && rc.items[0].type === "compoundPath";
        else if (op === "outlineText") ok = !types.text;
        else if (op === "ungroup" || op === "releaseMask" || op === "releaseCompound") ok = rc.items.length >= items.length && d.pageItems.length !== before || rc.items.length > items.length;
        if (!ok) rc.failed.push({ what: op, error: "Illustrator ran the command, but the result is not what it should be.", got: types });
        else rc.applied.push(op);
        rc.itemsBefore = before; rc.itemsAfter = d.pageItems.length;
        return rc;
    };

    function alignItems(d, items, a, rc) {
        if (items.length < (a.op === "distribute" ? 3 : 1)) fail(a.op === "distribute" ? "Distribute needs at least three items." : "No items.");
        var to = a.to || "selection", ref;
        if (to === "artboard") ref = A.rectOut(d.artboards[d.artboards.getActiveArtboardIndex()].artboardRect);
        else {
            var l = 1e9, t = 1e9, r = -1e9, b = -1e9;
            for (var i = 0; i < items.length; i++) { var bb = A.boundsOf(items[i]); l = Math.min(l, bb.x); t = Math.min(t, bb.y); r = Math.max(r, bb.x + bb.width); b = Math.max(b, bb.y + bb.height); }
            ref = { x: l, y: t, width: r - l, height: b - t };
        }
        var how = a.how;
        if (a.op === "align") {
            for (var k = 0; k < items.length; k++) {
                var ib = A.boundsOf(items[k]), x = ib.x, y = ib.y;
                if (how === "left") x = ref.x; else if (how === "right") x = ref.x + ref.width - ib.width; else if (how === "hcenter") x = ref.x + (ref.width - ib.width) / 2;
                else if (how === "top") y = ref.y; else if (how === "bottom") y = ref.y + ref.height - ib.height; else if (how === "vcenter") y = ref.y + (ref.height - ib.height) / 2;
                else fail("Use how: left, hcenter, right, top, vcenter or bottom.");
                A.moveTo(items[k], x, y);
            }
        } else {
            var horiz = how !== "vertical";
            var sorted = items.slice(0).sort(function (p, q) { var pb = A.boundsOf(p), qb = A.boundsOf(q); return horiz ? pb.x - qb.x : pb.y - qb.y; });
            var total = 0; for (var s = 0; s < sorted.length; s++) { var sb = A.boundsOf(sorted[s]); total += horiz ? sb.width : sb.height; }
            var span = horiz ? ref.width : ref.height, gap = (span - total) / (sorted.length - 1), pos = horiz ? ref.x : ref.y;
            for (var m = 0; m < sorted.length; m++) {
                var mb = A.boundsOf(sorted[m]);
                if (horiz) A.moveTo(sorted[m], pos, mb.y); else A.moveTo(sorted[m], mb.x, pos);
                pos += (horiz ? mb.width : mb.height) + gap;
            }
        }
        rc.applied.push(a.op + " " + how + " to " + to);
        rc.items = []; for (var z = 0; z < items.length; z++) rc.items.push({ uuid: items[z].uuid, bounds: A.boundsOf(items[z]) });
        return rc;
    }

    var PATHFINDER = {
        unite: "Live Pathfinder Add", minusFront: "Live Pathfinder Subtract", intersect: "Live Pathfinder Intersect",
        exclude: "Live Pathfinder Exclude", divide: "Live Pathfinder Divide", minusBack: "Live Pathfinder Minus Back",
        trim: "Live Pathfinder Trim", merge: "Live Pathfinder Merge", crop: "Live Pathfinder Crop", outline: "Live Pathfinder Outline",
    };

    O.pathfinder = function (a) {
        var d = A.use(a.doc), rc = receipt();
        var cmd = PATHFINDER[a.op];
        if (!cmd) fail("Unknown pathfinder op \"" + a.op + "\".", "Use unite, minusFront, intersect, exclude, divide, minusBack, trim, merge, crop or outline.");
        var items = A.items(d, a.items);
        if (items.length < 2) fail("Pathfinder needs at least two items.");
        // Pathfinder effects act on a group (on loose items Illustrator warns and may do nothing).
        var host = items[0].parent;
        var g = host.groupItems.add();
        g.move(items[0], ElementPlacement.PLACEBEFORE);
        for (var i = items.length - 1; i >= 0; i--) items[i].move(g, ElementPlacement.PLACEATBEGINNING);
        d.selection = null; d.selection = [g];
        app.executeMenuCommand(cmd);
        app.executeMenuCommand("expandStyle");
        var res = d.selection && d.selection.length ? d.selection[0] : null;
        if (!res) { rc.failed.push({ what: a.op, error: "Nothing came out of the pathfinder operation." }); return rc; }
        // A one-shape result comes back as a group of one: unwrap it.
        if (res.typename === "GroupItem" && res.pageItems.length === 1 && a.op !== "divide" && a.op !== "trim" && a.op !== "merge" && a.op !== "outline") {
            var only = res.pageItems[0]; only.move(res, ElementPlacement.PLACEBEFORE); res.remove(); res = only;
        }
        if (a.name) res.name = a.name;
        d.selection = null; d.selection = [res];
        var pieces = res.typename === "GroupItem" ? res.pageItems.length : 1;
        if (pieces === 0) rc.failed.push({ what: a.op, error: "The result is empty (the shapes may not overlap)." });
        else rc.applied.push(a.op);
        rc.item = A.info(res, 1);
        rc.pieces = pieces;
        if ((a.op === "unite" || a.op === "merge") && pieces > 1) rc.note = "The result has " + pieces + " separate pieces: some shapes don't overlap, so they could not be joined.";
        return rc;
    };

    // ------------------------------------------------------------ color
    O.color = function (a) {
        var d = A.use(a.doc), rc = receipt(), op = a.op;
        function swatchList() {
            var out = [];
            for (var i = 0; i < d.swatches.length && i < 300; i++) out.push({ name: d.swatches[i].name, color: A.colorOut(d.swatches[i].color) });
            return out;
        }
        if (op === "listSwatches") return { swatches: swatchList(), gradients: (function () { var g = []; for (var i = 0; i < d.gradients.length; i++) g.push(d.gradients[i].name); return g; })() };
        if (op === "addSwatch") {
            var sw = d.swatches.add(); sw.name = a.name; sw.color = A.colorIn(d, a.color);
            rc.applied.push("added swatch " + a.name);
            var got = A.colorOut(d.swatches.getByName(a.name).color);
            if (!A.sameColor(a.color, got)) rc.mismatches.push({ what: "color", want: a.color, got: got });
            rc.swatch = { name: a.name, color: got };
            return rc;
        }
        if (op === "deleteSwatch") {
            var s; try { s = d.swatches.getByName(a.name); } catch (e) { fail("No swatch named \"" + a.name + "\"."); }
            s.remove(); rc.applied.push("deleted swatch " + a.name); return rc;
        }
        if (op === "gradient") {
            if (!a.stops || a.stops.length < 2) fail("A gradient needs at least two stops: [{color, at}] with at from 0 to 100.");
            var gr = d.gradients.add();
            if (a.name) gr.name = a.name;
            gr.type = a.radial ? GradientType.RADIAL : GradientType.LINEAR;
            // Default positions follow the given order; then sort by position (stable).
            var stops = [];
            for (var k = 0; k < a.stops.length; k++) stops.push({ color: a.stops[k].color, at: a.stops[k].at === undefined ? k * 100 / (a.stops.length - 1) : a.stops[k].at, i: k });
            stops.sort(function (p, q) { return p.at - q.at || p.i - q.i; });
            while (gr.gradientStops.length < stops.length) gr.gradientStops.add();
            // Stop indexes don't follow position: map positions onto the stops in their
            // current order so none crosses another while it moves, then color by order.
            var byRamp = function () {
                var o = [];
                for (var j = 0; j < gr.gradientStops.length; j++) o.push(j);
                o.sort(function (p, q) { return gr.gradientStops[p].rampPoint - gr.gradientStops[q].rampPoint || p - q; });
                return o;
            };
            var ord = byRamp();
            for (var k2 = 0; k2 < stops.length; k2++) gr.gradientStops[ord[k2]].rampPoint = stops[k2].at;
            ord = byRamp();
            for (var k3 = 0; k3 < stops.length; k3++) gr.gradientStops[ord[k3]].color = A.colorIn(d, stops[k3].color);
            rc.applied.push("created gradient " + gr.name);
            rc.gradient = { name: gr.name, stops: [] };
            ord = byRamp();
            for (var z = 0; z < ord.length; z++) rc.gradient.stops.push({ at: r2(gr.gradientStops[ord[z]].rampPoint), color: A.colorOut(gr.gradientStops[ord[z]].color) });
            var rgbDoc = d.documentColorSpace === DocumentColorSpace.RGB;
            if (rc.gradient.stops.length !== stops.length) rc.mismatches.push({ what: "stops", want: stops.length, got: rc.gradient.stops.length });
            for (var w = 0; w < stops.length && w < rc.gradient.stops.length; w++) {
                var want = stops[w].color, got = rc.gradient.stops[w].color;
                var bad = !A.near(rc.gradient.stops[w].at, stops[w].at, 0.5) || !A.sameColor(want, got) || (rgbDoc && typeof want === "string" && typeof got !== "string");
                if (bad) rc.mismatches.push({ what: "stop " + w, want: { at: stops[w].at, color: want }, got: rc.gradient.stops[w] });
            }
            if (a.items) {
                var gc = new GradientColor(); gc.gradient = gr;
                var targets = A.items(d, a.items);
                for (var t = 0; t < targets.length; t++) {
                    var p = A.firstPath(targets[t]);
                    if (!p) { rc.failed.push({ what: targets[t].uuid, error: "not a path" }); continue; }
                    p.filled = true; p.fillColor = gc;
                    if (a.angle) { try { p.rotate(a.angle, false, false, true, false, Transformation.CENTER); } catch (e2) {} }
                    var fc = A.colorOut(p.fillColor);
                    if (!fc || fc.gradient !== gr.name) rc.mismatches.push({ what: targets[t].uuid, want: { gradient: gr.name }, got: fc });
                    else rc.applied.push("filled " + targets[t].uuid);
                }
            }
            return rc;
        }
        if (op === "replace") {
            var from = String(a.from).toLowerCase(), to = A.colorIn(d, a.to), changed = 0;
            for (var i = 0; i < d.pathItems.length; i++) {
                var pi = d.pathItems[i];
                if (pi.locked || pi.layer.locked) continue;
                if (pi.filled && A.sameColor(from, A.colorOut(pi.fillColor))) { pi.fillColor = to; changed++; }
                if (a.strokes !== false && pi.stroked && A.sameColor(from, A.colorOut(pi.strokeColor))) { pi.strokeColor = to; changed++; }
            }
            for (var j = 0; j < d.textFrames.length; j++) {
                var tf = d.textFrames[j];
                if (tf.locked || tf.layer.locked) continue;
                try { if (A.sameColor(from, A.colorOut(tf.textRange.characterAttributes.fillColor))) { tf.textRange.characterAttributes.fillColor = to; changed++; } } catch (e3) {}
            }
            if (!changed) rc.failed.push({ what: "replace", error: "No unlocked fill, stroke or text uses " + a.from + " (only exact RGB matches are replaced)." });
            else rc.applied.push("replaced " + changed);
            rc.changed = changed;
            return rc;
        }
        fail("Unknown color op \"" + op + "\".", "Use listSwatches, addSwatch, deleteSwatch, gradient or replace.");
    };

    // ------------------------------------------------------------ history
    O.history = function (a) {
        A.doc();
        var n = a.steps || 1, done = 0;
        for (var i = 0; i < n; i++) {
            try { if (a.op === "redo") app.redo(); else app.undo(); done++; } catch (e) { break; }
        }
        var rc = receipt();
        if (!done) rc.failed.push({ what: a.op, error: "Nothing to " + a.op + "." });
        else rc.applied.push(a.op + " x" + done);
        rc.steps = done;
        return rc;
    };

    return O;
})();
