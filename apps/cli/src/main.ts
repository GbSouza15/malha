import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  createRunWorktree,
  discardRunWorktree,
  gitIsolation,
  gitWorkspace,
  integrateRunWorktree,
  reconstructRunState,
  runGraph,
  workspaceOfRun,
  type EventSink,
  type GateHandler,
  type RunEvent,
  type WorkspaceInfo,
} from "@malha/engine";
import { parseGraph } from "@malha/graph-schema";
import { ClaudeCliRunner } from "@malha/runner-claude-cli";
import { SqliteRunStore } from "@malha/store-sqlite";
import { formatEvent } from "./format.js";

const USAGE = `malha — pipelines de agentes em grafo

Uso:
  malha validate <grafo.json>
  malha run <grafo.json> --task "<tarefa>" [--cwd <dir>] [--isolate] [--model <modelo>] [--yes] [--db <arquivo>]
  malha resume <runId> <grafo.json> [--model <modelo>] [--yes] [--db <arquivo>]
  malha integrate <runId> [--db <arquivo>]
  malha discard <runId> [--db <arquivo>]
  malha runs [--db <arquivo>]
  malha events <runId> [--db <arquivo>]

Opções:
  --task     tarefa entregue aos agentes (obrigatória em "run")
  --cwd      diretório de trabalho dos agentes (padrão: diretório atual)
  --isolate  roda num worktree git próprio (branch malha/run-…): a pasta não é tocada até você
             rodar "malha integrate". Exige um repositório com ao menos um commit.
  --model    modelo padrão para nós que não definem um
  --yes      aprova gates automaticamente (sem perguntar)
  --db       SQLite do histórico (padrão: ~/.malha/malha.db); os worktrees ficam em <pasta do db>/worktrees
`;

/**
 * Pasta de onde o usuário digitou o comando. Rodando via `pnpm --filter`, o processo começa dentro de
 * `apps/cli`; o pnpm guarda a pasta original em INIT_CWD. Caminhos relativos valem a partir dela.
 */
const userCwd = () => process.env["INIT_CWD"] ?? process.cwd();
const fromUser = (p: string) => resolve(userCwd(), p);

function loadGraph(file: string) {
  const raw = JSON.parse(readFileSync(fromUser(file), "utf8"));
  return parseGraph(raw);
}

function consoleGate(autoApprove: boolean): GateHandler {
  return async (req, signal) => {
    console.log(`\n⏸ Gate "${req.nodeId}": ${req.prompt}`);
    console.log(`  contexto: ${JSON.stringify(req.context, null, 2)?.slice(0, 1500)}`);
    if (autoApprove) {
      console.log("  (--yes) aprovado automaticamente\n");
      return { approved: true };
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const ans = (await rl.question("  Aprovar? [s/N] ", { signal })).trim().toLowerCase();
      return { approved: ans === "s" || ans === "y" || ans === "sim" };
    } finally {
      rl.close();
    }
  };
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      task: { type: "string" },
      cwd: { type: "string" },
      model: { type: "string" },
      db: { type: "string" },
      yes: { type: "boolean", default: false },
      isolate: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, arg] = positionals;
  const dbPath = values.db ? fromUser(values.db) : join(homedir(), ".malha", "malha.db");
  const worktreeRoot = join(dirname(dbPath), "worktrees");

  if (values.help || !command) {
    console.log(USAGE);
    return command ? 0 : 1;
  }

  switch (command) {
    case "validate": {
      if (!arg) throw new Error("informe o arquivo do grafo");
      const g = loadGraph(arg);
      console.log(`✔ "${g.name}" válido · ${g.nodes.length} nós · ${g.edges.length} arestas · entrada: ${g.entry}`);
      return 0;
    }

    case "run": {
      if (!arg) throw new Error("informe o arquivo do grafo");
      if (!values.task) throw new Error('informe a tarefa com --task "..."');
      const graph = loadGraph(arg);
      const store = new SqliteRunStore(dbPath);
      const printer: EventSink = {
        emit(e: RunEvent) {
          const line = formatEvent(e);
          if (line) console.log(line);
        },
      };
      const sink: EventSink = {
        async emit(e) {
          await store.emit(e);
          await printer.emit(e);
        },
      };

      const ac = new AbortController();
      process.once("SIGINT", () => {
        console.log("\n⏹ cancelando…");
        ac.abort();
      });

      try {
        const runId = randomUUID();
        let cwd = fromUser(values.cwd ?? ".");
        let workspace: WorkspaceInfo | undefined;
        if (values.isolate) {
          workspace = await createRunWorktree({ cwd, root: worktreeRoot, runId });
          cwd = workspace.path;
          console.log(`⑂ worktree ${workspace.branch}\n  ${workspace.path}`);
        }
        const res = await runGraph({
          graph,
          task: values.task,
          cwd,
          runId,
          runner: new ClaudeCliRunner({ defaultModel: values.model }),
          gate: consoleGate(values.yes),
          sink,
          signal: ac.signal,
          workspace: (dir) => gitWorkspace(dir),
          isolation: workspace ? gitIsolation : undefined,
          workspaceInfo: workspace,
        });
        console.log(`\nhistórico: malha events ${res.runId}`);
        if (res.status !== "completed") console.log(`para continuar: malha resume ${res.runId} ${arg}`);
        if (workspace) {
          console.log(`para levar o resultado para a sua branch: malha integrate ${res.runId}   (ou descartar: malha discard ${res.runId})`);
        }
        return res.status === "completed" ? 0 : res.status === "cancelled" ? 130 : 2;
      } finally {
        store.close();
      }
    }

    case "resume": {
      const [, runId, graphFile] = positionals;
      if (!runId || !graphFile) throw new Error("uso: malha resume <runId> <grafo.json>");
      const graph = loadGraph(graphFile);
      const store = new SqliteRunStore(dbPath);
      try {
        const row = store.getRun(runId);
        if (!row) throw new Error(`run não encontrada: ${runId}`);
        if (row.graphId !== graph.id) throw new Error(`a run é do pipeline "${row.graphId}", mas o arquivo é "${graph.id}"`);
        const check = reconstructRunState(graph, store.getEvents(runId));
        if (!check.ok) throw new Error(`não dá para retomar: ${check.reason}`);

        const sink: EventSink = {
          async emit(e) {
            await store.emit(e);
            const line = formatEvent(e);
            if (line) console.log(line);
          },
        };
        const ac = new AbortController();
        process.once("SIGINT", () => {
          console.log("\n⏹ cancelando…");
          ac.abort();
        });
        const res = await runGraph({
          graph,
          task: check.state.task,
          cwd: check.state.cwd,
          runner: new ClaudeCliRunner({ defaultModel: values.model }),
          gate: consoleGate(values.yes),
          sink,
          signal: ac.signal,
          runId,
          resume: check.state,
          workspace: (dir) => gitWorkspace(dir),
          isolation: check.state.workspace ? gitIsolation : undefined,
          workspaceInfo: check.state.workspace,
        });
        if (res.status !== "completed") console.log(`para continuar de novo: malha resume ${runId} ${graphFile}`);
        return res.status === "completed" ? 0 : res.status === "cancelled" ? 130 : 2;
      } finally {
        store.close();
      }
    }

    case "integrate":
    case "discard": {
      if (!arg) throw new Error(`uso: malha ${command} <runId>`);
      const store = new SqliteRunStore(dbPath);
      try {
        if (!store.getRun(arg)) throw new Error(`run não encontrada: ${arg}`);
        const events = store.getEvents(arg);
        const { info, leftovers } = workspaceOfRun(events, worktreeRoot);
        const seq = (events.at(-1)?.seq ?? 0) + 1;
        const record = (body: object) => store.emit({ ...body, runId: arg, seq, ts: new Date().toISOString() } as RunEvent);

        if (command === "discard") {
          await discardRunWorktree(info, leftovers);
          record({ type: "workspace.discarded", branch: info.branch });
          console.log(`✔ worktree e branch "${info.branch}" removidos`);
          return 0;
        }
        const res = await integrateRunWorktree(info);
        if (!res.ok) {
          console.error(`✘ não foi possível integrar: ${res.message}\n  o worktree continua intacto em ${info.path}`);
          return 2;
        }
        await discardRunWorktree(info, leftovers).catch(() => undefined);
        record({ type: "workspace.integrated", branch: info.branch, into: res.into, commit: res.commit });
        console.log(`✔ integrado em "${res.into}" (commit ${res.commit.slice(0, 7)}); worktree temporário removido`);
        return 0;
      } finally {
        store.close();
      }
    }

    case "runs": {
      const store = new SqliteRunStore(dbPath);
      try {
        const runs = store.listRuns();
        if (runs.length === 0) console.log("nenhuma run registrada ainda");
        for (const r of runs) {
          console.log(
            `${r.id}  ${r.status.padEnd(9)}  US$ ${r.costUsd.toFixed(4)}  ${r.startedAt}  ${r.graphId}  "${r.task.slice(0, 50)}"`,
          );
        }
        return 0;
      } finally {
        store.close();
      }
    }

    case "events": {
      if (!arg) throw new Error("informe o runId");
      const store = new SqliteRunStore(dbPath);
      try {
        const events = store.getEvents(arg);
        if (events.length === 0) throw new Error(`run não encontrada: ${arg}`);
        for (const e of events) {
          const line = formatEvent(e);
          if (line) console.log(line);
        }
        return 0;
      } finally {
        store.close();
      }
    }

    default:
      console.error(`comando desconhecido: ${command}\n`);
      console.log(USAGE);
      return 1;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(`erro: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  },
);
