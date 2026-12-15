import { mkdir, stat, writeFile } from "node:fs/promises";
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

  // Só um SVG que a própria tela desenhou: começa em <svg, sem script nem objeto estrangeiro, e com tamanho de diagrama.
  ipcMain.handle(IPC.filesSaveSvg, async (event, name: unknown, svg: unknown): Promise<boolean> => {
    const win = trusted(event);
    if (typeof svg !== "string" || svg.length > 2_000_000 || !/^<svg[\s>]/.test(svg) || /<script|<foreignObject|\son\w+\s*=|javascript:/i.test(svg)) throw new Error("diagrama inválido");
    const base = (typeof name === "string" ? name : "").replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 60) || "diagrama";
    const res = await dialog.showSaveDialog(win, { title: "Salvar diagrama", defaultPath: join(app.getPath("documents"), `${base}.svg`), filters: [{ name: "SVG", extensions: ["svg"] }] });
    if (res.canceled || !res.filePath) return false;
    await writeFile(res.filePath, `<?xml version="1.0" encoding="UTF-8"?>\n${svg}`, "utf8");
    return true;
  });

  ipcMain.handle(IPC.pickDirectory, async (event): Promise<string | null> => {
    const win = trusted(event);
    const res = await dialog.showOpenDialog(win, { title: "Pasta de trabalho dos agentes", properties: ["openDirectory"] });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });
}
