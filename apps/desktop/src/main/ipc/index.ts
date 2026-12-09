import type { BrowserWindow } from "electron";
import { setMainWindow } from "./context";
import { registerRunners } from "./runners";
import { registerFiles } from "./files";
import { registerRuns } from "./runs";
import { registerSettings } from "./settings";
import { registerProjects } from "./projects";
import { registerAgents } from "./agents";
import { registerTools } from "./tools";
import { registerSecurity } from "./security";
import { registerUsage } from "./usage";
import { registerChat } from "./chat";
import { registerConsole } from "./console";
import { registerBrowser } from "./browser";
import { registerPty } from "./pty";

// Os canais entre as telas e o processo principal, um arquivo por área. Cada canal confere se o pedido veio da janela
// do Malha (`trusted`, em context.ts) antes de fazer qualquer coisa.

export { closeStore, getSettings } from "./context";
export { abortActiveRun, activeRuns, isRunActive, respondGate, respondPermission, runHooks, stopAllRuns } from "./runs";
export { notchDependencies, notchEnabled, onNotchSetting, setNotchSetting } from "./notch";
export { stopAllProcs } from "./console";
export { stopBrowser } from "./browser";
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
  registerUsage();
  registerChat();
  registerConsole();
  registerBrowser();
  registerPty();
}
