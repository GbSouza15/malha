import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, relative, resolve } from "node:path";
import { fileRef, isImagePath, type FileRef } from "@malha/engine";

// Anexos: cópias dos arquivos e imagens que vão com uma tarefa. Ficam na pasta de dados do app (não na do projeto),
// assim o histórico continua mostrando o que foi enviado mesmo que o original mude ou suma.

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_ATTACHMENTS = 20;
const MAX_PREVIEW_BYTES = 15 * 1024 * 1024;

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
};

/** Nome seguro para gravar: sem pastas, sem caracteres que o Windows recusa. */
export function safeName(name: string): string {
  const base = basename(name.replaceAll("\\", "/")).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
  return base.replace(/^\.+/, "").slice(0, 120) || "anexo";
}

export const isInside = (root: string, path: string) => {
  const rel = relative(resolve(root), resolve(path));
  return rel !== "" && !rel.startsWith("..") && !/^[a-zA-Z]:/.test(rel);
};

async function slot(root: string, name: string): Promise<string> {
  const dir = join(root, randomUUID());
  await mkdir(dir, { recursive: true });
  return join(dir, safeName(name));
}

/** Copia um arquivo do computador para os anexos. */
export async function attachFromPath(root: string, src: string): Promise<FileRef> {
  const s = await stat(src);
  if (!s.isFile()) throw new Error(`"${basename(src)}" não é um arquivo`);
  if (s.size > MAX_ATTACHMENT_BYTES) throw new Error(`"${basename(src)}" passa de 50 MB`);
  const dest = await slot(root, basename(src));
  await copyFile(src, dest);
  return fileRef(dest, s.size);
}

/** Grava bytes colados ou soltos (ex.: uma imagem da área de transferência). */
export async function attachFromData(root: string, name: string, bytes: Uint8Array): Promise<FileRef> {
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) throw new Error(`"${name}" passa de 50 MB`);
  const dest = await slot(root, name);
  await writeFile(dest, bytes);
  return fileRef(dest, bytes.byteLength);
}

/** O que o renderer mandou: só anexos que o app gravou e que ainda existem. */
export async function checkAttachments(root: string, input: unknown): Promise<FileRef[]> {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error("anexos inválidos");
  if (input.length > MAX_ATTACHMENTS) throw new Error(`no máximo ${MAX_ATTACHMENTS} anexos por pedido`);
  const out: FileRef[] = [];
  for (const item of input) {
    const path = (item as { path?: unknown })?.path;
    if (typeof path !== "string" || !isInside(root, path)) throw new Error("anexo fora da pasta de anexos do app");
    const s = await stat(path).catch(() => null);
    if (!s?.isFile()) throw new Error(`o anexo "${basename(path)}" não existe mais: anexe de novo`);
    out.push(fileRef(resolve(path), s.size));
  }
  return out;
}

/** Imagem como data URL, para mostrar no app (o renderer não lê arquivos). */
export async function imagePreview(path: string): Promise<string | null> {
  if (!isImagePath(path)) return null;
  const s = await stat(path).catch(() => null);
  if (!s?.isFile() || s.size > MAX_PREVIEW_BYTES) return null;
  const mime = MIME[extname(path).toLowerCase()] ?? "application/octet-stream";
  return `data:${mime};base64,${(await readFile(path)).toString("base64")}`;
}

/**
 * Só abre direto o que é só para ver (imagem, documento, texto, mídia). Todo o resto (.py, .chm, .msc, .html…) é
 * mostrado na pasta: um agente enganado pode citar um arquivo que roda algo ao abrir, e uma lista do que é proibido
 * sempre esquece algum tipo.
 */
const VIEW_ONLY = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".avif",
  ".pdf", ".txt", ".md", ".markdown", ".json", ".csv", ".tsv", ".log", ".yaml", ".yml",
  ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".rtf",
  ".mp3", ".wav", ".ogg", ".mp4", ".webm", ".mov",
]);
export const opensSafely = (path: string) => VIEW_ONLY.has(extname(path).toLowerCase());
