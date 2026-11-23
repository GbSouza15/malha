import { ipcMain, shell } from "electron";
import { discardRunWorktree, integrateRunWorktree, workspaceOfRun, type BranchWorkspace, type RunEvent, type WorkspaceInfo } from "@malha/engine";
import { IPC, type WorkspaceActionResult } from "../../shared/api";
import { actives, exclusive, getStore, samePlace, trusted, worktreeRoot } from "./context";

// Worktree de uma execução: integrar, descartar, abrir a pasta.

/** O worktree de uma run, se for seguro mexer nele (regras em `workspaceOfRun`) e nenhuma execução o estiver usando. */
export function resolveWorkspace(runId: unknown): { info: WorkspaceInfo; events: RunEvent[]; leftovers: BranchWorkspace[] } {
  if (typeof runId !== "string") throw new Error("runId inválido");
  if (actives.has(runId)) throw new Error("a execução ainda está em andamento");
  const events = getStore().getEvents(runId);
  const found = workspaceOfRun(events, worktreeRoot());
  // Um pedido de ajuste da revisão roda dentro deste worktree: enquanto ele roda, ninguém mexe nele
  for (const r of actives.values()) if (samePlace(r.cwd, found.info.path)) throw new Error(`"${r.name}" está trabalhando neste worktree agora: espere terminar`);
  return { events, ...found };
}

export function recordWorkspaceEvent(runId: string, events: RunEvent[], body: { type: "workspace.integrated"; branch: string; into: string; commit?: string } | { type: "workspace.discarded"; branch: string }) {
  const seq = (events.at(-1)?.seq ?? 0) + 1;
  getStore().emit({ ...body, runId, seq, ts: new Date().toISOString() } as RunEvent);
}

export function registerWorkspace(): void {
  ipcMain.handle(IPC.workspaceIntegrate, async (event, runId: string): Promise<WorkspaceActionResult> => {
    trusted(event);
    return exclusive(`run:${String(runId)}`, async () => {
      const { info, events, leftovers } = resolveWorkspace(runId);
      const res = await integrateRunWorktree(info);
      if (!res.ok) {
        return {
          ok: false,
          message: res.conflicts.length
            ? `conflito em ${res.conflicts.length} arquivo(s): ${res.conflicts.join(", ")}. Nada mudou na sua branch; abra o merge para resolver.`
            : `não foi possível integrar: ${res.message}. O worktree continua intacto; resolva e tente de novo.`,
          ...(res.conflicts.length ? { conflicts: res.conflicts } : {}),
        };
      }
      // Integrado: a pasta e a branch temporárias não servem mais.
      await discardRunWorktree(info, leftovers).catch(() => undefined);
      recordWorkspaceEvent(runId, events, { type: "workspace.integrated", branch: info.branch, into: res.into, commit: res.commit });
      return { ok: true, message: `Integrado em "${res.into}" (commit ${res.commit.slice(0, 7)}). O worktree temporário foi removido.` };
    });
  });

  ipcMain.handle(IPC.workspaceDiscard, async (event, runId: string): Promise<WorkspaceActionResult> => {
    trusted(event);
    return exclusive(`run:${String(runId)}`, async () => {
      const { info, events, leftovers } = resolveWorkspace(runId);
      await discardRunWorktree(info, leftovers);
      recordWorkspaceEvent(runId, events, { type: "workspace.discarded", branch: info.branch });
      return { ok: true, message: `Worktree e branch "${info.branch}" removidos.` };
    });
  });

  ipcMain.handle(IPC.workspaceReveal, async (event, runId: string): Promise<void> => {
    trusted(event);
    const { info } = resolveWorkspace(runId);
    const err = await shell.openPath(info.path);
    if (err) throw new Error(err);
  });

}
