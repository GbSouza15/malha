import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { ipcMain } from "electron";
import { abortMerge, discardRunWorktree, finishMerge, git, linkDeps, readConflicts, resolveConflict, startMerge, type MergeSession } from "@malha/engine";
import { IPC, type ConversationMerge, type MergeFinishResult } from "../../shared/api";
import { projectChecks, runReceiptChecks } from "../receipt";
import { reviewTargetOf } from "../reviews";
import { audit, exclusive, getStore, trusted, worktreeRoot } from "./context";
import { conversationOf, conversationWorkspace } from "./chat";

// Juntar uma sessão que bateu com a sua branch: o merge acontece numa cópia temporária (worktree destacado na sua
// branch). Você resolve bloco a bloco; ao concluir, o Malha confere tipos e testes na cópia e só então grava o commit
// de merge e avança a sua branch. Desistir joga a cópia fora: a sua branch e a sessão ficam como estavam.

const sessions = new Map<string, MergeSession>();

/** A sessão foi juntada ou descartada por outro caminho: joga fora a cópia do merge que tinha ficado aberta. */
export async function dropMerge(convId: string): Promise<void> {
  const s = sessions.get(convId);
  if (!s) return;
  sessions.delete(convId);
  await abortMerge(s).catch(() => undefined);
}

/** Na abertura do app: cópias de merge que sobraram de uma vez em que ele fechou no meio de uma resolução. */
async function pruneLeftoverMerges(): Promise<void> {
  const root = worktreeRoot();
  const names = await readdir(root).catch(() => [] as string[]);
  for (const name of names.filter((n) => /^merge-[A-Za-z0-9_-]+$/.test(n))) {
    const path = join(root, name);
    const r = await git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (r.code !== 0) continue;
    const common = resolve(r.stdout.trim());
    const repo = basename(common) === ".git" ? dirname(common) : common;
    await abortMerge({ id: name.slice(6), repo, path, target: "", source: "", targetSha: "" }).catch(() => undefined);
  }
}

async function view(s: MergeSession): Promise<ConversationMerge> {
  return { target: s.target, source: s.source, files: await readConflicts(s) };
}

function sessionOf(id: unknown): MergeSession {
  const s = typeof id === "string" ? sessions.get(id) : undefined;
  if (!s) throw new Error("não há conflitos abertos para esta sessão: junte de novo");
  return s;
}

/** O caminho de um arquivo em conflito: relativo, sem sair da pasta. */
function relPath(p: unknown): string {
  if (typeof p !== "string" || !p || p.length > 1000 || p.includes("\0") || /^([a-zA-Z]:|[\\/])/.test(p) || p.split(/[\\/]/).includes("..")) throw new Error("caminho inválido");
  return p;
}

export function registerConflicts(): void {
  void pruneLeftoverMerges();
  ipcMain.handle(IPC.conflictsStart, async (event, id: unknown): Promise<ConversationMerge> => {
    trusted(event);
    return exclusive(`chat:${String(id)}`, async () => {
      const { conv, info } = conversationWorkspace(id);
      if (reviewTargetOf(conv)) throw new Error("uma sessão de revisão não é juntada");
      const old = sessions.get(conv.id);
      if (old) return view(old);
      const head = await git(info.repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
      const target = head.stdout.trim();
      if (head.code !== 0 || !target) throw new Error("a sua pasta não está numa branch (HEAD destacado): troque para uma branch e tente de novo");
      // Sobrou uma cópia de uma resolução anterior (o app fechou no meio): começa do zero.
      const path = join(worktreeRoot(), `merge-${conv.id.replace(/[^A-Za-z0-9_-]/g, "")}`);
      if (existsSync(path)) await abortMerge({ id: conv.id, repo: info.repo, path, target, source: info.branch, targetSha: "" }).catch(() => undefined);
      const s = await startMerge({ repo: info.repo, target, source: info.branch, root: worktreeRoot(), id: conv.id });
      sessions.set(conv.id, s);
      return view(s);
    });
  });

  ipcMain.handle(IPC.conflictsGet, async (event, id: unknown): Promise<ConversationMerge | null> => {
    trusted(event);
    const s = typeof id === "string" ? sessions.get(id) : undefined;
    return s ? view(s) : null;
  });

  ipcMain.handle(IPC.conflictsResolve, async (event, id: unknown, path: unknown, choice: unknown): Promise<ConversationMerge> => {
    trusted(event);
    const s = sessionOf(id);
    const c = choice as Record<string, unknown> | null;
    const ch =
      c && typeof c["content"] === "string" && c["content"].length <= 20_000_000
        ? { content: c["content"] }
        : c && (c["take"] === "ours" || c["take"] === "theirs")
          ? { take: c["take"] as "ours" | "theirs" }
          : null;
    if (!ch) throw new Error("escolha inválida");
    // Só os arquivos que o git marcou em conflito: o resto da cópia não se escreve por aqui.
    const rel = relPath(path);
    if (!(await readConflicts(s)).some((f) => f.path === rel)) throw new Error("este arquivo não está em conflito");
    await resolveConflict(s, rel, ch);
    return view(s);
  });

  ipcMain.handle(IPC.conflictsFinish, async (event, id: unknown, force: unknown): Promise<MergeFinishResult> => {
    trusted(event);
    const s = sessionOf(id);
    return exclusive(`chat:${String(id)}`, async () => {
      const { conv, info } = conversationWorkspace(id);
      const left = (await readConflicts(s)).filter((f) => !f.resolved || f.deletedIn || f.binary);
      if (left.length) return { ok: false, message: `falta resolver ${left.length} arquivo(s): ${left.map((f) => f.path).join(", ")}` };
      if (force !== true) {
        // Confere a junção antes de gravar: tipos e testes, com as dependências da sua pasta.
        const kinds = projectChecks(s.path)
          .map((k) => k.kind)
          .filter((k) => k === "types" || k === "tests");
        if (kinds.length) {
          await linkDeps(s.repo, s.path).catch(() => undefined);
          const checks = await runReceiptChecks(s.path, kinds, {}, new AbortController().signal);
          if (checks.some((c) => c.ok === false)) return { ok: false, checks, message: "a junção não passou nas conferências: nada foi gravado na sua branch" };
        }
      }
      const done = await finishMerge(s, `Malha: integra ${info.branch}`);
      sessions.delete(conv.id);
      await discardRunWorktree(info).catch(() => undefined);
      getStore().updateConversation(conv.id, { state: "integrated" });
      audit({ kind: "chat.integrated", repo: conv.cwd, title: conv.title, branch: info.branch, into: s.target });
      return { ok: true, message: `Juntado em "${s.target}" (commit ${done.commit.slice(0, 7)}). A cópia da sessão foi removida.` };
    });
  });

  ipcMain.handle(IPC.conflictsAbort, async (event, id: unknown): Promise<void> => {
    trusted(event);
    const conv = conversationOf(id);
    const s = sessions.get(conv.id);
    if (!s) return;
    sessions.delete(conv.id);
    await abortMerge(s);
  });
}
