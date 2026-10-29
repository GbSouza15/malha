import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { runGraph, type EventSink, type GateHandler, type RunEvent } from "@malha/engine";
import { parseGraph } from "@malha/graph-schema";
import { ClaudeCliRunner } from "@malha/runner-claude-cli";
import { SqliteRunStore } from "@malha/store-sqlite";
import { formatEvent } from "./format.js";

const USAGE = `malha — pipelines de agentes em grafo

Uso:
  malha validate <grafo.json>
  malha run <grafo.json> --task "<tarefa>" [--cwd <dir>] [--model <modelo>] [--yes] [--db <arquivo>]
  malha runs [--db <arquivo>]
  malha events <runId> [--db <arquivo>]

Opções:
  --task    tarefa entregue aos agentes (obrigatória em "run")
  --cwd     diretório de trabalho dos agentes (padrão: diretório atual)
  --model   modelo padrão para nós que não definem um
  --yes     aprova gates automaticamente (sem perguntar)
  --db      SQLite do histórico (padrão: ~/.malha/malha.db)
`;

function loadGraph(file: string) {
  const raw = JSON.parse(readFileSync(resolve(file), "utf8"));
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
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, arg] = positionals;
  const dbPath = values.db ?? join(homedir(), ".malha", "malha.db");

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
        const res = await runGraph({
          graph,
          task: values.task,
          cwd: resolve(values.cwd ?? process.cwd()),
          runner: new ClaudeCliRunner({ defaultModel: values.model }),
          gate: consoleGate(values.yes),
          sink,
          signal: ac.signal,
        });
        console.log(`\nhistórico: malha events ${res.runId}`);
        return res.status === "completed" ? 0 : res.status === "cancelled" ? 130 : 2;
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
