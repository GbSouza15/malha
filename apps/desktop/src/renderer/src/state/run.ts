import { create } from "zustand";
import type { GateDecision, GateRequest, RunEvent } from "@malha/engine/types";
import type { PermissionAnswer, PermissionPrompt, QuestionPrompt, ResumeRunArgs, StartRunArgs } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { applyEvent, canResume, emptyView, viewFromEvents, type RunView } from "../lib/runview";
import { useUi } from "./ui";

export type { NodeRunStatus, RunUiStatus } from "../lib/runview";

// Várias execuções podem rodar ao mesmo tempo. Este store mostra UMA delas (a do canvas, do painel e do chat):
// as outras seguem por trás e aparecem em Atividades. Os pedidos de aprovação e de permissão, ao contrário, são
// de TODAS: nenhuma execução fica esperando você sem você saber.

interface RunState extends RunView {
  /** Pedidos de aprovação pendentes de qualquer execução (ramos paralelos podem pedir ao mesmo tempo). */
  gates: GateRequest[];
  /** Pedidos de permissão dos agentes, de qualquer execução. */
  permissions: PermissionPrompt[];
  /** Perguntas de múltipla escolha dos agentes, de qualquer execução. */
  questions: QuestionPrompt[];
  startError: string | null;

  start(args: StartRunArgs): Promise<boolean>;
  /** Continua a run mostrada (falha, cancelada ou interrompida) do ponto onde parou. */
  resume(args: ResumeRunArgs): Promise<boolean>;
  /** Para a run mostrada (ou a indicada). */
  cancel(runId?: string): Promise<void>;
  /** Responde a um pedido (o primeiro da fila, se nenhum for indicado). */
  respondGate(decision: GateDecision, gate?: GateRequest): Promise<void>;
  respondPermission(answer: PermissionAnswer, req?: PermissionPrompt): Promise<void>;
  /** As respostas pelo texto de cada pergunta; null = pular. */
  respondQuestion(answers: Record<string, string> | null, req: QuestionPrompt): Promise<void>;
  handleEvent(e: RunEvent): void;
  /** Uma run vai começar por outro caminho (um pedido do chat): acompanha desde o primeiro evento. */
  expect(): void;
  /** Liga a run esperada ao id que o processo principal devolveu (eventos podem chegar antes). */
  adopt(runId: string): void;
  /** O pedido não chegou a começar. */
  giveUp(): void;
  /** Passa a mostrar uma execução em andamento (o que já aconteceu e o que vier). */
  focus(runId: string): Promise<void>;
  /** Mostra uma run gravada no histórico (somente leitura, até ser retomada). As em andamento seguem por trás. */
  openHistorical(events: RunEvent[]): void;
  clear(): void;
}

// Pedidos cuja resposta está a caminho (evita responder duas vezes com dois cliques).
const answering = new Set<GateRequest | PermissionPrompt | QuestionPrompt>();

// Ao trocar a execução mostrada, os eventos que chegam enquanto o histórico dela é lido ficam guardados aqui.
let focusing: { runId: string; buffer: RunEvent[] } | null = null;
// Quem quer saber quando uma execução termina (mesmo se ela não estiver na tela).
type FinishedEvent = RunEvent & { type: "run.finished" };
const finishWatchers = new Map<string, Array<(e: FinishedEvent) => void>>();
const recentlyFinished = new Map<string, FinishedEvent>();

/** Chama `cb` quando a execução termina, esteja ela na tela ou não (na hora, se já terminou). */
export function onRunFinished(runId: string, cb: (e: FinishedEvent) => void): void {
  const done = recentlyFinished.get(runId);
  if (done) return cb(done);
  finishWatchers.set(runId, [...(finishWatchers.get(runId) ?? []), cb]);
}

/** Os pedidos que a conversa mostra (da execução na tela) e os que vão para as janelas (todos os outros). */
export const asksOf = (s: Pick<RunState, "runId" | "gates" | "permissions"> & { questions?: QuestionPrompt[] }, inChat: boolean) => {
  const mine = <T extends { runId: string }>(x: T) => inChat && x.runId === s.runId;
  const questions = s.questions ?? [];
  return {
    chatGate: s.gates.find(mine),
    chatPermission: s.permissions.find(mine),
    chatQuestion: questions.find(mine),
    windowGates: s.gates.filter((x) => !mine(x)),
    windowPermissions: s.permissions.filter((x) => !mine(x)),
    windowQuestions: questions.filter((x) => !mine(x)),
  };
};

export const useRun = create<RunState>((set, get) => ({
  ...emptyView,
  gates: [],
  permissions: [],
  questions: [],
  startError: null,

  async start(args) {
    // A run mostrada antes (se ainda roda) segue por trás; os pedidos dela continuam na fila.
    focusing = null;
    set({ ...emptyView, status: "running", startError: null });
    try {
      const { runId } = await bridge.run.start(args);
      get().adopt(runId);
      return true;
    } catch (err) {
      set({ status: "idle", startError: errorText(err) });
      return false;
    }
  },

  async resume(args) {
    const before = get();
    if (!canResume(before)) return false;
    // Mantém o histórico de eventos: os novos entram na sequência da mesma run.
    set({ status: "running", summary: null, startError: null });
    try {
      await bridge.run.resume(args);
      return true;
    } catch (err) {
      set({ status: before.status, summary: before.summary, startError: errorText(err) });
      return false;
    }
  },

  async cancel(runId) {
    const id = runId ?? get().runId;
    if (id) await bridge.run.cancel(id);
  },

  async respondGate(decision, which) {
    // O pedido de gate já traz o runId a que pertence: não depende de qual run está na tela.
    const gate = which ?? get().gates[0];
    if (!gate || answering.has(gate)) return;
    // Só sai da fila depois de entregue: se a resposta falhar, o pedido continua lá para responder de novo.
    answering.add(gate);
    try {
      await bridge.run.respondGate(gate.runId, gate.nodeId, decision);
      set((s) => ({ gates: s.gates.filter((g) => g !== gate) }));
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: t("Não foi possível enviar a decisão: {error}", { error: errorText(err) }) });
    } finally {
      answering.delete(gate);
    }
  },

  async respondPermission(answer, which) {
    const req = which ?? get().permissions[0];
    if (!req || answering.has(req)) return;
    answering.add(req);
    try {
      await bridge.run.respondPermission(req.runId, req.requestId, answer);
      set((s) => ({ permissions: s.permissions.filter((p) => p !== req) }));
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: t("Não foi possível enviar a resposta: {error}", { error: errorText(err) }) });
    } finally {
      answering.delete(req);
    }
  },

  async respondQuestion(answers, req) {
    if (answering.has(req)) return;
    answering.add(req);
    try {
      await bridge.run.respondQuestion(req.runId, req.requestId, answers);
      set((s) => ({ questions: s.questions.filter((q) => q !== req) }));
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: t("Não foi possível enviar a resposta: {error}", { error: errorText(err) }) });
    } finally {
      answering.delete(req);
    }
  },

  handleEvent(e) {
    // Os pedidos de qualquer run somem quando o nó deles termina (ou a run acaba).
    const s = get();
    const ended = e.type === "node.finished" || e.type === "node.failed" ? e.nodeId : null;
    const finished = e.type === "run.finished";
    if (finished || ended) {
      const gates = s.gates.filter((g) => g.runId !== e.runId || (!finished && g.nodeId !== ended));
      const permissions = s.permissions.filter((p) => p.runId !== e.runId || (!finished && p.nodeId !== ended));
      const questions = s.questions.filter((q) => q.runId !== e.runId || (!finished && q.nodeId !== ended));
      if (gates.length !== s.gates.length || permissions.length !== s.permissions.length || questions.length !== s.questions.length) set({ gates, permissions, questions });
    }
    if (finished) {
      recentlyFinished.set(e.runId, e);
      if (recentlyFinished.size > 50) recentlyFinished.delete(recentlyFinished.keys().next().value!);
      const watchers = finishWatchers.get(e.runId);
      finishWatchers.delete(e.runId);
      watchers?.forEach((cb) => cb(e));
    }

    if (focusing?.runId === e.runId) {
      focusing.buffer.push(e);
      return;
    }
    // A tela acompanha uma run; eventos das outras seguem para Atividades.
    const now = get();
    if (now.status !== "running") return;
    if (now.runId && now.runId !== e.runId) return;
    // Esperando a run que acabou de pedir: ela se apresenta pelo run.started (eventos soltos são das outras)
    if (!now.runId && e.type !== "run.started") return;
    set(applyEvent(now, e));
  },

  expect: () => {
    focusing = null;
    set({ ...emptyView, status: "running", startError: null });
  },
  adopt: (runId) => {
    const s = get();
    // Outra run começou no mesmo instante e foi tomada por esta: mostra a certa
    if (s.runId && s.runId !== runId) void get().focus(runId);
    else set({ runId });
  },
  giveUp: () => set((s) => (s.runId ? {} : { status: "idle" })),

  async focus(runId) {
    if (get().runId === runId && get().status === "running") return;
    focusing = { runId, buffer: [] };
    set({ ...emptyView, runId, status: "running", startError: null });
    let events: RunEvent[] = [];
    try {
      events = await bridge.history.events(runId);
    } catch {
      /* sem histórico, segue com o que chegar */
    }
    const f = focusing as { runId: string; buffer: RunEvent[] } | null;
    if (f?.runId !== runId) return; // trocou de novo no meio
    focusing = null;
    const seen = new Set(events.map((e) => e.seq));
    const all = [...events, ...f.buffer.filter((e) => !seen.has(e.seq))].sort((a, b) => a.seq - b.seq);
    // Ainda roda: reconstrói sem marcar como interrompida
    const view = all.reduce(applyEvent, { ...emptyView, runId, status: "running" as const });
    set({ ...view, runId, startError: null });
  },

  openHistorical(events) {
    focusing = null;
    set({ ...viewFromEvents(events), startError: null });
  },

  clear: () => {
    focusing = null;
    set({ ...emptyView, startError: null });
  },
}));

let subscribed = false;
/** Liga a ponte aos stores uma única vez (seguro contra o StrictMode do React). */
export function initRunListeners(): void {
  if (subscribed) return;
  subscribed = true;
  bridge.run.onEvent((e) => useRun.getState().handleEvent(e));
  bridge.run.onGate((req) => useRun.setState((s) => ({ gates: [...s.gates, req] })));
  bridge.run.onPermission((req) => useRun.setState((s) => ({ permissions: [...s.permissions, req] })));
  bridge.run.onQuestion((req) => useRun.setState((s) => ({ questions: [...s.questions, req] })));
  // Respondido no entalhe (ou em outra tela): some daqui também
  bridge.notch.onAskResolved((r) =>
    useRun.setState((s) =>
      r.kind === "gate"
        ? { gates: s.gates.filter((g) => g.runId !== r.runId || g.nodeId !== r.id) }
        : r.kind === "question"
          ? { questions: s.questions.filter((q) => q.runId !== r.runId || q.requestId !== r.id) }
          : { permissions: s.permissions.filter((p) => p.runId !== r.runId || p.requestId !== r.id) },
    ),
  );
}
