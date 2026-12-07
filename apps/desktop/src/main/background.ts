// O Malha com a janela fechada: a bandeja mostra o andamento e uma notificação avisa quando uma sessão precisa de
// você ou termina. As regras (o que avisar e o texto) ficam em funções puras, testadas sem Electron.
import type { ActiveRunInfo } from "../shared/api";

export interface Attention {
  kind: "waiting" | "done" | "failed";
  runId: string;
  graphId: string;
  conversationId?: string;
  title: string;
  body: string;
}

/** As execuções que passaram a esperar por você desde a última lista (aprovação ou permissão nova). */
export function newlyWaiting(prev: ActiveRunInfo[], next: ActiveRunInfo[]): ActiveRunInfo[] {
  const before = new Map(prev.map((r) => [r.runId, r.waiting]));
  return next.filter((r) => r.waiting > 0 && (before.get(r.runId) ?? 0) < r.waiting);
}

const clip = (text: string, max = 80) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function waitingAttention(r: ActiveRunInfo): Attention {
  return {
    kind: "waiting",
    runId: r.runId,
    graphId: r.graphId,
    ...(r.conversationId ? { conversationId: r.conversationId } : {}),
    title: "Precisa de você",
    body: `${clip(r.name)}: uma permissão ou aprovação está esperando.`,
  };
}

/** O aviso de fim: só para o que terminou bem ou com erro (cancelar foi você mesmo). */
export function finishedAttention(info: { runId: string; name: string; graphId: string; conversationId?: string; status: string }): Attention | null {
  if (info.status === "cancelled") return null;
  const failed = info.status !== "completed";
  return {
    kind: failed ? "failed" : "done",
    runId: info.runId,
    graphId: info.graphId,
    ...(info.conversationId ? { conversationId: info.conversationId } : {}),
    title: failed ? "Parou com erro" : "Pronto",
    body: failed ? `${clip(info.name)}: o pedido parou antes de terminar.` : `${clip(info.name)}: o time terminou o pedido.`,
  };
}

/** A linha de estado da bandeja (dica e menu). */
export function trayStatus(list: ActiveRunInfo[]): string {
  if (!list.length) return "Nada rodando agora";
  const waiting = list.filter((r) => r.waiting > 0).length;
  const working = list.length - waiting;
  const parts = [working ? `${working} trabalhando` : "", waiting ? `${waiting} ${waiting === 1 ? "precisa" : "precisam"} de você` : ""].filter(Boolean);
  return parts.join(" · ");
}

/** Um agente de linha de comando (no terminal do Malha) parou depois de trabalhar: talvez esteja esperando você. */
export function terminalIdleAttention(p: { id: string; title: string; branch: string | null }): Attention {
  return {
    kind: "waiting",
    runId: p.id,
    graphId: "",
    title: `${clip(p.title, 40)} parou`,
    body: p.branch ? `Terminou ou está esperando você (na cópia ${clip(p.branch, 40)}).` : "Terminou ou está esperando você no terminal.",
  };
}
