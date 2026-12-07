import type { BrowserWindow } from "electron";
import { setMainWindow } from "./context";
import { registerRunners } from "./runners";
import { registerFiles } from "./files";
import { registerRuns } from "./runs";
import { registerWorkspace } from "./workspace";
import { registerReview } from "./review";
import { registerTickets } from "./tickets";
import { registerMerge } from "./merge";
import { registerSettings } from "./settings";
import { registerProjects } from "./projects";
import { registerAgents } from "./agents";
import { registerTools } from "./tools";
import { registerTimeline } from "./timeline";
import { registerTriggers } from "./triggers";
import { registerUsage } from "./usage";
import { registerChat } from "./chat";
import { registerConsole } from "./console";
import { registerActions } from "./actions";
import { registerTelegram } from "./telegram";
import { registerBrowser } from "./browser";
import { registerEmail } from "./email";

// Os canais entre as telas e o processo principal, um arquivo por área. Cada canal confere se o pedido veio da janela
// do Malha (`trusted`, em context.ts) antes de fazer qualquer coisa.

export { closeStore } from "./context";
export { abortActiveRun, activeRuns, isRunActive, respondGate, respondPermission, stopAllRuns } from "./runs";
export { notchDependencies, notchEnabled, onNotchSetting, setNotchSetting } from "./notch";
export { startTriggers, stopTriggers } from "./triggers";
export { stopAllProcs } from "./console";
export { startTelegram, stopTelegram } from "./telegram";
export { stopBrowser } from "./browser";
export { MAX_PARALLEL_RUNS } from "./context";

export function registerIpc(getWindow: () => BrowserWindow | null): void {
  setMainWindow(getWindow);
  registerRunners();
  registerFiles();
  registerRuns();
  registerWorkspace();
  registerReview();
  registerTickets();
  registerMerge();
  registerSettings();
  registerProjects();
  registerAgents();
  registerTools();
  registerTimeline();
  registerTriggers();
  registerUsage();
  registerChat();
  registerConsole();
  registerActions();
  registerTelegram();
  registerBrowser();
  registerEmail();
}
