import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { autoUpdater } from "electron-updater";
import { IPC, type AppInfo, type UpdateStatus } from "../shared/api";
import { checkFeedUrl, readFeedUrl } from "./update-config";

// Atualização automática. O instalador gravou ao lado do app um `app-update.yml` com a URL do feed
// (veja MALHA_UPDATE_URL em electron-builder.config.cjs); sem ele, ou fora do app instalado, nada é buscado.
// A atualização é baixada em segundo plano e instalada quando o usuário manda reiniciar (ou ao fechar o app).

const CHECK_DELAY_MS = 15_000;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

let status: UpdateStatus = { state: "idle" };
let timers: NodeJS.Timeout[] = [];

export function initUpdater(getWindow: () => BrowserWindow | null, isRunActive: () => boolean): void {
  const publish = (next: UpdateStatus) => {
    status = next;
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(IPC.updateEvent, next);
  };

  const trusted = (event: IpcMainInvokeEvent) => {
    const win = getWindow();
    if (!win || event.sender !== win.webContents) throw new Error("origem não confiável");
  };

  ipcMain.handle(IPC.appInfo, (event): AppInfo => {
    trusted(event);
    return { version: app.getVersion(), packaged: app.isPackaged };
  });
  ipcMain.handle(IPC.updateStatus, (event) => {
    trusted(event);
    return status;
  });

  // ── Decide se há onde buscar atualização ────────────────────────────
  let disabled: string | undefined;
  if (!app.isPackaged) {
    disabled = "só o app instalado procura atualizações";
  } else {
    const file = join(process.resourcesPath, "app-update.yml");
    const feed = checkFeedUrl(existsSync(file) ? readFeedUrl(readFileSync(file, "utf8")) : undefined);
    if (!feed.ok) disabled = feed.reason;
  }
  if (disabled) {
    publish({ state: "disabled", reason: disabled });
    ipcMain.handle(IPC.updateCheck, (event) => (trusted(event), status));
    ipcMain.handle(IPC.updateInstall, (event) => {
      trusted(event);
      throw new Error("as atualizações estão desativadas neste app");
    });
    return;
  }

  autoUpdater.autoDownload = true; // baixa sozinha, mas só instala quando o usuário decidir
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = false;

  autoUpdater.on("checking-for-update", () => publish({ state: "checking" }));
  autoUpdater.on("update-not-available", () => publish({ state: "none" }));
  autoUpdater.on("update-available", (info) => publish({ state: "available", version: info.version }));
  autoUpdater.on("download-progress", (p) => {
    const version = status.state === "downloading" || status.state === "available" ? status.version : "?";
    publish({ state: "downloading", version, percent: Math.round(p.percent) });
  });
  autoUpdater.on("update-downloaded", (info) => publish({ state: "ready", version: info.version }));
  autoUpdater.on("error", (err) => publish({ state: "error", message: err?.message ?? String(err) }));

  const check = async () => {
    // Não interrompe quem já está baixando ou com a atualização pronta.
    if (status.state === "checking" || status.state === "downloading" || status.state === "ready") return;
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      publish({ state: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };

  ipcMain.handle(IPC.updateCheck, async (event) => {
    trusted(event);
    await check();
    return status;
  });
  ipcMain.handle(IPC.updateInstall, (event) => {
    trusted(event);
    if (status.state !== "ready") throw new Error("não há atualização pronta para instalar");
    if (isRunActive()) throw new Error("há uma execução em andamento: espere terminar ou cancele antes de reiniciar");
    // silencioso (sem refazer o assistente) e reabre o app ao terminar
    autoUpdater.quitAndInstall(true, true);
  });

  timers = [setTimeout(() => void check(), CHECK_DELAY_MS), setInterval(() => void check(), CHECK_EVERY_MS)];
  for (const t of timers) t.unref();
}

export function stopUpdater(): void {
  for (const t of timers) clearTimeout(t); // clearTimeout também encerra setInterval
  timers = [];
}
