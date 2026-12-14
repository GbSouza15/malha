import { create } from "zustand";
import type { AppScanResult, CodeScanResult, SecurityFinding, ZapProgressPhase } from "../../../shared/security";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";

// Aba Segurança: o último resultado de cada lado (código e app) por projeto, o que está rodando e o andamento.

type Side = "code" | "app";

interface SecurityState {
  code: Record<string, CodeScanResult>;
  app: Record<string, AppScanResult>;
  /** O que está rodando em cada projeto. */
  busy: Record<string, Side>;
  error: Record<string, Partial<Record<Side, string>>>;
  /** A última linha do andamento, por projeto. */
  line: Record<string, string>;
  /** O andamento da conferência do ZAP em curso, por projeto. */
  phases: Record<string, ZapProgressPhase[]>;
  /** Testes da aba Tráfego que viraram achado, por projeto. */
  manual: Record<string, SecurityFinding[]>;
  addManual(projectId: string, findings: SecurityFinding[]): void;
  scanCode(projectId: string, conversationId: string | null, analyze: boolean): Promise<void>;
  scanApp(projectId: string, url: string, active: boolean): Promise<void>;
  cancel(projectId: string): Promise<void>;
}

const without = <T,>(r: Record<string, T>, key: string) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== key)) as Record<string, T>;

export const useSecurity = create<SecurityState>((set, get) => {
  const run = async <R,>(projectId: string, side: Side, fn: () => Promise<R>, keep: (r: R) => void) => {
    if (get().busy[projectId]) return;
    set((s) => ({ busy: { ...s.busy, [projectId]: side }, error: { ...s.error, [projectId]: { ...s.error[projectId], [side]: undefined } } }));
    try {
      keep(await fn());
    } catch (err) {
      set((s) => ({ error: { ...s.error, [projectId]: { ...s.error[projectId], [side]: errorText(err) } } }));
    } finally {
      set((s) => ({ busy: without(s.busy, projectId), line: without(s.line, projectId), phases: without(s.phases, projectId) }));
    }
  };
  bridge.security.onLog((e) =>
    set((s) => ({
      ...(e.line ? { line: { ...s.line, [e.projectId]: e.line } } : {}),
      ...(e.phases ? { phases: { ...s.phases, [e.projectId]: e.phases } } : {}),
      ...(e.code ? { code: { ...s.code, [e.projectId]: e.code } } : {}),
      ...(e.app ? { app: { ...s.app, [e.projectId]: e.app } } : {}),
    })),
  );
  return {
    code: {},
    app: {},
    busy: {},
    error: {},
    line: {},
    phases: {},
    manual: {},
    addManual: (projectId, findings) =>
      set((s) => {
        const old = (s.manual[projectId] ?? []).filter((f) => !findings.some((n) => n.id === f.id));
        return { manual: { ...s.manual, [projectId]: [...findings, ...old] } };
      }),
    scanCode: (projectId, conversationId, analyze) =>
      run(projectId, "code", () => bridge.security.code(projectId, conversationId, analyze), (r) => set((s) => ({ code: { ...s.code, [projectId]: r } }))),
    scanApp: (projectId, url, active) => run(projectId, "app", () => bridge.security.app(projectId, url, active), (r) => set((s) => ({ app: { ...s.app, [projectId]: r } }))),
    cancel: (projectId) => bridge.security.cancel(projectId),
  };
});
