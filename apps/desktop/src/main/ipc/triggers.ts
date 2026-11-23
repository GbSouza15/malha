import { randomUUID } from "node:crypto";
import { BrowserWindow, ipcMain, Notification } from "electron";
import { createRunWorktree, type WorkspaceInfo } from "@malha/engine";
import type { Graph } from "@malha/graph-schema";
import { TriggerManager, type Automation } from "../triggers";
import { triggerProblem, type TriggerStatus } from "../../shared/triggers";
import { IPC } from "../../shared/api";
import { actives, assertDirectory, audit, enforcePlan, getStore, mainWindowOf, MAX_PARALLEL_RUNS, parseGraphArg, trusted, withAgents, worktreeRoot } from "./context";
import { makeRunner } from "./runners";
import { launch } from "./runs";

// Gatilhos: horário, arquivo ou webhook que disparam pipelines.

/** Os gatilhos ativados. Começam a contar quando o app abre e param quando ele fecha. */
let triggers: TriggerManager | null = null;

function makeTriggers(getWindow: () => BrowserWindow | null): TriggerManager {
  const sendAll = () => {
    const win = getWindow();
    if (win && !win.isDestroyed() && triggers) win.webContents.send(IPC.triggersChanged, triggers.statuses());
  };
  return new TriggerManager({
    load: () => getStore().listAutomations<Automation>(),
    save: (a) => getStore().saveAutomation(a),
    isBusy: () => actives.size >= MAX_PARALLEL_RUNS,
    changed: sendAll,
    start: async (a, task, onDone) => {
      const win = getWindow();
      if (!win || win.isDestroyed()) throw new Error("a janela do app está fechada");
      const node = a.graph.nodes.find((n) => n.id === a.nodeId);
      if (node?.type !== "trigger") throw new Error("o bloco de gatilho não existe mais neste pipeline");
      const graph: Graph = withAgents({ ...a.graph, entry: a.nodeId });
      enforcePlan(graph);
      await assertDirectory(node.cwd);
      const runner = makeRunner(graph);
      const runId = randomUUID();
      let cwd = node.cwd;
      let workspace: WorkspaceInfo | undefined;
      if (node.isolate) {
        workspace = await createRunWorktree({ cwd: node.cwd, root: worktreeRoot(), runId });
        cwd = workspace.path;
      }
      const name = node.label?.trim() || node.id;
      // Antes dos eventos, para a tela acompanhar desde o início (a ordem das mensagens é mantida).
      win.webContents.send(IPC.triggersFired, { name, runId });
      audit({ kind: "trigger", repo: node.cwd, runId, name });
      launch(win, {
        runner,
        graph,
        task,
        cwd,
        runId,
        workspace,
        onDone: (result) => {
          const status = result?.status ?? "failed";
          onDone(status, result?.message);
          if (!win.isFocused() && Notification.isSupported()) {
            new Notification({ title: `Gatilho "${name}"`, body: status === "completed" ? "Terminou." : status === "cancelled" ? "Foi cancelado." : `Falhou: ${result?.message ?? "veja o histórico"}` }).show();
          }
        },
      });
      return runId;
    },
  });
}

/** Depois que o app abre: os gatilhos ativados voltam a contar. */
export function startTriggers(getWindow: () => BrowserWindow | null): void {
  triggers ??= makeTriggers(getWindow);
  triggers.start();
}

export function stopTriggers(): void {
  triggers?.stop();
}

const triggerManager = () => (triggers ??= makeTriggers(mainWindowOf));

export function registerTriggers(): void {
  ipcMain.handle(IPC.triggersList, (event): TriggerStatus[] => (trusted(event), triggerManager().statuses()));

  ipcMain.handle(IPC.triggersActivate, async (event, graphArg: unknown, nodeId: unknown): Promise<TriggerStatus[]> => {
    trusted(event);
    const graph = parseGraphArg(graphArg);
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (node?.type !== "trigger") throw new Error("este bloco não é um gatilho");
    const problem = triggerProblem(node);
    if (problem) throw new Error(problem);
    await assertDirectory(node.cwd);
    enforcePlan(graph);
    makeRunner(withAgents(graph)); // falha já ao ativar (ex.: sem API key), e não às 3 da manhã
    await triggerManager().activate(graph, node.id);
    return triggerManager().statuses();
  });

  ipcMain.handle(IPC.triggersSetEnabled, async (event, id: unknown, enabled: unknown): Promise<TriggerStatus[]> => {
    trusted(event);
    if (typeof id !== "string") throw new Error("gatilho inválido");
    await triggerManager().setEnabled(id, enabled === true);
    return triggerManager().statuses();
  });

  ipcMain.handle(IPC.triggersRemove, async (event, id: unknown): Promise<TriggerStatus[]> => {
    trusted(event);
    if (typeof id !== "string") throw new Error("gatilho inválido");
    await triggerManager().remove(id);
    getStore().deleteAutomation(id);
    return triggerManager().statuses();
  });

  ipcMain.handle(IPC.triggersRunNow, (event, id: unknown) => {
    trusted(event);
    if (typeof id !== "string") throw new Error("gatilho inválido");
    triggerManager().runNow(id);
  });

}
