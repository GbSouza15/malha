import type { RunEvent } from "@malha/engine/types";
import { describe, expect, it } from "vitest";
import { buildTranscript, lastResult, outputText } from "./transcript";

let seq = 0;
const ev = (body: Record<string, unknown>) => ({ runId: "r", seq: ++seq, ts: "2026-11-09T12:00:00.000Z", ...body }) as unknown as RunEvent;

const events: RunEvent[] = [
  ev({ type: "run.started", graphId: "g", task: "Faça o login", cwd: "/p", attachments: [{ path: "/a/tela.png", name: "tela.png", kind: "image" }] }),
  ev({ type: "node.started", nodeId: "prep", visit: 1 }),
  ev({ type: "node.finished", nodeId: "prep", visit: 1, output: { ok: true }, costUsd: 0, durationMs: 5 }),
  ev({ type: "node.started", nodeId: "dev", visit: 1 }),
  ev({ type: "node.input", nodeId: "dev", visit: 1, prompt: "# Tarefa\nFaça o login" }),
  ev({ type: "call.started", callId: "call:1", from: "dev", to: "rev", request: "Revise o login" }),
  ev({ type: "node.started", nodeId: "rev", visit: 1 }),
  ev({ type: "node.input", nodeId: "rev", visit: 1, prompt: "pedido" }),
  ev({ type: "node.finished", nodeId: "rev", visit: 1, output: { text: "Aprovado" }, costUsd: 0.01, durationMs: 900 }),
  ev({ type: "call.finished", callId: "call:1", from: "dev", to: "rev", ok: true, result: "Aprovado" }),
  ev({ type: "node.finished", nodeId: "dev", visit: 1, output: { text: "Feito: `login.ts`" }, costUsd: 0.02, durationMs: 2000, files: [{ path: "/p/login.ts", name: "login.ts", kind: "file" }] }),
];

describe("conversa da execução", () => {
  it("tarefa, entradas, pedidos entre agentes e respostas, na ordem; comandos ficam de fora", () => {
    const t = buildTranscript(events);
    expect(t.map((i) => `${i.kind}:${"nodeId" in i ? i.nodeId : "from" in i ? `${i.from}>${i.to}` : ""}`)).toEqual([
      "task:",
      "input:dev",
      "call:dev>rev",
      "input:rev",
      "output:rev",
      "reply:dev>rev",
      "output:dev",
    ]);
    expect(t[0]).toMatchObject({ text: "Faça o login", attachments: [{ name: "tela.png" }] });
    expect(t.at(-1)).toMatchObject({ text: "Feito: `login.ts`", files: [{ name: "login.ts" }] });
  });

  it("filtrando uma etapa: o que ela recebeu, respondeu e as conversas de que participou", () => {
    expect(buildTranscript(events, "rev").map((i) => i.kind)).toEqual(["call", "input", "output", "reply"]);
  });

  it("resposta com perguntas vira campo a campo; texto puro fica como veio", () => {
    expect(outputText({ text: "oi" })).toBe("oi");
    expect(outputText({ aprovado: true, motivo: "ok" })).toBe("**aprovado:** true\n\n**motivo:** ok");
    expect(outputText(undefined)).toBe("");
  });

  it("o último resultado de uma etapa", () => {
    expect(lastResult(events, "dev")).toMatchObject({ state: "ok", text: "Feito: `login.ts`" });
    expect(lastResult(events.slice(0, 6), "dev")).toMatchObject({ state: "running" });
    expect(lastResult(events, "nada")).toBeNull();
  });
});
