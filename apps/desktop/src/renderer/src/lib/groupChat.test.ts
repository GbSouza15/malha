import { describe, expect, it } from "vitest";
import type { RunEvent, RunEventBody } from "@malha/engine/types";
import { groupMessages } from "./groupChat";

let seq = 0;
const ev = (body: RunEventBody): RunEvent => ({ ...body, runId: "r", seq: ++seq, ts: "2026-11-28T10:00:00.000Z" }) as RunEvent;
const fin = (nodeId: string, visit: number, output: unknown, files = 0): RunEvent =>
  ev({ type: "node.finished", nodeId, visit, output, costUsd: 0, durationMs: 1, ...(files ? { changes: { files: Array.from({ length: files }, (_, i) => ({ path: `f${i}`, additions: 1, deletions: 0, binary: false })), additions: files, deletions: 0, patch: "", truncated: false } } : {}) });
const edge = (from: string, to: string) => ev({ type: "edge.taken", edgeId: `${from}-${to}`, from, to });
const AG = new Set(["org", "dev", "rev"]);

describe("conversa de grupo", () => {
  it("cada agente fala para o próximo; a revisão reprova, o Dev corrige e a última fala volta para você", () => {
    const events = [
      edge("chat", "org"),
      fin("org", 1, { text: "3 tarefas" }),
      edge("org", "dev"),
      fin("dev", 1, { text: "feito" }, 2),
      edge("dev", "rev"),
      fin("rev", 1, { aprovado: false, relatorio: "linha 88", correcoes: "pré-aloque" }),
      edge("rev", "dev"),
      fin("dev", 2, { text: "corrigido" }, 1),
      edge("dev", "rev"),
      fin("rev", 2, { aprovado: true, relatorio: "ok", correcoes: "" }),
      ev({ type: "run.finished", status: "completed", costUsd: 0 }),
    ];
    const m = groupMessages(events, AG);
    expect(m.map((x) => `${x.nodeId}>${x.to}`)).toEqual(["org>dev", "dev>rev", "rev>dev", "dev>rev", "rev>you"]);
    expect(m[2]!.review).toEqual({ approved: false, round: 1 });
    expect(m[4]!.review).toEqual({ approved: true, round: 1 });
    expect(m[2]!.text).toContain("pré-aloque");
    expect(m[1]!.changedFiles).toBe(2);
  });

  it("falha aparece como mensagem do agente; o chat e ramos não falam", () => {
    const events = [fin("chat", 1, undefined), ev({ type: "node.failed", nodeId: "dev", visit: 1, error: "sem login" }), ev({ type: "run.finished", status: "failed", costUsd: 0 })];
    const m = groupMessages(events, AG);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ nodeId: "dev", failed: "sem login" });
  });
});

describe("recados na conversa de grupo", () => {
  it("o recado aparece como seu, para o agente, na hora em que chegou a ele", () => {
    const events = [ev({ type: "note.delivered", nodeId: "dev", visit: 2, text: "use a lib X" }), fin("dev", 2, { text: "ok" }), ev({ type: "run.finished", status: "completed", costUsd: 0 })];
    const m = groupMessages(events, AG);
    expect(m[0]).toMatchObject({ fromYou: true, to: "dev", text: "use a lib X" });
    expect(m[1]).toMatchObject({ nodeId: "dev", to: "you" });
  });
});

describe("o Dev conversando ao vivo e chamando o time", () => {
  const prog = (kind: "text" | "tool", text: string, branch?: string) => ({ ...ev({ type: "node.progress", nodeId: "dev", visit: 1, kind, text }), ...(branch ? { branch } : {}) }) as RunEvent;
  const inCall = (e: RunEvent, callId: string) => ({ ...e, branch: callId }) as RunEvent;

  it("cada texto vira uma fala, as ferramentas viram passos, e o texto final não se repete", () => {
    const events = [
      edge("chat", "dev"),
      prog("text", "Vou olhar o roteador."),
      prog("tool", "Read src/router.ts"),
      prog("tool", "Grep rota"),
      prog("text", "Pronto: a rota /x existe."),
      fin("dev", 1, { text: "Pronto: a rota /x existe." }, 1),
      ev({ type: "run.finished", status: "completed", costUsd: 0 }),
    ];
    const m = groupMessages(events, AG, new Set(["dev"]));
    expect(m.map((x) => (x.steps ? `passos:${x.steps.length}` : x.text))).toEqual(["Vou olhar o roteador.", "passos:2", "Pronto: a rota /x existe."]);
    expect(m[2]).toMatchObject({ to: "you", changedFiles: 1 });
  });

  it("resposta longa: a fala ao vivo chega cortada e o texto inteiro toma o lugar dela", () => {
    const long = "palavra ".repeat(700).trim();
    const m = groupMessages([edge("chat", "dev"), prog("text", `${long.slice(0, 4000)}…`), fin("dev", 1, { text: long })], AG, new Set(["dev"]));
    expect(m.map((x) => x.text)).toEqual([long]);
    const other = groupMessages([edge("chat", "dev"), prog("text", "Vou ver…"), fin("dev", 1, { text: "Vou ver… pronto." })], AG, new Set(["dev"]));
    expect(other).toHaveLength(2);
  });

  it("o pedido ao Revisor e a resposta dele aparecem, endereçados", () => {
    const events = [
      edge("chat", "dev"),
      prog("text", "Feito; vou pedir revisão."),
      ev({ type: "call.started", callId: "call:1", from: "dev", to: "rev", request: "confira o diff" }),
      inCall(fin("rev", 1, { text: "APROVADO" }), "call:1"),
      ev({ type: "call.finished", callId: "call:1", from: "dev", to: "rev", ok: true, result: "APROVADO" }),
      prog("text", "Revisado e aprovado."),
      fin("dev", 1, { text: "Revisado e aprovado." }),
      ev({ type: "run.finished", status: "completed", costUsd: 0 }),
    ];
    const m = groupMessages(events, AG, new Set(["dev"]));
    expect(m.map((x) => `${x.nodeId}>${x.to ?? ""}${x.call ? " (pedido)" : ""}`)).toEqual(["dev>", "dev>rev (pedido)", "rev>dev", "dev>you"]);
    expect(m[1]!.text).toBe("confira o diff");
  });
});
