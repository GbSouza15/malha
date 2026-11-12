import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { reconstructRunState } from "./replay.js";
import { runGraph } from "./executor.js";
import { gitWorkspace } from "./workspace.js";
import { createRunWorktree, gitIsolation } from "./worktree.js";
import type { AgentRunner, RunEvent, WorkspaceInfo } from "./types.js";

// Integração de verdade: nós de comando (determinísticos e gratuitos) em ramos paralelos,
// cada um num worktree git real, mesclados no join.

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

const noAgents: AgentRunner = {
  run: async () => {
    throw new Error("este teste não usa agentes");
  },
};

/** Comando de shell que grava `content` em `file` (aspas simples dentro de aspas duplas valem no cmd e no sh). */
const write = (file: string, content: string, delayMs = 0) =>
  `node -e "setTimeout(() => require('fs').writeFileSync('${file}', '${content}'), ${delayMs})"`;

function graphOf(a: string, b: string, fork: Record<string, unknown> = {}) {
  return parseGraph({
    version: 1,
    id: "paralelo-git",
    name: "paralelo-git",
    entry: "f",
    nodes: [
      { id: "f", type: "fork", ...fork },
      { id: "a", type: "command", command: a },
      { id: "b", type: "command", command: b },
      { id: "j", type: "join" },
      { id: "fim", type: "end" },
    ],
    edges: [
      { id: "1", from: "f", to: "a" },
      { id: "2", from: "f", to: "b" },
      { id: "3", from: "a", to: "j" },
      { id: "4", from: "b", to: "j" },
      { id: "5", from: "j", to: "fim" },
    ],
  });
}

let base: string;
let repo: string;
let run: WorkspaceInfo;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "malha-par-"));
  repo = join(base, "repo");
  execFileSync("git", ["init", "-q", repo]);
  git(repo, "config", "core.autocrlf", "false");
  writeFileSync(join(repo, "base.txt"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "inicial");
  run = await createRunWorktree({ cwd: repo, root: join(base, "wt"), runId: "abcd1234" });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const collect = () => {
  const events: RunEvent[] = [];
  return { events, sink: { emit: (e: RunEvent) => void events.push(e) } };
};
const joinOutput = (events: RunEvent[]) => {
  const e = events.findLast((x) => x.type === "node.finished" && x.nodeId === "j");
  return e && e.type === "node.finished" ? (e.output as { ok: boolean; results: object; failed: Record<string, { reason: string; message: string }>; conflicts: Array<{ branch: string; files: string[] }> }) : undefined;
};

describe("ramos paralelos em worktrees reais", () => {
  it("dois ramos em arquivos diferentes: ambos chegam ao worktree da run, sem tocar a pasta do usuário", async () => {
    const { events, sink } = collect();
    const res = await runGraph({
      graph: graphOf(write("a.txt", "A", 200), write("b.txt", "B", 200)),
      task: "t",
      cwd: run.path,
      runner: noAgents,
      sink,
      isolation: gitIsolation,
      workspace: (c) => gitWorkspace(c),
      workspaceInfo: run,
    });

    expect(res.status).toBe("completed");
    expect(joinOutput(events)).toMatchObject({ ok: true, failed: {}, conflicts: [] });
    expect(readFileSync(join(run.path, "a.txt"), "utf8")).toBe("A");
    expect(readFileSync(join(run.path, "b.txt"), "utf8")).toBe("B");

    // A pasta do usuário e a branch dele não foram tocadas.
    expect(existsSync(join(repo, "a.txt"))).toBe(false);
    expect(git(repo, "status", "--porcelain")).toBe("");

    // O histórico da branch da run tem os commits dos nós e dos merges; os worktrees dos ramos sumiram.
    const log = git(run.path, "log", "--format=%s");
    expect(log).toContain("malha: a");
    expect(log).toContain("malha: b");
    expect(log).toMatch(/malha: junta malha\/br\//);
    expect(git(repo, "branch", "--list", "malha/br/*")).toBe("");
    expect(git(run.path, "status", "--porcelain")).toBe("");
  });

  it("cada ramo recebe o diff só do que ele mudou (rastreio por worktree)", async () => {
    const { events, sink } = collect();
    await runGraph({
      graph: graphOf(write("a.txt", "A", 200), write("b.txt", "B", 200)),
      task: "t",
      cwd: run.path,
      runner: noAgents,
      sink,
      isolation: gitIsolation,
      workspace: (c) => gitWorkspace(c),
    });
    const changed = (nodeId: string) => {
      const e = events.find((x) => x.type === "node.finished" && x.nodeId === nodeId);
      return e && e.type === "node.finished" ? e.changes?.files.map((f) => f.path) : undefined;
    };
    expect(changed("a")).toEqual(["a.txt"]);
    expect(changed("b")).toEqual(["b.txt"]);
  });

  it("dois ramos editando o mesmo arquivo: o segundo conflita, o primeiro vale e o worktree fica limpo", async () => {
    const { events, sink } = collect();
    const res = await runGraph({
      graph: graphOf(write("c.txt", "DO-A", 150), write("c.txt", "DO-B", 150)),
      task: "t",
      cwd: run.path,
      runner: noAgents,
      sink,
      isolation: gitIsolation,
      workspace: (c) => gitWorkspace(c),
    });

    expect(res.status).toBe("completed");
    const out = joinOutput(events)!;
    expect(out.ok).toBe(false);
    expect(out.conflicts).toEqual([{ branch: "b", files: ["c.txt"] }]);
    expect(out.failed.b).toMatchObject({ reason: "merge_conflict" });
    expect(Object.keys(out.results)).toEqual(["a"]);
    expect(readFileSync(join(run.path, "c.txt"), "utf8")).toBe("DO-A"); // sem marcadores de conflito
    expect(git(run.path, "status", "--porcelain")).toBe("");
  });

  it("sem isolamento, ramos simultâneos na mesma pasta não recebem diff (misturaria os dois)", async () => {
    const { events, sink } = collect();
    await runGraph({
      graph: graphOf(write("a.txt", "A", 250), write("b.txt", "B", 250)),
      task: "t",
      cwd: run.path,
      runner: noAgents,
      sink,
      workspace: (c) => gitWorkspace(c),
    });
    for (const id of ["a", "b"]) {
      const e = events.find((x) => x.type === "node.finished" && x.nodeId === id);
      expect(e && e.type === "node.finished" && e.changes).toBeFalsy();
    }
    // mas o trabalho em si acontece normalmente
    expect(existsSync(join(run.path, "a.txt")) && existsSync(join(run.path, "b.txt"))).toBe(true);
  });

  it("cancelar com um ramo ainda rodando e retomar: só ele volta, no mesmo worktree, e o join conclui", async () => {
    const ac = new AbortController();
    const second = collect();
    const slow = `node -e "setTimeout(() => {}, 60000)"`;
    const p = runGraph({
      graph: graphOf(slow, write("b.txt", "B", 0)),
      task: "t",
      cwd: run.path,
      runner: noAgents,
      sink: second.sink,
      isolation: gitIsolation,
      workspace: (c) => gitWorkspace(c),
      signal: ac.signal,
    });
    // Espera o ramo rápido (b) chegar ao join; o lento (a) continua rodando.
    for (let i = 0; i < 200 && !second.events.some((e) => e.type === "join.arrived"); i++) await new Promise((r) => setTimeout(r, 100));
    expect(second.events.some((e) => e.type === "join.arrived")).toBe(true);
    ac.abort();
    expect((await p).status).toBe("cancelled");

    const fixedGraph = graphOf(write("a.txt", "A", 0), write("b.txt", "B", 0)); // o usuário trocou o comando lento
    const check = reconstructRunState(fixedGraph, second.events);
    if (!check.ok) throw new Error(check.reason);
    expect(check.state.tokens.map((t) => t.current)).toEqual(["a"]); // b já tinha chegado ao join
    expect(check.state.groups[0]!.branches.every((b) => b.ws)).toBe(true);

    const third = collect();
    const r3 = await runGraph({
      graph: fixedGraph,
      task: "t",
      cwd: run.path,
      runner: noAgents,
      sink: third.sink,
      isolation: gitIsolation,
      workspace: (c) => gitWorkspace(c),
      resume: check.state,
      runId: check.state.runId,
    });
    expect(r3.status).toBe("completed");
    expect(joinOutput(third.events)).toMatchObject({ ok: true });
    expect(readFileSync(join(run.path, "a.txt"), "utf8")).toBe("A");
    expect(readFileSync(join(run.path, "b.txt"), "utf8")).toBe("B");
    expect(git(repo, "branch", "--list", "malha/br/*")).toBe("");
  });
});
