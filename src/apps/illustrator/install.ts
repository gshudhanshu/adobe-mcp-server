// Optional status panel for Illustrator: a CEP extension (Window > Extensions > Adobe MCP).
// Illustrator has no third-party UXP panels yet, so CEP is the only way to dock one.
import { cepInstalled, installCep, uninstallCep } from "../../core/cep-install.js";

export const AI_PANEL_ID = "io.github.gshudhanshu.adobemcp.illustrator";

export const panelInstalled = () => cepInstalled(AI_PANEL_ID);
export const installIllustratorPanel = () => installCep(AI_PANEL_ID, "illustrator");
export const uninstallIllustratorPanel = () => uninstallCep(AI_PANEL_ID);
