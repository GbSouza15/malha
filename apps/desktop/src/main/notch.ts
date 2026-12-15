import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, ipcMain, screen, type IpcMainInvokeEvent } from "electron";
import { killTree } from "@malha/engine";
import type { GateDecision, GateRequest, RunEvent } from "@malha/engine/types";
import type { ActiveRunInfo, ClaudeAuthState, Look, MediaState, NotchAction, NotchSnapshot, PermissionAnswer, PermissionPrompt, UsageDay, UsagePlans } from "../shared/api";
import { IPC } from "../shared/api";
import { HELPER_SCRIPT, parseHelperLine } from "./notch-helper";

// O entalhe: uma janela pequena, sem borda e transparente, no alto da tela, sempre por cima. Fechada é uma pílula com
// o personagem do Malha; passando o mouse, abre com a música, as execuções, as aprovações, os limites e os atalhos.
// O que não é a pílula deixa o clique passar para o que está atrás (a janela inteira é transparente).

/**
 * Largura da janela (cabe o entalhe aberto); o desenho fica no meio, colado no alto. A altura acompanha o desenho:
 * numa janela transparente, o Windows copia a janela inteira a cada quadro, então quanto menor, mais fluida a animação.
 */
const WIDTH = 480;
const MIN_HEIGHT = 40;
/** Fechando, a janela só encolhe depois que a animação termina (senão corta o desenho no meio). */
const SHRINK_AFTER_MS = 480;
let windowHeight = MIN_HEIGHT;
let shrinkTimer: ReturnType<typeof setTimeout> | null = null;

export interface NotchDeps {
  activeRuns(): ActiveRunInfo[];
  respondGate(runId: string, nodeId: string, decision: GateDecision): void;
  respondPermission(runId: string, requestId: string, answer: PermissionAnswer): void;
  plans(): Promise<UsagePlans>;
  claudeDays(): Promise<UsageDay[]>;
  authState(): Promise<ClaudeAuthState>;
  /** Mostra a janela do Malha e faz o que o atalho pediu. */
  act(action: NotchAction): void;
  /** A aparência escolhida nas Configurações. */
  look(): Look;
}

let win: BrowserWindow | null = null;
/** O retângulo do desenho (a pílula ou o painel aberto), relativo à janela; só ele pega o mouse. */
let shape = { x: 0, y: 0, width: 0, height: 0 };
let hovering = false;
let pointerTimer: ReturnType<typeof setInterval> | null = null;
let deps: NotchDeps | null = null;
let helper: ChildProcess | null = null;
let media: MediaState | null = null;
let fullscreen = false;
/** A janela da frente ocupa o alto da tela (abas do navegador): o entalhe encolhe para uma faixa fina. */
let topBusy = false;
// Os pedidos esperando você, para quem abrir o entalhe depois (ou se ele recarregar)
const gates = new Map<string, GateRequest>();
const permissions = new Map<string, PermissionPrompt>();
const gateKey = (runId: string, nodeId: string) => `${runId}|${nodeId}`;
const permKey = (runId: string, requestId: string) => `${runId}|${requestId}`;

const send = (channel: string, payload: unknown) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

/** A aparência mudou nas Configurações: o entalhe troca na hora. */
export function notchLookChanged(look: Look): void {
  send(IPC.notchLook, look);
}

/** O que vai para a janela do Malha também chega ao entalhe (execuções, aprovações, permissões). */
export function notchForward(channel: string, payload: unknown): void {
  if (channel === IPC.runGate) {
    const g = payload as GateRequest;
    gates.set(gateKey(g.runId, g.nodeId), g);
  } else if (channel === IPC.runPermission) {
    const p = payload as PermissionPrompt;
    permissions.set(permKey(p.runId, p.requestId), p);
  } else if (channel === IPC.runEvent) {
    const e = payload as RunEvent;
    // Os pedidos somem quando a etapa termina ou a execução acaba (como na janela do Malha)
    const ended = e.type === "node.finished" || e.type === "node.failed" ? e.nodeId : null;
    if (e.type === "run.finished" || ended) {
      for (const [k, g] of gates) if (g.runId === e.runId && (!ended || g.nodeId === ended)) gates.delete(k);
      for (const [k, p] of permissions) if (p.runId === e.runId && (!ended || p.nodeId === ended)) permissions.delete(k);
    }
  }
  send(channel, payload);
}

/** Um pedido foi respondido (no entalhe ou na janela): as duas telas tiram ele da lista. */
export function notchAskResolved(r: { runId: string; kind: "gate" | "permission" | "question"; id: string }): void {
  if (r.kind === "gate") gates.delete(gateKey(r.runId, r.id));
  else if (r.kind === "permission") permissions.delete(permKey(r.runId, r.id));
  send(IPC.askResolved, r);
}

function place(w: BrowserWindow) {
  // No monitor principal, centralizado e colado no alto (por cima da barra do título das janelas)
  const { bounds } = screen.getPrimaryDisplay();
  w.setBounds({ x: Math.round(bounds.x + (bounds.width - WIDTH) / 2), y: bounds.y, width: WIDTH, height: windowHeight });
}

/** A altura que o desenho vai ter: cresce na hora (para a animação caber), encolhe depois que ela termina. */
function fitHeight(target: number) {
  const want = Math.max(MIN_HEIGHT, Math.ceil(target) + 4);
  if (shrinkTimer) clearTimeout(shrinkTimer);
  shrinkTimer = null;
  const apply = () => {
    if (!win || win.isDestroyed() || want === windowHeight) return;
    windowHeight = want;
    place(win);
  };
  if (want >= windowHeight) apply();
  else shrinkTimer = setTimeout(apply, SHRINK_AFTER_MS);
}

function startHelper() {
  if (process.platform !== "win32" || helper) return;
  // Na pasta do próprio app (não no %TEMP% compartilhado), com nome novo a cada vez: outro programa não troca o
  // script entre gravar e rodar. Gravado com "wx" (falha se já existir, nunca segue um atalho plantado).
  const dir = join(app.getPath("userData"), "entalhe");
  const file = join(dir, `ajudante-${randomUUID()}.ps1`);
  try {
    mkdirSync(dir, { recursive: true });
    for (const old of readdirSync(dir)) if (old.endsWith(".ps1")) rmSync(join(dir, old), { force: true });
    writeFileSync(file, HELPER_SCRIPT, { encoding: "utf8", flag: "wx" });
  } catch {
    return;
  }
  // O PowerShell do Windows pelo caminho completo: nunca um powershell.exe de outra pasta do PATH
  const systemRoot = process.env["SystemRoot"] ?? "C:\\Windows";
  const ps = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(ps, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, MALHA_PID: String(process.pid) },
  });
  helper = child;
  let buf = "";
  child.stdout.on("data", (d: Buffer) => {
    buf += d.toString("utf8");
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const msg = parseHelperLine(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      if (!msg) continue;
      if (msg.t === "fs") {
        fullscreen = msg.fullscreen;
        applyVisibility();
        if (msg.top !== topBusy) {
          topBusy = msg.top;
          send(IPC.notchTop, topBusy);
        }
      } else {
        const { t: _t, ...m } = msg;
        // A capa só vem quando a música muda: guarda a última
        media = m.none ? null : { ...m, cover: "cover" in m ? m.cover : media?.cover ?? null };
        send(IPC.notchMedia, media);
      }
    }
  });
  child.stdin?.on("error", () => undefined);
  child.on("error", () => undefined);
  child.on("close", () => {
    if (helper === child) helper = null;
  });
}

/**
 * Vê onde o mouse está a cada 80 ms: em cima do desenho, a janela pega o clique e avisa o entalhe ("entrou");
 * fora dele, o clique passa para o que está atrás e o entalhe fecha ("saiu"). Feito aqui porque o navegador nem sempre
 * percebe a saída quando o mouse pula para longe, e porque a área transparente nunca pode segurar o clique.
 *
 * Fora do desenho, a janela ignora o mouse SEM repassar o movimento (`forward`): no Windows o repasse instala um gancho
 * global de mouse neste processo, e aí todo movimento do cursor no sistema espera o processo principal responder —
 * com ele ocupado (o app abrindo, uma leitura grande), o cursor do computador inteiro trava. Medido: até 920 ms.
 */
function watchPointer() {
  if (pointerTimer) return;
  pointerTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    const p = screen.getCursorScreenPoint();
    const b = win.getBounds();
    const x = p.x - b.x;
    const y = p.y - b.y;
    const inside = x >= shape.x && x <= shape.x + shape.width && y >= shape.y && y <= shape.y + shape.height;
    if (inside === hovering) return;
    hovering = inside;
    if (inside) win.setIgnoreMouseEvents(false);
    else win.setIgnoreMouseEvents(true);
    send(IPC.notchPointer, inside);
  }, 80);
}

function applyVisibility() {
  if (!win || win.isDestroyed()) return;
  // Some com o app em tela cheia (jogo, vídeo) e volta quando ele sai
  if (fullscreen) win.hide();
  else if (!win.isVisible()) win.showInactive();
}

/** Só aceita chamadas vindas do próprio entalhe. */
function fromNotch(event: IpcMainInvokeEvent) {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error("origem não confiável");
  return win;
}

let handlersReady = false;
function registerHandlers() {
  if (handlersReady) return;
  handlersReady = true;
  screen.on("display-metrics-changed", () => win && !win.isDestroyed() && place(win));
  ipcMain.handle(IPC.notchState, (event): NotchSnapshot => {
    fromNotch(event);
    return { actives: deps?.activeRuns() ?? [], gates: [...gates.values()], permissions: [...permissions.values()], media, top: topBusy, look: deps?.look() ?? "default" };
  });
  ipcMain.handle(IPC.notchGate, (event, runId: unknown, nodeId: unknown, approved: unknown) => {
    fromNotch(event);
    if (typeof runId !== "string" || typeof nodeId !== "string" || typeof approved !== "boolean") throw new Error("resposta inválida");
    deps?.respondGate(runId, nodeId, { approved });
  });
  ipcMain.handle(IPC.notchPermission, (event, runId: unknown, requestId: unknown, allow: unknown) => {
    fromNotch(event);
    if (typeof runId !== "string" || typeof requestId !== "string" || typeof allow !== "boolean") throw new Error("resposta inválida");
    deps?.respondPermission(runId, requestId, { allow });
  });
  ipcMain.handle(IPC.notchMediaControl, (event, cmd: unknown) => {
    fromNotch(event);
    if (cmd !== "toggle" && cmd !== "next" && cmd !== "prev") throw new Error("comando inválido");
    helper?.stdin?.write(`${cmd}\n`);
  });
  ipcMain.handle(IPC.notchAction, (event, action: unknown) => {
    fromNotch(event);
    const ok: NotchAction[] = ["open", "newSession", "agents", "settings", "login", "hide"];
    if (!ok.includes(action as NotchAction)) throw new Error("atalho inválido");
    deps?.act(action as NotchAction);
  });
  ipcMain.handle(IPC.notchShape, (event, rect: unknown) => {
    fromNotch(event);
    const r = rect as { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
    shape = { x: n(r?.x), y: n(r?.y), width: n(r?.width), height: n(r?.height) };
    fitHeight(shape.y + shape.height);
  });
  ipcMain.handle(IPC.notchPlans, (event) => (fromNotch(event), deps?.plans()));
  ipcMain.handle(IPC.notchSpend, (event) => (fromNotch(event), deps?.claudeDays() ?? []));
  ipcMain.handle(IPC.notchAuth, (event) => (fromNotch(event), deps?.authState()));
}

export function startNotch(d: NotchDeps): void {
  deps = d;
  registerHandlers();
  if (win && !win.isDestroyed()) return;
  const w = new BrowserWindow({
    width: WIDTH,
    height: windowHeight,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    // Nunca rouba o foco de quem está digitando em outro app; os cliques chegam do mesmo jeito
    focusable: false,
    show: false,
    title: "Malha — entalhe",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Sem foco, a janela nunca é "a da frente": o navegador não deve frear as animações dela
      backgroundThrottling: false,
    },
  });
  win = w;
  w.setAlwaysOnTop(true, "screen-saver");
  w.setIgnoreMouseEvents(true);
  place(w);
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.once("ready-to-show", () => applyVisibility());
  watchPointer();
  w.on("closed", () => {
    if (win === w) win = null;
  });
  // Só em desenvolvimento: no app instalado, uma variável de ambiente nunca troca a tela por uma página de fora
  const devUrl = app.isPackaged ? undefined : process.env["ELECTRON_RENDERER_URL"];
  if (devUrl) void w.loadURL(`${devUrl}/notch.html`);
  else void w.loadFile(join(__dirname, "../renderer/notch.html"));
  startHelper();
}

export function stopNotch(): void {
  if (pointerTimer) clearInterval(pointerTimer);
  pointerTimer = null;
  hovering = false;
  if (helper) killTree(helper);
  helper = null;
  media = null;
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
}

export const notchRunning = () => !!win && !win.isDestroyed();
