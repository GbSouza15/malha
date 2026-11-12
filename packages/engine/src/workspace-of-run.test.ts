import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { RunEvent, RunEventBody, WorkspaceInfo } from "./types.js";
import { workspaceOfRun } from "./worktree.js";

const root = resolve(join("C:", "dados", "malha", "worktrees"));
const info = (over: Partial<WorkspaceInfo> = {}): WorkspaceInfo => ({
  kind: "worktree",
  repo: resolve("C:/repo"),
  path: join(root, "repo-abc12345"),
  branch: "malha/run-abc12345",
  baseCommit: "deadbeef",
  ...over,
});

let seq = 0;
const ev = (body: RunEventBody): RunEvent => ({ ...body, runId: "r", seq: ++seq, ts: "" }) as RunEvent;
const started = (workspace?: WorkspaceInfo) => ev({ type: "run.started", graphId: "g", task: "t", cwd: workspace?.path ?? "/p", workspace });

describe("workspaceOfRun", () => {
  it("devolve o worktree de uma run isolada", () => {
    seq = 0;
    expect(workspaceOfRun([started(info())], root)).toEqual({ info: info(), leftovers: [] });
  });

  it("recusa uma run que não foi isolada", () => {
    seq = 0;
    expect(() => workspaceOfRun([started()], root)).toThrow(/não usou um worktree/);
  });

  it("recusa caminhos fora da pasta de worktrees do app (um evento adulterado não pode apagar pastas alheias)", () => {
    seq = 0;
    const alheio = info({ path: resolve("C:/Users/x/Documentos") });
    expect(() => workspaceOfRun([started(alheio)], root)).toThrow(/não foi criado por este app/);
    // prefixo parecido não conta como "dentro"
    const parecido = info({ path: `${root}-outra${"/"}repo` });
    expect(() => workspaceOfRun([started(parecido)], root)).toThrow(/não foi criado por este app/);
  });

  it("recusa branches que não são da Malha (nunca apagaria a 'main' de alguém)", () => {
    seq = 0;
    expect(() => workspaceOfRun([started(info({ branch: "main" }))], root)).toThrow(/não foi criado por este app/);
  });

  it("recusa run já integrada ou já descartada", () => {
    seq = 0;
    const base = started(info());
    expect(() => workspaceOfRun([base, ev({ type: "workspace.integrated", branch: "malha/run-abc12345", into: "main" })], root)).toThrow(/já foi integrado/);
    expect(() => workspaceOfRun([base, ev({ type: "workspace.discarded", branch: "malha/run-abc12345" })], root)).toThrow(/já foi descartado/);
  });

  it("junta os worktrees de ramos que sobraram, ignorando os que estão fora da pasta do app", () => {
    seq = 0;
    const dentro = { branchId: "f#1:0", to: "a", cwd: join(root, "repo-abc12345.br-a"), ref: "malha/br/repo-abc12345-a" };
    const fora = { branchId: "f#1:1", to: "b", cwd: resolve("C:/Users/x/importante"), ref: "malha/br/b" };
    const semWorktree = { branchId: "f#1:2", to: "c" };
    const events = [started(info()), ev({ type: "fork.started", nodeId: "f", groupId: "f#1", isolated: true, branches: [dentro, fora, semWorktree] })];
    expect(workspaceOfRun(events, root).leftovers).toEqual([{ cwd: dentro.cwd, ref: dentro.ref }]);
  });
});
