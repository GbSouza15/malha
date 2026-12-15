import { join } from "node:path";
import { app, BrowserWindow, Menu, nativeImage, nativeTheme, Notification, shell, Tray } from "electron";
import {
  abortActiveRun,
  activeRuns,
  closeStore,
  getSettings,
  isRunActive,
  notchDependencies,
  notchEnabled,
  onNotchSetting,
  ptyHooks,
  registerIpc,
  runHooks,
  setNotchSetting,
  settingsHooks,
  stopAllProcs,
  stopAllPtys,
  stopAllRuns,
  stopSecAgents,
  stopBrowser,
  stopEditor,
} from "./ipc";
import { startNotch, stopNotch } from "./notch";
import { IPC, type ActiveRunInfo, type NotchAction, type OpenSessionTarget } from "../shared/api";
import { finishedAttention, newlyWaiting, terminalIdleAttention, trayStatus, waitingAttention, type Attention } from "./background";
import { initUpdater, stopUpdater } from "./updater";
// O ícone da janela (barra de tarefas e Alt+Tab): a marca do Malha, também fora do instalador
import icon from "../../resources/icon.png?asset";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
// Fechar a janela só esconde o Malha (com o entalhe ou "continuar com a janela fechada"); sair de vez é pela bandeja.
let quitting = false;
let trayHintShown = false;
let lastActives: ActiveRunInfo[] = [];

const backgroundEnabled = () => getSettings().get().background;

// Identifica o app no Windows (agrupa na barra de tarefas e é a base das notificações); igual ao appId do instalador.
// Em desenvolvimento, um ID próprio: senão o Windows liga o app instalado ao atalho do electron.exe
// (mesmo ID) e a barra de tarefas mostra o ícone do Electron.
app.setAppUserModelId(app.isPackaged ? "com.malha.app" : "com.malha.app.dev");

// A barra de título é desenhada pelo app (40 px, a mesma cor do painel); o Windows só põe os botões de
// minimizar, maximizar e fechar por cima, nas cores do tema.
const TITLEBAR_HEIGHT = 40;
function titleBarColors(): { color: string; symbolColor: string; height: number } {
  return nativeTheme.shouldUseDarkColors
    ? { color: "#0c0c12", symbolColor: "#a1a1b0", height: TITLEBAR_HEIGHT }
    : { color: "#fafafb", symbolColor: "#5c5c6b", height: TITLEBAR_HEIGHT };
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    title: "Malha",
    icon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0a0a0f" : "#f7f7f9",
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: "hidden",
    titleBarOverlay: titleBarColors(),
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  win.once("ready-to-show", () => win.show());
  const onTheme = () => {
    if (!win.isDestroyed()) win.setTitleBarOverlay(titleBarColors());
  };
  nativeTheme.on("updated", onTheme);
  win.on("closed", () => nativeTheme.off("updated", onTheme));

  // O app não navega para fora de si: links externos abrem no navegador do sistema.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault();
  });

  win.on("close", (e) => {
    // O Malha continua na bandeja: as execuções seguem, o entalhe e as notificações mostram o andamento
    if (!quitting && (notchEnabled() || backgroundEnabled())) {
      e.preventDefault();
      win.hide();
      if (!trayHintShown && Notification.isSupported()) {
        trayHintShown = true;
        const n = new Notification({ title: "O Malha continua na bandeja", body: "Os pedidos seguem rodando. Para sair de vez, use Sair no ícone da bandeja.", icon, silent: true });
        n.on("click", () => showMain());
        n.show();
      }
    }
  });
  win.on("closed", () => {
    abortActiveRun();
    mainWindow = null;
  });

  // Só em desenvolvimento: no app instalado, uma variável de ambiente nunca troca a tela por uma página de fora
  const devUrl = app.isPackaged ? undefined : process.env["ELECTRON_RENDERER_URL"];
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, "../renderer/index.html"));
  return win;
}

/** Mostra a janela do Malha (criando de novo, se preciso) e faz o que o atalho do entalhe pediu. */
function showMain(action: NotchAction = "open") {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
  const win = mainWindow;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (action === "open") return;
  const go = () => !win.isDestroyed() && win.webContents.send(IPC.uiNavigate, action);
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", go);
  else go();
}

/** Abre a janela já na sessão do aviso (o projeto é o do pipeline do time). */
function openSession(target: OpenSessionTarget) {
  showMain();
  const win = mainWindow;
  if (!win) return;
  const go = () => !win.isDestroyed() && win.webContents.send(IPC.uiOpenSession, target);
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", go);
  else go();
}

/** Notificação do Windows quando ninguém está olhando a janela (escondida, minimizada ou sem foco). */
function notify(a: Attention) {
  const win = mainWindow;
  const looking = win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused();
  if (looking || !Notification.isSupported()) return;
  const n = new Notification({ title: a.title, body: a.body, icon, silent: a.kind !== "waiting" });
  n.on("click", () => (a.conversationId ? openSession({ graphId: a.graphId, conversationId: a.conversationId }) : showMain()));
  n.show();
}

function setNotch(on: boolean) {
  // "Esconder", no próprio entalhe, desliga a opção (depois de responder: a janela dele vai ser fechada)
  if (on) startNotch(notchDependencies((action) => (action === "hide" ? setImmediate(() => setNotchSetting(false)) : showMain(action))));
  else stopNotch();
  updateTray();
}

function updateTray() {
  if (!tray) return;
  const status = trayStatus(lastActives);
  tray.setToolTip(`Malha · ${status}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: status, enabled: false },
      { type: "separator" },
      { label: "Abrir o Malha", click: () => showMain() },
      { label: "Mostrar o entalhe", type: "checkbox", checked: notchEnabled(), click: (item) => setNotchFromTray(item.checked) },
      {
        label: "Continuar com a janela fechada",
        type: "checkbox",
        checked: backgroundEnabled(),
        click: (item) => {
          getSettings().update({ background: item.checked });
          updateTray();
        },
      },
      { type: "separator" },
      {
        label: "Sair",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

const setNotchFromTray = (on: boolean) => setNotchSetting(on);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showMain());

  app.whenReady().then(() => {
    registerIpc(() => mainWindow);
    initUpdater(() => mainWindow, isRunActive);
    mainWindow = createWindow();
    // Bandeja: abrir, ligar/desligar o entalhe e sair de vez
    tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }));
    tray.setToolTip("Malha");
    tray.on("click", () => showMain());
    // Andamento na bandeja e avisos quando ninguém está olhando a janela
    runHooks.actives = (list) => {
      for (const r of newlyWaiting(lastActives, list)) notify(waitingAttention(r));
      lastActives = list;
      updateTray();
    };
    runHooks.finished = (info) => {
      const a = finishedAttention(info);
      if (a) notify(a);
    };
    lastActives = activeRuns();
    settingsHooks.background = () => updateTray();
    ptyHooks.idle = (p) => notify(terminalIdleAttention(p));
    // A opção vale para as Configurações e para a bandeja (as duas mudam a mesma coisa)
    onNotchSetting((on) => setNotch(on));
    setNotch(notchEnabled());
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  });

  app.on("window-all-closed", () => app.quit());
  // Sair: para tudo, espera as execuções canceladas gravarem o fim (até 5 s) e só então fecha o banco
  let shutdown: "no" | "running" | "done" = "no";
  app.on("before-quit", (e) => {
    quitting = true;
    if (shutdown === "done") return;
    e.preventDefault();
    if (shutdown === "running") return;
    shutdown = "running";
    stopNotch();
    tray?.destroy();
    stopAllProcs();
    stopSecAgents();
    stopAllPtys();
    stopUpdater();
    stopBrowser();
    stopEditor();
    void stopAllRuns(5_000).finally(() => {
      closeStore();
      shutdown = "done";
      app.quit();
    });
  });
}
