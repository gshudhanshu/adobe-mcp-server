// Adobe MCP Server site: copy buttons, client tabs, before/after slider,
// the hero's tool-call tape and the generated tool reference.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// Copy buttons
for (const btn of $$(".copy")) {
  btn.addEventListener("click", async () => {
    const box = btn.closest(".cmd");
    const text = box.dataset.copy ?? box.querySelector("code").textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = "Copied"; btn.classList.add("done");
    } catch {
      btn.textContent = "Select and copy";
    }
    setTimeout(() => { btn.textContent = "Copy"; btn.classList.remove("done"); }, 1800);
  });
}

// Client tabs (arrow keys move between tabs)
const tabs = $$('.tabs [role="tab"]');
function select(tab) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute("aria-selected", on);
    t.tabIndex = on ? 0 : -1;
    $("#" + t.getAttribute("aria-controls")).hidden = !on;
  }
}
tabs.forEach((t, i) => {
  t.addEventListener("click", () => select(t));
  t.addEventListener("keydown", (e) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    const n = tabs[(i + d + tabs.length) % tabs.length];
    select(n); n.focus(); e.preventDefault();
  });
});

// Before / after
const ba = $("#ba"), range = $("#ba-range");
if (ba && range) range.addEventListener("input", () => ba.style.setProperty("--pos", range.value + "%"));

// Hero tape: the real tool calls that made the hero image
const argText = (a) => Object.entries(a)
  .filter(([k]) => k !== "doc")
  .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`)
  .join(" ");
fetch("data/ps-showcase-log.json").then((r) => r.json()).then((log) => {
  const tape = $("#tape");
  tape.innerHTML = log.map((e, i) => {
    const ok = e.outcome === "verified";
    return `<li style="--i:${i}"><span class="${ok ? "tick" : "read"}" aria-label="${ok ? "verified" : "read only"}">${ok ? "✓" : "·"}</span>` +
      `<span><span class="t">${esc(e.tool)}</span><span class="a">${esc(argText(e.args)) || "&nbsp;"}</span></span></li>`;
  }).join("");
  const io = new IntersectionObserver((es) => {
    if (es.some((x) => x.isIntersecting)) { tape.classList.add("play"); io.disconnect(); }
  });
  io.observe(tape);
}).catch(() => { $(".tape-head").hidden = true; });

// Tool reference
const APP_NAMES = { ae: "After Effects", pr: "Premiere Pro", ps: "Photoshop", ai: "Illustrator", id: "InDesign", an: "Animate", au: "Audition", me: "Media Encoder" };
let data = null, filter = "all";
function renderTools() {
  if (!data) return;
  const q = $("#q").value.trim().toLowerCase();
  const list = data.tools.filter((t) =>
    (filter === "all" || t.app === filter) &&
    (!q || t.name.includes(q) || t.summary.toLowerCase().includes(q)));
  $("#count").textContent = `${list.length} of ${data.tools.length} tools`;
  $("#tool-list").innerHTML = list.length
    ? list.map((t) => `<li><span class="nm">${esc(t.name)}</span><span class="kind">${t.readOnly ? "reads" : "changes"} · ${APP_NAMES[t.app] ?? t.app}</span><p>${esc(t.summary)}</p></li>`).join("")
    : `<li class="empty">No tool matches "${esc(q)}". Try a shorter word, or check the coverage pages for features that can't be scripted.</li>`;
}
$("#q").addEventListener("input", renderTools);
for (const b of $$(".seg button")) {
  b.addEventListener("click", () => {
    filter = b.dataset.f;
    for (const o of $$(".seg button")) o.setAttribute("aria-pressed", o === b);
    renderTools();
  });
}
fetch("data/tools.json").then((r) => r.json()).then((d) => {
  data = d;
  $("#tools-lede").textContent = `${d.tools.length} tools in version ${d.version}, generated from the server itself, so this list always matches the code.`;
  for (const app of d.apps) {
    const card = $(`.app[data-app="${app.key}"]`);
    if (!card) continue;
    $(".n-tools", card).textContent = d.tools.filter((t) => t.app === app.key).length;
    const c = app.coverage;
    if (!c) continue;
    const total = c.works + c.script + c.missing;
    const pct = (n) => (n / total * 100).toFixed(1) + "%";
    $(".cov", card).innerHTML =
      `<div class="bar" aria-hidden="true"><span class="w" style="width:${pct(c.works)}"></span><span class="p" style="width:${pct(c.script)}"></span><span class="x" style="width:${pct(c.missing)}"></span></div>` +
      `${c.works} features have a tool, ${c.script} work partly or through a script, ${c.missing} can't be done`;
  }
  renderTools();
}).catch(() => { $("#count").textContent = "The tool list could not be loaded. See the README on GitHub."; });
