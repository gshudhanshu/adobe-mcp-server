# Contributing to Adobe MCP

Thanks for helping. Bug reports, coverage findings ("this works / this is impossible in AE 26"), new tools and new apps are all welcome.

## Ways to help

- **Report a bug.** Open an issue with the bug template. Include your app version, OS, the tool call and the result (the `outcome` field matters).
- **Test on your setup.** macOS testing and older app versions are the biggest gaps. Running the live tests and reporting the output is a real contribution.
- **Fill a coverage gap.** [COVERAGE.md](COVERAGE.md) and [COVERAGE-premiere.md](COVERAGE-premiere.md) list every feature. 🧩 means "scriptable but no tool yet": those make good first PRs.
- **Improve the docs.** Setup steps for an MCP client we don't cover, clearer errors, translations of troubleshooting notes.

Small fixes can go straight to a pull request. For a new tool or a new app, open an issue first so we can agree on the shape.

## Setup

Requires Node 20+ (CI uses 22).

```bash
git clone https://github.com/gshudhanshu/adobe-mcp-server
cd adobe-mcp-server
npm install        # also builds dist/
npm run typecheck
npm test
```

Point your AI app at your checkout to try changes:

```json
{ "mcpServers": { "adobe-dev": { "command": "node", "args": ["/absolute/path/to/adobe-mcp-server/dist/index.js"] } } }
```

Run `npm run build` after each change and restart the AI app (or reconnect the server).

## How the code is laid out

| Path | What it is |
|---|---|
| `src/index.ts` | CLI (`install`, `doctor`, …) and server start-up |
| `src/core/` | Shared pieces: the WebSocket hub for UXP plugins, result receipts, update checks, plugin installer |
| `src/apps/aftereffects/` | AE tools. `jsx/` is the ExtendScript (ES3!) that runs inside After Effects |
| `src/apps/premiere/`, `src/apps/photoshop/` | Tools for the UXP apps; each sends commands to its plugin over the hub |
| `plugins/premiere/`, `plugins/photoshop/` | The UXP plugins (plain JS, no build step) |
| `test/*.test.mjs` | Unit tests, run in CI on Windows, macOS and Linux |
| `test/live/` | Tests against a running Adobe app (not in CI) |

[docs/PLAN.md](docs/PLAN.md) explains the design; [docs/RESEARCH.md](docs/RESEARCH.md) lists known workarounds other projects use.

## Rules for tools

These are what make the server trustworthy, so PRs are reviewed against them:

1. **Read back every write.** The host-side code returns `applied`, `failed` and `mismatches`; the server turns them into `outcome: verified | partial | not_applied`. Never report success you didn't check.
2. **One undo step per change.** AE: pass an undo name. Photoshop: use `modal()` in the plugin. A failed command should leave the document as it was.
3. **Errors say what to do next.** Use `fail(message, hint)` with a hint the AI can act on.
4. **No dialogs.** A tool that can open a modal dialog will hang the app. If you can't avoid one, document it.
5. **Work in any UI language.** Prefer matchNames and command IDs over English names.
6. **Keep descriptions short and specific.** The whole tool list is sent to the model on every request; `test/schema.test.mjs` enforces a size budget.
7. **Update the coverage doc** for the app: mark what you added, and what you found impossible, with the reason.

ExtendScript (After Effects) is ES3: no `let`, `const`, arrow functions, template strings or `Array.prototype` helpers like `map`.

## Testing

```bash
npm test                                         # unit tests
node test/live/client.mjs '[["ae_status"]]'       # call any tool against a running app
node test/live/ae-workarounds.mjs                 # example live test (needs an empty AE project)
```

Live tests change the open document, so run them on a scratch project, never on real work. Say in your PR which app versions and OS you tested on.

To try a plugin change in Premiere or Photoshop, run `node dist/index.js install premiere` (or `photoshop`) from your own terminal and restart the app.

## Pull requests

- Branch from `main`. Keep a PR to one feature or fix.
- `npm run typecheck && npm test` must pass (CI runs them on all three OSes).
- Fill in the PR template, including what you tested live.
- Don't commit generated output, test renders or personal paths.

## Reporting security issues

See [SECURITY.md](SECURITY.md). Please don't open a public issue for a vulnerability.

## License

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
