// Refresh the competitor watch: numbers for every tracked MCP server, what changed since the
// last run, and new servers worth adding. Reads docs/competitors.json, writes
// docs/COMPETITORS.md and docs/competitors-snapshot.json, and a change report.
//
//   node scripts/competitors.mjs [--report report.md] [--since 2026-12-01] [--dry]
//
// Needs a GitHub token (GITHUB_TOKEN, or `gh auth token` locally) for the API rate limit.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const DRY = process.argv.includes("--dry");
const CONFIG = "docs/competitors.json", SNAPSHOT = "docs/competitors-snapshot.json", TABLE = "docs/COMPETITORS.md";
const APPS = { ae: "After Effects", pr: "Premiere Pro", ps: "Photoshop", ai: "Illustrator" };

const config = JSON.parse(readFileSync(CONFIG, "utf8"));
const prev = existsSync(SNAPSHOT) ? JSON.parse(readFileSync(SNAPSHOT, "utf8")) : { at: null, repos: {} };
const since = arg("--since") ?? prev.at ?? new Date(Date.now() - 7 * 864e5).toISOString();

let token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!token) { try { token = execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim(); } catch { /* unauthenticated: 60 requests an hour */ } }

async function gh(path, accept = "application/vnd.github+json") {
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: { Accept: accept, "User-Agent": "adobe-mcp-server-competitor-watch", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${path}: ${(await res.text()).slice(0, 200)}`);
  return accept.includes("raw") ? res.text() : res.json();
}

// "118 tools", "170+ tools", "~135 tools": the largest number a README claims.
export function toolClaim(readme) {
  if (!readme) return null;
  let best = null;
  for (const m of readme.matchAll(/(?:~|over |more than )?(\d{1,4})\s*\+?\s*(?:MCP\s+)?tools\b/gi)) {
    const n = Number(m[1]);
    if (n >= 3 && n < 5000 && (best === null || n > best)) best = n;
  }
  return best;
}

// Ours: the tools we register, counted in the source.
function countOurTools() {
  let n = 0;
  for (const app of Object.keys({ aftereffects: 1, premiere: 1, photoshop: 1, illustrator: 1 })) {
    const f = `src/apps/${app}/tools.ts`;
    if (existsSync(f)) n += (readFileSync(f, "utf8").match(/server\.registerTool\(/g) ?? []).length;
  }
  return n || null;
}

const firstLine = (s) => (s ?? "").split("\n")[0].trim().slice(0, 110);
const boring = (m) => /^(merge |bump |build\(deps|chore|ci[:(]|docs?[:(]|typo|update readme|readme|format|lint|wip\b|\d+\.\d+\.\d+$|v\d)/i.test(m);

async function repoInfo(full) {
  const r = await gh(`repos/${full}`);
  if (!r) return { missing: true };
  const [rel, commits, readme] = await Promise.all([
    gh(`repos/${full}/releases?per_page=5`).catch(() => null),
    gh(`repos/${full}/commits?since=${encodeURIComponent(since)}&per_page=40`).catch(() => null),
    gh(`repos/${full}/readme`, "application/vnd.github.raw").catch(() => null),
  ]);
  const newReleases = (rel ?? []).filter((x) => x.published_at && x.published_at > since).map((x) => x.name || x.tag_name);
  const messages = (commits ?? []).map((c) => firstLine(c.commit?.message)).filter((m) => m && !boring(m));
  return {
    renamedTo: r.full_name !== full ? r.full_name : undefined,
    stars: r.stargazers_count, pushed: r.pushed_at?.slice(0, 10), archived: r.archived || undefined,
    description: firstLine(r.description), license: r.license?.spdx_id ?? null,
    release: rel?.[0] ? { name: rel[0].name || rel[0].tag_name, date: rel[0].published_at?.slice(0, 10) } : null,
    tools: toolClaim(readme),
    commitsSince: (commits ?? []).length, newReleases, changes: [...new Set(messages)].slice(0, 12),
  };
}

async function main() {
  const tracked = new Set(config.repos.map((r) => r.repo.toLowerCase()));
  tracked.add(config.ours.toLowerCase());
  for (const r of config.ignore ?? []) tracked.add(r.toLowerCase());
  const all = [{ repo: config.ours, apps: Object.keys(APPS), ours: true }, ...config.repos];
  const out = {};
  for (const e of all) {
    try { out[e.repo] = await repoInfo(e.repo); } catch (err) { out[e.repo] = { error: String(err.message) }; }
  }
  const ours = out[config.ours];
  if (ours && !ours.error) ours.tools = countOurTools();

  // New servers that cleared the bar since they were last seen.
  const candidates = new Map();
  for (const q of config.searches) {
    const res = await gh(`search/repositories?q=${encodeURIComponent(q)}&sort=stars&per_page=30`).catch(() => null);
    for (const r of res?.items ?? []) {
      if (r.stargazers_count < config.minStarsForNew || tracked.has(r.full_name.toLowerCase()) || r.fork) continue;
      const text = `${r.full_name} ${r.description ?? ""}`;
      if (!/mcp|model context/i.test(text) || !new RegExp(config.mustMention, "i").test(text)) continue;
      candidates.set(r.full_name, { stars: r.stargazers_count, pushed: r.pushed_at?.slice(0, 10), description: firstLine(r.description) });
    }
  }

  const at = new Date().toISOString();
  const table = renderTable(all, out, at);
  const report = renderReport(all, out, candidates, at);
  if (!DRY) {
    writeFileSync(TABLE, table);
    writeFileSync(SNAPSHOT, JSON.stringify({ at, repos: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { stars: v.stars, tools: v.tools, release: v.release?.name }])) }, null, 1) + "\n");
  }
  const reportFile = arg("--report");
  if (reportFile) writeFileSync(reportFile, report);
  else console.log(report);
}

function delta(repo, now) {
  const before = prev.repos[repo]?.stars;
  if (before === undefined || now === undefined || now === before) return "";
  return ` (${now > before ? "+" : ""}${now - before})`;
}

function renderTable(all, out, at) {
  const lines = [
    "# Other MCP servers for the apps we cover",
    "",
    `Refreshed ${at.slice(0, 10)} by \`node scripts/competitors.mjs\` (weekly in CI; changes go to the "Competitor watch" issue). Tool counts are what each README claims, not checked. To track another project, add it to [competitors.json](competitors.json).`,
    "",
  ];
  for (const [key, name] of Object.entries(APPS)) {
    const rows = all.filter((e) => e.apps.includes(key)).sort((a, b) => (out[b.repo]?.stars ?? -1) - (out[a.repo]?.stars ?? -1));
    lines.push(`## ${name}`, "", "| Project | Stars | Tools (claimed) | Last push | Latest release | Notes |", "|---|---:|---:|---|---|---|");
    for (const e of rows) {
      const i = out[e.repo] ?? {};
      const name = e.ours ? `**[${e.repo}](https://github.com/${e.repo})** (ours)` : `[${i.renamedTo ?? e.repo}](https://github.com/${i.renamedTo ?? e.repo})`;
      const notes = [i.missing ? "repository gone" : "", i.archived ? "archived" : "", i.renamedTo ? `renamed from ${e.repo}` : "", e.apps.length > 1 ? `also ${e.apps.filter((a) => a !== key).map((a) => APPS[a]).join(", ")}` : "", e.notes ?? ""].filter(Boolean).join("; ");
      lines.push(`| ${name} | ${i.stars ?? "?"}${delta(e.repo, i.stars)} | ${i.tools ?? ""} | ${i.pushed ?? ""} | ${i.release ? `${i.release.name} (${i.release.date})` : ""} | ${notes.replace(/\|/g, "/")} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function renderReport(all, out, candidates, at) {
  const L = [`## Competitor watch, ${at.slice(0, 10)}`, "", `Changes since ${since.slice(0, 10)}. Look for features we lack, then add them to docs/IMPROVEMENTS.md.`, ""];
  const active = all.filter((e) => !e.ours && (out[e.repo]?.changes?.length || out[e.repo]?.newReleases?.length));
  if (active.length) {
    L.push("### What they shipped", "");
    for (const e of active.sort((a, b) => (out[b.repo].stars ?? 0) - (out[a.repo].stars ?? 0))) {
      const i = out[e.repo];
      L.push(`**[${e.repo}](https://github.com/${e.repo})** (${e.apps.map((a) => APPS[a]).join(", ")}; ${i.stars}★${delta(e.repo, i.stars)}, ${i.commitsSince} commits${i.newReleases.length ? `; released ${i.newReleases.join(", ")}` : ""})`);
      for (const m of i.changes) L.push(`- ${m}`);
      L.push("");
    }
  } else L.push("No tracked project shipped anything.", "");
  const toolChanges = all.filter((e) => prev.repos[e.repo]?.tools && out[e.repo]?.tools && prev.repos[e.repo].tools !== out[e.repo].tools);
  if (toolChanges.length) {
    L.push("### Tool counts", "");
    for (const e of toolChanges) L.push(`- ${e.repo}: ${prev.repos[e.repo].tools} → ${out[e.repo].tools}`);
    L.push("");
  }
  const odd = all.filter((e) => out[e.repo]?.missing || out[e.repo]?.renamedTo || out[e.repo]?.archived || out[e.repo]?.error);
  if (odd.length) {
    L.push("### Needs a look", "");
    for (const e of odd) { const i = out[e.repo]; L.push(`- ${e.repo}: ${i.error ?? (i.missing ? "gone" : i.renamedTo ? `renamed to ${i.renamedTo}` : "archived")}`); }
    L.push("");
  }
  if (candidates.size) {
    L.push(`### New servers with ${config.minStarsForNew}+ stars, not tracked yet`, "");
    for (const [name, c] of [...candidates].sort((a, b) => b[1].stars - a[1].stars)) L.push(`- [${name}](https://github.com/${name}) ${c.stars}★, pushed ${c.pushed}: ${c.description}`);
    L.push("");
  }
  const ours = out[config.ours];
  if (ours) L.push(`Ours: ${ours.stars}★${delta(config.ours, ours.stars)}.`);
  return L.join("\n") + "\n";
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop())) await main();
