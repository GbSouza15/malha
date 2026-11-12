import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGraph, type AgentRunner } from "@malha/engine";
import { TEMPLATES } from "./index.js";

// Cada modelo, executado pelo engine de verdade com agentes roteirizados: o caminho feliz tem de chegar ao fim.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Responde como um agente cooperativo: aprova quando o contrato pede `approved`, senão devolve texto. */
const runner: AgentRunner & { called: string[] } = {
  called: [],
  async run(req) {
    this.called.push(req.node.id);
    const props = (req.node.outputSchema as { properties?: Record<string, unknown> } | undefined)?.properties;
    const output = props && "approved" in props ? { approved: true, issues: [] } : { text: `feito por ${req.node.id}` };
    return { output, text: JSON.stringify(output), costUsd: 0.01 };
  },
};

describe("modelos rodando no engine", () => {
  for (const t of TEMPLATES) {
    it(`${t.id}: o caminho feliz termina com sucesso`, async () => {
      const cwd = mkdtempSync(join(tmpdir(), "malha-tpl-"));
      dirs.push(cwd);
      // Sem git na pasta de teste: os ramos dividem a pasta; e o comando de testes do usuário vira um que passa.
      const graph = structuredClone(t.graph);
      for (const n of graph.nodes) {
        if (n.type === "fork") n.isolate = false;
        if (n.type === "command" && n.command === "npm test") n.command = 'node -e "process.exit(0)"';
      }
      runner.called.length = 0;
      const res = await runGraph({
        graph,
        task: "tarefa de teste",
        cwd,
        runner,
        gate: async () => ({ approved: true }),
      });
      expect(res.message).toBeUndefined();
      expect(res.status).toBe("completed");
      if (t.usesAi) expect(runner.called.length).toBeGreaterThan(0);
      else expect(runner.called).toEqual([]);
    });
  }

  it("revisao-paralela: o relatório recebe o resultado dos três revisores", async () => {
    const t = TEMPLATES.find((x) => x.id === "revisao-paralela")!;
    const cwd = mkdtempSync(join(tmpdir(), "malha-tpl-"));
    dirs.push(cwd);
    const prompts: Record<string, string> = {};
    const spy: AgentRunner = {
      async run(req) {
        prompts[req.node.id] = req.prompt;
        return { output: { text: `achados de ${req.node.id}` }, text: "x", costUsd: 0 };
      },
    };
    await runGraph({ graph: t.graph, task: "revise", cwd, runner: spy });
    for (const ramo of ["seguranca", "qualidade", "testes"]) expect(prompts["relatorio"], ramo).toContain(`achados de ${ramo}`);
  });
});
