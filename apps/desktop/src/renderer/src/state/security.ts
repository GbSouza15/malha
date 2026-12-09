import { create } from "zustand";
import type { AppScanResult, CodeScanResult } from "../../../shared/security";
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
      set((s) => ({ busy: without(s.busy, projectId), line: without(s.line, projectId) }));
    }
  };
  bridge.security.onLog((e) => set((s) => ({ line: { ...s.line, [e.projectId]: e.line } })));
  return {
    code: {},
    app: {},
    busy: {},
    error: {},
    line: {},
    scanCode: (projectId, conversationId, analyze) =>
      run(projectId, "code", () => bridge.security.code(projectId, conversationId, analyze), (r) => set((s) => ({ code: { ...s.code, [projectId]: r } }))),
    scanApp: (projectId, url, active) => run(projectId, "app", () => bridge.security.app(projectId, url, active), (r) => set((s) => ({ app: { ...s.app, [projectId]: r } }))),
    cancel: (projectId) => bridge.security.cancel(projectId),
  };
});
