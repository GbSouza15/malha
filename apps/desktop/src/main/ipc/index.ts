import type { BrowserWindow } from "electron";
import { setMainWindow } from "./context";
import { registerRunners } from "./runners";
import { registerFiles } from "./files";
import { registerRuns } from "./runs";
import { registerScheduled } from "./scheduled";
import { registerSettings } from "./settings";
import { registerProjects } from "./projects";
import { registerAgents } from "./agents";
import { registerTools } from "./tools";
import { registerSecurity } from "./security";
import { registerSecAgent } from "./secAgent";
import { registerTraffic } from "./traffic";
import { registerUsage } from "./usage";
import { registerChat } from "./chat";
import { registerConsole } from "./console";
import { registerBrowser } from "./browser";
import { registerPty } from "./pty";
import { registerEditor } from "./editor";
import { registerConflicts } from "./conflicts";
import { registerReview } from "./review";

// Os canais entre as telas e o processo principal, um arquivo por área. Cada canal confere se o pedido veio da janela
// do Malha (`trusted`, em context.ts) antes de fazer qualquer coisa.

export { closeStore, getSettings } from "./context";
export { abortActiveRun, activeRuns, isRunActive, respondGate, respondPermission, runHooks, stopAllRuns } from "./runs";
export { notchDependencies, notchEnabled, onNotchSetting, setNotchSetting } from "./notch";
export { stopAllProcs } from "./console";
export { stopSecAgents } from "./secAgent";
export { stopBrowser } from "./browser";
export { stopEditor } from "./editor";
export { ptyHooks, stopAllPtys } from "./pty";
export { settingsHooks } from "./settings";
export { MAX_PARALLEL_RUNS } from "./context";

export function registerIpc(getWindow: () => BrowserWindow | null): void {
  setMainWindow(getWindow);
  registerRunners();
  registerFiles();
  registerRuns();
  registerSettings();
  registerProjects();
  registerAgents();
  registerTools();
  registerSecurity();
  registerSecAgent();
  registerTraffic();
  registerUsage();
  registerScheduled();
  registerChat();
  registerConsole();
  registerBrowser();
  registerPty();
  registerEditor();
  registerConflicts();
  registerReview();
}
