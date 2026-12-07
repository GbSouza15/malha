import { describe, expect, it } from "vitest";
import type { ActiveRunInfo } from "../shared/api";
import { finishedAttention, newlyWaiting, trayStatus, waitingAttention } from "./background";

const run = (runId: string, waiting: number, extra: Partial<ActiveRunInfo> = {}): ActiveRunInfo => ({
  runId,
  graphId: "squad-p1",
  name: `Sessão ${runId}`,
  labels: {},
  task: "",
  cwd: "C:/p",
  startedAt: "2026-12-07T10:00:00Z",
  waiting,
  ...extra,
});

describe("bandeja", () => {
  it("avisa só quando uma execução passa a esperar (ou espera mais)", () => {
    expect(newlyWaiting([], [run("a", 0)])).toEqual([]);
    expect(newlyWaiting([run("a", 0)], [run("a", 1)]).map((r) => r.runId)).toEqual(["a"]);
    expect(newlyWaiting([run("a", 1)], [run("a", 1)])).toEqual([]);
    expect(newlyWaiting([run("a", 1)], [run("a", 2)]).map((r) => r.runId)).toEqual(["a"]);
    expect(newlyWaiting([], [run("b", 1)]).map((r) => r.runId)).toEqual(["b"]);
  });

  it("monta o aviso com a conversa para abrir a sessão certa", () => {
    const a = waitingAttention(run("a", 1, { conversationId: "c1" }));
    expect(a).toMatchObject({ kind: "waiting", graphId: "squad-p1", conversationId: "c1", title: "Precisa de você" });
  });

  it("não avisa o que você mesmo cancelou", () => {
    expect(finishedAttention({ runId: "a", name: "x", graphId: "g", status: "cancelled" })).toBeNull();
    expect(finishedAttention({ runId: "a", name: "x", graphId: "g", status: "completed" })?.kind).toBe("done");
    expect(finishedAttention({ runId: "a", name: "x", graphId: "g", status: "failed" })?.kind).toBe("failed");
  });

  it("resume o andamento numa linha", () => {
    expect(trayStatus([])).toBe("Nada rodando agora");
    expect(trayStatus([run("a", 0), run("b", 1)])).toBe("1 trabalhando · 1 precisa de você");
    expect(trayStatus([run("a", 2), run("b", 1)])).toBe("2 precisam de você");
  });
});
