import { ipcMain, shell } from "electron";
import { checkSonarServer } from "@malha/engine";
import { dockerState, generateSonarToken, openDockerDesktop, sonarContainer, sonarServerStatus, startSonarContainer } from "../sonar-setup";
import { cancelLoginClaude, claudeAuthState, loginClaude, loginUrl, sendLoginCode } from "../claude-auth";
import { cancelLoginGh, gitHubState, installGh, loginGh } from "../github-setup";
import { checkApiKey } from "../api-key-check";
import { findCodex } from "@malha/runner-codex";
import { findOnPath } from "../models";
import { validateApiKey, validateSonarToken, validateSonarUrl } from "../settings";
import { IPC, type InstalledClis, type KeyCheckResult, type PublicSettings, type SettingsPatch, type SonarCheckResult, type ZapProjectPatch } from "../../shared/api";
import { getSettings, trusted } from "./context";
import { projectOrThrow } from "./projects";
import { devApiBase } from "./runners";
import { notchSettingListener } from "./notch";
import { notchLookChanged } from "../notch";

/** A bandeja redesenha o menu quando "continuar com a janela fechada" muda nas Configurações. */
export const settingsHooks: { background: (() => void) | null } = { background: null };

// Configurações, SonarQube, login do Claude Code e do GitHub.

let sonarStarting: Promise<void> | null = null;

let ghInstalling: Promise<void> | null = null;

export function registerSettings(): void {
  ipcMain.handle(IPC.settingsGet, (event): PublicSettings => (trusted(event), getSettings().get()));

  ipcMain.handle(IPC.settingsUpdate, (event, patch: SettingsPatch): PublicSettings => {
    trusted(event);
    const clean: SettingsPatch = {};
    if (patch?.provider === "api" || patch?.provider === "claude-code" || patch?.provider === "codex") clean.provider = patch.provider;
    if (typeof patch?.model === "string") clean.model = patch.model;
    if (typeof patch?.notch === "boolean") clean.notch = patch.notch;
    if (typeof patch?.background === "boolean") clean.background = patch.background;
    if (patch?.look === "ascii" || patch?.look === "default") clean.look = patch.look;
    if (typeof patch?.sonarUrl === "string") clean.sonarUrl = patch.sonarUrl;
    if (typeof patch?.sonarBranches === "boolean") clean.sonarBranches = patch.sonarBranches;
    if (typeof patch?.sonarQueue === "boolean") clean.sonarQueue = patch.sonarQueue;
    if (Array.isArray(patch?.sonarExclusions)) clean.sonarExclusions = patch.sonarExclusions;
    if (typeof patch?.zapPassiveMinutes === "number") clean.zapPassiveMinutes = patch.zapPassiveMinutes;
    if (typeof patch?.zapActiveMinutes === "number") clean.zapActiveMinutes = patch.zapActiveMinutes;
    if (typeof patch?.zapShowInfo === "boolean") clean.zapShowInfo = patch.zapShowInfo;
    const next = getSettings().update(clean);
    if (clean.notch !== undefined) notchSettingListener?.(next.notch);
    if (clean.look !== undefined) notchLookChanged(next.look);
    if (clean.background !== undefined) settingsHooks.background?.();
    return next;
  });

  ipcMain.handle(IPC.settingsSetApiKey, (event, key: unknown): PublicSettings => {
    trusted(event);
    if (typeof key !== "string") throw new Error("chave inválida");
    return getSettings().setApiKey(key);
  });

  ipcMain.handle(IPC.settingsClearApiKey, (event): PublicSettings => (trusted(event), getSettings().clearApiKey()));

  ipcMain.handle(IPC.settingsTestApiKey, async (event, candidate?: unknown): Promise<KeyCheckResult> => {
    trusted(event);
    let key: string | undefined;
    if (typeof candidate === "string" && candidate.trim()) {
      const v = validateApiKey(candidate);
      if (!v.ok) return { ok: false, reason: v.reason };
      key = v.key;
    } else {
      key = getSettings().apiKey();
    }
    if (!key) return { ok: false, reason: "nenhuma chave informada" };
    return checkApiKey(key, fetch, devApiBase());
  });

  // Só procura os programas: o login deles fica com eles, o Malha nunca lê nem guarda.
  ipcMain.handle(IPC.settingsInstalled, async (event): Promise<InstalledClis> => {
    trusted(event);
    const codex = await findCodex().catch(() => null);
    return { claude: findOnPath("claude") ?? null, codex: codex?.executable ?? null };
  });

  ipcMain.handle(IPC.settingsSetSonarToken, (event, token: unknown): PublicSettings => {
    trusted(event);
    if (typeof token !== "string") throw new Error("token inválido");
    return getSettings().setSonarToken(token);
  });

  ipcMain.handle(IPC.settingsClearSonarToken, (event): PublicSettings => (trusted(event), getSettings().clearSonarToken()));

  ipcMain.handle(IPC.settingsTestSonar, async (event, candidate?: { url?: unknown; token?: unknown }): Promise<SonarCheckResult> => {
    trusted(event);
    const saved = getSettings().sonarServer();
    let url = saved.url;
    if (typeof candidate?.url === "string" && candidate.url.trim()) {
      const v = validateSonarUrl(candidate.url);
      if (!v.ok) return { ok: false, reason: v.reason };
      url = v.url;
    }
    let token = saved.token;
    if (typeof candidate?.token === "string" && candidate.token.trim()) {
      const v = validateSonarToken(candidate.token);
      if (!v.ok) return { ok: false, reason: v.reason };
      token = v.token;
    }
    return checkSonarServer({ url, token }, undefined, { detectBranches: true });
  });

  // ── O ZAP de cada projeto (aba e tela Segurança) ──
  ipcMain.handle(IPC.settingsZapProject, (event, projectId: unknown, patch: unknown): PublicSettings => {
    trusted(event);
    const project = projectOrThrow(projectId);
    const p = (patch ?? {}) as ZapProjectPatch;
    const clean: ZapProjectPatch = {};
    if (p.urlMode === "terminal" || p.urlMode === "fixed") clean.urlMode = p.urlMode;
    if (typeof p.url === "string") clean.url = p.url;
    if (Array.isArray(p.neverAttack)) clean.neverAttack = p.neverAttack;
    if (p.ignore && typeof p.ignore.id === "string") clean.ignore = { id: p.ignore.id, title: typeof p.ignore.title === "string" ? p.ignore.title : "" };
    if (typeof p.unignore === "string") clean.unignore = p.unignore;
    if (p.js === "auto" || p.js === "on" || p.js === "off") clean.js = p.js;
    if (p.apiMode === "file" || p.apiMode === "url" || p.apiMode === "off") clean.apiMode = p.apiMode;
    if (p.loginMode === "none" || p.loginMode === "form" || p.loginMode === "header") clean.loginMode = p.loginMode;
    if (p.agentMode === "light" || p.agentMode === "full") clean.agentMode = p.agentMode;
    for (const k of ["apiUrl", "loginUrl", "checkUrl", "username", "usernameB"] as const) if (typeof p[k] === "string") clean[k] = p[k];
    return getSettings().updateZapProject(project.id, clean);
  });

  ipcMain.handle(IPC.settingsSetZapAuth, (event, projectId: unknown, header: unknown, value: unknown): PublicSettings => {
    trusted(event);
    const project = projectOrThrow(projectId);
    if (typeof header !== "string" || typeof value !== "string") throw new Error("informe o cabeçalho e o valor");
    return getSettings().setZapAuth(project.id, header, value);
  });

  ipcMain.handle(IPC.settingsSetZapPassword, (event, projectId: unknown, password: unknown, user: unknown): PublicSettings => {
    trusted(event);
    const project = projectOrThrow(projectId);
    if (typeof password !== "string") throw new Error("informe a senha");
    return getSettings().setZapPassword(project.id, password, user === "B" ? "B" : "A");
  });

  ipcMain.handle(IPC.settingsClearZapPassword, (event, projectId: unknown, user: unknown): PublicSettings => {
    trusted(event);
    if (typeof projectId !== "string") throw new Error("projeto inválido");
    return getSettings().clearZapPassword(projectId, user === "B" ? "B" : "A");
  });

  ipcMain.handle(IPC.settingsClearZapAuth, (event, projectId: unknown): PublicSettings => {
    trusted(event);
    if (typeof projectId !== "string") throw new Error("projeto inválido");
    return getSettings().clearZapAuth(projectId);
  });

  // ── Assistente do SonarQube (o servidor no Docker deste computador) ──
  ipcMain.handle(IPC.sonarSetupContainer, (event, action: unknown) => {
    trusted(event);
    if (action !== "start" && action !== "stop" && action !== "restart") throw new Error("ação inválida");
    return sonarContainer(action);
  });

  ipcMain.handle(IPC.sonarSetupDocker, (event) => (trusted(event), dockerState(findOnPath)));

  ipcMain.handle(IPC.sonarSetupOpenDocker, (event) => (trusted(event), openDockerDesktop()));

  ipcMain.handle(IPC.sonarSetupStart, async (event) => {
    const win = trusted(event);
    // Dois cliques não sobem dois containers.
    sonarStarting ??= startSonarContainer((line) => !win.isDestroyed() && win.webContents.send(IPC.sonarSetupLog, line)).finally(() => (sonarStarting = null));
    return sonarStarting;
  });

  ipcMain.handle(IPC.sonarSetupStatus, (event) => (trusted(event), sonarServerStatus(getSettings().sonarServer().url)));

  ipcMain.handle(IPC.sonarSetupToken, async (event, login: unknown, password: unknown): Promise<PublicSettings> => {
    trusted(event);
    if (typeof login !== "string" || typeof password !== "string" || !login.trim() || !password || login.length > 200 || password.length > 500) {
      throw new Error("informe o login e a senha do SonarQube");
    }
    const token = await generateSonarToken(getSettings().sonarServer().url, login.trim(), password);
    return getSettings().setSonarToken(token);
  });

  ipcMain.handle(IPC.sonarSetupOpen, async (event, path: unknown) => {
    trusted(event);
    const base = getSettings().sonarServer().url.replace(/\/+$/, "");
    if (!/^https?:\/\//.test(base)) throw new Error("endereço do SonarQube inválido");
    const p = typeof path === "string" && /^\/[\w\-/?=&.]*$/.test(path) ? path : "/";
    await shell.openExternal(base + p);
  });

  ipcMain.handle(IPC.sonarSetupDocs, async (event, which: unknown) => {
    trusted(event);
    if (which === "docker") await shell.openExternal("https://www.docker.com/products/docker-desktop/");
  });

  // ── Login do Claude Code ──
  ipcMain.handle(IPC.claudeAuthState, (event) => (trusted(event), claudeAuthState()));

  ipcMain.handle(IPC.claudeAuthLogin, (event) => {
    const win = trusted(event);
    return loginClaude((url) => !win.isDestroyed() && win.webContents.send(IPC.claudeAuthUrl, url));
  });

  ipcMain.handle(IPC.claudeAuthCode, (event, code: unknown) => {
    trusted(event);
    if (typeof code !== "string") throw new Error("código inválido");
    sendLoginCode(code);
  });

  ipcMain.handle(IPC.claudeAuthCancel, (event) => (trusted(event), cancelLoginClaude()));

  ipcMain.handle(IPC.claudeAuthOpen, async (event) => {
    trusted(event);
    // Só o link que o próprio Claude Code mostrou (já conferido como endereço da Anthropic)
    const url = loginUrl();
    if (url) await shell.openExternal(url);
  });

  // ── Assistente do GitHub ──
  ipcMain.handle(IPC.githubSetupState, (event) => (trusted(event), gitHubState()));

  ipcMain.handle(IPC.githubSetupInstall, (event) => {
    const win = trusted(event);
    // Dois cliques não abrem dois instaladores
    ghInstalling ??= installGh((line) => !win.isDestroyed() && win.webContents.send(IPC.githubSetupLog, line)).finally(() => (ghInstalling = null));
    return ghInstalling;
  });

  ipcMain.handle(IPC.githubSetupLogin, (event) => {
    const win = trusted(event);
    return loginGh(
      (code) => {
        if (!win.isDestroyed()) win.webContents.send(IPC.githubSetupCode, code);
        void shell.openExternal("https://github.com/login/device");
      },
      (line) => !win.isDestroyed() && win.webContents.send(IPC.githubSetupLog, line),
    );
  });

  ipcMain.handle(IPC.githubSetupCancel, (event) => (trusted(event), cancelLoginGh()));

  ipcMain.handle(IPC.githubSetupOpen, async (event, which: unknown) => {
    trusted(event);
    if (which === "install") await shell.openExternal("https://cli.github.com/");
    else if (which === "device") await shell.openExternal("https://github.com/login/device");
  });

}
