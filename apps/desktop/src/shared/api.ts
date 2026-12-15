import type { FuzzProgress, TrafficDetail, TrafficRequest, TrafficResponse, TrafficState } from "./traffic";
import type { Lesson, LessonInput } from "./lessons";
import type { ImproveAgentInput, ImprovedAgent } from "./instructions";
import type { PrStatus } from "./prCycle";
export type { PrStatus, PrCheck } from "./prCycle";
export type { Lesson, LessonInput } from "./lessons";
import type { McpServerInput, McpServerPublic, McpToolInfo } from "./mcp";
import type { AppScanResult, CodeScanResult, SecurityLog } from "./security";
import type { SecMode, SecTest } from "./secAgent";



export type { McpServerInput, McpServerPublic, McpToolInfo } from "./mcp";
import type { AgentQuestion, ConflictFile, FailureReason, FileRef, GateDecision, NodeChanges, GateRequest, RunEvent, RunStatus, TokenUsage } from "@malha/engine/types";
import type { ReviewCommentState, ReviewInfo, ReviewTarget } from "./review";
export type { ReviewComment, ReviewCommentState, ReviewInfo, ReviewSeverity, ReviewTarget } from "./review";
export type { ConflictFile, MergeSegment } from "@malha/engine/types";
import type { AgentProfile, TurnStep } from "@malha/conversation";

// Contrato da ponte entre o renderer e o processo principal (exposta pelo preload
// como `window.malha`). O renderer não tem acesso a Node: tudo passa por aqui.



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
  /** Quem está no time da Conversa e quem fala com você. Sem isto, o padrão: a IA direto e os agentes do projeto. */
  team?: ProjectTeam;
  /** O que a Conversa confere depois de cada pedido que mudou arquivos (roda os scripts do projeto). */
  checks?: ReceiptCheckKind[];
  /** As Ações que quem conversa com você pode usar neste projeto (ids das Ações instaladas). */
  actions?: string[];
  /** Os conectores do Malha (navegador, e-mail) que quem conversa com você pode usar neste projeto. */
  connectors?: ConnectorId[];
  /** Como o time trabalha: distribuir ou fazer sozinho, perguntar ou Automático, conferir sozinho depois de mudar. */
  work?: ProjectWork;
}

/** Como o time de um projeto trabalha. Sem um campo, o padrão dele. */
export interface ProjectWork {
  /** "distribute" (padrão quando há outros no time): quem conversa com você divide e chama; "solo": faz sozinho. */
  mode?: "distribute" | "solo";
  /** "ask" (padrão): pergunta antes de comandos; "auto": não pergunta (push, PR e o que é fora da pasta continuam perguntando). */
  permission?: "ask" | "auto";
  /** Depois de mudar o código, analisa o que mudou no SonarQube antes de responder. */
  sonar?: boolean;
  /** Depois de mudar o código, faz a conferência rápida do ZAP (sem ataques) no app rodando. */
  zap?: boolean;
  /** "Quando chamar" cada um do time (a chave do membro → o texto). Sem texto, vale o propósito dele. */
  when?: Record<string, string>;
  /**
   * Passagens: quem foi chamado pode passar parte do trabalho para outro do time (a chave do membro → para quem).
   * Ausente = ninguém passa (só quem conversa com você chama). `max`: quantas passagens por pedido (padrão 4).
   */
  handoffs?: { pass: Record<string, string[]>; max?: number };
}

const WHEN_MAX = 300;
export const HANDOFFS_DEFAULT = 4;

/** O jeito de trabalhar validado, só com o que foge do padrão, ou um erro. */
export function checkWork(input: unknown): ProjectWork {
  const w = input as Partial<Record<keyof ProjectWork, unknown>> | null;
  if (!w || typeof w !== "object" || Array.isArray(w)) throw new Error("configuração do time inválida");
  const out: ProjectWork = {};
  if (w.mode !== undefined) {
    if (w.mode !== "distribute" && w.mode !== "solo") throw new Error("modo do time inválido");
    if (w.mode === "solo") out.mode = "solo";
  }
  if (w.permission !== undefined) {
    if (w.permission !== "ask" && w.permission !== "auto") throw new Error("permissão inválida");
    if (w.permission === "auto") out.permission = "auto";
  }
  for (const k of ["sonar", "zap"] as const) {
    if (w[k] === undefined) continue;
    if (typeof w[k] !== "boolean") throw new Error("conferência inválida");
    if (w[k]) out[k] = true;
  }
  if (w.when !== undefined) {
    if (!w.when || typeof w.when !== "object" || Array.isArray(w.when)) throw new Error("“quando chamar” inválido");
    const when: Record<string, string> = {};
    for (const [k, v] of Object.entries(w.when as Record<string, unknown>)) {
      if (!TEAM_KEY.test(k) || typeof v !== "string") throw new Error("“quando chamar” inválido");
      const text = v.replace(/\s+/g, " ").trim().slice(0, WHEN_MAX);
      if (text) when[k] = text;
    }
    if (Object.keys(when).length) out.when = when;
  }
  if (w.handoffs !== undefined) {
    const h = w.handoffs as { pass?: unknown; max?: unknown } | null;
    if (!h || typeof h !== "object" || !h.pass || typeof h.pass !== "object" || Array.isArray(h.pass)) throw new Error("passagens inválidas");
    const pass: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(h.pass as Record<string, unknown>)) {
      if (!TEAM_KEY.test(k) || !Array.isArray(v) || !v.every((x) => typeof x === "string" && TEAM_KEY.test(x))) throw new Error("passagens inválidas");
      const to = [...new Set(v as string[])].filter((x) => x !== k).slice(0, 20);
      if (to.length) pass[k] = to;
    }
    if (h.max !== undefined && (typeof h.max !== "number" || !Number.isInteger(h.max) || h.max < 1 || h.max > 20)) throw new Error("número de passagens inválido (1 a 20)");
    if (Object.keys(pass).length) out.handoffs = { pass, ...(typeof h.max === "number" && h.max !== HANDOFFS_DEFAULT ? { max: h.max } : {}) };
  }
  return out;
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
 * O time de um projeto. Cada membro é a IA direto ("dev") ou um agente salvo ("agent:<id>"); "org" e "rev" de times
 * antigos são ignorados.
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
  source: "claude-code" | "api" | "fallback";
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

// ── Tarefas agendadas ──

/** Quando roda: num horário, quando abre um PR no GitHub ou quando a main do projeto muda. */
export type ScheduleWhen =
  | { kind: "time"; repeat: "daily" | "weekdays" | "weekly"; time: string; weekday?: number }
  | { kind: "pr" }
  | { kind: "main" };

/** Uma etapa: quem do time faz (a chave do membro) e o que fazer. */
export interface ScheduleStep {
  member: string;
  text: string;
}

export interface ScheduledTask {
  id: string;
  name: string;
  projectId: string;
  enabled: boolean;
  when: ScheduleWhen;
  steps: ScheduleStep[];
  /** A última etapa: o que a pessoa aprova antes (ex.: "abrir o PR"). Vazio = sem aprovação. */
  approval: string;
  /** O pipeline montado na tela (as etapas com os agentes do time), validado no main a cada execução. */
  graph: unknown;
  createdAt: string;
  lastRun: { runId: string; at: string; status: "running" | "waiting" | "completed" | "failed" | "cancelled"; why?: string } | null;
}

export type ScheduledInput = Omit<ScheduledTask, "id" | "createdAt" | "lastRun"> & { id?: string };

/** Um agente fez perguntas de múltipla escolha e espera a resposta (ou que a pessoa pule). */
export interface QuestionPrompt {
  runId: string;
  requestId: string;
  nodeId: string;
  questions: AgentQuestion[];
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

/**
 * claude-code: o Claude Code instalado neste computador, com o login de quem usa; codex: o Codex instalado, idem;
 * api: a API key da Anthropic. O Malha nunca guarda nem vê o login dos programas instalados.
 */
export type Provider = "api" | "claude-code" | "codex";

/** Onde estão o Claude Code e o Codex neste computador (null: não achei). */
export interface InstalledClis {
  claude: string | null;
  codex: string | null;
}

/** Se o plano acabar: "auto" troca sozinho, "ask" pergunta antes, "stop" para e avisa. */
export type FallbackMode = "auto" | "ask" | "stop";

export interface FallbackSettings {
  mode: FallbackMode;
  /** A ordem de quem assume. A API key sempre pergunta antes (cobra por uso). */
  order: Provider[];
  /** Voltar à fonte de antes quando o limite liberar (no próximo pedido). */
  backToFirst: boolean;
  /** Trocar também quando a fonte estiver sobrecarregada ou fora do ar. */
  onOutage: boolean;
}

/** Uma troca em vigor: os próximos pedidos começam em `to` até `until` (ou até voltar à mão). */
export interface FallbackState {
  from: Provider;
  to: Provider;
  reason: "limit" | "outage";
  until: string | null;
  at: string;
}

export interface PublicSettings {
  provider: Provider;
  /** O que fazer quando o plano da fonte de IA acaba. */
  fallback: FallbackSettings;
  /** As fontes de IA que dá para escolher. */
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
  /** O ZAP da aba Segurança: tempos, alertas e o que cada projeto tem de próprio. */
  zap: ZapSettings;
  /** O entalhe no alto da tela (e o Malha fica na bandeja ao fechar a janela). */
  notch: boolean;
  /** Fechar a janela deixa o Malha na bandeja: os pedidos continuam e uma notificação avisa quando alguém precisa de você. */
  background: boolean;
  /** A aparência do app: a de sempre ou a de terminal (ASCII). */
  look: Look;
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
  /** Padrões a mais para deixar fora da análise (além de node_modules, dist, build, coverage…). */
  exclusions: string[];
}

/** Um alerta do ZAP que a pessoa marcou como "não é problema aqui" num projeto. */
export interface ZapIgnored {
  /** O id do achado (zap:plugin:alerta). */
  id: string;
  title: string;
  at: string;
}

export interface ZapProjectSettings {
  /** "terminal": o endereço do app que subiu no Terminal da sessão; "fixed": sempre `url`. */
  urlMode: "terminal" | "fixed";
  url: string;
  /** Caminhos fora da varredura ativa (ex.: /logout, /api/pagamentos/**). */
  neverAttack: string[];
  ignored: ZapIgnored[];
  /** O login das páginas fechadas: o nome do cabeçalho e o fim do valor. O valor fica cifrado e nunca volta. */
  auth: { header: string; hint: string } | null;
  /** Páginas feitas em JavaScript: "auto" liga se o projeto usa React, Vue… */
  js: "auto" | "on" | "off";
  /** A API: "file" é o arquivo achado na pasta; "url" é um caminho do app (`apiUrl`). */
  apiMode: "file" | "url" | "off";
  apiUrl: string;
  /** Como o ZAP entra: usuário e senha (pela página de login) ou um cabeçalho. */
  loginMode: "none" | "form" | "header";
  loginUrl: string;
  /** Uma página que só quem entrou vê (confere o login). */
  checkUrl: string;
  username: string;
  /** A senha fica cifrada e nunca volta. */
  hasPassword: boolean;
  /** O segundo usuário de teste (Usuário B), para o agente de segurança testar se um vê o dado do outro. */
  usernameB: string;
  hasPasswordB: boolean;
  /** O teste do agente de segurança que o botão "Testar agora" roda. */
  agentMode: "light" | "full";
}

export interface ZapSettings {
  /** Tempo máximo de cada conferência, em minutos. */
  passiveMinutes: number;
  activeMinutes: number;
  /** Mostrar os alertas de risco "Info" (desligado: ficam fora da lista e do que vai para os agentes). */
  showInfo: boolean;
  /** Rápida (uns 2 min) ou completa (até 15 min). */
  depth: "quick" | "complete";
  /** Por id de projeto; projeto sem nada próprio não aparece. */
  projects: Record<string, ZapProjectSettings>;
}

export interface ZapProjectPatch {
  urlMode?: "terminal" | "fixed";
  url?: string;
  neverAttack?: string[];
  /** Marca um alerta como "não é problema aqui". */
  ignore?: { id: string; title: string };
  /** Volta a mostrar um alerta ignorado. */
  unignore?: string;
  js?: "auto" | "on" | "off";
  apiMode?: "file" | "url" | "off";
  apiUrl?: string;
  loginMode?: "none" | "form" | "header";
  loginUrl?: string;
  checkUrl?: string;
  username?: string;
  usernameB?: string;
  agentMode?: "light" | "full";
}

/** O que o Malha achou na pasta do projeto para o ZAP. */
export interface ZapDetected {
  /** Ex.: "Vite + React", ou null. */
  js: string | null;
  /** Ex.: "docs/openapi.yaml", ou null. */
  apiFile: string | null;
}

/** O Docker e as imagens do agente de segurança. */
export interface SecToolsState {
  docker: "missing" | "stopped" | "running";
  zap: { created: string; sizeBytes: number } | null;
  tools: { created: string; sizeBytes: number } | null;
}

/** O andamento da preparação: a etapa (o ZAP ou as outras ferramentas), a última linha do Docker, ou o fim. */
export interface SecPrepEvent {
  step?: "zap" | "tools";
  state?: "run" | "ok";
  line?: string;
  done?: true;
}

/** Um projeto no SonarQube, para a lista "Últimas análises". */
export interface SonarProjectRow {
  key: string;
  name: string;
  /** "OK", "ERROR" ou "NONE". */
  gate: string;
  issues: number | null;
  analyzedAt: string | null;
  url: string;
}

/** A imagem do ZAP no Docker deste computador. */
export interface ZapImageState {
  docker: "missing" | "stopped" | "running";
  image: { created: string; sizeBytes: number } | null;
}

export type KeyCheckResult = { ok: true } | { ok: false; reason: string };

/** O Docker deste computador, para o assistente do SonarQube. */
export interface SonarDockerState {
  installed: boolean;
  running: boolean;
  canOpenDesktop: boolean;
  container: { name: string; state: "running" | "stopped"; status?: string } | null;
  image: boolean;
}

/** `branches`: se o servidor aceita análise de branches (veja SonarBranchSupport no engine). */
export type SonarCheckResult = { ok: true; version: string; edition: string; branches?: "native" | "plugin" | "none" | "unknown" } | { ok: false; reason: string };



export interface SettingsPatch {
  provider?: Provider;
  fallback?: Partial<FallbackSettings>;
  model?: string;
  notch?: boolean;
  background?: boolean;
  look?: Look;
  sonarUrl?: string;
  sonarBranches?: boolean;
  sonarQueue?: boolean;
  sonarExclusions?: string[];
  zapPassiveMinutes?: number;
  zapActiveMinutes?: number;
  zapShowInfo?: boolean;
  zapDepth?: "quick" | "complete";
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
  /** Sessão de revisão: o PR ou a branch revisada (não se junta nem vira PR). */
  review?: ReviewTarget | null;
}

/** O editor da aba Editor (VS Code de código aberto rodando neste computador). */
export interface EditorState {
  version: string;
  /** Tamanho do download. */
  sizeBytes: number;
  installed: boolean;
  /** Baixando agora. */
  downloading: { received: number; total: number } | null;
  running: boolean;
  error: string | null;
}

/** Um pacote de extensões que o Malha sugere pelo que achou na pasta. */
export interface EditorPack {
  id: "dotnet" | "js" | "python";
  name: string;
  /** Por que foi sugerido ("achei Loja.sln"). */
  reason: string;
  extensions: Array<{ id: string; name: string; installed: boolean }>;
}

/** Os conflitos de juntar uma sessão, resolvidos numa cópia temporária (a sua branch só muda no fim). */
export interface ConversationMerge {
  /** A branch que recebe (a sua). */
  target: string;
  /** A branch da sessão. */
  source: string;
  files: ConflictFile[];
}

/** Concluir a resolução: com conferências que falharam, nada é gravado (dá para concluir mesmo assim). */
export interface MergeFinishResult {
  ok: boolean;
  message: string;
  checks?: ReceiptCheck[];
}

/** O que dá para revisar no projeto. */
export interface ReviewTargets {
  prs: ReviewTarget[];
  branches: ReviewTarget[];
  /** Por que não vieram os PRs (GitHub CLI ausente, sem login…). */
  prError?: string;
}

/** O que um agente está escrevendo agora: o texto até aqui (`text`) ou só o aviso de que está pensando (`thinking`). */
export interface RunDraft {
  runId: string;
  nodeId: string;
  visit: number;
  kind: "text" | "thinking";
  text: string;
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

/** Tudo o que a sessão mudou (com worktree: desde a base da branch; na pasta: desde o primeiro pedido) e o git dela. */
/** Um arquivo da sessão no modo Código: como era antes dela e como está agora (null: novo / apagado). */
export interface SessionFile {
  path: string;
  before: string | null;
  now: string | null;
  binary: boolean;
  tooBig: boolean;
}

export interface SessionChanges {
  changes: NodeChanges | null;
  /** A branch da sessão (null: trabalha direto na pasta, sem commit/push/PR pelo Malha). */
  branch: string | null;
  /** Arquivos mudados e ainda sem commit. */
  uncommitted: number;
  /** Commits da branch desde a base. */
  commits: number;
  /** Commits ainda não enviados ao GitHub (null: a branch nunca foi enviada). */
  unpushed: number | null;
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

/** O modo Conversa: conversas sem projeto, com uma IA que só escreve (a pasta é uma do Malha, sem nada dentro). */
export const TALK_GRAPH_ID = "conversa";

/** O id do pipeline do time de um projeto (a Conversa). */
export const squadGraphId = (projectId: string) => `time-${projectId}`;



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
/** A sessão que uma notificação abre: o pipeline do projeto (o time) e a conversa. */
/** Um elemento escolhido no modo design: o texto para a Conversa (já cercado) e o print dele. */
export interface PickedElement {
  selector: string;
  text: string;
  image: FileRef | null;
}

/** Os agentes de linha de comando que dá para abrir num terminal. */
export type CliAgentId = "claude" | "codex" | "gemini" | "aider";

export interface CliAgentInfo {
  id: CliAgentId;
  name: string;
  /** Instalado (achado no PATH). */
  found: boolean;
}

/** Um terminal aberto: o shell ou um agente de linha de comando. */
export interface PtyInfo {
  id: string;
  projectId: string;
  title: string;
  agent: CliAgentId | null;
  cwd: string;
  /** A branch da cópia própria do agente (null: direto na pasta do projeto). */
  branch: string | null;
  running: boolean;
  exitCode: number | null;
  /** Saída recente: trabalhando. Parado há uns segundos: talvez esperando você. */
  busy: boolean;
  startedAt: string;
}

export interface PtyCreateArgs {
  projectId: string;
  agent: CliAgentId | null;
  /** O agente numa cópia própria (worktree), sem mexer na sua pasta. */
  worktree: boolean;
  cols: number;
  rows: number;
}

export type PtyIntegrateResult = { ok: true; into: string } | { ok: false; message: string };

export interface OpenSessionTarget {
  graphId: string;
  conversationId: string;
}

export type NotchAction = "open" | "newSession" | "agents" | "settings" | "login" | "hide";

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
  kind: "gate" | "permission" | "question";
  /** O nó (aprovação) ou o requestId (permissão e pergunta). */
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




/** Um resultado da busca no skills.sh. */
export interface SkillSearchHit {
  source: string;
  slug: string;
  name: string;
  installs: number;
}

/** O que uma auditoria do skills.sh disse. `risk` null: sem resposta. */
export interface SkillAudit {
  provider: string;
  risk: string | null;
  flagged: boolean;
}

export interface SkillFileInfo {
  path: string;
  size: number;
  /** Roda alguma coisa (script, executável): aparece marcado antes de instalar. */
  script: boolean;
}

export interface SkillPreview {
  source: string;
  slug: string;
  name: string;
  description: string;
  hash: string;
  skillMd: string;
  files: SkillFileInfo[];
  audits: SkillAudit[];
}

export interface InstalledSkill {
  id: string;
  name: string;
  source: string;
  slug: string;
  description: string;
  hash: string;
  installedAt: string;
  files: SkillFileInfo[];
  usedBy: string[];
}

export interface MalhaApi {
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
    /** O que o ZAP usa num projeto (endereço, nunca atacar, alertas ignorados). */
    zapProject(projectId: string, patch: ZapProjectPatch): Promise<PublicSettings>;
    /** O login das páginas fechadas de um projeto, guardado cifrado. */
    setZapAuth(projectId: string, header: string, value: string): Promise<PublicSettings>;
    clearZapAuth(projectId: string): Promise<PublicSettings>;
    /** A senha da conta de teste para o ZAP entrar no app (fica cifrada). */
    /** A senha do Usuário A (o login do ZAP) ou do Usuário B. */
    setZapPassword(projectId: string, password: string, user?: "A" | "B"): Promise<PublicSettings>;
    clearZapPassword(projectId: string, user?: "A" | "B"): Promise<PublicSettings>;
    /** Procura o Claude Code e o Codex instalados neste computador. */
    installed(): Promise<InstalledClis>;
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
  /** Ferramentas externas (servidores MCP): cadastro do app; cada agente liga as que usa. */
  mcp: {
    list(): Promise<McpServerPublic[]>;
    save(input: McpServerInput): Promise<McpServerPublic>;
    /** Apaga do cadastro e tira dos agentes que usavam. */
    remove(id: string): Promise<void>;
    /** Liga a ferramenta e lista o que ela oferece (sem gastar nada). */
    test(id: string): Promise<McpToolInfo[]>;
  };
  /** Skills do skills.sh: guardadas numa pasta do Malha (fora do repositório); cada uma vale para os agentes ligados. */
  skills: {
    list(): Promise<InstalledSkill[]>;
    search(query: string): Promise<SkillSearchHit[]>;
    /** O que viria ao instalar (arquivos, SKILL.md, auditorias). Não grava nada. */
    preview(source: string, slug: string): Promise<SkillPreview>;
    /** Instala só se for a mesma que a pessoa viu (`hash`). */
    install(source: string, slug: string, hash: string, usedBy: string[]): Promise<InstalledSkill>;
    remove(id: string): Promise<void>;
    /** Quem usa: `"time"` (o time do Malha) e ids de agentes salvos. */
    setUsedBy(id: string, usedBy: string[]): Promise<InstalledSkill>;
  };
  /** Aba Segurança: SonarQube no código e ZAP (no Docker) no app rodando neste computador. */
  security: {
    /** O que o SonarQube aponta de segurança; `analyze`: analisa de novo antes. */
    code(projectId: string, conversationId: string | null, analyze: boolean): Promise<CodeScanResult>;
    /** O ZAP no endereço (só localhost). `active`: varredura ativa (manda ataques de verdade ao app). */
    app(projectId: string, url: string, active: boolean): Promise<AppScanResult>;
    cancel(projectId: string): Promise<void>;
    onLog(cb: (e: SecurityLog) => void): () => void;
    /** As últimas análises de cada projeto no SonarQube configurado. */
    sonarProjects(): Promise<SonarProjectRow[]>;
    /** A imagem do ZAP no Docker. */
    zapImage(): Promise<ZapImageState>;
    /** Baixa a versão nova da imagem (o andamento chega por `onLog`, com projectId "zap-image"). */
    zapImagePull(): Promise<ZapImageState>;
    zapImageRemove(): Promise<ZapImageState>;
    /** O que o projeto tem (páginas em JavaScript, descrição da API). */
    zapDetect(projectId: string): Promise<ZapDetected>;
    /** Confere se o ZAP consegue entrar no app com a conta de teste (no Docker; uns 30 s). */
    zapTestLogin(projectId: string, url: string): Promise<{ ok: boolean; detail: string }>;
  };
  /** O agente de segurança: ferramentas abertas num container, item por item do OWASP Top 10. */
  secAgent: {
    /** O Docker e as duas imagens (o ZAP e as outras ferramentas). */
    tools(): Promise<SecToolsState>;
    /** Baixa o ZAP (se faltar) e monta as outras ferramentas; `force`: de novo, com as versões novas. */
    prepare(force?: boolean): Promise<SecToolsState>;
    cancelPrepare(): Promise<void>;
    remove(): Promise<SecToolsState>;
    list(projectId: string): Promise<SecTest[]>;
    start(projectId: string, conversationId: string | null, url: string, mode: SecMode): Promise<SecTest>;
    cancel(projectId: string): Promise<void>;
    answer(projectId: string, askId: string, ok: boolean): Promise<boolean>;
    recheck(projectId: string, testId: string, findingId: string): Promise<SecTest>;
    /** Confere o login de um usuário de teste (o Malha entra pela página de login numa janela escondida). */
    testLogin(projectId: string, url: string, user: "A" | "B"): Promise<{ ok: boolean; detail: string }>;
    /** Salva o relatório em Markdown (pergunta onde). O caminho, ou null se a pessoa desistiu. */
    exportReport(projectId: string, testId: string): Promise<string | null>;
    onUpdate(cb: (t: SecTest) => void): () => void;
    onPrep(cb: (e: SecPrepEvent) => void): () => void;
  };
  /** A aba Tráfego: o que o Navegador da sessão pediu ao app (só localhost). Segredos chegam como ••••. */
  traffic: {
    state(): Promise<TrafficState>;
    record(on: boolean): Promise<TrafficState>;
    clear(): Promise<TrafficState>;
    detail(id: string): Promise<TrafficDetail>;
    /** Manda o pedido (com •••• no lugar dos segredos do pedido gravado `fromId`). Respeita o "Nunca atacar" do projeto. */
    send(projectId: string, fromId: string, req: TrafficRequest): Promise<TrafficResponse>;
    /** Começa um Fuzz; o andamento chega por `onFuzz`. */
    fuzz(projectId: string, fromId: string, req: TrafficRequest, payloads: string[]): Promise<string>;
    stopFuzz(runId: string): Promise<void>;
    onState(cb: (s: TrafficState) => void): () => void;
    onFuzz(cb: (p: FuzzProgress) => void): () => void;
  };
  /** Lições por agente: o que você corrigiu vira regra para as próximas vezes. */
  /** A aba Editor: o VS Code de código aberto (VSCodium) com extensões do Open VSX. */
  editor: {
    state(): Promise<EditorState>;
    /** Baixa e confere o editor (só na primeira vez). */
    install(): Promise<EditorState>;
    cancelInstall(): Promise<void>;
    /** Abre a pasta da sessão (ou do projeto) no editor. */
    open(projectId: string, conversationId: string | null): Promise<void>;
    /** Onde o editor aparece na janela; null esconde. */
    place(bounds: BrowserBounds | null): Promise<void>;
    packs(projectId: string, conversationId: string | null): Promise<EditorPack[]>;
    installPack(projectId: string, conversationId: string | null, packId: EditorPack["id"]): Promise<EditorPack[]>;
    /** Há um VS Code instalado neste computador? */
    hasInstalled(): Promise<boolean>;
    openInstalled(projectId: string, conversationId: string | null): Promise<void>;
    onState(cb: (s: EditorState) => void): () => void;
  };
  /** Conflitos ao juntar uma sessão: você resolve numa cópia temporária. */
  conflicts: {
    start(conversationId: string): Promise<ConversationMerge>;
    get(conversationId: string): Promise<ConversationMerge | null>;
    /** Resolve um arquivo com o conteúdo final, ou ficando com um lado inteiro (ours = a sua branch). */
    resolve(conversationId: string, path: string, choice: { content: string } | { take: "ours" | "theirs" }): Promise<ConversationMerge>;
    /** Confere (tipos e testes) e grava na sua branch. `force`: grava mesmo com conferência falhando. */
    finish(conversationId: string, force: boolean): Promise<MergeFinishResult>;
    abort(conversationId: string): Promise<void>;
  };
  /** Revisar um PR do GitHub ou uma branch com o Revisor. */
  review: {
    targets(projectId: string): Promise<ReviewTargets>;
    /** Cria a sessão de revisão (uma cópia na ponta do PR ou da branch). */
    start(projectId: string, graphId: string, target: ReviewTarget, runTests: boolean): Promise<{ conversation: ConversationSummary; baseCommit: string; request: string }>;
    get(conversationId: string): Promise<ReviewInfo | null>;
    mark(conversationId: string, commentId: string, state: ReviewCommentState): Promise<ReviewInfo>;
    /** Manda os comentários aceitos para o PR no GitHub (como comentário, sem aprovar nem reprovar). */
    publish(conversationId: string): Promise<{ url: string; inline: number; outside: number }>;
  };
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
    setConnectors(id: string, connectors: ConnectorId[]): Promise<Project>;
    setWork(id: string, work: ProjectWork): Promise<Project>;
  };
  /** Modelos que a fonte de IA configurada oferece. Fica em cache; `refresh` consulta de novo. */
  models: {
    list(refresh?: boolean): Promise<ModelList>;
  };
  pickDirectory(): Promise<string | null>;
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
    /** Liga, para ou reinicia o container do SonarQube. */
    container(action: "start" | "stop" | "restart"): Promise<SonarDockerState>;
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
    /** Salva um diagrama da resposta como SVG, onde a pessoa escolher. false se ela cancelar. */
    saveSvg(name: string, svg: string): Promise<boolean>;
    reveal(path: string): Promise<void>;
  };
  history: {
    list(): Promise<RunSummary[]>;
    events(runId: string): Promise<RunEvent[]>;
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
  /** Tarefas agendadas: rodam numa cópia do projeto, no horário ou quando algo acontece. */
  scheduled: {
    list(): Promise<ScheduledTask[]>;
    save(input: ScheduledInput): Promise<ScheduledTask>;
    remove(id: string): Promise<void>;
    /** Roda agora (fora do horário). Devolve a execução. */
    runNow(id: string): Promise<{ runId: string }>;
    onChanged(cb: (list: ScheduledTask[]) => void): () => void;
  };
  /** A janela do Malha recebe os atalhos do entalhe. */
  ui: {
    onNavigate(cb: (action: NotchAction) => void): () => void;
    /** Abrir uma sessão (clique numa notificação da bandeja). */
    onOpenSession(cb: (target: OpenSessionTarget) => void): () => void;
    /** Ctrl+K apertado dentro do navegador embutido (a página dele fica com o teclado). */
    onPalette(cb: () => void): () => void;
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
  /** Agentes prontos para conversar, cada um com a sua IA, modelo e pasta. */
  agents: {
    list(): Promise<AgentProfile[]>;
    save(input: AgentInput): Promise<AgentProfile>;
    /** Apaga o perfil e as conversas dele. Recusa se há uma conversa isolada ainda não integrada ou descartada. */
    remove(id: string): Promise<void>;
    /** "Melhorar com IA": um agente que só lê o projeto reescreve as instruções nas quatro partes. */
    improve(input: ImproveAgentInput): Promise<ImprovedAgent>;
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
    /** Tudo o que a sessão mudou até agora e o estado do git dela (commits, envio). */
    sessionChanges(conversationId: string): Promise<SessionChanges | null>;
    /** Grava um commit na branch da sessão com o que está pendente (só sessão com worktree). */
    commit(conversationId: string, message: string): Promise<boolean>;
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
  /** O modo Código: os arquivos da pasta da sessão, cada um como era antes dela e como está, e salvar o que você editou. */
  code: {
    files(conversationId: string): Promise<string[]>;
    file(conversationId: string, path: string): Promise<SessionFile>;
    /** `expected`: o arquivo como você o abriu (se mudou desde então, nada é gravado). */
    save(conversationId: string, path: string, text: string, expected: string | null): Promise<void>;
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
    /** Modo design: espera você clicar num elemento da página. null se cancelou (Esc) ou trocou de página. */
    pick(): Promise<PickedElement | null>;
    pickCancel(): Promise<void>;
    onState(cb: (s: BrowserState) => void): () => void;
  };
  /** Terminais de verdade (pty): o seu shell e os agentes de linha de comando, cada um no seu terminal. */
  pty: {
    /** Os agentes de linha de comando que o Malha sabe abrir e se estão instalados (no PATH). */
    agents(): Promise<CliAgentInfo[]>;
    list(projectId: string): Promise<PtyInfo[]>;
    create(args: PtyCreateArgs): Promise<PtyInfo>;
    /** O fim da saída do terminal (para mostrar de novo ao reabrir a aba). */
    attach(id: string): Promise<string>;
    write(id: string, data: string): Promise<void>;
    resize(id: string, cols: number, rows: number): Promise<void>;
    /** Fecha o terminal (para o que roda nele). Com cópia própria, só para: ele fica até você integrar ou descartar. */
    close(id: string): Promise<void>;
    /** Leva o que o agente fez na cópia dele para o projeto (merge) e apaga a cópia. */
    integrate(id: string): Promise<PtyIntegrateResult>;
    /** Fecha o terminal e joga fora a cópia do agente. */
    discard(id: string): Promise<void>;
    onData(cb: (e: { id: string; data: string }) => void): () => void;
    onState(cb: (p: PtyInfo) => void): () => void;
    onRemoved(cb: (id: string) => void): () => void;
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
    /** A resposta de um agente aparecendo enquanto ele escreve (não fica no histórico). */
    onDraft(cb: (draft: RunDraft) => void): () => void;
    onGate(cb: (req: GateRequest) => void): () => void;
    respondGate(runId: string, nodeId: string, decision: GateDecision): Promise<void>;
    onPermission(cb: (req: PermissionPrompt) => void): () => void;
    respondPermission(runId: string, requestId: string, answer: PermissionAnswer): Promise<void>;
    onQuestion(cb: (req: QuestionPrompt) => void): () => void;
    /** A troca de fonte de IA em vigor (o plano acabou): null = nenhuma. */
    fallback(): Promise<FallbackState | null>;
    /** Volta à fonte de antes agora. */
    resetFallback(): Promise<void>;
    onFallback(cb: (state: FallbackState | null) => void): () => void;
    /** As respostas pelo texto de cada pergunta; null = pular. */
    respondQuestion(runId: string, requestId: string, answers: Record<string, string> | null): Promise<void>;
  };
}

export const IPC = {
  settingsGet: "settings:get",
  settingsUpdate: "settings:update",
  settingsSetApiKey: "settings:setApiKey",
  settingsClearApiKey: "settings:clearApiKey",
  settingsTestApiKey: "settings:testApiKey",
  settingsSetSonarToken: "settings:setSonarToken",
  settingsClearSonarToken: "settings:clearSonarToken",
  settingsTestSonar: "settings:testSonar",
  settingsZapProject: "settings:zapProject",
  settingsSetZapAuth: "settings:setZapAuth",
  settingsClearZapAuth: "settings:clearZapAuth",
  settingsSetZapPassword: "settings:setZapPassword",
  settingsClearZapPassword: "settings:clearZapPassword",
  settingsInstalled: "settings:installed",
  appInfo: "app:info",
  updateStatus: "update:status",
  updateCheck: "update:check",
  updateInstall: "update:install",
  updateEvent: "update:event",
  projectsList: "projects:list",
  projectsSetConnectors: "projects:setConnectors",
  projectsSetWork: "projects:setWork",
  browserState: "browser:state",
  browserPlace: "browser:place",
  browserOpen: "browser:open",
  browserBack: "browser:back",
  browserForward: "browser:forward",
  browserReload: "browser:reload",
  browserClearData: "browser:clearData",
  browserPick: "browser:pick",
  browserPickCancel: "browser:pickCancel",
  browserStateEvent: "browser:stateEvent",
  mcpList: "mcp:list",
  mcpSave: "mcp:save",
  mcpRemove: "mcp:remove",
  mcpTest: "mcp:test",
  skillsList: "skills:list",
  skillsSearch: "skills:search",
  skillsPreview: "skills:preview",
  skillsInstall: "skills:install",
  skillsRemove: "skills:remove",
  skillsUsedBy: "skills:used-by",
  securityCode: "security:code",
  securityApp: "security:app",
  securityCancel: "security:cancel",
  secAgentTools: "secAgent:tools",
  secAgentPrepare: "secAgent:prepare",
  secAgentCancelPrepare: "secAgent:cancelPrepare",
  secAgentRemove: "secAgent:remove",
  secAgentList: "secAgent:list",
  secAgentStart: "secAgent:start",
  secAgentCancel: "secAgent:cancel",
  secAgentAnswer: "secAgent:answer",
  secAgentRecheck: "secAgent:recheck",
  secAgentTestLogin: "secAgent:testLogin",
  secAgentExport: "secAgent:export",
  secAgentUpdate: "secAgent:update",
  secAgentPrep: "secAgent:prep",
  securityLog: "security:log",
  securitySonarProjects: "security:sonarProjects",
  securityZapImage: "security:zapImage",
  securityZapDetect: "security:zapDetect",
  securityZapTestLogin: "security:zapTestLogin",
  trafficState: "traffic:state",
  trafficRecord: "traffic:record",
  trafficClear: "traffic:clear",
  trafficDetail: "traffic:detail",
  trafficSend: "traffic:send",
  trafficFuzz: "traffic:fuzz",
  trafficFuzzStop: "traffic:fuzzStop",
  trafficEvent: "traffic:event",
  trafficFuzzEvent: "traffic:fuzzEvent",
  securityZapImagePull: "security:zapImagePull",
  securityZapImageRemove: "security:zapImageRemove",
  editorState: "editor:state",
  editorInstall: "editor:install",
  editorCancelInstall: "editor:cancelInstall",
  editorOpen: "editor:open",
  editorPlace: "editor:place",
  editorPacks: "editor:packs",
  editorInstallPack: "editor:installPack",
  editorHasInstalled: "editor:hasInstalled",
  editorOpenInstalled: "editor:openInstalled",
  editorStateEvent: "editor:stateEvent",
  conflictsStart: "conflicts:start",
  conflictsGet: "conflicts:get",
  conflictsResolve: "conflicts:resolve",
  conflictsFinish: "conflicts:finish",
  conflictsAbort: "conflicts:abort",
  reviewTargets: "review:targets",
  reviewStart: "review:start",
  reviewGet: "review:get",
  reviewMark: "review:mark",
  reviewPublish: "review:publish",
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
  sonarSetupDocker: "sonarSetup:docker",
  sonarSetupOpenDocker: "sonarSetup:openDocker",
  sonarSetupStart: "sonarSetup:start",
  sonarSetupStatus: "sonarSetup:status",
  sonarSetupToken: "sonarSetup:token",
  sonarSetupOpen: "sonarSetup:open",
  sonarSetupDocs: "sonarSetup:docs",
  sonarSetupLog: "sonarSetup:log",
  sonarSetupContainer: "sonarSetup:container",
  filesPick: "files:pick",
  filesFromData: "files:data",
  filesFromPaths: "files:paths",
  filesPreview: "files:preview",
  filesOpen: "files:open",
  filesReveal: "files:reveal",
  filesSaveSvg: "files:saveSvg",
  agentsList: "agents:list",
  agentsSave: "agents:save",
  agentsRemove: "agents:remove",
  agentsImprove: "agents:improve",
  usagePlans: "usage:plans",
  usageActivity: "usage:activity",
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
  chatSessionChanges: "chat:sessionChanges",
  chatCommit: "chat:commit",
  consoleList: "console:list",
  consoleAppCommand: "console:appCommand",
  consoleStartApp: "console:startApp",
  consoleRun: "console:run",
  consoleStop: "console:stop",
  consoleOpenUrl: "console:openUrl",
  consoleOpenEditor: "console:openEditor",
  consoleOutput: "console:output",
  consoleExit: "console:exit",
  ptyAgents: "pty:agents",
  ptyList: "pty:list",
  ptyCreate: "pty:create",
  ptyAttach: "pty:attach",
  ptyWrite: "pty:write",
  ptyResize: "pty:resize",
  ptyClose: "pty:close",
  ptyIntegrate: "pty:integrate",
  ptyDiscard: "pty:discard",
  ptyData: "pty:data",
  ptyState: "pty:state",
  ptyRemoved: "pty:removed",
  chatReceipt: "chat:receipt",
  chatEvent: "chat:event",
  runStart: "run:start",
  runResume: "run:resume",
  historyList: "history:list",
  historyEvents: "history:events",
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
  uiOpenSession: "ui:open-session",
  uiPalette: "ui:palette",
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
  runCancel: "run:cancel",
  runActive: "run:active",
  runGraph: "run:graph",
  runActiveChanged: "run:activeChanged",
  runEvent: "run:event",
  runDraft: "run:draft",
  codeFiles: "code:files",
  codeFile: "code:file",
  codeSave: "code:save",
  runGate: "run:gate",
  runPermission: "run:permission",
  permissionRespond: "permission:respond",
  runQuestion: "run:question",
  scheduledList: "scheduled:list",
  scheduledSave: "scheduled:save",
  scheduledRemove: "scheduled:remove",
  scheduledRunNow: "scheduled:runNow",
  scheduledChanged: "scheduled:changed",
  fallbackState: "fallback:state",
  fallbackReset: "fallback:reset",
  fallbackChanged: "fallback:changed",
  questionRespond: "question:respond",
  gateRespond: "gate:respond",
} as const;
