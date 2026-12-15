import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { session, WebContentsView, type BrowserWindow, type Session, type WebContents } from "electron";
import { IPC, type BrowserBounds, type BrowserState } from "../shared/api";
import { describeScript, isAllowedUrl, type BrowserDriver, type ElementInfo, type PageSnapshot, snapshotScript } from "./browser";
import { cancelPickScript, cleanPicked, PICK_WORLD, pickScript, type PickedRaw } from "./designPick";

// O navegador embutido de verdade: uma página (WebContentsView) presa à janela do app, numa sessão só dele
// ("persist:malha-navegador"): os logins que a pessoa fizer ficam ali, separados do resto do app.
//
// Para gastar pouco: nasce no primeiro uso, fica escondido quando a tela não mostra, desacelera quando ninguém usa e é
// fechado depois de IDLE_MS parado (os cookies continuam no disco).

const PARTITION = "persist:malha-navegador";
const IDLE_MS = 10 * 60_000;

/** Janelas que já fecham a página junto: um aviso por janela, e não um a cada vez que a página é recriada. */
const hooked = new WeakSet<BrowserWindow>();

/** Quem mais ouve o depurador de cada página nova (a aba Tráfego). */
let tap: ((wc: WebContents) => void) | null = null;
export function setBrowserTap(fn: (wc: WebContents) => void): void {
  tap = fn;
}
const LOAD_TIMEOUT_MS = 30_000;

/** Teclas que viram caractere (o Enter precisa do "char" para enviar formulários). */
const KEY_MAP: Record<string, { code: string; char?: string }> = {
  Enter: { code: "Return", char: "\r" },
  Escape: { code: "Escape" },
  Tab: { code: "Tab" },
  Backspace: { code: "Backspace" },
  ArrowDown: { code: "Down" },
  ArrowUp: { code: "Up" },
  ArrowLeft: { code: "Left" },
  ArrowRight: { code: "Right" },
  PageDown: { code: "PageDown" },
  PageUp: { code: "PageUp" },
  Home: { code: "Home" },
  End: { code: "End" },
  Space: { code: "Space", char: " " },
};

let hardened: Session | null = null;

/** A sessão do navegador, com as regras: sem permissões (câmera, local…), sem downloads e com cara de Chrome comum. */
function browserSession(onNotice: (text: string) => void): Session {
  if (hardened) return hardened;
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on("will-download", (event, item) => {
    event.preventDefault();
    onNotice(`download bloqueado (${item.getFilename()}): o navegador do Malha não baixa arquivos.`);
  });
  // Alguns sites recusam navegadores "Electron" (ex.: login do Google). Fica só a parte do Chrome.
  ses.setUserAgent(ses.getUserAgent().replace(/\s?Electron\/\S+/i, "").replace(/\s?@?malha[^\s/]*\/\S+/gi, ""));
  hardened = ses;
  return ses;
}

export class MalhaBrowser implements BrowserDriver {
  private view: WebContentsView | null = null;
  private bounds: BrowserBounds | null = null;
  private agent: string | null = null;
  private notice: string | null = null;
  private idle: NodeJS.Timeout | undefined;
  private attachedTo: BrowserWindow | null = null;

  constructor(
    private readonly window: () => BrowserWindow | null,
    private readonly emit: (s: BrowserState) => void,
  ) {}

  // ── Ciclo de vida ──────────────────────────────────────────────────────

  private wc(): WebContents {
    if (this.view && !this.view.webContents.isDestroyed()) return this.view.webContents;
    const win = this.window();
    if (!win || win.isDestroyed()) throw new Error("a janela do Malha está fechada");
    const view = new WebContentsView({
      webPreferences: {
        session: browserSession((t) => this.setNotice(t)),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        safeDialogs: true,
        spellcheck: false,
        backgroundThrottling: true,
      },
    });
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      // Janela nova (target=_blank, pop-up): abre aqui mesmo, se for http(s).
      if (isAllowedUrl(url)) void wc.loadURL(url).catch(() => undefined);
      return { action: "deny" };
    });
    const block = (event: Electron.Event, url: string) => {
      if (!isAllowedUrl(url)) {
        event.preventDefault();
        this.setNotice(`bloqueei um endereço que não é http(s): ${url.slice(0, 80)}`);
      }
    };
    wc.on("will-navigate", block);
    wc.on("will-redirect", block);
    wc.on("will-prevent-unload", (e) => e.preventDefault()); // "Deseja sair do site?" não trava o agente
    // Ctrl+K com o foco na página: a paleta do Malha abre (a página nunca recebe o atalho).
    wc.on("before-input-event", (e, input) => {
      if (input.type !== "keyDown" || !(input.control || input.meta) || input.shift || input.alt || input.key.toLowerCase() !== "k") return;
      e.preventDefault();
      const main = this.window();
      if (!main || main.isDestroyed()) return;
      main.webContents.focus();
      main.webContents.send(IPC.uiPalette);
    });
    for (const ev of ["did-start-loading", "did-stop-loading", "page-title-updated", "did-navigate", "did-navigate-in-page"] as const) {
      wc.on(ev as "did-stop-loading", () => this.push());
    }
    // Caixas de alerta e confirmação da página: respondidas sozinhas, para não travar a página escondida.
    try {
      wc.debugger.attach("1.3");
      void wc.debugger.sendCommand("Page.enable").catch(() => undefined);
      wc.debugger.on("message", (_e, method, params: { message?: string; type?: string }) => {
        if (method !== "Page.javascriptDialogOpening") return;
        // Alerta e "sair da página": OK. Pergunta (confirm/prompt): Cancelar, porque o agente não viu nem a pessoa.
        const accept = params.type === "alert" || params.type === "beforeunload";
        this.setNotice(`a página mostrou ${accept ? "um aviso" : "uma pergunta (respondi Cancelar)"}: ${(params.message ?? "").slice(0, 200)}`);
        void wc.debugger.sendCommand("Page.handleJavaScriptDialog", { accept }).catch(() => undefined);
      });
      tap?.(wc);
    } catch {
      // sem o depurador, um alert() fica esperando alguém clicar: segue mesmo assim
    }
    this.view = view;
    this.attach(win);
    this.touch();
    return wc;
  }

  private attach(win: BrowserWindow): void {
    if (!this.view) return;
    if (this.attachedTo !== win) {
      win.contentView.addChildView(this.view);
      this.attachedTo = win;
      if (!hooked.has(win)) {
        hooked.add(win);
        win.once("closed", () => this.destroy());
      }
    }
    this.layout();
  }

  private layout(): void {
    if (!this.view) return;
    const b = this.bounds;
    if (b && b.width > 20 && b.height > 20) {
      // A tela mede em pixels da página; com zoom (Ctrl+- / Ctrl+=), a janela precisa da medida já com o zoom.
      const z = this.attachedTo && !this.attachedTo.isDestroyed() ? this.attachedTo.webContents.getZoomFactor() : 1;
      this.view.setBounds({ x: Math.round(b.x * z), y: Math.round(b.y * z), width: Math.round(b.width * z), height: Math.round(b.height * z) });
      this.view.setVisible(true);
    } else {
      this.view.setVisible(false);
      // Escondido: um tamanho de tela comum, para a página se montar igual quando o agente usa sem a tela aberta.
      this.view.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
    }
  }

  /** Guarda a última atividade; parado e escondido por IDLE_MS, fecha a página (os logins ficam no disco). */
  private touch(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.bounds || this.agent) return this.touch();
      this.destroy();
    }, IDLE_MS);
    this.idle.unref();
  }

  destroy(): void {
    clearTimeout(this.idle);
    const view = this.view;
    this.view = null;
    if (view) {
      try {
        this.attachedTo?.contentView.removeChildView(view);
      } catch {
        // a janela já fechou
      }
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
    this.attachedTo = null;
    this.push();
  }

  // ── O que a tela usa ───────────────────────────────────────────────────

  state(): BrowserState {
    const wc = this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : null;
    return {
      alive: wc !== null,
      url: wc?.getURL() ?? "",
      title: wc?.getTitle() ?? "",
      loading: wc?.isLoading() ?? false,
      canGoBack: wc?.navigationHistory.canGoBack() ?? false,
      canGoForward: wc?.navigationHistory.canGoForward() ?? false,
      agent: this.agent,
      notice: this.notice,
    };
  }

  private push(): void {
    try {
      this.emit(this.state());
    } catch {
      // janela fechando
    }
  }

  private setNotice(text: string): void {
    this.notice = text;
    this.push();
  }

  /** A tela diz onde mostrar (ou null para esconder). Mostrar cria a página, se preciso. */
  place(bounds: BrowserBounds | null): void {
    this.bounds = bounds;
    if (bounds && !this.view) this.wc();
    this.layout();
    this.touch();
  }

  async openFromUser(url: string): Promise<void> {
    await this.open(url);
  }

  forward(): void {
    const wc = this.wc();
    if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  }

  reload(): void {
    this.wc().reload();
  }

  async clearData(): Promise<void> {
    const ses = browserSession((t) => this.setNotice(t));
    await ses.clearStorageData();
    await ses.clearCache();
    this.view?.webContents.navigationHistory.clear();
    this.push();
  }

  // ── BrowserDriver (o agente) ───────────────────────────────────────────

  url(): string {
    return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents.getURL() : "";
  }

  using(who: string | null): void {
    if (this.agent === who) return;
    this.agent = who;
    // Quando o agente está usando, a página não desacelera mesmo escondida.
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.setBackgroundThrottling(who === null);
    this.touch();
    this.push();
  }

  takeNotice(): string | null {
    const n = this.notice;
    this.notice = null;
    return n;
  }

  async open(url: string, signal?: AbortSignal): Promise<void> {
    if (!isAllowedUrl(url)) throw new Error("só abro endereços http e https");
    const wc = this.wc();
    this.touch();
    const timer = setTimeout(() => wc.stop(), LOAD_TIMEOUT_MS);
    const onAbort = () => wc.stop();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await wc.loadURL(url);
    } catch (err) {
      // ERR_ABORTED: a página trocou de endereço no meio (redirecionamento pelo script) ou paramos pelo tempo.
      const msg = err instanceof Error ? err.message : String(err);
      if (!/ERR_ABORTED/.test(msg)) throw new Error(`não abriu: ${msg.replace(/\s*loading '.*$/, "")}`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
    await this.settle();
  }

  /** Espera a página assentar depois de uma ação: o que começou a carregar termina, e um respiro para o script dela. */
  private async settle(): Promise<void> {
    const wc = this.wc();
    await sleep(250);
    if (wc.isLoading()) await Promise.race([once(wc, "did-stop-loading"), sleep(15_000)]);
    await sleep(150);
  }

  private async run<T>(script: string): Promise<T> {
    return (await this.wc().executeJavaScript(script, true)) as T;
  }

  async snapshot(o: { interactiveOnly: boolean; max: number }): Promise<PageSnapshot> {
    this.touch();
    if (!this.url() || this.url() === "about:blank") return { title: "", url: this.url() || "about:blank", text: "(página em branco: use navegador_abrir)", full: false, below: 0 };
    return this.run<PageSnapshot>(snapshotScript(o));
  }

  describe(ref: number): Promise<ElementInfo | null> {
    return this.run<ElementInfo | null>(describeScript(ref));
  }

  async click(ref: number): Promise<void> {
    const wc = this.wc();
    // Traz o elemento para a tela e vê se o centro dele está livre (sem nada por cima).
    const at = await this.run<{ x: number; y: number; free: boolean } | null>(`(function () {
      var el = document.querySelector('[data-malha-ref="${ref}"]');
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      var r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      var top = document.elementFromPoint(x, y);
      var free = !!top && (top === el || el.contains(top) || top.contains(el));
      if (!free) el.click();
      return { x: x, y: y, free: free };
    })()`);
    if (!at) throw new Error("esse item não está mais na página");
    if (at.free) {
      // Clique de verdade (o site vê como um clique de pessoa)
      const x = Math.round(at.x);
      const y = Math.round(at.y);
      wc.sendInputEvent({ type: "mouseMove", x, y });
      wc.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
      wc.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
    }
    await this.settle();
  }

  async type(ref: number, text: string, submit: boolean): Promise<void> {
    const wc = this.wc();
    const r = await this.run<"select" | "field" | "missing" | "nooption">(`(function (ref, text) {
      var el = document.querySelector('[data-malha-ref="' + ref + '"]');
      if (!el) return "missing";
      el.scrollIntoView({ block: "center" });
      if (el.tagName === "SELECT") {
        var want = text.trim().toLowerCase(), o = el.options;
        for (var i = 0; i < o.length; i++) {
          var t = o[i].text.trim().toLowerCase();
          if (t === want || o[i].value.toLowerCase() === want || t.indexOf(want) >= 0) {
            el.selectedIndex = i;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return "select";
          }
        }
        return "nooption";
      }
      el.focus();
      if (typeof el.select === "function") el.select();
      else if (el.isContentEditable) document.execCommand("selectAll");
      return "field";
    })(${ref}, ${JSON.stringify(text)})`);
    if (r === "missing") throw new Error("esse item não está mais na página");
    if (r === "nooption") throw new Error("não achei essa opção na lista");
    if (r === "field") {
      if (text) await wc.insertText(text);
      else {
        wc.sendInputEvent({ type: "keyDown", keyCode: "Backspace" });
        wc.sendInputEvent({ type: "keyUp", keyCode: "Backspace" });
      }
    }
    if (submit) await this.key("Enter");
    else await this.settle();
  }

  async key(key: string): Promise<void> {
    const k = KEY_MAP[key];
    if (!k) throw new Error(`tecla desconhecida: ${key}`);
    const wc = this.wc();
    // Enter num campo de formulário: envia o formulário como o Enter faria (com a validação e os eventos dele). Funciona
    // mesmo com a página escondida, quando as teclas de verdade não chegam.
    if (key === "Enter") {
      const sent = await this.run<boolean>(`(function () {
        var el = document.activeElement;
        if (!el || !el.form || el.tagName === "TEXTAREA" || typeof el.form.requestSubmit !== "function") return false;
        el.form.requestSubmit();
        return true;
      })()`);
      if (sent) return this.settle();
    }
    wc.focus(); // teclas só chegam à página com foco
    if (wc.isFocused()) {
      wc.sendInputEvent({ type: "keyDown", keyCode: k.code });
      if (k.char) wc.sendInputEvent({ type: "char", keyCode: k.char });
      wc.sendInputEvent({ type: "keyUp", keyCode: k.code });
    } else {
      // Página escondida não recebe foco: o evento vai direto ao elemento ativo (os sites de hoje escutam keydown).
      await this.run(`(function (key) {
        var el = document.activeElement || document.body;
        ["keydown", "keyup"].forEach(function (type) { el.dispatchEvent(new KeyboardEvent(type, { key: key, bubbles: true, cancelable: true })); });
      })(${JSON.stringify(key === "Space" ? " " : key)})`);
    }
    await this.settle();
  }

  async scroll(dir: "down" | "up"): Promise<void> {
    await this.run(`(function (down) {
      var el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
      while (el && el !== document.body) {
        var s = getComputedStyle(el);
        if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 4) break;
        el = el.parentElement;
      }
      var target = el && el !== document.body ? el : null;
      var step = (target ? target.clientHeight : innerHeight) * 0.85 * (down ? 1 : -1);
      if (target) target.scrollBy(0, step); else window.scrollBy(0, step);
    })(${dir === "down"})`);
    await sleep(300);
  }

  async back(): Promise<boolean> {
    const wc = this.wc();
    if (!wc.navigationHistory.canGoBack()) return false;
    wc.navigationHistory.goBack();
    await this.settle();
    return true;
  }

  // ── Modo design (a pessoa escolhe um elemento) ─────────────────────────

  private picking: (() => void) | null = null;

  /** Espera a pessoa clicar num elemento da página. null: cancelou (Esc), trocou de página ou demorou demais. */
  async pick(): Promise<{ picked: PickedRaw; image: Buffer | null } | null> {
    if (!this.bounds) throw new Error("abra o navegador na tela para escolher um elemento");
    const wc = this.wc();
    if (!this.url() || this.url() === "about:blank") throw new Error("abra uma página primeiro");
    this.cancelPick();
    this.touch();
    wc.focus();
    const stop = new Promise<null>((resolve) => {
      const end = () => resolve(null);
      const timer = setTimeout(end, 5 * 60_000);
      wc.once("did-start-navigation", end);
      wc.once("destroyed", end);
      this.picking = () => {
        clearTimeout(timer);
        wc.off("did-start-navigation", end);
        wc.off("destroyed", end);
        end();
      };
    });
    const raw = await Promise.race([wc.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: pickScript() }], true).catch(() => null), stop]);
    this.cancelPick();
    const picked = cleanPicked(raw);
    if (!picked) return null;
    return { picked, image: await this.cropShot(picked.rect).catch(() => null) };
  }

  cancelPick(): void {
    const stop = this.picking;
    this.picking = null;
    stop?.();
    if (this.view && !this.view.webContents.isDestroyed()) void this.view.webContents.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: cancelPickScript }]).catch(() => undefined);
  }

  /** Print só do elemento (com uma folga), já sem o destaque do modo design. */
  private async cropShot(r: PickedRaw["rect"]): Promise<Buffer | null> {
    const b = this.bounds;
    if (!b || r.width < 2 || r.height < 2) return null;
    const pad = 8;
    const x = Math.max(0, Math.floor(r.x - pad));
    const y = Math.max(0, Math.floor(r.y - pad));
    const width = Math.min(Math.ceil(r.width + pad * 2), Math.floor(b.width) - x);
    const height = Math.min(Math.ceil(r.height + pad * 2), Math.floor(b.height) - y);
    if (width < 2 || height < 2) return null;
    await sleep(60); // o destaque sai antes do print
    let img = await this.wc().capturePage({ x, y, width, height }, { stayHidden: true, stayAwake: true });
    if (img.isEmpty()) return null;
    if (img.getSize().width > 1600) img = img.resize({ width: 1600, quality: "good" });
    return img.toPNG();
  }

  async screenshot(): Promise<{ data: string; mimeType: "image/jpeg" }> {
    const wc = this.wc();
    // Página escondida não se desenha. O painel abre sozinho quando um agente usa o navegador (se a Conversa estiver
    // na tela): espera um pouco por ele.
    for (let i = 0; i < 10 && !this.bounds; i++) await sleep(150);
    if (!this.bounds) throw new Error("o print só sai com o navegador na tela: peça para a pessoa abrir o Navegador na Conversa, ou use navegador_ler");
    await sleep(120);
    let img = await wc.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (img.isEmpty()) throw new Error("a página ainda não desenhou nada");
    const { width } = img.getSize();
    if (width > 1024) img = img.resize({ width: 1024, quality: "good" });
    return { data: img.toJPEG(70).toString("base64"), mimeType: "image/jpeg" };
  }
}
