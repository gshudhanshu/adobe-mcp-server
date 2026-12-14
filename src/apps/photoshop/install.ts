import { bundledVersion, installUxpPlugin, uninstallUxpPlugin, uxpPackage, type UxpPlugin } from "../../core/uxp-install.js";

export const PHOTOSHOP_PLUGIN: UxpPlugin = { dir: "photoshop", label: "Photoshop", hostKeys: ["PS"] };

export const installPhotoshopPlugin = () => installUxpPlugin(PHOTOSHOP_PLUGIN);
export const uninstallPhotoshopPlugin = () => uninstallUxpPlugin(PHOTOSHOP_PLUGIN);
export const bundledPhotoshopVersion = () => bundledVersion(PHOTOSHOP_PLUGIN);
export const photoshopPackage = () => uxpPackage(PHOTOSHOP_PLUGIN);
