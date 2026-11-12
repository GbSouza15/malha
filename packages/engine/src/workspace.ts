import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./git.js";
import type { NodeChanges, WorkspaceTracker } from "./types.js";

export const MAX_PATCH_CHARS = 200_000;

/**
 * Rastreia mudanças com o git SEM tocar no índice nem no HEAD do usuário: o estado da pasta
 * (inclusive arquivos novos, respeitando .gitignore) é gravado numa árvore usando um índice
 * temporário (`GIT_INDEX_FILE`). O custo é gravar objetos soltos no repositório, que o `git gc`
 * limpa depois. Fora de um repositório git, `snapshot()` devolve null e nada é rastreado.
 */
export function gitWorkspace(cwd: string): WorkspaceTracker {
  let inRepo: boolean | undefined;

  const isRepo = async () => {
    if (inRepo === undefined) {
      try {
        const r = await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
        inRepo = r.code === 0 && r.stdout.trim() === "true";
      } catch {
        inRepo = false; // git não instalado
      }
    }
    return inRepo;
  };

  return {
    async snapshot() {
      if (!(await isRepo())) return null;
      const dir = await mkdtemp(join(tmpdir(), "malha-idx-"));
      const env = { GIT_INDEX_FILE: join(dir, "index") };
      try {
        const head = await git(cwd, ["rev-parse", "--verify", "-q", "HEAD"]);
        if (head.code === 0) {
          const r = await git(cwd, ["read-tree", "HEAD"], env);
          if (r.code !== 0) return null;
        }
        if ((await git(cwd, ["add", "-A"], env)).code !== 0) return null;
        const tree = await git(cwd, ["write-tree"], env);
        return tree.code === 0 ? tree.stdout.trim() : null;
      } catch {
        return null;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },

    async diff(before, after) {
      if (before === after) return null;
      const base = ["-c", "core.quotepath=off", "diff", "--no-color", "--no-ext-diff"];
      const [numstat, patch] = await Promise.all([
        git(cwd, [...base, "--numstat", before, after]),
        git(cwd, [...base, before, after]),
      ]);
      if (numstat.code !== 0) return null;

      const files: NodeChanges["files"] = numstat.stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [add, del, ...rest] = line.split("\t");
          const binary = add === "-";
          return { path: rest.join("\t"), additions: binary ? 0 : Number(add), deletions: binary ? 0 : Number(del), binary };
        });
      if (files.length === 0) return null;

      const text = patch.code === 0 ? patch.stdout : "";
      return {
        files,
        additions: files.reduce((s, f) => s + f.additions, 0),
        deletions: files.reduce((s, f) => s + f.deletions, 0),
        patch: text.slice(0, MAX_PATCH_CHARS),
        truncated: text.length > MAX_PATCH_CHARS,
      };
    },
  };
}
