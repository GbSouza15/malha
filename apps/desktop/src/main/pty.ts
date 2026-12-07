import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { app } from "electron";
import type { IPty } from "@lydell/node-pty";
import type { WorkspaceInfo } from "@malha/engine";
import type { CliAgentId, PtyInfo } from "../shared/api";
import { Activity, Backlog } from "./ptyCore";

// Terminais de verdade (pseudo-terminal do Windows, ConPTY): o seu shell e os agentes de linha de comando
// (Claude Code, Codex, Gemini, Aider), cada um no seu terminal e, se você quiser, na sua cópia (worktree).

type PtyModule = typeof import("@lydell/node-pty");
let ptyModule: PtyModule | null = null;

/** O node-pty: no app instalado vem de resources/node-pty (fora do asar: tem .node e um worker); em dev, do node_modules. */
function loadPty(): PtyModule {
  if (ptyModule) return ptyModule;
  const req = createRequire(__filename);
  ptyModule = (app.isPackaged ? req(join(process.resourcesPath, "node-pty", "lib", "index.js")) : req("@lydell/node-pty")) as PtyModule;
  return ptyModule;
}

const MAX_PTYS = 16;
const FLUSH_MS = 12;
/** Trabalho que vale um aviso quando o agente para (a janela fechada ou em segundo plano). */
const LONG_WORK_MS = 8_000;

interface Entry {
  info: PtyInfo;
  proc: IPty;
  backlog: Backlog;
  activity: Activity;
  pending: string;
  flush: NodeJS.Timeout | null;
  workspace: WorkspaceInfo | null;
  busySince: number;
}

export interface PtyEvents {
  data(e: { id: string; data: string }): void;
  state(p: PtyInfo): void;
  removed(id: string): void;
  /** Um agente parou de trabalhar (talvez esperando você). */
  idle?(p: PtyInfo): void;
}

export interface PtySpawn {
  projectId: string;
  title: string;
  agent: CliAgentId | null;
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
  workspace: WorkspaceInfo | null;
}

export class PtyManager {
  private readonly entries = new Map<string, Entry>();
  private ticker: NodeJS.Timeout | null = null;

  constructor(private readonly events: PtyEvents) {}

  list(projectId: string): PtyInfo[] {
    return [...this.entries.values()].filter((e) => e.info.projectId === projectId).map((e) => ({ ...e.info }));
  }

  get(id: string): PtyInfo | null {
    const e = this.entries.get(id);
    return e ? { ...e.info } : null;
  }

  workspaceOf(id: string): WorkspaceInfo | null {
    return this.entries.get(id)?.workspace ?? null;
  }

  count(): number {
    return this.entries.size;
  }

  spawn(o: PtySpawn): PtyInfo {
    if (this.entries.size >= MAX_PTYS) throw new Error(`no máximo ${MAX_PTYS} terminais abertos: feche algum`);
    const proc = loadPty().spawn(o.file, o.args, { name: "xterm-256color", cols: o.cols, rows: o.rows, cwd: o.cwd, env: o.env, useConpty: true });
    const info: PtyInfo = {
      id: randomUUID(),
      projectId: o.projectId,
      title: o.title,
      agent: o.agent,
      cwd: o.cwd,
      branch: o.workspace?.branch ?? null,
      running: true,
      exitCode: null,
      busy: false,
      startedAt: new Date().toISOString(),
    };
    const e: Entry = { info, proc, backlog: new Backlog(), activity: new Activity(), pending: "", flush: null, workspace: o.workspace, busySince: 0 };
    this.entries.set(info.id, e);
    proc.onData((data) => {
      e.backlog.push(data);
      e.pending += data;
      e.flush ??= setTimeout(() => this.flush(e), FLUSH_MS);
      if (e.activity.output(Date.now(), data.length)) this.setBusy(e, true);
    });
    proc.onExit(({ exitCode }) => {
      this.flush(e);
      e.info.running = false;
      e.info.exitCode = exitCode;
      e.info.busy = false;
      this.events.state({ ...e.info });
    });
    this.startTicker();
    return { ...info };
  }

  attach(id: string): string {
    return this.entries.get(id)?.backlog.text() ?? "";
  }

  write(id: string, data: string): void {
    const e = this.entries.get(id);
    if (!e || !e.info.running) return;
    e.activity.input(Date.now());
    e.proc.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const e = this.entries.get(id);
    if (!e || !e.info.running) return;
    try {
      e.proc.resize(cols, rows);
    } catch {
      // o processo acabou de sair
    }
  }

  /** Para o que roda no terminal; ele continua na lista (com o que mostrou), parado. */
  kill(id: string): void {
    const e = this.entries.get(id);
    if (!e?.info.running) return;
    try {
      e.proc.kill();
    } catch {
      // já saiu
    }
  }

  /** Fecha o terminal (para o processo, se ainda roda) e o tira da lista. A cópia (worktree), se houver, fica no disco. */
  close(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    this.kill(id);
    if (e.flush) clearTimeout(e.flush);
    this.entries.delete(id);
    this.events.removed(id);
    if (this.entries.size === 0) this.stopTicker();
  }

  stopAll(): void {
    for (const id of [...this.entries.keys()]) this.close(id);
  }

  private flush(e: Entry): void {
    if (e.flush) clearTimeout(e.flush);
    e.flush = null;
    if (!e.pending) return;
    const data = e.pending;
    e.pending = "";
    this.events.data({ id: e.info.id, data });
  }

  private setBusy(e: Entry, busy: boolean): void {
    e.info.busy = busy;
    // Só avisa depois de um trabalho de verdade (não ao abrir o agente nem depois de uma resposta rápida).
    const worked = Date.now() - e.busySince;
    if (busy) e.busySince = Date.now();
    this.events.state({ ...e.info });
    if (!busy && e.info.agent && e.info.running && worked >= LONG_WORK_MS) this.events.idle?.({ ...e.info });
  }

  private startTicker(): void {
    if (this.ticker) return;
    this.ticker = setInterval(() => {
      const now = Date.now();
      for (const e of this.entries.values()) if (e.info.running && e.activity.tick(now)) this.setBusy(e, false);
    }, 500);
    this.ticker.unref();
  }

  private stopTicker(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }
}
