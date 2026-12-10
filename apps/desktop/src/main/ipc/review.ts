import { randomUUID } from "node:crypto";
import { ipcMain } from "electron";
import { createReviewWorktree, gitOrThrow } from "@malha/engine";
import { IPC, type ConversationSummary, type ReviewTargets } from "../../shared/api";
import { publishBody, reviewComments, reviewRequest, type ReviewCommentState, type ReviewInfo, type ReviewTarget, type StoredReview } from "../../shared/review";
import { listPullRequests, postPullRequestReview } from "../github";
import { projectChecks, runReceiptChecks } from "../receipt";
import { branchTargets, diffLines, fetchTarget, prTargets, safeRef, splitForGitHub, storedReview } from "../reviews";
import { audit, exclusive, getStore, trusted, worktreeRoot } from "./context";
import { conversationOf, toSummary } from "./chat";
import { projectOrThrow } from "./projects";

// Revisar um PR do GitHub ou uma branch: o Malha faz uma cópia na ponta dele (worktree), abre uma sessão com o
// Revisor e põe os comentários dele nas linhas do diff. Nada muda na branch revisada; o GitHub só recebe algo quando
// você publica, e só os comentários que você aceitou.

const STATES: readonly ReviewCommentState[] = ["open", "accepted", "discarded"];

function reviewOf(id: unknown) {
  const conv = conversationOf(id);
  const stored = storedReview(conv);
  if (!stored) throw new Error("esta sessão não é uma revisão");
  return { conv, stored };
}

function infoOf(conv: ReturnType<typeof conversationOf>, stored: StoredReview): ReviewInfo {
  const replies = getStore()
    .listMessages(conv.id)
    .filter((m) => m.role === "assistant")
    .map((m) => m.text);
  return {
    target: stored.target,
    comments: reviewComments(replies, stored.states ?? {}),
    tests: stored.tests ?? null,
    ...(stored.publishedAt ? { publishedAt: stored.publishedAt } : {}),
    ...(stored.publishedUrl ? { publishedUrl: stored.publishedUrl } : {}),
  };
}

/** O alvo como veio da tela, conferido. */
function targetOf(v: unknown): ReviewTarget {
  if (!v || typeof v !== "object") throw new Error("escolha o que revisar");
  const t = v as Record<string, unknown>;
  const kind = t["kind"] === "pr" ? "pr" : t["kind"] === "branch" ? "branch" : null;
  if (!kind) throw new Error("escolha um PR ou uma branch");
  const number = kind === "pr" ? Number(t["number"]) : undefined;
  if (kind === "pr" && (!Number.isInteger(number) || number! < 1)) throw new Error("número de PR inválido");
  const s = (k: string, max: number) => (typeof t[k] === "string" ? (t[k] as string).slice(0, max) : "");
  return {
    kind,
    ...(number ? { number } : {}),
    title: s("title", 200) || (kind === "pr" ? `PR #${number}` : s("head", 200)),
    head: kind === "branch" ? safeRef(t["head"]) : s("head", 200),
    base: safeRef(t["base"]),
    ...(s("author", 100) ? { author: s("author", 100) } : {}),
    ...(s("url", 400).startsWith("https://") ? { url: s("url", 400) } : {}),
  };
}

function save(id: string, stored: StoredReview): void {
  getStore().updateConversation(id, { review: stored as unknown as Record<string, unknown> });
}

/** Roda os testes do projeto na cópia e guarda o resumo na revisão (a tela vai buscando). */
async function runTests(convId: string, cwd: string): Promise<void> {
  const kinds = projectChecks(cwd)
    .map((c) => c.kind)
    .filter((k) => k === "tests");
  const update = (tests: StoredReview["tests"]) => {
    const conv = getStore().getConversation(convId);
    const stored = conv && storedReview(conv);
    if (stored) save(convId, { ...stored, tests });
  };
  if (!kinds.length) return update({ ok: null, summary: "o projeto não tem um comando de testes que o Malha reconheça" });
  update({ ok: null, summary: "rodando os testes…" });
  const [r] = await runReceiptChecks(cwd, kinds, {}, new AbortController().signal);
  if (!r) return;
  const m = r.metrics;
  const counts = m && (m.passed !== undefined || m.failed !== undefined) ? ` (${m.passed ?? 0} passaram, ${m.failed ?? 0} falharam)` : "";
  update({
    ok: r.ok,
    summary: r.ok === null ? `não terminou: ${r.skipped ?? "sem resultado"}` : r.ok ? `os testes passaram${counts}` : `os testes falharam${counts}: ${(r.problems ?? []).slice(0, 3).join(" · ")}`.slice(0, 600),
  });
}

export function registerReview(): void {
  ipcMain.handle(IPC.reviewTargets, async (event, projectId: unknown): Promise<ReviewTargets> => {
    trusted(event);
    const project = projectOrThrow(projectId);
    const branches = await branchTargets(project.repo).catch(() => []);
    try {
      return { prs: prTargets(await listPullRequests(project.repo)), branches };
    } catch (err) {
      return { prs: [], branches, prError: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(IPC.reviewStart, async (event, projectId: unknown, graphId: unknown, targetArg: unknown, tests: unknown): Promise<{ conversation: ConversationSummary; baseCommit: string; request: string }> => {
    trusted(event);
    const project = projectOrThrow(projectId);
    if (typeof graphId !== "string" || !graphId) throw new Error("graphId inválido");
    const target = targetOf(targetArg);
    return exclusive(`review:${project.id}`, async () => {
      const { ref, base } = await fetchTarget(project.repo, target);
      const id = randomUUID();
      // Um PR é código de outra pessoa: a cópia não recebe as suas dependências (node_modules, .venv) ligadas.
      const ws = await createReviewWorktree({ repo: project.repo, root: worktreeRoot(), id, ref, base, linkDeps: target.kind === "branch" });
      const headCommit = (await gitOrThrow(ws.path, ["rev-parse", "HEAD"])).trim();
      const stat = await gitOrThrow(ws.path, ["diff", "--stat=120", "--no-color", `${ws.baseCommit}..HEAD`]).catch(() => "");
      const lines = stat.trim().split("\n");
      const shortStat = (lines.length > 41 ? [...lines.slice(0, 40), `… e mais ${lines.length - 41} arquivos`, lines.at(-1)!] : lines).join("\n");
      const title = target.kind === "pr" ? `Revisão · PR #${target.number}` : `Revisão · ${target.head}`;
      const stored: StoredReview = { target, headCommit, states: {}, ...(tests === true ? { tests: { ok: null, summary: "rodando os testes…" } } : {}) };
      const row = getStore().createConversation({ id, graphId, title, cwd: project.repo, workCwd: ws.path, workspace: ws, review: stored as unknown as Record<string, unknown> });
      if (tests === true) void runTests(id, ws.path).catch(() => undefined);
      return { conversation: toSummary(row), baseCommit: ws.baseCommit, request: reviewRequest(target, ws.baseCommit, shortStat) };
    });
  });

  ipcMain.handle(IPC.reviewGet, (event, id: unknown): ReviewInfo | null => {
    trusted(event);
    const conv = conversationOf(id);
    const stored = storedReview(conv);
    return stored ? infoOf(conv, stored) : null;
  });

  ipcMain.handle(IPC.reviewMark, (event, id: unknown, commentId: unknown, state: unknown): ReviewInfo => {
    trusted(event);
    const { conv, stored } = reviewOf(id);
    if (typeof commentId !== "string" || !/^[0-9a-f]{8}$/.test(commentId)) throw new Error("comentário inválido");
    if (!STATES.includes(state as ReviewCommentState)) throw new Error("estado inválido");
    const next = { ...stored, states: { ...(stored.states ?? {}), [commentId]: state as ReviewCommentState } };
    save(conv.id, next);
    return infoOf(conv, next);
  });

  ipcMain.handle(IPC.reviewPublish, async (event, id: unknown): Promise<{ url: string; inline: number; outside: number }> => {
    trusted(event);
    const { conv, stored } = reviewOf(id);
    if (stored.target.kind !== "pr" || !stored.target.number) throw new Error("só dá para publicar a revisão de um PR do GitHub");
    const info = infoOf(conv, stored);
    const accepted = info.comments.filter((c) => c.state === "accepted");
    if (!accepted.length) throw new Error("aceite pelo menos um comentário antes de publicar");
    const ws = conv.workspace;
    if (!ws) throw new Error("a cópia desta revisão não existe mais");
    return exclusive(`review-publish:${conv.id}`, async () => {
      const patch = await gitOrThrow(ws.repo, ["diff", "--no-color", "--no-ext-diff", ws.baseCommit, stored.headCommit]);
      const { inline, outside } = splitForGitHub(accepted, diffLines(patch));
      const sev = { alta: "Alta", media: "Média", baixa: "Baixa" } as const;
      const url = await postPullRequestReview(conv.cwd, stored.target.number!, {
        commit_id: stored.headCommit,
        body: publishBody(outside),
        comments: inline.map((c) => ({ path: c.path, line: c.line, side: "RIGHT", body: `**${sev[c.severity]}** · ${c.text}` })),
      });
      save(conv.id, { ...stored, publishedAt: new Date().toISOString(), ...(url ? { publishedUrl: url } : {}) });
      audit({ kind: "review.published", repo: conv.cwd, url: url || stored.target.url || "", comments: accepted.length });
      return { url, inline: inline.length, outside: outside.length };
    });
  });
}
