import type { Graph } from "@malha/graph-schema";
import type {
  CheckResult,
  FailureReason,
  GroupSnapshot,
  ResumeState,
  RunEvent,
  RunStatus,
  TokenSnapshot,
  WorkspaceInfo,
} from "./types.js";

// Reconstrói, a partir dos eventos gravados, o ponto em que uma run parou: a linha principal e cada
// ramo de fork ainda em andamento. Módulo puro (sem Node), usado também pelo renderer via "@malha/engine/replay".
// A lógica espelha o executor: qualquer mudança nos eventos que ele emite precisa ser refletida aqui.

export type ResumeCheck = { ok: true; state: ResumeState } | { ok: false; reason: string };

interface Tok extends TokenSnapshot {
  status: "active" | "parked" | "done" | "failed";
  inflight: { nodeId: string; visit: number } | null;
  /** Nó que terminou sem que nenhuma aresta fosse seguida depois (no_edge, gate reprovado, fim…). */
  finishedNoEdge: string | null;
}

interface Grp {
  id: string;
  forkNode: string;
  isolated: boolean;
  parentId: string;
  branches: GroupSnapshot["branches"];
  settled: Set<string>;
  arrived: Map<string, { from?: string }>;
  failed: Map<string, { reason: FailureReason; message: string }>;
  joinNode?: string;
  released: boolean;
}

export function reconstructRunState(graph: Graph, events: RunEvent[]): ResumeCheck {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const started = sorted.find((e) => e.type === "run.started");
  if (!started || started.type !== "run.started") return { ok: false, reason: "a run não tem o evento de início" };

  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  // Sem protótipo: ids como "__proto__" viram chaves comuns (o mesmo cuidado do executor).
  const outputs = Object.create(null) as Record<string, unknown>;
  const visits = Object.create(null) as Record<string, number>;
  const toks = new Map<string, Tok>();
  const groups = new Map<string, Grp>();
  let costUsd = 0;
  let finalStatus: RunStatus | undefined;
  let workspace: WorkspaceInfo | undefined = started.workspace;
  let workspaceGone: string | undefined;
  let baseline: CheckResult[] | undefined;

  const tok = (e: RunEvent) => toks.get(e.branch ?? "main");

  for (const e of sorted) {
    switch (e.type) {
      case "run.started":
        toks.set("main", { id: "main", current: graph.entry, cwd: e.cwd, groups: [], status: "active", inflight: null, finishedNoEdge: null });
        workspace = e.workspace;
        break;
      case "node.started": {
        const t = tok(e);
        if (!t) break;
        t.inflight = { nodeId: e.nodeId, visit: e.visit };
        t.finishedNoEdge = null;
        visits[e.nodeId] = e.visit;
        break;
      }
      case "node.finished": {
        const t = tok(e);
        outputs[e.nodeId] = e.output;
        costUsd += e.costUsd;
        if (t) {
          t.inflight = null;
          t.finishedNoEdge = e.nodeId;
        }
        break;
      }
      case "edge.taken": {
        const t = tok(e);
        if (!t) break;
        t.current = e.to;
        t.prevId = e.from;
        t.prevOutput = outputs[e.from];
        t.finishedNoEdge = null;
        break;
      }
      case "fork.started": {
        const parent = tok(e);
        if (!parent) break;
        // O pai fica parado até o join. A partir daqui o fork não deve ser refeito, mesmo se a run parar antes do node.finished.
        parent.status = "parked";
        parent.inflight = null;
        parent.finishedNoEdge = null;
        groups.set(e.groupId, {
          id: e.groupId,
          forkNode: e.nodeId,
          isolated: e.isolated,
          parentId: parent.id,
          branches: e.branches.map((b) => ({ id: b.branchId, to: b.to, ws: b.cwd && b.ref ? { cwd: b.cwd, ref: b.ref } : undefined })),
          settled: new Set(),
          arrived: new Map(),
          failed: new Map(),
          released: false,
        });
        for (const b of e.branches) {
          toks.set(b.branchId, {
            id: b.branchId,
            current: b.to,
            prevId: e.nodeId,
            prevOutput: forkOutput(e.branches.map((x) => x.to)),
            cwd: b.cwd ?? parent.cwd,
            groups: [...parent.groups, e.groupId],
            status: "active",
            inflight: null,
            finishedNoEdge: null,
          });
        }
        break;
      }
      case "branch.ended": {
        groups.get(e.groupId)?.settled.add(e.branchId);
        const t = toks.get(e.branchId);
        if (t) t.status = "done";
        break;
      }
      case "branch.failed": {
        const g = groups.get(e.groupId);
        g?.failed.set(e.branchId, { reason: e.reason, message: e.message });
        g?.settled.add(e.branchId);
        const t = toks.get(e.branchId);
        if (t) t.status = "failed";
        break;
      }
      case "join.arrived": {
        const g = groups.get(e.groupId);
        if (g) {
          g.arrived.set(e.branchId, { from: e.from });
          g.joinNode ??= e.nodeId;
          g.settled.add(e.branchId);
        }
        const t = toks.get(e.branchId);
        if (t) t.status = "done";
        break;
      }
      case "join.released": {
        const g = groups.get(e.groupId);
        const parent = g && toks.get(g.parentId);
        if (g && parent) {
          g.released = true;
          parent.status = "active";
          parent.current = e.nodeId;
          parent.inflight = null;
          parent.finishedNoEdge = null;
        }
        break;
      }
      case "workspace.integrated":
        workspaceGone = "o trabalho desta run já foi integrado na branch do repositório";
        break;
      case "workspace.discarded":
        workspaceGone = "o worktree desta run foi descartado";
        break;
      case "run.finished":
        finalStatus = e.status;
        break;
      case "run.resumed":
        finalStatus = undefined;
        break;
      case "baseline.measured":
        baseline = e.results;
        break;
    }
  }

  if (finalStatus === "completed") return { ok: false, reason: "a run já terminou com sucesso" };
  if (workspaceGone) return { ok: false, reason: workspaceGone };

  // Join que já tinha sido liberado mas não terminou (a run caiu no meio): libera de novo (o merge é idempotente).
  for (const g of groups.values()) {
    const parent = toks.get(g.parentId);
    if (g.released && parent?.inflight && parent.inflight.nodeId === g.joinNode) {
      visits[g.joinNode] = Math.max(0, parent.inflight.visit - 1);
      parent.inflight = null;
      parent.status = "parked";
      g.released = false;
    }
  }

  // Ramos que falharam num fork ainda sem join são refeitos: é para isso que se retoma.
  for (const g of groups.values()) {
    if (g.released) continue;
    for (const [id] of [...g.failed]) {
      const t = toks.get(id);
      if (!t) continue;
      const endNode = t.finishedNoEdge ? nodes.get(t.finishedNoEdge) : undefined;
      if (endNode?.type === "end") continue; // falhou de propósito (nó de fim com falha): não há o que refazer
      t.status = "active";
      g.failed.delete(id);
      g.settled.delete(id);
    }
  }

  // Cursores ativos voltam a rodar do nó em que estavam.
  const active: Tok[] = [];
  for (const t of toks.values()) {
    if (t.status !== "active") continue;
    if (t.inflight) {
      // Nó interrompido ou que falhou: roda de novo, e essa visita não conta.
      t.current = t.inflight.nodeId;
      visits[t.current] = Math.max(0, t.inflight.visit - 1);
    } else if (t.finishedNoEdge) {
      const node = nodes.get(t.finishedNoEdge);
      if (node?.type === "end") return { ok: false, reason: `o fluxo terminou no nó de fim "${t.finishedNoEdge}"` };
      // Terminou mas não achou saída (no_edge) ou foi reprovado no gate: refaz esse nó.
      t.current = t.finishedNoEdge;
      visits[t.current] = Math.max(0, (visits[t.current] ?? 1) - 1);
      // Um join já executado não se refaz: o nó repassa a própria saída para as arestas decidirem de novo.
      if (node?.type === "join") t.prevOutput = outputs[node.id];
    }
    if (!nodes.has(t.current)) return { ok: false, reason: `o nó "${t.current}" não existe mais no pipeline` };
    active.push(t);
  }

  const pending: GroupSnapshot[] = [];
  for (const g of groups.values()) {
    if (g.released) continue;
    const parent = toks.get(g.parentId)!;
    pending.push({
      id: g.id,
      forkNode: g.forkNode,
      isolated: g.isolated,
      parent: snapshot(parent),
      branches: g.branches,
      settled: [...g.settled],
      arrived: Object.fromEntries(g.arrived),
      failed: Object.fromEntries(g.failed),
      joinNode: g.joinNode,
    });
  }

  if (active.length === 0 && pending.length === 0) return { ok: false, reason: "não há nada a retomar nesta run" };

  const first = active[0];
  return {
    ok: true,
    state: {
      runId: started.runId,
      task: started.task,
      cwd: started.cwd,
      tokens: active.map(snapshot),
      groups: pending,
      currentNodeId: first?.current ?? graph.entry,
      prevId: first?.prevId,
      prevOutput: first?.prevOutput,
      outputs,
      visits,
      costUsd,
      lastSeq: sorted.at(-1)?.seq ?? 0,
      workspace,
      baseline,
    },
  };
}

/** Saída de um nó fork: os alvos dos ramos, na ordem das arestas. Igual no executor e aqui. */
export const forkOutput = (targets: string[]) => ({ branches: targets });

function snapshot(t: Tok): TokenSnapshot {
  return { id: t.id, current: t.current, prevId: t.prevId, prevOutput: t.prevOutput, cwd: t.cwd, groups: t.groups };
}
