import { join } from "node:path";
import { app, ipcMain, shell } from "electron";
import { checkSonarServer } from "@malha/engine";
import { dockerState, generateSonarToken, openDockerDesktop, sonarServerStatus, startSonarContainer } from "../sonar-setup";
import { homePhoto } from "../home-photo";
import { cancelLoginClaude, claudeAuthState, loginClaude, loginUrl, sendLoginCode } from "../claude-auth";
import { cancelLoginGh, gitHubState, installGh, loginGh } from "../github-setup";
import { checkApiKey } from "../api-key-check";
import { listCompatModels, testCompat, type CompatFetch } from "../compat";
import { checkCompat, type CompatInput } from "../../shared/providers";
import { findOnPath } from "../models";
import { validateApiKey, validateSonarToken, validateSonarUrl } from "../settings";
import { IPC, type AccountResult, type AccountStatus, type KeyCheckResult, type RemoteTemplate, type PublicSettings, type SettingsPatch, type SonarCheckResult } from "../../shared/api";
import { getAccount, getSettings, trusted } from "./context";
import { devApiBase } from "./runners";
import { notchSettingListener } from "./notch";
import { notchLookChanged } from "../notch";

// Configurações, conta, SonarQube, login do Claude Code e do GitHub, foto do dia.

let sonarStarting: Promise<void> | null = null;

let ghInstalling: Promise<void> | null = null;

export function registerSettings(): void {
  ipcMain.handle(IPC.accountStatus, (event): AccountStatus => (trusted(event), getAccount().status()));

  ipcMain.handle(IPC.accountSignup, (event, email: unknown, password: unknown): Promise<AccountResult> => {
    trusted(event);
    return getAccount().signup(email as string, password as string);
  });

  ipcMain.handle(IPC.accountLogin, (event, email: unknown, password: unknown): Promise<AccountResult> => {
    trusted(event);
    return getAccount().login(email as string, password as string);
  });

  ipcMain.handle(IPC.accountLogout, (event): Promise<AccountStatus> => (trusted(event), getAccount().logout()));

  ipcMain.handle(IPC.templatesRemote, (event): Promise<RemoteTemplate[]> => (trusted(event), getAccount().remoteTemplates()));

  ipcMain.handle(IPC.settingsGet, (event): PublicSettings => (trusted(event), getSettings().get()));

  ipcMain.handle(IPC.settingsUpdate, (event, patch: SettingsPatch): PublicSettings => {
    trusted(event);
    const clean: SettingsPatch = {};
    if (patch?.provider === "api" || patch?.provider === "claude-code" || patch?.provider === "compat") clean.provider = patch.provider;
    if (patch?.compat && typeof patch.compat === "object") clean.compat = checkCompat(patch.compat as CompatInput);
    if (typeof patch?.model === "string") clean.model = patch.model;
    if (typeof patch?.notch === "boolean") clean.notch = patch.notch;
    if (patch?.look === "ascii" || patch?.look === "default") clean.look = patch.look;
    if (typeof patch?.sonarUrl === "string") clean.sonarUrl = patch.sonarUrl;
    if (typeof patch?.sonarBranches === "boolean") clean.sonarBranches = patch.sonarBranches;
    if (typeof patch?.sonarQueue === "boolean") clean.sonarQueue = patch.sonarQueue;
    const next = getSettings().update(clean);
    if (clean.notch !== undefined) notchSettingListener?.(next.notch);
    if (clean.look !== undefined) notchLookChanged(next.look);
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

  ipcMain.handle(IPC.settingsSetCompatKey, (event, key: unknown): PublicSettings => {
    trusted(event);
    if (typeof key !== "string") throw new Error("chave inválida");
    return getSettings().setCompatKey(key);
  });

  ipcMain.handle(IPC.settingsClearCompatKey, (event): PublicSettings => (trusted(event), getSettings().clearCompatKey()));

  ipcMain.handle(IPC.settingsCompatModels, async (event, input: unknown): Promise<string[]> => {
    trusted(event);
    const c = input && typeof input === "object" ? (input as CompatInput) : null;
    if (!c) return [];
    let target: ReturnType<typeof checkCompat>;
    try {
      // O modelo ainda pode estar vazio: só o endereço importa aqui.
      target = checkCompat({ ...c, model: c.model?.trim() || "x" });
    } catch {
      return [];
    }
    // A chave guardada só vai junto se é do mesmo provedor e do mesmo endereço.
    const saved = getSettings().compat();
    const key = saved && saved.id === target.id && saved.baseUrl === target.baseUrl ? saved.key : undefined;
    return listCompatModels(target, key, fetch as unknown as CompatFetch);
  });

  ipcMain.handle(IPC.settingsTestCompat, async (event): Promise<KeyCheckResult> => {
    trusted(event);
    const c = getSettings().compat();
    if (!c) return { ok: false, reason: "escolha o provedor e o modelo antes" };
    return testCompat(c, c.key, fetch as unknown as CompatFetch);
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

  // ── Tela de início: foto do dia ──
  ipcMain.handle(IPC.homePhoto, (event, index: unknown) => {
    trusted(event);
    return homePhoto(join(app.getPath("userData"), "fotos-inicio"), typeof index === "number" && Number.isInteger(index) ? index : 0);
  });

  // ── Assistente do SonarQube ──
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
