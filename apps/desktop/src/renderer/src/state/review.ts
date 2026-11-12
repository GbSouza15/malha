import { create } from "zustand";
import type { ReviewAuthor, ReviewFile, ReviewHunk } from "@malha/engine/types";
import type { AgentReview, PrComment, ReviewData, ReviewEvent, ReviewRunItem, ReviewSource } from "../../../shared/api";
import { agentCommentBody, parseAgentReview, placeComment, PR_REVIEWER } from "../../../shared/prReview";
import { bridge } from "../lib/bridge";
import { stepValidation } from "../lib/commands";
import { t } from "../lib/i18n";
import { loadPref, savePref } from "../lib/prefs";
import { useEditor } from "./editor";
import { onRunFinished, useRun } from "./run";
import { useUi } from "./ui";

// A revisão de código aberta: o diff, o que você já marcou como revisado, os comentários para os agentes e o
// pedido de ajuste (que roda a etapa de novo, no worktree da run, com os comentários como tarefa).

export type DiffMode = "unified" | "split";

export interface ReviewComment {
  path: string;
  hunk: number;
  text: string;
  /** A etapa e o agente que vão receber o comentário. */
  step: string;
  agent: string;
  /** O trecho comentado, para o agente saber do que se trata. */
  excerpt: string;
}

/** Um comentário seu num PR de alguém (vai para o GitHub preso a uma linha). */
export interface PrUserComment extends PrComment {
  hunk: number;
}

interface ReviewState {
  runs: ReviewRunItem[];
  data: ReviewData | null;
  loading: boolean;
  error: string | null;
  file: string | null;
  mode: DiffMode;
  /** Trechos marcados como revisados (`caminho#trecho`), guardados por versão revisada. */
  reviewed: Set<string>;
  comments: ReviewComment[];
  /** A run de ajuste em andamento (para recarregar a revisão quando ela terminar). */
  fixRunId: string | null;
  // ── PR de alguém ──
  prComments: PrUserComment[];
  /** A primeira revisão do agente, e quais comentários dele vão junto (índices). */
  agentReview: AgentReview | null;
  agentName: string;
  agentRunId: string | null;
  accepted: Set<number>;
  submitting: boolean;
  addPrComment(c: PrUserComment): void;
  removePrComment(index: number): void;
  requestAgentReview(agent: { id?: string; name: string }): Promise<void>;
  toggleAccepted(index: number): void;
  submit(event: ReviewEvent, body: string): Promise<boolean>;

  loadRuns(): Promise<void>;
  open(source: ReviewSource): Promise<void>;
  reload(): Promise<void>;
  selectFile(path: string): void;
  setMode(m: DiffMode): void;
  toggleReviewed(path: string, hunk: number): void;
  reject(path: string, hunk: number): Promise<void>;
  addComment(c: ReviewComment): void;
  removeComment(index: number): void;
  requestFix(step: string): Promise<void>;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));
const reviewedKey = (head: string) => `malha.review.${head}`;
const loadReviewed = (head: string) => new Set<string>(JSON.parse(loadPref(reviewedKey(head)) || "[]") as string[]);

/** O último agente por trás de um trecho: é ele quem recebe o comentário. */
export function agentOfHunk(data: ReviewData, hunk: ReviewHunk): Extract<ReviewAuthor, { kind: "agent" }> | null {
  for (const sha of [...hunk.commits].reverse()) {
    const a = data.review.commits[sha]?.author;
    if (a?.kind === "agent") return a;
  }
  return null;
}

/** O trecho em texto de diff, curto, para ir junto do comentário. */
export function excerptOf(hunk: ReviewHunk, max = 40): string {
  const lines = hunk.lines.map((l) => `${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}${l.text}`);
  return [hunk.header, ...lines.slice(0, max), ...(lines.length > max ? ["…"] : [])].join("\n");
}

function fixTask(comments: ReviewComment[]): string {
  const parts = comments.map((c) => `- ${c.path}: ${c.text}\n\n\`\`\`diff\n${c.excerpt}\n\`\`\``);
  return t("Revisão de código: faça só estes ajustes no que você mudou, sem mexer no resto.\n\n{items}", { items: parts.join("\n\n") });
}

/**
 * O pipeline do ajuste: a própria etapa, se o pipeline da run estiver aberto no editor (mesmo id); senão um agente de
 * código com o mesmo nome, para o trecho continuar assinado por ele.
 */
function fixGraph(step: string, agent: string, graphId: string | undefined): unknown {
  const { meta, nodes } = useEditor.getState();
  const node = graphId && meta.id === graphId ? nodes.find((n) => n.id === step && n.data.spec.type === "agent") : undefined;
  if (node) {
    const v = stepValidation(step);
    if (v.ok) return v.graph;
  }
  const id = /^[a-z0-9][a-z0-9_-]*$/i.test(step) ? step : "ajuste";
  return {
    version: 1,
    id: "ajuste-da-revisao",
    name: t("Ajuste da revisão"),
    entry: id,
    nodes: [
      {
        id,
        type: "agent",
        label: agent,
        role: agent,
        systemPrompt: t("Você ajusta o código conforme os comentários da revisão. Faça só o que foi pedido."),
        allowedTools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash"],
        permissionMode: "acceptEdits",
      },
    ],
    edges: [],
  };
}

export const useReview = create<ReviewState>((set, get) => ({
  runs: [],
  data: null,
  loading: false,
  error: null,
  file: null,
  mode: loadPref("malha.review.mode") === "split" ? "split" : "unified",
  reviewed: new Set(),
  comments: [],
  fixRunId: null,
  prComments: [],
  agentReview: null,
  agentName: "",
  agentRunId: null,
  accepted: new Set(),
  submitting: false,

  addPrComment: (c) => set({ prComments: [...get().prComments, c] }),
  removePrComment: (i) => set({ prComments: get().prComments.filter((_, k) => k !== i) }),
  toggleAccepted(i) {
    const next = new Set(get().accepted);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    set({ accepted: next });
  },
  async requestAgentReview(agent) {
    const d = get().data;
    if (d?.source.kind !== "pr") return;
    set({ error: null, agentReview: null, agentName: agent.name });
    try {
      const { runId } = await bridge.review.agentReview({ repo: d.source.repo, number: d.source.number, ...(agent.id ? { agentId: agent.id } : {}) });
      set({ agentRunId: runId });
      useUi.getState().notify({ kind: "info", text: t("{agent} está lendo o PR. Acompanhe em Atividades; os comentários aparecem aqui.", { agent: agent.name }) });
      onRunFinished(runId, async (e) => {
        if (get().agentRunId !== runId) return;
        const events = await bridge.history.events(runId).catch(() => []);
        const out = events.filter((x) => x.type === "node.finished" && x.nodeId === PR_REVIEWER).at(-1);
        const review = out?.type === "node.finished" ? parseAgentReview(out.output) : null;
        if (!review) {
          set({ agentRunId: null, error: e.status === "completed" ? t("O agente terminou sem uma revisão.") : t("A revisão do agente não terminou: {reason}", { reason: e.message ?? e.status }) });
          return;
        }
        const data = get().data;
        // Já vêm marcados os importantes e os de atenção que caem no diff
        const accepted = new Set(review.comments.map((c, i) => [c, i] as const).filter(([c]) => c.severity !== "baixa" && data && placeComment(data.review, c.path, c.line)).map(([, i]) => i));
        set({ agentRunId: null, agentReview: review, accepted });
      });
    } catch (err) {
      set({ error: errorText(err) });
    }
  },
  async submit(event, body) {
    const d = get().data;
    if (d?.source.kind !== "pr") return false;
    const review = get().agentReview;
    const placed: PrComment[] = get().prComments.map(({ path, line, side, body: text }) => ({ path, line, side, body: text }));
    const loose: string[] = [];
    if (review) {
      review.comments.forEach((c, i) => {
        if (!get().accepted.has(i)) return;
        const at = placeComment(d.review, c.path, c.line);
        if (at) placed.push({ path: c.path, line: at.line, side: at.side, body: agentCommentBody(c, get().agentName) });
        else loose.push(`${c.path}:${c.line} — ${c.text}`);
      });
    }
    set({ submitting: true, error: null });
    try {
      const { url } = await bridge.review.submitReview({ repo: d.source.repo, number: d.source.number, event, body, comments: placed, loose });
      set({ submitting: false, prComments: [], agentReview: null, accepted: new Set() });
      useUi.getState().notify({ kind: "info", text: t("Revisão enviada ao GitHub: {url}", { url }) });
      return true;
    } catch (err) {
      set({ submitting: false, error: errorText(err) });
      return false;
    }
  },

  async loadRuns() {
    try {
      set({ runs: await bridge.review.runs() });
    } catch (err) {
      set({ error: errorText(err) });
    }
  },

  async open(source) {
    set({ loading: true, error: null });
    try {
      const data = await bridge.review.open(source);
      const keep = get().data?.review.head === data.review.head;
      set({
        data,
        loading: false,
        file: keep && get().file && data.review.files.some((f) => f.path === get().file) ? get().file : (data.review.files[0]?.path ?? null),
        reviewed: loadReviewed(data.review.head),
        comments: keep ? get().comments : [],
        ...(keep ? {} : { prComments: [], agentReview: null, accepted: new Set<number>(), agentRunId: null }),
      });
    } catch (err) {
      set({ loading: false, error: errorText(err) });
    }
  },

  async reload() {
    const d = get().data;
    if (d) await get().open(d.source);
  },

  selectFile: (file) => set({ file }),
  setMode(mode) {
    savePref("malha.review.mode", mode);
    set({ mode });
  },

  toggleReviewed(path, hunk) {
    const d = get().data;
    if (!d) return;
    const next = new Set(get().reviewed);
    const k = `${path}#${hunk}`;
    if (next.has(k)) next.delete(k);
    else next.add(k);
    savePref(reviewedKey(d.review.head), JSON.stringify([...next]));
    set({ reviewed: next });
  },

  async reject(path, hunk) {
    const d = get().data;
    if (!d || d.source.kind !== "run") return;
    set({ loading: true, error: null });
    try {
      const data = await bridge.review.reject(d.source.runId, path, hunk);
      set({ data, loading: false, reviewed: loadReviewed(data.review.head), comments: get().comments.filter((c) => c.path !== path) });
    } catch (err) {
      set({ loading: false, error: errorText(err) });
    }
  },

  addComment: (c) => set({ comments: [...get().comments, c] }),
  removeComment: (i) => set({ comments: get().comments.filter((_, k) => k !== i) }),

  async requestFix(step) {
    const d = get().data;
    if (!d || d.source.kind !== "run") return;
    const mine = get().comments.filter((c) => c.step === step);
    if (!mine.length) return;
    const run = useRun.getState();
    run.expect();
    try {
      const { runId } = await bridge.review.fix({ runId: d.source.runId, graph: fixGraph(step, mine[0]!.agent, d.graphId), task: fixTask(mine) });
      run.adopt(runId);
      set({ fixRunId: runId, comments: get().comments.filter((c) => c.step !== step) });
      useUi.getState().notify({ kind: "info", text: t("{agent} está ajustando. A revisão atualiza quando terminar; acompanhe em Pipelines.", { agent: mine[0]!.agent }) });
    } catch (err) {
      run.giveUp();
      set({ error: errorText(err) });
    }
  },
}));

// Quando o ajuste termina (mesmo por trás de outra execução), a revisão mostra o resultado.
useReview.subscribe((s, prev) => {
  const id = s.fixRunId;
  if (!id || id === prev.fixRunId) return;
  onRunFinished(id, () => {
    if (useReview.getState().fixRunId !== id) return;
    useReview.setState({ fixRunId: null });
    void useReview.getState().reload();
  });
});

export type { ReviewFile, ReviewHunk };
