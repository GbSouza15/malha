import type { CompatInput, CompatPublic } from "./providers";
import type { EmailConfig, EmailStatus } from "./email";
import type { Lesson, LessonInput } from "./lessons";
import type { PrStatus } from "./prCycle";
export type { PrStatus, PrCheck } from "./prCycle";
export type { Lesson, LessonInput } from "./lessons";
import type { TimelineData } from "./timeline";
import type { Issue, TicketMode, TicketRecord } from "./tickets";
import type { PrComment, PullRequest, ReviewEvent } from "./prReview";
import type { McpServerInput, McpServerPublic, McpToolInfo } from "./mcp";
import type { ActionManifest, ActionPublic, ActionRunResult } from "./actions";

/** Uma Ação no catálogo do servidor (o que dá para ver antes de instalar). */
export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  version: string;
  /** O que quem publicou escreveu: não é conferido. O selo `verified` é. */
  author: string | null;
  sends: boolean;
  hosts: string[];
  installs: number;
  /** Conferida pela equipe do Malha (cai a cada versão nova, até conferirem de novo). */
  verified: boolean;
  updatedAt: string;
  /** Só nas suas: escondida pela moderação. */
  hidden?: boolean;
}
import type { ImportPlan, MalhaPackage } from "./malhaPackage";
export type { ImportPlan, MalhaPackage } from "./malhaPackage";

export type PackageExportArgs = { kind: "pipeline"; graph: unknown } | { kind: "agent"; agentId: string } | { kind: "project"; projectId: string };

export interface PackageImportResult {
  pipelines: Array<{ name: string; path: string }>;
  agentsCreated: number;
  agentsReused: number;
  toolsCreated: number;
  /** Ferramentas que precisam de chaves antes de usar. */
  toolsPending: string[];
  lessons: number;
}
export type { McpServerInput, McpServerPublic, McpToolInfo } from "./mcp";
export type { ActionManifest, ActionPublic, ActionRunResult } from "./actions";
export type { AgentReview, PrComment, PullRequest, ReviewEvent } from "./prReview";
export type { Issue, TicketMode, TicketRecord } from "./tickets";
export type { TimelineData, TimelineItem } from "./timeline";
import type { ConflictFile, FailureReason, FileRef, GateDecision, NodeChanges, GateRequest, Review, RunEvent, RunStatus, TokenUsage } from "@malha/engine/types";
import type { AgentProfile, TurnStep } from "@malha/conversation";
import type { TriggerStatus } from "./triggers";

// Contrato da ponte entre o renderer e o processo principal (exposta pelo preload
// como `window.malha`). O renderer não tem acesso a Node: tudo passa por aqui.

export interface OpenedFile {
  path: string;
  text: string;
}

/** Um pipeline que o usuário abriu ou salvou: aparece em "Meus pipelines". */
export interface RecentPipeline {
  path: string;
  name: string;
  savedAt: string;
  /** O projeto a que o pipeline pertence; sem isto, é geral. */
  projectId?: string;
}

/** Um espaço de trabalho por aplicação: o repositório dela e os agentes, pipelines e a memória dela. */
export interface Project {
  id: string;
  name: string;
  /** A pasta da aplicação (normalmente um repositório git). O que roda dentro dela é deste projeto. */
  repo: string;
  /** O avatar (um objeto do universo, como os agentes). */
  icon: string;
  createdAt: string;
  /** O resumo do projeto que todo agente recebe (Markdown). Fica só no Malha. */
  memory?: string;
  memoryAt?: string;
  /** O commit de quando a memória foi feita (para saber o quanto o projeto andou desde então). */
  memoryHead?: string;
  /** Quem está no time da Conversa e quem fala com você. Sem isto, o time padrão (Dev, Organizador, Revisor). */
  team?: ProjectTeam;
  /** O que a Conversa confere depois de cada pedido que mudou arquivos (roda os scripts do projeto). */
  checks?: ReceiptCheckKind[];
  /** As Ações que quem conversa com você pode usar neste projeto (ids das Ações instaladas). */
  actions?: string[];
  /** Os conectores do Malha (navegador, e-mail) que quem conversa com você pode usar neste projeto. */
  connectors?: ConnectorId[];
}

/** Conectores que vêm com o Malha (não são Ações nem servidores MCP). */
export type ConnectorId = "navegador" | "email";
export const CONNECTOR_IDS: readonly ConnectorId[] = ["navegador", "email"];

/** Os conectores validados (sem repetição, na ordem de `CONNECTOR_IDS`) ou um erro. */
export function checkConnectors(input: unknown): ConnectorId[] {
  if (!Array.isArray(input) || input.some((k) => !(CONNECTOR_IDS as readonly unknown[]).includes(k))) throw new Error("conector inválido");
  return CONNECTOR_IDS.filter((k) => input.includes(k));
}

/** O navegador embutido: o que a tela mostra na barra dele. */
export interface BrowserState {
  /** Já existe uma página aberta (o navegador nasce no primeiro uso e some depois de um tempo parado). */
  alive: boolean;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Quem está usando agora (nome do agente), ou null. */
  agent: string | null;
  /** O último aviso (ex.: download bloqueado). */
  notice: string | null;
}

/** Onde a página aparece na janela (em pixels da tela do app). null esconde. */
export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** O que dá para conferir no recibo de um pedido. */
export type ReceiptCheckKind = "types" | "lint" | "tests";
export const RECEIPT_CHECK_KINDS: readonly ReceiptCheckKind[] = ["types", "lint", "tests"];

/** As conferências validadas (sem repetição, na ordem de `RECEIPT_CHECK_KINDS`) ou um erro. */
export function checkReceiptKinds(input: unknown): ReceiptCheckKind[] {
  if (!Array.isArray(input) || input.some((k) => !(RECEIPT_CHECK_KINDS as readonly unknown[]).includes(k))) throw new Error("conferência inválida");
  return RECEIPT_CHECK_KINDS.filter((k) => input.includes(k));
}

/** Uma conferência que o projeto tem (o comando foi achado nos arquivos dele). */
export interface ProjectCheck {
  kind: ReceiptCheckKind;
  command: string;
}

/** Uma conferência do recibo: como ficou depois do pedido e como estava antes (no recibo anterior). */
export interface ReceiptCheck {
  kind: ReceiptCheckKind;
  command: string | null;
  /** null: não terminou (tempo esgotado ou outro pedido começou). */
  ok: boolean | null;
  /** Como estava no último recibo desta conversa (null: não se sabe). */
  before: boolean | null;
  durationMs: number;
  /** Testes: quantos passaram e falharam; tipos e lint: erros e avisos (os que a ferramenta mostrou). */
  metrics?: { passed?: number; failed?: number; errors?: number; warnings?: number };
  /** As linhas da saída que explicam a falha. */
  problems?: string[];
  skipped?: string;
}

/** O recibo de um pedido: quanto tempo levou e o que foi conferido depois (o custo e os tokens ficam na mensagem). */
export interface RequestReceipt {
  durationMs: number;
  /** As conferências ainda estão rodando. */
  checking?: boolean;
  checks?: ReceiptCheck[];
}

/**
 * O time de um projeto. Cada membro é um papel do Malha ("dev", "org", "rev") ou um agente salvo ("agent:<id>").
 * `lead` é quem conversa com você; os outros são quem ele pode chamar.
 */
export interface ProjectTeam {
  lead: string;
  members: string[];
}

export const TEAM_MAX_MEMBERS = 10;
const TEAM_KEY = /^(dev|org|rev|agent:[A-Za-z0-9_-]{1,80})$/;

/** O time validado (membros sem repetição, líder entre eles) ou um erro em português. */
export function checkTeam(input: unknown): ProjectTeam {
  const t = input as Partial<ProjectTeam> | null;
  if (!t || typeof t !== "object" || !Array.isArray(t.members) || typeof t.lead !== "string") throw new Error("time inválido");
  const members = [...new Set(t.members)];
  if (!members.length) throw new Error("o time precisa de alguém");
  if (members.length > TEAM_MAX_MEMBERS) throw new Error(`o time tem no máximo ${TEAM_MAX_MEMBERS} agentes`);
  if (!members.every((m) => typeof m === "string" && TEAM_KEY.test(m))) throw new Error("membro do time inválido");
  if (!members.includes(t.lead)) throw new Error("quem conversa com você precisa estar no time");
  return { lead: t.lead, members };
}

export type ProjectInput = Pick<Project, "name" | "repo"> & { id?: string; icon?: string };

/** O CLAUDE.md da pasta do projeto. */
export interface ProjectInstructions {
  path: string;
  text: string;
  exists: boolean;
}

/** Teto do CLAUDE.md editado pelo Malha (o que passa disso nem chega inteiro aos agentes). */
export const PROJECT_INSTRUCTIONS_MAX = 100_000;

export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelOption {
  /** O que vai para `--model` (apelido como "opus" ou nome completo). */
  value: string;
  name: string;
  description: string;
  /** Os níveis de esforço que ele aceita; ausente: o Claude Code não disse (vale qualquer um). */
  efforts?: EffortLevel[];
}

export interface ModelList {
  /** De onde veio a lista: do Claude Code do usuário, da conta da API key ou a lista fixa de reserva. */
  source: "claude-code" | "api" | "fallback" | "compat";
  models: ModelOption[];
  /** Nome do modelo usado quando nada é escolhido (ex.: "Sonnet 5.5"); null se não se sabe. */
  defaultName: string | null;
  /** Os níveis de esforço desse modelo padrão. */
  defaultEfforts?: EffortLevel[];
  /** Por que caiu na lista de reserva. */
  note?: string;
}

/** Um agente quer usar algo que não foi liberado e espera a resposta da pessoa. */
export interface PermissionPrompt {
  runId: string;
  /** Identifica este pedido (um agente pode fazer vários; ramos paralelos, ao mesmo tempo). */
  requestId: string;
  nodeId: string;
  /** Ferramenta do Claude Code ("Bash", "Edit", "WebFetch"…). */
  tool: string;
  /** O comando, o arquivo ou o link. */
  detail: string;
  branch?: string;
}

export interface PermissionAnswer {
  allow: boolean;
  /** Permitir também as próximas vezes que pedirem exatamente isto, até o fim desta execução. */
  always?: boolean;
}

export interface StartRunArgs {
  /** JSON do grafo; o main valida de novo com o schema antes de executar. */
  graph: unknown;
  task: string;
  cwd: string;
  model?: string;
  /**
   * Roda num worktree git próprio (branch `malha/run-…`): a pasta escolhida não é tocada e o
   * resultado só chega à sua branch quando você manda integrar. Exige um repositório com ao menos um commit.
   */
  isolate?: boolean;
  /** Arquivos e imagens que vão com a tarefa (gravados antes com `files.pick`/`fromData`/`fromPaths`). */
  attachments?: FileRef[];
  /** O arquivo do pipeline aberto no editor (para Atividades reabri-lo). */
  filePath?: string;
}

/** O que está sendo revisado: o trabalho de uma run isolada, ou uma branch comparada com outra (a de um colega, por exemplo). */
export type ReviewSource = { kind: "run"; runId: string } | { kind: "branches"; repo: string; target: string; source: string } | { kind: "pr"; repo: string; number: number };

export interface ReviewData {
  review: Review;
  source: ReviewSource;
  /** Branch revisada. */
  branch: string;
  /** Contra o quê: o commit de onde a run saiu, ou a branch de destino. */
  against: string;
  /** Só o trabalho de uma run pode ter trechos rejeitados e pedidos de ajuste (é uma branch do próprio Malha). */
  editable: boolean;
  /** O pipeline da run (para o pedido de ajuste reaproveitar a etapa, se esse pipeline estiver aberto). */
  graphId?: string;
  /** Um pull request de alguém (do GitHub). */
  pr?: PullRequest;
}

/** Uma run isolada cujo trabalho ainda não foi integrado nem descartado. */
export interface ReviewRunItem {
  runId: string;
  graphId: string;
  task: string;
  branch: string;
  startedAt: string;
  /** O repositório original (para saber de que projeto é). */
  repo: string;
}

/** Uma execução viva, para o painel de Atividades. */
export interface ActiveRunInfo {
  runId: string;
  graphId: string;
  name: string;
  /** Nome de cada etapa, para dizer o que está rodando. */
  labels: Record<string, string>;
  /** O arquivo do pipeline, quando ele foi iniciado do editor. */
  filePath?: string;
  task: string;
  cwd: string;
  startedAt: string;
  /** Aprovações e permissões esperando você. */
  waiting: number;
  conversationId?: string;
}

/** Resultado de integrar/descartar o worktree de uma run. */
export interface WorkspaceActionResult {
  ok: boolean;
  /** Explicação para mostrar ao usuário (sucesso ou motivo da falha). */
  message: string;
  /** Integrar parou em conflito: estes arquivos precisam ser resolvidos (dá para abrir o merge e resolver). */
  conflicts?: string[];
}

/** O GitHub CLI neste computador (usado para abrir pull requests). */
export interface GitHubState {
  installed: boolean;
  version?: string;
  /** Dá para instalar pelo winget (Windows)? */
  winget: boolean;
  loggedIn: boolean;
  account?: string;
}

/** Um merge em andamento numa cópia temporária (sua pasta só muda quando você concluir). */
export interface MergeState {
  id: string;
  target: string;
  source: string;
  /** O merge é o integrar de uma run. */
  runId?: string;
  conflicts: ConflictFile[];
  /** Arquivos que o merge muda. */
  files: string[];
}

export interface ResumeRunArgs {
  runId: string;
  /** Pipeline atual do editor: pode ter limites ajustados depois da falha; precisa ter o mesmo id da run. */
  graph: unknown;
  model?: string;
}

/** Uma run do histórico. "interrupted" = ficou "em andamento" no banco, mas nada a está executando (app fechou). */
export interface RunSummary {
  id: string;
  graphId: string;
  task: string;
  cwd: string;
  status: RunStatus | "running" | "interrupted";
  reason: FailureReason | null;
  message: string | null;
  costUsd: number;
  startedAt: string;
  finishedAt: string | null;
}

/** api: chave da Anthropic; claude-code: o login do claude (uso pessoal); compat: outro provedor (OpenRouter, Ollama…). */
export type Provider = "api" | "claude-code" | "compat";

export interface PublicSettings {
  provider: Provider;
  /** Provedores que este app permite escolher (o app instalado só oferece "api"). */
  availableProviders: Provider[];
  /** Modelo padrão (alias ou nome completo); vazio = o padrão do Claude Code. */
  model: string;
  hasApiKey: boolean;
  /** Ex.: "sk-ant-…a1b2". Nunca a chave inteira. */
  apiKeyHint: string | null;
  /** false quando o sistema não oferece cofre de segredos: então não dá para guardar a chave. */
  secureStorage: boolean;
  /** Servidor SonarQube do usuário para a verificação "SonarQube". O token também fica cifrado e nunca volta inteiro. */
  sonar: SonarSettings;
  /** O entalhe no alto da tela (e o Malha fica na bandeja ao fechar a janela). */
  notch: boolean;
  /** A aparência do app: a de sempre ou a de terminal (ASCII). */
  look: Look;
  /** O outro provedor configurado (vale quando `provider` é "compat"). */
  compat: CompatPublic | null;
}

/** "ascii": linhas finas, selos [ ok ], barras em blocos e spinner de terminal, sobre o mesmo app. */
export type Look = "default" | "ascii";

export interface SonarSettings {
  url: string;
  /** O servidor aceita análise de branches (edição paga, ou o Community com o plugin de branches da comunidade). */
  branches: boolean;
  /** Uma análise por vez (padrão: ligada): cada execução lê o próprio resultado e não rodam vários scanners juntos. */
  queue: boolean;
  hasToken: boolean;
  /** Ex.: "squ_…a1b2". */
  tokenHint: string | null;
}

export type KeyCheckResult = { ok: true } | { ok: false; reason: string };

/** O Docker deste computador, para o assistente do SonarQube. */
export interface SonarDockerState {
  installed: boolean;
  running: boolean;
  canOpenDesktop: boolean;
  container: { name: string; state: "running" | "stopped" } | null;
  image: boolean;
}

/** `branches`: se o servidor aceita análise de branches (veja SonarBranchSupport no engine). */
export type SonarCheckResult = { ok: true; version: string; edition: string; branches?: "native" | "plugin" | "none" | "unknown" } | { ok: false; reason: string };

export interface SettingsPatch {
  provider?: Provider;
  compat?: CompatInput;
  model?: string;
  notch?: boolean;
  look?: Look;
  sonarUrl?: string;
  sonarBranches?: boolean;
  sonarQueue?: boolean;
}

export interface AppInfo {
  version: string;
  /** false em desenvolvimento: só o app instalado procura atualizações. */
  packaged: boolean;
}

export type UpdateStatus =
  /** Não procura atualizações (app de desenvolvimento, sem servidor configurado, servidor inseguro). */
  | { state: "disabled"; reason: string }
  | { state: "idle" }
  | { state: "checking" }
  | { state: "none" }
  | { state: "available"; version: string }
  | { state: "downloading"; version: string; percent: number }
  /** Baixada e verificada: instala ao reiniciar. */
  | { state: "ready"; version: string }
  | { state: "error"; message: string };

// ── Conversas (pipeline com bloco de chat) ──

export interface ConversationSummary {
  id: string;
  graphId: string;
  title: string;
  /** Pasta escolhida. */
  cwd: string;
  /** Onde os agentes trabalham (o worktree da conversa, se isolada). */
  workCwd: string;
  /** Branch da conversa isolada; null = trabalha direto na pasta. */
  branch: string | null;
  costUsd: number;
  state: "active" | "integrated" | "discarded";
  createdAt: string;
  updatedAt: string;
  /** Um pedido desta conversa está rodando agora. */
  busy: boolean;
}

export interface ChatMessage {
  seq: number;
  role: "user" | "assistant";
  text: string;
  /** Run que atendeu o pedido (nas respostas): dá para abrir o relatório dela. */
  runId: string | null;
  costUsd: number;
  status: "completed" | "failed" | "cancelled" | null;
  ts: string;
  /** Nas respostas: quem trabalhou e quantas chamadas entre agentes houve. */
  steps?: TurnStep[];
  calls?: number;
  /** No pedido, o que a pessoa anexou; na resposta, os arquivos e imagens que os agentes entregaram. */
  attachments?: FileRef[];
  /** Na resposta: os tokens de todas as etapas do pedido. */
  usage?: TokenUsage;
  /** Na resposta: tempo e conferências. */
  receipt?: RequestReceipt;
}

/** O que um pedido mudou (do começo ao fim dele) e se dá para desfazer. */
export interface RequestChanges {
  changes: NodeChanges | null;
  canUndo: boolean;
  undone: boolean;
}

export interface UndoResult {
  /** Arquivos que voltaram ao que eram antes do pedido. */
  restored: string[];
  /** Arquivos que mudaram de novo depois do pedido: ficaram como estão. */
  kept: string[];
}

export interface StartChatArgs {
  graphId: string;
  cwd: string;
  /**
   * Conversa num worktree próprio (branch `malha/chat-…`), integrado ou descartado no fim. "auto": só se outra
   * execução já estiver trabalhando na pasta; senão, direto nela (cada pedido com ponto de restauração).
   */
  isolate?: boolean | "auto";
}

export interface SendChatArgs {
  conversationId: string;
  /** O pipeline aberto no editor (precisa ser o da conversa). */
  graph: unknown;
  text: string;
  model?: string;
  attachments?: FileRef[];
  /** O que conferir depois, se o pedido mudar arquivos (rodando os scripts do projeto). */
  checks?: ReceiptCheckKind[];
  /** O pedido veio do Telegram: a resposta e as permissões voltam para lá. */
  origin?: "telegram";
}

/** O id do pipeline do time de um projeto (a Conversa). */
export const squadGraphId = (projectId: string) => `time-${projectId}`;

/** O bot do Telegram ligado ao Malha (o token nunca vem para a tela). */
export interface TelegramStatus {
  configured: boolean;
  bot: { username: string; name: string } | null;
  /** Quem fala com o bot (pareado com um código). */
  owner: { name: string; username?: string } | null;
  /** Pareamento aberto: mande /start <code> ao bot (o link já leva). */
  pairing: { code: string; expiresAt: string; link: string } | null;
  /** Para onde vão os pedidos (o time deste projeto). */
  projectId: string | null;
  enabled: boolean;
  state: "off" | "connecting" | "online" | "error";
  error: string | null;
  /** Sem cofre do sistema: o token ficou guardado sem cifra. */
  unencrypted?: boolean;
}

/** Uma mensagem do dono do bot para o time. */
export interface TelegramIncoming {
  text: string;
  projectId: string;
  /** Mensagem encaminhada de outra pessoa: vai ao agente como texto de fora, não como pedido seu. */
  forwarded: boolean;
  command?: "nova";
}

/** Um processo da Conversa: o app do projeto rodando ou um comando do terminal. */
export interface ProcInfo {
  id: string;
  projectId: string;
  kind: "app" | "cmd";
  command: string;
  running: boolean;
  exitCode: number | null;
  /** O endereço local que ele anunciou (http://localhost:…), para abrir no navegador. */
  url: string | null;
  startedAt: string;
  /** As últimas linhas da saída (sem cores). */
  lines: string[];
}

/** O recibo de uma resposta mudou (as conferências terminaram). */
export interface ReceiptEvent {
  conversationId: string;
  seq: number;
  receipt: RequestReceipt;
}

/** Uma resposta chegou (o pedido terminou). */
export interface ChatEvent {
  conversationId: string;
  message: ChatMessage;
  conversation: ConversationSummary;
}

// ── Agentes e uso ──

/** O que dá para escolher ao criar um agente; a pasta vazia vira uma pasta própria em Documentos\\Malha\\agentes. */
export type AgentInput = Omit<AgentProfile, "id" | "createdAt"> & { id?: string };

export interface PlanWindow {
  /** 300 = 5 horas, 10080 = semana, 43200 = 30 dias. */
  minutes: number | null;
  /** Só nas janelas de um modelo (ex.: "Opus"). */
  model?: string;
  usedPercent: number;
  resetsAt: string | null;
}

export interface ProviderModel {
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
  efforts?: EffortLevel[];
  defaultEffort?: EffortLevel;
}

/** O que está tocando, pelos controles de mídia do Windows (Spotify, navegador, qualquer player). */
export interface MediaState {
  /** Nada tocando. */
  none?: boolean;
  /** O app que toca (ex.: "Spotify.exe"). */
  app?: string;
  title?: string;
  artist?: string;
  /** "Playing", "Paused", "Stopped"… */
  status?: string;
  canPrev?: boolean;
  canNext?: boolean;
  /** A capa, em data URL. */
  cover?: string | null;
}

/** Os atalhos do entalhe: abrem a janela do Malha no lugar certo; "hide" desliga o entalhe (a mesma opção das Configurações). */
export type NotchAction = "open" | "newPipeline" | "agents" | "activities" | "usage" | "login" | "hide";

/** O que o entalhe precisa ao abrir (depois, tudo chega por eventos). */
export interface NotchSnapshot {
  actives: ActiveRunInfo[];
  gates: GateRequest[];
  permissions: PermissionPrompt[];
  media: MediaState | null;
  /** A janela da frente ocupa o alto da tela: o entalhe fica fino. */
  top: boolean;
  /** A aparência escolhida nas Configurações. */
  look: Look;
}

/** Um pedido de aprovação ou permissão foi respondido (na janela ou no entalhe). */
export interface AskResolved {
  runId: string;
  kind: "gate" | "permission";
  /** O nó (aprovação) ou o requestId (permissão). */
  id: string;
}

/** O login do Claude Code (o `claude` que roda as etapas na assinatura). */
export interface ClaudeAuthState {
  installed: boolean;
  loggedIn: boolean;
  /** "claude.ai" (assinatura) ou o método que o Claude Code informar; null se não entrou. */
  method: string | null;
  /** "pro", "max"…; null se não se sabe. */
  plan: string | null;
  /** O `claude auth status` não respondeu de um jeito legível (então não dá para afirmar que saiu). */
  unknown?: boolean;
}

/** Uma assinatura: instalada? logada? quais limites? */
export interface ProviderPlan {
  /** Instalado neste computador, e o app pode usar a assinatura. */
  available: boolean;
  signedIn: boolean;
  /** "max", "pro", "free"… */
  plan: string | null;
  version: string | null;
  windows: PlanWindow[];
  /** Por que não há dados (não instalado, sem login, API instável). */
  problem: string | null;
  /** Só o Codex: os modelos da conta (os do Claude vêm de `models.list`). */
  models: ProviderModel[];
}

export interface UsagePlans {
  claude: ProviderPlan;
  codex: ProviderPlan;
  readAt: string;
}

export interface UsageDay {
  date: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  /** Dos tokens de entrada, quantos foram escritos no cache (custam 1,25× no de 5 min e 2× no de 1 hora). */
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  responses: number;
}

export interface UsageActivity {
  /** Consumo por dia e modelo nos últimos 30 dias, contado nos registros deste computador. */
  claude: UsageDay[];
  codex: UsageDay[];
  /** Pedidos feitos pelo Malha, por agente ou pipeline de conversa. */
  conversations: Array<{ graphId: string; name: string; requests7: number; requests30: number; cost7: number; cost30: number }>;
  readAt: string;
}

// ── Conta do catálogo (só existe quando o build aponta para um servidor de catálogo) ──

export interface AccountStatus {
  /** O build tem servidor de catálogo. Sem ele, o catálogo da comunidade fica de fora; o resto do app é igual. */
  configured: boolean;
  signedIn: boolean;
  email: string | null;
  /** Só o endereço, para mostrar ao usuário. */
  server: string | null;
}

export type AccountResult = { ok: true; status: AccountStatus } | { ok: false; message: string };

export interface RemoteTemplate {
  id: string;
  title: string;
  summary: string;
  category: string;
  usesAi: boolean;
  graph: unknown;
}

export interface MalhaApi {
  account: {
    status(): Promise<AccountStatus>;
    signup(email: string, password: string): Promise<AccountResult>;
    login(email: string, password: string): Promise<AccountResult>;
    logout(): Promise<AccountStatus>;
    /** Avisa a interface quando o estado muda sem ela ter pedido (sessão vencida). */
    onChange(cb: (status: AccountStatus) => void): () => void;
  };
  templates: {
    /** Modelos publicados pelo servidor (pode ter mais que os embutidos). Vazio se offline ou sem servidor. */
    remote(): Promise<RemoteTemplate[]>;
  };
  /** Provedor de IA e a API key do usuário (guardada cifrada pelo sistema; a interface nunca a recebe de volta). */
  settings: {
    get(): Promise<PublicSettings>;
    update(patch: SettingsPatch): Promise<PublicSettings>;
    setApiKey(key: string): Promise<PublicSettings>;
    clearApiKey(): Promise<PublicSettings>;
    /** Confere uma chave com a Anthropic sem gastar tokens. Sem argumento, confere a chave guardada. */
    testApiKey(candidate?: string): Promise<KeyCheckResult>;
    setSonarToken(token: string): Promise<PublicSettings>;
    clearSonarToken(): Promise<PublicSettings>;
    /** Confere se o SonarQube está no ar e aceita o token (o digitado, ou o guardado). */
    testSonar(candidate?: { url?: string; token?: string }): Promise<SonarCheckResult>;
    /** Guarda (cifrada) a chave do outro provedor escolhido. */
    setCompatKey(key: string): Promise<PublicSettings>;
    clearCompatKey(): Promise<PublicSettings>;
    /** Os modelos que o provedor oferece (lista dele, quando há). */
    compatModels(input: CompatInput): Promise<string[]>;
    /** Manda uma mensagem curtinha ao provedor com a chave e o modelo (gasta quase nada). */
    testCompat(): Promise<KeyCheckResult>;
  };
  app: {
    info(): Promise<AppInfo>;
    update: {
      status(): Promise<UpdateStatus>;
      /** Procura agora; devolve o estado depois da checagem. */
      check(): Promise<UpdateStatus>;
      /** Fecha o app e instala a atualização baixada. Recusa se há uma execução em andamento. */
      install(): Promise<void>;
      onStatus(cb: (status: UpdateStatus) => void): () => void;
    };
  };
  file: {
    /** Abre o diálogo e lê o arquivo escolhido; null se cancelado. */
    open(): Promise<OpenedFile | null>;
    /** Sem `path`, abre "Salvar como". Devolve o caminho gravado; null se cancelado. */
    save(args: { path?: string; text: string; suggestedName?: string }): Promise<{ path: string } | null>;
    /** "Meus pipelines": os arquivos abertos ou salvos que ainda existem. */
    recent(): Promise<RecentPipeline[]>;
    /** Abre um arquivo da lista (só da lista: o renderer não lê caminhos quaisquer). */
    openRecent(path: string): Promise<OpenedFile>;
    /** Tira da lista sem apagar o arquivo. */
    forget(path: string): Promise<RecentPipeline[]>;
    /** Liga o pipeline a um projeto (ou a nenhum). */
    assign(path: string, projectId: string | null): Promise<RecentPipeline[]>;
  };
  /** Projetos: espaços de trabalho por aplicação. */
  /** Ticket → PR: issues do GitHub que um agente resolve; no fim, um PR (ou sobe sozinho se os testes passarem). */
  tickets: {
    /** As issues abertas do repositório (pelo GitHub CLI). */
    issues(repo: string): Promise<Issue[]>;
    /** O que o Malha já fez com as issues deste repositório. */
    list(repo: string): Promise<TicketRecord[]>;
    start(args: { repo: string; numbers: number[]; agentId?: string; mode: TicketMode; model?: string }): Promise<Array<{ number: number; runId?: string; error?: string }>>;
    onChanged(cb: (record: TicketRecord) => void): () => void;
  };
  /** Linha do tempo de um projeto (ou de tudo): execuções, aprovações, merges, PRs, lições, memória. */
  timeline: {
    list(args: { projectId?: string | null; days?: number }): Promise<TimelineData>;
    /** Grava a linha do tempo em CSV (abre "Salvar como"). Devolve o caminho; null se cancelado. */
    exportCsv(text: string, suggestedName: string): Promise<string | null>;
  };
  /** Pacotes .malha: pipelines com os agentes, lições e ferramentas que usam (sem segredos), para mandar ou guardar. */
  packages: {
    /** Abre "Salvar como". Devolve o caminho gravado; null se cancelado. */
    export(what: PackageExportArgs): Promise<string | null>;
    /** Abre o diálogo e lê um pacote (ou lê o texto de um arquivo solto na janela). */
    open(text?: string): Promise<{ text: string; pkg: MalhaPackage; plan: ImportPlan } | null>;
    import(args: { text: string; folder: string; projectId?: string | null }): Promise<PackageImportResult>;
  };
  /** Ações: passos prontos que falam com serviços de fora. As credenciais ficam cifradas no main e nunca voltam. */
  actions: {
    list(): Promise<ActionPublic[]>;
    /** Instala ou atualiza (a definição é conferida; endereços novos descartam as credenciais guardadas). */
    install(manifest: unknown, origin?: "catalog"): Promise<ActionPublic>;
    /** Valor vazio mantém o que estava guardado. */
    setCredentials(id: string, values: Record<string, string>): Promise<ActionPublic>;
    setConfirm(id: string, confirm: boolean): Promise<ActionPublic>;
    /** Desinstala e tira dos projetos que usavam. */
    remove(id: string): Promise<void>;
    /** Roda de verdade, com estes campos (o botão "Testar" da tela). */
    test(id: string, inputs: Record<string, unknown>): Promise<ActionRunResult>;
    /** A definição, para compartilhar (sem credenciais). */
    manifest(id: string): Promise<ActionManifest>;
  };
  /** O catálogo de Ações no servidor: ler é aberto; publicar exige conta. */
  catalog: {
    list(query: string, page?: number): Promise<CatalogEntry[]>;
    /** A definição completa, já conferida pelo app, para mostrar antes de instalar. */
    get(id: string): Promise<{ entry: CatalogEntry; manifest: ActionManifest }>;
    /** Publica a Ação instalada com este id (exatamente o que está instalado, sem credenciais). */
    publish(actionId: string): Promise<CatalogEntry>;
    unpublish(id: string): Promise<void>;
    /** As que você publicou (vazio sem conta). */
    mine(): Promise<CatalogEntry[]>;
  };
  /** Ferramentas externas (servidores MCP): cadastro do app; cada agente liga as que usa. */
  mcp: {
    list(): Promise<McpServerPublic[]>;
    save(input: McpServerInput): Promise<McpServerPublic>;
    /** Apaga do cadastro e tira dos agentes que usavam. */
    remove(id: string): Promise<void>;
    /** Liga a ferramenta e lista o que ela oferece (sem gastar nada). */
    test(id: string): Promise<McpToolInfo[]>;
  };
  /** Lições por agente: o que você corrigiu vira regra para as próximas vezes. */
  lessons: {
    /** As de um agente (ou etapa), ou todas. As mais novas primeiro. */
    list(key?: string): Promise<Lesson[]>;
    save(input: LessonInput): Promise<Lesson>;
    remove(id: string): Promise<void>;
    /** Guarda uma lição para o agente de uma etapa de uma execução em andamento (ex.: ao devolver um trabalho). */
    fromRun(args: { runId: string; nodeId: string; text: string }): Promise<Lesson>;
  };
  projects: {
    list(): Promise<Project[]>;
    save(input: ProjectInput): Promise<Project>;
    /** Apaga só o projeto: os agentes dele viram gerais; pipelines e execuções continuam. */
    remove(id: string): Promise<void>;
    /** Um agente lê o repositório e escreve (ou atualiza) a memória do projeto. */
    map(id: string): Promise<{ runId: string }>;
    setMemory(id: string, memory: string): Promise<Project>;
    /** Quanto o repositório andou desde a memória. */
    status(id: string): Promise<{ git: boolean; commitsSince: number | null }>;
    /** As instruções para os agentes: o CLAUDE.md da pasta do projeto (vai em todo pedido). */
    instructions(id: string): Promise<ProjectInstructions>;
    /** Grava o CLAUDE.md da pasta do projeto. */
    setInstructions(id: string, text: string): Promise<ProjectInstructions>;
    /** Troca o time da Conversa (`null` volta ao padrão). */
    setTeam(id: string, team: ProjectTeam | null): Promise<Project>;
    /** Arquivos do projeto que combinam com `query` (para o "@arquivo"), caminhos relativos com "/". */
    files(id: string, query: string): Promise<string[]>;
    /** As conferências que o projeto tem (tipos, lint, testes), com o comando de cada uma. */
    checks(id: string): Promise<ProjectCheck[]>;
    /** Liga as conferências do recibo (lista vazia desliga). */
    setChecks(id: string, kinds: ReceiptCheckKind[]): Promise<Project>;
    /** Quais Ações instaladas o time deste projeto pode usar. */
    setActions(id: string, actionIds: string[]): Promise<Project>;
    setConnectors(id: string, connectors: ConnectorId[]): Promise<Project>;
  };
  /** Modelos que a fonte de IA configurada oferece. Fica em cache; `refresh` consulta de novo. */
  models: {
    list(refresh?: boolean): Promise<ModelList>;
  };
  pickDirectory(): Promise<string | null>;
  /** Tela de início. */
  home: {
    /** A foto do dia (Bing). `index` anda pelas fotos recentes (0 = a de hoje). */
    photo(index?: number): Promise<{ image: string; title: string; credit: string; index: number; total: number }>;
  };
  /** Assistente do SonarQube: sobe o servidor no Docker e gera o token. */
  sonarSetup: {
    docker(): Promise<SonarDockerState>;
    openDocker(): Promise<void>;
    /** Liga o container (ou baixa a imagem e cria). O andamento chega por `onLog`. */
    start(): Promise<void>;
    status(): Promise<{ state: "down" | "starting" | "up"; detail?: string; version?: string }>;
    /** A senha vai só para o servidor configurado; o token gerado é guardado cifrado. */
    generateToken(login: string, password: string): Promise<PublicSettings>;
    /** Abre uma página do SonarQube configurado no navegador. */
    open(path: string): Promise<void>;
    openDocs(which: "docker"): Promise<void>;
    onLog(cb: (line: string) => void): () => void;
  };
  /** Anexos e arquivos que os agentes entregaram. */
  files: {
    /** Escolhe arquivos no computador; voltam já copiados para os anexos do app. */
    pick(): Promise<FileRef[]>;
    /** Grava bytes colados (ex.: uma imagem da área de transferência). */
    fromData(name: string, bytes: Uint8Array): Promise<FileRef>;
    /** Arquivos soltos na janela. */
    fromPaths(paths: string[]): Promise<FileRef[]>;
    /** O caminho de um arquivo solto (só no app; no navegador, null). */
    pathOf(file: File): string | null;
    /** Imagem como data URL para mostrar; null se não for imagem, não existir ou for grande demais. */
    preview(path: string): Promise<string | null>;
    /** Abre com o programa padrão; o que roda algo (ex.: .exe) é só mostrado na pasta. */
    open(path: string): Promise<void>;
    reveal(path: string): Promise<void>;
  };
  history: {
    list(): Promise<RunSummary[]>;
    events(runId: string): Promise<RunEvent[]>;
  };
  /** Ações sobre o worktree de uma run isolada (o main valida que o caminho é um worktree criado pelo app). */
  workspace: {
    /** Mescla a branch da run na branch atual do repositório original e remove o worktree. */
    integrate(runId: string): Promise<WorkspaceActionResult>;
    /** Apaga o worktree e a branch da run: o trabalho não integrado é perdido. */
    discard(runId: string): Promise<WorkspaceActionResult>;
    /** Abre a pasta do worktree no explorador de arquivos. */
    reveal(runId: string): Promise<void>;
  };
  /** Revisão de código: o que os agentes (e as pessoas) mudaram, trecho por trecho. */
  review: {
    /** As runs isoladas com trabalho para revisar. */
    runs(): Promise<ReviewRunItem[]>;
    /** As branches locais de um repositório (e a atual). */
    branches(repo: string): Promise<{ current: string; branches: string[] }>;
    open(source: ReviewSource): Promise<ReviewData>;
    /** Desfaz um trecho no worktree da run (vira um commit seu) e devolve a revisão atualizada. */
    reject(runId: string, path: string, hunk: number): Promise<ReviewData>;
    /** Pede ajustes: roda uma etapa de novo, no worktree da run, com os comentários como tarefa. */
    fix(args: { runId: string; graph: unknown; task: string; model?: string }): Promise<{ runId: string }>;
    /** Os pull requests abertos do repositório (pelo GitHub CLI). */
    pullRequests(repo: string): Promise<PullRequest[]>;
    /** Um agente faz uma primeira revisão do PR (só lê, numa cópia na versão dele). O resultado chega no fim da run. */
    agentReview(args: { repo: string; number: number; agentId?: string; model?: string }): Promise<{ runId: string }>;
    /** Envia a sua revisão ao GitHub. Devolve o link dela. */
    submitReview(args: { repo: string; number: number; event: ReviewEvent; body: string; comments: PrComment[]; loose?: string[] }): Promise<{ url: string }>;
  };
  /** Merge entre branches, com prévia e resolução de conflitos. */
  merge: {
    preview(repo: string, target: string, source: string): Promise<{ clean: boolean; conflicts: string[]; files: string[] }>;
    /** Começa o merge de `source` em `target` (ou o integrar de uma run, na branch atual). */
    start(args: { repo: string; target: string; source: string } | { runId: string }): Promise<MergeState>;
    state(id: string): Promise<MergeState>;
    resolve(id: string, path: string, choice: { content: string } | { take: "ours" | "theirs" }): Promise<MergeState>;
    /** Um agente resolve os conflitos na cópia do merge; você aprova depois. */
    agent(id: string): Promise<{ runId: string }>;
    finish(id: string): Promise<{ commit: string; message: string; undoId: string }>;
    abort(id: string): Promise<void>;
    undo(undoId: string): Promise<{ message: string }>;
  };
  /** O entalhe (janela própria): só ele chama estes. */
  notch: {
    state(): Promise<NotchSnapshot>;
    respondGate(runId: string, nodeId: string, approved: boolean): Promise<void>;
    respondPermission(runId: string, requestId: string, allow: boolean): Promise<void>;
    media(cmd: "toggle" | "next" | "prev"): Promise<void>;
    action(action: NotchAction): Promise<void>;
    /** O retângulo do desenho (só ele pega o mouse; o resto da janela deixa o clique passar). */
    setShape(rect: { x: number; y: number; width: number; height: number }): Promise<void>;
    /** O mouse entrou (true) ou saiu (false) do desenho. */
    onPointer(cb: (inside: boolean) => void): () => void;
    plans(): Promise<UsagePlans>;
    /** O uso do Claude por dia (para o gasto de hoje). */
    claudeDays(): Promise<UsageDay[]>;
    auth(): Promise<ClaudeAuthState>;
    onMedia(cb: (m: MediaState | null) => void): () => void;
    onTop(cb: (busy: boolean) => void): () => void;
    /** A aparência mudou nas Configurações. */
    onLook(cb: (look: Look) => void): () => void;
    onAskResolved(cb: (r: AskResolved) => void): () => void;
  };
  /** A janela do Malha recebe os atalhos do entalhe. */
  ui: {
    onNavigate(cb: (action: NotchAction) => void): () => void;
  };
  /** O login do Claude Code: ver se ainda vale e entrar de novo pelo navegador (`claude auth login`). */
  claudeAuth: {
    state(): Promise<ClaudeAuthState>;
    /** Abre o navegador; termina quando o login valer (depois de colar o código com `sendCode`). */
    login(): Promise<void>;
    sendCode(code: string): Promise<void>;
    cancel(): Promise<void>;
    /** Abre de novo a página de login, se o navegador não abriu. */
    openLink(): Promise<void>;
    /** O link da página de login, assim que o Claude Code mostrar. */
    onUrl(cb: (url: string) => void): () => void;
  };
  /** Assistente do GitHub: instala o GitHub CLI e entra na sua conta pelo navegador. */
  githubSetup: {
    state(): Promise<GitHubState>;
    /** Instala pelo winget; o andamento chega por `onLog`. */
    install(): Promise<void>;
    /** Login pelo navegador: o código de uso único chega por `onCode`; termina quando você autorizar. */
    login(): Promise<void>;
    cancelLogin(): Promise<void>;
    open(which: "install" | "device"): Promise<void>;
    onLog(cb: (line: string) => void): () => void;
    onCode(cb: (code: string) => void): () => void;
  };
  /** Pull request no GitHub (com o GitHub CLI já conectado). */
  github: {
    available(): Promise<boolean>;
    pullRequest(args: { source: ReviewSource; title: string; body: string }): Promise<{ url: string }>;
  };
  /** Gatilhos ativados: rodam os pipelines sozinhos enquanto o app está aberto. */
  triggers: {
    list(): Promise<TriggerStatus[]>;
    /** Ativa o bloco `nodeId` com uma cópia do pipeline; ativar de novo atualiza a cópia. */
    activate(graph: unknown, nodeId: string): Promise<TriggerStatus[]>;
    setEnabled(id: string, enabled: boolean): Promise<TriggerStatus[]>;
    remove(id: string): Promise<TriggerStatus[]>;
    runNow(id: string): Promise<void>;
    onChange(cb: (list: TriggerStatus[]) => void): () => void;
    /** Um gatilho começou uma execução: a tela passa a acompanhar. */
    onFired(cb: (e: { name: string; runId: string }) => void): () => void;
  };
  /** Agentes prontos para conversar, cada um com a sua IA, modelo e pasta. */
  agents: {
    list(): Promise<AgentProfile[]>;
    save(input: AgentInput): Promise<AgentProfile>;
    /** Apaga o perfil e as conversas dele. Recusa se há uma conversa isolada ainda não integrada ou descartada. */
    remove(id: string): Promise<void>;
  };
  /** Limites das assinaturas e consumo. Não gasta nada. */
  usage: {
    plans(refresh?: boolean): Promise<UsagePlans>;
    activity(): Promise<UsageActivity>;
  };
  /** Modo conversa: cada mensagem é um pedido, que roda como uma run (o andamento chega por `run.onEvent`). */
  chat: {
    list(graphId: string): Promise<ConversationSummary[]>;
    create(args: StartChatArgs): Promise<ConversationSummary>;
    /** `graph`, para dizer quem trabalhou em cada resposta. */
    messages(conversationId: string, graph?: unknown): Promise<ChatMessage[]>;
    send(args: SendChatArgs): Promise<{ runId: string; message: ChatMessage; conversation: ConversationSummary }>;
    cancel(conversationId: string): Promise<void>;
    /** Mescla a branch da conversa na branch atual do repositório e remove o worktree. */
    integrate(conversationId: string): Promise<WorkspaceActionResult>;
    discard(conversationId: string): Promise<WorkspaceActionResult>;
    reveal(conversationId: string): Promise<void>;
    /** Um recado para um agente do time: entra no próximo pedido dele (ou volta a ele assim que terminar o passo). */
    note(conversationId: string, nodeId: string, text: string): Promise<Record<string, string[]>>;
    /** Os recados que ainda esperam cada agente. */
    notes(conversationId: string): Promise<Record<string, string[]>>;
    /** O que um pedido mudou na pasta, pelo ponto de restauração dele (null: sem ponto, ex.: fora do git). */
    changes(conversationId: string, runId: string): Promise<RequestChanges | null>;
    /** Volta a pasta ao que era antes do pedido, nos arquivos que ninguém mexeu depois. */
    undo(conversationId: string, runId: string): Promise<UndoResult>;
    /** Abre um pull request com o trabalho da conversa (só conversa com worktree). */
    pullRequest(conversationId: string): Promise<{ url: string }>;
    /** O PR da conversa (pela branch dela), com o CI e os comentários; null se não há PR. */
    prStatus(conversationId: string): Promise<PrStatus | null>;
    /** O pedido que leva ao time o CI que falhou e os comentários do PR. */
    prFeedback(conversationId: string): Promise<string>;
    /** Envia ao PR o que o time fez desde então (commit + push da branch da conversa). */
    prPush(conversationId: string): Promise<void>;
    onEvent(cb: (e: ChatEvent) => void): () => void;
    onReceipt(cb: (e: ReceiptEvent) => void): () => void;
  };
  /** A caixa de e-mail do conector (IMAP e SMTP, com senha de app cifrada). */
  email: {
    status(): Promise<EmailStatus>;
    /** Guarda a conta; sem senha, mantém a guardada (se a conta é a mesma). */
    save(config: EmailConfig, password?: string): Promise<EmailStatus>;
    /** Confere login no IMAP e no SMTP, sem mandar nada. */
    test(config: EmailConfig, password?: string): Promise<KeyCheckResult>;
    remove(): Promise<EmailStatus>;
  };
  /** O navegador embutido: o mesmo que os agentes usam (com os logins que você fizer nele). */
  browser: {
    state(): Promise<BrowserState>;
    /** Mostra a página neste retângulo da janela (ou esconde, com null). */
    place(bounds: BrowserBounds | null): Promise<void>;
    open(url: string): Promise<BrowserState>;
    back(): Promise<void>;
    forward(): Promise<void>;
    reload(): Promise<void>;
    /** Apaga logins, cookies e o histórico do navegador do Malha. */
    clearData(): Promise<void>;
    onState(cb: (s: BrowserState) => void): () => void;
  };
  /** Falar com o time pelo Telegram (só com o app aberto). */
  telegram: {
    status(): Promise<TelegramStatus>;
    /** Liga o bot do token (do @BotFather) e abre o pareamento. */
    setToken(token: string): Promise<TelegramStatus>;
    /** Um código novo para parear. */
    pair(): Promise<TelegramStatus>;
    unpair(): Promise<TelegramStatus>;
    /** Desliga e apaga o token. */
    remove(): Promise<TelegramStatus>;
    setEnabled(on: boolean): Promise<TelegramStatus>;
    setProject(projectId: string): Promise<TelegramStatus>;
    /** Manda um aviso ao dono do bot (ex.: o pedido não pôde começar). */
    notify(text: string): Promise<void>;
    onStatus(cb: (s: TelegramStatus) => void): () => void;
    onIncoming(cb: (m: TelegramIncoming) => void): () => void;
  };
  /** O app do projeto rodando, o terminal da Conversa e o editor. */
  console: {
    list(projectId: string): Promise<ProcInfo[]>;
    /** Como o app do projeto roda (o script de desenvolvimento); null se não achei. */
    appCommand(projectId: string): Promise<string | null>;
    startApp(projectId: string): Promise<ProcInfo>;
    /** Um comando seu, na pasta do projeto (sem entrada: comandos que perguntam algo ficam esperando — pare-os). */
    run(projectId: string, command: string): Promise<ProcInfo>;
    stop(id: string): Promise<void>;
    /** Abre no navegador o endereço local que o app anunciou. */
    openUrl(id: string): Promise<void>;
    /** Abre a pasta do projeto (ou um arquivo dela) no VS Code. */
    openEditor(projectId: string, file?: string): Promise<void>;
    onOutput(cb: (e: { id: string; lines: string[]; url?: string }) => void): () => void;
    onExit(cb: (e: { id: string; exitCode: number | null }) => void): () => void;
  };
  run: {
    /** Resolve assim que a run começa; o andamento chega por `onEvent`. */
    start(args: StartRunArgs): Promise<{ runId: string }>;
    /** Continua uma run falha/cancelada/interrompida do ponto onde parou (mesmo runId). */
    resume(args: ResumeRunArgs): Promise<{ runId: string }>;
    cancel(runId: string): Promise<void>;
    /** As execuções em andamento (várias podem rodar juntas). */
    active(): Promise<ActiveRunInfo[]>;
    onActiveChanged(cb: (list: ActiveRunInfo[]) => void): () => void;
    /** O pipeline de uma execução em andamento (para mostrá-la no canvas). */
    graph(runId: string): Promise<unknown | null>;
    onEvent(cb: (event: RunEvent) => void): () => void;
    onGate(cb: (req: GateRequest) => void): () => void;
    respondGate(runId: string, nodeId: string, decision: GateDecision): Promise<void>;
    onPermission(cb: (req: PermissionPrompt) => void): () => void;
    respondPermission(runId: string, requestId: string, answer: PermissionAnswer): Promise<void>;
  };
}

export const IPC = {
  accountStatus: "account:status",
  accountSignup: "account:signup",
  accountLogin: "account:login",
  accountLogout: "account:logout",
  accountEvent: "account:event",
  templatesRemote: "templates:remote",
  settingsGet: "settings:get",
  settingsUpdate: "settings:update",
  settingsSetApiKey: "settings:setApiKey",
  settingsClearApiKey: "settings:clearApiKey",
  settingsTestApiKey: "settings:testApiKey",
  settingsSetSonarToken: "settings:setSonarToken",
  settingsClearSonarToken: "settings:clearSonarToken",
  settingsSetCompatKey: "settings:setCompatKey",
  settingsClearCompatKey: "settings:clearCompatKey",
  settingsCompatModels: "settings:compatModels",
  settingsTestCompat: "settings:testCompat",
  settingsTestSonar: "settings:testSonar",
  appInfo: "app:info",
  updateStatus: "update:status",
  updateCheck: "update:check",
  updateInstall: "update:install",
  updateEvent: "update:event",
  fileOpen: "file:open",
  fileSave: "file:save",
  fileRecent: "file:recent",
  fileOpenRecent: "file:openRecent",
  fileForget: "file:forget",
  fileAssign: "file:assign",
  projectsList: "projects:list",
  timelineList: "timeline:list",
  ticketsIssues: "tickets:issues",
  ticketsList: "tickets:list",
  ticketsStart: "tickets:start",
  ticketsChanged: "tickets:changed",
  timelineExport: "timeline:export",
  packageExport: "package:export",
  packageOpen: "package:open",
  packageImport: "package:import",
  actionsList: "actions:list",
  actionsInstall: "actions:install",
  actionsSetCredentials: "actions:setCredentials",
  actionsSetConfirm: "actions:setConfirm",
  actionsRemove: "actions:remove",
  actionsTest: "actions:test",
  actionsManifest: "actions:manifest",
  catalogList: "catalog:list",
  catalogGet: "catalog:get",
  catalogPublish: "catalog:publish",
  catalogUnpublish: "catalog:unpublish",
  catalogMine: "catalog:mine",
  projectsSetActions: "projects:setActions",
  projectsSetConnectors: "projects:setConnectors",
  emailStatus: "email:status",
  emailSave: "email:save",
  emailTest: "email:test",
  emailRemove: "email:remove",
  browserState: "browser:state",
  browserPlace: "browser:place",
  browserOpen: "browser:open",
  browserBack: "browser:back",
  browserForward: "browser:forward",
  browserReload: "browser:reload",
  browserClearData: "browser:clearData",
  browserStateEvent: "browser:stateEvent",
  mcpList: "mcp:list",
  mcpSave: "mcp:save",
  mcpRemove: "mcp:remove",
  mcpTest: "mcp:test",
  lessonsList: "lessons:list",
  lessonsSave: "lessons:save",
  lessonsRemove: "lessons:remove",
  lessonsFromRun: "lessons:fromRun",
  projectsSave: "projects:save",
  projectsRemove: "projects:remove",
  projectsMap: "projects:map",
  projectsSetMemory: "projects:setMemory",
  projectsStatus: "projects:status",
  projectsInstructions: "projects:instructions",
  projectsSetInstructions: "projects:setInstructions",
  projectsSetTeam: "projects:setTeam",
  projectsFiles: "projects:files",
  projectsChecks: "projects:checks",
  projectsSetChecks: "projects:setChecks",
  modelsList: "models:list",
  pickDirectory: "dir:pick",
  homePhoto: "home:photo",
  sonarSetupDocker: "sonarSetup:docker",
  sonarSetupOpenDocker: "sonarSetup:openDocker",
  sonarSetupStart: "sonarSetup:start",
  sonarSetupStatus: "sonarSetup:status",
  sonarSetupToken: "sonarSetup:token",
  sonarSetupOpen: "sonarSetup:open",
  sonarSetupDocs: "sonarSetup:docs",
  sonarSetupLog: "sonarSetup:log",
  filesPick: "files:pick",
  filesFromData: "files:data",
  filesFromPaths: "files:paths",
  filesPreview: "files:preview",
  filesOpen: "files:open",
  filesReveal: "files:reveal",
  triggersList: "triggers:list",
  triggersActivate: "triggers:activate",
  triggersSetEnabled: "triggers:setEnabled",
  triggersRemove: "triggers:remove",
  triggersRunNow: "triggers:runNow",
  triggersChanged: "triggers:changed",
  triggersFired: "triggers:fired",
  agentsList: "agents:list",
  agentsSave: "agents:save",
  agentsRemove: "agents:remove",
  usagePlans: "usage:plans",
  usageActivity: "usage:activity",
  telegramStatus: "telegram:status",
  telegramSetToken: "telegram:setToken",
  telegramPair: "telegram:pair",
  telegramUnpair: "telegram:unpair",
  telegramRemove: "telegram:remove",
  telegramSetEnabled: "telegram:setEnabled",
  telegramSetProject: "telegram:setProject",
  telegramNotify: "telegram:notify",
  telegramStatusEvent: "telegram:statusEvent",
  telegramIncoming: "telegram:incoming",
  chatList: "chat:list",
  chatCreate: "chat:create",
  chatMessages: "chat:messages",
  chatSend: "chat:send",
  chatCancel: "chat:cancel",
  chatIntegrate: "chat:integrate",
  chatDiscard: "chat:discard",
  chatReveal: "chat:reveal",
  chatNote: "chat:note",
  chatNotes: "chat:notes",
  chatChanges: "chat:changes",
  chatUndo: "chat:undo",
  chatPullRequest: "chat:pullRequest",
  chatPrStatus: "chat:prStatus",
  chatPrFeedback: "chat:prFeedback",
  chatPrPush: "chat:prPush",
  consoleList: "console:list",
  consoleAppCommand: "console:appCommand",
  consoleStartApp: "console:startApp",
  consoleRun: "console:run",
  consoleStop: "console:stop",
  consoleOpenUrl: "console:openUrl",
  consoleOpenEditor: "console:openEditor",
  consoleOutput: "console:output",
  consoleExit: "console:exit",
  chatReceipt: "chat:receipt",
  chatEvent: "chat:event",
  runStart: "run:start",
  runResume: "run:resume",
  historyList: "history:list",
  historyEvents: "history:events",
  workspaceIntegrate: "workspace:integrate",
  reviewRuns: "review:runs",
  reviewBranches: "review:branches",
  reviewOpen: "review:open",
  reviewReject: "review:reject",
  reviewFix: "review:fix",
  reviewPullRequests: "review:pullRequests",
  reviewAgent: "review:agent",
  reviewSubmit: "review:submit",
  mergePreview: "merge:preview",
  mergeStart: "merge:start",
  mergeState: "merge:state",
  mergeResolve: "merge:resolve",
  mergeAgent: "merge:agent",
  mergeFinish: "merge:finish",
  mergeAbort: "merge:abort",
  mergeUndo: "merge:undo",
  githubAvailable: "github:available",
  notchState: "notch:state",
  notchGate: "notch:gate",
  notchPermission: "notch:permission",
  notchMediaControl: "notch:mediaControl",
  notchMedia: "notch:media",
  notchAction: "notch:action",
  notchShape: "notch:shape",
  notchTop: "notch:top",
  notchLook: "notch:look",
  notchPointer: "notch:pointer",
  notchPlans: "notch:plans",
  notchSpend: "notch:spend",
  notchAuth: "notch:auth",
  askResolved: "run:askResolved",
  uiNavigate: "ui:navigate",
  claudeAuthState: "claudeAuth:state",
  claudeAuthLogin: "claudeAuth:login",
  claudeAuthCode: "claudeAuth:code",
  claudeAuthCancel: "claudeAuth:cancel",
  claudeAuthOpen: "claudeAuth:open",
  claudeAuthUrl: "claudeAuth:url",
  githubSetupState: "githubSetup:state",
  githubSetupInstall: "githubSetup:install",
  githubSetupLogin: "githubSetup:login",
  githubSetupCancel: "githubSetup:cancel",
  githubSetupOpen: "githubSetup:open",
  githubSetupLog: "githubSetup:log",
  githubSetupCode: "githubSetup:code",
  githubPullRequest: "github:pullRequest",
  workspaceDiscard: "workspace:discard",
  workspaceReveal: "workspace:reveal",
  runCancel: "run:cancel",
  runActive: "run:active",
  runGraph: "run:graph",
  runActiveChanged: "run:activeChanged",
  runEvent: "run:event",
  runGate: "run:gate",
  runPermission: "run:permission",
  permissionRespond: "permission:respond",
  gateRespond: "gate:respond",
} as const;
