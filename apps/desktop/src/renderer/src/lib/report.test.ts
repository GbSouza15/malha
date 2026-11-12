import { describe, expect, it } from "vitest";
import type { RunEvent, RunEventBody } from "@malha/engine/types";
import { buildReport, reportMarkdown } from "./report";

let seq = 0;
const ev = (body: RunEventBody, sec = seq): RunEvent =>
  ({ ...body, runId: "r1", seq: ++seq, ts: new Date(Date.UTC(2026, 0, 1, 0, 0, sec)).toISOString() }) as RunEvent;

const labels = {
  dev: { label: "Dev", type: "agent" },
  verificar: { label: "Verificação", type: "check" },
};

function run(): RunEvent[] {
  seq = 0;
  return [
    ev({ type: "run.started", graphId: "g", task: "Adicionar subtrai", cwd: "C:\\proj" }, 0),
    ev({ type: "baseline.measured", results: [] }, 2),
    ev({ type: "node.started", nodeId: "dev", visit: 1 }, 3),
    ev({ type: "permission.resolved", nodeId: "dev", visit: 1, tool: "Bash", detail: "npm install left-pad", allowed: false }, 4),
    ev(
      {
        type: "node.finished",
        nodeId: "dev",
        visit: 1,
        output: { text: "Adicionei subtrai em C:\\proj\\src\\soma.js" },
        costUsd: 0.01,
        durationMs: 9000,
        changes: {
          files: [
            { path: "src/soma.js", additions: 4, deletions: 0, binary: false },
            { path: "package.json", additions: 1, deletions: 0, binary: false },
          ],
          additions: 5,
          deletions: 0,
          patch: "",
          truncated: false,
        },
      },
      12,
    ),
    ev({ type: "node.started", nodeId: "verificar", visit: 1 }, 12),
    ev(
      {
        type: "node.finished",
        nodeId: "verificar",
        visit: 1,
        output: {
          passou: false,
          piorou: true,
          melhorou: false,
          resumo: "",
          problemas: ["[Lint] soma.js: 1 console.log"],
          verificacoes: [
            { nome: "Testes", comando: "npm test", ok: true, comparacao: "better", antes: { passed: 2, failed: 0 }, depois: { passed: 3, failed: 0 } },
            { nome: "Lint", comando: "npm run lint", ok: false, comparacao: "worse", antes: { errors: 0, warnings: 0 }, depois: { errors: 0, warnings: 1 } },
            { nome: "Tipos", comando: null, ok: true, comparacao: "no_baseline", depois: {}, pulado: "não achei o comando neste projeto" },
          ],
        },
        costUsd: 0,
        durationMs: 2000,
      },
      14,
    ),
    ev({ type: "run.finished", status: "failed", reason: "visit_limit", message: 'nó "dev" excedeu', costUsd: 0.01 }, 20),
  ];
}

describe("buildReport", () => {
  it("junta arquivos, etapas, verificações e pontos de atenção", () => {
    const r = buildReport(run(), labels);
    expect(r).toMatchObject({ task: "Adicionar subtrai", status: "failed", costUsd: 0.01, durationMs: 20_000, additions: 5, deletions: 0 });
    expect(r.files.map((f) => [f.path, f.by])).toEqual([
      ["src/soma.js", ["Dev"]],
      ["package.json", ["Dev"]],
    ]);
    expect(r.steps[0]).toMatchObject({ label: "Dev", visits: 1, summary: "Adicionei subtrai em src\\soma.js" });
    expect(r.checks[0]!.rows.map((x) => [x.name, x.before, x.after, x.comparison])).toEqual([
      ["Testes", "2 passando, 0 falhando", "3 passando, 0 falhando", "better"],
      ["Lint", "0 erros, 0 avisos", "0 erros, 1 aviso", "worse"],
      ["Tipos", undefined, "passou", "no_baseline"],
    ]);
    expect(r.risks.map((k) => k.level)).toEqual(["high", "medium", "info"]);
    expect(r.risks[0]!.text).toBe('Lint piorou em "Verificação": 0 erros, 0 avisos → 0 erros, 1 aviso');
    expect(r.risks[1]!.text).toBe("mudou as dependências: package.json");
    expect(r.risks[2]!.text).toContain("npm install left-pad");
  });

  it("sem verificação, avisa que nada foi medido", () => {
    const events = run().filter((e) => !(e.type === "node.finished" && e.nodeId === "verificar"));
    expect(buildReport(events, labels).risks.map((k) => k.text)).toContain(
      "Nada foi verificado automaticamente: adicione uma etapa Verificação para medir antes × depois",
    );
  });

  it("vira Markdown com a tabela de antes × depois", () => {
    const md = reportMarkdown(buildReport(run(), labels));
    expect(md).toContain("# Relatório da execução");
    expect(md).toContain("| Lint | 0 erros, 0 avisos | 0 erros, 1 aviso | piorou |");
    expect(md).toContain("| Tipos | pulado | não achei o comando neste projeto | — |");
    expect(md).toContain("- `src/soma.js` +4 −0 (Dev)");
  });
});

describe("relatório de um pedido do chat", () => {
  it("mostra o pedido sem as instruções do chat e lista as chamadas entre agentes", () => {
    const ev = (seq: number, body: Record<string, unknown>) => ({ runId: "r", seq, ts: `2026-11-03T12:00:0${seq}.000Z`, ...body }) as never;
    const r = buildReport(
      [
        ev(1, { type: "run.started", graphId: "g", task: "faça X\n\n(Instruções desta conversa: seja breve)", cwd: "/w" }),
        ev(2, { type: "node.started", nodeId: "chat", visit: 1 }),
        ev(3, { type: "call.started", callId: "call:1", from: "chat", to: "dev", request: "implemente X" }),
        ev(4, { type: "node.started", nodeId: "dev", visit: 1, branch: "call:1" }),
        ev(5, { type: "node.finished", nodeId: "dev", visit: 1, output: { text: "feito" }, costUsd: 0.01, durationMs: 10, branch: "call:1" }),
        ev(6, { type: "call.finished", callId: "call:1", from: "chat", to: "dev", ok: true, result: "feito" }),
        ev(7, { type: "node.finished", nodeId: "chat", visit: 1, output: { text: "pronto" }, costUsd: 0.02, durationMs: 20 }),
        ev(8, { type: "run.finished", status: "completed", costUsd: 0.03 }),
      ],
      { chat: { label: "Chat", type: "chat" }, dev: { label: "Dev", type: "agent" } },
    );
    expect(r.task).toBe("faça X");
    expect(r.calls).toEqual([{ from: "Chat", to: "Dev", request: "implemente X", ok: true }]);
    expect(r.steps.map((s) => s.label)).toEqual(["Chat", "Dev"]);
  });
});
