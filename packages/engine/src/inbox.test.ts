import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { runGraph, type AgentInbox } from "./executor.js";
import type { AgentRunRequest, AgentRunResult, RunEvent } from "./types.js";

const agent = (id: string) => ({ id, type: "agent", role: id, systemPrompt: "" });
const graph = parseGraph({
  version: 1,
  id: "g",
  name: "g",
  entry: "dev",
  nodes: [agent("dev"), agent("rev")],
  edges: [{ id: "a", from: "dev", to: "rev" }],
});

function inbox(): AgentInbox & { push(id: string, text: string): void } {
  const box = new Map<string, string[]>();
  return {
    push: (id, text) => box.set(id, [...(box.get(id) ?? []), text]),
    take: (id) => {
      const notes = box.get(id) ?? [];
      box.delete(id);
      return notes;
    },
    has: (id) => (box.get(id)?.length ?? 0) > 0,
  };
}

describe("recado para um agente", () => {
  it("recado antes de ele começar: entra no primeiro pedido dele", async () => {
    const box = inbox();
    box.push("rev", "confira o SonarQube");
    const seen: AgentRunRequest[] = [];
    const events: RunEvent[] = [];
    const runner = { run: async (r: AgentRunRequest): Promise<AgentRunResult> => (seen.push(r), { output: { text: "ok" }, text: "ok", costUsd: 0 }) };
    const res = await runGraph({ graph, task: "T", cwd: ".", runner, inbox: box, sink: { emit: (e) => void events.push(e) } });
    expect(res.status).toBe("completed");
    expect(seen.map((r) => r.node.id)).toEqual(["dev", "rev"]);
    expect(seen[1]!.prompt).toContain("# Recado da pessoa para você\n- confira o SonarQube");
    expect(events.filter((e) => e.type === "note.delivered")).toMatchObject([{ nodeId: "rev", text: "confira o SonarQube" }]);
  });

  it("recado enquanto ele trabalha: ele volta assim que termina, com o recado, e só depois o fluxo segue", async () => {
    const box = inbox();
    const seen: AgentRunRequest[] = [];
    const runner = {
      run: async (r: AgentRunRequest): Promise<AgentRunResult> => {
        seen.push(r);
        // O recado chega no meio da primeira visita do Dev
        if (r.node.id === "dev" && seen.filter((x) => x.node.id === "dev").length === 1) box.push("dev", "use a biblioteca X");
        return { output: { text: `${r.node.id} feito` }, text: "", costUsd: 0 };
      },
    };
    const res = await runGraph({ graph, task: "T", cwd: ".", runner, inbox: box });
    expect(res.status).toBe("completed");
    expect(seen.map((r) => r.node.id)).toEqual(["dev", "dev", "rev"]);
    expect(seen[1]!.prompt).toContain("use a biblioteca X");
    expect(seen[1]!.prompt).toContain("dev feito");
  });
});

describe("mensagem no meio do trabalho (runner que sabe receber)", () => {
  function liveInbox() {
    const box = inbox();
    const listeners = new Map<string, Set<() => void>>();
    return {
      ...box,
      push: (id: string, text: string) => {
        box.push(id, text);
        for (const l of listeners.get(id) ?? []) l();
      },
      subscribe: (id: string, l: () => void) => {
        const set = listeners.get(id) ?? new Set();
        listeners.set(id, set.add(l));
        return () => void set.delete(l);
      },
    };
  }

  it("o runner tira a mensagem durante a visita: entrega registrada, sem visita extra", async () => {
    const box = liveInbox();
    const seen: AgentRunRequest[] = [];
    const events: RunEvent[] = [];
    const runner = {
      run: async (r: AgentRunRequest): Promise<AgentRunResult> => {
        seen.push(r);
        let got: string[] = [];
        if (r.node.id === "dev") {
          expect(r.followUps).toBeDefined();
          const off = r.followUps!.onArrive(() => (got = r.followUps!.take()));
          box.push("dev", "troque para a lib Y");
          off();
        }
        return { output: { text: `${r.node.id}: ${got.join(",")}` }, text: "", costUsd: 0 };
      },
    };
    const res = await runGraph({ graph, task: "T", cwd: ".", runner, inbox: box, sink: { emit: (e) => void events.push(e) } });
    expect(res.status).toBe("completed");
    expect(seen.map((r) => r.node.id)).toEqual(["dev", "rev"]);
    expect(res.outputs["dev"]).toEqual({ text: "dev: troque para a lib Y" });
    const delivered = events.findIndex((e) => e.type === "note.delivered");
    expect(events[delivered]).toMatchObject({ nodeId: "dev", text: "troque para a lib Y" });
    expect(delivered).toBeLessThan(events.findIndex((e) => e.type === "node.finished" && e.nodeId === "dev"));
  });

  it("runner que não tira a mensagem: o engine entrega quando ele termina (como recado)", async () => {
    const box = liveInbox();
    const seen: AgentRunRequest[] = [];
    const runner = {
      run: async (r: AgentRunRequest): Promise<AgentRunResult> => {
        seen.push(r);
        if (seen.length === 1) box.push("dev", "mais um detalhe");
        return { output: { text: "ok" }, text: "", costUsd: 0 };
      },
    };
    await runGraph({ graph, task: "T", cwd: ".", runner, inbox: box });
    expect(seen.map((r) => r.node.id)).toEqual(["dev", "dev", "rev"]);
    expect(seen[1]!.prompt).toContain("mais um detalhe");
  });
});
