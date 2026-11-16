import type { NodeChanges, RunEvent, WorkspaceInfo, FileRef, TokenUsage } from "@malha/engine/types";
import { addUsage } from "@malha/engine/usage";
import { t } from "./i18n";

// Funções puras que transformam o fluxo de eventos de uma run no que a interface mostra.
// Servem igual para uma run ao vivo (evento a evento) e para uma run reaberta do histórico.

/** "interrupted": estava rodando quando a run parou (cancelada ou falha em outro ponto). */
export type NodeRunStatus = "running" | "ok" | "failed" | "interrupted";
export type RunUiStatus = "idle" | "running" | "completed" | "failed" | "cancelled" | "interrupted";

export interface RunView {
  runId: string | null;
  status: RunUiStatus;
  events: RunEvent[];
  nodeStatus: Record<string, NodeRunStatus>;
  /** Última saída de cada nó. */
  outputs: Record<string, unknown>;
  /** Últimas linhas do que cada nó está fazendo (visita atual), para a janela do nó no canvas. */
  tail: Record<string, LiveLine[]>;
  costUsd: number;
  /** Tokens somados das etapas (só as que informam). */
  usage?: TokenUsage;
  /** Motivo da falha, quando houver. */
  summary: string | null;
  /** Worktree git da run, se ela foi isolada. */
  workspace?: WorkspaceInfo;
  /** "active": o worktree ainda existe e pode ser integrado ou descartado. */
  workspaceState: "none" | "active" | "integrated" | "discarded";
}

export interface LiveLine {
  kind: "text" | "tool" | "error";
  text: string;
}

/** Quantas linhas cada nó guarda; a janela mostra só as últimas que couberem. */
const TAIL_MAX = 30;

function pushTail(tail: Record<string, LiveLine[]>, nodeId: string, kind: LiveLine["kind"], text: string) {
  const lines = text
    .split(/\r?\n/)
    .map((t) => t.trimEnd())
    .filter((t) => t.trim() !== "")
    .map((t) => ({ kind, text: t }));
  if (lines.length === 0) return tail;
  return { ...tail, [nodeId]: [...(tail[nodeId] ?? []), ...lines].slice(-TAIL_MAX) };
}

/** O que um comando imprimiu (stdout, senão stderr), para a janela dele mostrar depois de rodar. */
function commandText(output: unknown): string {
  if (!output || typeof output !== "object") return "";
  const { stdout, stderr } = output as { stdout?: unknown; stderr?: unknown };
  if (typeof stdout === "string" && stdout.trim()) return stdout;
  return typeof stderr === "string" ? stderr : "";
}

const stopRunning = (s: Record<string, NodeRunStatus>): Record<string, NodeRunStatus> =>
  Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v === "running" ? "interrupted" : v]));

export const emptyView: RunView = {
  runId: null,
  status: "idle",
  events: [],
  nodeStatus: {},
  outputs: {},
  tail: {},
  costUsd: 0,
  // Explícito: o estado da run é mesclado, e um campo ausente levaria os tokens da run anterior
  usage: undefined,
  summary: null,
  workspaceState: "none",
};

export function applyEvent(v: RunView, e: RunEvent): RunView {
  const events = [...v.events, e];
  switch (e.type) {
    case "run.started":
      return { ...v, events, runId: e.runId, status: "running", workspace: e.workspace, workspaceState: e.workspace ? "active" : "none" };
    case "workspace.integrated":
      return { ...v, events, workspaceState: "integrated" };
    case "workspace.discarded":
      return { ...v, events, workspaceState: "discarded" };
    case "run.resumed":
      return { ...v, events, runId: e.runId, status: "running", summary: null };
    case "node.started":
      return { ...v, events, nodeStatus: { ...v.nodeStatus, [e.nodeId]: "running" }, tail: { ...v.tail, [e.nodeId]: [] } };
    case "node.progress":
      return { ...v, events, tail: pushTail(v.tail, e.nodeId, e.kind, relativizePaths(e.text, runCwd(v.events))) };
    case "node.finished":
      return {
        ...v,
        events,
        nodeStatus: { ...v.nodeStatus, [e.nodeId]: "ok" },
        outputs: { ...v.outputs, [e.nodeId]: e.output },
        costUsd: v.costUsd + e.costUsd,
        usage: addUsage(v.usage, e.usage),
        // Etapas sem passos ao vivo (comandos) mostram o que imprimiram.
        tail: v.tail[e.nodeId]?.length ? v.tail : pushTail(v.tail, e.nodeId, "text", commandText(e.output)),
      };
    case "node.failed":
      return { ...v, events, nodeStatus: { ...v.nodeStatus, [e.nodeId]: "failed" }, tail: pushTail(v.tail, e.nodeId, "error", e.error) };
    case "run.finished":
      return {
        ...v,
        events,
        // Um nó que ainda constava como rodando foi interrompido: não pode continuar com spinner.
        nodeStatus: stopRunning(v.nodeStatus),
        status: e.status,
        costUsd: e.costUsd,
        summary: e.reason ? `${e.reason}${e.message ? `: ${e.message}` : ""}` : null,
      };
    default:
      return { ...v, events };
  }
}

/** Visão de uma run já gravada. Sem `run.finished`, ela foi interrompida (o app fechou no meio). */
export function viewFromEvents(events: RunEvent[]): RunView {
  const view = [...events].sort((a, b) => a.seq - b.seq).reduce(applyEvent, emptyView);
  if (view.status === "running") {
    // O nó que estava rodando não terminou: não deve parecer ativo.
    return { ...view, status: "interrupted", nodeStatus: stopRunning(view.nodeStatus), summary: t("a execução foi interrompida") };
  }
  return view;
}

export const isResumable = (status: RunUiStatus) => status === "failed" || status === "cancelled" || status === "interrupted";

/** Retomar também exige que o worktree da run ainda exista (integrar ou descartar o encerra de vez). */
export const canResume = (v: Pick<RunView, "status" | "workspaceState">) =>
  isResumable(v.status) && v.workspaceState !== "integrated" && v.workspaceState !== "discarded";

/** Ramo → nó em que ele começou, para dar nomes legíveis aos ramos nos logs. */
export function branchTargets(events: RunEvent[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of events) {
    if (e.type === "fork.started") for (const b of e.branches) out[b.branchId] = b.to;
    if (e.type === "call.started") out[e.callId] = t("{to}, chamado por {from}", { to: e.to, from: e.from });
  }
  return out;
}

// ── Linha do tempo por nó ───────────────────────────────────────────────

export interface VisitInfo {
  visit: number;
  state: "running" | "ok" | "failed" | "interrupted";
  startedAt: string;
  durationMs?: number;
  costUsd: number;
  usage?: TokenUsage;
  progress: Array<{ kind: "text" | "tool"; text: string }>;
  output?: unknown;
  changes?: NodeChanges;
  error?: string;
  /** O pedido que o agente recebeu e os anexos. */
  input?: string;
  attachments?: FileRef[];
  /** Arquivos e imagens que ele entregou. */
  files?: FileRef[];
}

/**
 * Agrupa os eventos por nó: cada visita com seus passos, saída, custo e mudanças em arquivos.
 * `runActive` diz se a run ainda está executando; uma visita "rodando" numa run parada foi interrompida.
 */
export function buildTimeline(events: RunEvent[], runActive: boolean): Record<string, VisitInfo[]> {
  const out: Record<string, VisitInfo[]> = {};
  const last = (nodeId: string, visit: number) => out[nodeId]?.findLast((v) => v.visit === visit);

  for (const e of events) {
    if (e.type === "node.started") {
      (out[e.nodeId] ??= []).push({ visit: e.visit, state: "running", startedAt: e.ts, costUsd: 0, progress: [] });
    } else if (e.type === "node.input") {
      const v = last(e.nodeId, e.visit);
      if (v) Object.assign(v, { input: e.prompt, attachments: e.attachments });
    } else if (e.type === "node.progress") {
      last(e.nodeId, e.visit)?.progress.push({ kind: e.kind, text: e.text });
    } else if (e.type === "node.finished") {
      const v = last(e.nodeId, e.visit);
      if (v) Object.assign(v, { state: "ok", durationMs: e.durationMs, costUsd: e.costUsd, usage: e.usage, output: e.output, changes: e.changes, files: e.files });
    } else if (e.type === "node.failed") {
      const v = last(e.nodeId, e.visit);
      if (v) Object.assign(v, { state: "failed", error: e.error });
    }
  }
  if (!runActive) {
    for (const visits of Object.values(out)) for (const v of visits) if (v.state === "running") v.state = "interrupted";
  }
  return out;
}

// ── Diff ────────────────────────────────────────────────────────────────

export interface DiffFile {
  header: string;
  path: string;
  lines: string[];
}

/** Separa um patch unificado do git em arquivos (cada um com suas linhas). */
export function splitPatch(patch: string): DiffFile[] {
  const files: DiffFile[] = [];
  for (const chunk of patch.split(/^(?=diff --git )/m)) {
    if (!chunk.startsWith("diff --git ")) continue;
    const lines = chunk.replace(/\n$/, "").split("\n");
    const header = lines[0]!;
    const m = header.match(/^diff --git a\/(.+) b\/(.+)$/);
    files.push({ header, path: m ? m[2]! : header, lines: lines.slice(1) });
  }
  return files;
}

export type DiffLineKind = "add" | "del" | "hunk" | "meta" | "ctx";

export function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+++") || line.startsWith("---") || /^(index|new file|deleted file|old mode|new mode|similarity|rename|Binary)/.test(line)) return "meta";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "ctx";
}

// ── Caminhos ────────────────────────────────────────────────────────────

/** Pasta de trabalho da run (do evento de início), para encurtar caminhos na tela. */
export function runCwd(events: RunEvent[]): string | undefined {
  const started = events.find((e) => e.type === "run.started");
  return started?.type === "run.started" ? started.cwd : undefined;
}

/** Remove o prefixo da pasta de trabalho dos caminhos citados no texto (aceita \ e / como separador). */
export function relativizePaths(text: string, cwd: string | undefined): string {
  if (!cwd) return text;
  const bare = cwd.replace(/[\\/]+$/, "");
  const variants = new Set([bare, bare.replaceAll("\\", "/"), bare.replaceAll("/", "\\")]);
  let out = text;
  for (const v of variants) for (const sep of ["\\", "/"]) out = out.split(v + sep).join("");
  return out;
}
