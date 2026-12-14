# Security

Adobe MCP runs code inside Adobe apps on your computer, so security reports matter.

## What it exposes

- The server talks to AI apps over stdio only.
- UXP plugins (Premiere Pro, Photoshop) connect to a WebSocket hub on `127.0.0.1` only. Connections need a random token stored in your user folder (`~/.adobe-mcp/hub.json`), and requests that carry a web-page `Origin` are refused.
- `ae_run_script` and `ps_run_js` run arbitrary code in the app. Turn them off with `AE_MCP_DISABLE_SCRIPT=1` / `PS_MCP_DISABLE_SCRIPT=1` if you don't want that.

## Reporting a vulnerability

Please report privately through GitHub: **Security › Report a vulnerability** on this repository. Don't open a public issue.

Include what an attacker could do, how to reproduce it, and the version (`npx -y github:gshudhanshu/adobe-mcp-server --version`). You'll get a reply within a week.

## Supported versions

Only the latest release gets fixes.
