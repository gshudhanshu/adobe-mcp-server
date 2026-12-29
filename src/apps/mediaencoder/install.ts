import * as fs from "node:fs";
import * as path from "node:path";
import { cepInstalled, installCep, uninstallCep } from "../../core/cep-install.js";
import { bundledVersion, installUxpPlugin, uninstallUxpPlugin, uxpPackage, type UxpPlugin } from "../../core/uxp-install.js";

export const MEDIAENCODER_PLUGIN: UxpPlugin = { dir: "mediaencoder", label: "Media Encoder", hostKeys: ["AME"] };

export const installMediaEncoderPlugin = () => installUxpPlugin(MEDIAENCODER_PLUGIN);
export const uninstallMediaEncoderPlugin = () => uninstallUxpPlugin(MEDIAENCODER_PLUGIN);
export const bundledMediaEncoderVersion = () => bundledVersion(MEDIAENCODER_PLUGIN);
export const mediaEncoderPackage = () => uxpPackage(MEDIAENCODER_PLUGIN);

// Adobe opens plugin panels only in Media Encoder Beta. The release version gets a hidden
// extension that loads a small script (plugins/mediaencoder-runner/runner.jsx).
export const ME_RUNNER_ID = "io.github.gshudhanshu.adobemcp.mediaencoder";
export const runnerInstalled = () => cepInstalled(ME_RUNNER_ID);
export const installMediaEncoderRunner = () => installCep(ME_RUNNER_ID, "mediaencoder-runner");
export const uninstallMediaEncoderRunner = () => uninstallCep(ME_RUNNER_ID);

export function betaInstalled(): boolean {
  const base = process.platform === "win32" ? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Adobe") : "/Applications";
  try { return fs.readdirSync(base).some((d) => /^Adobe Media Encoder.*\(Beta\)/i.test(d)); } catch { return false; }
}
