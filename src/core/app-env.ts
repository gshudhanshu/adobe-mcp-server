// The environment for apps we start.
//
// MCP clients start servers with only a few environment variables. An Adobe app that inherits
// that short list cannot start its extension system: "PlugPlugSetup" fails, and every CEP panel
// is missing until the app is started another way. So the standard Windows variables are filled in.
import * as os from "node:os";

type Env = Record<string, string | undefined>;

/** Settings of our own process that would confuse the browser engine inside an Adobe app. */
const DROP = /^(ELECTRON_|NODE_OPTIONS$|NODE_CHANNEL_FD$|NODE_PATH$)/i;

export function appEnvironment(env: Env = process.env, platform: string = process.platform): Env {
  const out: Env = {};
  for (const [k, v] of Object.entries(env)) if (!DROP.test(k)) out[k] = v;
  if (platform !== "win32") return out;
  const names = new Map(Object.keys(out).map((k) => [k.toLowerCase(), k])); // Windows ignores case
  const get = (k: string) => out[names.get(k.toLowerCase()) ?? k];
  const fill = (k: string, v: string | undefined) => { if (v && !names.has(k.toLowerCase())) { out[k] = v; names.set(k.toLowerCase(), k); } };
  const drive = get("SystemDrive") ?? "C:", root = get("SystemRoot") ?? `${drive}\\Windows`;
  fill("SystemDrive", drive);
  fill("SystemRoot", root);
  fill("windir", root);
  fill("ComSpec", `${root}\\system32\\cmd.exe`);
  fill("ProgramFiles", `${drive}\\Program Files`);
  fill("ProgramW6432", get("ProgramFiles"));
  fill("ProgramFiles(x86)", `${drive}\\Program Files (x86)`);
  fill("CommonProgramFiles", `${get("ProgramFiles")}\\Common Files`);
  fill("CommonProgramW6432", get("CommonProgramFiles"));
  fill("CommonProgramFiles(x86)", `${get("ProgramFiles(x86)")}\\Common Files`);
  fill("ProgramData", `${drive}\\ProgramData`);
  fill("ALLUSERSPROFILE", get("ProgramData"));
  fill("PUBLIC", `${drive}\\Users\\Public`);
  const home = get("USERPROFILE") ?? os.homedir();
  fill("USERPROFILE", home);
  fill("APPDATA", `${home}\\AppData\\Roaming`);
  fill("LOCALAPPDATA", `${home}\\AppData\\Local`);
  fill("TEMP", `${get("LOCALAPPDATA")}\\Temp`);
  fill("TMP", get("TEMP"));
  fill("OS", "Windows_NT");
  fill("PATHEXT", ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC");
  fill("NUMBER_OF_PROCESSORS", String(os.cpus().length || 4));
  fill("COMPUTERNAME", os.hostname().toUpperCase());
  return out;
}
