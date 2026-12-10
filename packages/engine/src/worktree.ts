import { mkdir } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { linkDeps, unlinkDeps } from "./deps.js";
import { git, gitOrThrow } from "./git.js";
import type { BranchIsolation, BranchWorkspace, MergeResult, RunEvent, WorkspaceInfo } from "./types.js";

// Isolamento por git worktree: o trabalho dos agentes acontece numa cópia de trabalho própria, numa
// branch `malha/...`, e só chega à branch do usuário quando ele manda integrar. A pasta original
// nunca é tocada durante a run.

/** Usa a identidade do usuário; se não houver nenhuma configurada, uma neutra (senão o commit falha). */
async function identityArgs(cwd: string): Promise<string[]> {
  const [name, email] = await Promise.all([git(cwd, ["config", "user.name"]), git(cwd, ["config", "user.email"])]);
  const missing = name.stdout.trim() === "" || email.stdout.trim() === "";
  return missing ? ["-c", "user.name=Malha", "-c", "user.email=malha@localhost"] : [];
}

/** Commits automáticos não devem travar em assinatura (gpg pede senha) nem em hooks do usuário. */
const AUTO_COMMIT = ["-c", "commit.gpgsign=false"];

/** Raiz do repositório que contém `cwd`, ou null se não for um repositório git. */
export async function repoRoot(cwd: string): Promise<string | null> {
  try {
    const r = await git(cwd, ["rev-parse", "--show-toplevel"]);
    return r.code === 0 ? resolve(r.stdout.trim()) : null;
  } catch {
    return null; // git não instalado
  }
}

/** Grava como commit tudo o que estiver pendente (inclusive arquivos novos). Devolve se houve commit. */
export async function commitAll(cwd: string, message: string): Promise<boolean> {
  await gitOrThrow(cwd, ["add", "-A"]);
  const staged = await git(cwd, ["diff", "--cached", "--quiet"]);
  if (staged.code === 0) return false; // nada novo
  const id = await identityArgs(cwd);
  await gitOrThrow(cwd, [...id, ...AUTO_COMMIT, "commit", "--no-verify", "-m", message]);
  return true;
}

const sanitize = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "x";

/** Cria o worktree da run em `root`, numa branch nova a partir do HEAD do repositório. */
export async function createRunWorktree(opts: { cwd: string; root: string; runId: string; prefix?: string }): Promise<WorkspaceInfo> {
  const repo = await repoRoot(opts.cwd);
  if (!repo) throw new Error("a pasta de trabalho não é um repositório git (não dá para isolar em um worktree)");

  const head = await git(repo, ["rev-parse", "--verify", "-q", "HEAD"]);
  if (head.code !== 0) throw new Error("o repositório ainda não tem commits: faça um commit inicial antes de isolar a run");

  const id = sanitize(opts.runId.slice(0, 8));
  const branch = `malha/${opts.prefix ?? "run"}-${id}`;
  const path = join(resolve(opts.root), `${sanitize(basename(repo))}-${id}`);
  await mkdir(dirname(path), { recursive: true });
  await gitOrThrow(repo, ["worktree", "add", "-b", branch, path, "HEAD"]);
  // Testes e lint precisam das dependências instaladas, que o worktree novo não tem.
  await linkDeps(repo, path).catch(() => undefined);
  return { kind: "worktree", repo, path, branch, baseCommit: head.stdout.trim() };
}

/**
 * A cópia de uma revisão: um worktree numa branch nova `malha/review-…` na ponta do que se revisa (`ref`), com
 * `baseCommit` no ponto em que ele saiu de `base`. Assim "o que mudou desde a base" é exatamente o diff do PR,
 * e o que o Dev corrigir na cópia aparece por cima. A pasta original não é tocada.
 */
export async function createReviewWorktree(opts: { repo: string; root: string; id: string; ref: string; base: string; linkDeps?: boolean }): Promise<WorkspaceInfo> {
  const head = (await gitOrThrow(opts.repo, ["rev-parse", "--verify", `${opts.ref}^{commit}`])).trim();
  const mb = await git(opts.repo, ["merge-base", opts.base, head]);
  if (mb.code !== 0) throw new Error(`"${opts.ref}" não tem nada em comum com "${opts.base}"`);
  const id = sanitize(opts.id.slice(0, 8));
  const branch = `malha/review-${id}`;
  const path = join(resolve(opts.root), `${sanitize(basename(opts.repo))}-rev-${id}`);
  await mkdir(dirname(path), { recursive: true });
  // Sem os hooks do repositório: com um core.hooksPath relativo (husky), o checkout rodaria o post-checkout que o
  // PR trouxe. Uma pasta vazia do Malha no lugar.
  const noHooks = join(resolve(opts.root), ".sem-hooks");
  await mkdir(noHooks, { recursive: true });
  await gitOrThrow(opts.repo, ["-c", `core.hooksPath=${noHooks}`, "worktree", "add", "-b", branch, path, head]);
  // As dependências (node_modules, .venv) são as suas de verdade: só entram quando o código é seu (branch local).
  if (opts.linkDeps) await linkDeps(opts.repo, path).catch(() => undefined);
  return { kind: "worktree", repo: opts.repo, path, branch, baseCommit: mb.stdout.trim() };
}

/**
 * Localiza o worktree de uma run a partir dos eventos gravados e confere que é seguro mexer nele:
 * foi criado pelo app (dentro de `root`, branch `malha/…`) e ainda não foi integrado nem descartado.
 * Devolve também os worktrees de ramos que sobraram (run cancelada ou com falha no meio de um fork).
 * Lança um erro com a explicação quando não é seguro; quem chama decide se a run ainda está em andamento.
 */
export function workspaceOfRun(events: RunEvent[], root: string): { info: WorkspaceInfo; leftovers: BranchWorkspace[] } {
  const started = events.find((e) => e.type === "run.started");
  const info = started?.type === "run.started" ? started.workspace : undefined;
  if (!info) throw new Error("esta run não usou um worktree isolado");

  const inside = resolve(root) + sep;
  if (!resolve(info.path).startsWith(inside) || !info.branch.startsWith("malha/")) {
    throw new Error("o worktree desta run não foi criado por este app; por segurança não será alterado");
  }
  if (events.some((e) => e.type === "workspace.integrated")) throw new Error("o trabalho desta run já foi integrado");
  if (events.some((e) => e.type === "workspace.discarded")) throw new Error("o worktree desta run já foi descartado");

  const leftovers: BranchWorkspace[] = [];
  for (const e of events) {
    if (e.type !== "fork.started") continue;
    for (const b of e.branches) if (b.cwd && b.ref && resolve(b.cwd).startsWith(inside)) leftovers.push({ cwd: b.cwd, ref: b.ref });
  }
  return { info, leftovers };
}

export type IntegrateResult =
  | { ok: true; into: string; commit: string }
  | { ok: false; message: string; conflicts: string[] };

/**
 * Mescla a branch da run na branch atualmente em uso no repositório original (merge com commit).
 * Em conflito ou se o git recusar (ex.: alterações locais que seriam sobrescritas), desfaz tudo e explica.
 */
export async function integrateRunWorktree(info: WorkspaceInfo): Promise<IntegrateResult> {
  await commitAll(info.path, "malha: trabalho pendente da run");

  const head = (await git(info.repo, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  const into = head === "HEAD" ? "HEAD (destacado)" : head;
  const id = await identityArgs(info.repo);
  const merge = await git(info.repo, [...id, ...AUTO_COMMIT, "merge", "--no-ff", "--no-verify", "-m", `Malha: integra ${info.branch}`, info.branch]);
  if (merge.code === 0) {
    return { ok: true, into, commit: (await gitOrThrow(info.repo, ["rev-parse", "HEAD"])).trim() };
  }
  const conflicts = (await git(info.repo, ["diff", "--name-only", "--diff-filter=U"])).stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  if (conflicts.length > 0) await git(info.repo, ["merge", "--abort"]);
  return {
    ok: false,
    conflicts,
    message: conflicts.length
      ? `conflito em ${conflicts.length} arquivo(s): ${conflicts.join(", ")}`
      : (merge.stderr || merge.stdout).trim() || "o git recusou o merge",
  };
}

/** Remove o worktree e a branch da run (e, se informados, os de ramos que sobraram). Não falha se já não existirem. */
export async function discardRunWorktree(info: WorkspaceInfo, leftovers: BranchWorkspace[] = []): Promise<void> {
  for (const b of leftovers) await removeBranchWorkspace(b).catch(() => undefined);
  // Antes de apagar a pasta: as ligações de dependências apontam para as pastas do repositório original.
  unlinkDeps(info.path);
  await git(info.repo, ["worktree", "remove", "--force", info.path]);
  await git(info.repo, ["worktree", "prune"]);
  await git(info.repo, ["branch", "-D", info.branch]);
}

async function mainRepoOf(cwd: string): Promise<string | null> {
  const r = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (r.code !== 0) return null;
  const common = resolve(r.stdout.trim());
  return basename(common) === ".git" ? dirname(common) : common;
}

async function removeBranchWorkspace(b: BranchWorkspace): Promise<void> {
  const repo = await mainRepoOf(b.cwd);
  if (!repo) return; // worktree já sumiu
  unlinkDeps(b.cwd);
  await git(repo, ["worktree", "remove", "--force", b.cwd]);
  await git(repo, ["worktree", "prune"]);
  await git(repo, ["branch", "-D", b.ref]);
}

/** Isolamento por ramo de fork: cada ramo ganha um worktree filho do worktree da run e volta por merge no join. */
export const gitIsolation: BranchIsolation = {
  async commit(cwd, message) {
    await commitAll(cwd, message);
  },

  async create(parentCwd, name) {
    const parent = resolve(parentCwd);
    const slug = sanitize(name);
    const ref = `malha/br/${sanitize(basename(parent))}-${slug}`;
    const path = join(dirname(parent), `${basename(parent)}.br-${slug}`);
    await gitOrThrow(parent, ["worktree", "add", "-b", ref, path, "HEAD"]);
    await linkDeps(parent, path).catch(() => undefined);
    return { cwd: path, ref };
  },

  async merge(parentCwd, ref): Promise<MergeResult> {
    const id = await identityArgs(parentCwd);
    const r = await git(parentCwd, [...id, ...AUTO_COMMIT, "merge", "--no-ff", "--no-verify", "-m", `malha: junta ${ref}`, ref]);
    if (r.code === 0) return { ok: true, conflicts: [] };
    const conflicts = (await git(parentCwd, ["diff", "--name-only", "--diff-filter=U"])).stdout.split("\n").map((s) => s.trim()).filter(Boolean);
    await git(parentCwd, ["merge", "--abort"]); // deixa o worktree da run limpo, sem marcadores de conflito
    return { ok: false, conflicts, message: (r.stderr || r.stdout).trim() };
  },

  remove: removeBranchWorkspace,
};
