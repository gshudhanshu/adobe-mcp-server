import { bundledVersion, installUxpPlugin, uninstallUxpPlugin, uxpPackage, type UxpPlugin } from "../../core/uxp-install.js";

export const PREMIERE_PLUGIN: UxpPlugin = { dir: "premiere", label: "Premiere Pro", hostKeys: ["PPRO"] };

export const installPremierePlugin = () => installUxpPlugin(PREMIERE_PLUGIN);
export const uninstallPremierePlugin = () => uninstallUxpPlugin(PREMIERE_PLUGIN);
export const bundledPluginVersion = () => bundledVersion(PREMIERE_PLUGIN);
export const pluginPackage = () => uxpPackage(PREMIERE_PLUGIN);
