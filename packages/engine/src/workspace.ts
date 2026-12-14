import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
  // O índice do próprio repositório: começar de uma cópia dele aproveita o que o git já sabe de cada arquivo
  // (tamanho e data), e o `add -A` só relê o que mudou. Começar do zero (read-tree) relia o projeto inteiro: segundos
  // num projeto grande, a cada pedido. null = não é um repositório (ou o git não está instalado).
  let indexPath: Promise<string | null> | undefined;
  const repoIndex = () =>
    (indexPath ??= git(cwd, ["rev-parse", "--is-inside-work-tree", "--git-path", "index"])
      .then((r) => {
        const [inside, path] = r.stdout.split(/\r?\n/);
        return r.code === 0 && inside?.trim() === "true" && path?.trim() ? resolve(cwd, path.trim()) : null;
      })
      .catch(() => null));

  return {
    async snapshot() {
      const index = await repoIndex();
      if (!index) return null;
      const dir = await mkdtemp(join(tmpdir(), "malha-idx-"));
      const temp = join(dir, "index");
      const env = { GIT_INDEX_FILE: temp };
      try {
        const fromHead = async () => {
          await rm(temp, { force: true });
          const head = await git(cwd, ["rev-parse", "--verify", "-q", "HEAD"]);
          return head.code !== 0 || (await git(cwd, ["read-tree", "HEAD"], env)).code === 0;
        };
        const copied = await copyFile(index, temp).then(
          () => true,
          () => false,
        );
        // Sem índice ainda (nenhum add no repositório) ou sem poder ler: parte do HEAD, como antes. Uma cópia pega
        // no meio de uma escrita do git dá erro no add: refaz do HEAD.
        if (!copied && !(await fromHead())) return null;
        let added = await git(cwd, ["add", "-A"], env);
        if (added.code !== 0 && copied) {
          if (!(await fromHead())) return null;
          added = await git(cwd, ["add", "-A"], env);
        }
        if (added.code !== 0) return null;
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
