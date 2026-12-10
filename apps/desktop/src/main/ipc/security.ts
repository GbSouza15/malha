import { ipcMain } from "electron";
import { runCheck, sonarProjects, sonarSecurity } from "@malha/engine";
import { IPC, type SonarProjectRow, type ZapImageState } from "../../shared/api";
import type { AppScanResult, CodeScanResult, SecurityLog } from "../../shared/security";
import { findOnPath } from "../models";
import { isLocalUrl } from "../proc";
import { runZap, sonarFindings, zapImageCommand, zapImageState } from "../security";
import { dockerState } from "../sonar-setup";
import { audit, getSettings, getStore, mainWindowOf, trusted } from "./context";
import { projectOrThrow } from "./projects";

// Aba Segurança: SonarQube (código) e ZAP (app rodando). Uma conferência por projeto de cada vez, para cada lado.

const running = new Map<string, AbortController>();

function log(projectId: string, line: string) {
  const win = mainWindowOf();
  if (win && !win.isDestroyed()) win.webContents.send(IPC.securityLog, { projectId, line } satisfies SecurityLog);
}

/** A pasta da sessão: a cópia (worktree) da conversa, se for deste projeto; senão a do projeto. */
function folderOf(projectId: unknown, conversationId: unknown): { id: string; repo: string; cwd: string } {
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

export function registerSecurity(): void {
  // Código: analisa de novo (se pedido) e lista o que o SonarQube aponta de segurança.
  ipcMain.handle(IPC.securityCode, (event, projectId: unknown, conversationId: unknown, analyze: unknown): Promise<CodeScanResult> => {
    trusted(event);
    const { id, cwd } = folderOf(projectId, conversationId);
    const server = getSettings().sonarServer();
    return exclusive(`code:${id}`, async (signal) => {
      if (analyze === true) {
        log(id, "SonarQube: analisando o código…");
        const r = await runCheck({ kind: "sonar" }, cwd, { sonar: server, signal });
        if (signal.aborted) throw new Error("conferência cancelada");
        if (r.skipped) throw new Error(`SonarQube: ${r.skipped}`);
        if (!r.sonar) throw new Error(`SonarQube: ${r.problems[0] ?? "a análise não terminou"}`);
      }
      const s = await sonarSecurity(server, cwd, { signal });
      return { findings: sonarFindings(s), url: s.url, gate: s.gate, at: new Date().toISOString() };
    });
  });

  // App rodando: o ZAP no Docker, só em endereços deste computador. A ativa só vem do botão (com confirmação na tela).
  ipcMain.handle(IPC.securityApp, (event, projectId: unknown, url: unknown, active: unknown): Promise<AppScanResult> => {
    trusted(event);
    const project = projectOrThrow(projectId);
    if (typeof url !== "string" || !isLocalUrl(url)) throw new Error("o ZAP só confere endereços deste computador (localhost)");
    return exclusive(`app:${project.id}`, async (signal) => {
      const docker = findOnPath("docker");
      if (!docker) throw new Error("o ZAP roda no Docker: instale o Docker Desktop");
      const state = await dockerState(findOnPath);
      if (!state.running) throw new Error("o Docker não está rodando: abra o Docker Desktop e espere ele ficar pronto");
      const isActive = active === true;
      const cfg = getSettings().zapRun(project.id);
      const extras = [cfg.neverAttack.length ? `${cfg.neverAttack.length} caminho(s) de fora` : "", cfg.auth ? `com login (${cfg.auth.header})` : ""].filter(Boolean).join(", ");
      audit({ kind: "terminal", repo: project.repo, command: `ZAP ${isActive ? "varredura ativa" : "conferência passiva"} em ${url}${extras ? ` (${extras})` : ""}` });
      log(project.id, isActive ? `ZAP: varredura ativa em ${url} (pode levar vários minutos)…` : `ZAP: conferência passiva em ${url}…`);
      const all = await runZap({
        docker,
        url,
        active: isActive,
        signal,
        onLine: (line) => log(project.id, line),
        timeoutMs: isActive ? cfg.activeMs : cfg.passiveMs,
        neverAttack: cfg.neverAttack,
        auth: cfg.auth,
      });
      // Alertas que a pessoa marcou como "não é problema aqui" (e os "Info", se ela não quer ver) ficam de fora.
      const findings = all.filter((f) => !cfg.ignored.has(f.id) && (cfg.showInfo || f.severity !== "info"));
      const hidden = all.length - findings.length;
      return { findings, url, active: isActive, at: new Date().toISOString(), ...(hidden ? { hidden } : {}) };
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
