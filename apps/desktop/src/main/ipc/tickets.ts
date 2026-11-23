import { randomUUID } from "node:crypto";
import { BrowserWindow, ipcMain, Notification } from "electron";
import { createRunWorktree, discardRunWorktree, commitAll, git as runGit, type RunResult, type WorkspaceInfo } from "@malha/engine";
import type { AgentProfile } from "@malha/conversation";
import { parseGraph } from "@malha/graph-schema";
import { createPullRequest, listIssues, mergePullRequest, viewIssue } from "../github";
import { canShipAlone, ticketGraph, ticketId, ticketPrBody, ticketTask, TICKET_CHECK, TICKET_DEV, type Issue, type TicketMode, type TicketRecord } from "../../shared/tickets";
import { IPC } from "../../shared/api";
import { actives, assertCapacity, audit, enforcePlan, formatError, getStore, trusted, withAgents, worktreeRoot } from "./context";
import { makeRunner } from "./runners";
import { launch } from "./runs";
import { recordWorkspaceEvent } from "./workspace";
import { repoOf } from "./review";

// Ticket → PR: issues do GitHub que viram execução e pull request.

// ── Ticket → PR: o fim de cada ticket ──
function saveTicket(win: BrowserWindow, t: TicketRecord): void {
  getStore().saveTicket(t);
  if (!win.isDestroyed()) win.webContents.send(IPC.ticketsChanged, t);
}

/** Quando o agente termina: envia a branch e abre o PR; no modo "subir sozinho", mescla se os testes passaram. */
async function finishTicket(win: BrowserWindow, record: TicketRecord, issue: Issue, workspace: WorkspaceInfo, base: string, result: RunResult | undefined): Promise<void> {
  const update = (patch: Partial<TicketRecord>) => {
    Object.assign(record, patch, { updatedAt: new Date().toISOString() });
    saveTicket(win, record);
  };
  const notify = (body: string) => {
    if (!win.isDestroyed() && !win.isFocused() && Notification.isSupported()) new Notification({ title: `Ticket #${issue.number}`, body }).show();
  };
  try {
    if (result?.status !== "completed") {
      update({ status: "failed", message: result?.message ?? "a execução não terminou" });
      notify("Não terminou: veja na Revisão o que ficou.");
      return;
    }
    await commitAll(workspace.path, "malha: trabalho pendente do ticket").catch(() => undefined);
    const ahead = Number((await runGit(workspace.path, ["rev-list", "--count", `${workspace.baseCommit}..HEAD`])).stdout.trim() || "0");
    if (!ahead) {
      update({ status: "failed", message: "o agente terminou sem mudar nenhum arquivo" });
      return;
    }
    const check = result.outputs[TICKET_CHECK] as { resumo?: unknown } | undefined;
    const dev = result.outputs[TICKET_DEV] as { text?: unknown } | undefined;
    const ship = record.mode === "auto" ? canShipAlone(check) : ({ ok: false, reason: "você pediu para revisar" } as const);
    const title = `${issue.title} (#${issue.number})`.slice(0, 200);
    const body = ticketPrBody(issue, {
      summary: typeof dev?.text === "string" ? dev.text : "",
      checks: typeof check?.resumo === "string" ? check.resumo : "",
      agent: record.agent,
      shipped: ship.ok,
      ...(!ship.ok ? { reason: ship.reason } : {}),
    });
    const pr = await createPullRequest({ repo: workspace.repo, branch: workspace.branch, base, title, body });
    audit({ kind: "pr", repo: workspace.repo, url: pr.url, title, branch: workspace.branch, base });
    if (!ship.ok) {
      update({ status: "pr", prUrl: pr.url, ...(record.mode === "auto" ? { message: `não subiu sozinho: ${ship.reason}` } : {}) });
      notify("O pull request está aberto para você revisar.");
      return;
    }
    try {
      await mergePullRequest(workspace.repo, pr.url, workspace.branch);
    } catch (err) {
      update({ status: "pr", prUrl: pr.url, message: formatError(err) });
      notify("O PR está aberto: o GitHub não deixou mesclar sozinho.");
      return;
    }
    audit({ kind: "pr.merged", repo: workspace.repo, url: pr.url, title, base });
    // Já entrou no GitHub: a cópia local não serve mais
    const events = getStore().getEvents(record.runId);
    await discardRunWorktree(workspace).catch(() => undefined);
    recordWorkspaceEvent(record.runId, events, { type: "workspace.integrated", branch: workspace.branch, into: base });
    update({ status: "merged", prUrl: pr.url, message: "os testes passaram e o PR foi mesclado" });
    notify("Subiu: os testes passaram e o PR foi mesclado.");
  } catch (err) {
    update({ status: "failed", message: formatError(err) });
  }
}

export function registerTickets(): void {
  // ── Ticket → PR ──
  ipcMain.handle(IPC.ticketsIssues, async (event, dir: unknown): Promise<Issue[]> => (trusted(event), listIssues(await repoOf(dir))));

  ipcMain.handle(IPC.ticketsList, async (event, dir: unknown): Promise<TicketRecord[]> => {
    trusted(event);
    const db = getStore();
    // "Trabalhando" sem execução viva: o app fechou no meio (a cópia continua na Revisão)
    return db.listTickets<TicketRecord>(await repoOf(dir)).map((t) => {
      if (t.status !== "working" || actives.has(t.runId)) return t;
      const fixed: TicketRecord = { ...t, status: "failed", message: "a execução foi interrompida (o app fechou no meio)", updatedAt: new Date().toISOString() };
      db.saveTicket(fixed);
      return fixed;
    });
  });

  ipcMain.handle(IPC.ticketsStart, async (event, args: { repo?: unknown; numbers?: unknown; agentId?: unknown; mode?: unknown; model?: unknown }) => {
    const win = trusted(event);
    const repo = await repoOf(args?.repo);
    const numbers = Array.isArray(args?.numbers) ? [...new Set(args.numbers.filter((n): n is number => Number.isInteger(n) && n > 0))].slice(0, 10) : [];
    if (!numbers.length) throw new Error("marque ao menos uma issue");
    const mode: TicketMode = args.mode === "auto" ? "auto" : "review";
    const profile = typeof args.agentId === "string" && args.agentId ? getStore().getAgent<AgentProfile>(args.agentId) : undefined;
    if (typeof args.agentId === "string" && args.agentId && !profile) throw new Error("esse agente foi apagado: escolha outro");
    if (profile && profile.mode === "readonly") throw new Error(`"${profile.name}" só lê arquivos: escolha um agente que possa editar`);
    const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined;
    const base = (await runGit(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
    if (!base || base === "HEAD") throw new Error("o repositório está fora de uma branch (HEAD solto): volte para a sua branch principal");
    const out: Array<{ number: number; runId?: string; error?: string }> = [];
    for (const n of numbers) {
      try {
        assertCapacity();
        const issue = await viewIssue(repo, n);
        const graph = withAgents(parseGraph(ticketGraph({ ...(profile ? { agentId: profile.id, name: profile.name } : {}), ...(model ? { model } : {}) })));
        graph.name = `#${n} ${issue.title}`.slice(0, 120);
        enforcePlan(graph);
        const runner = makeRunner(graph, model);
        const runId = randomUUID();
        const workspace = await createRunWorktree({ cwd: repo, root: worktreeRoot(), runId });
        const now = new Date().toISOString();
        const record: TicketRecord = { id: ticketId(repo, n), repo, number: n, title: issue.title, url: issue.url, mode, agent: profile?.name ?? "Dev", runId, status: "working", startedAt: now, updatedAt: now };
        try {
          launch(win, {
            runner,
            graph,
            task: ticketTask(issue),
            cwd: workspace.path,
            runId,
            workspace,
            onDone: (result) => void finishTicket(win, record, issue, workspace, base, result),
          });
        } catch (err) {
          // Sem vaga (ou pasta ocupada) depois de criar o worktree: apaga a cópia e não deixa o ticket "trabalhando"
          await discardRunWorktree(workspace).catch(() => undefined);
          throw err;
        }
        saveTicket(win, record);
        out.push({ number: n, runId });
      } catch (err) {
        out.push({ number: n, error: formatError(err) });
      }
    }
    return out;
  });

}
