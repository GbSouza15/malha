import type { RunEvent } from "@malha/engine/types";
import { t } from "./i18n";
import { formatDuration } from "./report";

// O Fio do time: os passos da execução em frases curtas (quem fez o quê), na ordem em que aconteceram.

export type FioTone = "run" | "call" | "ok" | "err" | "wait";

export interface FioStep {
  key: string;
  ts: string;
  /** O id do nó de quem fez, ou null quando foi você. */
  nodeId: string | null;
  who: string;
  what: string;
  detail?: string;
  tone: FioTone;
}

/** Quem é quem: o nó "chat" é você; os outros, pelo nome do time (ou o próprio id, se não estiver mais no time). */
function nameOf(labels: Record<string, string>, nodeId: string): string {
  return nodeId === "chat" ? t("Você") : (labels[nodeId] ?? nodeId);
}

/** Os últimos `max` passos dos eventos, do mais antigo para o mais novo. */
export function fioSteps(events: readonly RunEvent[], labels: Record<string, string>, max = 12): FioStep[] {
  const out: FioStep[] = [];
  const you = t("Você");
  for (const e of events) {
    const key = `${e.runId}:${e.seq}`;
    const base = { key, ts: e.ts };
    switch (e.type) {
      case "node.started":
        if (e.nodeId === "chat") break;
        out.push({
          ...base,
          nodeId: e.nodeId,
          who: nameOf(labels, e.nodeId),
          what: t("começou"),
          tone: "run",
        });
        break;
      case "call.started":
        out.push({
          ...base,
          nodeId: e.from === "chat" ? null : e.from,
          who: nameOf(labels, e.from),
          what: t("chamou {name}", { name: nameOf(labels, e.to) }),
          detail: e.request,
          tone: "call",
        });
        break;
      case "call.finished":
        out.push({
          ...base,
          nodeId: e.to,
          who: nameOf(labels, e.to),
          what: e.ok
            ? t("respondeu a {name}", { name: nameOf(labels, e.from) })
            : t("não conseguiu responder a {name}", {
                name: nameOf(labels, e.from),
              }),
          detail: e.result,
          tone: e.ok ? "ok" : "err",
        });
        break;
      case "permission.requested":
        out.push({
          ...base,
          nodeId: e.nodeId,
          who: nameOf(labels, e.nodeId),
          what: t("pediu permissão: {tool}", { tool: e.tool }),
          detail: e.detail,
          tone: "wait",
        });
        break;
      case "permission.resolved":
        out.push({
          ...base,
          nodeId: null,
          who: you,
          what: e.allowed ? t("permitiu {tool}", { tool: e.tool }) : t("negou {tool}", { tool: e.tool }),
          detail: e.detail,
          tone: e.allowed ? "ok" : "err",
        });
        break;
      case "question.requested":
        out.push({
          ...base,
          nodeId: e.nodeId,
          who: nameOf(labels, e.nodeId),
          what: e.questions.length === 1 ? t("fez uma pergunta") : t("fez {n} perguntas", { n: e.questions.length }),
          detail: e.questions.map((q) => q.question).join("\n"),
          tone: "wait",
        });
        break;
      case "question.resolved":
        out.push({
          ...base,
          nodeId: null,
          who: you,
          what: e.skipped ? t("pulou a pergunta") : t("respondeu"),
          detail: e.answers.map((a) => `${a.question} → ${a.answer}`).join("\n"),
          tone: e.skipped ? "err" : "ok",
        });
        break;
      case "gate.requested":
        out.push({
          ...base,
          nodeId: e.nodeId,
          who: nameOf(labels, e.nodeId),
          what: t("espera sua decisão"),
          detail: e.prompt,
          tone: "wait",
        });
        break;
      case "gate.decided":
        out.push({
          ...base,
          nodeId: null,
          who: you,
          what: e.approved ? t("aprovou") : t("pediu ajustes"),
          detail: e.comment,
          tone: e.approved ? "ok" : "err",
        });
        break;
      case "note.delivered":
        out.push({
          ...base,
          nodeId: e.nodeId,
          who: nameOf(labels, e.nodeId),
          what: t("recebeu seu recado"),
          detail: e.text,
          tone: "call",
        });
        break;
      case "node.finished": {
        if (e.nodeId === "chat") break;
        const files = e.changes?.files.length ?? 0;
        out.push({
          ...base,
          nodeId: e.nodeId,
          who: nameOf(labels, e.nodeId),
          what:
            files > 0
              ? t("terminou: {n} arquivo(s) em {time}", {
                  n: files,
                  time: formatDuration(e.durationMs),
                })
              : t("terminou em {time}", { time: formatDuration(e.durationMs) }),
          detail: files > 0 ? e.changes!.files.map((f) => `${f.path}  +${f.additions} −${f.deletions}`).join("\n") : undefined,
          tone: "ok",
        });
        break;
      }
      case "node.failed":
        if (e.nodeId === "chat") break;
        out.push({
          ...base,
          nodeId: e.nodeId,
          who: nameOf(labels, e.nodeId),
          what: t("falhou"),
          detail: e.error,
          tone: "err",
        });
        break;
    }
  }
  return out.slice(-max);
}

/** "14:05": a hora do passo. */
export function stepTime(iso: string, locale?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}
