import { randomUUID } from "node:crypto";
import { ipcMain } from "electron";
import { commitAll, createRunWorktree, discardRunWorktree, findExecutable, integrateRunWorktree, repoRoot } from "@malha/engine";
import { IPC, type CliAgentInfo, type PtyCreateArgs, type PtyInfo, type PtyIntegrateResult } from "../../shared/api";
import { PtyManager, type PtyEvents } from "../pty";
import { agentDef, CLI_AGENTS, ptyEnv, shellPath, spawnArgs } from "../ptyCore";
import { audit, exclusive, mainWindowOf, trusted, worktreeRoot } from "./context";
import { projectOrThrow } from "./projects";

// Os terminais da sessão: o seu shell e os agentes de linha de comando, na pasta do projeto ou numa cópia própria.

const send = (channel: string, payload: unknown) => {
  const win = mainWindowOf();
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

/** Quem mais quer saber quando um agente do terminal para (a bandeja avisa, com a janela fechada). */
export const ptyHooks: { idle: PtyEvents["idle"] | null } = { idle: null };

export const ptys = new PtyManager({
  data: (e) => send(IPC.ptyData, e),
  state: (p) => send(IPC.ptyState, p),
  removed: (id) => send(IPC.ptyRemoved, id),
  idle: (p) => ptyHooks.idle?.(p),
});

export const stopAllPtys = () => ptys.stopAll();

const idOf = (v: unknown): string => {
  if (typeof v !== "string" || !ptys.get(v)) throw new Error("terminal não encontrado");
  return v;
};
const size = (v: unknown, min: number, max: number, dflt: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : dflt);

export function registerPty(): void {
  ipcMain.handle(IPC.ptyAgents, (event): CliAgentInfo[] => {
    trusted(event);
    return CLI_AGENTS.map((a) => ({ id: a.id, name: a.name, found: findExecutable(a.bin) !== null }));
  });

  ipcMain.handle(IPC.ptyList, (event, projectId: unknown): PtyInfo[] => {
    trusted(event);
    return ptys.list(projectOrThrow(projectId).id);
  });

  ipcMain.handle(IPC.ptyCreate, async (event, raw: unknown): Promise<PtyInfo> => {
    trusted(event);
    const args = (raw && typeof raw === "object" ? raw : {}) as Partial<PtyCreateArgs>;
    const project = projectOrThrow(args.projectId);
    const agent = args.agent == null ? null : agentDef(args.agent);
    if (args.agent != null && !agent) throw new Error("agente desconhecido");
    const exe = agent ? findExecutable(agent.bin) : null;
    if (agent && !exe) throw new Error(`não achei o ${agent.name} ("${agent.bin}") no PATH: instale e abra o Malha de novo`);
    // Cada agente na sua cópia (worktree, branch malha/<agente>-…): não esbarra no seu trabalho nem no de outro agente.
    let workspace = null;
    if (agent && args.worktree === true) {
      if (!(await repoRoot(project.repo))) throw new Error("a pasta do projeto não é um repositório git: sem cópia própria");
      workspace = await createRunWorktree({ cwd: project.repo, root: worktreeRoot(), runId: randomUUID(), prefix: agent.id });
    }
    const info = ptys.spawn({
      projectId: project.id,
      title: agent?.name ?? "PowerShell",
      agent: agent?.id ?? null,
      file: shellPath(findExecutable),
      args: spawnArgs(exe),
      cwd: workspace?.path ?? project.repo,
      env: ptyEnv(),
      cols: size(args.cols, 20, 500, 100),
      rows: size(args.rows, 5, 200, 30),
      workspace,
    });
    audit({ kind: "terminal", repo: project.repo, command: agent ? `${agent.name}${workspace ? ` (cópia ${workspace.branch})` : ""}` : "terminal" });
    return info;
  });

  ipcMain.handle(IPC.ptyAttach, (event, id: unknown): string => {
    trusted(event);
    return ptys.attach(idOf(id));
  });

  ipcMain.handle(IPC.ptyWrite, (event, id: unknown, data: unknown): void => {
    trusted(event);
    if (typeof data !== "string" || data.length > 1_000_000) return;
    ptys.write(idOf(id), data);
  });

  ipcMain.handle(IPC.ptyResize, (event, id: unknown, cols: unknown, rows: unknown): void => {
    trusted(event);
    ptys.resize(idOf(id), size(cols, 20, 500, 100), size(rows, 5, 200, 30));
  });

  ipcMain.handle(IPC.ptyClose, (event, id: unknown): void => {
    trusted(event);
    const pid = idOf(id);
    // Com cópia própria, o terminal fica (parado) até você levar o trabalho para o projeto ou descartar a cópia.
    if (ptys.workspaceOf(pid)) ptys.kill(pid);
    else ptys.close(pid);
  });

  /** Leva o que o agente fez na cópia para a branch atual do projeto (merge) e apaga a cópia. */
  ipcMain.handle(IPC.ptyIntegrate, async (event, id: unknown): Promise<PtyIntegrateResult> => {
    trusted(event);
    const pid = idOf(id);
    return exclusive(`pty:${pid}`, async () => {
      const info = ptys.get(pid)!;
      const ws = ptys.workspaceOf(pid);
      if (!ws) throw new Error("este terminal trabalha direto na pasta do projeto");
      if (info.running) throw new Error("feche o agente antes (digite exit ou use Parar)");
      await commitAll(ws.path, `${info.title}: trabalho no terminal`);
      const r = await integrateRunWorktree(ws);
      if (!r.ok) return { ok: false, message: r.message };
      await discardRunWorktree(ws).catch(() => undefined);
      audit({ kind: "chat.integrated", repo: ws.repo, title: info.title, branch: ws.branch, into: r.into });
      ptys.close(pid);
      return { ok: true, into: r.into };
    });
  });

  ipcMain.handle(IPC.ptyDiscard, async (event, id: unknown): Promise<void> => {
    trusted(event);
    const pid = idOf(id);
    return exclusive(`pty:${pid}`, async () => {
      const info = ptys.get(pid)!;
      const ws = ptys.workspaceOf(pid);
      ptys.close(pid);
      if (!ws) return;
      // O Windows segura a pasta enquanto o processo do agente termina de sair.
      if (info.running) await new Promise((r) => setTimeout(r, 800));
      await discardRunWorktree(ws);
      audit({ kind: "chat.discarded", repo: ws.repo, title: info.title, branch: ws.branch });
    });
  });
}
