import { describe, expect, it } from "vitest";
import { findTemplate, TEMPLATES } from "./index.js";

describe("modelos embutidos", () => {
  it("há modelos, com ids únicos e o id do grafo igual ao do modelo", () => {
    expect(TEMPLATES.length).toBeGreaterThanOrEqual(5);
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
    for (const t of TEMPLATES) expect(t.graph.id).toBe(t.id);
  });

  it("todo modelo explica o que faz", () => {
    for (const t of TEMPLATES) {
      expect(t.title.length, t.id).toBeGreaterThan(3);
      expect(t.summary.length, t.id).toBeGreaterThan(20);
      expect(t.graph.description?.length ?? 0, t.id).toBeGreaterThan(20);
    }
  });

  for (const t of TEMPLATES) {
    describe(t.id, () => {
      const g = t.graph;
      const out = (id: string) => g.edges.filter((e) => e.from === id);
      // Numa conversa, voltar ao chat é o fim do pedido, e quem é chamado ("pode chamar") devolve o resultado sem precisar de saída.
      const conversation = g.nodes.some((n) => n.type === "chat");
      const called = new Set(g.edges.filter((e) => e.kind === "call").map((e) => e.to));

      it("todo nó é alcançável a partir da entrada", () => {
        const seen = new Set<string>([g.entry]);
        const queue = [g.entry];
        while (queue.length) for (const e of out(queue.shift()!)) if (!seen.has(e.to)) (seen.add(e.to), queue.push(e.to));
        expect(g.nodes.filter((n) => !seen.has(n.id)).map((n) => n.id)).toEqual([]);
      });

      it("só os nós de fim não têm saída, e eles não têm saída nenhuma", () => {
        for (const n of g.nodes) {
          if (n.type === "end") expect(out(n.id), n.id).toEqual([]);
          else if (!(conversation && called.has(n.id))) expect(out(n.id).length, `${n.id} precisa de uma saída`).toBeGreaterThan(0);
        }
      });

      it("existe um fim com sucesso", () => {
        // Numa conversa, o fim feliz de cada pedido é voltar ao chat.
        if (conversation) expect(g.edges.some((e) => e.to === g.entry && e.kind !== "call")).toBe(true);
        else expect(g.nodes.some((n) => n.type === "end" && n.outcome === "success")).toBe(true);
      });

      it("arestas condicionais de um agente leem um campo que o outputSchema dele declara", () => {
        for (const e of g.edges) {
          const from = g.nodes.find((n) => n.id === e.from)!;
          if (from.type !== "agent" || !e.condition) continue;
          const props = (from.outputSchema as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
          expect(Object.keys(props), `${e.id}: ${e.condition.path}`).toContain(e.condition.path);
        }
      });

      it("todo nó que decide por condição tem uma saída para cada valor possível (nenhum no_edge)", () => {
        for (const n of g.nodes) {
          const conds = out(n.id).filter((e) => e.condition);
          if (!conds.length) continue;
          const bools = conds.filter((e) => typeof e.condition!.equals === "boolean").map((e) => e.condition!.equals);
          if (bools.length) expect([...new Set(bools)].sort(), `${n.id} precisa tratar true e false`).toEqual([false, true]);
        }
      });

      it("tem teto de custo quando usa IA", () => {
        // Numa conversa, o teto fica no chat (por pedido).
        const chat = g.nodes.find((n) => n.type === "chat");
        if (t.usesAi) expect(chat?.type === "chat" ? chat.maxCostPerMessageUsd : g.limits.maxBudgetUsd, t.id).toBeGreaterThan(0);
        expect(g.nodes.some((n) => n.type === "agent")).toBe(t.usesAi);
      });

      it("agentes de revisão só leem (nenhuma ferramenta de escrita)", () => {
        for (const n of g.nodes) {
          if (n.type !== "agent" || n.permissionMode === "acceptEdits") continue;
          expect(n.allowedTools.filter((x) => /^(Write|Edit|Bash)/.test(x)), n.id).toEqual([]);
        }
      });
    });
  }

  it("findTemplate acha pelo id", () => {
    expect(findTemplate("agente-unico")?.title).toBe("Um agente");
    expect(findTemplate("nao-existe")).toBeUndefined();
  });
});
