import type { FileRef, RunEvent } from "@malha/engine/types";
import { isReviewOutput } from "@malha/engine/review-loop";
import { outputText } from "./transcript";

// A conversa de grupo: o que cada agente do time disse num pedido, e para quem, a partir dos eventos da run.
// Uma mensagem por visita de agente que terminou (ou falhou); "para" é o próximo passo que o fluxo tomou.

export interface GroupMessage {
  key: string;
  nodeId: string;
  visit: number;
  /** O texto do agente (Markdown); na revisão com volta, o relatório e o que corrigir. */
  text: string;
  /** Para quem foi: outra etapa, "you" (voltou para você) ou nada ainda (rodando). */
  to?: string | "you";
  /** Revisão com volta: aprovou ou reprovou, e em qual volta. */
  review?: { approved: boolean; round: number };
  failed?: string;
  /** Um recado seu para este agente (chegou a ele nesta visita). */
  fromYou?: true;
  files: FileRef[];
  changedFiles: number;
}

/** As mensagens dos agentes de um pedido. `agents`: os ids das etapas que falam (o chat e o resto ficam de fora). */
export function groupMessages(events: readonly RunEvent[], agents: ReadonlySet<string>): GroupMessage[] {
  const out: GroupMessage[] = [];
  const rejections = new Map<string, number>();
  let waitingTo: GroupMessage | null = null;
  for (const e of events) {
    // Só a linha principal: chamadas e ramos paralelos ficam no relatório.
    if ("branch" in e && e.branch) continue;
    if (e.type === "edge.taken") {
      if (waitingTo && e.from === waitingTo.nodeId) waitingTo.to = e.to;
      waitingTo = null;
      continue;
    }
    if (e.type === "node.finished" && agents.has(e.nodeId)) {
      const review = isReviewOutput(e.output) ? e.output : null;
      let round = 0;
      if (review && !review.aprovado) {
        round = (rejections.get(e.nodeId) ?? 0) + 1;
        rejections.set(e.nodeId, round);
      }
      const m: GroupMessage = {
        key: `${e.nodeId}#${e.visit}#${out.length}`,
        nodeId: e.nodeId,
        visit: e.visit,
        text: outputText(e.output).trim(),
        ...(review ? { review: { approved: review.aprovado, round: review.aprovado ? rejections.get(e.nodeId) ?? 0 : round } } : {}),
        files: e.files ?? [],
        changedFiles: e.changes?.files.length ?? 0,
      };
      out.push(m);
      waitingTo = m;
      continue;
    }
    if (e.type === "note.delivered" && agents.has(e.nodeId)) {
      out.push({ key: `${e.nodeId}#${e.visit}#n${out.length}`, nodeId: e.nodeId, visit: e.visit, text: e.text, to: e.nodeId, fromYou: true, files: [], changedFiles: 0 });
      continue;
    }
    if (e.type === "node.failed" && agents.has(e.nodeId)) {
      out.push({ key: `${e.nodeId}#${e.visit}#f${out.length}`, nodeId: e.nodeId, visit: e.visit, text: "", failed: e.error, files: [], changedFiles: 0 });
      waitingTo = null;
      continue;
    }
    if (e.type === "run.finished") {
      // A última fala sem próximo passo voltou para você.
      if (waitingTo && !waitingTo.to) waitingTo.to = "you";
      waitingTo = null;
    }
  }
  return out;
}

/** Quantos arquivos o pedido mexeu (somando as etapas). */
export const changedFilesOf = (msgs: readonly GroupMessage[]) => msgs.reduce((n, m) => n + m.changedFiles, 0);
