import { create } from "zustand";
import type { GateDecision, GateRequest, RunEvent } from "@malha/engine/types";
import type { PermissionAnswer, PermissionPrompt, ResumeRunArgs, StartRunArgs } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { applyEvent, canResume, emptyView, viewFromEvents, type RunView } from "../lib/runview";
import { useUi } from "./ui";

export type { NodeRunStatus, RunUiStatus } from "../lib/runview";

interface RunState extends RunView {
  /** Pedidos de aprovação pendentes: ramos paralelos podem pedir ao mesmo tempo. A tela mostra o primeiro. */
  gates: GateRequest[];
  /** Pedidos de permissão dos agentes esperando resposta (o primeiro aparece na tela). */
  permissions: PermissionPrompt[];
  startError: string | null;

  start(args: StartRunArgs): Promise<boolean>;
  /** Continua a run mostrada (falha, cancelada ou interrompida) do ponto onde parou. */
  resume(args: ResumeRunArgs): Promise<boolean>;
  cancel(): Promise<void>;
  respondGate(decision: GateDecision): Promise<void>;
  respondPermission(answer: PermissionAnswer): Promise<void>;
  handleEvent(e: RunEvent): void;
  /** Uma run vai começar por outro caminho (um pedido do chat): acompanha desde o primeiro evento. */
  expect(): void;
  /** Liga a run esperada ao id que o processo principal devolveu (eventos podem chegar antes). */
  adopt(runId: string): void;
  /** O pedido não chegou a começar. */
  giveUp(): void;
  /** Mostra uma run gravada no histórico (somente leitura, até ser retomada). */
  openHistorical(events: RunEvent[]): void;
  clear(): void;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const useRun = create<RunState>((set, get) => ({
  ...emptyView,
  gates: [],
  permissions: [],
  startError: null,

  async start(args) {
    set({ ...emptyView, status: "running", gates: [], permissions: [], startError: null });
    try {
      const { runId } = await bridge.run.start(args);
      set((s) => ({ runId: s.runId ?? runId }));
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
    set({ status: "running", summary: null, gates: [], permissions: [], startError: null });
    try {
      await bridge.run.resume(args);
      return true;
    } catch (err) {
      set({ status: before.status, summary: before.summary, startError: errorText(err) });
      return false;
    }
  },

  async cancel() {
    const { runId } = get();
    if (runId) await bridge.run.cancel(runId);
  },

  async respondGate(decision) {
    // O pedido de gate já traz o runId a que pertence: não depende do estado local da UI.
    const [gate, ...rest] = get().gates;
    if (!gate) return;
    set({ gates: rest });
    try {
      await bridge.run.respondGate(gate.runId, gate.nodeId, decision);
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: t("Não foi possível enviar a decisão: {error}", { error: errorText(err) }) });
    }
  },

  async respondPermission(answer) {
    const [req, ...rest] = get().permissions;
    if (!req) return;
    set({ permissions: rest });
    try {
      await bridge.run.respondPermission(req.runId, req.requestId, answer);
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: t("Não foi possível enviar a resposta: {error}", { error: errorText(err) }) });
    }
  },

  handleEvent(e) {
    const s = get();
    // A UI acompanha uma run por vez; eventos de outra run (ou de uma run já encerrada) são ignorados.
    if (s.status !== "running") return;
    if (s.runId && s.runId !== e.runId) return;

    const next = applyEvent(s, e);
    // Um gate some quando o nó dele termina; todos somem quando a run acaba.
    const gates =
      e.type === "run.finished" ? [] : e.type === "node.finished" ? s.gates.filter((g) => g.nodeId !== e.nodeId) : s.gates;
    // Pedidos de permissão somem quando o nó termina ou falha (ex.: cancelado no meio da pergunta).
    const ended = e.type === "node.finished" || e.type === "node.failed" ? e.nodeId : null;
    const permissions = e.type === "run.finished" ? [] : ended ? s.permissions.filter((p) => p.nodeId !== ended) : s.permissions;
    set({ ...next, gates, permissions });
  },

  expect: () => set({ ...emptyView, status: "running", gates: [], permissions: [], startError: null }),
  adopt: (runId) => set((s) => ({ runId: s.runId ?? runId })),
  giveUp: () => set((s) => (s.runId ? {} : { status: "idle" })),

  openHistorical(events) {
    if (get().status === "running") return;
    set({ ...viewFromEvents(events), gates: [], permissions: [], startError: null });
  },

  clear: () => set({ ...emptyView, gates: [], permissions: [], startError: null }),
}));

let subscribed = false;
/** Liga a ponte aos stores uma única vez (seguro contra o StrictMode do React). */
export function initRunListeners(): void {
  if (subscribed) return;
  subscribed = true;
  bridge.run.onEvent((e) => useRun.getState().handleEvent(e));
  bridge.run.onGate((req) => useRun.setState((s) => ({ gates: [...s.gates, req] })));
  bridge.run.onPermission((req) =>
    useRun.setState((s) =>
      // Só da run acompanhada: um pedido de outra nunca seria fechado pelo run.finished dela.
      s.status === "running" && (!s.runId || s.runId === req.runId) ? { permissions: [...s.permissions, req] } : {},
    ),
  );
}
