import { bundledVersion, installUxpPlugin, uninstallUxpPlugin, uxpPackage, type UxpPlugin } from "../../core/uxp-install.js";

export const MEDIAENCODER_PLUGIN: UxpPlugin = { dir: "mediaencoder", label: "Media Encoder", hostKeys: ["AME"] };

export const installMediaEncoderPlugin = () => installUxpPlugin(MEDIAENCODER_PLUGIN);
export const uninstallMediaEncoderPlugin = () => uninstallUxpPlugin(MEDIAENCODER_PLUGIN);
export const bundledMediaEncoderVersion = () => bundledVersion(MEDIAENCODER_PLUGIN);
export const mediaEncoderPackage = () => uxpPackage(MEDIAENCODER_PLUGIN);
