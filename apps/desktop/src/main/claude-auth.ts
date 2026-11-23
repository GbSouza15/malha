import { execFile, spawn, type ChildProcess } from "node:child_process";
import { killTree } from "@malha/engine";
import type { ClaudeAuthState } from "../shared/api";
import { findOnPath } from "./models";

// O login do Claude Code (o mesmo `claude` que roda as etapas): ver se ainda vale e entrar de novo pelo navegador.

/** Windows não executa .cmd sem shell; o .exe vai direto. */
const needsShell = (exe: string) => /\.(cmd|bat)$/i.test(exe);
const q = (s: string) => (needsShell(s) ? `"${s}"` : s);

/** O JSON do `claude auth status`. Qualquer outra coisa é "não sei" (null). */
export function parseAuthStatus(stdout: string): Pick<ClaudeAuthState, "loggedIn" | "method" | "plan"> | null {
  const start = stdout.indexOf("{");
  if (start < 0) return null;
  try {
    const j = JSON.parse(stdout.slice(start)) as { loggedIn?: unknown; authMethod?: unknown; subscriptionType?: unknown };
    if (typeof j.loggedIn !== "boolean") return null;
    return {
      loggedIn: j.loggedIn,
      method: typeof j.authMethod === "string" && j.authMethod !== "none" ? j.authMethod : null,
      plan: typeof j.subscriptionType === "string" ? j.subscriptionType : null,
    };
  } catch {
    return null;
  }
}

/** O link que o `claude auth login` mostra para quando o navegador não abre. Só aceita os endereços da Anthropic. */
export function parseLoginUrl(text: string): string | null {
  for (const m of text.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    try {
      const u = new URL(m[0]);
      if (/(^|\.)claude\.(com|ai)$|(^|\.)anthropic\.com$/.test(u.hostname) && /oauth|authorize/.test(u.pathname)) return m[0];
    } catch {
      /* não é uma URL */
    }
  }
  return null;
}

async function readAuthState(exe: string | null | undefined): Promise<ClaudeAuthState> {
  if (!exe) return { installed: false, loggedIn: false, method: null, plan: null };
  const out = await new Promise<string>((resolve) => {
    execFile(q(exe), ["auth", "status"], { timeout: 20_000, windowsHide: true, shell: needsShell(exe) }, (_err, stdout) => resolve(String(stdout ?? "")));
  });
  const s = parseAuthStatus(out);
  // Sem resposta legível (versão antiga, travou): não dá para afirmar que saiu, então não incomoda
  return { installed: true, ...(s ?? { loggedIn: true, method: null, plan: null }), ...(s ? {} : { unknown: true }) };
}

/** O entalhe pergunta a cada 5 minutos e a tela também: abrir o `claude` toda vez custa um processo inteiro. */
export const AUTH_TTL_MS = 2 * 60_000;
let authCache: { exe: string | null | undefined; at: number; value: Promise<ClaudeAuthState> } | null = null;

/** Esquece o estado guardado: entrar, sair ou cancelar muda a resposta. */
export function invalidateClaudeAuthState(): void {
  authCache = null;
}

/** O estado do login, guardado por 2 minutos; quem pedir enquanto o `claude` responde espera a mesma resposta. */
export function claudeAuthState(exe = findOnPath("claude")): Promise<ClaudeAuthState> {
  if (authCache && authCache.exe === exe && Date.now() - authCache.at < AUTH_TTL_MS) return authCache.value;
  const value = readAuthState(exe);
  const entry = { exe, at: Date.now(), value };
  authCache = entry;
  // O prazo conta de quando a resposta chegou; uma falha não fica guardada
  value.then(
    () => {
      if (authCache === entry) entry.at = Date.now();
    },
    () => {
      if (authCache === entry) authCache = null;
    },
  );
  return value;
}

let login: { child: ChildProcess; url: string | null } | null = null;

/**
 * Entra no Claude Code pelo navegador (`claude auth login`): ele abre a página da Anthropic e, depois de você
 * autorizar, a página mostra um código para colar aqui (`sendLoginCode`). Termina quando o login vale.
 */
export function loginClaude(onUrl: (url: string) => void): Promise<void> {
  const exe = findOnPath("claude");
  if (!exe) return Promise.reject(new Error("não encontrei o Claude Code (claude) neste computador"));
  cancelLoginClaude();
  return new Promise((resolve, reject) => {
    const child = spawn(q(exe), ["auth", "login", "--claudeai"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], shell: needsShell(exe) });
    login = { child, url: null };
    let all = "";
    const read = (d: Buffer) => {
      all += d.toString();
      const url = parseLoginUrl(all);
      if (url && login?.child === child && !login.url) {
        login.url = url;
        onUrl(url);
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.stdin.on("error", () => undefined);
    child.on("error", reject);
    child.on("close", (code) => {
      if (login?.child === child) login = null;
      invalidateClaudeAuthState(); // entrou (ou não): a próxima pergunta vai ao claude de novo
      if (code === 0) return resolve();
      // A última linha útil, sem o link (que tem parâmetros de uso único)
      const last = all
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !/https?:\/\//.test(l) && !/^Paste code/i.test(l))
        .pop();
      reject(new Error(code === null ? "login cancelado" : last || `o login não terminou (código ${code})`));
    });
  });
}

/** O código que a página mostrou depois de autorizar. */
export function sendLoginCode(code: string): void {
  const clean = code.trim();
  if (!login || !clean) throw new Error("não há um login em andamento");
  if (!/^[\w#.~-]{8,512}$/.test(clean)) throw new Error("esse não parece o código da página: copie de novo");
  login.child.stdin?.write(`${clean}\n`);
}

/** O link da página de login (para abrir de novo, se o navegador não abriu). */
export const loginUrl = () => login?.url ?? null;

export function cancelLoginClaude(): void {
  if (login?.child.pid) killTree(login.child);
  login = null;
  invalidateClaudeAuthState();
}
