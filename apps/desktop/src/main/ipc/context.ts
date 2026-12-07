import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { app, BrowserWindow, safeStorage, type IpcMainInvokeEvent } from "electron";
import type { GateDecision, FileRef, RunEvent } from "@malha/engine";
import { resolveAgentRefs, type AgentProfile } from "@malha/conversation";
import { parseGraph, type Graph } from "@malha/graph-schema";
import { SqliteRunStore } from "@malha/store-sqlite";
import { Account, resolveAccountConfig } from "../account";
import { McpRegistry } from "../mcp";
import { ActionRegistry } from "../actions";
import type { AuditEntry } from "../../shared/timeline";
import { Settings, type SecretCodec } from "../settings";
import { IPC, type PermissionAnswer } from "../../shared/api";

// Estado e ajudantes que todas as áreas usam: execuções vivas, banco, configurações, conta, janela confiável.

export interface ActiveRun {
  runId: string;
  abort: AbortController;
  /** Ramos paralelos podem pedir aprovação ao mesmo tempo: um gate pendente por nó. */
  gates: Map<string, { resolve: (d: GateDecision) => void; reject: (e: Error) => void }>;
  /** Pedidos de permissão dos agentes esperando resposta, por requestId. */
  permissions: Map<string, (answer: PermissionAnswer) => void>;
  /** "Permitir sempre nesta execução": ferramenta + alvo exatos. */
  alwaysAllowed: Set<string>;
  /** Pedido de uma conversa (modo chat). */
  conversationId?: string;
  /** Para o painel de Atividades. */
  name: string;
  graph: Graph;
  filePath?: string;
  task: string;
  cwd: string;
  startedAt: string;
  /** Avisa a janela que mudou o que espera por você (aprovações e permissões), para a barra de sessões. */
  changed?: () => void;
}

/** As execuções vivas (várias ao mesmo tempo, cada uma numa pasta). */
export const actives = new Map<string, ActiveRun>();

/** Quantas execuções podem rodar juntas (cada agente consome a assinatura ao mesmo tempo). */
export const MAX_PARALLEL_RUNS = 4;

export const samePlace = (a: string, b: string) => {
  const n = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
  const x = n(a);
  const y = n(b);
  return x === y || x.startsWith(y + sep) || y.startsWith(x + sep);
};

/** Ainda cabe mais uma execução? */
export function assertCapacity(): void {
  if (actives.size >= MAX_PARALLEL_RUNS) throw new Error(`já há ${MAX_PARALLEL_RUNS} execuções ao mesmo tempo: espere uma terminar ou pare alguma`);
}

/** Duas execuções nunca mexem na mesma pasta ao mesmo tempo (uma estragaria o trabalho da outra). */
export function assertFolderFree(cwd: string, conversationId?: string): void {
  for (const r of actives.values()) {
    if (conversationId && r.conversationId === conversationId) throw new Error("espere o pedido em andamento terminar");
    if (samePlace(r.cwd, cwd)) {
      throw new Error(`"${r.name}" já está trabalhando nesta pasta. Para rodar ao mesmo tempo, marque “Isolar em um worktree git” (cada execução ganha a sua cópia) ou espere terminar.`);
    }
  }
}

export const activeOfConversation = (id: string) => [...actives.values()].find((r) => r.conversationId === id);

let store: SqliteRunStore | null = null;

/** Caminhos que o usuário escolheu num diálogo: só neles o renderer pode gravar direto. */
export const approvedPaths = new Set<string>();

/** Cifra segredos com o cofre do sistema (DPAPI no Windows). */
export const secretCodec = (): SecretCodec => ({
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain) => safeStorage.encryptString(plain),
  decrypt: (cipher) => safeStorage.decryptString(cipher),
});

/** Build pessoal (`--mode personal`): usa o login do `claude` deste computador. Nunca para distribuir a terceiros. */
const PERSONAL = typeof __MALHA_PERSONAL__ === "boolean" && __MALHA_PERSONAL__;

/** Configurações e API key do usuário; a chave é cifrada pelo sistema (DPAPI no Windows). */
let settings: Settings | null = null;

export function getSettings(): Settings {
  settings ??= new Settings(
    app.getPath("userData"),
    secretCodec(),
    // O login pessoal do `claude` não é caminho de produto: o app instalado só o oferece com liberação explícita.
    {
      packaged: app.isPackaged,
      allowClaudeCode: PERSONAL || process.env["MALHA_ALLOW_CLAUDE_CODE"] === "1",
      defaultProvider: PERSONAL ? "claude-code" : undefined,
    },
  );
  return settings;
}

/** A conta do catálogo de Ações. Sem servidor configurado no build (ou, em desenvolvimento, no ambiente) o catálogo fica de fora e o resto funciona igual. */
let account: Account | null = null;

export function getAccount(): Account {
  if (account) return account;
  const { config, problem } = resolveAccountConfig({
    packaged: app.isPackaged,
    build: { apiUrl: typeof __MALHA_API_URL__ === "string" ? __MALHA_API_URL__ : undefined },
    runtime: { apiUrl: process.env["MALHA_API_URL"] },
  });
  if (problem) console.error(`[malha] ${problem}`);
  account = new Account({
    dir: app.getPath("userData"),
    codec: secretCodec(),
    config,
    onChange: (status) => {
      const win = mainWindowOf();
      if (win && !win.isDestroyed()) win.webContents.send(IPC.accountEvent, status);
    },
  });
  return account;
}

/** Cadastro das ferramentas externas (MCP). */
let mcpRegistry: McpRegistry | null = null;

export const getMcp = (): McpRegistry => (mcpRegistry ??= new McpRegistry(app.getPath("userData"), secretCodec()));

/** As Ações instaladas. Cada uso (do agente ou um teste seu) vai para a linha do tempo. */
let actionRegistry: ActionRegistry | null = null;

export const getActions = (): ActionRegistry =>
  (actionRegistry ??= new ActionRegistry(app.getPath("userData"), secretCodec(), {
    onRun: (i) =>
      audit({
        kind: "action",
        ...(i.cwd ? { repo: i.cwd } : {}),
        name: i.manifest.name,
        host: i.manifest.hosts.join(", "),
        ok: i.result?.ok ?? false,
        ...(i.result ? { status: i.result.status } : {}),
        ...(i.error ? { error: i.error.slice(0, 300) } : {}),
        by: i.by,
      }),
  }));

export function getStore(): SqliteRunStore {
  if (storeClosed) throw new Error("o Malha está fechando");
  store ??= new SqliteRunStore(join(app.getPath("userData"), "malha.db"));
  return store;
}

/** Onde ficam os worktrees das runs (e dos ramos). Só o que está aqui pode ser integrado/descartado pelo app. */
export const worktreeRoot = () => join(app.getPath("userData"), "worktrees");

export function formatError(err: unknown): string {
  if (err instanceof Error && err.name === "ZodError") {
    const issues = (err as unknown as { issues: Array<{ path: PropertyKey[]; message: string }> }).issues;
    return issues.map((i) => `${i.path.map(String).join(".") || "(raiz)"}: ${i.message}`).join("; ");
  }
  return err instanceof Error ? err.message : String(err);
}

export function parseGraphArg(input: unknown): Graph {
  try {
    return parseGraph(input);
  } catch (err) {
    throw new Error(`grafo inválido: ${formatError(err)}`);
  }
}

export const attachmentsRoot = () => join(app.getPath("userData"), "anexos");

/** Os arquivos e imagens que as etapas da run entregaram, sem repetir. */
export function deliveredFiles(events: RunEvent[]): FileRef[] {
  const seen = new Map<string, FileRef>();
  for (const e of events) if (e.type === "node.finished") for (const f of e.files ?? []) seen.set(f.path.toLowerCase(), f);
  return [...seen.values()].slice(0, 20);
}

/** Etapas que chamam um agente salvo passam a ser o agente de agora. */
export const withAgents = (graph: Graph): Graph => resolveAgentRefs(graph, (id) => getStore().getAgent<AgentProfile>(id));

export async function assertDirectory(path: string): Promise<void> {
  const s = await stat(path).catch(() => null);
  if (!s?.isDirectory()) throw new Error(`pasta de trabalho inexistente: ${path}`);
}

// ── Registro de ações (linha do tempo) ──
type AuditInput = AuditEntry extends infer E ? (E extends AuditEntry ? Omit<E, "id" | "at"> : never) : never;

/** Guarda o que você fez fora das runs (merge, PR, lições…). Nunca atrapalha a ação em si. */
export function audit(entry: AuditInput): void {
  try {
    getStore().addAudit({ ...entry, id: randomUUID(), at: new Date().toISOString() } as AuditEntry);
  } catch (err) {
    console.error("não foi possível registrar na linha do tempo:", err);
  }
}

/** A pasta original de uma run (o repositório, se ela rodou num worktree). */
export function repoOfRun(runId: string): string | undefined {
  const st = getStore().getEventsOfTypes(runId, ["run.started"])[0];
  return st?.type === "run.started" ? (st.workspace?.repo ?? st.cwd) : undefined;
}

export let mainWindowOf: () => BrowserWindow | null = () => null;
/** A janela do Malha (registrada uma vez, ao ligar os canais). */
export const setMainWindow = (get: () => BrowserWindow | null) => {
  mainWindowOf = get;
};

/** Grava no histórico um evento do ciclo de vida do worktree (continua a sequência da run). */
/** Ações que não podem rodar duas ao mesmo tempo para a mesma run ou conversa (dois cliques em Integrar). */
const inFlight = new Set<string>();

export async function exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
  if (inFlight.has(key)) throw new Error("essa ação já está em andamento: espere terminar");
  inFlight.add(key);
  try {
    return await fn();
  } finally {
    inFlight.delete(key);
  }
}

let storeClosed = false;

export function closeStore(): void {
  // Fechado de vez: quem ainda tentar gravar recebe um erro, em vez de reabrir o banco sem ninguém para fechar
  storeClosed = true;
  store?.close();
  store = null;
}

/** Só aceita chamadas vindas da nossa janela. */
export const trusted = (event: IpcMainInvokeEvent): BrowserWindow => {
  const win = mainWindowOf();
  if (!win || event.sender !== win.webContents) throw new Error("origem não confiável");
  return win;
};
