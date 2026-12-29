// adobe-mcp-server: helpers every ExtendScript host library starts with (ES3).
// Keep this ES3: no let/const, arrow functions, Array.map, JSON, and no a ? b : c ? d : e
// (ExtendScript reads nested conditionals from the left: use brackets or if).

var AIMCP = (function () {
    var M = {};
    function esc(s) {
        return String(s)
            .replace(/\\/g, "\\\\").replace(/"/g, '\\"')
            .replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")
            .replace(/[\u0000-\u001f\u2028\u2029]/g, function (c) {
                var h = c.charCodeAt(0).toString(16);
                return "\\u" + "0000".substr(h.length) + h;
            });
    }
    M.stringify = function (v, depth) {
        if (depth === undefined) depth = 0;
        if (depth > 40) return '"[max depth]"';
        if (v === null || v === undefined) return "null";
        var t = typeof v, i;
        if (t === "number") return isFinite(v) ? String(v) : "null";
        if (t === "boolean") return String(v);
        if (t === "string") return '"' + esc(v) + '"';
        if (t === "function") return "null";
        if (v instanceof Array) {
            var a = [];
            for (i = 0; i < v.length; i++) a.push(M.stringify(v[i], depth + 1));
            return "[" + a.join(",") + "]";
        }
        var parts = [];
        // Host objects a script returned by accident: their text, not a walk through the app.
        try { if (typeof v.hasOwnProperty !== "function" || (typeof Reflection !== "undefined" && v.reflect instanceof Reflection && v.reflect.name !== "Object" && v.reflect.name !== "Error")) return '"' + esc(String(v)) + '"'; }
        catch (e) { return '"[object]"'; }
        for (var k in v) {
            if (!v.hasOwnProperty(k) || v[k] === undefined || typeof v[k] === "function") continue;
            parts.push('"' + esc(k) + '":' + M.stringify(v[k], depth + 1));
        }
        return "{" + parts.join(",") + "}";
    };
    M.fail = function (msg, hint) {
        var e = new Error(msg);
        e.ours = true; // a refusal of ours: its line number says nothing
        if (hint) e.hint = hint;
        throw e;
    };
    M.round = function (n, places) { var p = Math.pow(10, places === undefined ? 3 : places); return Math.round(n * p) / p; };
    M.receipt = function () { return { applied: [], failed: [], mismatches: [] }; };
    M.attempt = function (rc, label, fn) {
        try { fn(); rc.applied.push(label); return true; }
        catch (e) { rc.failed.push({ what: label, error: String((e && e.message) || e) + (e && e.hint ? " " + e.hint : "") }); return false; }
    };
    /** Record a value that did not come back as asked. */
    M.check = function (rc, label, want, got, same) {
        if (same === undefined ? want !== got : !same) rc.mismatches.push({ what: label, want: want, got: got });
    };
    return M;
})();
