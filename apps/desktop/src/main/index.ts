import { join } from "node:path";
import { app, BrowserWindow, shell } from "electron";
import { abortActiveRun, closeStore, isRunActive, registerIpc, startAccount, startTriggers, stopAccount, stopTriggers } from "./ipc";
import { initUpdater, stopUpdater } from "./updater";
// O ícone da janela (barra de tarefas e Alt+Tab): a marca do Malha, também fora do instalador
import icon from "../../resources/icon.png?asset";

let mainWindow: BrowserWindow | null = null;

// Identifica o app no Windows (agrupa na barra de tarefas e é a base das notificações); igual ao appId do instalador.
// Em desenvolvimento, um ID próprio: senão o Windows liga o app instalado ao atalho do electron.exe
// (mesmo ID) e a barra de tarefas mostra o ícone do Electron.
app.setAppUserModelId(app.isPackaged ? "com.malha.app" : "com.malha.app.dev");

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    title: "Malha",
    icon,
    backgroundColor: "#14161a",
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  win.once("ready-to-show", () => win.show());

  // O app não navega para fora de si: links externos abrem no navegador do sistema.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault();
  });

  win.on("closed", () => {
    abortActiveRun();
    mainWindow = null;
  });

  const devUrl = process.env["ELECTRON_RENDERER_URL"];
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, "../renderer/index.html"));
  return win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });

  app.whenReady().then(() => {
    registerIpc(() => mainWindow);
    startTriggers(() => mainWindow);
    initUpdater(() => mainWindow, isRunActive);
    startAccount();
    mainWindow = createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  });

  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => {
    stopTriggers();
    stopUpdater();
    stopAccount();
    abortActiveRun();
    closeStore();
  });
}
