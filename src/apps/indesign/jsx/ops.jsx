// adobe-mcp-server: InDesign operations (ES3; bracket nested conditionals).
// Geometry is in points from the page's top-left corner. Pages are numbered from 1.
var AIMCP_OPS = (function () {
    var O = {}, A = AIMCP, fail = A.fail, R = A.round;

    // ------------------------------------------------------------------ looking things up
    function doc(ref) {
        var i, hits = [], names = [];
        if (!app.documents.length) fail("No document is open.", "Use id_new_document or id_open.");
        if (ref === undefined || ref === null) return app.activeDocument;
        for (i = 0; i < app.documents.length; i++) {
            if (typeof ref === "number" ? i === ref : app.documents[i].name === ref) hits.push(app.documents[i]);
            names.push(app.documents[i].name);
        }
        if (hits.length !== 1) fail((hits.length ? "Several documents are named " : "No open document ") + A.stringify(ref) + ".", "Open: " + names.join(", "));
        return hits[0];
    }
    /** A page: number from 1, or the name of a parent page ("A-Parent"). */
    function page(d, ref) {
        var m, n;
        if (ref === undefined || ref === null) {
            try { if (app.layoutWindows.length && app.activeDocument.id === d.id) return app.layoutWindows[0].activePage; } catch (e) {}
            return d.pages[0];
        }
        if (typeof ref === "number") {
            if (ref < 1 || ref > d.pages.length) fail("Page " + ref + " does not exist: the document has " + d.pages.length + " pages.");
            return d.pages[ref - 1];
        }
        m = d.masterSpreads.itemByName(ref);
        if (!m.isValid) fail("No parent page \"" + ref + "\".", "Parents: " + d.masterSpreads.everyItem().name.join(", "));
        return m.pages[0];
    }
    function isParent(p) { return p.parent instanceof MasterSpread; }
    function pageRef(p) {
        if (!p) return null; // on the pasteboard
        if (isParent(p)) return p.parent.name;
        return p.documentOffset + 1;
    }
    function item(d, id) {
        var it = d.pageItems.itemByID(id);
        if (!it.isValid) fail("No item with id " + id + ".", "List them with id_list_items.");
        return it.getElements()[0];
    }
    /** Where new things go: the active layer, or the first one that can be used. */
    function workLayer(d) {
        var l = d.activeLayer, i;
        if (!l.locked && l.visible) return l;
        for (i = 0; i < d.layers.length; i++) if (!d.layers[i].locked && d.layers[i].visible) return d.layers[i];
        fail("Every layer is locked or hidden.", "Unlock one with id_layers.");
    }
    function items(d, ids) { var o = [], i; for (i = 0; i < ids.length; i++) o.push(item(d, ids[i])); return o; }
    function kind(o) { return o.constructor.name; }
    function story(d, id) {
        var it = item(d, id);
        if (!(it instanceof TextFrame) && !(it instanceof TextPath)) {
            if (it.textPaths && it.textPaths.length) return it.textPaths[0].parentStory;
            fail("Item " + id + " is a " + kind(it) + ", not a text frame.");
        }
        return it.parentStory;
    }
    /** Styles can sit in groups: search all of them. "Group/Name" picks one. */
    var STYLES = { paragraph: "allParagraphStyles", character: "allCharacterStyles", object: "allObjectStyles", table: "allTableStyles", cell: "allCellStyles" };
    function styleName(s) { var n = s.name, p = s.parent; while (p && p.constructor.name.indexOf("StyleGroup") > 0) { n = p.name + "/" + n; p = p.parent; } return n; }
    function style(d, k, name) {
        var all = d[STYLES[k]], i, hits = [];
        for (i = 0; i < all.length; i++) if (all[i].name === name || styleName(all[i]) === name) hits.push(all[i]);
        if (hits.length > 1) fail(hits.length + " " + k + " styles are named \"" + name + "\".", "Use \"Group/Name\".");
        if (!hits.length) fail("No " + k + " style \"" + name + "\".", "List or create it with id_styles.");
        return hits[0];
    }

    // ------------------------------------------------------------------ values
    function pt(v) {
        if (typeof v === "number") return v;
        var m = /^\s*(-?[\d.]+)\s*(mm|cm|in|pt|px|pc)?\s*$/.exec(String(v));
        if (!m) fail("\"" + v + "\" is not a length.", "Use points, or text such as \"10 mm\".");
        var f = { mm: 72 / 25.4, cm: 72 / 2.54, "in": 72, pt: 1, px: 1, pc: 12 };
        return Number(m[1]) * f[m[2] || "pt"];
    }
    function hex2(n) { n = Math.round(n).toString(16); return n.length < 2 ? "0" + n : n; }
    /** A swatch name, "#RRGGBB" or "C=0 M=100 Y=0 K=0": found, or made. */
    function color(d, v) {
        var sw, m, c, val, space, name;
        if (v === null || v === "None") return d.swatches.itemByName("None");
        sw = d.swatches.itemByName(String(v));
        if (sw.isValid) return sw.getElements()[0];
        if ((m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v))) {
            val = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]; space = ColorSpace.RGB; name = "R=" + val[0] + " G=" + val[1] + " B=" + val[2];
        } else if ((m = /^C=?\s*([\d.]+)[ ,]+M=?\s*([\d.]+)[ ,]+Y=?\s*([\d.]+)[ ,]+K=?\s*([\d.]+)$/i.exec(v))) {
            val = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]; space = ColorSpace.CMYK; name = "C=" + val[0] + " M=" + val[1] + " Y=" + val[2] + " K=" + val[3];
        } else fail("No swatch \"" + v + "\".", "Use a swatch name, \"#RRGGBB\" or \"C=0 M=100 Y=0 K=0\".");
        c = d.colors.itemByName(name);
        return c.isValid ? c : d.colors.add({ name: name, model: ColorModel.PROCESS, space: space, colorValue: val });
    }
    function showColor(c) { try { return c && c.isValid ? (c.name || "") : null; } catch (e) { return null; } }
    function enumOf(s) {
        var m = /^([A-Z]\w+)\.([A-Z][A-Z0-9_]+)$/.exec(s), E;
        if (!m) return null;
        try { E = $.global[m[1]]; return E && E[m[2]] !== undefined ? E[m[2]] : null; } catch (e) { return null; }
    }
    function font(v) {
        var f = app.fonts.itemByName(v);
        if (f.isValid) return f;
        // A family without a style: any of its fonts will do.
        var fam = v.split("\t")[0], all = app.fonts.everyItem().fontFamily, i, near = [], seen = {};
        for (i = 0; i < all.length; i++) {
            if (all[i] === fam) return app.fonts[i];
            if (all[i].toLowerCase().indexOf(fam.toLowerCase().split(" ")[0]) >= 0 && !seen[all[i]]) { seen[all[i]] = 1; near.push(all[i]); }
        }
        fail("The font \"" + v + "\" is not installed.", near.length ? "Similar: " + near.slice(0, 12).join(", ") : "");
    }

    // Short names for common properties. Any other InDesign property works by its own name,
    // with dots for nested ones, and "Enum.VALUE" text for constants.
    var ALIGN = { left: "LEFT_ALIGN", center: "CENTER_ALIGN", right: "RIGHT_ALIGN", justify: "LEFT_JUSTIFIED", justifyAll: "FULLY_JUSTIFIED" };
    var TEXT = {
        paragraphStyle: "appliedParagraphStyle", characterStyle: "appliedCharacterStyle", font: "appliedFont", fontStyle: "fontStyle", size: "pointSize", leading: "leading",
        color: "fillColor", align: "justification", firstLineIndent: "firstLineIndent"
    };
    var ITEM = {
        objectStyle: "appliedObjectStyle", fill: "fillColor", stroke: "strokeColor", rotation: "rotationAngle", opacity: "transparencySettings.blendingSettings.opacity",
        blend: "transparencySettings.blendingSettings.blendMode", layer: "itemLayer", columns: "textFramePreferences.textColumnCount", gutter: "textFramePreferences.textColumnGutter",
        inset: "textFramePreferences.insetSpacing", vAlign: "textFramePreferences.verticalJustification", autoSize: "textFramePreferences.autoSizingType", wrap: "textWrapPreferences.textWrapMode", wrapOffset: "textWrapPreferences.textWrapOffset"
    };
    var WORDS = {
        vAlign: { top: "VerticalJustification.TOP_ALIGN", center: "VerticalJustification.CENTER_ALIGN", bottom: "VerticalJustification.BOTTOM_ALIGN", justify: "VerticalJustification.JUSTIFY_ALIGN" },
        wrap: { none: "TextWrapModes.NONE", box: "TextWrapModes.BOUNDING_BOX_TEXT_WRAP", shape: "TextWrapModes.CONTOUR", jump: "TextWrapModes.JUMP_OBJECT_TEXT_WRAP" },
        autoSize: { off: "AutoSizingTypeEnum.OFF", height: "AutoSizingTypeEnum.HEIGHT_ONLY", width: "AutoSizingTypeEnum.WIDTH_ONLY", both: "AutoSizingTypeEnum.HEIGHT_AND_WIDTH" }
    };
    var FIRST = ["paragraphStyle", "appliedParagraphStyle", "objectStyle", "characterStyle", "font", "appliedFont", "autoSize", "stroke"];

    function resolve(d, prop, v, where) {
        var last = prop.split(".").pop(), e;
        if (last === "appliedParagraphStyle" || last === "nextStyle") return style(d, "paragraph", v);
        if (last === "appliedCharacterStyle") return style(d, "character", v);
        if (last === "appliedObjectStyle") return style(d, "object", v);
        if (last === "appliedTableStyle") return style(d, "table", v);
        if (last === "appliedCellStyle") return style(d, "cell", v);
        if (last === "basedOn" && where) return style(d, where, v);
        if (last === "appliedFont") return font(v);
        if (last === "itemLayer") { e = d.layers.itemByName(v); if (!e.isValid) fail("No layer \"" + v + "\"."); return e; }
        if (/Color$/.test(last) && (typeof v === "string" || v === null)) return color(d, v);
        if (last === "justification" && ALIGN[v]) return Justification[ALIGN[v]];
        if (typeof v === "string") {
            e = enumOf(v);
            if (e !== null) return e;
            if (/^-?[\d.]+\s*(mm|cm|in|pt|pc)$/.test(v) && last !== "contents") return pt(v);
        }
        return v;
    }
    function same(got, want) {
        if (got === want) return true;
        if (typeof want === "number" && typeof got === "number") return Math.abs(got - want) < 0.01 + Math.abs(want) * 0.001;
        if (want instanceof Array && got instanceof Array) {
            if (got.length !== want.length) return false;
            for (var i = 0; i < want.length; i++) if (!same(got[i], want[i])) return false;
            return true;
        }
        try { if (want && got && want.name !== undefined && got.name !== undefined) return want.name === got.name; } catch (e) {}
        return String(got) === String(want);
    }
    function show(v) {
        var i, o;
        if (v === null || v === undefined || typeof v === "number" || typeof v === "boolean" || typeof v === "string") return typeof v === "number" ? R(v) : v;
        if (v instanceof Array) { o = []; for (i = 0; i < v.length; i++) o.push(show(v[i])); return o; }
        try { if (v.name !== undefined) return v.name; } catch (e) {}
        return String(v);
    }
    /** Set properties, read each back, and note what did not stick. */
    function put(d, rc, target, props, names, what, where) {
        var keys = [], k, i;
        for (i = 0; i < FIRST.length; i++) if (props[FIRST[i]] !== undefined) keys.push(FIRST[i]);
        for (k in props) if (props.hasOwnProperty(k) && props[k] !== undefined) { var dup = false; for (i = 0; i < keys.length; i++) if (keys[i] === k) dup = true; if (!dup) keys.push(k); }
        function one(key) {
            A.attempt(rc, what + key, function () {
                var v = props[key], path = ((names && names[key]) || key).split("."), o = target, n, last = path[path.length - 1], got;
                if (WORDS[key] && WORDS[key][v]) v = WORDS[key][v];
                if (key === "inset" && typeof v !== "object") v = [pt(v), pt(v), pt(v), pt(v)];
                if (key === "corner") {
                    var cs = ["topLeft", "topRight", "bottomLeft", "bottomRight"];
                    for (n = 0; n < 4; n++) { target[cs[n] + "CornerOption"] = v ? CornerOptions.ROUNDED_CORNER : CornerOptions.NONE; if (v) target[cs[n] + "CornerRadius"] = pt(v); }
                    return;
                }
                if (key === "shadow") {
                    o = target.transparencySettings.dropShadowSettings;
                    if (!v) { o.mode = ShadowMode.NONE; return; }
                    o.mode = ShadowMode.DROP;
                    if (typeof v === "object") for (n in v) if (v.hasOwnProperty(n)) o[n] = n === "effectColor" ? color(d, v[n]) : v[n];
                    return;
                }
                for (n = 0; n < path.length - 1; n++) { o = o[path[n]]; if (!o) fail("There is no \"" + path[n] + "\" here."); }
                v = resolve(d, path.join("."), v, where);
                if (!(last in o) && !(o.hasOwnProperty && o.hasOwnProperty(last))) { try { got = o[last]; } catch (e0) {} if (got === undefined) fail("\"" + last + "\" is not an InDesign property here."); }
                o[last] = v;
                if (last === "contents") return;
                try { got = o[last]; } catch (e) { return; }
                if (!same(got, v)) A.check(rc, what + key, show(v), show(got));
            });
        }
        for (i = 0; i < keys.length; i++) one(keys[i]);
    }

    // ------------------------------------------------------------------ geometry
    function box(it, pg) {
        var b = it.geometricBounds, p = pg || it.parentPage, q = p ? p.bounds : [0, 0, 0, 0];
        return { x: R(b[1] - q[1]), y: R(b[0] - q[0]), width: R(b[3] - b[1]), height: R(b[2] - b[0]) };
    }
    function bounds(p, a) {
        var q = p.bounds, x = pt(a.x || 0) + q[1], y = pt(a.y || 0) + q[0];
        return [y, x, y + pt(a.height), x + pt(a.width)];
    }
    function place(rc, it, a, pg) {
        var p = pg || it.parentPage, now, want = {}, k, got;
        if (!p) fail("Item " + it.id + " is on the pasteboard.", "Pass page.");
        now = box(it, p);
        for (k in now) if (now.hasOwnProperty(k)) want[k] = a[k] === undefined ? now[k] : pt(a[k]);
        if (a.width === undefined && a.height === undefined) it.move(undefined, [want.x - now.x, want.y - now.y]);
        else {
            if (it.rotationAngle || it.shearAngle) fail("Item " + it.id + " is rotated, so its width and height can't be set directly.", "Set rotation to 0 first.");
            it.geometricBounds = bounds(p, want);
        }
        got = box(it, p);
        for (k in want) if (want.hasOwnProperty(k) && Math.abs(got[k] - want[k]) > 0.05) A.check(rc, k, R(want[k]), got[k]);
        rc.applied.push("position");
    }

    // ------------------------------------------------------------------ reports
    function overset(st) {
        if (!st.overflows) return 0;
        var n = 0, i, c = st.textContainers;
        for (i = 0; i < c.length; i++) n += c[i].characters.length;
        return Math.max(1, st.characters.length - n);
    }
    function itemInfo(it, deep) {
        var o = { id: it.id, type: kind(it) }, st, g, l, k;
        if (it.name) o.name = it.name;
        o.page = pageRef(it.parentPage);
        g = box(it); for (k in g) o[k] = g[k];
        o.layer = it.itemLayer.name;
        if (it.locked) o.locked = true;
        if (!it.visible) o.visible = false;
        if (it.rotationAngle) o.rotation = R(it.rotationAngle);
        try { if (it.fillColor && it.fillColor.name !== "None") o.fill = showColor(it.fillColor); if (it.strokeWeight && it.strokeColor.name !== "None") { o.stroke = showColor(it.strokeColor); o.strokeWeight = R(it.strokeWeight); } } catch (e0) {}
        if (it instanceof TextFrame) {
            st = it.parentStory;
            o.text = String(it.contents).substr(0, deep ? 2000 : 80);
            if (st.textContainers.length > 1) { o.story = st.id; if (it.nextTextFrame) o.next = it.nextTextFrame.id; if (it.previousTextFrame) o.previous = it.previousTextFrame.id; }
            if (it.overflows) o.oversetCharacters = overset(st);
            if (st.tables.length) o.tables = it.tables.length;
        }
        if (it instanceof Group) o.items = it.pageItems.length;
        try {
            if (it.allGraphics.length === 1 && !(it instanceof Group)) {
                g = it.allGraphics[0]; o.graphic = { type: kind(g) };
                l = g.itemLink; if (l) { o.graphic.file = l.name; if (l.status !== LinkStatus.NORMAL) o.graphic.status = String(l.status); }
                if (g.effectivePpi) o.graphic.ppi = Math.round(Math.min(g.effectivePpi[0], g.effectivePpi[1]));
                if (deep) o.graphic.box = box(g, it.parentPage);
            }
        } catch (e1) {}
        if (deep) {
            try { o.objectStyle = it.appliedObjectStyle.name; } catch (e2) {}
            try { o.opacity = it.transparencySettings.blendingSettings.opacity; } catch (e3) {}
        }
        return o;
    }
    function brief(d) {
        var o = { name: d.name, saved: d.saved, dirty: d.modified, pages: d.pages.length, active: d.id === app.activeDocument.id };
        try { o.path = File(d.fullName).fsName; } catch (e) { o.path = null; }
        return o;
    }
    function problems(d) {
        var o = {}, i, x, list = [];
        for (i = 0; i < d.stories.length; i++) { x = d.stories[i]; if (x.overflows && x.textContainers.length) list.push({ item: x.textContainers[x.textContainers.length - 1].id, page: pageRef(x.textContainers[x.textContainers.length - 1].parentPage), oversetCharacters: overset(x) }); }
        if (list.length) o.oversetText = list;
        list = [];
        for (i = 0; i < d.fonts.length; i++) if (d.fonts[i].status !== FontStatus.INSTALLED) list.push({ font: d.fonts[i].name.replace("\t", " "), status: String(d.fonts[i].status) });
        if (list.length) o.fonts = list;
        list = [];
        for (i = 0; i < d.links.length; i++) if (d.links[i].status !== LinkStatus.NORMAL && d.links[i].status !== LinkStatus.LINK_EMBEDDED) list.push({ link: d.links[i].id, name: d.links[i].name, status: String(d.links[i].status) });
        if (list.length) o.links = list;
        return o;
    }
    function layers(d) { var o = [], i, l; for (i = 0; i < d.layers.length; i++) { l = d.layers[i]; o.push({ name: l.name, visible: l.visible, locked: l.locked, printable: l.printable }); } return o; }
    function parents(d) { return d.masterSpreads.everyItem().name; }
    function pageInfo(p) {
        var b = p.bounds, m = p.marginPreferences, o = { page: pageRef(p), name: p.name, width: R(b[3] - b[1]), height: R(b[2] - b[0]), margins: { top: R(m.top), bottom: R(m.bottom), left: R(m.left), right: R(m.right) }, items: p.pageItems.length };
        if (m.columnCount > 1) { o.columns = m.columnCount; o.gutter = R(m.columnGutter); }
        if (p.appliedMaster) o.parent = p.appliedMaster.name;
        if (p.side !== PageSideOptions.SINGLE_SIDED) o.side = p.side === PageSideOptions.LEFT_HAND ? "left" : "right"; // facing pages: "left" margin means inside
        return o;
    }

    O.status = function () {
        var o = { appVersion: app.version, documents: [], locale: String(app.locale) }, i;
        for (i = 0; i < app.documents.length; i++) o.documents.push(brief(app.documents[i]));
        return o;
    };
    O.documentInfo = function (a) {
        var d = doc(a.doc), o = brief(d), p = d.documentPreferences, i, from = a.offset || 0;
        o.facingPages = p.facingPages; o.bleed = R(p.documentBleedTopOffset); o.layers = layers(d); o.parents = parents(d); o.pageList = [];
        for (i = from; i < d.pages.length && i < from + 50; i++) o.pageList.push(pageInfo(d.pages[i]));
        if (i < d.pages.length) o.nextOffset = i;
        o.counts = { stories: d.stories.length, links: d.links.length, swatches: d.swatches.length, paragraphStyles: d.allParagraphStyles.length, sections: d.sections.length };
        o.problems = problems(d); o.undo = d.undoName || null;
        return o;
    };

    // ------------------------------------------------------------------ files
    O.newDocument = function (a) {
        var d = a.preset ? app.documents.add(true, app.documentPresets.itemByName(a.preset)) : app.documents.add(), p = d.documentPreferences, m, i, w = a.width, h = a.height, S = { A3: ["297mm", "420mm"], A4: ["210mm", "297mm"], A5: ["148mm", "210mm"], A6: ["105mm", "148mm"], Letter: [612, 792], Legal: [612, 1008], Tabloid: [792, 1224] };
        try {
            if (a.size) { w = S[a.size][0]; h = S[a.size][1]; }
            if (a.facingPages !== undefined) p.facingPages = a.facingPages;
            if (w && h) { p.pageWidth = pt(w); p.pageHeight = pt(h); }
            if (a.landscape) { w = p.pageWidth; h = p.pageHeight; if (h > w) { p.pageWidth = h; p.pageHeight = w; } }
            if (a.pages) p.pagesPerDocument = a.pages;
            if (a.bleed !== undefined) { p.documentBleedUniformSize = true; p.documentBleedTopOffset = pt(a.bleed); }
            for (i = 0; i < d.masterSpreads.length; i++) for (m = 0; m < d.masterSpreads[i].pages.length; m++) margins(d.masterSpreads[i].pages[m], a);
            for (i = 0; i < d.pages.length; i++) margins(d.pages[i], a);
        } catch (e) { d.close(SaveOptions.NO); throw e; }
        return O.documentInfo({});
    };
    function margins(p, a) {
        var m = p.marginPreferences, k = ["top", "bottom", "left", "right"], i, v = a.margins, all = {};
        if (v !== undefined) {
            for (i = 0; i < 4; i++) all[k[i]] = typeof v === "object" ? v[k[i]] : v;
            for (i = 0; i < 4; i++) if (all[k[i]] !== undefined) m[k[i]] = pt(all[k[i]]);
        }
        if (a.columns !== undefined) m.columnCount = a.columns;
        if (a.gutter !== undefined) m.columnGutter = pt(a.gutter);
    }
    O.open = function (a) {
        var f = File(a.path), i, d;
        if (!f.exists) fail("File not found: " + a.path);
        for (i = 0; i < app.documents.length; i++) { try { if (File(app.documents[i].fullName).fsName === f.fsName) { app.activeDocument = app.documents[i]; d = O.documentInfo({}); d.alreadyOpen = true; return d; } } catch (e) {} }
        d = app.open(f);
        app.activeDocument = d;
        return O.documentInfo({});
    };
    O.save = function (a) {
        var d = doc(a.doc), f, was;
        if (!a.path) { if (!d.saved) fail("\"" + d.name + "\" has never been saved.", "Pass a path."); d.save(); }
        else {
            f = File(a.path);
            if (/\.idml$/i.test(a.path)) d.exportFile(ExportFormat.INDESIGN_MARKUP, f);
            else if (a.copy) d.saveACopy(f, /\.indt$/i.test(a.path));
            else d.save(f, /\.indt$/i.test(a.path));
        }
        f = File(a.path || d.fullName);
        if (!f.exists) fail("The file was not written: " + f.fsName);
        was = brief(doc(a.copy || /\.idml$/i.test(a.path || "") ? a.doc : undefined));
        return { path: f.fsName, bytes: f.length, document: was };
    };
    O.close = function (a) {
        var d = doc(a.doc), n = d.name;
        if (d.modified && !a.discard) fail("\"" + n + "\" has unsaved changes.", "Save it with id_save, or pass discard: true.");
        d.close(SaveOptions.NO);
        return { closed: n, open: app.documents.length };
    };
    /** "1-3,5" (counted from the first page) as InDesign wants it, whatever the page numbering. */
    function range(d, s) {
        if (!s) return PageRange.ALL_PAGES;
        var ps = String(s).split(","), i, m, out = [], j;
        for (i = 0; i < ps.length; i++) {
            m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(ps[i]);
            if (!m) fail("Bad page range \"" + s + "\".", "Use e.g. \"1-3,5\".");
            for (j = 1; j < 3; j++) if (m[j] && (Number(m[j]) < 1 || Number(m[j]) > d.pages.length)) fail("Page " + m[j] + " does not exist: the document has " + d.pages.length + ".");
            out.push("+" + m[1] + (m[2] ? "-+" + m[2] : ""));
        }
        return out.join(",");
    }
    function keeping(prefs, names, fn) { // app-wide export settings: put them back
        var was = {}, i;
        for (i = 0; i < names.length; i++) { try { was[names[i]] = prefs[names[i]]; } catch (e) {} }
        try { return fn(); } finally { for (i = 0; i < names.length; i++) { try { if (was[names[i]] !== undefined) prefs[names[i]] = was[names[i]]; } catch (e2) {} } }
    }
    function raster(d, a, f) {
        var png = a.format === "png", P = png ? app.pngExportPreferences : app.jpegExportPreferences, r = range(d, a.pages);
        keeping(P, png ? ["pngExportRange", "pageString", "exportResolution", "pngQuality", "transparentBackground", "exportingSpread", "pngColorSpace", "antiAlias"] : ["jpegExportRange", "pageString", "exportResolution", "jpegQuality", "exportingSpread", "jpegColorSpace", "antiAlias"], function () {
            if (png) { P.pngExportRange = typeof r === "string" ? PNGExportRangeEnum.EXPORT_RANGE : PNGExportRangeEnum.EXPORT_ALL; P.pngQuality = PNGQualityEnum.MAXIMUM; P.transparentBackground = !!a.transparent; P.pngColorSpace = PNGColorSpaceEnum.RGB; }
            else { P.jpegExportRange = typeof r === "string" ? ExportRangeOrAllPages.EXPORT_RANGE : ExportRangeOrAllPages.EXPORT_ALL; P.jpegQuality = JPEGOptionsQuality.MAXIMUM; P.jpegColorSpace = JpegColorSpaceEnum.RGB; }
            if (typeof r === "string") P.pageString = r;
            P.exportResolution = a.resolution || 150; P.exportingSpread = !!a.spreads; P.antiAlias = true;
            d.exportFile(png ? ExportFormat.PNG_FORMAT : ExportFormat.JPG, f);
        });
    }
    O["export"] = function (a) {
        var d = doc(a.doc), f = File(a.path), P = app.pdfExportPreferences, preset;
        if (a.format === "png" || a.format === "jpg") raster(d, a, f);
        else if (a.format === "pdf") {
            if (a.preset) { preset = app.pdfExportPresets.itemByName(a.preset); if (!preset.isValid) fail("No PDF preset \"" + a.preset + "\".", "Presets: " + app.pdfExportPresets.everyItem().name.join(", ")); }
            keeping(P, ["pageRange", "exportReaderSpreads", "useDocumentBleedWithPDF", "cropMarks", "viewPDF"], function () {
                P.pageRange = range(d, a.pages); P.viewPDF = false;
                if (!preset) { if (a.spreads !== undefined) P.exportReaderSpreads = a.spreads; if (a.marks !== undefined) { P.cropMarks = a.marks; P.useDocumentBleedWithPDF = a.marks; } }
                if (a.interactive) { app.interactivePDFExportPreferences.pageRange = range(d, a.pages); app.interactivePDFExportPreferences.viewPDF = false; d.exportFile(ExportFormat.INTERACTIVE_PDF, f); }
                else if (preset) d.exportFile(ExportFormat.PDF_TYPE, f, false, preset); else d.exportFile(ExportFormat.PDF_TYPE, f, false);
            });
        } else if (a.format === "epub" || a.format === "epubFixed") d.exportFile(a.format === "epub" ? ExportFormat.EPUB : ExportFormat.FIXED_LAYOUT_EPUB, f, false);
        else if (a.format === "html") d.exportFile(ExportFormat.HTML, f, false);
        else if (a.format === "xml") d.exportFile(ExportFormat.XML, f, false);
        else fail("Unknown format " + a.format);
        return { document: d.name, problems: problems(d) };
    };
    O.preview = function (a) {
        var d = doc(a.doc), p = page(d, a.page), b, res;
        if (isParent(p)) fail("Parent pages can't be exported.", "Preview a page that uses " + p.parent.name + ".");
        b = p.bounds; res = Math.max(20, Math.min(300, Math.round(72 * a.maxSize / Math.max(b[2] - b[0], b[3] - b[1]))));
        raster(d, { format: "png", pages: String(p.documentOffset + 1), resolution: res, spreads: false }, File(a.out));
        return { document: d.name, page: pageRef(p), pages: d.pages.length, problems: problems(d) };
    };
    O["package"] = function (a) {
        var d = doc(a.doc), f = Folder(a.path);
        if (!d.saved || d.modified) fail("Save the document first (id_save).");
        if (!f.exists && !f.create()) fail("Could not create " + a.path);
        var ok = d.packageForPrint(f, true, true, true, true, false, true, a.report !== false, a.idml !== false, !!a.pdf);
        var list = [], fs = f.getFiles(), i;
        for (i = 0; i < fs.length; i++) list.push(decodeURI(fs[i].name) + (fs[i] instanceof Folder ? "/ (" + fs[i].getFiles().length + ")" : ""));
        if (!ok || !list.length) fail("InDesign did not write the package.");
        return { path: f.fsName, files: list };
    };

    // ------------------------------------------------------------------ pages and layers
    O.pages = function (a) {
        var d = doc(a.doc), rc = A.receipt(), p, i, n = d.pages.length, m, made = [], s, at;
        if (a.op === "add") {
            for (i = 0; i < (a.count || 1); i++) {
                at = a.at === undefined ? d.pages.length : Math.min(a.at - 1 + i, d.pages.length); // BEFORE misses the place in a two-page spread
                if (at) d.pages.add(LocationOptions.AFTER, d.pages[at - 1]); else d.pages.add(LocationOptions.AT_BEGINNING);
                p = d.pages[at];
                if (a.parent) p.appliedMaster = a.parent === "None" ? NothingEnum.NOTHING : page(d, a.parent).parent;
                made.push(pageRef(p));
            }
            A.check(rc, "pages", n + (a.count || 1), d.pages.length); rc.applied.push("add"); rc.added = made;
        } else if (a.op === "addParent") {
            m = d.masterSpreads.add(a.facing === false ? 1 : (d.documentPreferences.facingPages ? 2 : 1), a.prefix ? { namePrefix: a.prefix, baseName: a.name || "Parent" } : { baseName: a.name || "Parent" });
            rc.applied.push("addParent"); rc.parent = m.name;
        } else {
            p = page(d, a.page);
            if (a.op === "remove") {
                if (p.pageItems.length && !a.withItems) fail("Page " + a.page + " has " + p.pageItems.length + " items.", "Pass withItems: true to delete it with them.");
                if (isParent(p)) p.parent.remove(); else { p.remove(); A.check(rc, "pages", n - 1, d.pages.length); }
                rc.applied.push("remove");
            } else if (a.op === "duplicate") { p = p.duplicate(LocationOptions.AFTER, p); rc.applied.push("duplicate"); rc.added = [pageRef(p)]; }
            else if (a.op === "move") { if (!a.at || a.at > n) fail("Pass at: the page's new number (1 to " + n + ")."); i = p.documentOffset + 1; if (a.at !== i) p.move(a.at > i ? LocationOptions.AFTER : LocationOptions.BEFORE, d.pages[a.at - 1]); rc.applied.push("move"); }
            else if (a.op === "set") {
                if (a.parent !== undefined) A.attempt(rc, "parent", function () { p.appliedMaster = a.parent === "None" ? NothingEnum.NOTHING : page(d, a.parent).parent; });
                if (a.width !== undefined && a.height !== undefined) A.attempt(rc, "size", function () {
                    p.resize(CoordinateSpaces.INNER_COORDINATES, AnchorPoint.TOP_LEFT_ANCHOR, ResizeMethods.REPLACING_CURRENT_DIMENSIONS_WITH, [pt(a.width), pt(a.height)]);
                });
                if (a.margins !== undefined || a.columns !== undefined || a.gutter !== undefined) A.attempt(rc, "margins", function () { margins(p, a); });
                if (a.startNumber !== undefined || a.numberStyle || a.sectionPrefix !== undefined) A.attempt(rc, "section", function () {
                    s = p.appliedSection;
                    if (s.pageStart.id !== p.id) s = d.sections.add(p);
                    if (a.startNumber !== undefined) { s.continueNumbering = false; s.pageNumberStart = a.startNumber; }
                    if (a.numberStyle) s.pageNumberStyle = PageNumberStyle[{ arabic: "ARABIC", roman: "LOWER_ROMAN", ROMAN: "UPPER_ROMAN", letters: "LOWER_LETTERS", LETTERS: "UPPER_LETTERS" }[a.numberStyle]];
                    if (a.sectionPrefix !== undefined) { s.sectionPrefix = a.sectionPrefix; s.includeSectionPrefix = !!a.sectionPrefix; }
                });
                rc.page = pageInfo(p);
            } else if (a.op === "guides") {
                function guide(vertical, at) { p.guides.add(workLayer(d), { orientation: vertical ? HorizontalOrVertical.VERTICAL : HorizontalOrVertical.HORIZONTAL, location: at }); }
                var want, g = a.guides || {}, b = p.bounds, mp = p.marginPreferences, in_ = g.within === "margins", lines = [[], []], k, from, size, cnt, gap;
                // On a left-hand page of a spread "left" is the outer margin.
                var left = p.side === PageSideOptions.LEFT_HAND ? mp.right : mp.left, right = p.side === PageSideOptions.LEFT_HAND ? mp.left : mp.right;
                for (k = 0; k < 2; k++) { // 0: vertical guides (columns), 1: horizontal (rows)
                    want = (k ? g.horizontal : g.vertical) || []; for (i = 0; i < want.length; i++) lines[k].push(pt(want[i]));
                    cnt = k ? g.rows : g.columns; gap = g.gutter === undefined ? 12 : pt(g.gutter);
                    if (cnt) {
                        size = k ? b[2] - b[0] : b[3] - b[1]; from = 0;
                        if (in_) { from = k ? mp.top : left; size -= k ? mp.top + mp.bottom : left + right; }
                        size = (size - gap * (cnt - 1)) / cnt; if (size <= 0) fail("The gutter leaves no room for " + cnt + (k ? " rows." : " columns."));
                        for (i = 0; i < cnt; i++) { if (i || in_) lines[k].push(from + i * (size + gap)); if (i < cnt - 1 || in_) lines[k].push(from + i * (size + gap) + size); }
                    }
                }
                if (!g.clear && !lines[0].length && !lines[1].length) fail("Pass guides: vertical, horizontal, columns, rows or clear.");
                if (g.clear) for (i = p.guides.length - 1; i >= 0; i--) { if (p.guides[i].locked) p.guides[i].locked = false; p.guides[i].remove(); }
                n = p.guides.length;
                for (k = 0; k < 2; k++) { lines[k].sort(function (x, y) { return x - y; }); for (i = 0; i < lines[k].length; i++) if (!i || lines[k][i] - lines[k][i - 1] > 0.01) guide(!k, lines[k][i]); }
                made = { vertical: [], horizontal: [] };
                for (i = 0; i < p.guides.length; i++) made[p.guides[i].orientation === HorizontalOrVertical.VERTICAL ? "vertical" : "horizontal"].push(R(p.guides[i].location));
                rc.applied.push("guides"); rc.guides = made; n = 0; for (k = 0; k < 2; k++) for (i = 0; i < lines[k].length; i++) if (!i || lines[k][i] - lines[k][i - 1] > 0.01) n++;
                if (g.clear) A.check(rc, "guides", n, p.guides.length);
            } else if (a.op === "override") { // parent items become editable on this page
                m = p.appliedMaster; if (!m) fail("This page has no parent."); made = m.allPageItems; s = [];
                for (i = 0; i < made.length; i++) if (made[i].parent instanceof MasterSpread || made[i].parent instanceof Page) { try { s.push(itemInfo(made[i].override(p))); } catch (e) { rc.failed.push({ what: "item " + made[i].id, error: e.message }); } }
                rc.applied.push("override"); rc.items = s; if (!made.length) rc.note = "The parent page is empty.";
            }
        }
        rc.pages = d.pages.length; rc.parents = parents(d);
        return rc;
    };
    O.layers = function (a) {
        var d = doc(a.doc), rc = A.receipt(), l, set = {};
        if (a.op === "add") { l = d.layers.add({ name: a.name }); rc.applied.push("add"); }
        else if (a.op !== "list") { l = d.layers.itemByName(a.name); if (!l.isValid) fail("No layer \"" + a.name + "\"."); }
        if (a.op === "remove") {
            if (l.allPageItems.length && !a.withItems) fail("Layer \"" + a.name + "\" has " + l.allPageItems.length + " items.", "Pass withItems: true.");
            l.remove(); rc.applied.push("remove");
        } else if (l) {
            if (a.rename) set.name = a.rename;
            set.visible = a.visible; set.locked = a.locked; set.printable = a.printable;
            put(d, rc, l, set, null, "");
            if (a.position) A.attempt(rc, "position", function () { l.move(a.position === "front" ? LocationOptions.AT_BEGINNING : LocationOptions.AT_END); });
        }
        rc.layers = layers(d);
        return rc;
    };

    // ------------------------------------------------------------------ items
    O.listItems = function (a) {
        var d = doc(a.doc), src, out = [], i, from = a.offset || 0, n = 0, max = a.limit || 100, it, t;
        if (a.ids) { src = items(d, a.ids); max = src.length; } else src = a.page === undefined ? d.pageItems.everyItem().getElements() : page(d, a.page).pageItems.everyItem().getElements();
        for (i = 0; i < src.length; i++) {
            it = src[i].getElements()[0];
            if (a.layer && it.itemLayer.name !== a.layer) continue;
            t = a.type;
            if (t && !((t === "text" && it instanceof TextFrame) || (t === "image" && it.allGraphics && it.allGraphics.length) || (t === "group" && it instanceof Group) || (t === "empty" && !(it instanceof TextFrame) && !(it instanceof Group) && !it.allGraphics.length))) continue;
            if (a.name && it.name !== a.name) continue;
            if (n++ < from) continue;
            if (out.length < max) out.push(itemInfo(it, !!a.ids));
        }
        return { total: n, items: out, nextOffset: from + out.length < n ? from + out.length : undefined };
    };
    function fit(it, how) {
        var M = { fill: "FILL_PROPORTIONALLY", fit: "PROPORTIONALLY", center: "CENTER_CONTENT", frameToContent: "FRAME_TO_CONTENT", stretch: "CONTENT_TO_FRAME" };
        it.fit(FitOptions[M[how]]);
        if (how === "fill" || how === "fit") it.fit(FitOptions.CENTER_CONTENT);
    }
    function load(it, a) {
        var f = File(a.file), g;
        if (!f.exists) fail("File not found: " + a.file);
        if (/\.pdf$|\.ai$/i.test(a.file) && a.filePage) app.pdfPlacePreferences.pageNumber = a.filePage;
        try { g = it.place(f); } finally { if (a.filePage) app.pdfPlacePreferences.pageNumber = 1; }
        if (!g || !g.length) fail("InDesign could not place " + a.file + ".");
        return g;
    }
    O.addItem = function (a) {
        var d = doc(a.doc), rc = A.receipt(), p = page(d, a.page), l, it, b, t = a.type, i, set = a.props || {}, g, more;
        if (t !== "line" && (a.width === undefined || a.height === undefined)) fail("Pass width and height.");
        l = set.layer ? resolve(d, "itemLayer", set.layer) : workLayer(d);
        if (l.locked) fail("Layer \"" + l.name + "\" is locked.");
        if (t === "text" || t === "document") it = p.textFrames.add(l);
        else if (t === "ellipse") it = p.ovals.add(l);
        else if (t === "polygon") it = p.polygons.add(l, a.sides || 6, a.star || 0);
        else if (t === "line") it = p.graphicLines.add(l);
        else it = p.rectangles.add(l);
        try {
            if (t === "line") {
                b = p.bounds; if (a.x2 === undefined || a.y2 === undefined) fail("A line needs x, y, x2 and y2.");
                it.paths[0].entirePath = [[pt(a.x || 0) + b[1], pt(a.y || 0) + b[0]], [pt(a.x2) + b[1], pt(a.y2) + b[0]]];
                if (!it.strokeWeight) it.strokeWeight = 1;
            } else it.geometricBounds = bounds(p, a);
            // InDesign outlines new shapes in black by default.
            if (t !== "line" && set.stroke === undefined && set.strokeWeight === undefined && !set.objectStyle) it.strokeColor = color(d, "None");
            if (a.name) it.name = a.name;
            if (t === "text" && a.text !== undefined) it.contents = a.text;
            if (t === "document") {
                load(it, a);
                if (a.format) { put(d, rc, it.parentStory.texts[0], a.format, TEXT, "text "); a.format = null; } // before counting pages
                if (a.autoflow) { // add linked frames, on new pages, until the text ends
                    more = [it.id]; b = it;
                    for (i = 0; i < 500 && it.parentStory.overflows; i++) {
                        p = d.pages.add(LocationOptions.AT_END); g = p.textFrames.add(l); g.geometricBounds = bounds(p, a);
                        g.previousTextFrame = b; b = g; more.push(g.id);
                        if (!g.characters.length) break; // something is too big for the frame
                    }
                    rc.frames = more;
                }
            }
            if (t === "image") { load(it, a); fit(it, a.fit || "fill"); }
        } catch (e) { it.remove(); throw e; }
        rc.applied.push("add " + t);
        delete set.layer;
        put(d, rc, it, set, ITEM, "");
        if (a.format) put(d, rc, it.parentStory.texts[0], a.format, TEXT, "text ");
        rc.item = itemInfo(it, true);
        return rc;
    };
    O.setItems = function (a) {
        var d = doc(a.doc), rc = A.receipt(), its = items(d, a.ids), i, out = [];
        function one(it) {
            var tag = its.length > 1 ? it.id + " " : "", pg = a.page === undefined ? null : page(d, a.page);
            if (it.locked && !(a.props && a.props.locked === false)) { rc.failed.push({ what: tag + "item", error: "It is locked: set locked to false first." }); return; }
            if (it.locked) it.locked = false;
            if (pg && it.parentPage !== pg) A.attempt(rc, tag + "page", function () { var b = box(it); it.move(pg); if (a.x === undefined) a.x = b.x; if (a.y === undefined) a.y = b.y; });
            if (a.file) A.attempt(rc, tag + "file", function () { load(it, a); fit(it, a.fit || "fill"); });
            if (a.x !== undefined || a.y !== undefined || a.width !== undefined || a.height !== undefined) A.attempt(rc, tag + "position", function () { place(rc, it, a, pg); rc.applied.pop(); });
            if (a.props) put(d, rc, it, a.props, ITEM, tag);
            if (a.fit && !a.file) A.attempt(rc, tag + "fit", function () { fit(it, a.fit); });
            out.push(itemInfo(it, its.length === 1));
        }
        for (i = 0; i < its.length; i++) one(its[i]);
        rc.items = out;
        return rc;
    };
    O.itemOp = function (a) {
        var d = doc(a.doc), rc = A.receipt(), its = items(d, a.ids), i, g, n, prev, S = { duplicate: 1, "delete": 1, front: 1, back: 1, forward: 1, backward: 1, ungroup: 1 }, made = [], AL = { left: "LEFT_EDGES", right: "RIGHT_EDGES", top: "TOP_EDGES", bottom: "BOTTOM_EDGES", centerX: "HORIZONTAL_CENTERS", centerY: "VERTICAL_CENTERS" };
        function one(it, id) {
            A.attempt(rc, a.op + " " + id, function () {
                if (a.op === "duplicate") { n = it.duplicate(undefined, [pt(a.dx || 0), pt(a.dy || 0)]); if (a.page !== undefined) { var b = box(it); n.move(page(d, a.page)); place(A.receipt(), n, { x: b.x + pt(a.dx || 0), y: b.y + pt(a.dy || 0) }, page(d, a.page)); } made.push(itemInfo(n)); }
                else if (a.op === "delete") { it.remove(); if (d.pageItems.itemByID(id).isValid) fail("It is still there."); }
                else if (a.op === "front") it.bringToFront(); else if (a.op === "back") it.sendToBack();
                else if (a.op === "forward") it.bringForward(); else if (a.op === "backward") it.sendBackward();
                else if (a.op === "ungroup") { if (!(it instanceof Group)) fail("Not a group."); var ks = it.pageItems.everyItem().getElements(), j, ids = []; for (j = 0; j < ks.length; j++) ids.push(ks[j].id); it.ungroup(); for (j = 0; j < ids.length; j++) made.push(itemInfo(item(d, ids[j]))); }
            });
        }
        if (S[a.op]) for (i = 0; i < its.length; i++) one(its[i], a.ids[i]);
        else if (a.op === "group") { if (its.length < 2) fail("Pass two or more ids."); g = (its[0].parentPage || its[0].parent).groups.add(its); if (a.name) g.name = a.name; made.push(itemInfo(g)); rc.applied.push("group"); }
        else if (a.op === "align" || a.op === "distribute") {
            if (!AL[a.edge]) fail("Pass edge: left, right, top, bottom, centerX or centerY.");
            var to = AlignDistributeBounds[{ items: "ITEM_BOUNDS", page: "PAGE_BOUNDS", margins: "MARGIN_BOUNDS" }[a.to || (its.length > 1 ? "items" : "page")]];
            if (a.op === "align") d.align(its, AlignOptions[AL[a.edge]], to); else d.distribute(its, DistributeOptions[AL[a.edge]], to, a.space !== undefined, a.space === undefined ? 0 : pt(a.space));
            rc.applied.push(a.op); for (i = 0; i < its.length; i++) made.push(itemInfo(its[i]));
        } else if (a.op === "thread") {
            for (i = 1; i < its.length; i++) { prev = its[i - 1]; its[i].previousTextFrame = prev; A.check(rc, "thread " + a.ids[i], a.ids[i - 1], its[i].previousTextFrame ? its[i].previousTextFrame.id : null); }
            rc.applied.push("thread"); for (i = 0; i < its.length; i++) made.push(itemInfo(its[i]));
        } else if (a.op === "unthread") { for (i = 0; i < its.length; i++) its[i].previousTextFrame = NothingEnum.NOTHING; rc.applied.push("unthread"); for (i = 0; i < its.length; i++) made.push(itemInfo(its[i])); }
        else if (a.op === "outline") { for (i = 0; i < its.length; i++) { g = its[i].createOutlines(true); for (n = 0; n < g.length; n++) made.push(itemInfo(g[n])); } rc.applied.push("outline"); }
        else fail("Unknown op " + a.op);
        if (made.length) rc.items = made;
        return rc;
    };

    // ------------------------------------------------------------------ text
    /** The part of a story to work on: all, paragraphs [from, to], characters [from, to], or found text. */
    function parts(st, a) {
        var out = [], i, s, n;
        function sub(coll, r, what) {
            n = coll.length; if (r[0] < 0 || r[1] >= n || r[1] < r[0]) fail(what + " " + r.join("-") + " don't exist: there are " + n + " (counted from 0).");
            return coll.itemByRange(coll[r[0]], coll[r[1]]).getElements()[0];
        }
        if (a.paragraphs) return [sub(st.paragraphs, a.paragraphs, "Paragraphs")];
        if (a.characters) return [sub(st.characters, a.characters, "Characters")];
        if (a.find !== undefined) {
            s = String(st.contents); i = s.indexOf(a.find);
            if (i < 0 || !a.find.length) fail("\"" + a.find + "\" is not in this story.");
            while (i >= 0) { out.push(sub(st.characters, [i, i + a.find.length - 1], "Characters")); if (!a.all) break; i = s.indexOf(a.find, i + a.find.length); }
            return out;
        }
        return [st.texts[0]];
    }
    function runs(st, from, max) {
        var o = [], i, p;
        for (i = from; i < st.paragraphs.length && i < from + max; i++) {
            p = st.paragraphs[i];
            o.push({ paragraph: i, text: String(p.contents).replace(/\r$/, ""), style: p.appliedParagraphStyle.name, font: p.appliedFont.name ? p.appliedFont.name.replace("\t", " ") : String(p.appliedFont), size: R(p.pointSize) });
        }
        return o;
    }
    O.text = function (a) {
        var d = doc(a.doc), rc = A.receipt(), st = story(d, a.item), ps, i, ip, SP = { pageNumber: "AUTO_PAGE_NUMBER", nextPageNumber: "NEXT_PAGE_NUMBER", section: "SECTION_MARKER", columnBreak: "COLUMN_BREAK", frameBreak: "FRAME_BREAK", pageBreak: "PAGE_BREAK", footnote: 1 }, from = a.offset || 0, o;
        if (a.op !== "get") {
            if (a.op === "set") {
                ps = a.paragraphs || a.characters || a.find !== undefined ? parts(st, a) : null;
                if (!ps) { st.contents = a.text; A.check(rc, "text", a.text.length, String(st.contents).length); }
                else for (i = ps.length - 1; i >= 0; i--) ps[i].contents = a.text;
            } else if (a.op === "insert") {
                if (a.at === "start") ip = st.insertionPoints[0]; else if (a.at === undefined || a.at === "end") ip = st.insertionPoints[-1];
                else { if (a.at > st.characters.length) fail("The story has " + st.characters.length + " characters."); ip = st.insertionPoints[a.at]; }
                if (a.special === "footnote") { o = ip.footnotes.add(); o.insertionPoints[-1].contents = a.text || ""; }
                else if (/Break$/.test(a.special || "")) ip.contents = SpecialCharacters[SP[a.special]];
                else if (a.special) ip.contents = SpecialCharacters[SP[a.special]];
                else ip.contents = a.text;
            }
            rc.applied.push(a.op);
        }
        if (a.format) {
            ps = parts(st, a.op === "set" && a.find !== undefined ? { find: a.text, all: a.all } : a);
            for (i = 0; i < ps.length; i++) put(d, rc, ps[i], a.format, TEXT, "");
            if (ps.length > 1) rc.places = ps.length;
        }
        o = runs(st, from, a.op === "get" ? 60 : 10);
        rc.story = { id: st.id, characters: st.characters.length, paragraphs: st.paragraphs.length, frames: st.textContainers.length, oversetCharacters: overset(st), text: o };
        if (from + o.length < st.paragraphs.length) rc.story.nextOffset = from + o.length;
        return a.op === "get" ? rc.story : rc;
    };
    O.findChange = function (a) {
        var d = doc(a.doc), grep = a.mode === "grep", F = grep ? "findGrepPreferences" : "findTextPreferences", C = grep ? "changeGrepPreferences" : "changeTextPreferences", N = NothingEnum.NOTHING, OP = grep ? "findChangeGrepOptions" : "findChangeTextOptions", rc = A.receipt(), hits, i, out = [], n, tgt = a.item === undefined ? d : story(d, a.item), t;
        app[F] = N; app[C] = N;
        try {
            if (a.find !== undefined) app[F].findWhat = a.find;
            if (a.findFormat) put(d, rc, app[F], a.findFormat, TEXT, "find ");
            app[OP].includeMasterPages = !!a.parents; app[OP].includeFootnotes = true; app[OP].includeHiddenLayers = false; app[OP].includeLockedLayersForFind = false; app[OP].includeLockedStoriesForFind = false;
            if (!grep) { app[OP].caseSensitive = !!a.caseSensitive; app[OP].wholeWord = !!a.wholeWord; }
            if (rc.failed.length) return rc;
            hits = grep ? tgt.findGrep() : tgt.findText(); n = hits.length;
            for (i = 0; i < n && i < 30; i++) { t = hits[i].parentTextFrames; out.push({ text: String(hits[i].contents).substr(0, 80), item: t && t.length ? t[0].id : null, page: t && t.length ? pageRef(t[0].parentPage) : null }); }
            if (a.change === undefined && !a.changeFormat) return { found: n, places: out };
            if (a.change !== undefined) app[C].changeTo = a.change;
            if (a.changeFormat) put(d, rc, app[C], a.changeFormat, TEXT, "change ");
            if (rc.failed.length) return rc;
            hits = grep ? tgt.changeGrep() : tgt.changeText();
            A.check(rc, "changed", n, hits.length); rc.applied.push("change"); rc.changed = hits.length; rc.places = out; rc.problems = problems(d);
            return rc;
        } finally { app[F] = N; app[C] = N; }
    };

    // ------------------------------------------------------------------ styles and colours
    var MAKE = { paragraph: "paragraphStyles", character: "characterStyles", object: "objectStyles", table: "tableStyles", cell: "cellStyles" };
    O.styles = function (a) {
        var d = doc(a.doc), rc = A.receipt(), s, i, all = d[STYLES[a.kind]], out = [], names = a.kind === "object" ? ITEM : TEXT, o, r;
        if (a.op === "list") {
            for (i = 0; i < all.length; i++) {
                o = { name: styleName(all[i]) };
                if (a.kind === "paragraph" || a.kind === "character") { try { if (all[i].pointSize !== NothingEnum.NOTHING) { o.font = String(all[i].appliedFont.name || all[i].appliedFont).replace("\t", " "); o.size = show(all[i].pointSize); o.color = showColor(all[i].fillColor); } } catch (e) {} }
                try { if (all[i].basedOn && all[i].basedOn.name) o.basedOn = all[i].basedOn.name; } catch (e2) {}
                out.push(o);
            }
            return { kind: a.kind, styles: out };
        }
        if (a.op === "create") {
            for (i = 0; i < all.length; i++) if (all[i].name === a.name) fail("The " + a.kind + " style \"" + a.name + "\" exists.", "Change it with op update.");
            s = d[MAKE[a.kind]].add({ name: a.name }); rc.applied.push("create");
        } else s = style(d, a.kind, a.name);
        if (a.op === "remove") { r = a.replaceWith ? style(d, a.kind, a.replaceWith) : undefined; if (r) s.remove(r); else s.remove(); rc.applied.push("remove"); return rc; }
        if (a.rename) A.attempt(rc, "rename", function () { s.name = a.rename; });
        if (a.basedOn) A.attempt(rc, "basedOn", function () { s.basedOn = style(d, a.kind, a.basedOn); });
        if (a.props) {
            if (a.kind === "object") { if (a.props.fill !== undefined) s.enableFill = true; if (a.props.stroke !== undefined || a.props.strokeWeight !== undefined) s.enableStroke = true; }
            put(d, rc, s, a.props, names, "", a.kind);
        }
        rc.style = styleName(s);
        return rc;
    };
    O.colors = function (a) {
        var d = doc(a.doc), rc = A.receipt(), i, s, o, out = [], c, g, st;
        if (a.op === "add") {
            if (d.swatches.itemByName(a.name).isValid) fail("The swatch \"" + a.name + "\" exists.", "Use op set.");
            if (a.stops) {
                g = d.gradients.add({ name: a.name, type: a.radial ? GradientType.RADIAL : GradientType.LINEAR });
                while (g.gradientStops.length < a.stops.length) g.gradientStops.add();
                for (i = 0; i < a.stops.length; i++) { st = g.gradientStops[i]; st.stopColor = color(d, a.stops[i].color); if (i > 0 || a.stops[i].at) st.location = a.stops[i].at; }
            } else { c = color(d, a.color); c = c.duplicate(); c.name = a.name; if (a.spot) c.model = ColorModel.SPOT; }
            rc.applied.push("add");
        } else if (a.op === "set") {
            s = d.colors.itemByName(a.name); if (!s.isValid) fail("No colour swatch \"" + a.name + "\".");
            c = color(d, a.color); s.space = c.space; s.colorValue = c.colorValue; if (a.spot !== undefined) s.model = a.spot ? ColorModel.SPOT : ColorModel.PROCESS; rc.applied.push("set");
        } else if (a.op === "remove") {
            s = d.swatches.itemByName(a.name); if (!s.isValid) fail("No swatch \"" + a.name + "\".");
            if (a.replaceWith) s.remove(color(d, a.replaceWith)); else s.remove(d.swatches.itemByName("Black")); rc.applied.push("remove");
        }
        for (i = 0; i < d.swatches.length; i++) {
            s = d.swatches[i].getElements()[0]; o = { name: s.name, type: kind(s) };
            if (s instanceof Color) { o.space = String(s.space); o.value = show(s.colorValue); if (s.model === ColorModel.SPOT) o.spot = true; if (s.space === ColorSpace.RGB) o.hex = "#" + hex2(s.colorValue[0]) + hex2(s.colorValue[1]) + hex2(s.colorValue[2]); }
            out.push(o);
        }
        if (a.op === "list") return { swatches: out };
        for (i = 0; i < out.length; i++) if (out[i].name === a.name) rc.swatch = out[i];
        return rc;
    };

    // ------------------------------------------------------------------ tables
    function cell(t, r, c) { var x = t.cells.itemByName(c + ":" + r); if (!x.isValid) fail("No cell at row " + r + ", column " + c + "."); return x; }
    function grid(t) { var o = [], i, x, m, r = []; for (i = 0; i < t.rows.length; i++) { r.push([]); for (m = 0; m < t.columns.length; m++) r[i].push(null); } for (i = 0; i < t.cells.length; i++) { x = t.cells[i]; m = x.name.split(":"); r[Number(m[1])][Number(m[0])] = String(x.contents); } return r; }
    O.table = function (a) {
        var d = doc(a.doc), rc = A.receipt(), st = story(d, a.item), t, i, j, n, over = [], cs, set;
        if (a.op === "create") {
            n = 0; for (i = 0; i < a.data.length; i++) n = Math.max(n, a.data[i].length);
            if (a.headerRows && a.headerRows >= a.data.length) fail("There must be a row below the header.");
            t = st.insertionPoints[-1].tables.add({ columnCount: n, headerRowCount: a.headerRows || 0, bodyRowCount: a.data.length - (a.headerRows || 0) });
            rc.applied.push("create"); rc.table = st.tables.length - 1;
        } else {
            if (!st.tables.length) fail("There is no table in this story.");
            if ((a.table || 0) >= st.tables.length) fail("The story has " + st.tables.length + " tables.");
            t = st.tables[a.table || 0];
        }
        if (a.data) { // fills from row/column
            for (i = 0; i < a.data.length; i++) for (j = 0; j < a.data[i].length; j++) if (a.data[i][j] !== null) cell(t, i + (a.row || 0), j + (a.column || 0)).contents = String(a.data[i][j]);
            if (a.op !== "create") rc.applied.push("data");
        }
        if (a.op === "addRows") { for (i = 0; i < (a.count || 1); i++) t.rows.add(a.row === undefined ? LocationOptions.AT_END : LocationOptions.BEFORE, a.row === undefined ? undefined : t.rows[a.row]); rc.applied.push("addRows"); }
        if (a.op === "addColumns") { for (i = 0; i < (a.count || 1); i++) t.columns.add(a.column === undefined ? LocationOptions.AT_END : LocationOptions.BEFORE, a.column === undefined ? undefined : t.columns[a.column]); rc.applied.push("addColumns"); }
        if (a.op === "removeRows") { for (i = (a.count || 1) - 1; i >= 0; i--) t.rows[a.row + i].remove(); rc.applied.push("removeRows"); }
        if (a.op === "removeColumns") { for (i = (a.count || 1) - 1; i >= 0; i--) t.columns[a.column + i].remove(); rc.applied.push("removeColumns"); }
        if (a.op === "merge") { cell(t, a.row, a.column).merge(cell(t, a.toRow, a.toColumn)); rc.applied.push("merge"); }
        if (a.columnWidths) for (i = 0; i < a.columnWidths.length; i++) if (a.columnWidths[i] !== null) t.columns[i].width = pt(a.columnWidths[i]);
        if (a.tableProps) put(d, rc, t, a.tableProps, { style: "appliedTableStyle" }, "table ");
        if (a.cellProps || a.format) {
            cs = [];
            for (i = 0; i < t.cells.length; i++) { n = t.cells[i].name.split(":"); if ((a.row === undefined || (Number(n[1]) >= a.row && Number(n[1]) <= (a.toRow === undefined ? a.row : a.toRow))) && (a.column === undefined || (Number(n[0]) >= a.column && Number(n[0]) <= (a.toColumn === undefined ? a.column : a.toColumn)))) cs.push(t.cells[i]); }
            for (i = 0; i < cs.length; i++) {
                set = A.receipt();
                if (a.cellProps) put(d, set, cs[i], a.cellProps, { style: "appliedCellStyle", fill: "fillColor", vAlign: "verticalJustification" }, "");
                if (a.format && cs[i].texts.length) put(d, set, cs[i].texts[0], a.format, TEXT, "text ");
                for (j = 0; j < set.failed.length; j++) rc.failed.push({ what: "cell " + cs[i].name + " " + set.failed[j].what, error: set.failed[j].error });
                for (j = 0; j < set.mismatches.length; j++) rc.mismatches.push(set.mismatches[j]);
                if (rc.failed.length > 5) break;
            }
            if (!rc.failed.length) rc.applied.push(cs.length + " cells");
        }
        for (i = 0; i < t.cells.length; i++) if (t.cells[i].overflows) over.push(t.cells[i].name);
        rc.info = { rows: t.rows.length, columns: t.columns.length, headerRows: t.headerRowCount, width: R(t.width), height: R(t.height), cells: a.op === "get" || t.cells.length <= 60 ? grid(t) : undefined };
        if (over.length) rc.info.oversetCells = over;
        if (st.overflows) rc.info.oversetCharacters = overset(st);
        return a.op === "get" ? rc.info : rc;
    };

    // ------------------------------------------------------------------ links, checks, references
    function linkInfo(l) {
        var o = { id: l.id, name: l.name, status: String(l.status), path: l.filePath }, p = l.parent, f;
        try { f = p.parent; o.item = f.id; o.page = pageRef(f.parentPage); } catch (e) {}
        try { if (p.effectivePpi) o.ppi = Math.round(Math.min(p.effectivePpi[0], p.effectivePpi[1])); if (p.space) o.space = String(p.space); } catch (e2) {}
        return o;
    }
    O.links = function (a) {
        var d = doc(a.doc), rc = A.receipt(), i, ls = d.links, out = [], l, f;
        function one(x) {
            A.attempt(rc, a.op + " " + x.name, function () {
                if (a.op === "update") x.update(); else if (a.op === "embed") x.unlink();
                else if (a.op === "relink") { f = File(a.path); if (!f.exists) fail("File not found: " + a.path); x.relink(f); }
                else if (a.op === "relinkFolder") { f = File(a.path + "/" + x.name); if (!f.exists) fail("Not in that folder."); x.relink(f); }
            });
        }
        if (a.op !== "list") {
            if (a.link !== undefined) { l = ls.itemByID(a.link); if (!l.isValid) fail("No link " + a.link + "."); one(l); }
            else { if (a.op === "relink") fail("Pass link."); for (i = ls.length - 1; i >= 0; i--) if (a.op !== "update" || ls[i].status === LinkStatus.LINK_OUT_OF_DATE) one(ls[i]); }
        }
        for (i = 0; i < d.links.length && i < 200; i++) out.push(linkInfo(d.links[i]));
        if (a.op === "list") return { total: d.links.length, links: out };
        rc.links = out; return rc;
    };
    O.preflight = function (a) {
        var d = doc(a.doc), o = { problems: problems(d) }, i, l, low = [], rgb = [], prof, pr, r, min = a.minPpi || 200;
        for (i = 0; i < d.links.length; i++) { l = linkInfo(d.links[i]); if (l.ppi && l.ppi < min) low.push({ item: l.item, page: l.page, name: l.name, ppi: l.ppi }); if (/RGB/i.test(l.space || "")) rgb.push(l.name); }
        if (low.length) o.problems.lowResolution = low;
        if (rgb.length) o.rgbImages = rgb;
        prof = a.profile ? app.preflightProfiles.itemByName(a.profile) : app.preflightProfiles[0];
        if (!prof.isValid) fail("No preflight profile \"" + a.profile + "\".", "Profiles: " + app.preflightProfiles.everyItem().name.join(", "));
        pr = app.preflightProcesses.add(d, prof);
        try { pr.waitForProcess(60); r = pr.aggregatedResults; o.profile = r[1]; o.results = []; for (i = 0; i < r[2].length && i < 60; i++) o.results.push({ what: String(r[2][i][1]), page: String(r[2][i][2]), detail: String(r[2][i][3]).substr(0, 200) }); }
        finally { pr.remove(); }
        o.ok = !low.length && !o.results.length && !o.problems.oversetText && !o.problems.fonts && !o.problems.links;
        return o;
    };
    function topicList(ts) { var o = [], i, j, t, e, pg; for (i = 0; i < ts.length; i++) { t = ts[i]; e = { topic: t.name }; pg = []; for (j = 0; j < t.pageReferences.length; j++) try { pg.push(pageRef(t.pageReferences[j].sourceText.parentTextFrames[0].parentPage)); } catch (x) { pg.push(null); } if (pg.length) e.pages = pg; if (t.topics.length) e.sub = topicList(t.topics); o.push(e); } return o; }
    /** Index: "Fruit/Apples" is Apples under Fruit. */
    O.index = function (a) {
        var d = doc(a.doc), rc = A.receipt(), ix = d.indexes.length ? d.indexes[0] : null, i, j, t, ts, path, ps, st, p, m, q;
        if (a.op === "list") return { topics: ix ? topicList(ix.topics) : [] };
        if (a.op === "add") {
            if (!ix) ix = d.indexes.add();
            for (i = 0; i < a.entries.length; i++) A.attempt(rc, a.entries[i].topic || a.entries[i].find, function () {
                var e = a.entries[i], where = [], n = 0, s;
                path = String(e.topic || e.find).split("/"); t = ix;
                app.findTextPreferences = NothingEnum.NOTHING; app.changeTextPreferences = NothingEnum.NOTHING;
                var keepOpt = [app.findChangeTextOptions.caseSensitive, app.findChangeTextOptions.wholeWord];
                try {
                    app.findChangeTextOptions.caseSensitive = !!e.caseSensitive; app.findChangeTextOptions.wholeWord = e.wholeWord !== false;
                    app.findTextPreferences.findWhat = e.find || path[path.length - 1];
                    where = (e.item === undefined ? d : story(d, e.item)).findText();
                } finally { app.findTextPreferences = NothingEnum.NOTHING; app.findChangeTextOptions.caseSensitive = keepOpt[0]; app.findChangeTextOptions.wholeWord = keepOpt[1]; }
                if (!where.length) fail("\"" + (e.find || path[path.length - 1]) + "\" is not in the text.");
                for (j = 0; j < path.length; j++) { s = t.topics.itemByName(path[j]); t = s.isValid ? s : t.topics.add(path[j]); }
                for (j = where.length - 1; j >= 0; j--) {
                    s = where[j].parentTextFrames; if (!s.length || !s[0].parentPage || isParent(s[0].parentPage)) continue; // overset or on a parent page
                    t.pageReferences.add(where[j].insertionPoints[0], PageReferenceType.CURRENT_PAGE); n++;
                }
                if (!n) fail("It is only in text that doesn't fit or on a parent page.");
            });
        } else if (a.op === "remove") {
            path = a.topic.split("/"); t = ix; if (!ix) fail("There is no index.");
            for (j = 0; j < path.length; j++) { t = t.topics.itemByName(path[j]); if (!t.isValid) fail("No topic \"" + a.topic + "\"."); }
            t.remove(); rc.applied.push("remove");
        } else if (a.op === "generate") {
            if (!ix || !ix.topics.length) fail("The index is empty.", "Add topics first.");
            var o = d.indexGenerationOptions; o.title = a.title || "Index"; o.replaceExistingIndex = a.replace !== false; if (a.titleStyle) o.titleStyle = style(d, "paragraph", a.titleStyle);
            o.includeBookDocuments = false;
            p = page(d, a.page); q = p.bounds; m = p.marginPreferences; app.activeDocument = d; if (app.layoutWindows.length) app.layoutWindows[0].activePage = p;
            st = ix.generate(p, [q[1] + m.left, q[0] + m.top], workLayer(d)); st = st && st.length ? st[0] : st;
            if (!st || !st.isValid) fail("InDesign made no index.");
            rc.applied.push("generate"); rc.text = String(st.contents).substr(0, 1500); if (st.textContainers.length) rc.item = itemInfo(st.textContainers[0]);
        }
        rc.topics = topicList(d.indexes[0].topics);
        return rc;
    };

    function book(ref) {
        var i, n = [], hit = null;
        for (i = 0; i < app.books.length; i++) { n.push(app.books[i].name); if (ref === undefined ? app.books.length === 1 : app.books[i].name === ref || File(ref).fsName === app.books[i].fullName.fsName) hit = app.books[i]; }
        if (hit) return hit;
        if (ref !== undefined && File(ref).exists && /\.indb$/i.test(ref)) return app.open(File(ref));
        fail(ref === undefined ? (n.length ? "Several books are open: pass book." : "No book is open.") : "No open book or file \"" + ref + "\".", n.length ? "Open: " + n.join(", ") : "Use op create, or pass the path of an .indb file.");
    }
    function bookInfo(b) { var o = { book: b.name, path: b.fullName.fsName, documents: [] }, i, c, src = null; try { src = b.styleSourceDocument.name; } catch (e) {} for (i = 0; i < b.bookContents.length; i++) { c = b.bookContents[i]; o.documents.push({ name: c.name, path: c.fullName.fsName, pages: c.documentPageRange, status: String(c.status).toLowerCase(), styleSource: src === c.name }); } return o; }
    function part(b, name) { var i; for (i = 0; i < b.bookContents.length; i++) if (b.bookContents[i].name === name || b.bookContents[i].fullName.fsName === File(name).fsName) return b.bookContents[i]; fail("\"" + name + "\" is not in the book."); }
    O.book = function (a) {
        var rc = A.receipt(), b, i, n, f, c, P = app.pdfExportPreferences, preset, out;
        if (a.op === "list") { out = []; for (i = 0; i < app.books.length; i++) out.push(bookInfo(app.books[i])); return { books: out }; }
        if (a.op === "create") { f = File(a.path); if (f.exists) fail(a.path + " exists.", "Choose a new name."); b = app.books.add(f); }
        else b = book(a.book);
        if (a.op === "close") { b.save(); b.close(SaveOptions.NO); rc.applied.push("close"); return rc; }
        if (a.documents && (a.op === "create" || a.op === "add")) for (i = 0; i < a.documents.length; i++) A.attempt(rc, a.documents[i], function () { f = File(a.documents[i]); if (!f.exists) fail("File not found."); b.bookContents.add(f); });
        if (a.op === "remove") for (i = 0; i < a.documents.length; i++) A.attempt(rc, a.documents[i], function () { part(b, a.documents[i]).remove(); });
        if (a.op === "move") { n = part(b, a.documents[0]); if (!a.at || a.at > b.bookContents.length) fail("Pass at: 1 to " + b.bookContents.length + "."); c = -1; for (i = 0; i < b.bookContents.length; i++) if (b.bookContents[i].id === n.id) c = i + 1; if (c !== a.at) n.move(a.at > c ? LocationOptions.AFTER : LocationOptions.BEFORE, b.bookContents[a.at - 1]); }
        if (a.op === "synchronize") { if (a.styleSource) b.styleSourceDocument = part(b, a.styleSource); b.synchronize(); }
        if (a.op === "export") {
            if (!b.bookContents.length) fail("The book is empty.");
            if (a.preset) { preset = app.pdfExportPresets.itemByName(a.preset); if (!preset.isValid) fail("No PDF preset \"" + a.preset + "\".", "Presets: " + app.pdfExportPresets.everyItem().name.join(", ")); }
            keeping(P, ["pageRange", "viewPDF"], function () { P.pageRange = PageRange.ALL_PAGES; P.viewPDF = false; if (preset) b.exportFile(ExportFormat.PDF_TYPE, File(a.path), false, preset); else b.exportFile(ExportFormat.PDF_TYPE, File(a.path), false); });
        }
        if (a.op !== "export") { b.repaginate(); b.updateAllNumbers(); b.save(); }
        if (a.op !== "create" || !a.documents) rc.applied.push(a.op);
        out = bookInfo(b); for (i in out) rc[i] = out[i];
        return rc;
    };
    /** The text of a cross-reference; its page number is a marker character, so look the page up. */
    function refText(src) {
        var i, h, pg = "?";
        for (i = 0; i < src.parent.hyperlinks.length; i++) { h = src.parent.hyperlinks[i]; if (h.isValid && h.source && h.source.id === src.id) { try { pg = h.destination.destinationText.parentTextFrames[0].parentPage.name; } catch (e) {} break; } }
        return String(src.sourceText.contents).replace(/\u0018/g, pg);
    }
    O.references = function (a) {
        var d = doc(a.doc), rc = A.receipt(), ps, src, dst, h, s, i, e, st, out = [], p, n, keep = {};
        if (a.op === "list") {
            for (i = 0; i < d.hyperlinks.length; i++) { h = d.hyperlinks[i]; e = { name: h.name }; try { dst = h.destination; if (dst instanceof HyperlinkURLDestination) e.url = dst.destinationURL; else if (dst instanceof HyperlinkPageDestination) e.page = pageRef(dst.destinationPage); } catch (x) {} out.push(e); }
            for (i = 0, p = []; i < d.crossReferenceSources.length; i++) { s = d.crossReferenceSources[i]; try { p.push({ text: refText(s).substr(0, 100), format: s.appliedFormat.name, page: pageRef(s.sourceText.parentTextFrames[0].parentPage) }); } catch (x) {} }
            return { hyperlinks: out, crossReferences: p, formats: d.crossReferenceFormats.everyItem().name, bookmarks: d.bookmarks.everyItem().name, tocStyles: d.tocStyles.everyItem().name };
        }
        if (a.op === "link") {
            dst = a.url ? d.hyperlinkURLDestinations.add(a.url) : d.hyperlinkPageDestinations.add(page(d, a.toPage));
            if (a.find !== undefined) { ps = parts(story(d, a.item), a); for (i = 0; i < ps.length; i++) { src = d.hyperlinkTextSources.add(ps[i]); h = d.hyperlinks.add(src, dst, { visible: false }); } rc.places = ps.length; }
            else { src = d.hyperlinkPageItemSources.add(item(d, a.item)); h = d.hyperlinks.add(src, dst, { visible: false }); }
            rc.applied.push("link"); rc.link = h.name;
        } else if (a.op === "crossRef") {
            // The text at `find` (or the end of the item) becomes a live reference to a paragraph elsewhere.
            e = String(a.format || "Paragraph Text & Page Number"); st = d.crossReferenceFormats.itemByName(e); if (!st.isValid) fail("No format \"" + e + "\".", "Formats: " + d.crossReferenceFormats.everyItem().name.join(", "));
            ps = parts(story(d, a.toItem), { find: a.toText, all: false }); n = ps[0].paragraphs[0];
            dst = null; for (i = 0; i < d.paragraphDestinations.length; i++) { h = d.paragraphDestinations[i].destinationText; if (h && h.isValid && h.parentStory.id === n.parentStory.id && h.index === n.insertionPoints[0].index) dst = d.paragraphDestinations[i]; }
            if (!dst) dst = d.paragraphDestinations.add(n.insertionPoints[0]);
            s = story(d, a.item); p = s.insertionPoints[-1];
            if (a.find !== undefined) { ps = parts(s, { find: a.find, all: false })[0]; p = ps.insertionPoints[0].index; ps.remove(); p = s.insertionPoints[p]; }
            src = d.crossReferenceSources.add(p, st); h = d.hyperlinks.add(src, dst, { visible: false }); src.update();
            rc.applied.push("crossRef"); rc.text = refText(src); if (!rc.text) fail("The cross-reference is empty.");
        } else if (a.op === "updateCrossRefs") {
            for (i = 0; i < d.crossReferenceSources.length; i++) A.attempt(rc, "reference " + (i + 1), function () { d.crossReferenceSources[i].update(); out.push(refText(d.crossReferenceSources[i])); });
            rc.crossReferences = out; if (!out.length) rc.note = "There are no cross-references.";
        } else if (a.op === "bookmark") { dst = a.item !== undefined ? d.hyperlinkTextDestinations.add(story(d, a.item).insertionPoints[0]) : d.hyperlinkPageDestinations.add(page(d, a.toPage)); d.bookmarks.add(dst, { name: a.name }); rc.applied.push("bookmark"); }
        else if (a.op === "toc") {
            s = d.tocStyles.itemByName("MCP " + (a.title || "Contents"));
            if (!s.isValid) s = d.tocStyles.add({ name: "MCP " + (a.title || "Contents") });
            // One entry per paragraph style, and a style must never be without entries: reuse, add, then drop the rest.
            function level(k) { n = style(d, "paragraph", a.levels[k].style).name; e = s.tocStyleEntries.itemByName(n); if (!e.isValid) e = s.tocStyleEntries.add(n); e.level = k + 1; if (a.levels[k].entryStyle) e.formatStyle = style(d, "paragraph", a.levels[k].entryStyle); keep[n] = 1; }
            for (i = 0; i < a.levels.length; i++) level(i);
            for (i = s.tocStyleEntries.length - 1; i >= 0; i--) if (!keep[s.tocStyleEntries[i].name]) s.tocStyleEntries[i].remove();
            s.title = a.title || "Contents"; if (a.titleStyle) s.titleStyle = style(d, "paragraph", a.titleStyle); s.createBookmarks = true;
            p = page(d, a.toPage); d.activeLayer = workLayer(d);
            var q = p.bounds, m = p.marginPreferences; app.activeDocument = d; if (app.layoutWindows.length) app.layoutWindows[0].activePage = p;
            st = d.createTOC(s, true, undefined, [q[1] + m.left, q[0] + m.top], false, workLayer(d));
            if (!st || !st.length || !st[0].isValid) fail("InDesign made no table of contents.", "Is there text in those styles?");
            rc.applied.push("toc"); st = st[0]; if (!st.textContainers.length) fail("The table of contents was not placed.");
            rc.item = itemInfo(st.textContainers[0]); rc.text = String(st.contents).substr(0, 1500);
        } else if (a.op === "updateToc") { s = story(d, a.item); app.select(s.insertionPoints[0]); e = app.menuActions.itemByName("$ID/UpdateTableOfContentsCmd"); if (!e.isValid) fail("This InDesign has no such command."); e.invoke(); rc.applied.push("updateToc"); rc.text = String(s.contents).substr(0, 1500); }
        return rc;
    };
    O.dataMerge = function (a) {
        var d = doc(a.doc), M = d.dataMergeProperties, f = File(a.data), i, j, names = [], n = 0, P, res, before = [], k;
        if (!f.exists) fail("File not found: " + a.data);
        M.selectDataSource(f);
        for (i = 0; i < M.dataMergeFields.length; i++) names.push(M.dataMergeFields[i].fieldName);
        if (!names.length) fail("InDesign found no columns in " + a.data + ".", "Use a comma-separated .csv or tab-separated .txt with a header row.");
        // Text written as <<Column>> becomes a merge field. Fields read as the same text, so find
        // every place first, skip the ones that are fields already, and work from the end.
        function fields(st) {
            var text = String(st.contents), re = /<<([^<>]+)>>/g, m, at = [], q, done = {}, ph = d.dataMergeTextPlaceholders;
            for (q = 0; q < ph.length; q++) if (ph[q].parentStory.id === st.id) { m = ph[q].storyOffset; done[typeof m === "number" ? m : m.index] = 1; }
            while ((m = re.exec(text))) for (q = 0; q < names.length; q++) if (names[q] === m[1] && !done[m.index]) at.push([m.index, m[0].length, q]);
            for (q = at.length - 1; q >= 0; q--) {
                st.characters.itemByRange(at[q][0], at[q][0] + at[q][1] - 1).remove();
                d.dataMergeTextPlaceholders.add(st, st.insertionPoints[at[q][0]], M.dataMergeFields[at[q][2]]); n++;
            }
        }
        for (i = 0; i < d.stories.length; i++) fields(d.stories[i]);
        P = M.dataMergePreferences;
        if (a.records) { P.recordSelection = RecordSelection.RANGE; P.recordRange = a.records; } else P.recordSelection = RecordSelection.ALL_RECORDS;
        for (i = 0; i < app.documents.length; i++) before.push(app.documents[i].id);
        M.mergeRecords();
        for (i = 0; i < app.documents.length && !res; i++) { for (j = 0, k = false; j < before.length; j++) if (before[j] === app.documents[i].id) k = true; if (!k) res = app.documents[i]; }
        if (!res) fail("InDesign made no merged document.", "Is there a <<Column>> field in the text?");
        return { columns: names, fieldsConverted: n, merged: brief(res), problems: problems(res) };
    };
    O.history = function (a) {
        var d = doc(a.doc), i, done = 0;
        for (i = 0; i < (a.steps || 1) && a.op !== "list"; i++) {
            if (a.op === "undo") { if (!d.undoName) break; d.undo(); } else { if (!d.redoName) break; d.redo(); }
            done++;
        }
        return { steps: done, undo: d.undoName || null, redo: d.redoName || null, history: d.undoHistory.slice(0, 15) };
    };
    return O;
})();
