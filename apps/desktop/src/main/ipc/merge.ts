import { randomUUID } from "node:crypto";
import { ipcMain } from "electron";
import { discardRunWorktree, commitAll, abortMerge, finishMerge, previewMerge, readConflicts, resolveConflict, startMerge, undoMerge, type MergeDone, type MergeSession, git as runGit } from "@malha/engine";
import { parseGraph } from "@malha/graph-schema";
import { IPC, type MergeState } from "../../shared/api";
import { actives, assertCapacity, audit, samePlace, trusted, worktreeRoot } from "./context";
import { makeRunner } from "./runners";
import { launch } from "./runs";
import { recordWorkspaceEvent, resolveWorkspace } from "./workspace";
import { branchArg, repoOf } from "./review";

// Merge com resolução de conflitos (à mão ou por um agente).

/** Concluir ou abortar um merge apaga a cópia dele: nunca com um agente (ex.: o que resolve conflitos) mexendo nela. */
export function assertMergeIdle(s: { repo: string; path: string }): void {
  for (const r of actives.values()) {
    if (samePlace(r.cwd, s.repo) || samePlace(r.cwd, s.path)) throw new Error(`"${r.name}" está trabalhando neste merge agora: espere terminar ou pare a execução`);
  }
}

// ── Merge com resolução de conflitos ──
const merges = new Map<string, { s: MergeSession; runId?: string; files: string[] }>();

const undos = new Map<string, { repo: string; target: string; done: MergeDone }>();

const mergeOf = (id: unknown) => {
  const m = typeof id === "string" ? merges.get(id) : undefined;
  if (!m) throw new Error("este merge não está mais aberto");
  return m;
};

const mergeState = async (id: string): Promise<MergeState> => {
  const m = mergeOf(id);
  return { id, target: m.s.target, source: m.s.source, ...(m.runId ? { runId: m.runId } : {}), conflicts: await readConflicts(m.s), files: m.files };
};

export function registerMerge(): void {
  ipcMain.handle(IPC.mergePreview, async (event, dir: unknown, target: unknown, source: unknown) => {
    trusted(event);
    const repo = await repoOf(dir);
    return previewMerge(repo, await branchArg(repo, target), await branchArg(repo, source));
  });

  ipcMain.handle(IPC.mergeStart, async (event, args: { repo?: unknown; target?: unknown; source?: unknown; runId?: unknown }): Promise<MergeState> => {
    trusted(event);
    let repo: string, target: string, source: string;
    let runId: string | undefined;
    if (typeof args?.runId === "string") {
      // Integrar uma run com conflito: a branch dela entra na branch atual do repositório
      const { info } = resolveWorkspace(args.runId);
      await commitAll(info.path, "malha: trabalho pendente da run").catch(() => undefined);
      repo = info.repo;
      target = (await runGit(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
      if (!target || target === "HEAD") throw new Error("o repositório está sem branch (HEAD destacado): escolha uma branch antes de integrar");
      source = info.branch;
      runId = args.runId;
    } else {
      repo = await repoOf(args?.repo);
      target = await branchArg(repo, args?.target);
      source = await branchArg(repo, args?.source);
      if (target === source) throw new Error("escolha duas branches diferentes");
    }
    const preview = await previewMerge(repo, target, source);
    const id = randomUUID();
    const s = await startMerge({ repo, target, source, root: worktreeRoot(), id });
    merges.set(id, { s, files: preview.files, ...(runId ? { runId } : {}) });
    return mergeState(id);
  });

  ipcMain.handle(IPC.mergeState, (event, id: unknown) => (trusted(event), mergeState(mergeOf(id).s.id)));

  ipcMain.handle(IPC.mergeResolve, async (event, id: unknown, path: unknown, choice: { content?: unknown; take?: unknown }) => {
    trusted(event);
    const m = mergeOf(id);
    if (typeof path !== "string") throw new Error("arquivo inválido");
    const take = choice?.take === "ours" || choice?.take === "theirs" ? choice.take : null;
    const c: { content: string } | { take: "ours" | "theirs" } | null = typeof choice?.content === "string" ? { content: choice.content } : take ? { take } : null;
    if (!c) throw new Error("escolha inválida");
    await resolveConflict(m.s, path, c);
    return mergeState(m.s.id);
  });

  ipcMain.handle(IPC.mergeAgent, async (event, id: unknown): Promise<{ runId: string }> => {
    const win = trusted(event);
    assertCapacity();
    const m = mergeOf(id);
    const files = (await readConflicts(m.s)).filter((f) => !f.resolved && !f.binary && !f.deletedIn).map((f) => f.path);
    if (!files.length) throw new Error("não há conflitos de texto para o agente resolver");
    const graph = parseGraph({
      version: 1,
      id: "resolver-conflitos",
      name: "Resolver conflitos",
      entry: "resolver",
      nodes: [
        {
          id: "resolver",
          type: "agent",
          label: "Resolvedor de conflitos",
          role: "engenheiro que resolve conflitos de merge",
          systemPrompt:
            "Você resolve conflitos de merge do git. Em cada arquivo, os blocos entre <<<<<<< e >>>>>>> têm a versão da branch de destino, a base (depois de |||||||) e a versão da outra branch (depois de =======). Junte as duas intenções quando der; se forem incompatíveis, fique com a que preserva o comportamento das duas e explique. Tire todos os marcadores. Não mexa em mais nada e não faça commit.",
          allowedTools: ["Read", "Edit", "Write", "Glob", "Grep"],
          permissionMode: "acceptEdits",
        },
      ],
      edges: [],
    });
    const runner = makeRunner(graph, undefined);
    const task = `Resolva os conflitos do merge de "${m.s.source}" em "${m.s.target}" nestes arquivos:\n${files.map((f) => `- ${f}`).join("\n")}`;
    const runId = randomUUID();
    // Na cópia do merge, sem commits: quem aprova e conclui é você
    launch(win, { runner, graph, task, cwd: m.s.path, runId });
    return { runId };
  });

  ipcMain.handle(IPC.mergeFinish, async (event, id: unknown) => {
    trusted(event);
    const m = mergeOf(id);
    assertMergeIdle(m.s);
    // Confere a run antes do commit: depois dele, um erro deixaria o merge feito sem o "desfazer"
    const ws = m.runId ? resolveWorkspace(m.runId) : undefined;
    const done = await finishMerge(m.s, `Merge ${m.s.source} em ${m.s.target}`);
    merges.delete(m.s.id);
    // Integrar uma run com conflito já aparece como "integrado" pelos eventos dela
    if (!m.runId) audit({ kind: "merge", repo: m.s.repo, source: m.s.source, target: m.s.target, commit: done.commit });
    const undoId = randomUUID();
    undos.set(undoId, { repo: m.s.repo, target: m.s.target, done });
    if (m.runId && ws) {
      // Era o integrar de uma run: a pasta e a branch temporárias dela não servem mais
      await discardRunWorktree(ws.info, ws.leftovers).catch(() => undefined);
      try {
        recordWorkspaceEvent(m.runId, ws.events, { type: "workspace.integrated", branch: ws.info.branch, into: m.s.target, commit: done.commit });
      } catch (err) {
        console.error("[malha] merge feito, mas não registrado no histórico:", err);
      }
    }
    return { commit: done.commit, undoId, message: `"${m.s.source}" entrou em "${m.s.target}" (commit ${done.commit.slice(0, 7)}).` };
  });

  ipcMain.handle(IPC.mergeAbort, async (event, id: unknown) => {
    trusted(event);
    const m = typeof id === "string" ? merges.get(id) : undefined;
    if (!m) return;
    assertMergeIdle(m.s);
    await abortMerge(m.s);
    merges.delete(m.s.id);
  });

  ipcMain.handle(IPC.mergeUndo, async (event, undoId: unknown) => {
    trusted(event);
    const u = typeof undoId === "string" ? undos.get(undoId) : undefined;
    if (!u) throw new Error("não há merge para desfazer");
    await undoMerge(u.repo, u.target, u.done);
    undos.delete(undoId as string);
    audit({ kind: "merge.undone", repo: u.repo, target: u.target });
    return { message: `"${u.target}" voltou para antes do merge.` };
  });

}
