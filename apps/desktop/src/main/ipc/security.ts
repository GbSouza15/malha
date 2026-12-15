import { ipcMain } from "electron";
import { runCheck, sonarProjects, sonarSecurity } from "@malha/engine";
import { IPC, type SonarProjectRow, type ZapDetected, type ZapImageState } from "../../shared/api";
import type { AppScanResult, CodeScanResult, SecurityLog, ZapProgressPhase } from "../../shared/security";
import { findOnPath } from "../models";
import { isLocalUrl } from "../proc";
import { runZap, sonarFindings, zapImageCommand, zapImageState } from "../security";
import { dockerState } from "../sonar-setup";
import { DEPTH_MINUTES } from "../zapPlan";
import { apiFilePath, detectApp } from "../zapDetect";
import { audit, getSettings, getStore, mainWindowOf, trusted } from "./context";
import { projectOrThrow } from "./projects";

// Aba Segurança: SonarQube (código) e ZAP (app rodando). Uma conferência por projeto de cada vez, para cada lado.

const running = new Map<string, AbortController>();

function log(projectId: string, line: string, phases?: ZapProgressPhase[], result?: Pick<SecurityLog, "code" | "app">) {
  const win = mainWindowOf();
  if (win && !win.isDestroyed()) win.webContents.send(IPC.securityLog, { projectId, line, ...(phases ? { phases } : {}), ...result } satisfies SecurityLog);
}

/** O Docker pronto para o ZAP, ou um erro que diz o que fazer. */
async function dockerForZap(): Promise<string> {
  const docker = findOnPath("docker");
  if (!docker) throw new Error("o ZAP roda no Docker: instale o Docker Desktop");
  const state = await dockerState(findOnPath);
  if (!state.running) throw new Error("o Docker não está rodando: abra o Docker Desktop e espere ele ficar pronto");
  return docker;
}

/** A pasta da sessão: a cópia (worktree) da conversa, se for deste projeto; senão a do projeto. */
export function folderOf(projectId: unknown, conversationId: unknown): { id: string; repo: string; cwd: string } {
  const project = projectOrThrow(projectId);
  const conv = typeof conversationId === "string" ? getStore().getConversation(conversationId) : undefined;
  const cwd = conv && conv.cwd === project.repo ? conv.workCwd : project.repo;
  return { id: project.id, repo: project.repo, cwd };
}

async function exclusive<T>(key: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (running.has(key)) throw new Error("já tem uma conferência em andamento");
  const ctl = new AbortController();
  running.set(key, ctl);
  try {
    return await fn(ctl.signal);
  } finally {
    running.delete(key);
  }
}

/** Analisa o código da pasta no SonarQube (se pedido) e lista o que ele aponta de segurança. */
export function codeCheck(projectId: string, cwd: string, analyze: boolean, opts: { broadcast?: boolean } = {}): Promise<CodeScanResult & { newIssues?: number; gateStatus?: string; problems?: string[] }> {
  const server = getSettings().sonarServer();
  return exclusive(`code:${projectId}`, async (signal) => {
    let extra: { newIssues?: number; gateStatus?: string; problems?: string[] } = {};
    if (analyze) {
      log(projectId, "SonarQube: analisando o código…");
      const r = await runCheck({ kind: "sonar" }, cwd, { sonar: server, signal });
      if (signal.aborted) throw new Error("conferência cancelada");
      if (r.skipped) throw new Error(`SonarQube: ${r.skipped}`);
      if (!r.sonar) throw new Error(`SonarQube: ${r.problems[0] ?? "a análise não terminou"}`);
      extra = { newIssues: r.sonar.newIssues, gateStatus: r.sonar.qualityGate, problems: r.problems.slice(0, 20) };
    }
    const s = await sonarSecurity(server, cwd, { signal });
    const result: CodeScanResult = { findings: sonarFindings(s), url: s.url, gate: s.gate, at: new Date().toISOString() };
    if (opts.broadcast) log(projectId, "", undefined, { code: { ...result, auto: true } });
    return { ...result, ...extra };
  });
}

/** O ZAP no Docker, só em endereços deste computador. A ativa só vem do botão (com confirmação na tela). */
export function appCheck(projectId: string, url: string, active: boolean, opts: { broadcast?: boolean; depth?: "quick" } = {}): Promise<AppScanResult> {
  const project = projectOrThrow(projectId);
  if (!isLocalUrl(url)) throw new Error("o ZAP só confere endereços deste computador (localhost)");
  return exclusive(`app:${project.id}`, async (signal) => {
    const docker = await dockerForZap();
    const isActive = active;
    const cfg = getSettings().zapRun(project.id);
    const depth = opts.depth ?? cfg.depth;
    const traits = detectApp(project.repo);
    const js = cfg.js === "on" || (cfg.js === "auto" && traits.js !== null);
    const apiFile = cfg.api.mode === "file" && traits.apiFile ? apiFilePath(project.repo, traits.apiFile) : null;
    const api = apiFile ? { file: apiFile } : cfg.api.mode === "url" ? { path: cfg.api.path } : undefined;
    const extras = [
      cfg.neverAttack.length ? `${cfg.neverAttack.length} caminho(s) de fora` : "",
      cfg.auth ? `com login (${cfg.auth.header})` : "",
      cfg.login ? `com login (${cfg.login.username})` : "",
      js ? "com JavaScript" : "",
      api ? "com a API" : "",
    ]
      .filter(Boolean)
      .join(", ");
    const what = isActive ? "varredura ativa" : depth === "complete" ? "conferência completa" : "conferência rápida";
    audit({ kind: "terminal", repo: project.repo, command: `ZAP ${what} em ${url}${extras ? ` (${extras})` : ""}` });
    log(project.id, `ZAP: ${what} em ${url}…`);
    const { findings: all, phases } = await runZap({
      docker,
      url,
      active: isActive,
      depth,
      js,
      api,
      signal,
      onLine: (line) => log(project.id, line),
      onPhases: (p) => log(project.id, "", p),
      timeoutMs: DEPTH_MINUTES[depth].total * 60_000 + (isActive ? cfg.activeMs : 0),
      neverAttack: cfg.neverAttack,
      auth: cfg.auth,
      login: cfg.login,
    });
    // Alertas que a pessoa marcou como "não é problema aqui" (e os "Info", se ela não quer ver) ficam de fora.
    const findings = all.filter((f) => !cfg.ignored.has(f.id) && (cfg.showInfo || f.severity !== "info"));
    const hidden = all.length - findings.length;
    const result: AppScanResult = { findings, url, active: isActive, at: new Date().toISOString(), phases, depth, ...(hidden ? { hidden } : {}) };
    if (opts.broadcast) log(project.id, "", undefined, { app: { ...result, auto: true } });
    return result;
  });
}

export function registerSecurity(): void {
  // Código: analisa de novo (se pedido) e lista o que o SonarQube aponta de segurança.
  ipcMain.handle(IPC.securityCode, async (event, projectId: unknown, conversationId: unknown, analyze: unknown): Promise<CodeScanResult> => {
    trusted(event);
    const { id, cwd } = folderOf(projectId, conversationId);
    const { findings, url, gate, at } = await codeCheck(id, cwd, analyze === true);
    return { findings, url, gate, at };
  });

  // App rodando: o ZAP no Docker, só em endereços deste computador. A ativa só vem do botão (com confirmação na tela).
  ipcMain.handle(IPC.securityApp, (event, projectId: unknown, url: unknown, active: unknown): Promise<AppScanResult> => {
    trusted(event);
    const project = projectOrThrow(projectId);
    if (typeof url !== "string" || !isLocalUrl(url)) throw new Error("o ZAP só confere endereços deste computador (localhost)");
    return appCheck(project.id, url, active === true);
  });

  ipcMain.handle(IPC.securityZapDetect, (event, projectId: unknown): ZapDetected => {
    trusted(event);
    return detectApp(projectOrThrow(projectId).repo);
  });

  // Confere o login da conta de teste: o ZAP entra pela página de login e pede a página de quem entrou.
  ipcMain.handle(IPC.securityZapTestLogin, (event, projectId: unknown, url: unknown): Promise<{ ok: boolean; detail: string }> => {
    trusted(event);
    const project = projectOrThrow(projectId);
    if (typeof url !== "string" || !isLocalUrl(url)) throw new Error("suba o app no Terminal ou defina um endereço fixo (só localhost)");
    return exclusive(`app:${project.id}`, async (signal) => {
      const docker = await dockerForZap();
      const cfg = getSettings().zapRun(project.id);
      if (!cfg.login) throw new Error("preencha a página de login, a página de quem entrou, o usuário e a senha");
      const started = Date.now();
      log(project.id, "ZAP: conferindo o login…");
      const { phases } = await runZap({ docker, url, active: false, depth: "quick", js: false, signal, onLine: (line) => log(project.id, line), login: cfg.login, loginOnly: true, timeoutMs: 4 * 60_000, auth: cfg.auth });
      const login = phases.find((p) => p.id === "login");
      const secs = ((Date.now() - started) / 1000).toLocaleString(undefined, { maximumFractionDigits: 0 });
      return login?.state === "ok"
        ? { ok: true, detail: `Entrou e abriu ${cfg.login.checkPath} (${secs} s). Se a sessão cair no meio, o ZAP entra de novo sozinho.` }
        : { ok: false, detail: `Não entrou: ${cfg.login.checkPath} não abriu como logado. Confira a página de login, o usuário e a senha.` };
    });
  });

  // ── A tela Segurança ──
  ipcMain.handle(IPC.securitySonarProjects, async (event): Promise<SonarProjectRow[]> => {
    trusted(event);
    return sonarProjects(getSettings().sonarServer());
  });

  const zapImage = async (): Promise<ZapImageState> => {
    const docker = findOnPath("docker");
    return zapImageState(docker, docker ? (await dockerState(findOnPath)).running : false);
  };
  ipcMain.handle(IPC.securityZapImage, (event) => (trusted(event), zapImage()));
  // Baixar a versão nova e apagar a imagem só vêm de um clique na tela (que pede confirmação).
  ipcMain.handle(IPC.securityZapImagePull, (event) => {
    trusted(event);
    return exclusive("zap-image", async (signal) => {
      const docker = findOnPath("docker");
      if (!docker) throw new Error("o ZAP roda no Docker: instale o Docker Desktop");
      await zapImageCommand(docker, "pull", (line) => log("zap-image", line), signal);
      return zapImage();
    });
  });
  ipcMain.handle(IPC.securityZapImageRemove, (event) => {
    trusted(event);
    if ([...running.keys()].some((k) => k.startsWith("app:"))) throw new Error("o ZAP está rodando agora: espere a conferência terminar");
    return exclusive("zap-image", async (signal) => {
      const docker = findOnPath("docker");
      if (!docker) throw new Error("o Docker não está instalado");
      await zapImageCommand(docker, "remove", (line) => log("zap-image", line), signal);
      return zapImage();
    });
  });

  ipcMain.handle(IPC.securityCancel, (event, projectId: unknown) => {
    trusted(event);
    if (typeof projectId !== "string") return;
    running.get(`code:${projectId}`)?.abort();
    running.get(`app:${projectId}`)?.abort();
  });
}
