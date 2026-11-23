import type { FileRef, RunEvent } from "@malha/engine/types";
import { isReviewOutput } from "@malha/engine/review-loop";
import { t } from "./i18n";

// A conversa de uma execução, para ler: a tarefa, o que cada agente recebeu e respondeu, e os pedidos entre eles.

export type TranscriptItem =
  | { kind: "task"; key: string; ts: string; text: string; attachments: FileRef[] }
  | { kind: "input"; key: string; ts: string; nodeId: string; visit: number; prompt: string; attachments: FileRef[] }
  | { kind: "output"; key: string; ts: string; nodeId: string; visit: number; text: string; files: FileRef[]; costUsd: number; durationMs: number }
  | { kind: "failed"; key: string; ts: string; nodeId: string; visit: number; error: string }
  | { kind: "call"; key: string; ts: string; callId: string; from: string; to: string; request: string }
  | { kind: "reply"; key: string; ts: string; callId: string; from: string; to: string; ok: boolean; result: string };

const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, null, 2));

/** O que um agente respondeu, em texto: a mensagem dele, ou as respostas campo a campo quando ele preenche perguntas. */
export function outputText(output: unknown): string {
  if (output === undefined || output === null) return "";
  if (typeof output === "string") return output;
  // Revisão com volta: o relatório como markdown e, se reprovou, o que voltou para corrigir.
  if (isReviewOutput(output)) {
    const fix = output.correcoes.trim();
    return output.aprovado || !fix ? output.relatorio : `${output.relatorio}\n\n## ${t("O que voltou para corrigir")}\n${fix}`;
  }
  if (typeof output === "object" && !Array.isArray(output)) {
    const o = output as Record<string, unknown>;
    if (typeof o.text === "string" && Object.keys(o).length === 1) return o.text;
    return Object.entries(o)
      .map(([k, v]) => (typeof v === "object" && v !== null ? `**${k}:**\n\`\`\`json\n${show(v)}\n\`\`\`` : `**${k}:** ${show(v)}`))
      .join("\n\n");
  }
  return show(output);
}

/**
 * Monta a conversa a partir dos eventos. Só entram as etapas que conversam (as que receberam um pedido, ou seja,
 * agentes e o chat com equipe). Com `nodeId`, fica só o que envolve aquela etapa.
 */
export function buildTranscript(events: readonly RunEvent[], nodeId?: string): TranscriptItem[] {
  const talkers = new Set<string>();
  for (const e of events) if (e.type === "node.input") talkers.add(e.nodeId);
  const mine = (id: string) => !nodeId || id === nodeId;
  const out: TranscriptItem[] = [];
  events.forEach((e, i) => {
    const key = `${i}`;
    switch (e.type) {
      case "run.started":
        if (!nodeId) out.push({ kind: "task", key, ts: e.ts, text: e.task, attachments: e.attachments ?? [] });
        break;
      case "node.input":
        if (mine(e.nodeId)) out.push({ kind: "input", key, ts: e.ts, nodeId: e.nodeId, visit: e.visit, prompt: e.prompt, attachments: e.attachments ?? [] });
        break;
      case "node.finished":
        if (talkers.has(e.nodeId) && mine(e.nodeId)) {
          out.push({ kind: "output", key, ts: e.ts, nodeId: e.nodeId, visit: e.visit, text: outputText(e.output), files: e.files ?? [], costUsd: e.costUsd, durationMs: e.durationMs });
        }
        break;
      case "node.failed":
        if (talkers.has(e.nodeId) && mine(e.nodeId)) out.push({ kind: "failed", key, ts: e.ts, nodeId: e.nodeId, visit: e.visit, error: e.error });
        break;
      case "call.started":
        if (mine(e.from) || mine(e.to)) out.push({ kind: "call", key, ts: e.ts, callId: e.callId, from: e.from, to: e.to, request: e.request });
        break;
      case "call.finished":
        if (mine(e.from) || mine(e.to)) out.push({ kind: "reply", key, ts: e.ts, callId: e.callId, from: e.from, to: e.to, ok: e.ok, result: e.result });
        break;
    }
  });
  return out;
}

export interface NodeResult {
  state: "running" | "ok" | "failed";
  text: string;
  files: FileRef[];
  error?: string;
}

/** O resultado mais recente de uma etapa na run mostrada (do fim para o começo: barato a cada evento). */
export function lastResult(events: readonly RunEvent[], nodeId: string): NodeResult | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (!("nodeId" in e) || e.nodeId !== nodeId) continue;
    if (e.type === "node.finished") return { state: "ok", text: outputText(e.output), files: e.files ?? [] };
    if (e.type === "node.failed") return { state: "failed", text: "", files: [], error: e.error };
    if (e.type === "node.started") return { state: "running", text: "", files: [] };
  }
  return null;
}

export const formatBytes = (n?: number) =>
  n === undefined ? "" : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
