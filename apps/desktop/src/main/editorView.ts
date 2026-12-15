import { session, shell, WebContentsView, type BrowserWindow, type Session } from "electron";
import type { BrowserBounds } from "../shared/api";
import { isEditorOrigin } from "./editor";

// A página do editor (VS Code web) presa à janela do app, como o navegador, mas numa sessão só dela
// ("persist:malha-editor"): o que o editor guarda (abas abertas, configurações) fica separado dos sites do Navegador.
// Ela só navega dentro do próprio editor (127.0.0.1 na porta dele); links de fora abrem no navegador do sistema.

const PARTITION = "persist:malha-editor";

/** Links do editor que podem abrir no navegador do sistema: só https (documentação, Open VSX…). */
function external(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

let hardened: Session | null = null;

/** Janelas que já fecham a página junto: um aviso por janela, e não um a cada vez que a página é recriada. */
const hooked = new WeakSet<BrowserWindow>();

/** Escondido por este tempo, o editor fecha (a página e o servidor) e volta a abrir quando a aba aparece. */
export const EDITOR_IDLE_MS = 15 * 60_000;

function editorSession(port: () => number | null): Session {
  if (hardened) return hardened;
  const ses = session.fromPartition(PARTITION);
  // Copiar e colar no editor precisam da área de transferência; nada mais (câmera, local, notificações…).
  const allowed = new Set(["clipboard-read", "clipboard-sanitized-write"]);
  // Vale o endereço de quem pede (um iframe de extensão, por exemplo), não só o da página principal.
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb(allowed.has(perm) && isEditorOrigin(details.requestingUrl || wc.getURL(), port()) && isEditorOrigin(wc.getURL(), port())));
  ses.setPermissionCheckHandler((wc, perm) => allowed.has(perm) && !!wc && isEditorOrigin(wc.getURL(), port()));
  ses.on("will-download", (event) => event.preventDefault());
  hardened = ses;
  return ses;
}

export class EditorView {
  private view: WebContentsView | null = null;
  private bounds: BrowserBounds | null = null;
  private attachedTo: BrowserWindow | null = null;
  private url = "";
  private idle: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly window: () => BrowserWindow | null,
    private readonly port: () => number | null,
    /** Chamado quando a página fecha por ficar escondida tempo demais. */
    private readonly onIdle: () => void = () => undefined,
  ) {}

  get alive(): boolean {
    return !!this.view && !this.view.webContents.isDestroyed();
  }

  private ensure(): WebContentsView {
    if (this.view && !this.view.webContents.isDestroyed()) return this.view;
    const win = this.window();
    if (!win || win.isDestroyed()) throw new Error("a janela do Malha está fechada");
    const view = new WebContentsView({
      webPreferences: {
        session: editorSession(this.port),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        safeDialogs: true,
        spellcheck: false,
      },
    });
    view.setBackgroundColor("#121212");
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      // Links do editor (documentação, Open VSX…): no navegador do sistema, só http(s).
      if (external(url) && !isEditorOrigin(url, this.port())) void shell.openExternal(url);
      return { action: "deny" };
    });
    const stay = (event: Electron.Event, url: string) => {
      if (isEditorOrigin(url, this.port())) return;
      event.preventDefault();
      if (external(url)) void shell.openExternal(url);
    };
    wc.on("will-navigate", stay);
    wc.on("will-redirect", stay);
    this.view = view;
    if (this.attachedTo !== win) {
      win.contentView.addChildView(view);
      this.attachedTo = win;
      if (!hooked.has(win)) {
        hooked.add(win);
        win.once("closed", () => this.destroy());
      }
    }
    return view;
  }

  /** Abre o endereço (só recarrega se mudou: trocar de sessão troca a pasta). */
  async show(url: string): Promise<void> {
    const view = this.ensure();
    this.layout();
    if (this.url === url && !view.webContents.isDestroyed()) return;
    this.url = url;
    await view.webContents.loadURL(url).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/ERR_ABORTED/.test(msg)) throw new Error(`o editor não abriu: ${msg}`);
    });
  }

  place(bounds: BrowserBounds | null): void {
    this.bounds = bounds;
    this.layout();
    clearTimeout(this.idle);
    if (bounds || !this.view) return;
    this.idle = setTimeout(() => {
      if (this.bounds) return;
      this.destroy();
      this.onIdle();
    }, EDITOR_IDLE_MS);
    this.idle.unref();
  }

  focus(): void {
    this.view?.webContents.focus();
  }

  private layout(): void {
    if (!this.view) return;
    const b = this.bounds;
    if (b && b.width > 20 && b.height > 20) {
      // A tela mede em pixels da página; com zoom (Ctrl+- / Ctrl+=), a janela precisa da medida já com o zoom.
      const z = this.attachedTo && !this.attachedTo.isDestroyed() ? this.attachedTo.webContents.getZoomFactor() : 1;
      this.view.setBounds({ x: Math.round(b.x * z), y: Math.round(b.y * z), width: Math.round(b.width * z), height: Math.round(b.height * z) });
      this.view.setVisible(true);
    } else this.view.setVisible(false);
  }

  destroy(): void {
    clearTimeout(this.idle);
    const view = this.view;
    this.view = null;
    this.url = "";
    if (view) {
      try {
        this.attachedTo?.contentView.removeChildView(view);
      } catch {
        // a janela já fechou
      }
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
    this.attachedTo = null;
  }
}
