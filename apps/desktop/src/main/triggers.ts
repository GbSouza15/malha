import { randomBytes } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import type { Graph } from "@malha/graph-schema";
import { describeTrigger, graphFingerprint, matchesPattern, nextRun, triggerTask, type TriggerSpec, type TriggerStatus } from "../shared/triggers";

// Dispara os pipelines sozinho, enquanto o app está aberto: no horário, quando um arquivo muda ou quando chega um
// webhook. O app roda uma execução por vez: o que dispara durante outra execução espera, e disparos repetidos do
// mesmo gatilho viram um só (um gatilho de 1 minuto não empilha execuções).

export interface Automation {
  id: string;
  graphId: string;
  nodeId: string;
  /** Cópia do pipeline de quando foi ativado: editar depois não muda o que está rodando sem você pedir. */
  graph: Graph;
  enabled: boolean;
  /** Segredo do webhook. */
  token: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunId: string | null;
  lastStatus: TriggerStatus["lastStatus"];
  lastError: string | null;
}

export const automationId = (graphId: string, nodeId: string) => `${graphId}:${nodeId}`;
export const newWebhookToken = () => randomBytes(24).toString("base64url");

export function triggerOf(a: Pick<Automation, "graph" | "nodeId">): TriggerSpec {
  const node = a.graph.nodes.find((n) => n.id === a.nodeId);
  if (node?.type !== "trigger") throw new Error("o bloco de gatilho não existe mais neste pipeline");
  return node;
}

export interface TriggerDeps {
  load(): Automation[];
  save(a: Automation): void;
  /** Começa a execução. Resolve quando ela COMEÇA, com o id; lança se nem deu para começar. */
  start(a: Automation, task: string, onDone: (status: "completed" | "failed" | "cancelled", message?: string) => void): Promise<string>;
  isBusy(): boolean;
  changed(): void;
  now?(): number;
}

const TICK_MS = 15_000;
const MAX_BODY = 1024 * 1024;
const FIRST_PORT = 47821;
/** Depois de uma execução, as mudanças que ela mesma fez na pasta não podem disparar o gatilho de novo. */
const FILE_COOLDOWN_MS = 8_000;
const FILE_DEBOUNCE_MS = 3_000;

export class TriggerManager {
  private list: Automation[] = [];
  private queue = new Map<string, { event: string; external?: string }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private watchers = new Map<string, FSWatcher>();
  private debounce = new Map<string, ReturnType<typeof setTimeout>>();
  private cooldownUntil = new Map<string, number>();
  private running: string | null = null;
  private server: Server | null = null;
  private port: number | null = null;

  constructor(private readonly deps: TriggerDeps) {}

  private now = () => (this.deps.now ?? Date.now)();

  start(): void {
    this.list = this.deps.load();
    // Um horário que passou com o app fechado não roda atrasado: volta a contar a partir de agora.
    for (const a of this.list) {
      if (a.lastStatus === "running") a.lastStatus = null; // o app fechou no meio dela
      this.schedule(a);
    }
    this.syncListeners();
    this.timer ??= setInterval(() => this.tick(), TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
    for (const t of this.debounce.values()) clearTimeout(t);
    this.debounce.clear();
    this.server?.close();
    this.server = null;
    this.port = null;
  }

  private schedule(a: Automation) {
    const next = a.enabled ? nextRun(triggerOf(a), this.now()) : null;
    a.nextRunAt = next === null ? null : new Date(next).toISOString();
    this.deps.save(a);
  }

  /** Exposto para os testes: é o que o relógio chama. */
  tick(): void {
    const now = this.now();
    for (const a of this.list) {
      if (a.enabled && a.nextRunAt && Date.parse(a.nextRunAt) <= now) {
        this.enqueue(a, "horário marcado");
        this.schedule(a);
      }
    }
    void this.pump();
  }

  private enqueue(a: Automation, event: string, external?: string) {
    this.queue.set(a.id, { event, external }); // o mais recente vale: disparos repetidos viram um
  }

  /** Começa o próximo da fila, se o app estiver livre. */
  async pump(): Promise<void> {
    if (this.running || this.deps.isBusy()) return;
    const next = [...this.queue.entries()][0];
    if (!next) return;
    const [id, why] = next;
    this.queue.delete(id);
    const a = this.list.find((x) => x.id === id);
    if (!a || !a.enabled) return void this.pump();
    this.running = id;
    a.lastRunAt = new Date(this.now()).toISOString();
    a.lastStatus = "running";
    a.lastError = null;
    try {
      const trigger = triggerOf(a);
      a.lastRunId = await this.deps.start(a, triggerTask(trigger.task, why.event, why.external), (status, message) => {
        a.lastStatus = status;
        a.lastError = status === "failed" ? (message ?? "a execução falhou") : null;
        // Removido durante a execução: não volta para o banco.
        if (this.list.includes(a)) this.deps.save(a);
        this.running = null;
        this.cooldownUntil.set(a.id, this.now() + FILE_COOLDOWN_MS);
        this.deps.changed();
        void this.pump();
      });
      this.deps.save(a);
      this.deps.changed();
    } catch (err) {
      a.lastStatus = "failed";
      a.lastError = err instanceof Error ? err.message : String(err);
      this.deps.save(a);
      this.running = null;
      this.deps.changed();
      void this.pump();
    }
  }

  // ── O que a tela usa ─────────────────────────────────────────────────

  statuses(): TriggerStatus[] {
    return this.list.map((a) => {
      const t = triggerOf(a);
      return {
        id: a.id,
        graphId: a.graphId,
        nodeId: a.nodeId,
        pipeline: a.graph.name,
        cwd: t.cwd,
        name: t.label?.trim() || t.id,
        summary: describeTrigger(t),
        kind: t.kind,
        enabled: a.enabled,
        nextRunAt: a.nextRunAt,
        lastRunAt: a.lastRunAt,
        lastRunId: a.lastRunId,
        lastStatus: a.lastStatus,
        lastError: a.lastError,
        webhookUrl: t.kind === "webhook" && this.port ? `http://127.0.0.1:${this.port}/gatilho/${a.token}` : null,
        fingerprint: graphFingerprint(a.graph),
      };
    });
  }

  /** Ativa, ou atualiza a cópia guardada do pipeline. O endereço do webhook não muda ao atualizar. */
  async activate(graph: Graph, nodeId: string): Promise<void> {
    const id = automationId(graph.id, nodeId);
    const old = this.list.find((a) => a.id === id);
    // Atualiza o mesmo objeto: se ele estiver rodando agora, o resultado da execução continua caindo nele.
    const a: Automation = old
      ? Object.assign(old, { graph, enabled: true })
      : { id, graphId: graph.id, nodeId, graph, enabled: true, token: newWebhookToken(), nextRunAt: null, lastRunAt: null, lastRunId: null, lastStatus: null, lastError: null };
    if (!old) this.list = [...this.list, a];
    this.schedule(a);
    await this.syncListeners();
    this.deps.changed();
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const a = this.list.find((x) => x.id === id);
    if (!a) throw new Error("gatilho não encontrado");
    a.enabled = enabled;
    if (!enabled) this.queue.delete(id);
    this.schedule(a);
    await this.syncListeners();
    this.deps.changed();
  }

  async remove(id: string): Promise<Automation | undefined> {
    const a = this.list.find((x) => x.id === id);
    this.list = this.list.filter((x) => x.id !== id);
    this.queue.delete(id);
    await this.syncListeners();
    this.deps.changed();
    return a;
  }

  runNow(id: string): void {
    const a = this.list.find((x) => x.id === id);
    if (!a) throw new Error("gatilho não encontrado");
    if (!a.enabled) throw new Error("este gatilho está pausado");
    if (this.running === id) throw new Error("este gatilho já está rodando");
    this.enqueue(a, "disparado à mão");
    void this.pump();
  }

  // ── Arquivos e webhook ───────────────────────────────────────────────

  private async syncListeners(): Promise<void> {
    const wanted = new Set(this.list.filter((a) => a.enabled && triggerOf(a).kind === "file").map((a) => a.id));
    for (const [id, w] of this.watchers) {
      if (!wanted.has(id)) {
        w.close();
        this.watchers.delete(id);
      }
    }
    for (const a of this.list) {
      const t = triggerOf(a);
      if (!wanted.has(a.id)) continue;
      // Reativar pode ter trocado a pasta: observa de novo.
      this.watchers.get(a.id)?.close();
      this.watchers.delete(a.id);
      try {
        const dir = join(t.cwd, t.watchPath?.trim() || ".");
        const w = watch(dir, { recursive: true }, (_event, file) => this.onFile(a.id, file ? String(file) : ""));
        w.on("error", (err) => this.fail(a, `não consegui observar a pasta: ${err.message}`));
        this.watchers.set(a.id, w);
      } catch (err) {
        this.fail(a, `não consegui observar a pasta: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    await this.syncServer();
  }

  private fail(a: Automation, message: string) {
    a.lastStatus = "failed";
    a.lastError = message;
    this.deps.save(a);
    this.deps.changed();
  }

  private onFile(id: string, file: string) {
    const a = this.list.find((x) => x.id === id);
    if (!a?.enabled || !file) return;
    const t = triggerOf(a);
    if (!matchesPattern(file, t.pattern)) return;
    // As mudanças da própria execução não disparam de novo.
    if (this.running === id || this.now() < (this.cooldownUntil.get(id) ?? 0)) return;
    clearTimeout(this.debounce.get(id));
    this.debounce.set(
      id,
      setTimeout(() => {
        this.debounce.delete(id);
        if (this.running === id) return;
        this.enqueue(a, `o arquivo ${file.replaceAll("\\", "/")} mudou`);
        void this.pump();
      }, FILE_DEBOUNCE_MS),
    );
  }

  private async syncServer(): Promise<void> {
    const needed = this.list.some((a) => a.enabled && triggerOf(a).kind === "webhook");
    if (!needed) {
      this.server?.close();
      this.server = null;
      this.port = null;
      return;
    }
    if (this.server) return;
    const server = createServer((req, res) => {
      const reply = (code: number, body: string) => {
        res.writeHead(code, { "content-type": "text/plain; charset=utf-8" });
        res.end(body);
      };
      const token = /^\/gatilho\/([A-Za-z0-9_-]+)$/.exec(req.url ?? "")?.[1];
      const a = token ? this.list.find((x) => x.token === token && triggerOf(x).kind === "webhook") : undefined;
      if (req.method !== "POST" || !a) return reply(404, "não encontrado\n");
      if (!a.enabled) return reply(409, "gatilho pausado\n");
      let size = 0;
      const chunks: Buffer[] = [];
      req.on("data", (d: Buffer) => {
        size += d.length;
        if (size <= MAX_BODY) chunks.push(d);
      });
      req.on("end", () => {
        if (size > MAX_BODY) return reply(413, "corpo grande demais (máximo 1 MB)\n");
        this.enqueue(a, "chegou um webhook", Buffer.concat(chunks).toString("utf8"));
        void this.pump();
        reply(202, "recebido\n");
      });
    });
    // Só neste computador: de fora, é preciso um túnel, escolhido e configurado por quem usa.
    for (let port = FIRST_PORT; port < FIRST_PORT + 20; port++) {
      const ok = await new Promise<boolean>((resolve) => {
        server.once("error", () => resolve(false));
        server.listen(port, "127.0.0.1", () => resolve(true));
      });
      if (ok) {
        server.removeAllListeners("error");
        this.server = server;
        this.port = port;
        return;
      }
    }
    for (const a of this.list) if (triggerOf(a).kind === "webhook") this.fail(a, "nenhuma porta livre para receber webhooks");
  }
}
