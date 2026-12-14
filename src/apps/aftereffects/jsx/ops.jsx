// adobe-mcp-server: After Effects operations (ExtendScript / ES3).
// Each op takes one args object and returns a JSON-able value.
// Writes read their result back so the agent gets the real state, not a guess.

var AEMCP_OPS = (function (A) {
    var O = {};
    var round = A.round;

    // ------------------------------------------------------------ reading
    O.status = function () {
        var p = app.project;
        var active = p.activeItem;
        return {
            appVersion: app.version,
            buildName: app.buildName,
            language: String(app.isoLanguage),
            namesTip: String(app.isoLanguage).indexOf("en") === 0 ? undefined : "After Effects is not in English: property and effect names are localized. Prefer matchNames (shown by ae_layer_info / ae_list_effects), e.g. \"ADBE Transform Group/ADBE Position\".",
            projectPath: p.file ? p.file.fsName : null,
            projectName: p.file ? p.file.name : "Untitled Project",
            numItems: p.numItems,
            bitsPerChannel: p.bitsPerChannel,
            activeComp: (active instanceof CompItem) ? { id: active.id, name: active.name } : null,
            renderQueueItems: p.renderQueue.numItems
        };
    };

    O.projectOverview = function (args) {
        var p = app.project, out = { comps: [], footage: [], folders: [] };
        var include = args.include || "comps";
        var offset = args.offset || 0, limit = args.limit || 200, seen = 0, more = false;
        for (var i = 1; i <= p.numItems; i++) {
            var it0 = p.item(i), t0 = A.itemType(it0);
            if (include !== "all" && t0 !== "comp") continue;
            seen++;
            if (seen <= offset) continue;
            if (seen > offset + limit) { more = true; continue; }
            var it = p.item(i), t = A.itemType(it);
            var parent = it.parentFolder && it.parentFolder !== p.rootFolder ? it.parentFolder.name : null;
            if (t === "comp") {
                var c = A.compSummary(it);
                c.folder = parent;
                out.comps.push(c);
            } else if (t === "folder") {
                if (include === "all") out.folders.push({ id: it.id, name: it.name, folder: parent, numItems: it.numItems });
            } else if (include === "all") {
                var f = { id: it.id, name: it.name, type: t, folder: parent };
                try { f.width = it.width; f.height = it.height; f.duration = round(it.duration); } catch (e) {}
                if (it.file) f.path = it.file.fsName;
                if (it.footageMissing) f.missing = true;
                out.footage.push(f);
            }
        }
        out.counts = { matching: seen, returned: out.comps.length + out.footage.length + out.folders.length, items: p.numItems };
        if (more) out.nextOffset = offset + limit;
        return out;
    };

    O.compInfo = function (args) {
        var c = A.findComp(args.comp);
        var info = A.compSummary(c);
        info.time = round(c.time);
        info.layers = [];
        var offset = args.offset || 0, limit = args.limit || 100;
        var last = Math.min(c.numLayers, offset + limit);
        for (var i = offset + 1; i <= last; i++) info.layers.push(A.layerSummary(c.layer(i), !!args.brief));
        if (last < c.numLayers) info.nextOffset = last;
        var sel = c.selectedLayers;
        if (sel.length) { info.selected = []; for (var j = 0; j < sel.length; j++) info.selected.push(sel[j].index); }
        var mk = c.markerProperty;
        if (mk && mk.numKeys) {
            info.markers = [];
            for (var k = 1; k <= mk.numKeys; k++) info.markers.push({ time: round(mk.keyTime(k)), comment: mk.keyValue(k).comment });
        }
        return info;
    };

    O.layerInfo = function (args) {
        var c = A.findComp(args.comp);
        var l = A.findLayer(c, args.layer);
        var out = A.layerSummary(l);
        var depth = args.depth || 4;
        var groups = args.groups;
        out.properties = [];
        for (var i = 1; i <= l.numProperties; i++) {
            var g = l.property(i);
            if (groups && !inList(groups, g.name) && !inList(groups, g.matchName)) continue;
            var d = A.describeProperty(g, 0, depth, !!args.onlyChanged);
            if (d) out.properties.push(d);
        }
        return out;
    };

    function inList(list, v) { for (var i = 0; i < list.length; i++) if (list[i] === v) return true; return false; }

    O.listEffects = function (args) {
        var q = args.search ? String(args.search).toLowerCase() : null;
        var cat = args.category ? String(args.category).toLowerCase() : null;
        var out = [], limit = args.limit || 50, total = 0, all = A.effects();
        for (var i = 0; i < all.length; i++) {
            var e = all[i];
            if (q && e.displayName.toLowerCase().indexOf(q) < 0 && e.matchName.toLowerCase().indexOf(q) < 0) continue;
            if (cat && String(e.category).toLowerCase().indexOf(cat) < 0) continue;
            total++;
            if (out.length < limit) out.push({ name: e.displayName, matchName: e.matchName, category: e.category });
        }
        return { total: total, effects: out };
    };

    // ------------------------------------------------------------- comps
    O.createComp = function (args) {
        var bg = args.bgColor !== undefined ? A.color(args.bgColor) : null;
        var c = app.project.items.addComp(args.name, args.width || 1920, args.height || 1080, args.pixelAspect || 1, args.duration || 10, args.frameRate || 30);
        if (bg) c.bgColor = bg;
        if (args.open !== false) c.openInViewer();
        return A.compSummary(c);
    };

    O.setComp = function (args) {
        var c = A.findComp(args.comp);
        var s = args.settings || {};
        if (s.name !== undefined) c.name = s.name;
        if (s.width !== undefined) c.width = s.width;
        if (s.height !== undefined) c.height = s.height;
        if (s.duration !== undefined) c.duration = s.duration;
        if (s.frameRate !== undefined) c.frameRate = s.frameRate;
        if (s.bgColor !== undefined) c.bgColor = A.color(s.bgColor);
        if (s.workArea !== undefined) { c.workAreaStart = s.workArea[0]; c.workAreaDuration = s.workArea[1] - s.workArea[0]; }
        if (s.time !== undefined) c.time = s.time;
        if (s.motionBlur !== undefined) c.motionBlur = s.motionBlur;
        if (s.open) c.openInViewer();
        var out = A.compSummary(c), mism = [];
        var checks = { width: c.width, height: c.height, duration: c.duration, frameRate: c.frameRate, time: c.time };
        for (var k in checks) if (s[k] !== undefined && !A.same(s[k], checks[k])) mism.push({ setting: k, requested: s[k], actual: round(checks[k]) });
        if (s.name !== undefined && c.name !== s.name) mism.push({ setting: "name", requested: s.name, actual: c.name });
        if (mism.length) out.mismatches = mism;
        out.time = round(c.time);
        return out;
    };

    // ------------------------------------------------------------ layers
    function addShapeContents(layer, shape) {
        var root = layer.property("ADBE Root Vectors Group");
        var group = root.addProperty("ADBE Vector Group");
        group.name = shape.name || ({ rect: "Rectangle", ellipse: "Ellipse", polygon: "Polygon", star: "Star" })[shape.kind || "rect"] || "Shape";
        var kind = shape.kind || "rect";
        var size = shape.size || [400, 400];
        var gIdx = group.propertyIndex;
        var contents = function () { return root.property(gIdx).property("ADBE Vectors Group"); };
        if (kind === "rect") {
            var r = contents().addProperty("ADBE Vector Shape - Rect");
            r.property("ADBE Vector Rect Size").setValue(size);
            if (shape.roundness) contents().property(1).property("ADBE Vector Rect Roundness").setValue(shape.roundness);
        } else if (kind === "ellipse") {
            contents().addProperty("ADBE Vector Shape - Ellipse").property("ADBE Vector Ellipse Size").setValue(size);
        } else if (kind === "polygon" || kind === "star") {
            var s = contents().addProperty("ADBE Vector Shape - Star");
            s.property("ADBE Vector Star Type").setValue(kind === "star" ? 1 : 2);
            contents().property(1).property("ADBE Vector Star Points").setValue(shape.points || (kind === "star" ? 5 : 6));
            contents().property(1).property("ADBE Vector Star Outer Radius").setValue(shape.radius || size[0] / 2);
            if (kind === "star") contents().property(1).property("ADBE Vector Star Inner Radius").setValue(shape.innerRadius || (shape.radius || size[0] / 2) / 2);
        } else {
            A.fail("Unknown shape kind \"" + kind + "\".", "Use rect, ellipse, polygon or star.");
        }
        if (shape.fill !== null) {
            var fill = contents().addProperty("ADBE Vector Graphic - Fill");
            fill.property("ADBE Vector Fill Color").setValue(A.color(shape.fill || "#ffffff", true));
        }
        if (shape.stroke) {
            var st = contents().addProperty("ADBE Vector Graphic - Stroke");
            st.property("ADBE Vector Stroke Color").setValue(A.color(shape.stroke, true));
            contents().property(contents().numProperties).property("ADBE Vector Stroke Width").setValue(shape.strokeWidth || 4);
        }
    }

    O.addLayer = function (args) {
        var c = A.findComp(args.comp);
        var type = args.type, l;
        if (type === "text") {
            l = args.boxSize ? c.layers.addBoxText(args.boxSize, args.text || "Text") : c.layers.addText(args.text || "Text");
            var srcProp = l.property("ADBE Text Properties").property("ADBE Text Document");
            var style = args.style || {};
            if (style.text === undefined) style.text = args.text || "Text";
            if (style.justification === undefined) style.justification = "center";
            srcProp.setValue(A.toPropValue(srcProp, style));
        } else if (type === "solid" || type === "adjustment") {
            l = c.layers.addSolid(A.color(args.color || (type === "adjustment" ? "#ffffff" : "#808080")), args.name || (type === "adjustment" ? "Adjustment Layer" : "Solid"), args.width || c.width, args.height || c.height, c.pixelAspect, c.duration);
            if (type === "adjustment") l.adjustmentLayer = true;
        } else if (type === "shape") {
            l = c.layers.addShape();
            addShapeContents(l, args.shape || {});
        } else if (type === "null") {
            l = c.layers.addNull(c.duration);
        } else if (type === "camera") {
            l = c.layers.addCamera(args.name || "Camera", [c.width / 2, c.height / 2]);
        } else if (type === "light") {
            l = c.layers.addLight(args.name || "Light", [c.width / 2, c.height / 2]);
            var lt = { parallel: LightType.PARALLEL, spot: LightType.SPOT, point: LightType.POINT, ambient: LightType.AMBIENT };
            if (args.lightType) l.lightType = lt[args.lightType];
        } else if (type === "footage") {
            var item = app.project.itemByID(args.itemId);
            if (!item) A.fail("No project item with id " + args.itemId + ".", "Import it first with ae_import, or use ae_project_overview include=all.");
            l = c.layers.add(item);
        } else {
            A.fail("Unknown layer type \"" + type + "\".");
        }
        if (args.name && type !== "solid" && type !== "adjustment" && type !== "camera" && type !== "light") l.name = args.name;
        if (args.position) l.property("ADBE Transform Group").property("ADBE Position").setValue(args.position);
        if (args.startTime !== undefined) l.startTime = args.startTime;
        if (args.inPoint !== undefined) l.inPoint = args.inPoint;
        if (args.outPoint !== undefined) l.outPoint = args.outPoint;
        if (args.threeD) l.threeDLayer = true;
        if (args.index && args.index !== 1) l.moveAfter(c.layer(args.index));
        return A.layerSummary(l);
    };

    var BLEND = null;
    function blendMode(name) {
        if (!BLEND) BLEND = { normal: BlendingMode.NORMAL, add: BlendingMode.ADD, screen: BlendingMode.SCREEN, multiply: BlendingMode.MULTIPLY, overlay: BlendingMode.OVERLAY, softLight: BlendingMode.SOFT_LIGHT, hardLight: BlendingMode.HARD_LIGHT, colorDodge: BlendingMode.COLOR_DODGE, colorBurn: BlendingMode.COLOR_BURN, darken: BlendingMode.DARKEN, lighten: BlendingMode.LIGHTEN, difference: BlendingMode.DIFFERENCE, color: BlendingMode.COLOR, luminosity: BlendingMode.LUMINOSITY, hue: BlendingMode.HUE, saturation: BlendingMode.SATURATION };
        if (!BLEND[name]) A.fail("Unknown blending mode \"" + name + "\".");
        return BLEND[name];
    }

    // Layer attributes + any number of property values, each read back.
    O.setLayer = function (args) {
        var c = A.findComp(args.comp);
        var l = A.findLayer(c, args.layer);
        var at = args.attributes || {}, report = { layer: { index: l.index, id: l.id, name: l.name }, applied: [], failed: [] };
        function attr(key, fn) {
            if (at[key] === undefined) return;
            try { fn(at[key]); report.applied.push({ attribute: key, value: readAttr(l, key) }); }
            catch (e) { report.failed.push({ attribute: key, error: String(e.message || e) }); }
        }
        attr("name", function (v) { l.name = v; });
        attr("enabled", function (v) { l.enabled = v; });
        attr("solo", function (v) { l.solo = v; });
        attr("shy", function (v) { l.shy = v; });
        attr("locked", function (v) { l.locked = v; });
        attr("label", function (v) { l.label = v; });
        attr("startTime", function (v) { l.startTime = v; });
        attr("inPoint", function (v) { l.inPoint = v; });
        attr("outPoint", function (v) { l.outPoint = v; });
        attr("threeD", function (v) { l.threeDLayer = v; });
        attr("motionBlur", function (v) { l.motionBlur = v; });
        attr("blendingMode", function (v) { l.blendingMode = blendMode(v); });
        attr("parent", function (v) { l.parent = (v === null) ? null : A.findLayer(c, v); });
        var props = args.properties || {};
        for (var path in props) {
            if (!props.hasOwnProperty(path)) continue;
            try {
                var p = A.findProperty(l, path);
                if (p.numKeys > 0 && !args.overrideKeyframes) A.fail("\"" + path + "\" has keyframes; setting a static value would be ignored.", "Use ae_keyframes, or pass overrideKeyframes: true to remove them first.");
                if (p.numKeys > 0) while (p.numKeys > 0) p.removeKey(1);
                p.setValue(A.toPropValue(p, props[path]));
                var got = A.readValue(p.value);
                if (p.propertyValueType !== PropertyValueType.COLOR && !A.same(props[path], got)) {
                    report.mismatches = report.mismatches || [];
                    report.mismatches.push({ property: path, requested: props[path], actual: got, note: "After Effects stored a different value (clamped or out of range?)." });
                }
                report.applied.push({ property: path, value: got });
            } catch (e) {
                report.failed.push({ property: path, error: String(e.message || e), hint: e.hint });
            }
        }
        return report;
    };

    function readAttr(l, key) {
        switch (key) {
            case "threeD": return l.threeDLayer;
            case "blendingMode": return A.enumName(BlendingMode, l.blendingMode);
            case "parent": return l.parent ? l.parent.index : null;
            default: var v = l[key]; return typeof v === "number" ? round(v) : v;
        }
    }

    // ---------------------------------------------------------- animation
    O.setKeyframes = function (args) {
        var c = A.findComp(args.comp);
        var l = A.findLayer(c, args.layer);
        var p = A.findProperty(l, args.property);
        if (!p.canVaryOverTime) A.fail("\"" + args.property + "\" cannot be animated.");
        if (args.replace) while (p.numKeys > 0) p.removeKey(1);
        var kfs = args.keyframes, dims = A.easeDims(p), done = [];
        for (var i = 0; i < kfs.length; i++) {
            var k = kfs[i];
            var idx = p.addKey(k.time);
            p.setValueAtKey(idx, A.toPropValue(p, k.value));
            var interp = k.interpolation || args.interpolation || "ease";
            if (interp === "hold") {
                p.setInterpolationTypeAtKey(idx, KeyframeInterpolationType.HOLD, KeyframeInterpolationType.HOLD);
            } else if (interp === "linear") {
                p.setInterpolationTypeAtKey(idx, KeyframeInterpolationType.LINEAR, KeyframeInterpolationType.LINEAR);
            } else {
                var inInf = k.easeIn !== undefined ? k.easeIn : (interp === "easeOut" ? 0.1 : 33.33);
                var outInf = k.easeOut !== undefined ? k.easeOut : (interp === "easeIn" ? 0.1 : 33.33);
                var ei = [], eo = [];
                for (var d = 0; d < dims; d++) { ei.push(new KeyframeEase(0, Math.max(0.1, inInf))); eo.push(new KeyframeEase(0, Math.max(0.1, outInf))); }
                p.setInterpolationTypeAtKey(idx, KeyframeInterpolationType.BEZIER, KeyframeInterpolationType.BEZIER);
                p.setTemporalEaseAtKey(idx, ei, eo);
            }
        }
        for (var j = 1; j <= p.numKeys; j++) done.push({ time: round(p.keyTime(j)), value: A.readValue(p.keyValue(j)) });
        var mism = [];
        for (var m = 0; m < kfs.length; m++) {
            var ki = p.numKeys ? p.nearestKeyIndex(kfs[m].time) : 0;
            if (!ki || Math.abs(p.keyTime(ki) - kfs[m].time) > 0.5 / c.frameRate) { mism.push({ time: kfs[m].time, problem: "no keyframe at this time" }); continue; }
            var kv = A.readValue(p.keyValue(ki));
            if (p.propertyValueType !== PropertyValueType.COLOR && !A.same(kfs[m].value, kv)) mism.push({ time: kfs[m].time, requested: kfs[m].value, actual: kv });
        }
        var res = { layer: l.name, property: p.name, numKeys: p.numKeys, keyframes: done };
        if (mism.length) res.mismatches = mism;
        if (p.numKeys > 60) { res.keyframes = done.slice(0, 60); res.keyframesTruncated = p.numKeys; }
        return res;
    };

    O.setExpression = function (args) {
        var c = A.findComp(args.comp);
        var l = A.findLayer(c, args.layer);
        var p = A.findProperty(l, args.property);
        if (!p.canSetExpression) A.fail("\"" + args.property + "\" does not accept expressions.");
        p.expression = args.expression || "";
        p.expressionEnabled = !!args.expression;
        var out = { layer: l.name, property: p.name, expression: p.expression, enabled: p.expressionEnabled };
        // Reading the value forces evaluation so expressionError is populated.
        try { out.valueNow = A.readValue(p.valueAtTime(c.time, false)); } catch (e) {}
        if (p.expressionError) out.expressionError = p.expressionError;
        return out;
    };

    O.addMarkers = function (args) {
        var c = A.findComp(args.comp);
        var target = args.layer !== undefined ? A.findLayer(c, args.layer).property("ADBE Marker") : c.markerProperty;
        var list = args.markers, before = target.numKeys;
        for (var i = 0; i < list.length; i++) {
            var m = new MarkerValue(list[i].comment || "");
            if (list[i].duration) m.duration = list[i].duration;
            target.setValueAtTime(list[i].time, m);
        }
        var out = { numMarkers: target.numKeys, added: target.numKeys - before };
        // Two markers at the same time replace each other: say so instead of claiming all were added.
        if (out.added < list.length) out.mismatches = [{ problem: (list.length - out.added) + " marker(s) replaced an existing marker at the same time" }];
        return out;
    };

    // ------------------------------------------------------------ effects
    function resolveEffect(ref) {
        var all = A.effects();
        for (var i = 0; i < all.length; i++) if (all[i].matchName === ref) return ref;
        var lower = String(ref).toLowerCase();
        for (var j = 0; j < all.length; j++) if (all[j].displayName.toLowerCase() === lower) return all[j].matchName;
        A.fail("Effect \"" + ref + "\" is not installed.", "Use ae_list_effects to search installed effects.");
    }

    O.addEffect = function (args) {
        var c = A.findComp(args.comp);
        var l = A.findLayer(c, args.layer);
        var parade = l.property("ADBE Effect Parade");
        if (!parade) A.fail("Layer \"" + l.name + "\" cannot take effects.");
        var match = resolveEffect(args.effect);
        if (!parade.canAddProperty(match)) A.fail("Effect \"" + args.effect + "\" cannot be added to this layer.");
        var fx = parade.addProperty(match);
        var fxIndex = fx.propertyIndex;
        if (args.name) fx.name = args.name;
        var report = { effect: { index: fxIndex, name: fx.name, matchName: match }, applied: [], failed: [] };
        var s = args.settings || {};
        for (var key in s) {
            if (!s.hasOwnProperty(key)) continue;
            try {
                var p = A.findProperty(parade.property(fxIndex), key);
                p.setValue(A.toPropValue(p, s[key]));
                var pv = A.readValue(p.value);
                if (p.propertyValueType !== PropertyValueType.COLOR && !A.same(s[key], pv)) {
                    report.mismatches = report.mismatches || [];
                    report.mismatches.push({ parameter: key, requested: s[key], actual: pv });
                }
                report.applied.push({ parameter: key, value: pv });
            } catch (e) {
                report.failed.push({ parameter: key, error: String(e.message || e) });
            }
        }
        if (args.listParameters !== false) {
            report.parameters = [];
            var eff = parade.property(fxIndex);
            for (var i = 1; i <= eff.numProperties; i++) {
                var pp = eff.property(i);
                if (pp.propertyType !== PropertyType.PROPERTY || pp.propertyValueType === PropertyValueType.NO_VALUE) continue;
                var v = null; try { v = A.readValue(pp.value); } catch (e2) {}
                report.parameters.push({ name: pp.name, value: v });
            }
        }
        return report;
    };

    // ------------------------------------------------------- layer edits
    O.layerOps = function (args) {
        var c = A.findComp(args.comp);
        var op = args.op, res = {};
        if (op === "precompose") {
            var idx = [];
            for (var i = 0; i < args.layers.length; i++) idx.push(A.findLayer(c, args.layers[i]).index);
            var nc = c.layers.precompose(idx, args.name || "Precomp", args.moveAllAttributes !== false);
            return { precomp: A.compSummary(nc) };
        }
        var l = A.findLayer(c, args.layer);
        if (op === "duplicate") { var d = l.duplicate(); if (args.name) d.name = args.name; res = A.layerSummary(d); }
        else if (op === "delete") { var nm = l.name; l.remove(); res = { deleted: nm, numLayers: c.numLayers }; }
        else if (op === "moveTo") { if (args.index === 1) l.moveToBeginning(); else if (args.index >= c.numLayers) l.moveToEnd(); else l.moveBefore(c.layer(args.index)); res = A.layerSummary(l); }
        else if (op === "select") { for (var j = 1; j <= c.numLayers; j++) c.layer(j).selected = false; l.selected = true; res = A.layerSummary(l); }
        else if (op === "trackMatte") {
            var matte = A.findLayer(c, args.matteLayer);
            var types = { alpha: TrackMatteType.ALPHA, alphaInverted: TrackMatteType.ALPHA_INVERTED, luma: TrackMatteType.LUMA, lumaInverted: TrackMatteType.LUMA_INVERTED };
            if (l.setTrackMatte) l.setTrackMatte(matte, types[args.matteType || "alpha"]);
            else A.fail("Track matte API needs After Effects 2023 (23.0) or newer.");
            res = A.layerSummary(l);
        }
        else A.fail("Unknown op \"" + op + "\".");
        return res;
    };

    // ------------------------------------------------- workarounds (no direct API)
    // Split: what Edit > Split Layer does (the later half lands on top), without the menu.
    O.splitLayer = function (args) {
        var c = A.findComp(args.comp), l = A.findLayer(c, args.layer);
        var t = args.time !== undefined ? args.time : c.time;
        var fd = c.frameDuration;
        t = Math.round(t / fd) * fd;
        if (t <= l.inPoint + fd / 2 || t >= l.outPoint - fd / 2) A.fail("Time " + round(t) + "s is not inside the layer (" + round(l.inPoint) + "s to " + round(l.outPoint) + "s).");
        var origOut = l.outPoint;
        var d = l.duplicate();
        l.outPoint = t;
        d.inPoint = t;
        d.outPoint = origOut;
        if (args.name) d.name = args.name;
        var mism = [];
        if (Math.abs(l.outPoint - t) > fd / 2) mism.push({ layer: l.name, field: "outPoint", requested: round(t), actual: round(l.outPoint) });
        if (Math.abs(d.inPoint - t) > fd / 2) mism.push({ layer: d.name, field: "inPoint", requested: round(t), actual: round(d.inPoint) });
        if (Math.abs(d.outPoint - origOut) > fd / 2) mism.push({ layer: d.name, field: "outPoint", requested: round(origOut), actual: round(d.outPoint) });
        var out = { first: A.layerSummary(l, true), second: A.layerSummary(d, true), applied: ["split at " + round(t) + "s"] };
        if (mism.length) out.mismatches = mism;
        return out;
    };

    // Sequence Layers: place layers one after another, optionally overlapping.
    O.sequenceLayers = function (args) {
        var c = A.findComp(args.comp), list = [];
        for (var i = 0; i < args.layers.length; i++) list.push(A.findLayer(c, args.layers[i]));
        var t = args.start !== undefined ? args.start : list[0].inPoint;
        var overlap = args.overlap || 0, out = [], mism = [];
        for (var j = 0; j < list.length; j++) {
            var l = list[j], len = l.outPoint - l.inPoint;
            l.startTime += t - l.inPoint;   // moves in and out points together
            if (Math.abs(l.inPoint - t) > c.frameDuration / 2) mism.push({ layer: l.name, requested: round(t), actual: round(l.inPoint) });
            out.push({ index: l.index, name: l.name, inPoint: round(l.inPoint), outPoint: round(l.outPoint) });
            t += len - overlap;
        }
        var res = { layers: out, applied: ["sequenced " + list.length + " layers"] };
        if (mism.length) res.mismatches = mism;
        return res;
    };

    // Layer styles: turn one on (the scripting route first, then the menu command by its
    // language-independent id) and return its properties so they can be set with ae_set_layer.
    var STYLES = { dropShadow: 9000, innerShadow: 9001, outerGlow: 9002, innerGlow: 9003, bevelEmboss: 9004, satin: 9005, colorOverlay: 9006, gradientOverlay: 9007, stroke: 9008 };
    var STYLE_KEYS = { dropShadow: "dropShadow", innerShadow: "innerShadow", outerGlow: "outerGlow", innerGlow: "innerGlow", bevelEmboss: "bevelEmboss", satin: "chromeFX", colorOverlay: "solidFill", gradientOverlay: "gradientFill", stroke: "frameFX" };
    function styleGroup(l, key) {
        var g = l.property("ADBE Layer Styles");
        if (!g) return null;
        try { return g.property(key + "/enabled"); } catch (e) { return null; }
    }
    function styleProps(sg) {
        var out = [];
        if (!sg) return out;
        for (var i = 1; i <= sg.numProperties; i++) {
            var p = sg.property(i), o = { name: p.name, matchName: p.matchName };
            try { if (p.propertyValueType !== PropertyValueType.NO_VALUE) o.value = A.readValue ? A.readValue(p.value) : p.value; } catch (e) {}
            out.push(o);
        }
        return out;
    }
    O.layerStyle = function (args) {
        var c = A.findComp(args.comp), l = A.findLayer(c, args.layer);
        var key = STYLE_KEYS[args.style];
        if (!key) A.fail("Unknown style \"" + args.style + "\".");
        var on = args.enabled !== false, how = null;
        var sg = styleGroup(l, key);
        if (on) {
            try { if (sg && sg.canSetEnabled) { sg.enabled = true; how = "enabled"; } } catch (e) {}
            sg = styleGroup(l, key);
            if (!sg || !sg.enabled || sg.numProperties === 0) {
                // Menu command: needs the comp open and only this layer selected.
                c.openInViewer();
                for (var i = 1; i <= c.numLayers; i++) c.layer(i).selected = false;
                l.selected = true;
                app.executeCommand(STYLES[args.style]);
                how = "menu command " + STYLES[args.style];
                sg = styleGroup(l, key);
            }
        } else if (sg && sg.canSetEnabled) { sg.enabled = false; how = "disabled"; }
        var active = !!(sg && sg.enabled && sg.numProperties > 0);
        var res = { layer: A.layerSummary(l, true), style: args.style, active: active, via: how, path: "ADBE Layer Styles/" + key + "/enabled", properties: on ? styleProps(sg) : undefined };
        if (active === on) res.applied = [(on ? "on: " : "off: ") + args.style];
        else res.mismatches = [{ style: args.style, requested: on, actual: active, problem: on ? "After Effects did not add the style (is the layer a type that supports styles?)" : "the style is still on" }];
        return res;
    };

    // Layer commands that only exist as menu items. Command ids are the same in every
    // language; the result is checked by counting layers, since executeCommand never errors.
    var LAYER_COMMANDS = { audioToKeyframes: { id: 4218, adds: 1 }, shapesFromVectorLayer: { id: 3973, adds: "perLayer" }, createShapesFromText: { id: 3781, adds: "perLayer" } };
    O.layerCommand = function (args) {
        var c = A.findComp(args.comp), cmd = LAYER_COMMANDS[args.command];
        if (!cmd) A.fail("Unknown command \"" + args.command + "\".");
        var targets = [];
        for (var i = 0; i < args.layers.length; i++) targets.push(A.findLayer(c, args.layers[i]));
        c.openInViewer();
        for (var j = 1; j <= c.numLayers; j++) c.layer(j).selected = false;
        for (var k = 0; k < targets.length; k++) targets[k].selected = true;
        var before = c.numLayers, ids0 = {};
        for (var m = 1; m <= c.numLayers; m++) ids0[c.layer(m).id] = true;
        app.executeCommand(cmd.id);
        var added = [];
        for (var n = 1; n <= c.numLayers; n++) if (!ids0[c.layer(n).id]) added.push(A.layerSummary(c.layer(n), true));
        var want = cmd.adds === "perLayer" ? targets.length : cmd.adds;
        var res = { command: args.command, newLayers: added };
        if (added.length === want) res.applied = [args.command];
        else res.mismatches = [{ problem: "expected " + want + " new layer(s), got " + added.length + ". After Effects ignores the command when the layer type doesn't fit (e.g. no audio) or the comp isn't focused." }];
        if (args.command === "audioToKeyframes" && added.length) {
            var amp = c.layer(added[0].index), fx = amp.property("ADBE Effect Parade"), keys = [];
            for (var q = 1; q <= fx.numProperties; q++) keys.push({ effect: fx.property(q).name, keyframes: fx.property(q).property(1).numKeys });
            res.amplitude = keys;
        }
        return res;
    };

    // Collect Files: copy every footage file into <folder>/Footage, relink, save the project there.
    O.collectFiles = function (args) {
        var p = app.project, root = new Folder(args.folder), foot = new Folder(args.folder + "/Footage");
        if (!root.exists && !root.create()) A.fail("Cannot create " + root.fsName + ".");
        if (!foot.exists && !foot.create()) A.fail("Cannot create " + foot.fsName + ".");
        var copied = [], skipped = [], failed = [], used = {};
        for (var i = 1; i <= p.numItems; i++) {
            var it = p.item(i);
            if (!(it instanceof FootageItem) || !it.file) continue;
            if (args.usedOnly && it.usedIn.length === 0) { skipped.push({ name: it.name, reason: "unused" }); continue; }
            var src = it.file;
            if (!src.exists) { failed.push({ name: it.name, reason: "missing file " + src.fsName }); continue; }
            if (!it.mainSource.isStill && /\[\d+-\d+\]|_\d{3,}\./.test(it.name)) { skipped.push({ name: it.name, reason: "image sequence (copy the folder yourself)" }); continue; }
            var base = src.name, nm = base, n = 1;
            while (used[nm.toLowerCase()]) nm = base.replace(/(\.[^.]*)?$/, "_" + (n++) + "$1");
            used[nm.toLowerCase()] = true;
            var dst = new File(foot.fsName + "/" + nm);
            if (!(dst.exists && dst.length === src.length) && !src.copy(dst.fsName)) { failed.push({ name: it.name, reason: "copy failed" }); continue; }
            it.replace(dst);
            if (it.file && it.file.fsName === dst.fsName) copied.push({ name: it.name, file: dst.fsName });
            else failed.push({ name: it.name, reason: "relink failed" });
        }
        var projName = args.projectName || (p.file ? p.file.name : "Collected.aep");
        if (!/\.aepx?$/i.test(projName)) projName += ".aep";
        var pf = new File(root.fsName + "/" + projName);
        p.save(pf);
        var res = { project: pf.fsName, saved: pf.exists, footageFolder: foot.fsName, copied: copied, skipped: skipped, failed: failed, applied: copied.length ? ["copied " + copied.length + " files"] : [] };
        if (!pf.exists) failed.push({ name: projName, reason: "project file not on disk after save" });
        return res;
    };

    // Label colors live in preferences (no DOM API). Values are hex strings.
    O.labelColors = function (args) {
        var COL = "Label Preference Color Section 5", TXT = "Label Preference Text Section 7", T = PREFType.PREF_Type_MACHINE_INDEPENDENT;
        function read() {
            var out = [];
            for (var i = 1; i <= 16; i++) {
                var o = { label: i };
                try { o.color = app.preferences.getPrefAsString(COL, "Label Color ID 2 # " + i, T); } catch (e) {}
                try { o.name = app.preferences.getPrefAsString(TXT, "Label Text ID 2 # " + i, T); } catch (e) {}
                out.push(o);
            }
            return out;
        }
        var before = read();
        if (!args.set || !args.set.length) return { labels: before };
        var mism = [], applied = [];
        for (var k = 0; k < args.set.length; k++) {
            var s = args.set[k];
            if (s.color) {
                var old = before[s.label - 1].color || "";
                var rgb = A.color(s.color), hex = "";
                for (var q = 0; q < 3; q++) { var h = Math.round(rgb[q] * 255).toString(16).toUpperCase(); hex += h.length < 2 ? "0" + h : h; }
                // Keep the stored format: AARRGGBB (8 chars) or RRGGBB.
                var val = old.length === 8 ? old.substr(0, 2) + hex : hex;
                app.preferences.savePrefAsString(COL, "Label Color ID 2 # " + s.label, val, T);
            }
            if (s.name !== undefined) app.preferences.savePrefAsString(TXT, "Label Text ID 2 # " + s.label, s.name, T);
        }
        app.preferences.saveToDisk();
        try { app.preferences.reload(); } catch (e) {}
        var after = read();
        for (var m = 0; m < args.set.length; m++) {
            var w = args.set[m], got = after[w.label - 1];
            if (w.name !== undefined && got.name !== w.name) mism.push({ label: w.label, field: "name", requested: w.name, actual: got.name });
            else if (w.color && got.color === before[w.label - 1].color && before[w.label - 1].color) mism.push({ label: w.label, field: "color", problem: "unchanged", actual: got.color });
            else applied.push("label " + w.label);
        }
        var res = { labels: after, applied: applied, note: "After Effects may show new label colors only after a restart." };
        if (mism.length) res.mismatches = mism;
        return res;
    };

    // Color management (some of these are undocumented; each is read back).
    O.colorSettings = function (args) {
        var p = app.project;
        function read() {
            var o = {};
            try { o.bitsPerChannel = p.bitsPerChannel; } catch (e) {}
            try { o.engine = p.colorManagementSystem === 1 ? "ocio" : (p.colorManagementSystem === 0 ? "adobe" : p.colorManagementSystem); } catch (e) {}
            try { o.ocioConfig = p.ocioConfigurationFile; } catch (e) {}
            try { o.workingSpace = p.workingSpace; } catch (e) {}
            try { o.linearBlending = p.linearBlending; } catch (e) {}
            try { o.linearizeWorkingSpace = p.linearizeWorkingSpace; } catch (e) {}
            try { o.compensateForSceneReferredProfiles = p.compensateForSceneReferredProfiles; } catch (e) {}
            return o;
        }
        var applied = [], failed = [];
        function set(field, fn) { try { fn(); applied.push(field); } catch (e) { failed.push({ field: field, error: e.toString() }); } }
        if (args.engine !== undefined) set("engine", function () { p.colorManagementSystem = args.engine === "ocio" ? 1 : 0; });
        if (args.ocioConfig !== undefined) set("ocioConfig", function () { p.ocioConfigurationFile = args.ocioConfig; });
        if (args.bitsPerChannel !== undefined) set("bitsPerChannel", function () { p.bitsPerChannel = args.bitsPerChannel; });
        if (args.workingSpace !== undefined) set("workingSpace", function () { p.workingSpace = args.workingSpace; });
        if (args.linearBlending !== undefined) set("linearBlending", function () { p.linearBlending = args.linearBlending; });
        if (args.linearizeWorkingSpace !== undefined) set("linearizeWorkingSpace", function () { p.linearizeWorkingSpace = args.linearizeWorkingSpace; });
        var now = read(), mism = [];
        var keys = ["engine", "ocioConfig", "bitsPerChannel", "workingSpace", "linearBlending", "linearizeWorkingSpace"];
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (args[k] !== undefined && now[k] !== undefined && String(now[k]) !== String(args[k])) mism.push({ field: k, requested: args[k], actual: now[k] });
        }
        var res = { settings: now, applied: applied, failed: failed };
        if (args.listProfiles) { try { res.profiles = p.listColorProfiles(); } catch (e) { res.profiles = "not available in this version"; } }
        if (mism.length) res.mismatches = mism;
        return res;
    };

    // ------------------------------------------------------------ project
    O.importFiles = function (args) {
        var out = [];
        for (var i = 0; i < args.paths.length; i++) {
            var f = new File(args.paths[i]);
            if (!f.exists) A.fail("File not found: " + args.paths[i]);
            var io = new ImportOptions(f);
            if (args.sequence && io.canImportAs(ImportAsType.FOOTAGE)) io.sequence = true;
            var item = app.project.importFile(io);
            var o = { id: item.id, name: item.name, type: A.itemType(item) };
            try { o.width = item.width; o.height = item.height; o.duration = round(item.duration); } catch (e) {}
            if (args.addToComp !== undefined) {
                var c = A.findComp(args.addToComp);
                o.layer = A.layerSummary(c.layers.add(item));
            }
            out.push(o);
        }
        return { imported: out };
    };

    O.saveProject = function (args) {
        if (args.path) app.project.save(new File(args.path));
        else if (app.project.file) app.project.save();
        else A.fail("The project has never been saved.", "Pass `path` to choose where to save it.");
        var pf = app.project.file;
        if (!pf || !pf.exists) A.fail("After Effects reported no error, but the project file is not on disk.");
        return { saved: pf.fsName, bytes: pf.length, modified: String(pf.modified) };
    };

    O.saveFrame = function (args) {
        var c = A.findComp(args.comp);
        var t = args.time !== undefined ? args.time : c.time;
        var f = new File(args.path);
        if (!c.saveFrameToPng) A.fail("This After Effects version has no saveFrameToPng.");
        // "File couldn't be opened for writing" comes from a missing folder or a locked file: check first.
        if (!f.parent.exists && !f.parent.create()) A.fail("Cannot create folder " + f.parent.fsName + ".");
        if (f.exists && !f.remove()) A.fail("Cannot overwrite " + f.fsName + " (is it open in another app?).");
        if (t < c.displayStartTime || t > c.displayStartTime + c.duration) A.fail("Time " + t + "s is outside the comp (" + round(c.displayStartTime) + "s - " + round(c.displayStartTime + c.duration) + "s).");
        c.saveFrameToPng(t, f);
        return { path: f.fsName, comp: c.name, time: round(t), width: c.width, height: c.height, bgColor: A.readValue(c.bgColor) };
    };

    O.render = function (args) {
        var c = A.findComp(args.comp);
        var rq = app.project.renderQueue;
        var item = rq.items.add(c);
        var om = item.outputModule(1);
        if (args.outputModuleTemplate) om.applyTemplate(args.outputModuleTemplate);
        if (args.renderSettingsTemplate) item.applyTemplate(args.renderSettingsTemplate);
        if (args.outputPath) {
            om.file = new File(args.outputPath);
        } else {
            // Don't inherit AE's last-used folder (often another project's): use <project>/renders.
            var base = app.project.file ? app.project.file.parent.fsName : Folder.myDocuments.fsName + "/Adobe MCP";
            var dir = new Folder(base + "/renders");
            if (!dir.exists) dir.create();
            var name = om.file ? om.file.name : c.name.replace(/[\\\/:*?"<>|]/g, "_");
            om.file = new File(dir.fsName + "/" + name);
        }
        var out = { queued: true, index: rq.numItems, outputPath: om.file ? om.file.fsName : null };
        if (args.renderNow) {
            // Render only our item: park the others.
            var parked = [];
            for (var i = 1; i <= rq.numItems; i++) {
                var it = rq.item(i);
                if (it !== item && it.render) { it.render = false; parked.push(i); }
            }
            rq.render();
            for (var j = 0; j < parked.length; j++) rq.item(parked[j]).render = true;
            out.status = A.enumName(RQItemStatus, item.status);
            var of = item.outputModule(1).file;
            out.outputPath = of ? of.fsName : out.outputPath;
            out.fileExists = !!(of && of.exists);
            out.rendered = out.status === "done" && out.fileExists;
            if (!out.rendered) out.mismatches = [{ problem: "Render finished with status \"" + out.status + "\"" + (out.fileExists ? "" : " and no output file was found") + "." }];
        }
        return out;
    };

    O.history = function (args) {
        var id = args.action === "redo" ? 2035 : 16;
        var n = args.steps || 1;
        for (var i = 0; i < n; i++) app.executeCommand(id);
        return { action: args.action || "undo", steps: n };
    };

    return O;
})(AEMCP);
