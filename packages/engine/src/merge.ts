import { readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { unlinkDeps } from "./deps.js";
import { git, gitOrThrow } from "./git.js";
import type { ConflictFile, MergeSegment } from "./types.js";

export type { ConflictFile, MergeSegment } from "./types.js";

// Merge entre branches sem tocar na sua pasta até o fim:
// 1. `previewMerge` calcula o resultado com `git merge-tree` (nada é escrito) e diz quais arquivos vão conflitar;
// 2. `startMerge` faz o merge numa cópia de trabalho temporária (worktree destacado na branch de destino);
// 3. os conflitos são resolvidos lá (por você, bloco a bloco, ou por um agente);
// 4. `finishMerge` grava o commit de merge e avança a branch de destino (fast-forward, ou só a referência se ela não
//    estiver aberta em nenhuma pasta). Antes, guarda a ponta antiga em `refs/malha/backup/…` para `undoMerge`.

export interface MergePreview {
  clean: boolean;
  conflicts: string[];
  /** Arquivos que o merge muda na branch de destino. */
  files: string[];
}

export interface MergeSession {
  id: string;
  repo: string;
  /** A cópia de trabalho temporária onde o merge acontece. */
  path: string;
  target: string;
  source: string;
  /** Ponta da branch de destino quando o merge começou: só avança se ela não tiver mudado. */
  targetSha: string;
}

async function identity(cwd: string): Promise<string[]> {
  const [n, e] = await Promise.all([git(cwd, ["config", "user.name"]), git(cwd, ["config", "user.email"])]);
  return n.stdout.trim() && e.stdout.trim() ? [] : ["-c", "user.name=Malha", "-c", "user.email=malha@localhost"];
}
const AUTO = ["-c", "commit.gpgsign=false"];

/** O que o merge de `source` em `target` faria, sem escrever nada na pasta. */
export async function previewMerge(repo: string, target: string, source: string): Promise<MergePreview> {
  const r = await git(repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", target, source]);
  if (r.code !== 0 && r.code !== 1) throw new Error(`o git não conseguiu simular o merge: ${(r.stderr || r.stdout).trim()}`);
  const [tree = "", ...rest] = r.stdout.split("\n").map((l) => l.trim());
  const conflicts = r.code === 1 ? rest.filter(Boolean) : [];
  const files = (await git(repo, ["diff", "--name-only", target, tree])).stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  return { clean: r.code === 0, conflicts: [...new Set(conflicts)], files };
}

/** Lê os marcadores de conflito (estilo diff3: minha | base | deles). */
export function parseConflicts(text: string): MergeSegment[] {
  const lines = text.split("\n");
  const out: MergeSegment[] = [];
  let mode: "text" | "ours" | "base" | "theirs" = "text";
  let block = { ours: [] as string[], base: [] as string[], theirs: [] as string[] };
  let plain: string[] = [];
  const flush = () => {
    if (plain.length) out.push({ kind: "text", lines: plain });
    plain = [];
  };
  for (const raw of lines) {
    const l = raw.replace(/\r$/, "");
    if (mode === "text" && l.startsWith("<<<<<<< ")) {
      flush();
      mode = "ours";
      block = { ours: [], base: [], theirs: [] };
    } else if (mode === "ours" && l.startsWith("||||||| ")) mode = "base";
    else if ((mode === "ours" || mode === "base") && l === "=======") mode = "theirs";
    else if (mode === "theirs" && l.startsWith(">>>>>>> ")) {
      out.push({ kind: "conflict", ...block });
      mode = "text";
    } else if (mode === "text") plain.push(raw);
    else block[mode].push(raw);
  }
  // Marcador sem fim: devolve como texto (não deveria acontecer)
  if (mode !== "text") plain.push(...block.ours, ...block.base, ...block.theirs);
  flush();
  return out;
}

const hasMarkers = (text: string) => /^<<<<<<< /m.test(text) && /^>>>>>>> /m.test(text);

/** Faz o merge numa cópia temporária. Sem conflitos, já fica pronto para `finishMerge`. */
export async function startMerge(opts: { repo: string; target: string; source: string; root: string; id: string }): Promise<MergeSession> {
  const targetSha = (await gitOrThrow(opts.repo, ["rev-parse", "--verify", `refs/heads/${opts.target}`])).trim();
  await gitOrThrow(opts.repo, ["rev-parse", "--verify", opts.source]);
  const path = join(resolve(opts.root), `merge-${opts.id.replace(/[^A-Za-z0-9_-]/g, "")}`);
  await gitOrThrow(opts.repo, ["worktree", "add", "--detach", path, targetSha]);
  const id = await identity(path);
  // --no-commit: o commit de merge só sai quando você concluir (com ou sem conflitos)
  await git(path, [...id, ...AUTO, "-c", "merge.conflictstyle=diff3", "merge", "--no-ff", "--no-commit", "--no-verify", opts.source]);
  return { id: opts.id, repo: opts.repo, path, target: opts.target, source: opts.source, targetSha };
}

/** Os arquivos ainda em conflito (ou resolvidos por um agente e esperando sua aprovação). */
export async function readConflicts(s: MergeSession): Promise<ConflictFile[]> {
  const unmerged = await git(s.path, ["ls-files", "-u", "-z"]);
  const stages = new Map<string, Set<number>>();
  for (const rec of unmerged.stdout.split("\0")) {
    const m = /^\d+ [0-9a-f]+ (\d)\t(.+)$/.exec(rec);
    if (!m) continue;
    const set = stages.get(m[2]!) ?? new Set<number>();
    set.add(Number(m[1]));
    stages.set(m[2]!, set);
  }
  const out: ConflictFile[] = [];
  for (const [path, st] of stages) {
    const full = join(s.path, path);
    const deletedIn = !st.has(2) ? "ours" : !st.has(3) ? "theirs" : undefined;
    let content = "";
    try {
      content = await readFile(full, "utf8");
    } catch {
      content = "";
    }
    const binary = content.includes("\0");
    out.push({ path, resolved: !binary && !deletedIn && !hasMarkers(content), segments: binary ? [] : parseConflicts(content), content: binary ? "" : content, ...(deletedIn ? { deletedIn } : {}), ...(binary ? { binary } : {}) });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** Resolve um arquivo: com o conteúdo final, ou ficando com uma das versões inteiras. */
export async function resolveConflict(s: MergeSession, path: string, choice: { content: string } | { take: "ours" | "theirs" }): Promise<void> {
  const full = join(s.path, path);
  // Com o separador no fim: "/repo-2/x" começa com "/repo", mas está fora dele.
  const root = resolve(s.path);
  if (!resolve(full).startsWith(root.endsWith(sep) ? root : root + sep)) throw new Error("caminho fora do merge");
  if ("content" in choice) {
    if (hasMarkers(choice.content)) throw new Error(`ainda há marcadores de conflito em ${path}`);
    await writeFile(full, choice.content);
    await gitOrThrow(s.path, ["add", "--", path]);
    return;
  }
  const r = await git(s.path, ["checkout", `--${choice.take}`, "--", path]);
  if (r.code === 0) await gitOrThrow(s.path, ["add", "--", path]);
  else await gitOrThrow(s.path, ["rm", "-q", "--", path]); // essa versão apagou o arquivo
}

/** Onde a branch está aberta (a pasta principal ou outro worktree), se estiver. */
async function checkedOutAt(repo: string, branch: string): Promise<string | null> {
  const list = (await gitOrThrow(repo, ["worktree", "list", "--porcelain"])).split("\n");
  let path: string | null = null;
  for (const l of list) {
    if (l.startsWith("worktree ")) path = l.slice("worktree ".length).trim();
    else if (l.trim() === `branch refs/heads/${branch}` && path) return path;
  }
  return null;
}

export interface MergeDone {
  commit: string;
  /** A ponta antiga da branch, para desfazer. */
  backupRef: string;
}

/** Grava o commit de merge e leva a branch de destino até ele. Recusa se faltar resolver algo. */
export async function finishMerge(s: MergeSession, message: string): Promise<MergeDone> {
  const left = await readConflicts(s);
  if (left.length) throw new Error(`falta resolver ${left.length} arquivo(s): ${left.map((f) => f.path).join(", ")}`);
  const id = await identity(s.path);
  await gitOrThrow(s.path, [...id, ...AUTO, "commit", "--no-verify", "-m", message]);
  const commit = (await gitOrThrow(s.path, ["rev-parse", "HEAD"])).trim();
  const backupRef = `refs/malha/backup/${s.target.replace(/[^A-Za-z0-9._/-]/g, "-")}-${Date.now()}`;
  await gitOrThrow(s.repo, ["update-ref", backupRef, s.targetSha]);
  const open = await checkedOutAt(s.repo, s.target);
  if (open && resolve(open) !== resolve(s.path)) {
    // A branch está aberta numa pasta: avança por fast-forward (o git recusa se houver mudanças locais no caminho)
    const ff = await git(open, ["merge", "--ff-only", commit]);
    if (ff.code !== 0) throw new Error(`não deu para avançar "${s.target}" na sua pasta: ${(ff.stderr || ff.stdout).trim()}. O merge está pronto no commit ${commit.slice(0, 7)}.`);
  } else {
    const r = await git(s.repo, ["update-ref", `refs/heads/${s.target}`, commit, s.targetSha]);
    if (r.code !== 0) throw new Error(`a branch "${s.target}" mudou enquanto você resolvia; comece o merge de novo`);
  }
  await abortMerge(s);
  return { commit, backupRef };
}

/** Joga fora a cópia temporária do merge (nada muda nas suas branches). */
export async function abortMerge(s: MergeSession): Promise<void> {
  // Antes de apagar a cópia: as ligações de dependências (node_modules, .venv) apontam para as pastas do
  // repositório original, e apagar a pasta seguindo a ligação levaria junto as dependências de verdade.
  unlinkDeps(s.path);
  await git(s.path, ["merge", "--abort"]);
  await git(s.repo, ["worktree", "remove", "--force", s.path]);
  await git(s.repo, ["worktree", "prune"]);
  await rm(s.path, { recursive: true, force: true }).catch(() => undefined);
}

/** Volta a branch para antes do merge, se ela ainda estiver no commit do merge. */
export async function undoMerge(repo: string, target: string, done: MergeDone): Promise<void> {
  const tip = (await gitOrThrow(repo, ["rev-parse", `refs/heads/${target}`])).trim();
  if (tip !== done.commit) throw new Error(`a branch "${target}" já tem commits depois do merge; desfaça pelo git`);
  const before = (await gitOrThrow(repo, ["rev-parse", done.backupRef])).trim();
  const open = await checkedOutAt(repo, target);
  if (open) {
    const r = await git(open, ["reset", "--keep", before]);
    if (r.code !== 0) throw new Error(`não deu para desfazer na sua pasta: ${(r.stderr || r.stdout).trim()}`);
  } else await gitOrThrow(repo, ["update-ref", `refs/heads/${target}`, before, done.commit]);
}
