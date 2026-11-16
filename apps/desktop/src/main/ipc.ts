import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Notification, safeStorage, shell, type IpcMainInvokeEvent } from "electron";
import {
  createRunWorktree,
  discardRunWorktree,
  gitIsolation,
  gitWorkspace,
  checkSonarServer,
  integrateRunWorktree,
  commitAll,
  rejectHunk,
  repoRoot,
  reviewRange,
  abortMerge,
  finishMerge,
  previewMerge,
  readConflicts,
  resolveConflict,
  startMerge,
  undoMerge,
  type MergeDone,
  type MergeSession,
  git as runGit,
  reconstructRunState,
  runGraph,
  workspaceOfRun,
  type AgentRunner,
  type BranchWorkspace,
  type EventSink,
  type GateDecision,
  type GateRequest,
  type PermissionRequest,
  type ResumeState,
  type FileRef,
  type RunEvent,
  type RunOptions,
  type RunResult,
  type WorkspaceInfo,
  usageOfEvents,
} from "@malha/engine";
import { agentGraphId, conversationTitle, isConversation, memoryFor, planTurn, replyOf, resolveAgentRefs, type AgentProfile, type TurnReply } from "@malha/conversation";
import { parseGraph, type Graph } from "@malha/graph-schema";
import { AgentSdkRunner, buildSdkEnv } from "@malha/runner-agent-sdk";
import { ClaudeCliRunner } from "@malha/runner-claude-cli";
import { CodexRunner } from "@malha/runner-codex";
import { SqliteRunStore, type ConversationRow, type MessageRow } from "@malha/store-sqlite";
import { Account, resolveAccountConfig } from "./account";
import { attachFromData, attachFromPath, checkAttachments, imagePreview, MAX_ATTACHMENTS, opensSafely } from "./attachments";
import { dockerState, generateSonarToken, openDockerDesktop, sonarServerStatus, startSonarContainer } from "./sonar-setup";
import { homePhoto } from "./home-photo";
import { McpRegistry, probeMcp } from "./mcp";
import { buildPackage, localGraph, packageFileName, parsePackage, planImport, type ImportPlan, type MalhaPackage } from "../shared/malhaPackage";
import type { PackageExportArgs, PackageImportResult } from "../shared/api";
import type { McpServerInput, McpServerPublic, McpToolInfo } from "../shared/mcp";
import { commitsSinceMemory, headOf, MAPPER_GRAPH_ID, MAPPER_NODE, mapperGraph, mapperTask, projectOfPath, withProjectMemory } from "./projects";
import { cleanLessonInput, lessonKey, withLessons, type Lesson } from "../shared/lessons";
import { isEffort } from "../shared/effort";
import { cancelLoginClaude, claudeAuthState, loginClaude, loginUrl, sendLoginCode } from "./claude-auth";
import { notchAskResolved, notchForward, type NotchDeps } from "./notch";
import { buildTimeline, TIMELINE_EVENT_TYPES, type AuditEntry, type TimelineData } from "../shared/timeline";
import { createPullRequest, findGh, listIssues, listPullRequests, mergePullRequest, postPullRequestReview, viewIssue, viewPullRequest } from "./github";
import { prReviewGraph, prReviewTask, reviewPayload, type PrComment, type PullRequest, type ReviewEvent } from "../shared/prReview";
import { canShipAlone, ticketGraph, ticketId, ticketPrBody, ticketTask, TICKET_CHECK, TICKET_DEV, type Issue, type TicketMode, type TicketRecord } from "../shared/tickets";
import { cancelLoginGh, gitHubState, installGh, loginGh } from "./github-setup";
import { checkApiKey } from "./api-key-check";
import { resolveClaudeBinary } from "./claude-binary";
import { fallbackList, findOnPath, probeModels, toModelList } from "./models";
import { checkPlanLimits } from "./plan-limits";
import { pipelineName, RecentPipelines } from "./recent";
import { Settings, validateApiKey, validateSonarToken, validateSonarUrl, type SecretCodec } from "./settings";
import { plansNotAllowed, readLogs, readPlans } from "./usage";
import { TriggerManager, type Automation } from "./triggers";
import { triggerProblem, type TriggerStatus } from "../shared/triggers";
import {
  IPC,
  type AccountResult,
  type AccountStatus,
  type AgentInput,
  type ChatMessage,
  type ConversationSummary,
  type SendChatArgs,
  type StartChatArgs,
  type CloudListResult,
  type CloudOpenResult,
  type CloudSaveResult,
  type KeyCheckResult,
  type ModelList,
  type RecentPipeline,
  type RemoteTemplate,
  type OpenedFile,
  type PermissionAnswer,
  type PermissionPrompt,
  type Provider,
  type PublicSettings,
  type SettingsPatch,
  type SonarCheckResult,
  type UsageActivity,
  type UsagePlans,
  type ResumeRunArgs,
  type RunSummary,
  type StartRunArgs,
  type WorkspaceActionResult,
  type ReviewData,
  type ReviewRunItem,
  type ReviewSource,
  type MergeState,
  type ActiveRunInfo,
  type Project,
  type ProjectInput,
  type AskResolved,
} from "../shared/api";

const MAX_GRAPH_BYTES = 5 * 1024 * 1024;

interface ActiveRun {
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
}

/** As execuções vivas (várias ao mesmo tempo, cada uma numa pasta). */
const actives = new Map<string, ActiveRun>();
/** Quantas execuções podem rodar juntas (cada agente consome a assinatura ao mesmo tempo). */
export const MAX_PARALLEL_RUNS = 4;

const samePlace = (a: string, b: string) => {
  const n = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
  const x = n(a);
  const y = n(b);
  return x === y || x.startsWith(y + sep) || y.startsWith(x + sep);
};
/** Ainda cabe mais uma execução? */
function assertCapacity(): void {
  if (actives.size >= MAX_PARALLEL_RUNS) throw new Error(`já há ${MAX_PARALLEL_RUNS} execuções ao mesmo tempo: espere uma terminar ou pare alguma`);
}
/** Duas execuções nunca mexem na mesma pasta ao mesmo tempo (uma estragaria o trabalho da outra). */
function assertFolderFree(cwd: string, conversationId?: string): void {
  for (const r of actives.values()) {
    if (conversationId && r.conversationId === conversationId) throw new Error("espere o pedido em andamento terminar");
    if (samePlace(r.cwd, cwd)) {
      throw new Error(`"${r.name}" já está trabalhando nesta pasta. Para rodar ao mesmo tempo, marque “Isolar em um worktree git” (cada execução ganha a sua cópia) ou espere terminar.`);
    }
  }
}
const activeOfConversation = (id: string) => [...actives.values()].find((r) => r.conversationId === id);
let store: SqliteRunStore | null = null;

/** Caminhos que o usuário escolheu num diálogo: só neles o renderer pode gravar direto. */
const approvedPaths = new Set<string>();

/** "Meus pipelines" da barra lateral. */
let recent: RecentPipelines | null = null;
const getRecent = () => (recent ??= new RecentPipelines(join(app.getPath("userData"), "recent-pipelines.json")));

/** Pasta sugerida ao salvar um pipeline novo: todos juntos, fáceis de achar. */
async function pipelinesDir(): Promise<string> {
  const dir = join(app.getPath("documents"), "Malha");
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Lista de modelos por fonte de IA: consultar o Claude Code leva ~1 s, então guarda até pedirem de novo. */
let modelCache: { key: string; list: ModelList } | null = null;

async function loadModels(): Promise<ModelList> {
  const cfg = getSettings();
  const pub = cfg.get();
  try {
    if (pub.provider === "claude-code") {
      const exe = findOnPath("claude");
      if (!exe) return fallbackList("Não encontrei o claude no PATH: mostrando a lista padrão.");
      // As configurações do usuário podem restringir os modelos disponíveis (availableModels).
      return toModelList(await probeModels({ executable: exe, settingSources: ["user"] }), "claude-code");
    }
    const key = cfg.apiKey();
    if (!key) return fallbackList("Configure a API key para ver os modelos da sua conta: mostrando a lista padrão.");
    const env = buildSdkEnv(process.env, key, join(app.getPath("userData"), "claude-config"), devApiBase());
    const exe = resolveClaudeBinary({ packaged: app.isPackaged, resourcesPath: process.resourcesPath });
    return toModelList(await probeModels({ executable: exe, env }), "api");
  } catch (err) {
    return fallbackList(`Não consegui consultar os modelos (${err instanceof Error ? err.message : String(err)}): mostrando a lista padrão.`);
  }
}

/** Cifra segredos com o cofre do sistema (DPAPI no Windows). */
const secretCodec = (): SecretCodec => ({
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain) => safeStorage.encryptString(plain),
  decrypt: (cipher) => safeStorage.decryptString(cipher),
});

/** Build pessoal (`--mode personal`): usa o login do `claude` deste computador. Nunca para distribuir a terceiros. */
const PERSONAL = typeof __MALHA_PERSONAL__ === "boolean" && __MALHA_PERSONAL__;

/** Configurações e API key do usuário; a chave é cifrada pelo sistema (DPAPI no Windows). */
let settings: Settings | null = null;
function getSettings(): Settings {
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

/** Conta, licença e nuvem. Sem servidor configurado no build (ou, em desenvolvimento, no ambiente) o app é 100% local. */
let account: Account | null = null;
let accountWindow: () => BrowserWindow | null = () => null;
function getAccount(): Account {
  if (account) return account;
  const { config, problem } = resolveAccountConfig({
    packaged: app.isPackaged,
    build: {
      apiUrl: typeof __MALHA_API_URL__ === "string" ? __MALHA_API_URL__ : undefined,
      publicKey: typeof __MALHA_LICENSE_PUBLIC_KEY__ === "string" ? __MALHA_LICENSE_PUBLIC_KEY__ : undefined,
    },
    runtime: { apiUrl: process.env["MALHA_API_URL"], publicKey: process.env["MALHA_LICENSE_PUBLIC_KEY"] },
  });
  if (problem) console.error(`[malha] ${problem}`);
  account = new Account({
    dir: app.getPath("userData"),
    codec: secretCodec(),
    config,
    onChange: (status) => {
      const win = accountWindow();
      if (win && !win.isDestroyed()) win.webContents.send(IPC.accountEvent, status);
    },
  });
  return account;
}

/** Liga a renovação automática da licença (ao abrir o app e a cada 6 horas). */
export function startAccount(): void {
  getAccount().start();
}
export function stopAccount(): void {
  account?.stop();
}

/** Recusa a execução de um pipeline que não cabe no plano em vigor. Editar e salvar nunca são bloqueados. */
function enforcePlan(graph: Graph): void {
  const acc = getAccount();
  const status = acc.status();
  const msg = checkPlanLimits(graph, acc.limits(), status.plan?.name ?? "Gratuito");
  if (msg) throw new Error(msg);
}

/** Endereço alternativo da API, SÓ em desenvolvimento (testes com uma API falsa). O app instalado ignora a variável. */
const devApiBase = () => (app.isPackaged ? undefined : process.env["MALHA_API_BASE_URL"]);

const NO_AGENTS_RUNNER: AgentRunner = {
  run: () => Promise.reject(new Error("este pipeline não tem agentes")),
};

/**
 * Uso pessoal (login do `claude`): o CLI roda os agentes, menos os que devem PERGUNTAR antes de usar algo
 * não liberado. Esses vão pelo Agent SDK com o mesmo login, que é quem sabe pedir permissão no meio da execução.
 */
function personalRunner(model: string | undefined): AgentRunner {
  const cli = new ClaudeCliRunner({ defaultModel: model });
  let sdk: AgentSdkRunner | undefined;
  return {
    run: (req) => {
      // Perguntar permissão e chamar outros blocos ("pode chamar") só o Agent SDK sabe fazer.
      if (req.node.permissionMode !== "manual" && !req.tools?.length) return cli.run(req);
      sdk ??= new AgentSdkRunner({ localLogin: true, defaultModel: model, pathToClaudeCodeExecutable: findOnPath("claude") });
      return sdk.run(req);
    },
  };
}

/** O runner conforme as configurações. Lança com uma explicação se não dá para executar (ex.: falta a chave). */
/** O chat com equipe é um coordenador: um agente do Claude, mesmo sem nenhum nó de agente no grafo. */
const usesClaude = (graph: Graph) =>
  graph.nodes.some((n) => (n.type === "agent" && n.provider !== "codex") || (n.type === "chat" && graph.edges.some((e) => e.from === n.id && e.kind === "call")));

/** Assinaturas pessoais (Claude Code e Codex) só no uso pessoal ou com liberação explícita. */
const subscriptionsAllowed = () => getSettings().get().availableProviders.includes("claude-code");

let codexRunner: CodexRunner | null = null;

/** Cadastro das ferramentas externas (MCP). */
let mcpRegistry: McpRegistry | null = null;
const getMcp = (): McpRegistry => (mcpRegistry ??= new McpRegistry(app.getPath("userData"), secretCodec()));

/** Cada agente recebe só as ferramentas externas ligadas a ele, já prontas (com os segredos). */
function withMcp(runner: AgentRunner): AgentRunner {
  return {
    run: (req) => (req.node.mcp?.length ? runner.run({ ...req, mcpServers: getMcp().resolve(req.node.mcp) }) : runner.run(req)),
  };
}

function makeRunner(graph: Graph, modelOverride?: string): AgentRunner {
  // Ferramenta apagada: avisa antes de começar, e não no meio da execução
  const ids = graph.nodes.flatMap((n) => (n.type === "agent" ? (n.mcp ?? []) : []));
  if (ids.length) getMcp().resolve(ids);
  return withMcp(makeBaseRunner(graph, modelOverride));
}

function makeBaseRunner(graph: Graph, modelOverride?: string): AgentRunner {
  const base = usesClaude(graph) ? makeClaudeRunner(modelOverride) : NO_AGENTS_RUNNER;
  if (!graph.nodes.some((n) => n.type === "agent" && n.provider === "codex")) return base;
  if (!subscriptionsAllowed()) throw new Error("Agentes do Codex usam a sua assinatura e só estão disponíveis no uso pessoal.");
  return {
    run: (req) => (req.node.provider === "codex" ? (codexRunner ??= new CodexRunner()).run(req) : base.run(req)),
  };
}

function makeClaudeRunner(modelOverride?: string): AgentRunner {
  const cfg = getSettings();
  const pub = cfg.get();
  const model = modelOverride?.trim() || pub.model || undefined;
  if (pub.provider === "claude-code") return personalRunner(model);
  if (!pub.hasApiKey) {
    throw new Error("Configure a sua API key da Anthropic em Configurações antes de executar (ela fica guardada cifrada neste computador).");
  }
  return new AgentSdkRunner({
    apiKey: () => cfg.apiKey(),
    // Pasta própria do Claude Code: sem o login, as configurações nem o CLAUDE.md de quem usa o computador.
    configDir: join(app.getPath("userData"), "claude-config"),
    defaultModel: model,
    pathToClaudeCodeExecutable: resolveClaudeBinary({ packaged: app.isPackaged, resourcesPath: process.resourcesPath }),
    baseUrl: devApiBase(),
  });
}

function getStore(): SqliteRunStore {
  store ??= new SqliteRunStore(join(app.getPath("userData"), "malha.db"));
  return store;
}

/** Onde ficam os worktrees das runs (e dos ramos). Só o que está aqui pode ser integrado/descartado pelo app. */
const worktreeRoot = () => join(app.getPath("userData"), "worktrees");

function formatError(err: unknown): string {
  if (err instanceof Error && err.name === "ZodError") {
    const issues = (err as unknown as { issues: Array<{ path: PropertyKey[]; message: string }> }).issues;
    return issues.map((i) => `${i.path.map(String).join(".") || "(raiz)"}: ${i.message}`).join("; ");
  }
  return err instanceof Error ? err.message : String(err);
}

function parseGraphArg(input: unknown): Graph {
  try {
    return parseGraph(input);
  } catch (err) {
    throw new Error(`grafo inválido: ${formatError(err)}`);
  }
}

const attachmentsRoot = () => join(app.getPath("userData"), "anexos");

/** Os arquivos e imagens que as etapas da run entregaram, sem repetir. */
function deliveredFiles(events: RunEvent[]): FileRef[] {
  const seen = new Map<string, FileRef>();
  for (const e of events) if (e.type === "node.finished") for (const f of e.files ?? []) seen.set(f.path.toLowerCase(), f);
  return [...seen.values()].slice(0, 20);
}

/** Etapas que chamam um agente salvo passam a ser o agente de agora. */
const withAgents = (graph: Graph): Graph => resolveAgentRefs(graph, (id) => getStore().getAgent<AgentProfile>(id));

async function assertDirectory(path: string): Promise<void> {
  const s = await stat(path).catch(() => null);
  if (!s?.isDirectory()) throw new Error(`pasta de trabalho inexistente: ${path}`);
}

interface LaunchParams {
  runner: AgentRunner;
  graph: Graph;
  task: string;
  cwd: string;
  runId: string;
  resume?: ResumeState;
  /** Presente quando a run roda num worktree próprio. */
  workspace?: WorkspaceInfo;
  /** Pedido de uma conversa: o worktree é o da conversa (commits por etapa, sem integrar por run). */
  conversationId?: string;
  isolated?: boolean;
  memoryFor?: RunOptions["memoryFor"];
  attachments?: FileRef[];
  filePath?: string;
  /** Chamado quando a run termina (bem ou mal), antes de a execução deixar de ser a ativa. */
  onDone?: (result: RunResult | undefined) => void;
}

/** Dispara a execução em segundo plano; os eventos seguem para a janela e para o histórico. */
/** O projeto da pasta, se houver (a memória dele vai para os agentes). */
function projectOfCwd(cwd: string): Project | undefined {
  try {
    return projectOfPath(getStore().listProjects<Project>(), cwd);
  } catch {
    return undefined;
  }
}

function launch(win: BrowserWindow, p: LaunchParams): void {
  assertCapacity();
  assertFolderFree(p.cwd, p.conversationId);
  // O pipeline como veio (sem memória nem lições coladas), para mostrar e salvar
  const original = p.graph;
  // Dentro da pasta de um projeto, cada agente recebe a memória dele (menos o próprio mapeador, que a escreve)
  const project = p.graph.id === MAPPER_GRAPH_ID ? undefined : projectOfCwd(p.cwd);
  if (project?.memory) p = { ...p, graph: withProjectMemory(p.graph, project) };
  // Cada agente recebe as lições dele (o que você já corrigiu antes)
  if (p.graph.id !== MAPPER_GRAPH_ID) {
    const db = getStore();
    p = { ...p, graph: withLessons(p.graph, (key) => db.listLessons<Lesson>(key)) };
  }
  const run: ActiveRun = {
    runId: p.runId,
    abort: new AbortController(),
    gates: new Map(),
    permissions: new Map(),
    alwaysAllowed: new Set(),
    ...(p.conversationId ? { conversationId: p.conversationId } : {}),
    name: p.graph.name,
    graph: original,
    ...(p.filePath ? { filePath: p.filePath } : {}),
    task: p.task,
    cwd: p.cwd,
    startedAt: new Date().toISOString(),
  };
  actives.set(run.runId, run);
  sendActives(win);

  const send = (channel: string, payload: unknown) => {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
    // O entalhe acompanha o mesmo que a janela (andamento, aprovações e permissões)
    notchForward(channel, payload);
  };
  const sink: EventSink = {
    emit(e: RunEvent) {
      // Falha ao gravar histórico não pode derrubar a execução nem calar a UI.
      try {
        getStore().emit(e);
      } catch (err) {
        console.error("[malha] falha ao gravar evento:", err);
      }
      send(IPC.runEvent, e);
    },
  };

  void runGraph({
    graph: p.graph,
    task: p.task,
    cwd: p.cwd,
    runId: p.runId,
    resume: p.resume,
    ...(p.attachments?.length ? { attachments: p.attachments } : {}),
    runner: p.runner,
    // Run isolada: cada nó vira um commit e cada ramo de fork ganha o seu worktree. O rastreio de
    // mudanças precisa olhar a pasta de cada ramo, então recebe uma função em vez de uma pasta fixa.
    workspace: (dir) => gitWorkspace(dir),
    isolation: p.workspace || p.isolated ? gitIsolation : undefined,
    workspaceInfo: p.workspace,
    memoryFor: p.memoryFor,
    // A verificação "SonarQube" usa o servidor e o token das Configurações.
    sonar: getSettings().sonarServer(),
    sink,
    signal: run.abort.signal,
    gate: (req: GateRequest, signal) =>
      new Promise<GateDecision>((resolveGate, rejectGate) => {
        run.gates.set(req.nodeId, { resolve: resolveGate, reject: rejectGate });
        signal?.addEventListener("abort", () => rejectGate(new Error("execução cancelada")), { once: true });
        send(IPC.runGate, req);
      }),
    permission: (req: PermissionRequest, signal) => {
      const key = `${req.tool}
${req.detail}`;
      if (run.alwaysAllowed.has(key)) return Promise.resolve({ allow: true });
      return new Promise((resolvePermission, rejectPermission) => {
        const requestId = randomUUID();
        run.permissions.set(requestId, (answer) => {
          if (answer.allow && answer.always) run.alwaysAllowed.add(key);
          resolvePermission({ allow: answer.allow });
        });
        signal?.addEventListener(
          "abort",
          () => {
            run.permissions.delete(requestId);
            rejectPermission(new Error("execução cancelada"));
          },
          { once: true },
        );
        const prompt: PermissionPrompt = { runId: run.runId, requestId, nodeId: req.nodeId, tool: req.tool, detail: req.detail, ...(req.branch ? { branch: req.branch } : {}) };
        send(IPC.runPermission, prompt);
        // A run fica parada esperando: chama a atenção se a janela estiver em segundo plano.
        if (!win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
      });
    },
  })
    .then((result) => {
      try {
        p.onDone?.(result);
      } catch (err) {
        console.error("[malha] falha ao concluir o pedido:", err);
      }
    })
    .catch((err: unknown) => {
      try {
        p.onDone?.(undefined);
      } catch {
        // o aviso abaixo é o que importa
      }
      // Erro fora do previsto pelo engine (ex.: sink): avisa a UI para ela não ficar "executando" para sempre.
      const failed: RunEvent = {
        type: "run.finished",
        status: "failed",
        reason: "node_error",
        message: formatError(err),
        costUsd: 0,
        runId: p.runId,
        seq: Number.MAX_SAFE_INTEGER,
        ts: new Date().toISOString(),
      };
      send(IPC.runEvent, failed);
    })
    .finally(() => {
      actives.delete(run.runId);
      sendActives(win);
    });
}

// ── Registro de ações (linha do tempo) ──
type AuditInput = AuditEntry extends infer E ? (E extends AuditEntry ? Omit<E, "id" | "at"> : never) : never;
/** Guarda o que você fez fora das runs (merge, PR, lições…). Nunca atrapalha a ação em si. */
function audit(entry: AuditInput): void {
  try {
    getStore().addAudit({ ...entry, id: randomUUID(), at: new Date().toISOString() } as AuditEntry);
  } catch (err) {
    console.error("não foi possível registrar na linha do tempo:", err);
  }
}
/** A pasta original de uma run (o repositório, se ela rodou num worktree). */
function repoOfRun(runId: string): string | undefined {
  const st = getStore().getEventsOfTypes(runId, ["run.started"])[0];
  return st?.type === "run.started" ? (st.workspace?.repo ?? st.cwd) : undefined;
}

// ── Ticket → PR: o fim de cada ticket ──
function saveTicket(win: BrowserWindow, t: TicketRecord): void {
  getStore().saveTicket(t);
  if (!win.isDestroyed()) win.webContents.send(IPC.ticketsChanged, t);
}

/** Quando o agente termina: envia a branch e abre o PR; no modo "subir sozinho", mescla se os testes passaram. */
async function finishTicket(win: BrowserWindow, record: TicketRecord, issue: Issue, workspace: WorkspaceInfo, base: string, result: RunResult | undefined): Promise<void> {
  const update = (patch: Partial<TicketRecord>) => {
    Object.assign(record, patch, { updatedAt: new Date().toISOString() });
    saveTicket(win, record);
  };
  const notify = (body: string) => {
    if (!win.isDestroyed() && !win.isFocused() && Notification.isSupported()) new Notification({ title: `Ticket #${issue.number}`, body }).show();
  };
  try {
    if (result?.status !== "completed") {
      update({ status: "failed", message: result?.message ?? "a execução não terminou" });
      notify("Não terminou: veja na Revisão o que ficou.");
      return;
    }
    await commitAll(workspace.path, "malha: trabalho pendente do ticket").catch(() => undefined);
    const ahead = Number((await runGit(workspace.path, ["rev-list", "--count", `${workspace.baseCommit}..HEAD`])).stdout.trim() || "0");
    if (!ahead) {
      update({ status: "failed", message: "o agente terminou sem mudar nenhum arquivo" });
      return;
    }
    const check = result.outputs[TICKET_CHECK] as { resumo?: unknown } | undefined;
    const dev = result.outputs[TICKET_DEV] as { text?: unknown } | undefined;
    const ship = record.mode === "auto" ? canShipAlone(check) : ({ ok: false, reason: "você pediu para revisar" } as const);
    const title = `${issue.title} (#${issue.number})`.slice(0, 200);
    const body = ticketPrBody(issue, {
      summary: typeof dev?.text === "string" ? dev.text : "",
      checks: typeof check?.resumo === "string" ? check.resumo : "",
      agent: record.agent,
      shipped: ship.ok,
      ...(!ship.ok ? { reason: ship.reason } : {}),
    });
    const pr = await createPullRequest({ repo: workspace.repo, branch: workspace.branch, base, title, body });
    audit({ kind: "pr", repo: workspace.repo, url: pr.url, title, branch: workspace.branch, base });
    if (!ship.ok) {
      update({ status: "pr", prUrl: pr.url, ...(record.mode === "auto" ? { message: `não subiu sozinho: ${ship.reason}` } : {}) });
      notify("O pull request está aberto para você revisar.");
      return;
    }
    try {
      await mergePullRequest(workspace.repo, pr.url, workspace.branch);
    } catch (err) {
      update({ status: "pr", prUrl: pr.url, message: formatError(err) });
      notify("O PR está aberto: o GitHub não deixou mesclar sozinho.");
      return;
    }
    audit({ kind: "pr.merged", repo: workspace.repo, url: pr.url, title, base });
    // Já entrou no GitHub: a cópia local não serve mais
    const events = getStore().getEvents(record.runId);
    await discardRunWorktree(workspace).catch(() => undefined);
    recordWorkspaceEvent(record.runId, events, { type: "workspace.integrated", branch: workspace.branch, into: base });
    update({ status: "merged", prUrl: pr.url, message: "os testes passaram e o PR foi mesclado" });
    notify("Subiu: os testes passaram e o PR foi mesclado.");
  } catch (err) {
    update({ status: "failed", message: formatError(err) });
  }
}

/** O que está rodando agora, para o painel de Atividades. */
function activeList(): ActiveRunInfo[] {
  return [...actives.values()].map((r) => ({
    runId: r.runId,
    graphId: r.graph.id,
    name: r.name,
    labels: Object.fromEntries(r.graph.nodes.map((n) => [n.id, ("label" in n && typeof n.label === "string" && n.label) || n.id])),
    task: r.task,
    cwd: r.cwd,
    startedAt: r.startedAt,
    waiting: r.gates.size + r.permissions.size,
    ...(r.conversationId ? { conversationId: r.conversationId } : {}),
    ...(r.filePath ? { filePath: r.filePath } : {}),
  }));
}
function sendActives(win: BrowserWindow): void {
  const list = activeList();
  if (!win.isDestroyed()) win.webContents.send(IPC.runActiveChanged, list);
  notchForward(IPC.runActiveChanged, list);
}

/** As execuções em andamento (o entalhe pede ao abrir). */
export const activeRuns = (): ActiveRunInfo[] => activeList();

// ── Entalhe ──
let notchSettingListener: ((on: boolean) => void) | null = null;
/** Quem liga e desliga o entalhe quando a opção muda nas Configurações. */
export const onNotchSetting = (cb: (on: boolean) => void) => (notchSettingListener = cb);
export const notchEnabled = () => getSettings().get().notch;
/** Liga ou desliga pela bandeja (a mesma opção das Configurações). */
export function setNotchSetting(on: boolean): void {
  const next = getSettings().update({ notch: on });
  notchSettingListener?.(next.notch);
}
/** O que o entalhe usa do resto do app. */
export function notchDependencies(act: NotchDeps["act"]): NotchDeps {
  return {
    activeRuns: activeList,
    respondGate,
    respondPermission,
    plans: () => (subscriptionsAllowed() ? readPlans() : Promise.resolve(plansNotAllowed())),
    claudeDays: () => readLogs().then((l) => l.claude),
    authState: () => claudeAuthState(),
    act,
  };
}

let mainWindowOf: () => BrowserWindow | null = () => null;
/** Avisa as duas telas (janela e entalhe) que um pedido foi respondido, para ele sumir das duas. */
function askResolved(r: AskResolved) {
  const win = mainWindowOf();
  if (win && !win.isDestroyed()) win.webContents.send(IPC.askResolved, r);
  notchAskResolved(r);
}

/** Responde a uma aprovação que está esperando (da janela ou do entalhe). */
export function respondGate(runId: unknown, nodeId: unknown, decision: GateDecision): void {
  if (typeof decision?.approved !== "boolean") throw new Error("decisão inválida");
  // Resposta que não corresponde a um gate pendente: erro explícito, para a UI não ficar esperando em silêncio.
  const run = typeof runId === "string" ? actives.get(runId) : undefined;
  const gate = run && typeof nodeId === "string" ? run.gates.get(nodeId) : undefined;
  if (!run || !gate) throw new Error("nenhum gate aguardando essa decisão");
  run.gates.delete(nodeId as string);
  gate.resolve({
    approved: decision.approved,
    comment: typeof decision.comment === "string" ? decision.comment : undefined,
    ...(decision.rework === true ? { rework: true } : {}),
  });
  askResolved({ runId: run.runId, kind: "gate", id: nodeId as string });
}

/** Responde a um pedido de permissão que está esperando (da janela ou do entalhe). */
export function respondPermission(runId: unknown, requestId: unknown, answer: PermissionAnswer): void {
  if (typeof answer?.allow !== "boolean") throw new Error("resposta inválida");
  const run = typeof runId === "string" ? actives.get(runId) : undefined;
  const pending = run && typeof requestId === "string" ? run.permissions.get(requestId) : undefined;
  if (!run || !pending) throw new Error("nenhum pedido de permissão aguardando essa resposta");
  run.permissions.delete(requestId as string);
  pending({ allow: answer.allow, always: answer.always === true });
  askResolved({ runId: run.runId, kind: "permission", id: requestId as string });
}

/** O worktree de uma run, se for seguro mexer nele (regras em `workspaceOfRun`) e nenhuma execução o estiver usando. */
function resolveWorkspace(runId: unknown): { info: WorkspaceInfo; events: RunEvent[]; leftovers: BranchWorkspace[] } {
  if (typeof runId !== "string") throw new Error("runId inválido");
  if (actives.has(runId)) throw new Error("a execução ainda está em andamento");
  const events = getStore().getEvents(runId);
  const found = workspaceOfRun(events, worktreeRoot());
  // Um pedido de ajuste da revisão roda dentro deste worktree: enquanto ele roda, ninguém mexe nele
  for (const r of actives.values()) if (samePlace(r.cwd, found.info.path)) throw new Error(`"${r.name}" está trabalhando neste worktree agora: espere terminar`);
  return { events, ...found };
}

/** Grava no histórico um evento do ciclo de vida do worktree (continua a sequência da run). */
function recordWorkspaceEvent(runId: string, events: RunEvent[], body: { type: "workspace.integrated"; branch: string; into: string; commit?: string } | { type: "workspace.discarded"; branch: string }) {
  const seq = (events.at(-1)?.seq ?? 0) + 1;
  getStore().emit({ ...body, runId, seq, ts: new Date().toISOString() } as RunEvent);
}

/** Os gatilhos ativados. Começam a contar quando o app abre e param quando ele fecha. */
let triggers: TriggerManager | null = null;

function makeTriggers(getWindow: () => BrowserWindow | null): TriggerManager {
  const sendAll = () => {
    const win = getWindow();
    if (win && !win.isDestroyed() && triggers) win.webContents.send(IPC.triggersChanged, triggers.statuses());
  };
  return new TriggerManager({
    load: () => getStore().listAutomations<Automation>(),
    save: (a) => getStore().saveAutomation(a),
    isBusy: () => actives.size >= MAX_PARALLEL_RUNS,
    changed: sendAll,
    start: async (a, task, onDone) => {
      const win = getWindow();
      if (!win || win.isDestroyed()) throw new Error("a janela do app está fechada");
      const node = a.graph.nodes.find((n) => n.id === a.nodeId);
      if (node?.type !== "trigger") throw new Error("o bloco de gatilho não existe mais neste pipeline");
      const graph: Graph = withAgents({ ...a.graph, entry: a.nodeId });
      enforcePlan(graph);
      await assertDirectory(node.cwd);
      const runner = makeRunner(graph);
      const runId = randomUUID();
      let cwd = node.cwd;
      let workspace: WorkspaceInfo | undefined;
      if (node.isolate) {
        workspace = await createRunWorktree({ cwd: node.cwd, root: worktreeRoot(), runId });
        cwd = workspace.path;
      }
      const name = node.label?.trim() || node.id;
      // Antes dos eventos, para a tela acompanhar desde o início (a ordem das mensagens é mantida).
      win.webContents.send(IPC.triggersFired, { name, runId });
      audit({ kind: "trigger", repo: node.cwd, runId, name });
      launch(win, {
        runner,
        graph,
        task,
        cwd,
        runId,
        workspace,
        onDone: (result) => {
          const status = result?.status ?? "failed";
          onDone(status, result?.message);
          if (!win.isFocused() && Notification.isSupported()) {
            new Notification({ title: `Gatilho "${name}"`, body: status === "completed" ? "Terminou." : status === "cancelled" ? "Foi cancelado." : `Falhou: ${result?.message ?? "veja o histórico"}` }).show();
          }
        },
      });
      return runId;
    },
  });
}

/** Depois que o app abre: os gatilhos ativados voltam a contar. */
export function startTriggers(getWindow: () => BrowserWindow | null): void {
  triggers ??= makeTriggers(getWindow);
  triggers.start();
}
export function stopTriggers(): void {
  triggers?.stop();
}

export function registerIpc(getWindow: () => BrowserWindow | null): void {
  /** Só aceita chamadas vindas da nossa janela. */
  const trusted = (event: IpcMainInvokeEvent): BrowserWindow => {
    const win = getWindow();
    if (!win || event.sender !== win.webContents) throw new Error("origem não confiável");
    return win;
  };

  accountWindow = getWindow;
  mainWindowOf = getWindow;

  ipcMain.handle(IPC.accountStatus, (event): AccountStatus => (trusted(event), getAccount().status()));
  ipcMain.handle(IPC.accountSignup, (event, email: unknown, password: unknown): Promise<AccountResult> => {
    trusted(event);
    return getAccount().signup(email as string, password as string);
  });
  ipcMain.handle(IPC.accountLogin, (event, email: unknown, password: unknown): Promise<AccountResult> => {
    trusted(event);
    return getAccount().login(email as string, password as string);
  });
  ipcMain.handle(IPC.accountLogout, (event): Promise<AccountStatus> => (trusted(event), getAccount().logout()));
  ipcMain.handle(IPC.accountRefresh, (event): Promise<AccountResult> => (trusted(event), getAccount().refreshLicense()));

  ipcMain.handle(IPC.cloudList, (event): Promise<CloudListResult> => (trusted(event), getAccount().cloudList()));
  ipcMain.handle(IPC.cloudOpen, (event, id: unknown): Promise<CloudOpenResult> => {
    trusted(event);
    if (typeof id !== "string") throw new Error("id inválido");
    return getAccount().cloudOpen(id);
  });
  ipcMain.handle(IPC.cloudSave, (event, args: { id?: unknown; version?: unknown; graph: unknown; overwrite?: unknown }): Promise<CloudSaveResult> => {
    trusted(event);
    const id = typeof args?.id === "string" ? args.id : undefined;
    const version = typeof args?.version === "number" ? args.version : undefined;
    // Só sobe o que o app aceitaria abrir: o servidor valida de novo, mas falhar cedo dá a mensagem certa.
    const graph = parseGraphArg(args?.graph);
    return getAccount().cloudSave({ id, version, graph, overwrite: args?.overwrite === true });
  });
  ipcMain.handle(IPC.cloudRemove, (event, id: unknown) => {
    trusted(event);
    if (typeof id !== "string") throw new Error("id inválido");
    return getAccount().cloudRemove(id);
  });
  ipcMain.handle(IPC.templatesRemote, (event): Promise<RemoteTemplate[]> => (trusted(event), getAccount().remoteTemplates()));

  ipcMain.handle(IPC.settingsGet, (event): PublicSettings => (trusted(event), getSettings().get()));
  ipcMain.handle(IPC.settingsUpdate, (event, patch: SettingsPatch): PublicSettings => {
    trusted(event);
    const clean: SettingsPatch = {};
    if (patch?.provider === "api" || patch?.provider === "claude-code") clean.provider = patch.provider;
    if (typeof patch?.model === "string") clean.model = patch.model;
    if (typeof patch?.notch === "boolean") clean.notch = patch.notch;
    if (typeof patch?.sonarUrl === "string") clean.sonarUrl = patch.sonarUrl;
    if (typeof patch?.sonarBranches === "boolean") clean.sonarBranches = patch.sonarBranches;
    const next = getSettings().update(clean);
    if (clean.notch !== undefined) notchSettingListener?.(next.notch);
    return next;
  });
  ipcMain.handle(IPC.settingsSetApiKey, (event, key: unknown): PublicSettings => {
    trusted(event);
    if (typeof key !== "string") throw new Error("chave inválida");
    return getSettings().setApiKey(key);
  });
  ipcMain.handle(IPC.settingsClearApiKey, (event): PublicSettings => (trusted(event), getSettings().clearApiKey()));
  ipcMain.handle(IPC.settingsTestApiKey, async (event, candidate?: unknown): Promise<KeyCheckResult> => {
    trusted(event);
    let key: string | undefined;
    if (typeof candidate === "string" && candidate.trim()) {
      const v = validateApiKey(candidate);
      if (!v.ok) return { ok: false, reason: v.reason };
      key = v.key;
    } else {
      key = getSettings().apiKey();
    }
    if (!key) return { ok: false, reason: "nenhuma chave informada" };
    return checkApiKey(key, fetch, devApiBase());
  });

  ipcMain.handle(IPC.settingsSetSonarToken, (event, token: unknown): PublicSettings => {
    trusted(event);
    if (typeof token !== "string") throw new Error("token inválido");
    return getSettings().setSonarToken(token);
  });
  ipcMain.handle(IPC.settingsClearSonarToken, (event): PublicSettings => (trusted(event), getSettings().clearSonarToken()));
  ipcMain.handle(IPC.settingsTestSonar, async (event, candidate?: { url?: unknown; token?: unknown }): Promise<SonarCheckResult> => {
    trusted(event);
    const saved = getSettings().sonarServer();
    let url = saved.url;
    if (typeof candidate?.url === "string" && candidate.url.trim()) {
      const v = validateSonarUrl(candidate.url);
      if (!v.ok) return { ok: false, reason: v.reason };
      url = v.url;
    }
    let token = saved.token;
    if (typeof candidate?.token === "string" && candidate.token.trim()) {
      const v = validateSonarToken(candidate.token);
      if (!v.ok) return { ok: false, reason: v.reason };
      token = v.token;
    }
    return checkSonarServer({ url, token });
  });

  ipcMain.handle(IPC.fileOpen, async (event): Promise<OpenedFile | null> => {
    const win = trusted(event);
    const res = await dialog.showOpenDialog(win, {
      title: "Abrir pipeline",
      defaultPath: await pipelinesDir(),
      properties: ["openFile"],
      filters: [{ name: "Pipeline Malha (JSON)", extensions: ["json"] }],
    });
    const path = res.filePaths[0];
    if (res.canceled || !path) return null;
    if ((await stat(path)).size > MAX_GRAPH_BYTES) throw new Error("arquivo grande demais para ser um pipeline");
    approvedPaths.add(resolve(path));
    const text = await readFile(path, "utf8");
    getRecent().add(path, pipelineName(text, basename(path)));
    return { path, text };
  });

  ipcMain.handle(
    IPC.fileSave,
    async (event, args: { path?: string; text: string; suggestedName?: string }): Promise<{ path: string } | null> => {
      const win = trusted(event);
      if (typeof args?.text !== "string" || args.text.length > MAX_GRAPH_BYTES) throw new Error("conteúdo inválido");
      let target = args.path ? resolve(args.path) : undefined;
      if (target && !approvedPaths.has(target)) target = undefined; // caminho que não veio de um diálogo
      if (!target) {
        const res = await dialog.showSaveDialog(win, {
          title: "Salvar pipeline",
          defaultPath: join(await pipelinesDir(), basename(args.suggestedName ?? "pipeline.json")),
          filters: [{ name: "Pipeline Malha (JSON)", extensions: ["json"] }],
        });
        if (res.canceled || !res.filePath) return null;
        target = resolve(res.filePath);
        approvedPaths.add(target);
      }
      await writeFile(target, args.text, "utf8");
      getRecent().add(target, pipelineName(args.text, basename(target)));
      return { path: target };
    },
  );

  ipcMain.handle(IPC.fileRecent, (event): RecentPipeline[] => (trusted(event), getRecent().list()));
  ipcMain.handle(IPC.fileAssign, (event, path: unknown, projectId: unknown): RecentPipeline[] => {
    trusted(event);
    if (typeof path !== "string" || !getRecent().has(path)) throw new Error("este arquivo não está em Meus pipelines");
    if (projectId !== null && (typeof projectId !== "string" || !getStore().getProject(projectId))) throw new Error("projeto não encontrado");
    getRecent().assign(path, projectId as string | null);
    return getRecent().list();
  });

  // ── Projetos ──
  const projectOrThrow = (id: unknown): Project => {
    const p = typeof id === "string" ? getStore().getProject<Project>(id) : undefined;
    if (!p) throw new Error("projeto não encontrado");
    return p;
  };
  // ── Pacotes .malha ──
  ipcMain.handle(IPC.packageExport, async (event, what: PackageExportArgs): Promise<string | null> => {
    const win = trusted(event);
    const db = getStore();
    const allAgents = db.listAgents<AgentProfile>();
    let pipelines: Array<{ name: string; graph: Graph }> = [];
    let agents: AgentProfile[] = [];
    let name: string;
    if (what?.kind === "pipeline") {
      const graph = parseGraphArg(what.graph);
      pipelines = [{ name: graph.name, graph }];
      name = graph.name;
    } else if (what?.kind === "agent") {
      const a = allAgents.find((x) => x.id === what.agentId);
      if (!a) throw new Error("agente não encontrado");
      agents = [a];
      name = a.name;
    } else if (what?.kind === "project") {
      const p = projectOrThrow(what.projectId);
      agents = allAgents.filter((a) => a.projectId === p.id);
      for (const r of getRecent().list().filter((x) => x.projectId === p.id)) {
        try {
          const graph = parseGraph(JSON.parse(await readFile(r.path, "utf8")));
          pipelines.push({ name: r.name, graph });
        } catch {
          /* arquivo sumiu ou inválido: fica de fora */
        }
      }
      if (!pipelines.length && !agents.length) throw new Error("este projeto ainda não tem pipelines nem agentes para exportar");
      name = p.name;
    } else throw new Error("o que exportar?");
    const pkg = buildPackage({ name, pipelines, agents, allAgents, tools: getMcp().list(), lessonsOf: (key) => db.listLessons<Lesson>(key) });
    const res = await dialog.showSaveDialog(win, {
      title: "Exportar pacote do Malha",
      defaultPath: join(await pipelinesDir(), packageFileName(name, ".malha")),
      filters: [{ name: "Pacote do Malha", extensions: ["malha"] }],
    });
    if (res.canceled || !res.filePath) return null;
    await writeFile(res.filePath, JSON.stringify(pkg, null, 2), "utf8");
    return res.filePath;
  });

  ipcMain.handle(IPC.packageOpen, async (event, text?: unknown): Promise<{ text: string; pkg: MalhaPackage; plan: ImportPlan } | null> => {
    const win = trusted(event);
    let content: string;
    if (typeof text === "string") content = text;
    else {
      const res = await dialog.showOpenDialog(win, { title: "Importar pacote do Malha", properties: ["openFile"], filters: [{ name: "Pacote do Malha", extensions: ["malha", "json"] }] });
      const file = res.filePaths[0];
      if (res.canceled || !file) return null;
      if ((await stat(file)).size > 10_000_000) throw new Error("o arquivo é grande demais para um pacote");
      content = await readFile(file, "utf8");
    }
    const pkg = parsePackage(content);
    return { text: content, pkg, plan: planImport(pkg, { agents: getStore().listAgents<AgentProfile>(), tools: getMcp().list() }) };
  });

  ipcMain.handle(IPC.packageImport, async (event, args: { text?: unknown; folder?: unknown; projectId?: unknown }): Promise<PackageImportResult> => {
    trusted(event);
    if (typeof args?.text !== "string") throw new Error("pacote inválido");
    const pkg = parsePackage(args.text);
    const folder = typeof args.folder === "string" && args.folder.trim() ? args.folder.trim() : app.getPath("documents");
    await assertDirectory(folder);
    const projectId = typeof args.projectId === "string" && getStore().getProject(args.projectId) ? args.projectId : undefined;
    const db = getStore();
    const plan = planImport(pkg, { agents: db.listAgents<AgentProfile>(), tools: getMcp().list() });
    const now = () => new Date().toISOString();
    const addLessons = (key: string, agentName: string, list: Array<{ text: string; enabled: boolean }>): number => {
      const have = new Set(db.listLessons<Lesson>(key).map((l) => l.text));
      let n = 0;
      for (const l of list) {
        if (have.has(l.text)) continue;
        db.saveLesson({ id: randomUUID(), key, agent: agentName, text: l.text, enabled: l.enabled, source: "manual", createdAt: now() } satisfies Lesson);
        n++;
      }
      return n;
    };

    // Ferramentas: reaproveita as iguais; as novas chegam sem os valores secretos
    const toolIds = new Map<string, string>();
    const toolsPending: string[] = [];
    let toolsCreated = 0;
    for (const t of pkg.tools) {
      const reuse = plan.tools.find((x) => x.ref === t.ref)?.reuse;
      if (reuse) toolIds.set(t.ref, reuse);
      else {
        const saved = getMcp().saveImported(t);
        toolIds.set(t.ref, saved.id);
        toolsCreated++;
        if (saved.missingKeys?.length) toolsPending.push(saved.name);
      }
    }
    // Agentes: reaproveita os de mesmo nome (e soma as lições que faltam); os novos trabalham na pasta escolhida
    const agentIds = new Map<string, string>();
    let agentsCreated = 0;
    let agentsReused = 0;
    let lessons = 0;
    for (const a of pkg.agents) {
      const reuse = plan.agents.find((x) => x.ref === a.ref)?.reuse;
      let id = reuse;
      if (!id) {
        id = randomUUID();
        const profile: AgentProfile = {
          id,
          name: a.name,
          purpose: a.purpose,
          provider: a.provider,
          model: a.model,
          ...(a.effort ? { effort: a.effort } : {}),
          mode: a.mode,
          color: a.color,
          icon: a.icon,
          cwd: folder,
          isolate: a.isolate,
          createdAt: now(),
          ...(a.sonar ? { sonar: a.sonar } : {}),
          ...(a.web && a.provider === "claude" ? { web: true } : {}),
          ...(a.tools.length ? { mcp: a.tools.map((r) => toolIds.get(r)!).filter(Boolean) } : {}),
          ...(projectId ? { projectId } : {}),
        };
        db.saveAgent(profile);
        agentsCreated++;
      } else agentsReused++;
      agentIds.set(a.ref, id);
      lessons += addLessons(id, a.name, a.lessons);
    }
    // Pipelines: viram arquivos em Documentos\Malha e entram em "Meus pipelines"
    const dir = await pipelinesDir();
    const pipelines: PackageImportResult["pipelines"] = [];
    for (const p of pkg.pipelines) {
      const graph = parseGraph(localGraph(p, (r) => agentIds.get(r) ?? r, (r) => toolIds.get(r) ?? r));
      let file = join(dir, packageFileName(p.name, ".json"));
      for (let i = 2; existsSync(file); i++) file = join(dir, packageFileName(`${p.name} ${i}`, ".json"));
      await writeFile(file, JSON.stringify(graph, null, 2), "utf8");
      approvedPaths.add(resolve(file));
      getRecent().add(file, p.name);
      if (projectId) getRecent().assign(file, projectId);
      for (const [nodeId, list] of Object.entries(p.stepLessons)) {
        const node = graph.nodes.find((n) => n.id === nodeId);
        if (node?.type === "agent" && !node.agentId) lessons += addLessons(`etapa:${graph.id}/${nodeId}`, node.label?.trim() || node.role, list);
      }
      pipelines.push({ name: p.name, path: file });
    }
    return { pipelines, agentsCreated, agentsReused, toolsCreated, toolsPending, lessons };
  });

  // ── Ferramentas externas (MCP) ──
  ipcMain.handle(IPC.mcpList, (event): McpServerPublic[] => (trusted(event), getMcp().list()));
  ipcMain.handle(IPC.mcpSave, (event, input: McpServerInput): McpServerPublic => (trusted(event), getMcp().save(input)));
  ipcMain.handle(IPC.mcpRemove, (event, id: unknown) => {
    trusted(event);
    if (typeof id !== "string") return;
    getMcp().remove(id);
    // Os agentes que usavam a ferramenta deixam de usar
    for (const a of getStore().listAgents<AgentProfile>()) if (a.mcp?.includes(id)) getStore().saveAgent({ ...a, mcp: a.mcp.filter((x) => x !== id) });
  });
  ipcMain.handle(IPC.mcpTest, async (event, id: unknown): Promise<McpToolInfo[]> => {
    trusted(event);
    if (typeof id !== "string") throw new Error("ferramenta inválida");
    const [server] = getMcp().resolve([id]);
    return probeMcp(server!);
  });

  // ── Lições por agente ──
  const saveLesson = (raw: unknown): Lesson => {
    const input = cleanLessonInput(raw);
    const db = getStore();
    const prev = input.id ? db.getLesson<Lesson>(input.id) : undefined;
    const lesson: Lesson = {
      id: prev?.id ?? randomUUID(),
      key: input.key,
      agent: input.agent,
      text: input.text,
      enabled: input.enabled !== false,
      source: prev?.source ?? input.source ?? "manual",
      ...((prev?.runId ?? input.runId) ? { runId: prev?.runId ?? input.runId } : {}),
      createdAt: prev?.createdAt ?? new Date().toISOString(),
    };
    db.saveLesson(lesson);
    if (!prev) {
      const agent = lesson.key.startsWith("etapa:") ? undefined : db.getAgent<AgentProfile>(lesson.key);
      const project = agent?.projectId ? db.getProject<Project>(agent.projectId) : undefined;
      const repo = (lesson.runId ? repoOfRun(lesson.runId) : undefined) ?? project?.repo;
      audit({ kind: "lesson", ...(repo ? { repo } : {}), agent: lesson.agent, text: lesson.text, source: lesson.source, ...(lesson.runId ? { runId: lesson.runId } : {}) });
    }
    return lesson;
  };

  // ── Linha do tempo ──
  ipcMain.handle(IPC.timelineExport, async (event, text: unknown, suggestedName: unknown): Promise<string | null> => {
    const win = trusted(event);
    if (typeof text !== "string" || text.length > 20_000_000) throw new Error("conteúdo inválido");
    const name = typeof suggestedName === "string" && suggestedName.trim() ? basename(suggestedName.trim()).replace(/[^\w.\- ]+/g, "-") : "linha-do-tempo.csv";
    const res = await dialog.showSaveDialog(win, { title: "Exportar a linha do tempo", defaultPath: name.endsWith(".csv") ? name : `${name}.csv`, filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (res.canceled || !res.filePath) return null;
    // BOM: o Excel abre os acentos certos
    await writeFile(res.filePath, "\uFEFF" + text, "utf8");
    return res.filePath;
  });
  ipcMain.handle(IPC.timelineList, (event, args: { projectId?: unknown; days?: unknown }): TimelineData => {
    trusted(event);
    const db = getStore();
    const days = typeof args?.days === "number" && args.days > 0 ? args.days : 0;
    const since = days ? new Date(Date.now() - days * 86_400_000).toISOString() : "1970-01-01T00:00:00.000Z";
    const project = typeof args?.projectId === "string" && args.projectId ? projectOrThrow(args.projectId) : null;
    const inScope = (repo: string | undefined) => !project || (!!repo && projectOfPath([project], repo) !== undefined);
    // Conversas isoladas rodam num worktree: a pasta delas é a que você escolheu
    const norm = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
    const convRepo = new Map(db.listConversations(undefined, 5000).map((c) => [norm(c.workCwd), c.cwd]));
    const runs = db.listRunsSince(since).map((row) => {
      const conversationRepo = convRepo.get(norm(row.cwd));
      return { ...row, events: db.getEventsOfTypes(row.id, [...TIMELINE_EVENT_TYPES]), live: actives.has(row.id), ...(conversationRepo ? { conversationRepo } : {}) };
    });
    const nameOf = (graphId: string) => (graphId.startsWith("agente-") ? db.getAgent<AgentProfile>(graphId.slice("agente-".length))?.name : undefined);
    return buildTimeline(since, runs, db.listAudit<AuditEntry>(since), inScope, nameOf);
  });
  ipcMain.handle(IPC.lessonsList, (event, key?: unknown): Lesson[] => (trusted(event), getStore().listLessons<Lesson>(typeof key === "string" && key ? key : undefined)));
  ipcMain.handle(IPC.lessonsSave, (event, input: unknown): Lesson => (trusted(event), saveLesson(input)));
  ipcMain.handle(IPC.lessonsRemove, (event, id: unknown) => {
    trusted(event);
    if (typeof id === "string") getStore().deleteLesson(id);
  });
  ipcMain.handle(IPC.lessonsFromRun, (event, args: { runId?: unknown; nodeId?: unknown; text?: unknown }): Lesson => {
    trusted(event);
    const run = typeof args?.runId === "string" ? actives.get(args.runId) : undefined;
    const node = run?.graph.nodes.find((n) => n.id === args?.nodeId);
    if (!run || !node || node.type !== "agent") throw new Error("essa etapa não está mais rodando: guarde a lição pela área Agentes");
    return saveLesson({ key: lessonKey(run.graph.id, node), agent: node.label?.trim() || node.role || node.id, text: args.text, source: "approval", runId: run.runId });
  });

  ipcMain.handle(IPC.projectsList, (event): Project[] => (trusted(event), getStore().listProjects<Project>()));
  ipcMain.handle(IPC.projectsSave, async (event, input: ProjectInput): Promise<Project> => {
    trusted(event);
    const name = typeof input?.name === "string" ? input.name.trim().slice(0, 80) : "";
    if (!name) throw new Error("dê um nome ao projeto");
    if (typeof input.repo !== "string" || !input.repo.trim()) throw new Error("escolha a pasta da aplicação");
    const repo = resolve(input.repo.trim());
    await assertDirectory(repo);
    const id = typeof input.id === "string" && input.id ? input.id : randomUUID();
    const prev = getStore().getProject<Project>(id);
    const project: Project = {
      ...(prev ?? {}),
      id,
      name,
      repo,
      icon: typeof input.icon === "string" && input.icon ? input.icon.slice(0, 30) : (prev?.icon ?? "terra"),
      createdAt: prev?.createdAt ?? new Date().toISOString(),
    };
    getStore().saveProject(project);
    return project;
  });
  ipcMain.handle(IPC.projectsRemove, (event, id: unknown) => {
    trusted(event);
    const p = projectOrThrow(id);
    // Os agentes do projeto continuam, como gerais; os pipelines também (só perdem a marca)
    for (const a of getStore().listAgents<AgentProfile>()) if (a.projectId === p.id) getStore().saveAgent({ ...a, projectId: undefined });
    for (const r of getRecent().list()) if (r.projectId === p.id) getRecent().assign(r.path, null);
    getStore().deleteProject(p.id);
  });
  ipcMain.handle(IPC.projectsSetMemory, (event, id: unknown, memory: unknown): Project => {
    trusted(event);
    if (typeof memory !== "string") throw new Error("memória inválida");
    const p = projectOrThrow(id);
    const next: Project = { ...p, memory: memory.slice(0, 60_000), memoryAt: new Date().toISOString() };
    getStore().saveProject(next);
    audit({ kind: "memory", repo: p.repo, project: p.name, how: "edited" });
    return next;
  });
  ipcMain.handle(IPC.projectsStatus, async (event, id: unknown) => {
    trusted(event);
    const p = projectOrThrow(id);
    const head = await headOf(p.repo);
    return { git: !!head, commitsSince: head ? await commitsSinceMemory(p) : null };
  });
  ipcMain.handle(IPC.projectsMap, async (event, id: unknown): Promise<{ runId: string }> => {
    const win = trusted(event);
    assertCapacity();
    const p = projectOrThrow(id);
    await assertDirectory(p.repo);
    const graph = parseGraph(mapperGraph());
    const runner = makeRunner(graph, undefined);
    const task = await mapperTask(p);
    const runId = randomUUID();
    launch(win, {
      runner,
      graph,
      task,
      cwd: p.repo,
      runId,
      onDone: (result) => {
        const out = result?.outputs[MAPPER_NODE] as { text?: unknown } | undefined;
        const text = typeof out?.text === "string" ? out.text.trim() : "";
        if (result?.status !== "completed" || !text) return;
        void headOf(p.repo).then((head) => {
          const now = getStore().getProject<Project>(p.id);
          if (now) {
            getStore().saveProject({ ...now, memory: text, memoryAt: new Date().toISOString(), ...(head ? { memoryHead: head } : {}) });
            audit({ kind: "memory", repo: now.repo, project: now.name, how: "mapped" });
          }
        });
      },
    });
    return { runId };
  });

  ipcMain.handle(IPC.fileOpenRecent, async (event, path: unknown): Promise<OpenedFile> => {
    trusted(event);
    // Só caminhos que o usuário já escolheu num diálogo (e que por isso estão na lista).
    if (typeof path !== "string" || !getRecent().has(path)) throw new Error("este arquivo não está em Meus pipelines");
    if ((await stat(path)).size > MAX_GRAPH_BYTES) throw new Error("arquivo grande demais para ser um pipeline");
    approvedPaths.add(resolve(path));
    const text = await readFile(path, "utf8");
    getRecent().add(path, pipelineName(text, basename(path))); // o nome pode ter mudado fora do app
    return { path, text };
  });

  ipcMain.handle(IPC.fileForget, (event, path: unknown): RecentPipeline[] => {
    trusted(event);
    if (typeof path === "string") getRecent().remove(path);
    return getRecent().list();
  });

  ipcMain.handle(IPC.modelsList, async (event, refresh?: unknown): Promise<ModelList> => {
    trusted(event);
    const pub = getSettings().get();
    const key = `${pub.provider}:${pub.apiKeyHint ?? ""}`;
    if (refresh !== true && modelCache?.key === key) return modelCache.list;
    const list = await loadModels();
    modelCache = { key, list };
    return list;
  });

  // ── Tela de início: foto do dia ──
  ipcMain.handle(IPC.homePhoto, (event, index: unknown) => {
    trusted(event);
    return homePhoto(join(app.getPath("userData"), "fotos-inicio"), typeof index === "number" && Number.isInteger(index) ? index : 0);
  });

  // ── Assistente do SonarQube ──
  ipcMain.handle(IPC.sonarSetupDocker, (event) => (trusted(event), dockerState(findOnPath)));
  ipcMain.handle(IPC.sonarSetupOpenDocker, (event) => (trusted(event), openDockerDesktop()));
  let sonarStarting: Promise<void> | null = null;
  ipcMain.handle(IPC.sonarSetupStart, async (event) => {
    const win = trusted(event);
    // Dois cliques não sobem dois containers.
    sonarStarting ??= startSonarContainer((line) => !win.isDestroyed() && win.webContents.send(IPC.sonarSetupLog, line)).finally(() => (sonarStarting = null));
    return sonarStarting;
  });
  ipcMain.handle(IPC.sonarSetupStatus, (event) => (trusted(event), sonarServerStatus(getSettings().sonarServer().url)));
  ipcMain.handle(IPC.sonarSetupToken, async (event, login: unknown, password: unknown): Promise<PublicSettings> => {
    trusted(event);
    if (typeof login !== "string" || typeof password !== "string" || !login.trim() || !password || login.length > 200 || password.length > 500) {
      throw new Error("informe o login e a senha do SonarQube");
    }
    const token = await generateSonarToken(getSettings().sonarServer().url, login.trim(), password);
    return getSettings().setSonarToken(token);
  });
  ipcMain.handle(IPC.sonarSetupOpen, async (event, path: unknown) => {
    trusted(event);
    const base = getSettings().sonarServer().url.replace(/\/+$/, "");
    if (!/^https?:\/\//.test(base)) throw new Error("endereço do SonarQube inválido");
    const p = typeof path === "string" && /^\/[\w\-/?=&.]*$/.test(path) ? path : "/";
    await shell.openExternal(base + p);
  });
  ipcMain.handle(IPC.sonarSetupDocs, async (event, which: unknown) => {
    trusted(event);
    if (which === "docker") await shell.openExternal("https://www.docker.com/products/docker-desktop/");
  });

  ipcMain.handle(IPC.filesPick, async (event): Promise<FileRef[]> => {
    const win = trusted(event);
    const res = await dialog.showOpenDialog(win, { title: "Anexar arquivos ou imagens", properties: ["openFile", "multiSelections"] });
    if (res.canceled) return [];
    return Promise.all(res.filePaths.slice(0, MAX_ATTACHMENTS).map((p) => attachFromPath(attachmentsRoot(), p)));
  });

  ipcMain.handle(IPC.filesFromData, async (event, name: unknown, bytes: unknown): Promise<FileRef> => {
    trusted(event);
    if (typeof name !== "string" || !(bytes instanceof Uint8Array)) throw new Error("anexo inválido");
    return attachFromData(attachmentsRoot(), name, bytes);
  });

  ipcMain.handle(IPC.filesFromPaths, async (event, paths: unknown): Promise<FileRef[]> => {
    trusted(event);
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== "string")) throw new Error("anexos inválidos");
    return Promise.all((paths as string[]).slice(0, MAX_ATTACHMENTS).map((p) => attachFromPath(attachmentsRoot(), p)));
  });

  ipcMain.handle(IPC.filesPreview, async (event, path: unknown): Promise<string | null> => {
    trusted(event);
    return typeof path === "string" ? imagePreview(path) : null;
  });

  ipcMain.handle(IPC.filesOpen, async (event, path: unknown): Promise<void> => {
    trusted(event);
    if (typeof path !== "string") return;
    if (!(await stat(path).catch(() => null))?.isFile()) throw new Error("o arquivo não existe mais");
    if (!opensSafely(path)) return shell.showItemInFolder(path);
    const err = await shell.openPath(path);
    if (err) throw new Error(err);
  });

  ipcMain.handle(IPC.filesReveal, async (event, path: unknown): Promise<void> => {
    trusted(event);
    if (typeof path === "string") shell.showItemInFolder(path);
  });

  ipcMain.handle(IPC.pickDirectory, async (event): Promise<string | null> => {
    const win = trusted(event);
    const res = await dialog.showOpenDialog(win, { title: "Pasta de trabalho dos agentes", properties: ["openDirectory"] });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle(IPC.runStart, async (event, args: StartRunArgs): Promise<{ runId: string }> => {
    const win = trusted(event);
    assertCapacity();

    const graph = withAgents(parseGraphArg(args?.graph));
    enforcePlan(graph);
    if (isConversation(graph)) throw new Error("este pipeline é uma conversa: escreva o pedido no chat");
    if (typeof args.task !== "string" || !args.task.trim()) throw new Error("informe a tarefa");
    await assertDirectory(args.cwd);
    const runner = makeRunner(graph, args.model); // falha cedo (ex.: sem API key), antes de criar worktree
    const attachments = await checkAttachments(attachmentsRoot(), args.attachments);

    const runId = randomUUID();
    let cwd = args.cwd;
    let workspace: WorkspaceInfo | undefined;
    if (args.isolate) {
      try {
        workspace = await createRunWorktree({ cwd: args.cwd, root: worktreeRoot(), runId });
      } catch (err) {
        throw new Error(`não foi possível isolar a run: ${formatError(err)} (desmarque "isolar" para rodar direto na pasta)`);
      }
      cwd = workspace.path;
    }
    const filePath = typeof args.filePath === "string" && args.filePath ? args.filePath : undefined;
    launch(win, { runner, graph, task: args.task, cwd, runId, workspace, attachments, ...(filePath ? { filePath } : {}) });
    return { runId };
  });

  ipcMain.handle(IPC.runResume, async (event, args: ResumeRunArgs): Promise<{ runId: string }> => {
    const win = trusted(event);
    assertCapacity();

    const graph = withAgents(parseGraphArg(args?.graph));
    enforcePlan(graph);
    const db = getStore();
    const row = typeof args.runId === "string" ? db.getRun(args.runId) : undefined;
    if (!row) throw new Error("run não encontrada no histórico");
    if (row.graphId !== graph.id) {
      throw new Error(`a run é do pipeline "${row.graphId}", mas o aberto no editor é "${graph.id}"`);
    }
    const events = db.getEvents(row.id);
    const check = reconstructRunState(graph, events);
    if (!check.ok) throw new Error(`não dá para retomar: ${check.reason}`);
    await assertDirectory(check.state.cwd);
    const runner = makeRunner(graph, args.model);

    launch(win, {
      runner,
      graph,
      task: check.state.task,
      cwd: check.state.cwd,
      runId: row.id,
      resume: check.state,
      workspace: check.state.workspace,
      // Os anexos de quando começou (ainda na pasta de anexos do app).
      attachments: await checkAttachments(attachmentsRoot(), events.find((e) => e.type === "run.started")?.attachments).catch(() => []),
    });
    return { runId: row.id };
  });

  ipcMain.handle(IPC.historyList, (event): RunSummary[] => {
    trusted(event);
    return getStore()
      .listRuns(100)
      .map((r) => ({
        ...r,
        // "em andamento" no banco sem nada executando = o app fechou no meio dela.
        status: r.status === "running" && !actives.has(r.id) ? "interrupted" : r.status,
      }));
  });

  ipcMain.handle(IPC.historyEvents, (event, runId: string): RunEvent[] => {
    trusted(event);
    if (typeof runId !== "string") throw new Error("runId inválido");
    return getStore().getEvents(runId);
  });

  ipcMain.handle(IPC.workspaceIntegrate, async (event, runId: string): Promise<WorkspaceActionResult> => {
    trusted(event);
    const { info, events, leftovers } = resolveWorkspace(runId);
    const res = await integrateRunWorktree(info);
    if (!res.ok) {
      return {
        ok: false,
        message: res.conflicts.length
          ? `conflito em ${res.conflicts.length} arquivo(s): ${res.conflicts.join(", ")}. Nada mudou na sua branch; abra o merge para resolver.`
          : `não foi possível integrar: ${res.message}. O worktree continua intacto; resolva e tente de novo.`,
        ...(res.conflicts.length ? { conflicts: res.conflicts } : {}),
      };
    }
    // Integrado: a pasta e a branch temporárias não servem mais.
    await discardRunWorktree(info, leftovers).catch(() => undefined);
    recordWorkspaceEvent(runId, events, { type: "workspace.integrated", branch: info.branch, into: res.into, commit: res.commit });
    return { ok: true, message: `Integrado em "${res.into}" (commit ${res.commit.slice(0, 7)}). O worktree temporário foi removido.` };
  });

  ipcMain.handle(IPC.workspaceDiscard, async (event, runId: string): Promise<WorkspaceActionResult> => {
    trusted(event);
    const { info, events, leftovers } = resolveWorkspace(runId);
    await discardRunWorktree(info, leftovers);
    recordWorkspaceEvent(runId, events, { type: "workspace.discarded", branch: info.branch });
    return { ok: true, message: `Worktree e branch "${info.branch}" removidos.` };
  });

  // ── Revisão de código ──
  const reviewOfRun = async (runId: string): Promise<ReviewData> => {
    const { info, events } = resolveWorkspace(runId);
    const started = events.find((e) => e.type === "run.started");
    // O que ficou sem commit (raro: comando no fim) entra como trabalho pendente, como no integrar.
    await commitAll(info.path, "malha: trabalho pendente da run").catch(() => undefined);
    const review = await reviewRange(info.path, info.baseCommit, "HEAD");
    const graphId = started?.type === "run.started" ? started.graphId : undefined;
    return { review, source: { kind: "run", runId }, branch: info.branch, against: info.baseCommit.slice(0, 7), editable: true, ...(graphId ? { graphId } : {}) };
  };
  /** Só nomes de branch de verdade (nada de opções do git disfarçadas). */
  const branchArg = async (repo: string, name: unknown): Promise<string> => {
    if (typeof name !== "string" || !name.trim() || name.startsWith("-")) throw new Error("branch inválida");
    const ok = await runGit(repo, ["rev-parse", "--verify", "-q", `refs/heads/${name}`]);
    if (ok.code !== 0) throw new Error(`a branch "${name}" não existe neste repositório`);
    return name;
  };
  const repoOf = async (dir: unknown): Promise<string> => {
    if (typeof dir !== "string") throw new Error("pasta inválida");
    await assertDirectory(dir);
    const repo = await repoRoot(dir);
    if (!repo) throw new Error("esta pasta não é um repositório git");
    return repo;
  };

  // ── Ticket → PR ──
  ipcMain.handle(IPC.ticketsIssues, async (event, dir: unknown): Promise<Issue[]> => (trusted(event), listIssues(await repoOf(dir))));
  ipcMain.handle(IPC.ticketsList, async (event, dir: unknown): Promise<TicketRecord[]> => {
    trusted(event);
    const db = getStore();
    // "Trabalhando" sem execução viva: o app fechou no meio (a cópia continua na Revisão)
    return db.listTickets<TicketRecord>(await repoOf(dir)).map((t) => {
      if (t.status !== "working" || actives.has(t.runId)) return t;
      const fixed: TicketRecord = { ...t, status: "failed", message: "a execução foi interrompida (o app fechou no meio)", updatedAt: new Date().toISOString() };
      db.saveTicket(fixed);
      return fixed;
    });
  });
  ipcMain.handle(IPC.ticketsStart, async (event, args: { repo?: unknown; numbers?: unknown; agentId?: unknown; mode?: unknown; model?: unknown }) => {
    const win = trusted(event);
    const repo = await repoOf(args?.repo);
    const numbers = Array.isArray(args?.numbers) ? [...new Set(args.numbers.filter((n): n is number => Number.isInteger(n) && n > 0))].slice(0, 10) : [];
    if (!numbers.length) throw new Error("marque ao menos uma issue");
    const mode: TicketMode = args.mode === "auto" ? "auto" : "review";
    const profile = typeof args.agentId === "string" && args.agentId ? getStore().getAgent<AgentProfile>(args.agentId) : undefined;
    if (typeof args.agentId === "string" && args.agentId && !profile) throw new Error("esse agente foi apagado: escolha outro");
    if (profile && profile.mode === "readonly") throw new Error(`"${profile.name}" só lê arquivos: escolha um agente que possa editar`);
    const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined;
    const base = (await runGit(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
    if (!base || base === "HEAD") throw new Error("o repositório está fora de uma branch (HEAD solto): volte para a sua branch principal");
    const out: Array<{ number: number; runId?: string; error?: string }> = [];
    for (const n of numbers) {
      try {
        assertCapacity();
        const issue = await viewIssue(repo, n);
        const graph = withAgents(parseGraph(ticketGraph({ ...(profile ? { agentId: profile.id, name: profile.name } : {}), ...(model ? { model } : {}) })));
        graph.name = `#${n} ${issue.title}`.slice(0, 120);
        enforcePlan(graph);
        const runner = makeRunner(graph, model);
        const runId = randomUUID();
        const workspace = await createRunWorktree({ cwd: repo, root: worktreeRoot(), runId });
        const now = new Date().toISOString();
        const record: TicketRecord = { id: ticketId(repo, n), repo, number: n, title: issue.title, url: issue.url, mode, agent: profile?.name ?? "Dev", runId, status: "working", startedAt: now, updatedAt: now };
        saveTicket(win, record);
        launch(win, {
          runner,
          graph,
          task: ticketTask(issue),
          cwd: workspace.path,
          runId,
          workspace,
          onDone: (result) => void finishTicket(win, record, issue, workspace, base, result),
        });
        out.push({ number: n, runId });
      } catch (err) {
        out.push({ number: n, error: formatError(err) });
      }
    }
    return out;
  });

  ipcMain.handle(IPC.reviewRuns, (event): ReviewRunItem[] => {
    trusted(event);
    const out: ReviewRunItem[] = [];
    for (const r of getStore().listRuns(60)) {
      if (actives.has(r.id)) continue;
      const events = getStore().getEvents(r.id);
      const started = events.find((e) => e.type === "run.started");
      const ws = started?.type === "run.started" ? started.workspace : undefined;
      if (!ws || events.some((e) => e.type === "workspace.integrated" || e.type === "workspace.discarded")) continue;
      if (!existsSync(ws.path)) continue;
      out.push({ runId: r.id, graphId: r.graphId, task: r.task, branch: ws.branch, startedAt: r.startedAt, repo: ws.repo });
    }
    return out;
  });

  ipcMain.handle(IPC.reviewBranches, async (event, dir: unknown) => {
    trusted(event);
    const repo = await repoOf(dir);
    const list = await runGit(repo, ["for-each-ref", "--format=%(refname:short)", "--sort=-committerdate", "refs/heads"]);
    const current = (await runGit(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
    return { current, branches: list.stdout.split("\n").map((s) => s.trim()).filter(Boolean) };
  });

  // ── PRs dos outros ──
  /** Traz o PR e a branch de destino para refs próprias do Malha (funciona também com PR de fork). */
  const fetchPr = async (repo: string, n: number): Promise<{ pr: PullRequest; head: string; base: string }> => {
    const pr = await viewPullRequest(repo, n);
    const headRef = `refs/malha/pr/${n}/head`;
    const baseRef = `refs/malha/pr/${n}/base`;
    const f = await runGit(repo, ["fetch", "--quiet", "--no-tags", "origin", `+refs/pull/${n}/head:${headRef}`, `+refs/heads/${pr.base}:${baseRef}`]);
    if (f.code !== 0) throw new Error(`não deu para baixar o pull request: ${(f.stderr || f.stdout).trim()}`);
    const head = (await runGit(repo, ["rev-parse", headRef])).stdout.trim();
    const base = (await runGit(repo, ["merge-base", baseRef, headRef])).stdout.trim();
    if (!head || !base) throw new Error("o pull request não tem um ponto em comum com a branch de destino");
    return { pr, head, base };
  };
  const prNumber = (n: unknown): number => {
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1) throw new Error("pull request inválido");
    return n;
  };
  ipcMain.handle(IPC.reviewPullRequests, async (event, dir: unknown): Promise<PullRequest[]> => (trusted(event), listPullRequests(await repoOf(dir))));
  ipcMain.handle(IPC.reviewAgent, async (event, args: { repo?: unknown; number?: unknown; agentId?: unknown; model?: unknown }): Promise<{ runId: string }> => {
    const win = trusted(event);
    assertCapacity();
    const repo = await repoOf(args?.repo);
    const n = prNumber(args.number);
    const profile = typeof args.agentId === "string" && args.agentId ? getStore().getAgent<AgentProfile>(args.agentId) : undefined;
    if (typeof args.agentId === "string" && args.agentId && !profile) throw new Error("esse agente foi apagado: escolha outro");
    const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined;
    const { pr, head, base } = await fetchPr(repo, n);
    const patch = (await runGit(repo, ["diff", "--no-color", "--no-ext-diff", base, head])).stdout;
    const graph = withAgents(parseGraph(prReviewGraph({ ...(profile ? { agentId: profile.id, name: profile.name } : {}), ...(model ? { model } : {}) })));
    graph.name = `Revisar PR #${n}`;
    // Mesmo sendo um agente salvo, aqui ele só lê
    for (const node of graph.nodes) if (node.type === "agent") Object.assign(node, { allowedTools: ["Read", "Glob", "Grep"], permissionMode: "dontAsk" });
    enforcePlan(graph);
    const runner = makeRunner(graph, model);
    const runId = randomUUID();
    // Uma cópia só para ler, na versão do PR (a sua pasta não muda)
    const path = join(worktreeRoot(), `pr-${n}-${runId.slice(0, 8)}`);
    await mkdir(worktreeRoot(), { recursive: true });
    const wt = await runGit(repo, ["worktree", "add", "--detach", path, head]);
    if (wt.code !== 0) throw new Error(`não deu para preparar a cópia do PR: ${(wt.stderr || wt.stdout).trim()}`);
    try {
      launch(win, {
        runner,
        graph,
        task: prReviewTask(pr, patch),
        cwd: path,
        runId,
        onDone: () => void runGit(repo, ["worktree", "remove", "--force", path]).catch(() => undefined),
      });
    } catch (err) {
      await runGit(repo, ["worktree", "remove", "--force", path]).catch(() => undefined);
      throw err;
    }
    return { runId };
  });
  ipcMain.handle(IPC.reviewSubmit, async (event, args: { repo?: unknown; number?: unknown; event?: unknown; body?: unknown; comments?: unknown; loose?: unknown }): Promise<{ url: string }> => {
    trusted(event);
    const repo = await repoOf(args?.repo);
    const n = prNumber(args.number);
    const ev: ReviewEvent = args.event === "APPROVE" || args.event === "REQUEST_CHANGES" ? args.event : "COMMENT";
    const comments: PrComment[] = (Array.isArray(args.comments) ? args.comments : []).slice(0, 100).flatMap((c): PrComment[] => {
      const x = c as Record<string, unknown>;
      if (typeof x.path !== "string" || typeof x.line !== "number" || typeof x.body !== "string" || !x.body.trim()) return [];
      return [{ path: x.path, line: Math.round(x.line), side: x.side === "LEFT" ? "LEFT" : "RIGHT", body: x.body.slice(0, 8000) }];
    });
    const loose = (Array.isArray(args.loose) ? args.loose : []).filter((l): l is string => typeof l === "string").slice(0, 50);
    const payload = reviewPayload(ev, typeof args.body === "string" ? args.body.slice(0, 30_000) : "", comments, loose);
    const pr = await viewPullRequest(repo, n);
    const url = await postPullRequestReview(repo, n, payload);
    audit({ kind: "pr.reviewed", repo, url: url || pr.url, title: pr.title, number: n, decision: ev, comments: comments.length });
    return { url: url || pr.url };
  });

  ipcMain.handle(IPC.reviewOpen, async (event, source: ReviewSource): Promise<ReviewData> => {
    trusted(event);
    if (source?.kind === "run") return reviewOfRun(source.runId);
    if (source?.kind === "pr") {
      const repo = await repoOf(source.repo);
      const n = prNumber(source.number);
      const { pr, head, base } = await fetchPr(repo, n);
      const review = await reviewRange(repo, base, head);
      return { review, source: { kind: "pr", repo, number: n }, branch: pr.head, against: pr.base, editable: false, pr };
    }
    if (source?.kind !== "branches") throw new Error("revisão inválida");
    const repo = await repoOf(source.repo);
    const [target, from] = [await branchArg(repo, source.target), await branchArg(repo, source.source)];
    // Como num pull request: o que a branch tem desde que se separou do destino.
    const base = (await runGit(repo, ["merge-base", target, from])).stdout.trim();
    if (!base) throw new Error(`as branches "${target}" e "${from}" não têm um ponto em comum`);
    const review = await reviewRange(repo, base, from);
    return { review, source: { kind: "branches", repo, target, source: from }, branch: from, against: target, editable: false };
  });

  ipcMain.handle(IPC.reviewReject, async (event, runId: unknown, path: unknown, hunk: unknown): Promise<ReviewData> => {
    trusted(event);
    if (typeof runId !== "string" || typeof path !== "string" || typeof hunk !== "number") throw new Error("pedido inválido");
    const { info } = resolveWorkspace(runId);
    const review = await reviewRange(info.path, info.baseCommit, "HEAD");
    const file = review.files.find((f) => f.path === path);
    if (!file) throw new Error("arquivo não encontrado na revisão");
    await rejectHunk(info.path, file, hunk, `malha: trecho rejeitado na revisão (${path})`);
    audit({ kind: "reject", repo: info.repo, runId, path });
    return reviewOfRun(runId);
  });

  ipcMain.handle(IPC.reviewFix, async (event, args: { runId: unknown; graph: unknown; task: unknown; model?: unknown }): Promise<{ runId: string }> => {
    const win = trusted(event);
    assertCapacity();
    if (typeof args?.runId !== "string" || typeof args.task !== "string" || !args.task.trim()) throw new Error("pedido inválido");
    const { info } = resolveWorkspace(args.runId);
    const graph = withAgents(parseGraphArg(args.graph));
    enforcePlan(graph);
    const runner = makeRunner(graph, typeof args.model === "string" ? args.model : undefined);
    const runId = randomUUID();
    // Na pasta da run revisada: cada etapa vira um commit assinado na mesma branch, sem um worktree novo.
    launch(win, { runner, graph, task: args.task, cwd: info.path, runId, isolated: true });
    return { runId };
  });

  // ── Merge com resolução de conflitos ──
  const merges = new Map<string, { s: MergeSession; runId?: string; files: string[] }>();
  const undos = new Map<string, { repo: string; target: string; done: MergeDone }>();
  const mergeOf = (id: unknown) => {
    const m = typeof id === "string" ? merges.get(id) : undefined;
    if (!m) throw new Error("este merge não está mais aberto");
    return m;
  };
  const mergeState = async (id: string): Promise<MergeState> => {
    const m = mergeOf(id);
    return { id, target: m.s.target, source: m.s.source, ...(m.runId ? { runId: m.runId } : {}), conflicts: await readConflicts(m.s), files: m.files };
  };

  ipcMain.handle(IPC.mergePreview, async (event, dir: unknown, target: unknown, source: unknown) => {
    trusted(event);
    const repo = await repoOf(dir);
    return previewMerge(repo, await branchArg(repo, target), await branchArg(repo, source));
  });

  ipcMain.handle(IPC.mergeStart, async (event, args: { repo?: unknown; target?: unknown; source?: unknown; runId?: unknown }): Promise<MergeState> => {
    trusted(event);
    let repo: string, target: string, source: string;
    let runId: string | undefined;
    if (typeof args?.runId === "string") {
      // Integrar uma run com conflito: a branch dela entra na branch atual do repositório
      const { info } = resolveWorkspace(args.runId);
      await commitAll(info.path, "malha: trabalho pendente da run").catch(() => undefined);
      repo = info.repo;
      target = (await runGit(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
      if (!target || target === "HEAD") throw new Error("o repositório está sem branch (HEAD destacado): escolha uma branch antes de integrar");
      source = info.branch;
      runId = args.runId;
    } else {
      repo = await repoOf(args?.repo);
      target = await branchArg(repo, args?.target);
      source = await branchArg(repo, args?.source);
      if (target === source) throw new Error("escolha duas branches diferentes");
    }
    const preview = await previewMerge(repo, target, source);
    const id = randomUUID();
    const s = await startMerge({ repo, target, source, root: worktreeRoot(), id });
    merges.set(id, { s, files: preview.files, ...(runId ? { runId } : {}) });
    return mergeState(id);
  });

  ipcMain.handle(IPC.mergeState, (event, id: unknown) => (trusted(event), mergeState(mergeOf(id).s.id)));

  ipcMain.handle(IPC.mergeResolve, async (event, id: unknown, path: unknown, choice: { content?: unknown; take?: unknown }) => {
    trusted(event);
    const m = mergeOf(id);
    if (typeof path !== "string") throw new Error("arquivo inválido");
    const take = choice?.take === "ours" || choice?.take === "theirs" ? choice.take : null;
    const c: { content: string } | { take: "ours" | "theirs" } | null = typeof choice?.content === "string" ? { content: choice.content } : take ? { take } : null;
    if (!c) throw new Error("escolha inválida");
    await resolveConflict(m.s, path, c);
    return mergeState(m.s.id);
  });

  ipcMain.handle(IPC.mergeAgent, async (event, id: unknown): Promise<{ runId: string }> => {
    const win = trusted(event);
    assertCapacity();
    const m = mergeOf(id);
    const files = (await readConflicts(m.s)).filter((f) => !f.resolved && !f.binary && !f.deletedIn).map((f) => f.path);
    if (!files.length) throw new Error("não há conflitos de texto para o agente resolver");
    const graph = parseGraph({
      version: 1,
      id: "resolver-conflitos",
      name: "Resolver conflitos",
      entry: "resolver",
      nodes: [
        {
          id: "resolver",
          type: "agent",
          label: "Resolvedor de conflitos",
          role: "engenheiro que resolve conflitos de merge",
          systemPrompt:
            "Você resolve conflitos de merge do git. Em cada arquivo, os blocos entre <<<<<<< e >>>>>>> têm a versão da branch de destino, a base (depois de |||||||) e a versão da outra branch (depois de =======). Junte as duas intenções quando der; se forem incompatíveis, fique com a que preserva o comportamento das duas e explique. Tire todos os marcadores. Não mexa em mais nada e não faça commit.",
          allowedTools: ["Read", "Edit", "Write", "Glob", "Grep"],
          permissionMode: "acceptEdits",
        },
      ],
      edges: [],
    });
    const runner = makeRunner(graph, undefined);
    const task = `Resolva os conflitos do merge de "${m.s.source}" em "${m.s.target}" nestes arquivos:\n${files.map((f) => `- ${f}`).join("\n")}`;
    const runId = randomUUID();
    // Na cópia do merge, sem commits: quem aprova e conclui é você
    launch(win, { runner, graph, task, cwd: m.s.path, runId });
    return { runId };
  });

  ipcMain.handle(IPC.mergeFinish, async (event, id: unknown) => {
    trusted(event);
    const m = mergeOf(id);
    for (const r of actives.values()) if (samePlace(r.cwd, m.s.repo)) throw new Error(`"${r.name}" está trabalhando no repositório agora: espere terminar para concluir o merge`);
    const done = await finishMerge(m.s, `Merge ${m.s.source} em ${m.s.target}`);
    merges.delete(m.s.id);
    // Integrar uma run com conflito já aparece como "integrado" pelos eventos dela
    if (!m.runId) audit({ kind: "merge", repo: m.s.repo, source: m.s.source, target: m.s.target, commit: done.commit });
    const undoId = randomUUID();
    undos.set(undoId, { repo: m.s.repo, target: m.s.target, done });
    if (m.runId) {
      // Era o integrar de uma run: a pasta e a branch temporárias dela não servem mais
      const { info, events, leftovers } = resolveWorkspace(m.runId);
      await discardRunWorktree(info, leftovers).catch(() => undefined);
      recordWorkspaceEvent(m.runId, events, { type: "workspace.integrated", branch: info.branch, into: m.s.target, commit: done.commit });
    }
    return { commit: done.commit, undoId, message: `"${m.s.source}" entrou em "${m.s.target}" (commit ${done.commit.slice(0, 7)}).` };
  });

  ipcMain.handle(IPC.mergeAbort, async (event, id: unknown) => {
    trusted(event);
    const m = typeof id === "string" ? merges.get(id) : undefined;
    if (!m) return;
    await abortMerge(m.s);
    merges.delete(m.s.id);
  });

  ipcMain.handle(IPC.mergeUndo, async (event, undoId: unknown) => {
    trusted(event);
    const u = typeof undoId === "string" ? undos.get(undoId) : undefined;
    if (!u) throw new Error("não há merge para desfazer");
    await undoMerge(u.repo, u.target, u.done);
    undos.delete(undoId as string);
    audit({ kind: "merge.undone", repo: u.repo, target: u.target });
    return { message: `"${u.target}" voltou para antes do merge.` };
  });

  // ── Assistente do GitHub ──
  // ── Login do Claude Code ──
  ipcMain.handle(IPC.claudeAuthState, (event) => (trusted(event), claudeAuthState()));
  ipcMain.handle(IPC.claudeAuthLogin, (event) => {
    const win = trusted(event);
    return loginClaude((url) => !win.isDestroyed() && win.webContents.send(IPC.claudeAuthUrl, url));
  });
  ipcMain.handle(IPC.claudeAuthCode, (event, code: unknown) => {
    trusted(event);
    if (typeof code !== "string") throw new Error("código inválido");
    sendLoginCode(code);
  });
  ipcMain.handle(IPC.claudeAuthCancel, (event) => (trusted(event), cancelLoginClaude()));
  ipcMain.handle(IPC.claudeAuthOpen, async (event) => {
    trusted(event);
    // Só o link que o próprio Claude Code mostrou (já conferido como endereço da Anthropic)
    const url = loginUrl();
    if (url) await shell.openExternal(url);
  });

  let ghInstalling: Promise<void> | null = null;
  ipcMain.handle(IPC.githubSetupState, (event) => (trusted(event), gitHubState()));
  ipcMain.handle(IPC.githubSetupInstall, (event) => {
    const win = trusted(event);
    // Dois cliques não abrem dois instaladores
    ghInstalling ??= installGh((line) => !win.isDestroyed() && win.webContents.send(IPC.githubSetupLog, line)).finally(() => (ghInstalling = null));
    return ghInstalling;
  });
  ipcMain.handle(IPC.githubSetupLogin, (event) => {
    const win = trusted(event);
    return loginGh(
      (code) => {
        if (!win.isDestroyed()) win.webContents.send(IPC.githubSetupCode, code);
        void shell.openExternal("https://github.com/login/device");
      },
      (line) => !win.isDestroyed() && win.webContents.send(IPC.githubSetupLog, line),
    );
  });
  ipcMain.handle(IPC.githubSetupCancel, (event) => (trusted(event), cancelLoginGh()));
  ipcMain.handle(IPC.githubSetupOpen, async (event, which: unknown) => {
    trusted(event);
    if (which === "install") await shell.openExternal("https://cli.github.com/");
    else if (which === "device") await shell.openExternal("https://github.com/login/device");
  });

  // ── Pull request no GitHub ──
  ipcMain.handle(IPC.githubAvailable, (event) => (trusted(event), findGh() !== null));
  ipcMain.handle(IPC.githubPullRequest, async (event, args: { source: ReviewSource; title: unknown; body: unknown }) => {
    trusted(event);
    if (typeof args?.title !== "string" || !args.title.trim() || typeof args.body !== "string") throw new Error("título inválido");
    let repo: string, branch: string, base: string;
    if (args.source?.kind === "run") {
      const { info } = resolveWorkspace(args.source.runId);
      await commitAll(info.path, "malha: trabalho pendente da run").catch(() => undefined);
      repo = info.repo;
      branch = info.branch;
      base = (await runGit(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
    } else if (args.source?.kind === "branches") {
      repo = await repoOf(args.source.repo);
      branch = await branchArg(repo, args.source.source);
      base = await branchArg(repo, args.source.target);
    } else throw new Error("revisão inválida");
    const title = args.title.trim().slice(0, 200);
    const pr = await createPullRequest({ repo, branch, base, title, body: args.body.slice(0, 60_000) });
    audit({ kind: "pr", repo, url: pr.url, title, branch, base });
    return pr;
  });

  ipcMain.handle(IPC.workspaceReveal, async (event, runId: string): Promise<void> => {
    trusted(event);
    const { info } = resolveWorkspace(runId);
    const err = await shell.openPath(info.path);
    if (err) throw new Error(err);
  });

  ipcMain.handle(IPC.runActive, (event): ActiveRunInfo[] => (trusted(event), activeList()));
  ipcMain.handle(IPC.runGraph, (event, runId: string): Graph | null => (trusted(event), actives.get(runId)?.graph ?? null));

  ipcMain.handle(IPC.runCancel, (event, runId: string) => {
    trusted(event);
    actives.get(runId)?.abort.abort();
  });

  // ── Conversas ────────────────────────────────────────────────────────

  // ── Gatilhos ─────────────────────────────────────────────────────────

  const triggerManager = () => (triggers ??= makeTriggers(getWindow));

  ipcMain.handle(IPC.triggersList, (event): TriggerStatus[] => (trusted(event), triggerManager().statuses()));

  ipcMain.handle(IPC.triggersActivate, async (event, graphArg: unknown, nodeId: unknown): Promise<TriggerStatus[]> => {
    trusted(event);
    const graph = parseGraphArg(graphArg);
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (node?.type !== "trigger") throw new Error("este bloco não é um gatilho");
    const problem = triggerProblem(node);
    if (problem) throw new Error(problem);
    await assertDirectory(node.cwd);
    enforcePlan(graph);
    makeRunner(withAgents(graph)); // falha já ao ativar (ex.: sem API key), e não às 3 da manhã
    await triggerManager().activate(graph, node.id);
    return triggerManager().statuses();
  });

  ipcMain.handle(IPC.triggersSetEnabled, async (event, id: unknown, enabled: unknown): Promise<TriggerStatus[]> => {
    trusted(event);
    if (typeof id !== "string") throw new Error("gatilho inválido");
    await triggerManager().setEnabled(id, enabled === true);
    return triggerManager().statuses();
  });

  ipcMain.handle(IPC.triggersRemove, async (event, id: unknown): Promise<TriggerStatus[]> => {
    trusted(event);
    if (typeof id !== "string") throw new Error("gatilho inválido");
    await triggerManager().remove(id);
    getStore().deleteAutomation(id);
    return triggerManager().statuses();
  });

  ipcMain.handle(IPC.triggersRunNow, (event, id: unknown) => {
    trusted(event);
    if (typeof id !== "string") throw new Error("gatilho inválido");
    triggerManager().runNow(id);
  });

  // ── Agentes e uso ────────────────────────────────────────────────────

  ipcMain.handle(IPC.agentsList, (event): AgentProfile[] => (trusted(event), getStore().listAgents<AgentProfile>()));

  ipcMain.handle(IPC.agentsSave, async (event, input: AgentInput): Promise<AgentProfile> => {
    trusted(event);
    const db = getStore();
    const id = typeof input?.id === "string" && input.id ? input.id : randomUUID();
    const previous = db.getAgent<AgentProfile>(id);
    const name = typeof input?.name === "string" ? input.name.trim().slice(0, 60) : "";
    if (!name) throw new Error("dê um nome ao agente");
    const provider = input.provider === "codex" ? "codex" : "claude";
    if (provider === "codex" && !subscriptionsAllowed()) throw new Error("Agentes do Codex usam a sua assinatura e só estão disponíveis no uso pessoal.");
    let cwd = typeof input.cwd === "string" ? input.cwd.trim() : "";
    if (cwd) await assertDirectory(cwd);
    else {
      // Sem pasta escolhida: uma pasta própria do agente, para ele não mexer em nada que você não indicou.
      const slug = name.normalize("NFD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "agente";
      cwd = previous?.cwd ?? join(await pipelinesDir(), "agentes", `${slug}-${id.slice(0, 6)}`);
      await mkdir(cwd, { recursive: true });
    }
    const profile: AgentProfile = {
      id,
      name,
      purpose: typeof input.purpose === "string" ? input.purpose.slice(0, 8000) : "",
      provider,
      model: typeof input.model === "string" && input.model.trim() ? input.model.trim().slice(0, 100) : null,
      ...(isEffort(input.effort) && !(provider === "codex" && input.effort === "max") ? { effort: input.effort } : {}),
      // O Codex não tem como perguntar no meio do trabalho.
      mode: input.mode === "auto" ? "auto" : input.mode === "ask" && provider === "claude" ? "ask" : "readonly",
      color: typeof input.color === "string" && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : "#0f9b8e",
      icon: typeof input.icon === "string" ? input.icon.slice(0, 30) : "bot",
      cwd,
      isolate: input.isolate === true,
      ...(input.sonar === "issues" || input.sonar === "analyze" ? { sonar: input.sonar } : {}),
      ...(input.web === true && provider === "claude" ? { web: true } : {}),
      ...(Array.isArray(input.mcp) && input.mcp.length ? { mcp: [...new Set(input.mcp.filter((x): x is string => typeof x === "string" && getMcp().list().some((s) => s.id === x)))] } : {}),
      ...(typeof input.projectId === "string" && getStore().getProject(input.projectId) ? { projectId: input.projectId } : {}),
      createdAt: previous?.createdAt ?? new Date().toISOString(),
    };
    db.saveAgent(profile);
    return profile;
  });

  ipcMain.handle(IPC.agentsRemove, (event, id: unknown) => {
    trusted(event);
    if (typeof id !== "string") throw new Error("agente inválido");
    const db = getStore();
    const graphId = agentGraphId(id);
    const open = db.listConversations(graphId).filter((c) => c.workspace && c.state === "active");
    if (db.listConversations(graphId).some((c) => activeOfConversation(c.id))) throw new Error("espere o pedido em andamento terminar");
    if (open.length) throw new Error(`este agente tem ${open.length} conversa(s) isolada(s) sem integrar: integre ou descarte antes, para não perder o trabalho`);
    db.deleteAgent(id, graphId);
    db.deleteLessonsOf(id);
  });

  ipcMain.handle(IPC.usagePlans, (event, refresh?: unknown): Promise<UsagePlans> | UsagePlans => {
    trusted(event);
    return subscriptionsAllowed() ? readPlans(refresh === true) : plansNotAllowed();
  });

  ipcMain.handle(IPC.usageActivity, async (event): Promise<UsageActivity> => {
    trusted(event);
    const db = getStore();
    const iso = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const week = new Map(db.conversationUsage(iso(7)).map((u) => [u.graphId, u]));
    const names = new Map(db.listAgents<AgentProfile>().map((a) => [agentGraphId(a.id), a.name]));
    const conversations = db.conversationUsage(iso(30)).map((u) => ({
      graphId: u.graphId,
      name: names.get(u.graphId) ?? u.graphId,
      requests7: week.get(u.graphId)?.requests ?? 0,
      requests30: u.requests,
      cost7: week.get(u.graphId)?.costUsd ?? 0,
      cost30: u.costUsd,
    }));
    return { ...(await readLogs()), conversations, readAt: new Date().toISOString() };
  });

  ipcMain.handle(IPC.chatList, (event, graphId: unknown): ConversationSummary[] => {
    trusted(event);
    if (typeof graphId !== "string") throw new Error("graphId inválido");
    return getStore().listConversations(graphId).map(toSummary);
  });

  ipcMain.handle(IPC.chatCreate, async (event, args: StartChatArgs): Promise<ConversationSummary> => {
    trusted(event);
    if (typeof args?.graphId !== "string" || !args.graphId) throw new Error("graphId inválido");
    if (typeof args.cwd !== "string") throw new Error("escolha a pasta de trabalho");
    await assertDirectory(args.cwd);
    const id = randomUUID();
    let workspace: WorkspaceInfo | null = null;
    if (args.isolate) {
      try {
        workspace = await createRunWorktree({ cwd: args.cwd, root: worktreeRoot(), runId: id, prefix: "chat" });
      } catch (err) {
        throw new Error(`não foi possível isolar a conversa: ${formatError(err)} (desmarque "isolar" para trabalhar direto na pasta)`);
      }
    }
    const row = getStore().createConversation({ id, graphId: args.graphId, title: "Nova conversa", cwd: args.cwd, workCwd: workspace?.path ?? args.cwd, workspace });
    return toSummary(row);
  });

  ipcMain.handle(IPC.chatMessages, (event, id: unknown, graphArg?: unknown): ChatMessage[] => {
    trusted(event);
    const conv = conversationOf(id);
    let graph: Graph | undefined;
    try {
      graph = graphArg === undefined ? undefined : parseGraph(graphArg);
    } catch {
      graph = undefined; // sem o grafo, as respostas saem sem a lista de etapas
    }
    return getStore()
      .listMessages(conv.id)
      .map((m) => toMessage(m, graph && m.runId ? replyOf(graph, getStore().getEvents(m.runId)) : undefined));
  });

  ipcMain.handle(IPC.chatSend, async (event, args: SendChatArgs) => {
    const win = trusted(event);
    assertCapacity();
    const graph = withAgents(parseGraphArg(args?.graph));
    enforcePlan(graph);
    const db = getStore();
    const conv = conversationOf(args.conversationId);
    if (conv.graphId !== graph.id) throw new Error("esta conversa é de outro pipeline");
    if (conv.state !== "active") throw new Error(`esta conversa já foi ${conv.state === "integrated" ? "integrada" : "descartada"}: comece outra`);
    if (typeof args.text !== "string") throw new Error("mensagem inválida");
    await assertDirectory(conv.workCwd);
    const plan = planTurn(graph, args.text, conv.costUsd);
    if (!plan.ok) throw new Error(plan.reason);
    const runner = makeRunner(graph, args.model);
    const attachments = await checkAttachments(attachmentsRoot(), args.attachments);

    const first = db.listMessages(conv.id).length === 0;
    const userMsg = db.addMessage({ conversationId: conv.id, role: "user", text: args.text.trim(), runId: null, costUsd: 0, status: null, ...(attachments.length ? { attachments } : {}) });
    if (first) db.updateConversation(conv.id, { title: conversationTitle(args.text) });

    const runId = randomUUID();
    const sessions = { ...conv.sessions };
    launch(win, {
      runner,
      graph: plan.graph,
      task: plan.task,
      cwd: conv.workCwd,
      runId,
      conversationId: conv.id,
      isolated: conv.workspace !== null,
      attachments,
      memoryFor: memoryFor(graph, sessions, () => db.updateConversation(conv.id, { sessions })),
      onDone: () => {
        const reply = replyOf(graph, db.getEvents(runId));
        const status = reply.status === "running" ? "failed" : reply.status;
        const events = db.getEvents(runId);
        const delivered = deliveredFiles(events);
        const usage = usageOfEvents(events).total;
        const msg = db.addMessage({
          conversationId: conv.id,
          role: "assistant",
          text: reply.text,
          runId,
          costUsd: reply.costUsd,
          status,
          ...(delivered.length ? { attachments: delivered } : {}),
          ...(usage ? { usage } : {}),
        });
        const cur = db.getConversation(conv.id)!;
        const updated = db.updateConversation(conv.id, { costUsd: cur.costUsd + reply.costUsd });
        if (!win.isDestroyed()) {
          win.webContents.send(IPC.chatEvent, { conversationId: conv.id, message: toMessage(msg, reply), conversation: { ...toSummary(updated), busy: false } });
        }
      },
    });
    return { runId, message: toMessage(userMsg), conversation: toSummary(db.getConversation(conv.id)!) };
  });

  ipcMain.handle(IPC.chatCancel, (event, id: unknown) => {
    trusted(event);
    if (typeof id === "string") activeOfConversation(id)?.abort.abort();
  });

  ipcMain.handle(IPC.chatIntegrate, async (event, id: unknown) => {
    trusted(event);
    const { conv, info } = conversationWorkspace(id);
    const res = await integrateRunWorktree(info);
    if (!res.ok) {
      return { ok: false, message: `não foi possível integrar: ${res.message}. O worktree continua intacto; resolva e tente de novo.` };
    }
    await discardRunWorktree(info).catch(() => undefined);
    getStore().updateConversation(conv.id, { state: "integrated" });
    audit({ kind: "chat.integrated", repo: conv.cwd, title: conv.title, branch: info.branch, into: res.into });
    return { ok: true, message: `Integrado em "${res.into}" (commit ${res.commit.slice(0, 7)}). O worktree da conversa foi removido.` };
  });

  ipcMain.handle(IPC.chatDiscard, async (event, id: unknown) => {
    trusted(event);
    const { conv, info } = conversationWorkspace(id);
    await discardRunWorktree(info);
    getStore().updateConversation(conv.id, { state: "discarded" });
    audit({ kind: "chat.discarded", repo: conv.cwd, title: conv.title, branch: info.branch });
    return { ok: true, message: `Worktree e branch "${info.branch}" removidos.` };
  });

  ipcMain.handle(IPC.chatReveal, async (event, id: unknown) => {
    trusted(event);
    const err = await shell.openPath(conversationOf(id).workCwd);
    if (err) throw new Error(err);
  });

  ipcMain.handle(IPC.gateRespond, (event, runId: string, nodeId: string, decision: GateDecision) => {
    trusted(event);
    respondGate(runId, nodeId, decision);
  });

  ipcMain.handle(IPC.permissionRespond, (event, runId: unknown, requestId: unknown, answer: PermissionAnswer) => {
    trusted(event);
    respondPermission(runId, requestId, answer);
  });
}

function conversationOf(id: unknown): ConversationRow {
  const conv = typeof id === "string" ? getStore().getConversation(id) : undefined;
  if (!conv) throw new Error("conversa não encontrada");
  return conv;
}

/** O worktree de uma conversa, se for seguro mexer nele: criado pelo app, ainda ativo e sem pedido rodando. */
function conversationWorkspace(id: unknown): { conv: ConversationRow; info: WorkspaceInfo } {
  const conv = conversationOf(id);
  if (activeOfConversation(conv.id)) throw new Error("espere o pedido em andamento terminar");
  const info = conv.workspace;
  if (!info) throw new Error("esta conversa trabalha direto na pasta: não há o que integrar ou descartar");
  if (conv.state !== "active") throw new Error(`esta conversa já foi ${conv.state === "integrated" ? "integrada" : "descartada"}`);
  if (!resolve(info.path).startsWith(resolve(worktreeRoot()) + sep) || !info.branch.startsWith("malha/")) {
    throw new Error("o worktree desta conversa não foi criado por este app; por segurança não será alterado");
  }
  return { conv, info };
}

function toSummary(c: ConversationRow): ConversationSummary {
  return {
    id: c.id,
    graphId: c.graphId,
    title: c.title,
    cwd: c.cwd,
    workCwd: c.workCwd,
    branch: c.workspace?.branch ?? null,
    costUsd: c.costUsd,
    state: c.state,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    busy: !!activeOfConversation(c.id),
  };
}

function toMessage(m: MessageRow, reply?: TurnReply): ChatMessage {
  return {
    seq: m.seq,
    role: m.role,
    text: m.text,
    runId: m.runId,
    costUsd: m.costUsd,
    status: m.status,
    ts: m.ts,
    ...(reply ? { steps: reply.steps, calls: reply.calls } : {}),
    ...(m.attachments?.length ? { attachments: m.attachments } : {}),
    ...(m.usage ? { usage: m.usage } : {}),
  };
}

export const isRunActive = () => actives.size > 0;

/** Cancela todas as runs vivas (ao fechar a janela ou sair do app). */
export function abortActiveRun(): void {
  for (const r of actives.values()) r.abort.abort();
}

export function closeStore(): void {
  store?.close();
  store = null;
}
