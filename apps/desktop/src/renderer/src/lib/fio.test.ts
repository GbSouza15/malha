import { describe, expect, it } from "vitest";
import type { RunEvent } from "@malha/engine/types";
import { fioSteps } from "./fio";

let seq = 0;
const ev = (body: Record<string, unknown>): RunEvent => ({ runId: "r", seq: ++seq, ts: "2026-12-07T14:05:00Z", ...body }) as RunEvent;
const labels = { lead: "Ana", dev: "Bruno" };

describe("fioSteps", () => {
  it("conta quem fez o quê, em ordem, e o nó da conversa é você", () => {
    const steps = fioSteps(
      [
        ev({ type: "node.started", nodeId: "chat", visit: 1 }),
        ev({ type: "node.started", nodeId: "lead", visit: 1 }),
        ev({
          type: "call.started",
          callId: "c1",
          from: "lead",
          to: "dev",
          request: "corrige o login",
        }),
        ev({
          type: "call.finished",
          callId: "c1",
          from: "lead",
          to: "dev",
          ok: true,
          result: "feito",
        }),
        ev({
          type: "permission.resolved",
          nodeId: "dev",
          visit: 1,
          tool: "Bash",
          detail: "pnpm test",
          allowed: true,
        }),
        ev({ type: "node.failed", nodeId: "dev", visit: 2, error: "quebrou" }),
      ],
      labels,
    );
    expect(steps.map((s) => [s.who, s.what, s.tone])).toEqual([
      ["Ana", "começou", "run"],
      ["Ana", "chamou Bruno", "call"],
      ["Bruno", "respondeu a Ana", "ok"],
      ["Você", "permitiu Bash", "ok"],
      ["Bruno", "falhou", "err"],
    ]);
    expect(steps[1]!.detail).toBe("corrige o login");
  });

  it("guarda só os últimos passos e usa o id quando o nome sumiu do time", () => {
    const many = Array.from({ length: 5 }, () => ev({ type: "node.started", nodeId: "velho", visit: 1 }));
    const steps = fioSteps(many, labels, 3);
    expect(steps).toHaveLength(3);
    expect(steps[0]!.who).toBe("velho");
  });

  it("diz quantos arquivos mudaram ao terminar", () => {
    const [s] = fioSteps(
      [
        ev({
          type: "node.finished",
          nodeId: "dev",
          visit: 1,
          output: null,
          costUsd: 0,
          durationMs: 4000,
          changes: {
            files: [{ path: "a.ts", additions: 2, deletions: 1, binary: false }],
            additions: 2,
            deletions: 1,
            patch: "",
            truncated: false,
          },
        }),
      ],
      labels,
    );
    expect(s!.what).toMatch(/^terminou: 1 arquivo\(s\) em /);
    expect(s!.detail).toBe("a.ts  +2 −1");
  });
});
