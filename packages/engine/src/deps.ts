import { existsSync, lstatSync, readdirSync, realpathSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { git } from "./git.js";

// Um worktree novo não tem as dependências instaladas (node_modules, .venv…): elas são ignoradas pelo
// git. Sem elas, testes e lint falham no worktree. Ligamos as pastas de dependências do repositório
// original dentro do worktree (junction no Windows, symlink nos outros) — só as que o git ignora, para
// a ligação nunca entrar num commit — e desfazemos as ligações antes de remover o worktree.

const DEP_DIRS = new Set(["node_modules", ".venv", "venv"]);
/** Pastas que nunca têm dependências de projeto dentro (ou que são grandes demais para varrer). */
const SKIP = new Set([".git", "dist", "build", "out", "target", "coverage", ".next", ".turbo", ".cache"]);
const MAX_DEPTH = 4;

/** Pastas de dependências (caminhos relativos a `root`), sem entrar nelas. Monorepos têm uma por pacote. */
export function findDepDirs(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (DEP_DIRS.has(e.name) && (e.isDirectory() || e.isSymbolicLink())) {
        found.push(relative(root, full));
        continue;
      }
      if (!e.isDirectory() || SKIP.has(e.name) || depth >= MAX_DEPTH) continue;
      walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

/** Liga em `worktree` as pastas de dependências de `source` que o git ignora. Devolve as que ligou. */
export async function linkDeps(source: string, worktree: string): Promise<string[]> {
  const linked: string[] = [];
  for (const rel of findDepDirs(source)) {
    const target = join(worktree, rel);
    if (existsSync(target) || !existsSync(dirname(target))) continue;
    let real: string;
    try {
      real = realpathSync(join(source, rel)); // o pai pode ser outro worktree, já com ligações
      symlinkSync(real, target, "junction");
    } catch {
      continue;
    }
    // Só vale se o git ignorar a ligação (senão um `git add -A` a commitaria).
    const ignored = await git(worktree, ["check-ignore", "-q", rel]).then((r) => r.code === 0, () => false);
    if (ignored) linked.push(rel);
    else unlinkSync(target);
  }
  return linked;
}

/** Desfaz as ligações de dependências de um worktree (sem tocar no conteúdo das pastas originais). */
export function unlinkDeps(worktree: string): void {
  for (const rel of findDepDirs(worktree)) {
    const p = join(worktree, rel);
    try {
      if (lstatSync(p).isSymbolicLink()) unlinkSync(p);
    } catch {
      /* já removida */
    }
  }
}
