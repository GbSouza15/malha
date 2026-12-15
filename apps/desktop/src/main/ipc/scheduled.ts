import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, ipcMain } from "electron";
import { createRunWorktree, discardRunWorktree, git, type WorkspaceInfo } from "@malha/engine";
import { IPC, type Project, type ScheduledTask } from "../../shared/api";
import { checkScheduled, isDue, SCHEDULE_APPROVAL_DAYS, SCHEDULE_MAX_MINUTES } from "../../shared/schedule";
import { listPullRequests } from "../github";
import { actives, formatError, getStore, mainWindowOf, parseGraphArg, trusted, withAgents, worktreeRoot } from "./context";
import { makeRunner } from "./runners";
import { launch, respondGate } from "./runs";

// Tarefas agendadas: rodam sozinhas numa cópia do projeto (worktree), no horário, quando abre um PR ou quando a
// main muda. Ninguém acompanha: as etapas trabalham no Automático, e o que sai do computador (push, PR) espera você.

const MAX_TASKS = 50;
const TICK_MS = 30_000;
const PR_EVERY_TICKS = 10; // ~5 min: o GitHub não precisa ser consultado a cada meio minuto

let tasks: ScheduledTask[] | null = null;
const file = () => join(app.getPath("userData"), "agendadas.json");

function load(): ScheduledTask[] {
  if (tasks) return tasks;
  try {
    const raw = JSON.parse(readFileSync(file(), "utf8")) as unknown;
    tasks = Array.isArray(raw) ? (raw as ScheduledTask[]).filter((t) => t && typeof t.id === "string" && typeof t.name === "string") : [];
  } catch {
    tasks = [];
  }
  return tasks;
}

function persist(): void {
  const tmp = `${file()}.tmp`;
  writeFileSync(tmp, JSON.stringify(load(), null, 2));
  renameSync(tmp, file());
}

/** A lista com o estado de cada última execução (esperando você, rodando…). */
function snapshot(): ScheduledTask[] {
  return load().map((t) => {
    // Só "rodando" enquanto a execução não terminou: no fim, ela ainda está em `actives` por um instante.
    const r = t.lastRun?.status === "running" && actives.get(t.lastRun.runId);
    if (!t.lastRun || !r) return t;
    return { ...t, lastRun: { ...t.lastRun, status: r.gates.size ? "waiting" : "running" } };
  });
}

function broadcast(): void {
  const win = mainWindowOf();
  if (win && !win.isDestroyed()) win.webContents.send(IPC.scheduledChanged, snapshot());
}

function update(id: string, patch: Partial<ScheduledTask>): void {
  const list = load();
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return;
  list[i] = { ...list[i]!, ...patch };
  persist();
  broadcast();
}

/** Execuções agendadas em andamento: quando começaram, quanto esperaram pela aprovação e desde quando esperam. */
const watching = new Map<string, { taskId: string; startedAt: number; waited: number; gateSince: number | null; workspace: WorkspaceInfo }>();

async function start(task: ScheduledTask, reason: string): Promise<{ runId: string }> {
  if (task.lastRun && actives.has(task.lastRun.runId)) throw new Error("esta tarefa ainda está rodando");
  const project = getStore().getProject<Project>(task.projectId);
  if (!project) throw new Error("o projeto desta tarefa não está mais no Malha");
  const win = mainWindowOf();
  if (!win || win.isDestroyed()) throw new Error("o Malha precisa estar aberto (ou na bandeja)");
  const graph = withAgents(parseGraphArg(task.graph));
  const runner = makeRunner(graph);
  const runId = randomUUID();
  const startedAt = new Date().toISOString();
  let workspace: WorkspaceInfo;
  try {
    workspace = await createRunWorktree({ cwd: project.repo, root: worktreeRoot(), runId, prefix: "agendada" });
  } catch (err) {
    throw new Error(`não deu para criar a cópia do projeto (a tarefa agendada precisa de git): ${formatError(err)}`);
  }
  const text = [`Tarefa agendada: ${task.name}`, `Motivo: ${reason}`, `Projeto: ${project.name}`, "Você trabalha numa cópia do projeto; ninguém acompanha agora."].join("\n");
  try {
    launch(win, {
      runner,
      graph,
      task: text,
      cwd: workspace.path,
      runId,
      workspace,
      onDone: (result) => {
        watching.delete(runId);
        void tidy(workspace, result?.status ?? "failed");
        const why = result?.status === "failed" && result.message ? { why: result.message.slice(0, 400) } : {};
        update(task.id, { lastRun: { runId, at: startedAt, status: result?.status ?? "failed", ...why } });
      },
    });
  } catch (err) {
    await discardRunWorktree(workspace).catch(() => undefined);
    throw err;
  }
  watching.set(runId, { taskId: task.id, startedAt: Date.now(), waited: 0, gateSince: null, workspace });
  update(task.id, { lastRun: { runId, at: startedAt, status: "running" } });
  return { runId };
}

/** A cópia sai quando não serve para nada: falhou, foi descartada, ou terminou sem mudar nada. Com mudanças, fica. */
async function tidy(ws: WorkspaceInfo, status: string): Promise<void> {
  try {
    if (status === "completed") {
      const dirty = (await git(ws.path, ["status", "--porcelain"])).stdout.trim();
      const ahead = (await git(ws.path, ["rev-list", "--count", `${ws.baseCommit}..HEAD`])).stdout.trim();
      if (dirty || (ahead && ahead !== "0")) return;
    }
    await discardRunWorktree(ws);
  } catch (err) {
    console.error("[malha] limpar a cópia da tarefa agendada:", err);
  }
}

const startQuietly = (task: ScheduledTask, reason: string) =>
  start(task, reason).catch((err: unknown) => update(task.id, { lastRun: { runId: "", at: new Date().toISOString(), status: "failed", why: formatError(err) } }));

// O que cada tarefa viu da última vez (o commit da main, os PRs abertos). Ao abrir o app, a primeira olhada só anota.
const seenMain = new Map<string, string>();
const seenPrs = new Map<string, Set<number>>();
let ticks = 0;

async function mainSha(repo: string): Promise<string | null> {
  for (const ref of ["refs/heads/main", "refs/heads/master"]) {
    const r = await git(repo, ["rev-parse", "--verify", "--quiet", ref]);
    if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

/** Os limites: no máximo N minutos trabalhando; a aprovação espera até 3 dias. */
function enforceLimits(now: number): void {
  for (const [runId, w] of watching) {
    const run = actives.get(runId);
    if (!run) {
      watching.delete(runId);
      continue;
    }
    if (run.gates.size) {
      w.gateSince ??= now;
      if (now - w.gateSince > SCHEDULE_APPROVAL_DAYS * 86_400_000) {
        for (const nodeId of [...run.gates.keys()]) respondGate(runId, nodeId, { approved: false, comment: `Descartada: ninguém aprovou em ${SCHEDULE_APPROVAL_DAYS} dias.` });
      }
    } else {
      if (w.gateSince !== null) {
        w.waited += now - w.gateSince;
        w.gateSince = null;
      }
      if (now - w.startedAt - w.waited > SCHEDULE_MAX_MINUTES * 60_000) run.abort.abort();
    }
  }
}

async function tick(): Promise<void> {
  ticks++;
  const now = new Date();
  enforceLimits(now.getTime());
  for (const task of load()) {
    if (!task.enabled || (task.lastRun && actives.has(task.lastRun.runId))) continue;
    try {
      if (task.when.kind === "time") {
        if (isDue(task.when, task.createdAt, task.lastRun?.at ?? null, now)) await startQuietly(task, "horário");
        continue;
      }
      const project = getStore().getProject<Project>(task.projectId);
      if (!project) continue;
      if (task.when.kind === "main") {
        const sha = await mainSha(project.repo);
        const before = seenMain.get(task.id);
        if (sha) seenMain.set(task.id, sha);
        if (sha && before && sha !== before) await startQuietly(task, `a main mudou (${sha.slice(0, 7)})`);
      } else if (task.when.kind === "pr" && (ticks === 1 || ticks % PR_EVERY_TICKS === 0)) {
        const list = (await listPullRequests(project.repo)) as Array<{ number?: unknown; title?: unknown }>;
        const open = new Set(list.map((p) => (typeof p.number === "number" ? p.number : -1)).filter((n) => n > 0));
        const before = seenPrs.get(task.id);
        seenPrs.set(task.id, open);
        const fresh = before ? list.find((p) => typeof p.number === "number" && !before.has(p.number)) : undefined;
        if (fresh) await startQuietly(task, `abriram o PR #${String(fresh.number)}${typeof fresh.title === "string" ? `: ${fresh.title.slice(0, 120)}` : ""}`);
      }
    } catch (err) {
      console.error(`[malha] tarefa agendada "${task.name}":`, err);
    }
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

export function registerScheduled(): void {
  ipcMain.handle(IPC.scheduledList, (event) => {
    trusted(event);
    return snapshot();
  });

  ipcMain.handle(IPC.scheduledSave, (event, input: unknown): ScheduledTask => {
    trusted(event);
    const clean = checkScheduled(input);
    if (!getStore().getProject<Project>(clean.projectId)) throw new Error("projeto não encontrado");
    // O pipeline das etapas é conferido agora, para o erro aparecer ao salvar e não na hora de rodar.
    parseGraphArg(clean.graph);
    const list = load();
    const old = clean.id ? list.find((t) => t.id === clean.id) : undefined;
    if (!old && list.length >= MAX_TASKS) throw new Error(`no máximo ${MAX_TASKS} tarefas agendadas`);
    const task: ScheduledTask = { ...clean, id: old?.id ?? clean.id ?? randomUUID(), createdAt: old?.createdAt ?? new Date().toISOString(), lastRun: old?.lastRun ?? null };
    // Mudou o horário: o que já passou hoje não roda de novo por causa disso.
    if (old && JSON.stringify(old.when) !== JSON.stringify(task.when)) task.createdAt = new Date().toISOString();
    if (old) list[list.indexOf(old)] = task;
    else list.push(task);
    persist();
    broadcast();
    return task;
  });

  ipcMain.handle(IPC.scheduledRemove, (event, id: unknown) => {
    trusted(event);
    const list = load();
    const i = list.findIndex((t) => t.id === id);
    if (i < 0) return;
    list.splice(i, 1);
    seenMain.delete(id as string);
    seenPrs.delete(id as string);
    persist();
    broadcast();
  });

  ipcMain.handle(IPC.scheduledRunNow, async (event, id: unknown) => {
    trusted(event);
    const task = load().find((t) => t.id === id);
    if (!task) throw new Error("tarefa não encontrada");
    return start(task, "você pediu para rodar agora");
  });

  // Começa um pouco depois de abrir (o app termina de subir) e olha a cada meio minuto.
  setTimeout(() => void tick(), 20_000);
  timer ??= setInterval(() => void tick(), TICK_MS);
}

export function stopScheduled(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
