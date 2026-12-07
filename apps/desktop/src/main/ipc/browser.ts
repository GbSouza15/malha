import { ipcMain } from "electron";
import { IPC, type BrowserBounds, type BrowserState } from "../../shared/api";
import { normalizeUrl } from "../browser";
import { MalhaBrowser } from "../browserView";
import { mainWindowOf, trusted } from "./context";

// O navegador embutido: um só para o app (a pessoa e os agentes usam o mesmo, com os mesmos logins).

let browser: MalhaBrowser | null = null;

export const getBrowser = (): MalhaBrowser =>
  (browser ??= new MalhaBrowser(mainWindowOf, (s) => {
    const win = mainWindowOf();
    if (win && !win.isDestroyed()) win.webContents.send(IPC.browserStateEvent, s);
  }));

export function stopBrowser(): void {
  browser?.destroy();
}

/** O retângulo que a tela mandou, conferido (números finitos e de tamanho razoável). */
function boundsOf(v: unknown): BrowserBounds | null {
  if (!v || typeof v !== "object") return null;
  const b = v as Record<string, unknown>;
  const n = (k: string) => (typeof b[k] === "number" && Number.isFinite(b[k]) ? (b[k] as number) : NaN);
  const r = { x: n("x"), y: n("y"), width: n("width"), height: n("height") };
  if (Object.values(r).some(Number.isNaN) || r.width <= 0 || r.height <= 0 || r.width > 10_000 || r.height > 10_000) return null;
  return r;
}

export function registerBrowser(): void {
  ipcMain.handle(IPC.browserState, (event): BrowserState => {
    trusted(event);
    return getBrowser().state();
  });
  ipcMain.handle(IPC.browserPlace, (event, bounds: unknown): void => {
    trusted(event);
    getBrowser().place(boundsOf(bounds));
  });
  ipcMain.handle(IPC.browserOpen, async (event, url: unknown): Promise<BrowserState> => {
    trusted(event);
    const target = normalizeUrl(typeof url === "string" ? url.slice(0, 4000) : "");
    if (!target) throw new Error("endereço inválido: só http e https");
    await getBrowser().openFromUser(target);
    return getBrowser().state();
  });
  ipcMain.handle(IPC.browserBack, async (event): Promise<void> => {
    trusted(event);
    await getBrowser().back();
  });
  ipcMain.handle(IPC.browserForward, (event): void => {
    trusted(event);
    getBrowser().forward();
  });
  ipcMain.handle(IPC.browserReload, (event): void => {
    trusted(event);
    getBrowser().reload();
  });
  ipcMain.handle(IPC.browserClearData, async (event): Promise<void> => {
    trusted(event);
    await getBrowser().clearData();
  });
}
