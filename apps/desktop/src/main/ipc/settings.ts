import { ipcMain, shell } from "electron";
import { cancelLoginClaude, claudeAuthState, loginClaude, loginUrl, sendLoginCode } from "../claude-auth";
import { cancelLoginGh, gitHubState, installGh, loginGh } from "../github-setup";
import { checkApiKey } from "../api-key-check";
import { listCompatModels, testCompat, type CompatFetch } from "../compat";
import { checkCompat, type CompatInput } from "../../shared/providers";
import { validateApiKey } from "../settings";
import { IPC, type KeyCheckResult, type PublicSettings, type SettingsPatch } from "../../shared/api";
import { getSettings, trusted } from "./context";
import { devApiBase } from "./runners";
import { notchSettingListener } from "./notch";
import { notchLookChanged } from "../notch";

// Configurações, login do Claude Code e do GitHub.

let ghInstalling: Promise<void> | null = null;

export function registerSettings(): void {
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
