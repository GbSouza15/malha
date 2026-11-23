import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { ipcMain } from "electron";
import { commitAll, rejectHunk, repoRoot, reviewRange, git as runGit } from "@malha/engine";
import type { AgentProfile } from "@malha/conversation";
import { parseGraph } from "@malha/graph-schema";
import { createPullRequest, findGh, listPullRequests, postPullRequestReview, viewPullRequest } from "../github";
import { prReviewGraph, prReviewTask, reviewPayload, type PrComment, type PullRequest, type ReviewEvent } from "../../shared/prReview";
import { IPC, type ReviewData, type ReviewRunItem, type ReviewSource } from "../../shared/api";
import { actives, assertCapacity, assertDirectory, audit, enforcePlan, getStore, parseGraphArg, trusted, withAgents, worktreeRoot } from "./context";
import { makeRunner } from "./runners";
import { launch } from "./runs";
import { resolveWorkspace } from "./workspace";

// Revisão de código: das execuções, de branches e de PRs dos outros; PR no GitHub.

// ── Revisão de código ──
const reviewOfRun = async (runId: string): Promise<ReviewData> => {
  const { info, events } = resolveWorkspace(runId);
  const started = events.find((e) => e.type === "run.started");
  // O que ficou sem commit (raro: comando no fim) entra como trabalho pendente, como no integrar.
  await commitAll(info.path, "malha: trabalho pendente da run").catch(() => undefined);
  const review = await reviewRange(info.path, info.baseCommit, "HEAD");
  const graphId = started?.type === "run.started" ? started.graphId : undefined;
  return { review, source: { kind: "run", runId }, branch: info.branch, against: info.baseCommit.slice(0, 7), editable: true, ...(graphId ? { graphId } : {}) };
};

/** Só nomes de branch de verdade (nada de opções do git disfarçadas). */
export const branchArg = async (repo: string, name: unknown): Promise<string> => {
  if (typeof name !== "string" || !name.trim() || name.startsWith("-")) throw new Error("branch inválida");
  const ok = await runGit(repo, ["rev-parse", "--verify", "-q", `refs/heads/${name}`]);
  if (ok.code !== 0) throw new Error(`a branch "${name}" não existe neste repositório`);
  return name;
};

export const repoOf = async (dir: unknown): Promise<string> => {
  if (typeof dir !== "string") throw new Error("pasta inválida");
  await assertDirectory(dir);
  const repo = await repoRoot(dir);
  if (!repo) throw new Error("esta pasta não é um repositório git");
  return repo;
};

// ── PRs dos outros ──
/** Traz o PR e a branch de destino para refs próprias do Malha (funciona também com PR de fork). */
const fetchPr = async (repo: string, n: number): Promise<{ pr: PullRequest; head: string; base: string }> => {
  const pr = await viewPullRequest(repo, n);
  const headRef = `refs/malha/pr/${n}/head`;
  const baseRef = `refs/malha/pr/${n}/base`;
  const f = await runGit(repo, ["fetch", "--quiet", "--no-tags", "origin", `+refs/pull/${n}/head:${headRef}`, `+refs/heads/${pr.base}:${baseRef}`]);
  if (f.code !== 0) throw new Error(`não deu para baixar o pull request: ${(f.stderr || f.stdout).trim()}`);
  const head = (await runGit(repo, ["rev-parse", headRef])).stdout.trim();
  const base = (await runGit(repo, ["merge-base", baseRef, headRef])).stdout.trim();
  if (!head || !base) throw new Error("o pull request não tem um ponto em comum com a branch de destino");
  return { pr, head, base };
};

const prNumber = (n: unknown): number => {
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1) throw new Error("pull request inválido");
  return n;
};

export function registerReview(): void {
  ipcMain.handle(IPC.reviewRuns, (event): ReviewRunItem[] => {
    trusted(event);
    const out: ReviewRunItem[] = [];
    for (const r of getStore().listRuns(60)) {
      if (actives.has(r.id)) continue;
      // Só os eventos que importam aqui (sem carregar os pedidos e respostas inteiros de cada etapa)
      const events = getStore().getEventsOfTypes(r.id, ["run.started", "workspace.integrated", "workspace.discarded"]);
      const started = events.find((e) => e.type === "run.started");
      const ws = started?.type === "run.started" ? started.workspace : undefined;
      if (!ws || events.some((e) => e.type === "workspace.integrated" || e.type === "workspace.discarded")) continue;
      if (!existsSync(ws.path)) continue;
      out.push({ runId: r.id, graphId: r.graphId, task: r.task, branch: ws.branch, startedAt: r.startedAt, repo: ws.repo });
    }
    return out;
  });

  ipcMain.handle(IPC.reviewBranches, async (event, dir: unknown) => {
    trusted(event);
    const repo = await repoOf(dir);
    const list = await runGit(repo, ["for-each-ref", "--format=%(refname:short)", "--sort=-committerdate", "refs/heads"]);
    const current = (await runGit(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
    return { current, branches: list.stdout.split("\n").map((s) => s.trim()).filter(Boolean) };
  });

  ipcMain.handle(IPC.reviewPullRequests, async (event, dir: unknown): Promise<PullRequest[]> => (trusted(event), listPullRequests(await repoOf(dir))));

  ipcMain.handle(IPC.reviewAgent, async (event, args: { repo?: unknown; number?: unknown; agentId?: unknown; model?: unknown }): Promise<{ runId: string }> => {
    const win = trusted(event);
    assertCapacity();
    const repo = await repoOf(args?.repo);
    const n = prNumber(args.number);
    const profile = typeof args.agentId === "string" && args.agentId ? getStore().getAgent<AgentProfile>(args.agentId) : undefined;
    if (typeof args.agentId === "string" && args.agentId && !profile) throw new Error("esse agente foi apagado: escolha outro");
    const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined;
    const { pr, head, base } = await fetchPr(repo, n);
    const patch = (await runGit(repo, ["diff", "--no-color", "--no-ext-diff", base, head])).stdout;
    const graph = withAgents(parseGraph(prReviewGraph({ ...(profile ? { agentId: profile.id, name: profile.name } : {}), ...(model ? { model } : {}) })));
    graph.name = `Revisar PR #${n}`;
    // Mesmo sendo um agente salvo, aqui ele só lê
    for (const node of graph.nodes) if (node.type === "agent") Object.assign(node, { allowedTools: ["Read", "Glob", "Grep"], permissionMode: "dontAsk" });
    enforcePlan(graph);
    const runner = makeRunner(graph, model);
    const runId = randomUUID();
    // Uma cópia só para ler, na versão do PR (a sua pasta não muda)
    const path = join(worktreeRoot(), `pr-${n}-${runId.slice(0, 8)}`);
    await mkdir(worktreeRoot(), { recursive: true });
    const wt = await runGit(repo, ["worktree", "add", "--detach", path, head]);
    if (wt.code !== 0) throw new Error(`não deu para preparar a cópia do PR: ${(wt.stderr || wt.stdout).trim()}`);
    try {
      launch(win, {
        runner,
        graph,
        task: prReviewTask(pr, patch),
        cwd: path,
        runId,
        onDone: () => void runGit(repo, ["worktree", "remove", "--force", path]).catch(() => undefined),
      });
    } catch (err) {
      await runGit(repo, ["worktree", "remove", "--force", path]).catch(() => undefined);
      throw err;
    }
    return { runId };
  });

  ipcMain.handle(IPC.reviewSubmit, async (event, args: { repo?: unknown; number?: unknown; event?: unknown; body?: unknown; comments?: unknown; loose?: unknown }): Promise<{ url: string }> => {
    trusted(event);
    const repo = await repoOf(args?.repo);
    const n = prNumber(args.number);
    const ev: ReviewEvent = args.event === "APPROVE" || args.event === "REQUEST_CHANGES" ? args.event : "COMMENT";
    const comments: PrComment[] = (Array.isArray(args.comments) ? args.comments : []).slice(0, 100).flatMap((c): PrComment[] => {
      const x = c as Record<string, unknown>;
      if (typeof x.path !== "string" || typeof x.line !== "number" || typeof x.body !== "string" || !x.body.trim()) return [];
      return [{ path: x.path, line: Math.round(x.line), side: x.side === "LEFT" ? "LEFT" : "RIGHT", body: x.body.slice(0, 8000) }];
    });
    const loose = (Array.isArray(args.loose) ? args.loose : []).filter((l): l is string => typeof l === "string").slice(0, 50);
    const payload = reviewPayload(ev, typeof args.body === "string" ? args.body.slice(0, 30_000) : "", comments, loose);
    const pr = await viewPullRequest(repo, n);
    const url = await postPullRequestReview(repo, n, payload);
    audit({ kind: "pr.reviewed", repo, url: url || pr.url, title: pr.title, number: n, decision: ev, comments: comments.length });
    return { url: url || pr.url };
  });

  ipcMain.handle(IPC.reviewOpen, async (event, source: ReviewSource): Promise<ReviewData> => {
    trusted(event);
    if (source?.kind === "run") return reviewOfRun(source.runId);
    if (source?.kind === "pr") {
      const repo = await repoOf(source.repo);
      const n = prNumber(source.number);
      const { pr, head, base } = await fetchPr(repo, n);
      const review = await reviewRange(repo, base, head);
      return { review, source: { kind: "pr", repo, number: n }, branch: pr.head, against: pr.base, editable: false, pr };
    }
    if (source?.kind !== "branches") throw new Error("revisão inválida");
    const repo = await repoOf(source.repo);
    const [target, from] = [await branchArg(repo, source.target), await branchArg(repo, source.source)];
    // Como num pull request: o que a branch tem desde que se separou do destino.
    const base = (await runGit(repo, ["merge-base", target, from])).stdout.trim();
    if (!base) throw new Error(`as branches "${target}" e "${from}" não têm um ponto em comum`);
    const review = await reviewRange(repo, base, from);
    return { review, source: { kind: "branches", repo, target, source: from }, branch: from, against: target, editable: false };
  });

  ipcMain.handle(IPC.reviewReject, async (event, runId: unknown, path: unknown, hunk: unknown): Promise<ReviewData> => {
    trusted(event);
    if (typeof runId !== "string" || typeof path !== "string" || typeof hunk !== "number") throw new Error("pedido inválido");
    const { info } = resolveWorkspace(runId);
    const review = await reviewRange(info.path, info.baseCommit, "HEAD");
    const file = review.files.find((f) => f.path === path);
    if (!file) throw new Error("arquivo não encontrado na revisão");
    await rejectHunk(info.path, file, hunk, `malha: trecho rejeitado na revisão (${path})`);
    audit({ kind: "reject", repo: info.repo, runId, path });
    return reviewOfRun(runId);
  });

  ipcMain.handle(IPC.reviewFix, async (event, args: { runId: unknown; graph: unknown; task: unknown; model?: unknown }): Promise<{ runId: string }> => {
    const win = trusted(event);
    assertCapacity();
    if (typeof args?.runId !== "string" || typeof args.task !== "string" || !args.task.trim()) throw new Error("pedido inválido");
    const { info } = resolveWorkspace(args.runId);
    const graph = withAgents(parseGraphArg(args.graph));
    enforcePlan(graph);
    const runner = makeRunner(graph, typeof args.model === "string" ? args.model : undefined);
    const runId = randomUUID();
    // Na pasta da run revisada: cada etapa vira um commit assinado na mesma branch, sem um worktree novo.
    launch(win, { runner, graph, task: args.task, cwd: info.path, runId, isolated: true });
    return { runId };
  });

  // ── Pull request no GitHub ──
  ipcMain.handle(IPC.githubAvailable, (event) => (trusted(event), findGh() !== null));

  ipcMain.handle(IPC.githubPullRequest, async (event, args: { source: ReviewSource; title: unknown; body: unknown }) => {
    trusted(event);
    if (typeof args?.title !== "string" || !args.title.trim() || typeof args.body !== "string") throw new Error("título inválido");
    let repo: string, branch: string, base: string;
    if (args.source?.kind === "run") {
      const { info } = resolveWorkspace(args.source.runId);
      await commitAll(info.path, "malha: trabalho pendente da run").catch(() => undefined);
      repo = info.repo;
      branch = info.branch;
      base = (await runGit(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
    } else if (args.source?.kind === "branches") {
      repo = await repoOf(args.source.repo);
      branch = await branchArg(repo, args.source.source);
      base = await branchArg(repo, args.source.target);
    } else throw new Error("revisão inválida");
    const title = args.title.trim().slice(0, 200);
    const pr = await createPullRequest({ repo, branch, base, title, body: args.body.slice(0, 60_000) });
    audit({ kind: "pr", repo, url: pr.url, title, branch, base });
    return pr;
  });

}
