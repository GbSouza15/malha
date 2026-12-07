import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { git } from "@malha/engine";

// Os arquivos do projeto, para o "@arquivo" da Conversa: o que o git conhece (rastreados e novos, sem os
// ignorados) ou, fora de um repositório, uma varredura que pula as pastas de dependências e de build.

const MAX_FILES = 20_000;
const FRESH_MS = 30_000;
const SKIP = new Set(["node_modules", "dist", "out", "build", "target", "coverage", "__pycache__", "vendor"]);
const cache = new Map<string, { at: number; files: string[] }>();

async function walk(root: string): Promise<string[]> {
  const out: string[] = [];
  const queue = [""];
  while (queue.length && out.length < MAX_FILES) {
    const rel = queue.shift()!;
    let entries;
    try {
      entries = await readdir(join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      // Pastas ocultas (.git, .venv…) e atalhos ficam de fora: um atalho pode levar para fora do projeto.
      if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) queue.push(path);
      } else if (e.isFile()) {
        out.push(path);
        if (out.length >= MAX_FILES) break;
      }
    }
  }
  return out;
}

/** Os arquivos do projeto (caminhos relativos com "/"), guardados por alguns segundos. */
export async function listProjectFiles(repo: string): Promise<string[]> {
  const hit = cache.get(repo);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.files;
  const r = await git(repo, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).catch(() => null);
  const files = r && r.code === 0 ? r.stdout.split("\0").filter(Boolean).slice(0, MAX_FILES) : await walk(repo);
  cache.set(repo, { at: Date.now(), files });
  return files;
}

/**
 * Os que combinam com o que foi digitado depois do "@": primeiro o nome do arquivo começando com o texto, depois
 * contendo, depois o caminho contendo; os mais curtos antes.
 */
export function matchFiles(files: readonly string[], query: string, limit = 30): string[] {
  const q = query.trim().toLowerCase().replaceAll("\\", "/");
  const scored: Array<[number, string]> = [];
  for (const f of files) {
    const lower = f.toLowerCase();
    const base = lower.slice(lower.lastIndexOf("/") + 1);
    const score = !q ? 3 : base.startsWith(q) ? 0 : base.includes(q) ? 1 : lower.includes(q) ? 2 : -1;
    if (score >= 0) scored.push([score, f]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].length - b[1].length || a[1].localeCompare(b[1]));
  return scored.slice(0, limit).map(([, f]) => f);
}
