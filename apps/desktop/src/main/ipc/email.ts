import { app, ipcMain } from "electron";
import { checkEmailConfig, type EmailStatus } from "../../shared/email";
import { IPC } from "../../shared/api";
import { EmailAccount, emailTools } from "../email";
import { imapSmtpBackend, verifyEmail } from "../emailBackend";
import type { AgentTool, PermissionAsk } from "@malha/engine/types";
import { audit, secretCodec, trusted } from "./context";

// A conta de e-mail do conector (uma por app) e as ferramentas que os agentes recebem.

let account: EmailAccount | null = null;
const getEmail = (): EmailAccount => (account ??= new EmailAccount(app.getPath("userData"), secretCodec()));

/** As ferramentas de e-mail para um pedido; vazio se a conta não está configurada. */
export function emailToolsFor(ask: ((a: PermissionAsk) => Promise<boolean>) | undefined, signal?: AbortSignal): AgentTool[] {
  const acc = getEmail();
  const cfg = acc.config();
  if (!cfg || !acc.password()) return [];
  return emailTools({
    backend: imapSmtpBackend(cfg, () => acc.password()),
    ...(ask ? { ask } : {}),
    ...(signal ? { signal } : {}),
    onSent: (e) => audit({ kind: "email", ...e }),
  });
}

export function registerEmail(): void {
  ipcMain.handle(IPC.emailStatus, (event): EmailStatus => (trusted(event), getEmail().status()));
  ipcMain.handle(IPC.emailSave, (event, config: unknown, password: unknown): EmailStatus => {
    trusted(event);
    return getEmail().save(config, typeof password === "string" ? password : undefined);
  });
  ipcMain.handle(IPC.emailTest, async (event, config: unknown, password: unknown): Promise<{ ok: true } | { ok: false; reason: string }> => {
    trusted(event);
    try {
      const cfg = checkEmailConfig(config);
      // Senha digitada agora, ou a guardada (só se a conta é a mesma)
      const saved = getEmail().config();
      const same = saved && saved.user === cfg.user && saved.imap.host === cfg.imap.host && saved.smtp.host === cfg.smtp.host;
      const pass = typeof password === "string" && password.trim() ? password.trim() : same ? getEmail().password() : undefined;
      if (!pass) return { ok: false, reason: "falta a senha de app" };
      await verifyEmail(cfg, pass);
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle(IPC.emailRemove, (event): EmailStatus => (trusted(event), getEmail().remove()));
}
