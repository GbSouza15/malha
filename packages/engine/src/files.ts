import { realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { FileRef, NodeChanges } from "./types.js";

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"]);

export const isImagePath = (path: string) => IMAGE_EXT.has(extname(path).toLowerCase());

export function fileRef(path: string, size?: number): FileRef {
  return { path, name: basename(path), kind: isImagePath(path) ? "image" : "file", ...(size !== undefined ? { size } : {}) };
}

/** Pedaços do texto que podem ser caminhos: o que está entre crases, alvos de links e palavras com extensão. */
export function pathCandidates(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/`([^`\n]{1,400})`/g)) out.push(m[1]!.trim());
  for (const m of text.matchAll(/\]\(([^)\s]{1,400})\)/g)) out.push(m[1]!);
  for (const raw of text.split(/\s+/)) {
    const t = raw.replace(/^[("'<[*]+/, "").replace(/[)"'>\],;:!?*]+$/, "").replace(/\.$/, "");
    if (t) out.push(t);
  }
  // Só o que tem cara de arquivo: termina em .ext e não é um endereço da web.
  return [...new Set(out)].filter((c) => /\.[A-Za-z0-9]{1,8}$/.test(c) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(c) && c.length <= 400);
}

/** `target` fica dentro de `root` (e não é a própria pasta). No Windows, `relative` já ignora maiúsculas. */
export function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Os arquivos que uma etapa entregou: os caminhos citados na resposta que existem de verdade (relativos à
 * pasta da etapa) e as imagens que ela criou ou mudou. Arquivos de texto mudados já aparecem nas mudanças.
 */
export async function outputFiles(text: string, cwd: string, changes?: NodeChanges, max = 12): Promise<FileRef[]> {
  const seen = new Set<string>();
  const found: FileRef[] = [];
  // Só arquivos de dentro da pasta da etapa: o agente não pode "entregar" um arquivo qualquer do computador
  // (ex.: citar a chave SSH da pessoa). Compara os caminhos reais, para um link simbólico não escapar.
  const root = await realpath(cwd).catch(() => resolve(cwd));
  const consider = async (candidate: string) => {
    if (found.length >= max) return;
    const full = resolve(isAbsolute(candidate) ? candidate : join(cwd, candidate));
    const key = process.platform === "win32" ? full.toLowerCase() : full;
    if (seen.has(key)) return;
    seen.add(key);
    const real = await realpath(full).catch(() => null);
    if (!real || !isInside(root, real)) return;
    const s = await stat(real).catch(() => null);
    if (s?.isFile()) found.push(fileRef(full, s.size));
  };
  for (const c of pathCandidates(text).slice(0, 200)) await consider(c);
  for (const f of changes?.files ?? []) if (isImagePath(f.path)) await consider(f.path);
  return found;
}
