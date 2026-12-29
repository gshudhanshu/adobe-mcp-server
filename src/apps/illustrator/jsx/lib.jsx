// adobe-mcp-server: Illustrator host library (ExtendScript / ES3).
// Loaded into every job. Keep this ES3: no let/const, arrow functions, Array.map, JSON.
//
// Coordinates: every job runs in ARTBOARDCOORDINATESYSTEM, where (0,0) is the top-left
// of the active artboard and Y grows UP (points below the top are negative). Tools speak
// y-DOWN (like Photoshop and the screen), so we flip Y at the edges: aiY = -y.

var AIMCP = (function () {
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

    function fail(msg, hint) {
        var e = new Error(msg);
        e.ours = true;
        if (hint) e.hint = hint;
        throw e;
    }
    M.fail = fail;

    function r2(n) { return Math.round(n * 100) / 100; }
    M.r2 = r2;
    M.near = function (a, b, tol) { return Math.abs(a - b) <= (tol === undefined ? 0.5 : tol); };

    // ------------------------------------------------------------ documents
    // ref: undefined -> active; number -> index (0-based); string -> name.
    M.doc = function (ref) {
        if (app.documents.length === 0) fail("No document is open in Illustrator.", "Create one with ai_new_document or open one with ai_open.");
        if (ref === undefined || ref === null || ref === "") return app.activeDocument;
        if (typeof ref === "number") {
            if (ref < 0 || ref >= app.documents.length) fail("No document at index " + ref + ".", "There are " + app.documents.length + " open documents (0-based).");
            return app.documents[ref];
        }
        var names = [];
        for (var i = 0; i < app.documents.length; i++) {
            if (app.documents[i].name === ref) return app.documents[i];
            names.push(app.documents[i].name);
        }
        fail("No open document named \"" + ref + "\".", "Open documents: " + names.join(", "));
    };

    // Use a document: activate it (selection and menu commands act on the active one).
    M.use = function (ref) {
        var d = M.doc(ref);
        if (d !== app.activeDocument) d.activate();
        return d;
    };

    M.setArtboard = function (d, index) {
        if (index === undefined || index === null) return;
        if (index < 0 || index >= d.artboards.length) fail("No artboard " + index + ".", "The document has " + d.artboards.length + " artboards (0-based).");
        d.artboards.setActiveArtboardIndex(index);
    };

    // ------------------------------------------------------------- geometry
    // Rect [l, t, r, b] (Y up) -> {x, y, width, height} (Y down).
    function rectOut(b) {
        return { x: r2(b[0]), y: r2(-b[1]), width: r2(b[2] - b[0]), height: r2(b[1] - b[3]) };
    }
    M.rectOut = rectOut;
    M.boundsOf = function (item) { return rectOut(item.geometricBounds); };
    M.rectIn = function (x, y, w, h) { return [x, -y, x + w, -(y + h)]; };

    // Move an item so its top-left (geometric bounds) is at x, y (Y down).
    M.moveTo = function (item, x, y) {
        var b = item.geometricBounds;
        var dx = (x === undefined ? b[0] : x) - b[0];
        var dy = (y === undefined ? -b[1] : y) - (-b[1]);
        if (dx || dy) item.translate(dx, -dy);
    };

    // ---------------------------------------------------------------- color
    function hex2(n) { var h = Math.round(Math.max(0, Math.min(255, n))).toString(16); return h.length < 2 ? "0" + h : h; }

    // In: "#rrggbb" | "none" | {c,m,y,k} | {gray} | {swatch:"name"} | {spot:"name", tint}
    M.colorIn = function (d, c) {
        if (c === null || c === "none") return new NoColor();
        if (typeof c === "string") {
            var h = c.replace("#", "");
            if (h.length === 3) h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
            if (!/^[0-9a-fA-F]{6}$/.test(h)) fail("Invalid color \"" + c + "\".", "Use \"#rrggbb\", \"none\", {c,m,y,k}, {gray}, or {swatch:\"name\"}.");
            var rgb = new RGBColor();
            rgb.red = parseInt(h.substr(0, 2), 16); rgb.green = parseInt(h.substr(2, 2), 16); rgb.blue = parseInt(h.substr(4, 2), 16);
            return rgb;
        }
        if (c.swatch !== undefined) {
            try { return d.swatches.getByName(c.swatch).color; } catch (e) { fail("No swatch named \"" + c.swatch + "\".", "List swatches with ai_color op listSwatches."); }
        }
        if (c.spot !== undefined) {
            var sc = new SpotColor();
            try { sc.spot = d.spots.getByName(c.spot); } catch (e2) { fail("No spot color named \"" + c.spot + "\"."); }
            sc.tint = c.tint === undefined ? 100 : c.tint;
            return sc;
        }
        if (c.gray !== undefined) { var g = new GrayColor(); g.gray = c.gray; return g; }
        if (c.c !== undefined || c.k !== undefined) {
            var k = new CMYKColor();
            k.cyan = c.c || 0; k.magenta = c.m || 0; k.yellow = c.y || 0; k.black = c.k || 0;
            return k;
        }
        fail("Invalid color.", "Use \"#rrggbb\", \"none\", {c,m,y,k}, {gray}, or {swatch:\"name\"}.");
    };

    M.colorOut = function (c) {
        if (!c) return null;
        switch (c.typename) {
            case "RGBColor": return "#" + hex2(c.red) + hex2(c.green) + hex2(c.blue);
            case "CMYKColor": return { c: r2(c.cyan), m: r2(c.magenta), y: r2(c.yellow), k: r2(c.black) };
            case "GrayColor": return { gray: r2(c.gray) };
            case "SpotColor": return { spot: c.spot.name, tint: r2(c.tint) };
            case "GradientColor": return { gradient: c.gradient.name };
            case "PatternColor": return { pattern: c.pattern.name };
            case "NoColor": return null;
        }
        return { type: c.typename };
    };

    // Do two colors match (as Illustrator stores them)? Hex compares within 1 per channel.
    M.sameColor = function (want, got) {
        if (want === null || want === "none") return got === null;
        if (typeof want === "string" && typeof got === "string") {
            var a = want.replace("#", "").toLowerCase(), b = got.replace("#", "").toLowerCase();
            if (a.length === 3) a = a.charAt(0) + a.charAt(0) + a.charAt(1) + a.charAt(1) + a.charAt(2) + a.charAt(2);
            for (var i = 0; i < 6; i += 2) if (Math.abs(parseInt(a.substr(i, 2), 16) - parseInt(b.substr(i, 2), 16)) > 1) return false;
            return true;
        }
        return got !== null; // CMYK in an RGB doc (and the reverse) is converted: only check it is set
    };

    // ---------------------------------------------------------------- items
    function kind(item) {
        switch (item.typename) {
            case "PathItem": return "path";
            case "CompoundPathItem": return "compoundPath";
            case "GroupItem": return item.clipped ? "clipGroup" : "group";
            case "TextFrame": return "text";
            case "PlacedItem": return "placed";
            case "RasterItem": return "raster";
            case "SymbolItem": return "symbol";
            case "MeshItem": return "mesh";
            case "PluginItem": return "plugin";
            case "GraphItem": return "graph";
        }
        return String(item.typename);
    }
    M.kind = kind;

    function firstPath(item) {
        if (item.typename === "PathItem") return item;
        if (item.typename === "CompoundPathItem" && item.pathItems.length) return item.pathItems[0];
        return null;
    }
    M.firstPath = firstPath;

    M.strokeStyleOut = function (p) {
        var o = {}, dashes = [];
        try { for (var i = 0; i < p.strokeDashes.length; i++) dashes.push(r2(p.strokeDashes[i])); } catch (e) {}
        if (dashes.length) { o.dashes = dashes; try { if (p.strokeDashOffset) o.dashOffset = r2(p.strokeDashOffset); } catch (e0) {} }
        var cap = String(p.strokeCap), join = String(p.strokeJoin);
        // ExtendScript reads a ? b : c ? d : e from the left; the brackets are needed.
        o.cap = /ROUND/.test(cap) ? "round" : (/PROJECTING/.test(cap) ? "projecting" : "butt");
        o.join = /ROUND/.test(join) ? "round" : (/BEVEL/.test(join) ? "bevel" : "miter");
        try { o.miterLimit = r2(p.strokeMiterLimit); } catch (e1) {}
        return o;
    };

    M.info = function (item, deep) {
        var o = { uuid: item.uuid, name: item.name || undefined, type: kind(item), bounds: M.boundsOf(item) };
        try { o.layer = item.layer.name; } catch (e) {}
        if (item.opacity !== 100) o.opacity = r2(item.opacity);
        try { if (item.blendingMode !== BlendModes.NORMAL) o.blendMode = String(item.blendingMode).replace("BlendModes.", "").toLowerCase(); } catch (e1) {}
        if (item.hidden) o.hidden = true;
        if (item.locked) o.locked = true;
        var p = firstPath(item);
        if (p) {
            o.fill = p.filled ? M.colorOut(p.fillColor) : null;
            o.stroke = p.stroked ? M.colorOut(p.strokeColor) : null;
            if (p.stroked) {
                o.strokeWidth = r2(p.strokeWidth);
                var ss = M.strokeStyleOut(p);
                if (ss.dashes) o.dashes = ss.dashes;
                if (ss.cap !== "butt") o.cap = ss.cap;
                if (ss.join !== "miter") o.join = ss.join;
            }
            if (item.typename === "PathItem") { o.closed = p.closed; o.points = p.pathPoints.length; }
        }
        if (item.typename === "TextFrame") {
            o.text = M.textInfo(item);
        }
        if (item.typename === "GroupItem") {
            o.children = item.pageItems.length;
            if (deep) {
                o.items = [];
                for (var i = 0; i < item.pageItems.length && i < 200; i++) o.items.push(M.info(item.pageItems[i], deep - 1));
            }
        }
        if (item.typename === "PlacedItem") { try { o.file = item.file.fsName; } catch (e2) { o.file = null; } }
        if (item.typename === "RasterItem") { try { o.embedded = item.embedded; } catch (e3) {} }
        return o;
    };

    M.textInfo = function (t) {
        var o = { contents: t.contents, kind: String(t.kind).replace("TextType.", "").toLowerCase() };
        try {
            var ca = t.textRange.characterAttributes;
            o.font = ca.textFont.name;
            o.size = r2(ca.size);
            o.color = M.colorOut(ca.fillColor);
        } catch (e) {}
        try { o.align = String(t.paragraphs[0].paragraphAttributes.justification).replace("Justification.", "").toLowerCase(); } catch (e2) {}
        return o;
    };

    // Every page item in the document, groups' children included.
    function allItems(d) { var out = []; for (var i = 0; i < d.pageItems.length; i++) out.push(d.pageItems[i]); return out; }

    // ref: uuid string ("478") | {uuid} | {name} | name string | "selection" (first selected)
    M.item = function (d, ref) {
        var list = M.items(d, ref);
        if (list.length > 1 && !(typeof ref === "string" && ref === "selection")) {
            fail("More than one item matches " + stringify(ref) + " (uuids " + uuids(list).join(", ") + ").", "Pass the uuid instead.");
        }
        return list[0];
    };

    // refs: one ref, an array of refs, or "selection". Returns a non-empty array.
    M.items = function (d, refs) {
        if (refs === undefined || refs === null) fail("No item given.", "Pass item uuids (from ai_list_items) or names, or \"selection\".");
        if (refs === "selection") {
            var sel = d.selection;
            if (!sel || !sel.length) fail("Nothing is selected in Illustrator.", "Pass item uuids or names instead.");
            var outSel = [];
            for (var s = 0; s < sel.length; s++) if (sel[s].typename !== "TextRange" && sel[s].typename !== "InsertionPoint") outSel.push(sel[s]);
            if (!outSel.length) fail("The selection is text inside a frame, not whole items.");
            return outSel;
        }
        if (!(refs instanceof Array)) refs = [refs];
        var out = [];
        for (var i = 0; i < refs.length; i++) {
            var ref = refs[i];
            if (typeof ref === "number") ref = String(ref);
            if (typeof ref === "string" && /^\d+$/.test(ref)) ref = { uuid: ref };
            else if (typeof ref === "string") ref = { name: ref };
            if (ref.uuid !== undefined) {
                var it = null;
                try { it = d.getPageItemFromUuid(String(ref.uuid)); } catch (e) {}
                if (!it) fail("No item with uuid " + ref.uuid + ".", "uuids come from ai_list_items; they change if the document is reopened in another session.");
                out.push(it);
            } else if (ref.name !== undefined) {
                var all = allItems(d), found = [];
                for (var j = 0; j < all.length; j++) if (all[j].name === ref.name) found.push(all[j]);
                if (!found.length) fail("No item named \"" + ref.name + "\".", "Most new items have no name: use uuids from ai_list_items, or name items with ai_set_item.");
                if (found.length > 1) fail("More than one item is named \"" + ref.name + "\" (uuids " + uuids(found).join(", ") + ").", "Pass the uuid instead.");
                out.push(found[0]);
            } else {
                fail("Invalid item reference " + stringify(ref) + ".", "Use a uuid, a name, or \"selection\".");
            }
        }
        return out;
    };

    function uuids(list) { var o = []; for (var i = 0; i < list.length; i++) o.push(list[i].uuid); return o; }
    M.uuids = uuids;

    M.layer = function (d, ref) {
        if (ref === undefined || ref === null) return d.activeLayer;
        if (typeof ref === "number") {
            if (ref < 0 || ref >= d.layers.length) fail("No layer at index " + ref + ".");
            return d.layers[ref];
        }
        try { return d.layers.getByName(ref); } catch (e) {
            var names = [];
            for (var i = 0; i < d.layers.length; i++) names.push(d.layers[i].name);
            fail("No layer named \"" + ref + "\".", "Layers: " + names.join(", "));
        }
    };

    M.layerInfo = function (l) {
        var o = { name: l.name, visible: l.visible, locked: l.locked, items: l.pageItems.length };
        if (l.layers.length) {
            o.sublayers = [];
            for (var i = 0; i < l.layers.length; i++) o.sublayers.push(M.layerInfo(l.layers[i]));
        }
        return o;
    };

    M.blend = function (name) {
        var map = { normal: "NORMAL", multiply: "MULTIPLY", screen: "SCREEN", overlay: "OVERLAY", softlight: "SOFTLIGHT", hardlight: "HARDLIGHT",
            colordodge: "COLORDODGE", colorburn: "COLORBURN", darken: "DARKEN", lighten: "LIGHTEN", difference: "DIFFERENCE", exclusion: "EXCLUSION",
            hue: "HUE", saturation: "SATURATIONBLEND", color: "COLORBLEND", luminosity: "LUMINOSITY" };
        var k = map[String(name).toLowerCase().replace(/[^a-z]/g, "")];
        if (!k) fail("Unknown blend mode \"" + name + "\".");
        return BlendModes[k];
    };

    M.font = function (name) {
        try { return app.textFonts.getByName(name); } catch (e) {
            // Suggest fonts of the same family first, then ones that start alike.
            var norm = function (x) { return String(x).toLowerCase().replace(/[^a-z0-9]/g, ""); };
            var fam = norm(String(name).split("-")[0]), head = fam.substr(0, 5), scored = [];
            for (var i = 0; i < app.textFonts.length; i++) {
                var f = app.textFonts[i], n = norm(f.name), sc = 0;
                if (n.indexOf(fam) === 0) sc = 3; else if (norm(f.family).indexOf(fam) === 0) sc = 2; else if (head.length > 2 && n.indexOf(head) === 0) sc = 1;
                if (sc) scored.push({ n: f.name, s: sc });
            }
            scored.sort(function (p, q) { return q.s - p.s || (p.n < q.n ? -1 : 1); });
            var close = [];
            for (var k = 0; k < scored.length && k < 15; k++) close.push(scored[k].n);
            fail("Font \"" + name + "\" is not installed.", close.length ? "Use the PostScript name. Closest: " + close.join(", ") : "Use the PostScript name, e.g. \"MyriadPro-Regular\". ai_document_info fonts:true lists the fonts a document uses.");
        }
    };

    M.justify = function (a) {
        var map = { left: "LEFT", center: "CENTER", right: "RIGHT", justify: "FULLJUSTIFYLASTLINELEFT", justifyall: "FULLJUSTIFY" };
        var k = map[String(a).toLowerCase()];
        if (!k) fail("Unknown alignment \"" + a + "\".", "Use left, center, right, justify or justifyAll.");
        return Justification[k];
    };

    // Run a menu command on a set of items (selection-based commands).
    M.withSelection = function (d, items, fn) {
        d.selection = null;
        d.selection = items;
        try { return fn(); } finally { /* selection is left on the result */ }
    };

    return M;
})();
