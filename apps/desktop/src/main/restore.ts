import { rm } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { git, gitWorkspace } from "@malha/engine";
import type { NodeChanges } from "@malha/engine/types";
import type { RequestChanges, UndoResult } from "../shared/api";

// Ponto de restauração de cada pedido: a foto da pasta antes e depois dele, guardada no próprio git (commits
// soltos apontados por refs/malha/…, sem mexer no HEAD, no índice nem nas suas branches). "Desfazer este pedido"
// volta só os arquivos que o pedido mudou e que ninguém mexeu depois; os outros ficam como estão e são avisados.

const RUN_ID = /^[A-Za-z0-9-]{8,64}$/;
const refOf = (kind: "restore" | "after" | "undone", runId: string) => {
  if (!RUN_ID.test(runId)) throw new Error("pedido inválido");
  return `refs/malha/${kind}/${runId}`;
};

// Quem "assina" as fotos: nada de identidade do usuário, hooks ou assinatura (commit-tree não roda hooks).
const IDENTITY = { GIT_AUTHOR_NAME: "Malha", GIT_AUTHOR_EMAIL: "malha@localhost", GIT_COMMITTER_NAME: "Malha", GIT_COMMITTER_EMAIL: "malha@localhost" };

/** Grava a foto atual da pasta numa ref. Fora de um repositório git, não faz nada (devolve false). */
async function photo(cwd: string, ref: string, message: string): Promise<boolean> {
  const tree = await gitWorkspace(cwd).snapshot();
  if (!tree) return false;
  const commit = await git(cwd, ["commit-tree", "--no-gpg-sign", tree, "-m", message], IDENTITY);
  if (commit.code !== 0) return false;
  return (await git(cwd, ["update-ref", ref, commit.stdout.trim()])).code === 0;
}

const commitOf = async (cwd: string, ref: string) => {
  const r = await git(cwd, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]).catch(() => null);
  return r && r.code === 0 ? r.stdout.trim() : null;
};

const nul = (s: string) => s.split("\0").filter(Boolean);

export const markBefore = (cwd: string, runId: string) => photo(cwd, refOf("restore", runId), `malha: antes do pedido ${runId}`);
export const markAfter = (cwd: string, runId: string) => photo(cwd, refOf("after", runId), `malha: depois do pedido ${runId}`);

/** O ponto de restauração de antes de um pedido (null se ele não tem). */
export const restorePointOf = (cwd: string, runId: string) => commitOf(cwd, refOf("restore", runId));

/** Tudo o que mudou na pasta desde um commit (inclusive o que ainda não tem commit). */
export async function changesSince(cwd: string, base: string): Promise<NodeChanges | null> {
  const now = await gitWorkspace(cwd).snapshot();
  if (!now) return null;
  return gitWorkspace(cwd).diff(`${base}^{tree}`, now);
}

/** O que um pedido mudou, pelas fotos de antes e depois. null se ele não tem ponto de restauração. */
export async function requestChanges(cwd: string, runId: string): Promise<RequestChanges | null> {
  const [before, after, undone] = await Promise.all([commitOf(cwd, refOf("restore", runId)), commitOf(cwd, refOf("after", runId)), commitOf(cwd, refOf("undone", runId))]);
  if (!before || !after) return null;
  const changes = await gitWorkspace(cwd).diff(`${before}^{tree}`, `${after}^{tree}`);
  return { changes, canUndo: !!changes && !undone, undone: !!undone };
}

/** Volta a pasta ao que era antes do pedido, só nos arquivos que ele mudou e que não mudaram depois dele. */
export async function undoRequest(cwd: string, runId: string): Promise<UndoResult> {
  const [before, after] = await Promise.all([commitOf(cwd, refOf("restore", runId)), commitOf(cwd, refOf("after", runId))]);
  if (!before || !after) throw new Error("este pedido não tem ponto de restauração");
  if (await commitOf(cwd, refOf("undone", runId))) throw new Error("este pedido já foi desfeito");
  const now = await gitWorkspace(cwd).snapshot();
  if (!now) throw new Error("não consegui ler o estado da pasta no git");

  const diff = ["-c", "core.quotepath=off", "diff", "--name-only", "-z", "--no-renames"];
  const touched = nul((await git(cwd, [...diff, before, after])).stdout);
  if (!touched.length) return { restored: [], kept: [] };
  // Mudou de novo depois do pedido (você ou outro pedido): não mexe.
  const since = new Set(nul((await git(cwd, ["--literal-pathspecs", ...diff, after, now, "--", ...touched])).stdout));
  const kept = touched.filter((p) => since.has(p));
  const back = touched.filter((p) => !since.has(p));
  const existed = new Set(back.length ? nul((await git(cwd, ["--literal-pathspecs", "ls-tree", "-r", "-z", "--name-only", before, "--", ...back])).stdout) : []);

  const root = resolve(cwd);
  const restored: string[] = [];
  const toRestore = back.filter((p) => existed.has(p));
  // Em lotes: a linha de comando do Windows tem limite.
  for (let i = 0; i < toRestore.length; i += 100) {
    const chunk = toRestore.slice(i, i + 100);
    const r = await git(cwd, ["--literal-pathspecs", "restore", `--source=${before}`, "--worktree", "--", ...chunk]);
    if (r.code !== 0) throw new Error(`não consegui restaurar: ${r.stderr.trim() || "erro do git"}`);
    restored.push(...chunk);
  }
  // Criados pelo pedido: apagados (só dentro da pasta).
  for (const p of back.filter((x) => !existed.has(x))) {
    const full = resolve(root, p);
    if (!full.startsWith(root + sep)) continue;
    await rm(full, { force: true });
    restored.push(p);
  }
  await git(cwd, ["update-ref", refOf("undone", runId), after]);
  return { restored, kept };
}
