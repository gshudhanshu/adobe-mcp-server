// The background runner for Animate: a hidden CEP extension that runs the server's jobs.
// Without it each command starts Animate's program again, which brings Animate to the front.
import { cepInstalled, installCep, uninstallCep } from "../../core/cep-install.js";

export const AN_RUNNER_ID = "io.github.gshudhanshu.adobemcp.animate";

export const runnerInstalled = () => cepInstalled(AN_RUNNER_ID);
export const installAnimateRunner = () => installCep(AN_RUNNER_ID, "animate");
export const uninstallAnimateRunner = () => uninstallCep(AN_RUNNER_ID);
