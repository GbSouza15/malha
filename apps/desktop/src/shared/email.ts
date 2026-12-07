// O conector de e-mail: uma caixa por IMAP (ler) e SMTP (enviar), sempre com TLS. A senha é uma "senha de app" do
// provedor (nunca a senha principal da conta) e fica cifrada no computador; a tela nunca a recebe de volta.

export type EmailPresetId = "gmail" | "icloud" | "yahoo" | "custom";

export interface EmailServer {
  host: string;
  port: number;
  /** true: TLS desde o começo (993/465). false: começa sem e exige STARTTLS (143/587). */
  secure: boolean;
}

export interface EmailPreset {
  id: EmailPresetId;
  name: string;
  imap?: EmailServer;
  smtp?: EmailServer;
  /** Como conseguir a senha de app. */
  help: string;
  helpUrl?: string;
}

export const EMAIL_PRESETS: readonly EmailPreset[] = [
  {
    id: "gmail",
    name: "Gmail",
    imap: { host: "imap.gmail.com", port: 993, secure: true },
    smtp: { host: "smtp.gmail.com", port: 465, secure: true },
    help: "Ligue a verificação em duas etapas da conta Google e crie uma senha de app. Use ela aqui, não a senha da conta.",
    helpUrl: "https://myaccount.google.com/apppasswords",
  },
  {
    id: "icloud",
    name: "iCloud",
    imap: { host: "imap.mail.me.com", port: 993, secure: true },
    smtp: { host: "smtp.mail.me.com", port: 587, secure: false },
    help: "Crie uma senha específica de app na sua conta Apple e use ela aqui.",
    helpUrl: "https://account.apple.com",
  },
  {
    id: "yahoo",
    name: "Yahoo",
    imap: { host: "imap.mail.yahoo.com", port: 993, secure: true },
    smtp: { host: "smtp.mail.yahoo.com", port: 465, secure: true },
    help: "Gere uma senha de app nas configurações de segurança da conta Yahoo.",
    helpUrl: "https://login.yahoo.com/account/security",
  },
  {
    id: "custom",
    name: "Outro (IMAP e SMTP)",
    help: "Os endereços IMAP e SMTP estão na ajuda do seu provedor de e-mail. Se ele tiver senha de app, use ela.",
  },
];

export const emailPreset = (id: string): EmailPreset | undefined => EMAIL_PRESETS.find((p) => p.id === id);

export interface EmailConfig {
  preset: EmailPresetId;
  /** O endereço que aparece como remetente. */
  address: string;
  /** O nome que aparece junto (opcional). */
  name?: string;
  /** O usuário do login (quase sempre o próprio endereço). */
  user: string;
  imap: EmailServer;
  smtp: EmailServer;
}

export interface EmailStatus {
  configured: boolean;
  config: EmailConfig | null;
  hasPassword: boolean;
  /** Sem cofre no sistema: a senha não pôde ser guardada. */
  secureStorage: boolean;
}

const ADDRESS = /^[^\s@<>()",;:]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const HOST = /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export const isEmailAddress = (s: string) => ADDRESS.test(s.trim());

function checkServer(raw: unknown, what: string): EmailServer {
  const s = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const host = typeof s["host"] === "string" ? s["host"].trim().toLowerCase() : "";
  const port = Number(s["port"]);
  if (!HOST.test(host)) throw new Error(`${what}: servidor inválido (ex.: imap.exemplo.com)`);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${what}: porta inválida`);
  return { host, port, secure: s["secure"] === true };
}

/** Confere a configuração que veio da tela. Os provedores conhecidos usam os servidores deles. */
export function checkEmailConfig(raw: unknown): EmailConfig {
  const c = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const preset = emailPreset(String(c["preset"] ?? ""));
  if (!preset) throw new Error("escolha o provedor de e-mail");
  const address = typeof c["address"] === "string" ? c["address"].trim() : "";
  if (!isEmailAddress(address)) throw new Error("endereço de e-mail inválido");
  const user = typeof c["user"] === "string" && c["user"].trim() ? c["user"].trim() : address;
  if (user.length > 200 || /\s/.test(user)) throw new Error("usuário inválido");
  const name = typeof c["name"] === "string" ? c["name"].replace(/[\r\n"<>]/g, "").trim().slice(0, 80) : "";
  return {
    preset: preset.id,
    address,
    ...(name ? { name } : {}),
    user,
    imap: preset.imap ?? checkServer(c["imap"], "IMAP"),
    smtp: preset.smtp ?? checkServer(c["smtp"], "SMTP"),
  };
}
