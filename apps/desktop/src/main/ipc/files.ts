import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { app, dialog, ipcMain, shell } from "electron";
import type { FileRef } from "@malha/engine";
import { attachFromData, attachFromPath, imagePreview, MAX_ATTACHMENTS, opensSafely } from "../attachments";
import { IPC } from "../../shared/api";
import { attachmentsRoot, trusted } from "./context";

// Anexos e diálogos de arquivo.

/** Pasta do Malha em Documentos (onde ficam as pastas dos agentes sem projeto). */
export async function malhaDir(): Promise<string> {
  const dir = join(app.getPath("documents"), "Malha");
  await mkdir(dir, { recursive: true });
  return dir;
}

export function registerFiles(): void {
  ipcMain.handle(IPC.filesPick, async (event): Promise<FileRef[]> => {
    const win = trusted(event);
    const res = await dialog.showOpenDialog(win, { title: "Anexar arquivos ou imagens", properties: ["openFile", "multiSelections"] });
    if (res.canceled) return [];
    return Promise.all(res.filePaths.slice(0, MAX_ATTACHMENTS).map((p) => attachFromPath(attachmentsRoot(), p)));
  });

  ipcMain.handle(IPC.filesFromData, async (event, name: unknown, bytes: unknown): Promise<FileRef> => {
    trusted(event);
    if (typeof name !== "string" || !(bytes instanceof Uint8Array)) throw new Error("anexo inválido");
    return attachFromData(attachmentsRoot(), name, bytes);
  });

  ipcMain.handle(IPC.filesFromPaths, async (event, paths: unknown): Promise<FileRef[]> => {
    trusted(event);
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== "string")) throw new Error("anexos inválidos");
    return Promise.all((paths as string[]).slice(0, MAX_ATTACHMENTS).map((p) => attachFromPath(attachmentsRoot(), p)));
  });

  ipcMain.handle(IPC.filesPreview, async (event, path: unknown): Promise<string | null> => {
    trusted(event);
    return typeof path === "string" ? imagePreview(path) : null;
  });

  ipcMain.handle(IPC.filesOpen, async (event, path: unknown): Promise<void> => {
    trusted(event);
    if (typeof path !== "string") return;
    if (!(await stat(path).catch(() => null))?.isFile()) throw new Error("o arquivo não existe mais");
    if (!opensSafely(path)) return shell.showItemInFolder(path);
    const err = await shell.openPath(path);
    if (err) throw new Error(err);
  });

  ipcMain.handle(IPC.filesReveal, async (event, path: unknown): Promise<void> => {
    trusted(event);
    if (typeof path === "string") shell.showItemInFolder(path);
  });

  ipcMain.handle(IPC.pickDirectory, async (event): Promise<string | null> => {
    const win = trusted(event);
    const res = await dialog.showOpenDialog(win, { title: "Pasta de trabalho dos agentes", properties: ["openDirectory"] });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });
}
