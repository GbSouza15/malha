import { randomUUID } from "node:crypto";
import { BrowserWindow, session } from "electron";
import { isLocalUrl } from "./proc";

// O login dos usuários de teste para o agente de segurança: o Malha abre a página de login do app numa janela
// escondida (sessão só na memória), preenche usuário e senha, entra e guarda só a sessão (cookies e o token que o app
// deixou no navegador). A senha nunca vai para a IA; a sessão vai só para os pedidos ao app.

export interface SecLogin {
  /** "a=1; b=2" (vazio se o app não usa cookie). */
  cookie: string;
  /** "Bearer eyJ…" (vazio se o app não guarda token no navegador). */
  auth: string;
  /** Outro cabeçalho de login, configurado à mão (ex.: X-Api-Key). */
  extra?: [string, string];
}

const JWT = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** O script que preenche o formulário: acha a senha visível e o campo de usuário antes dela, e clica em entrar. */
const FILL = `(u, p) => {
  const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const pw = [...document.querySelectorAll('input[type=password]')].find(vis);
  if (!pw) return "sem-senha";
  const scope = pw.form || document;
  const cands = [...scope.querySelectorAll('input')].filter((e) => vis(e) && e !== pw && !e.disabled && /^(text|email|tel|)$/i.test(e.getAttribute('type') || ''));
  const before = cands.filter((e) => e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING);
  const user = before[before.length - 1] || cands[0];
  if (!user) return "sem-usuario";
  const set = (el, v) => {
    const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    d.set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  set(user, u);
  set(pw, p);
  const buttons = [...scope.querySelectorAll('button, input[type=submit]')].filter(vis);
  const btn = buttons.find((b) => (b.getAttribute('type') || '').toLowerCase() === 'submit') || buttons.find((b) => /entrar|login|log in|sign in|acessar|continuar/i.test(b.textContent || b.value || ''));
  if (btn) btn.click();
  else if (pw.form) pw.form.requestSubmit();
  else return "sem-botao";
  return "ok";
}`;

/** Acha um token JWT no que o app guardou no navegador (localStorage e sessionStorage, inclusive dentro de JSON). */
const FIND_TOKEN = `(() => {
  const re = ${JWT.toString()};
  for (const store of [localStorage, sessionStorage]) {
    for (let i = 0; i < store.length; i++) {
      const v = store.getItem(store.key(i)) || "";
      const m = v.match(re);
      if (m) return m[0];
    }
  }
  return "";
})()`;

export async function loginWithBrowser(o: { origin: string; loginPath: string; checkPath: string; username: string; password: string; timeoutMs?: number }): Promise<{ ok: boolean; detail: string; login?: SecLogin }> {
  if (!isLocalUrl(o.origin)) return { ok: false, detail: "só apps deste computador (localhost)" };
  const ses = session.fromPartition(`malha-sec-login-${randomUUID()}`, { cache: false });
  // A janela só fala com o app neste computador: nada sai para a internet (nem fontes, nem analytics).
  ses.webRequest.onBeforeRequest((d, cb) => {
    try {
      const u = new URL(d.url);
      cb({ cancel: !(["data:", "blob:"].includes(u.protocol) || isLocalUrl(d.url)) });
    } catch {
      cb({ cancel: true });
    }
  });
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  const win = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e, url) => {
    if (!isLocalUrl(url)) e.preventDefault();
  });
  const deadline = Date.now() + (o.timeoutMs ?? 40_000);
  const js = <T>(code: string) => win.webContents.executeJavaScript(code, true) as Promise<T>;
  const pathNow = () => {
    try {
      return new URL(win.webContents.getURL()).pathname;
    } catch {
      return "";
    }
  };
  try {
    await win.loadURL(new URL(o.loginPath, o.origin).toString()).catch(() => undefined);
    let filled = "sem-senha";
    while (Date.now() < deadline) {
      filled = await js<string>(`(${FILL})(${JSON.stringify(o.username)}, ${JSON.stringify(o.password)})`).catch(() => "erro");
      if (filled === "ok" || filled === "sem-usuario" || filled === "sem-botao") break;
      await wait(500);
    }
    if (filled !== "ok")
      return { ok: false, detail: filled === "sem-senha" ? `não achei o campo de senha em ${o.loginPath}` : filled === "sem-usuario" ? "não achei o campo de usuário" : filled === "sem-botao" ? "não achei o botão de entrar" : "a página de login não abriu" };
    const loginPath = new URL(o.loginPath, o.origin).pathname;
    // Espera sair da página de login ou aparecer um token (apps de uma página só às vezes ficam no mesmo endereço).
    let token = "";
    while (Date.now() < deadline) {
      await wait(500);
      token = await js<string>(FIND_TOKEN).catch(() => "");
      if (token || pathNow() !== loginPath) break;
    }
    await wait(1000);
    token ||= await js<string>(FIND_TOKEN).catch(() => "");
    // Confere: a página de quem entrou abre sem mandar de volta ao login.
    await win.loadURL(new URL(o.checkPath, o.origin).toString()).catch(() => undefined);
    await wait(1500);
    const back = pathNow() === loginPath;
    token ||= await js<string>(FIND_TOKEN).catch(() => "");
    const cookies = await ses.cookies.get({});
    const cookie = cookies
      .filter((c) => !c.domain || /^(\.)?(localhost|127\.0\.0\.1|\[::1\])$/i.test(c.domain))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    if (back) return { ok: false, detail: `entrou, mas ${o.checkPath} mandou de volta ao login: confira usuário e senha` };
    if (!cookie && !token) return { ok: false, detail: "não achei a sessão depois de entrar (nem cookie, nem token)" };
    return { ok: true, detail: cookie && token ? "entrou (cookie e token)" : cookie ? "entrou (cookie)" : "entrou (token)", login: { cookie, auth: token ? `Bearer ${token}` : "" } };
  } finally {
    if (!win.isDestroyed()) win.destroy();
    void ses.clearStorageData().catch(() => undefined);
  }
}

/** O login por cabeçalho (configurado à mão): vira a sessão do Usuário A. */
export function loginFromHeader(header: string, value: string): SecLogin {
  if (/^cookie$/i.test(header)) return { cookie: value, auth: "" };
  if (/^authorization$/i.test(header)) return { cookie: "", auth: value };
  return { cookie: "", auth: "", extra: [header, value] };
}
