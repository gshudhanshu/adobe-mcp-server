// adobe-mcp-server: After Effects host library (ExtendScript / ES3).
// Loaded into every job. Exposes the AEMCP namespace used by the MCP tools.
// Keep this ES3: no let/const, arrow functions, Array.prototype.map, etc.

var AEMCP = (function () {
    var M = {};

    // ---------------------------------------------------------------- JSON
    function esc(s) {
        return String(s)
            .replace(/\\/g, "\\\\").replace(/"/g, '\\"')
            .replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")
            .replace(/[\u0000-\u001f\u2028\u2029]/g, function (c) {
                var h = c.charCodeAt(0).toString(16);
                return "\\u" + "0000".substr(h.length) + h;
            });
    }
    function stringify(v, depth) {
        if (depth === undefined) depth = 0;
        if (depth > 40) return '"[max depth]"';
        if (v === null || v === undefined) return "null";
        var t = typeof v;
        if (t === "number") return isFinite(v) ? String(v) : "null";
        if (t === "boolean") return String(v);
        if (t === "string") return '"' + esc(v) + '"';
        if (t === "function") return "null";
        if (v instanceof Array) {
            var a = [];
            for (var i = 0; i < v.length; i++) a.push(stringify(v[i], depth + 1));
            return "[" + a.join(",") + "]";
        }
        var parts = [];
        for (var k in v) {
            if (!v.hasOwnProperty(k)) continue;
            if (v[k] === undefined || typeof v[k] === "function") continue;
            parts.push('"' + esc(k) + '":' + stringify(v[k], depth + 1));
        }
        return "{" + parts.join(",") + "}";
    }
    M.stringify = stringify;

    // -------------------------------------------------------------- errors
    function fail(msg, hint) {
        var e = new Error(msg);
        e.ours = true;
        if (hint) e.hint = hint;
        throw e;
    }
    M.fail = fail;

    // ------------------------------------------------------------- helpers
    function round(n) { return Math.round(n * 10000) / 10000; }

    function itemType(item) {
        if (item instanceof CompItem) return "comp";
        if (item instanceof FolderItem) return "folder";
        if (item instanceof FootageItem) {
            if (item.mainSource instanceof SolidSource) return "solid";
            if (item.mainSource instanceof PlaceholderSource) return "placeholder";
            return "footage";
        }
        return "item";
    }

    function layerType(layer) {
        if (layer instanceof TextLayer) return "text";
        if (layer instanceof ShapeLayer) return "shape";
        if (layer instanceof CameraLayer) return "camera";
        if (layer instanceof LightLayer) return "light";
        if (layer instanceof AVLayer) {
            if (layer.nullLayer) return "null";
            if (layer.adjustmentLayer) return "adjustment";
            var src = layer.source;
            if (src instanceof CompItem) return "precomp";
            if (src && src.mainSource instanceof SolidSource) return "solid";
            if (src && !src.hasVideo && src.hasAudio) return "audio";
            return "footage";
        }
        return "layer";
    }

    // Colors: accept [r,g,b] in 0-1, [r,g,b] in 0-255, or "#rrggbb".
    function color(c, withAlpha) {
        var out;
        if (typeof c === "string") {
            var h = c.replace("#", "");
            if (h.length === 3) h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
            out = [parseInt(h.substr(0, 2), 16) / 255, parseInt(h.substr(2, 2), 16) / 255, parseInt(h.substr(4, 2), 16) / 255];
        } else if (c instanceof Array) {
            var big = c[0] > 1 || c[1] > 1 || c[2] > 1;
            out = [big ? c[0] / 255 : c[0], big ? c[1] / 255 : c[1], big ? c[2] / 255 : c[2]];
        } else {
            fail("Invalid color: use \"#rrggbb\" or [r,g,b]");
        }
        if (withAlpha) out.push(1);
        return out;
    }
    M.color = color;

    // --------------------------------------------------------- resolution
    // comp ref: undefined -> active comp; number -> item id; string -> comp name.
    M.findComp = function (ref) {
        var proj = app.project;
        if (ref === undefined || ref === null || ref === "") {
            var a = proj.activeItem;
            if (a instanceof CompItem) return a;
            var names = [];
            for (var n = 1; n <= proj.numItems && names.length < 20; n++) if (proj.item(n) instanceof CompItem) names.push("\"" + proj.item(n).name + "\" (id " + proj.item(n).id + ")");
            fail("No active composition (the viewer or timeline isn't focused on one).", "Pass `comp` by name or id. Comps: " + (names.length ? names.join(", ") : "none"));
        }
        if (typeof ref === "number") {
            var byId = proj.itemByID(ref);
            if (byId instanceof CompItem) return byId;
            fail("No composition with id " + ref + ".");
        }
        var matches = [];
        for (var i = 1; i <= proj.numItems; i++) {
            var it = proj.item(i);
            if (it instanceof CompItem && it.name === ref) matches.push(it);
        }
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) fail("More than one comp is named \"" + ref + "\" (ids: " + ids(matches) + ").", "Pass the numeric comp id instead.");
        fail("No composition named \"" + ref + "\".", "Use ae_project_overview to list comps.");
    };

    function ids(list) {
        var o = [];
        for (var i = 0; i < list.length; i++) o.push(list[i].id);
        return o.join(", ");
    }

    // layer ref: number -> 1-based index; string -> name; {id:n} -> layer id; {index:n}; {name:s}.
    M.findLayer = function (comp, ref) {
        if (ref === undefined || ref === null) {
            var sel = comp.selectedLayers;
            if (sel.length === 1) return sel[0];
            fail("No layer given.", "Pass `layer` as an index, name or {id}.");
        }
        if (typeof ref === "number") ref = { index: ref };
        else if (typeof ref === "string") ref = { name: ref };
        if (ref.id !== undefined) {
            for (var i = 1; i <= comp.numLayers; i++) if (comp.layer(i).id === ref.id) return comp.layer(i);
            fail("No layer with id " + ref.id + " in comp \"" + comp.name + "\".");
        }
        if (ref.index !== undefined) {
            if (ref.index < 1 || ref.index > comp.numLayers) fail("Layer index " + ref.index + " is out of range (comp has " + comp.numLayers + " layers).");
            return comp.layer(ref.index);
        }
        if (ref.name !== undefined) {
            var found = [];
            for (var j = 1; j <= comp.numLayers; j++) if (comp.layer(j).name === ref.name) found.push(comp.layer(j));
            if (found.length === 1) return found[0];
            if (found.length > 1) fail("More than one layer is named \"" + ref.name + "\".", "Pass {id} or the index instead.");
            fail("No layer named \"" + ref.name + "\" in comp \"" + comp.name + "\".");
        }
        fail("Invalid layer reference.");
    };

    // Property path: "Position", "Transform/Opacity", "Effects/Gaussian Blur/Blurriness",
    // "Text/Source Text", or matchNames like "ADBE Transform Group/ADBE Position".
    M.findProperty = function (layer, path) {
        var segs = (path instanceof Array) ? path : String(path).split("/");
        var p = walk(layer, segs);
        if (p) return p;
        // Shortcuts: bare transform names and bare effect names.
        var tg = child(layer, "ADBE Transform Group"), fx = child(layer, "ADBE Effect Parade");
        p = walk(tg, segs);
        if (p) return p;
        p = walk(fx, segs);
        if (p) return p;
        if (String(segs[0]).toLowerCase() === "effects") { p = walk(fx, segs.slice(1)); if (p) return p; }
        fail("Property \"" + segs.join("/") + "\" not found on layer \"" + layer.name + "\".", "Use ae_layer_info to see the property tree.");
    };
    function child(g, name) { try { return g.property(name); } catch (e) { return null; } }
    function walk(root, segs) {
        if (!root) return null;
        var p = root;
        for (var i = 0; i < segs.length; i++) {
            var s = segs[i];
            var next = null;
            try { next = p.property(s); } catch (e) { next = null; }
            if (!next && /^\d+$/.test(s)) { try { next = p.property(parseInt(s, 10)); } catch (e2) { next = null; } }
            if (!next) next = looseChild(p, s);
            if (!next) return null;
            p = next;
        }
        return p;
    }

    // Fallback: case-insensitive match on display name or matchName (names are localized,
    // matchNames are not, so agents on non-English AE can always use matchNames).
    function looseChild(group, seg) {
        var want = String(seg).toLowerCase(), n = 0;
        try { n = group.numProperties; } catch (e) { return null; }
        for (var i = 1; i <= n; i++) {
            var c = group.property(i);
            if (String(c.name).toLowerCase() === want || String(c.matchName).toLowerCase() === want) return c;
        }
        return null;
    }

    // ---------------------------------------------------- value conversion
    function readValue(v) {
        if (v === null || v === undefined) return null;
        if (typeof v === "number") return round(v);
        if (v instanceof Array) { var a = []; for (var i = 0; i < v.length; i++) a.push(typeof v[i] === "number" ? round(v[i]) : v[i]); return a; }
        if (v instanceof TextDocument) {
            var t = { text: v.text };
            try { t.font = v.font; t.fontSize = v.fontSize; t.fillColor = v.applyFill ? readValue(v.fillColor) : null; t.justification = enumName(ParagraphJustification, v.justification).replace("_justify", ""); t.tracking = v.tracking; t.leading = v.autoLeading ? "auto" : v.leading; } catch (e) {}
            return t;
        }
        if (v instanceof MarkerValue) return { comment: v.comment, duration: v.duration, chapter: v.chapter, url: v.url };
        if (v instanceof Shape) return { closed: v.closed, vertices: v.vertices.length };
        return String(v);
    }
    M.readValue = readValue;

    // Enum values come back as numbers; map the common ones to names.
    function enumName(obj, v) {
        for (var k in obj) { try { if (obj[k] === v) return k.toLowerCase(); } catch (e) {} }
        return String(v);
    }
    M.enumName = enumName;

    function justification(j) {
        var map = { left: ParagraphJustification.LEFT_JUSTIFY, center: ParagraphJustification.CENTER_JUSTIFY, right: ParagraphJustification.RIGHT_JUSTIFY };
        if (!map[j]) fail("justification must be left, center or right.");
        return map[j];
    }

    // Convert an incoming JSON value into what prop.setValue expects.
    function toPropValue(prop, value) {
        var vt = prop.propertyValueType;
        if (vt === PropertyValueType.TEXT_DOCUMENT) {
            var td = prop.value;
            if (typeof value === "string") { td.text = value; return td; }
            if (value.text !== undefined) td.text = value.text;
            if (value.font !== undefined) td.font = value.font;
            if (value.fontSize !== undefined) td.fontSize = value.fontSize;
            if (value.fillColor !== undefined) { td.applyFill = true; td.fillColor = color(value.fillColor); }
            if (value.strokeColor !== undefined) { td.applyStroke = true; td.strokeColor = color(value.strokeColor); }
            if (value.strokeWidth !== undefined) td.strokeWidth = value.strokeWidth;
            if (value.tracking !== undefined) td.tracking = value.tracking;
            if (value.leading !== undefined) { td.autoLeading = false; td.leading = value.leading; }
            if (value.justification !== undefined) td.justification = justification(value.justification);
            return td;
        }
        if (vt === PropertyValueType.COLOR) return color(value, true);
        return value;
    }
    M.toPropValue = toPropValue;

    function easeDims(prop) {
        var vt = prop.propertyValueType;
        if (vt === PropertyValueType.TwoD) return 2;
        if (vt === PropertyValueType.ThreeD) return 3;
        return 1;
    }
    M.easeDims = easeDims;

    // ------------------------------------------------------- descriptions
    M.compSummary = function (c) {
        return {
            id: c.id, name: c.name, width: c.width, height: c.height,
            duration: round(c.duration), frameRate: round(c.frameRate),
            pixelAspect: c.pixelAspect, numLayers: c.numLayers,
            workArea: [round(c.workAreaStart), round(c.workAreaStart + c.workAreaDuration)],
            bgColor: readValue(c.bgColor)
        };
    };

    M.layerSummary = function (l, brief) {
        if (brief) return { index: l.index, id: l.id, name: l.name, type: layerType(l), inPoint: round(l.inPoint), outPoint: round(l.outPoint), enabled: l.enabled };
        var o = {
            index: l.index, id: l.id, name: l.name, type: layerType(l),
            inPoint: round(l.inPoint), outPoint: round(l.outPoint), startTime: round(l.startTime),
            enabled: l.enabled, locked: l.locked, shy: l.shy, solo: l.solo,
            parent: l.parent ? l.parent.index : null, label: l.label
        };
        if (l instanceof AVLayer) {
            o.threeD = l.threeDLayer;
            o.blendingMode = enumName(BlendingMode, l.blendingMode);
            if (l.source) o.sourceId = l.source.id;
            if (l.hasTrackMatte !== undefined && l.hasTrackMatte) o.hasTrackMatte = true;
            var fx = l.property("ADBE Effect Parade");
            if (fx && fx.numProperties) {
                o.effects = [];
                for (var i = 1; i <= fx.numProperties; i++) o.effects.push({ name: fx.property(i).name, matchName: fx.property(i).matchName, enabled: fx.property(i).enabled });
            }
        }
        if (l instanceof TextLayer) {
            try { o.text = l.property("ADBE Text Properties").property("ADBE Text Document").value.text; } catch (e) {}
        }
        return o;
    };

    // Property tree. Only includes leaf values that are cheap to read.
    M.describeProperty = function (p, depth, maxDepth, onlyChanged) {
        var o = { name: p.name, matchName: p.matchName };
        if (p.propertyType === PropertyType.PROPERTY) {
            if (p.propertyValueType === PropertyValueType.NO_VALUE || p.propertyValueType === PropertyValueType.CUSTOM_VALUE) return null;
            try { o.value = readValue(p.value); } catch (e) { o.value = null; }
            if (p.numKeys > 0) {
                o.keyframes = [];
                for (var k = 1; k <= Math.min(p.numKeys, 50); k++) o.keyframes.push({ time: round(p.keyTime(k)), value: readValue(p.keyValue(k)) });
                if (p.numKeys > 50) o.keyframesTruncated = p.numKeys;
            }
            if (p.canSetExpression && p.expression) { o.expression = p.expression; if (p.expressionError) o.expressionError = p.expressionError; }
            if (onlyChanged && !p.numKeys && !(p.canSetExpression && p.expression) && !p.isModified) return null;
            return o;
        }
        if (depth >= maxDepth) { o.numProperties = p.numProperties; return o; }
        o.children = [];
        for (var i = 1; i <= p.numProperties; i++) {
            var child = M.describeProperty(p.property(i), depth + 1, maxDepth, onlyChanged);
            if (child) o.children.push(child);
        }
        if (onlyChanged && !o.children.length) return null;
        return o;
    };

    // app.effects rebuilds its whole list on every access (slow): read it once per job.
    var effectsCache = null;
    M.effects = function () {
        if (!effectsCache) {
            var src = app.effects, n = src.length;
            effectsCache = [];
            for (var i = 0; i < n; i++) effectsCache.push(src[i]);
        }
        return effectsCache;
    };

    // Readback check: does the value AE now holds match what was asked for?
    // Only numbers and numeric arrays are compared; anything else counts as a match.
    function same(want, got) {
        if (typeof want === "number" && typeof got === "number") return Math.abs(want - got) <= Math.max(0.01, Math.abs(want) * 0.0005);
        if (want instanceof Array && got instanceof Array) {
            for (var i = 0; i < want.length; i++) {
                if (typeof want[i] !== "number") continue;
                if (i >= got.length || !same(want[i], got[i])) return false;
            }
            return true;
        }
        return true;
    }
    M.same = same;

    M.round = round;
    M.itemType = itemType;
    M.layerType = layerType;
    M.justification = justification;
    return M;
})();
