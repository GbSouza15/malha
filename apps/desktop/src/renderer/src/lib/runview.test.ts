import { describe, expect, it } from "vitest";
import type { RunEvent, RunEventBody } from "@malha/engine/types";
import { applyEvent, buildTimeline, classifyDiffLine, emptyView, isResumable, relativizePaths, runCwd, splitPatch, viewFromEvents } from "./runview";

let seq = 0;
const ev = (body: RunEventBody): RunEvent => ({ ...body, runId: "r1", seq: ++seq, ts: `2026-01-01T00:00:0${seq % 10}.000Z` }) as RunEvent;

function failedRun(): RunEvent[] {
  seq = 0;
  return [
    ev({ type: "run.started", graphId: "g", task: "t", cwd: "/p" }),
    ev({ type: "node.started", nodeId: "dev", visit: 1 }),
    ev({ type: "node.progress", nodeId: "dev", visit: 1, kind: "tool", text: "Read a.txt" }),
    ev({ type: "node.progress", nodeId: "dev", visit: 1, kind: "text", text: "pronto" }),
    ev({
      type: "node.finished",
      nodeId: "dev",
      visit: 1,
      output: { text: "ok" },
      costUsd: 0.1,
      durationMs: 1500,
      changes: { files: [{ path: "a.js", additions: 1, deletions: 0, binary: false }], additions: 1, deletions: 0, patch: "", truncated: false },
    }),
    ev({ type: "edge.taken", edgeId: "e", from: "dev", to: "rev" }),
    ev({ type: "node.started", nodeId: "rev", visit: 1 }),
    ev({ type: "node.failed", nodeId: "rev", visit: 1, error: "claude caiu" }),
    ev({ type: "run.finished", status: "failed", reason: "node_error", message: 'nó "rev": claude caiu', costUsd: 0.1 }),
  ];
}

describe("applyEvent / viewFromEvents", () => {
  it("acompanha status por nó, saídas e custo", () => {
    const v = viewFromEvents(failedRun());
    expect(v).toMatchObject({ runId: "r1", status: "failed", costUsd: 0.1, nodeStatus: { dev: "ok", rev: "failed" } });
    expect(v.outputs.dev).toEqual({ text: "ok" });
    expect(v.summary).toContain("node_error");
    expect(isResumable(v.status)).toBe(true);
  });

  it("uma run sem run.finished é 'interrupted' e o nó que rodava não fica como ativo", () => {
    const v = viewFromEvents(failedRun().slice(0, 7)); // termina logo após o node.started do rev
    expect(v.status).toBe("interrupted");
    expect(v.nodeStatus.rev).toBe("interrupted");
    expect(isResumable(v.status)).toBe(true);
  });

  it("cancelar no meio de um nó o deixa 'interrupted', nunca 'running' (sem spinner numa run parada)", () => {
    seq = 0;
    const v = viewFromEvents([
      ev({ type: "run.started", graphId: "g", task: "t", cwd: "/p" }),
      ev({ type: "node.started", nodeId: "dev", visit: 1 }),
      ev({ type: "run.finished", status: "cancelled", costUsd: 0 }),
    ]);
    expect(v.status).toBe("cancelled");
    expect(v.nodeStatus.dev).toBe("interrupted");

    // ao vivo, o mesmo evento produz o mesmo resultado
    let live = applyEvent(emptyView, ev({ type: "run.started", graphId: "g", task: "t", cwd: "/p" }));
    live = applyEvent(live, ev({ type: "node.started", nodeId: "dev", visit: 1 }));
    expect(live.nodeStatus.dev).toBe("running");
    expect(applyEvent(live, ev({ type: "run.finished", status: "cancelled", costUsd: 0 })).nodeStatus.dev).toBe("interrupted");
  });

  it("run concluída não é retomável", () => {
    seq = 0;
    const v = viewFromEvents([
      ev({ type: "run.started", graphId: "g", task: "t", cwd: "/p" }),
      ev({ type: "run.finished", status: "completed", costUsd: 0 }),
    ]);
    expect(isResumable(v.status)).toBe(false);
  });

  it("run.resumed volta a 'running' e limpa o motivo da falha", () => {
    const failed = viewFromEvents(failedRun());
    const resumed = applyEvent(failed, ev({ type: "run.resumed", fromNode: "rev" }));
    expect(resumed).toMatchObject({ status: "running", summary: null });
    const again = applyEvent(resumed, ev({ type: "node.started", nodeId: "rev", visit: 1 }));
    expect(again.nodeStatus.rev).toBe("running");
  });

  it("não depende da ordem de chegada ao reconstruir do histórico", () => {
    const shuffled = [...failedRun()].reverse();
    expect(viewFromEvents(shuffled).status).toBe("failed");
  });
});

describe("buildTimeline", () => {
  it("monta as visitas com passos, saída, custo e mudanças", () => {
    const t = buildTimeline(failedRun(), false);
    expect(t.dev).toHaveLength(1);
    expect(t.dev![0]).toMatchObject({
      visit: 1,
      state: "ok",
      durationMs: 1500,
      costUsd: 0.1,
      output: { text: "ok" },
      progress: [
        { kind: "tool", text: "Read a.txt" },
        { kind: "text", text: "pronto" },
      ],
    });
    expect(t.dev![0]!.changes?.files[0]?.path).toBe("a.js");
    expect(t.rev![0]).toMatchObject({ state: "failed", error: "claude caiu" });
  });

  it("uma visita sem fim é 'running' com a run ativa e 'interrupted' com a run parada", () => {
    const events = failedRun().slice(0, 7);
    expect(buildTimeline(events, true).rev![0]!.state).toBe("running");
    expect(buildTimeline(events, false).rev![0]!.state).toBe("interrupted");
  });

  it("guarda separadas as várias visitas ao mesmo nó, e a repetição de uma visita após retomar", () => {
    seq = 0;
    const events = [
      ev({ type: "run.started", graphId: "g", task: "t", cwd: "/p" }),
      ev({ type: "node.started", nodeId: "rev", visit: 1 }),
      ev({ type: "node.failed", nodeId: "rev", visit: 1, error: "x" }),
      ev({ type: "run.finished", status: "failed", reason: "node_error", costUsd: 0 }),
      ev({ type: "run.resumed", fromNode: "rev" }),
      ev({ type: "node.started", nodeId: "rev", visit: 1 }), // mesma visita refeita
      ev({ type: "node.progress", nodeId: "rev", visit: 1, kind: "text", text: "de novo" }),
      ev({ type: "node.finished", nodeId: "rev", visit: 1, output: {}, costUsd: 0, durationMs: 1 }),
    ];
    const t = buildTimeline(events, true);
    expect(t.rev!.map((v) => v.state)).toEqual(["failed", "ok"]);
    expect(t.rev![0]!.progress).toEqual([]);
    expect(t.rev![1]!.progress[0]!.text).toBe("de novo");
  });
});

describe("diff", () => {
  const patch = [
    "diff --git a/src/a.js b/src/a.js",
    "index 111..222 100644",
    "--- a/src/a.js",
    "+++ b/src/a.js",
    "@@ -1,2 +1,3 @@",
    " igual",
    "-velho",
    "+novo",
    "+extra",
    "diff --git a/b.txt b/b.txt",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/b.txt",
    "@@ -0,0 +1 @@",
    "+oi",
    "",
  ].join("\n");

  it("separa por arquivo, com o caminho novo", () => {
    const files = splitPatch(patch);
    expect(files.map((f) => f.path)).toEqual(["src/a.js", "b.txt"]);
    expect(files[0]!.lines).toContain("+novo");
    expect(files[1]!.lines.at(-1)).toBe("+oi");
  });

  it("classifica as linhas (cabeçalhos +++/--- não são adição/remoção)", () => {
    expect(["+++ b/x", "--- a/x", "@@ -1 +1 @@", "+a", "-b", " c", "index 1..2", "new file mode 100644"].map(classifyDiffLine)).toEqual([
      "meta",
      "meta",
      "hunk",
      "add",
      "del",
      "ctx",
      "meta",
      "meta",
    ]);
  });

  it("patch vazio ou sem diff --git não gera arquivos", () => {
    expect(splitPatch("")).toEqual([]);
    expect(splitPatch("qualquer coisa")).toEqual([]);
  });
});

describe("linhas ao vivo de cada nó", () => {
  it("guarda o que o nó fez na visita atual, linha a linha, e o erro no fim", () => {
    const v = viewFromEvents(failedRun());
    expect(v.tail.dev).toEqual([
      { kind: "tool", text: "Read a.txt" },
      { kind: "text", text: "pronto" },
    ]);
    expect(v.tail.rev).toEqual([{ kind: "error", text: "claude caiu" }]);
  });

  it("quebra textos longos em linhas, ignora as vazias e recomeça a cada visita", () => {
    seq = 0;
    let v = applyEvent(emptyView, ev({ type: "node.started", nodeId: "dev", visit: 1 }));
    v = applyEvent(v, ev({ type: "node.progress", nodeId: "dev", visit: 1, kind: "text", text: "um\r\n\ndois" }));
    expect(v.tail.dev!.map((l) => l.text)).toEqual(["um", "dois"]);
    v = applyEvent(v, ev({ type: "node.started", nodeId: "dev", visit: 2 }));
    expect(v.tail.dev).toEqual([]);
  });

  it("encurta caminhos da pasta da run e mostra o que um comando imprimiu", () => {
    seq = 0;
    let v = applyEvent(emptyView, ev({ type: "run.started", graphId: "g", task: "t", cwd: "C:\\proj" }));
    v = applyEvent(v, ev({ type: "node.started", nodeId: "dev", visit: 1 }));
    v = applyEvent(v, ev({ type: "node.progress", nodeId: "dev", visit: 1, kind: "tool", text: "Read C:\\proj\\src\\a.ts" }));
    expect(v.tail.dev).toEqual([{ kind: "tool", text: "Read src\\a.ts" }]);
    v = applyEvent(v, ev({ type: "node.started", nodeId: "test", visit: 1 }));
    v = applyEvent(
      v,
      ev({ type: "node.finished", nodeId: "test", visit: 1, output: { ok: true, exitCode: 0, stdout: "3 passed\n", stderr: "" }, costUsd: 0, durationMs: 5 }),
    );
    expect(v.tail.test).toEqual([{ kind: "text", text: "3 passed" }]);
  });
});

describe("estado inicial", () => {
  it("emptyView é ocioso", () => {
    expect(emptyView.status).toBe("idle");
    expect(isResumable("idle")).toBe(false);
    expect(isResumable("running")).toBe(false);
  });
});
