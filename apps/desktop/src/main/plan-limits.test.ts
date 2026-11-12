import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { checkPlanLimits } from "./plan-limits";

const fork = (branches: number, extraNodes = 0) =>
  parseGraph({
    version: 1,
    id: "g",
    name: "G",
    entry: "f",
    nodes: [
      { id: "f", type: "fork", label: "Abre" },
      ...Array.from({ length: branches }, (_, i) => ({ id: `b${i}`, type: "command", command: "echo" })),
      { id: "j", type: "join" },
      ...Array.from({ length: extraNodes }, (_, i) => ({ id: `x${i}`, type: "end" })),
      { id: "fim", type: "end" },
    ],
    edges: [
      ...Array.from({ length: branches }, (_, i) => ({ id: `f-b${i}`, from: "f", to: `b${i}` })),
      ...Array.from({ length: branches }, (_, i) => ({ id: `b${i}-j`, from: `b${i}`, to: "j" })),
      { id: "j-fim", from: "j", to: "fim" },
    ],
  });

const limits = { maxCloudGraphs: 3, maxParallelBranches: 2, maxNodesPerGraph: 8 };

describe("checkPlanLimits", () => {
  it("sem limites (app local), tudo passa", () => {
    expect(checkPlanLimits(fork(50), null, "Gratuito")).toBeNull();
  });

  it("dentro do plano passa", () => {
    expect(checkPlanLimits(fork(2), limits, "Gratuito")).toBeNull();
  });

  it("ramos demais num fork: explica qual fork e como resolver", () => {
    const msg = checkPlanLimits(fork(3), limits, "Gratuito");
    expect(msg).toMatch(/Gratuito/);
    expect(msg).toMatch(/até 2 ramos/);
    expect(msg).toMatch(/"Abre" abre 3/);
    expect(msg).toMatch(/Conta/);
  });

  it("nós demais: diz o limite e o tamanho atual", () => {
    const msg = checkPlanLimits(fork(2, 10), limits, "Gratuito");
    expect(msg).toMatch(/até 8 nós/);
    expect(msg).toMatch(/tem 15/);
  });

  it("o limite exato ainda cabe (8 nós)", () => {
    expect(fork(2, 3).nodes.length).toBe(8);
    expect(checkPlanLimits(fork(2, 3), limits, "Gratuito")).toBeNull();
  });
});
