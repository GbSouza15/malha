import { app, ipcMain } from "electron";
import { join } from "node:path";
import { IPC, type BrowserBounds, type EditorPack, type EditorState } from "../../shared/api";
import { EditorServer, findInstalledCode, openInInstalledCode } from "../editor";
import { EditorView } from "../editorView";
import { audit, getStore, mainWindowOf, trusted } from "./context";
import { projectOrThrow } from "./projects";

// A aba Editor: um servidor do editor para o app inteiro (sobe na primeira vez que a aba abre) e uma página só,
// que troca de pasta quando você troca de sessão.

let server: EditorServer | null = null;
let view: EditorView | null = null;

const getServer = (): EditorServer =>
  (server ??= new EditorServer(join(app.getPath("userData"), "editor"), (s: EditorState) => {
    const win = mainWindowOf();
    if (win && !win.isDestroyed()) win.webContents.send(IPC.editorStateEvent, s);
  }));
// Escondido por muito tempo, a página fecha e o servidor também (memória e processos de extensão de volta).
const getView = (): EditorView =>
  (view ??= new EditorView(mainWindowOf, () => server?.currentPort ?? null, () => {
    if (server && !server.state().downloading) server.stop();
  }));

/** A última pasta aberta: se o editor fechou por estar parado, ele volta nela quando a aba aparece de novo. */
let lastFolder: string | null = null;
let reopening: Promise<void> | null = null;

export function stopEditor(): void {
  view?.destroy();
  server?.stop();
}

/** A pasta da sessão: a cópia (worktree) da conversa, se for deste projeto; senão a do projeto. */
function folderOf(projectId: unknown, conversationId: unknown): string {
  const project = projectOrThrow(projectId);
  const conv = typeof conversationId === "string" ? getStore().getConversation(conversationId) : undefined;
  return conv && conv.cwd === project.repo && conv.state === "active" ? conv.workCwd : project.repo;
}

/**
 * A pasta para o editor embutido abrir. Ele roda sem o modo restrito (a pasta das suas sessões é confiável), então a
 * cópia de uma revisão (código de outra pessoa: configurações, tarefas e extensões que executam código) não abre nele.
 */
export function editorFolderOf(projectId: unknown, conversationId: unknown): string {
  const conv = typeof conversationId === "string" ? getStore().getConversation(conversationId) : undefined;
  if (conv?.review) throw new Error("Uma revisão é código de outra pessoa, e o editor embutido roda sem o modo restrito: ele não abre esta cópia. Use \"Abrir no VS Code instalado\", que pergunta se você confia na pasta.");
  return folderOf(projectId, conversationId);
}

function boundsOf(v: unknown): BrowserBounds | null {
  if (!v || typeof v !== "object") return null;
  const b = v as Record<string, unknown>;
  const n = (k: string) => (typeof b[k] === "number" && Number.isFinite(b[k]) ? (b[k] as number) : NaN);
  const r = { x: n("x"), y: n("y"), width: n("width"), height: n("height") };
  if (Object.values(r).some(Number.isNaN) || r.width <= 0 || r.height <= 0 || r.width > 10_000 || r.height > 10_000) return null;
  return r;
}

export function registerEditor(): void {
  ipcMain.handle(IPC.editorState, (event): EditorState => {
    trusted(event);
    return getServer().state();
  });
  ipcMain.handle(IPC.editorInstall, async (event): Promise<EditorState> => {
    trusted(event);
    await getServer().install();
    audit({ kind: "editor.installed", version: getServer().state().version });
    return getServer().state();
  });
  ipcMain.handle(IPC.editorCancelInstall, (event): void => {
    trusted(event);
    getServer().cancelInstall();
  });
  ipcMain.handle(IPC.editorOpen, async (event, projectId: unknown, conversationId: unknown): Promise<void> => {
    trusted(event);
    const folder = editorFolderOf(projectId, conversationId);
    const url = await getServer().open(folder);
    lastFolder = folder;
    await getView().show(url);
  });
  ipcMain.handle(IPC.editorPlace, (event, bounds: unknown): void => {
    trusted(event);
    // Antes do primeiro "abrir" não há página: nada a posicionar.
    const b = boundsOf(bounds);
    view?.place(b);
    // Fechou por ficar parado e a aba voltou a aparecer: abre de novo na mesma pasta.
    if (b && view && !view.alive && lastFolder && !reopening) {
      const folder = lastFolder;
      reopening = getServer()
        .open(folder)
        .then((url) => view!.show(url))
        .catch(() => undefined)
        .finally(() => (reopening = null));
    }
  });
  ipcMain.handle(IPC.editorPacks, async (event, projectId: unknown, conversationId: unknown): Promise<EditorPack[]> => {
    trusted(event);
    return getServer().packs(folderOf(projectId, conversationId));
  });
  ipcMain.handle(IPC.editorInstallPack, async (event, projectId: unknown, conversationId: unknown, packId: unknown): Promise<EditorPack[]> => {
    trusted(event);
    const folder = editorFolderOf(projectId, conversationId);
    const packs = await getServer().installPack(packId, folder);
    audit({ kind: "editor.pack", pack: String(packId), extensions: packs.find((p) => p.id === packId)?.extensions.map((x) => x.id) ?? [] });
    return packs;
  });
  ipcMain.handle(IPC.editorHasInstalled, (event): boolean => {
    trusted(event);
    return findInstalledCode() !== null;
  });
  ipcMain.handle(IPC.editorOpenInstalled, async (event, projectId: unknown, conversationId: unknown): Promise<void> => {
    trusted(event);
    await openInInstalledCode(folderOf(projectId, conversationId));
  });
}
