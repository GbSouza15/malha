import type { FileRef, RunEvent } from "@malha/engine/types";
import { isReviewOutput } from "@malha/engine/review-loop";
import { outputText } from "./transcript";

// A conversa de grupo: o que cada agente do time disse num pedido, e para quem, a partir dos eventos da run.
// Quem conversa com você (o "narrador", o Dev) fala ao vivo: cada texto dele vira uma fala, e as ferramentas que ele
// usa entre uma fala e outra viram uma linha de passos. Os outros falam uma vez por visita (ou por chamada).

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
  /** Um pedido deste agente a outro (ligação "pode chamar"): `to` é quem foi chamado. */
  call?: true;
  /** Ferramentas que o narrador usou entre duas falas (em vez de texto). */
  steps?: string[];
  /** Um aviso do app no meio do trabalho (ex.: o plano acabou e outra fonte de IA continuou). */
  notice?: string;
  /** Perguntas de múltipla escolha que você respondeu (vazio = pulou). */
  answered?: Array<{ question: string; answer: string }>;
  /** Fala ao vivo de quem conversa com você. */
  live?: true;
  files: FileRef[];
  changedFiles: number;
}

const isCall = (branch: string | undefined) => !!branch && branch.startsWith("call:");

/**
 * As mensagens dos agentes de um pedido. `agents`: os ids das etapas que falam (o chat e o resto ficam de fora).
 * `narrators`: quem fala ao vivo com você (cada texto e os passos entre eles).
 */
export function groupMessages(events: readonly RunEvent[], agents: ReadonlySet<string>, narrators: ReadonlySet<string> = new Set()): GroupMessage[] {
  const out: GroupMessage[] = [];
  const rejections = new Map<string, number>();
  // Quem chamou, por chamada: a resposta do chamado volta para ele.
  const callers = new Map<string, string>();
  // A última fala ao vivo de cada visita do narrador (o texto final costuma repetir ela).
  const lastSaid = new Map<string, GroupMessage>();
  let waitingTo: GroupMessage | null = null;
  const key = (suffix: string) => `${suffix}#${out.length}`;

  for (const e of events) {
    const branch = "branch" in e ? e.branch : undefined;
    // Ramos paralelos ficam no relatório; chamadas entre agentes aparecem na conversa.
    if (branch && !isCall(branch)) continue;

    if (e.type === "call.started") {
      callers.set(e.callId, e.from);
      if (agents.has(e.from)) out.push({ key: key(`${e.callId}#pedido`), nodeId: e.from, visit: 0, text: e.request, to: e.to, call: true, files: [], changedFiles: 0 });
      continue;
    }
    if (e.type === "edge.taken") {
      if (branch) continue;
      if (waitingTo && e.from === waitingTo.nodeId) waitingTo.to = e.to;
      waitingTo = null;
      continue;
    }
    if (e.type === "node.progress" && e.kind === "notice") {
      if (agents.has(e.nodeId)) out.push({ key: key(`${e.nodeId}#${e.visit}#aviso`), nodeId: e.nodeId, visit: e.visit, text: "", notice: e.text, files: [], changedFiles: 0 });
      continue;
    }
    if (e.type === "node.progress" && !branch && narrators.has(e.nodeId)) {
      const last = out.at(-1);
      if (e.kind === "tool") {
        if (last?.steps && last.nodeId === e.nodeId && last.visit === e.visit) last.steps.push(e.text);
        else out.push({ key: key(`${e.nodeId}#${e.visit}#passos`), nodeId: e.nodeId, visit: e.visit, text: "", steps: [e.text], files: [], changedFiles: 0 });
      } else {
        const m: GroupMessage = { key: key(`${e.nodeId}#${e.visit}#fala`), nodeId: e.nodeId, visit: e.visit, text: e.text.trim(), live: true, files: [], changedFiles: 0 };
        out.push(m);
        lastSaid.set(`${e.nodeId}#${e.visit}`, m);
      }
      continue;
    }
    if (e.type === "node.finished" && agents.has(e.nodeId)) {
      const text = outputText(e.output).trim();
      const files = e.files ?? [];
      const changedFiles = e.changes?.files.length ?? 0;
      // O narrador já disse o texto final ao vivo: a fala dele ganha os arquivos, sem repetir.
      const said = !branch && narrators.has(e.nodeId) ? lastSaid.get(`${e.nodeId}#${e.visit}`) : undefined;
      if (said && sameText(said.text, text)) {
        said.text = text;
        said.files = files;
        said.changedFiles = changedFiles;
        waitingTo = said;
        continue;
      }
      const review = isReviewOutput(e.output) ? e.output : null;
      let round = 0;
      if (review && !review.aprovado) {
        round = (rejections.get(e.nodeId) ?? 0) + 1;
        rejections.set(e.nodeId, round);
      }
      const caller = branch ? callers.get(branch) : undefined;
      const m: GroupMessage = {
        key: key(`${e.nodeId}#${e.visit}`),
        nodeId: e.nodeId,
        visit: e.visit,
        text,
        ...(caller ? { to: caller } : {}),
        ...(review ? { review: { approved: review.aprovado, round: review.aprovado ? (rejections.get(e.nodeId) ?? 0) : round } } : {}),
        files,
        changedFiles,
      };
      out.push(m);
      if (!branch) waitingTo = m;
      continue;
    }
    if (e.type === "note.delivered" && agents.has(e.nodeId)) {
      // Para quem conversa com você é só a próxima mensagem; para um chamado, um recado.
      const toLive = !branch && narrators.has(e.nodeId);
      out.push({ key: key(`${e.nodeId}#${e.visit}#n`), nodeId: e.nodeId, visit: e.visit, text: e.text, ...(toLive ? {} : { to: e.nodeId }), fromYou: true, files: [], changedFiles: 0 });
      continue;
    }
    if (e.type === "question.resolved" && agents.has(e.nodeId)) {
      out.push({ key: key(`${e.nodeId}#${e.visit}#q`), nodeId: e.nodeId, visit: e.visit, text: "", answered: e.skipped ? [] : e.answers, files: [], changedFiles: 0 });
      continue;
    }
    if (e.type === "node.failed" && agents.has(e.nodeId)) {
      out.push({ key: key(`${e.nodeId}#${e.visit}#f`), nodeId: e.nodeId, visit: e.visit, text: "", failed: e.error, files: [], changedFiles: 0 });
      if (!branch) waitingTo = null;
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

/** A fala ao vivo é o texto final? A longa chega cortada no fim com "…" (o motor guarda só o começo). */
const sameText = (said: string, text: string) => said === text || (said.length > 1000 && said.endsWith("…") && text.startsWith(said.slice(0, -1).trimEnd()));

/** Quantos arquivos o pedido mexeu (somando as etapas). */
export const changedFilesOf = (msgs: readonly GroupMessage[]) => msgs.reduce((n, m) => n + m.changedFiles, 0);
