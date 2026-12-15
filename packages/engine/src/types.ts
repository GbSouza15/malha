import type { AgentNode, CheckKind } from "@malha/graph-schema";

// ── Runner ──────────────────────────────────────────────────────────────
// O engine não sabe falar com o Claude: ele pede a um AgentRunner.
// Implementações: claude-cli (dev pessoal), agent-sdk/API key (produto), fake (testes).

/** Um arquivo que entra (anexo da tarefa) ou sai (o agente criou ou citou) de uma etapa. */
export interface FileRef {
  /** Caminho completo. */
  path: string;
  name: string;
  kind: "image" | "file";
  size?: number;
}

export interface AgentRunRequest {
  node: AgentNode;
  prompt: string;
  /** Arquivos e imagens que vieram com a tarefa: o runner dá acesso de leitura a eles (imagens o agente vê). */
  attachments?: FileRef[];
  cwd: string;
  signal?: AbortSignal;
  /** Orçamento restante da run; o runner deve respeitá-lo quando suportar. */
  budgetRemainingUsd?: number;
  /** O runner chama isto a cada passo visível do agente (texto ou uso de ferramenta). */
  onProgress?: (progress: AgentProgress) => void;
  /**
   * O texto do passo atual enquanto o modelo ainda escreve (o rascunho inteiro até agora, não só o pedaço novo), para
   * a tela mostrar a resposta aparecendo. Passageiro: o passo completo chega depois por `onProgress`.
   */
  onDraft?: (draft: AgentDraft) => void;
  /**
   * Pergunta a uma pessoa se o agente pode usar algo que não foi liberado no nó (só nós com
   * `permissionMode: "manual"`). Resolve true = permitir. Sem isto, o que não está liberado é negado.
   */
  askPermission?: (ask: PermissionAsk) => Promise<boolean>;
  /**
   * Faz perguntas de múltipla escolha à pessoa (a ferramenta de perguntas do Claude). Resolve com a resposta de cada
   * pergunta, pelo texto da pergunta; null = a pessoa pulou. Sem isto, o agente não tem como perguntar no meio.
   */
  askQuestions?: (questions: AgentQuestion[]) => Promise<QuestionAnswers | null>;
  /** Blocos que este agente pode chamar (ligações "pode chamar"). O runner os oferece como ferramentas. */
  tools?: AgentTool[];
  /** Memória entre execuções (conversa): guarda a sessão do agente e, se houver, continua a anterior. */
  session?: { resume?: string };
  /** Ferramentas externas (servidores MCP) ligadas a este agente, com o que cada uma precisa para rodar. */
  mcpServers?: McpServer[];
  /**
   * Skills ligadas a este agente: pastas de plugin locais (cada uma com `.claude-plugin/plugin.json` e `skills/`),
   * guardadas pelo app. O runner as carrega e libera a ferramenta Skill; um runner sem suporte ignora.
   */
  plugins?: string[];
  /**
   * Mensagens da pessoa que chegam enquanto o agente trabalha (o líder da conversa). Um runner que sabe receber
   * mensagens no meio do trabalho tira daqui e entrega na mesma sessão; um que não sabe ignora, e o engine entrega
   * quando ele terminar o passo (como um recado comum).
   */
  followUps?: FollowUps;
  /**
   * De onde ler as instruções do repositório (CLAUDE.md / AGENTS.md). Sem isto, da própria `cwd`. Numa revisão de
   * código de outra pessoa a `cwd` é a cópia do PR: as instruções vêm da sua pasta, e não do arquivo que o PR trouxe.
   */
  instructionsFrom?: string;
}

/** As mensagens novas para um agente que está trabalhando. */
export interface FollowUps {
  /** Tira (e devolve) as mensagens que esperam o agente; o engine registra a entrega. */
  take(): string[];
  /** Avisa quando chegar mensagem nova. Devolve a função que cancela o aviso. */
  onArrive(listener: () => void): () => void;
}

/** Um servidor MCP: um programa local (stdio) ou um endereço (HTTP). `name` só tem letras, números, _ e -. */
export type McpServer =
  | { name: string; transport: "stdio"; command: string; args: string[]; env: Record<string, string> }
  | { name: string; transport: "http"; url: string; headers: Record<string, string> };

/** Uma ferramenta que o engine dá ao agente: chama outro bloco com um pedido e devolve o resultado. */
export interface AgentTool {
  /** Só letras, números, _ e - (ex.: "chamar_revisor"). */
  name: string;
  description: string;
  /** Sem `params`, recebe o pedido em texto; com `params`, um JSON com esses campos. Pode devolver uma imagem junto. */
  run(request: string): Promise<string | AgentToolResult>;
  /** Campos próprios no lugar do "pedido" em texto (ex.: uma Ação: texto do post, canal). */
  params?: AgentToolParam[];
}

/** Resposta de ferramenta com imagem (ex.: o print de uma página). */
export interface AgentToolResult {
  text: string;
  image?: { data: string; mimeType: "image/jpeg" | "image/png" };
}

export interface AgentToolParam {
  /** Só letras, números e _ (ex.: "texto"). */
  name: string;
  description: string;
  type: "string" | "number" | "boolean";
  required: boolean;
}

/** O que o agente quer fazer e não estava liberado. */
export interface PermissionAsk {
  /** Nome da ferramenta do Claude Code ("Bash", "Edit", "WebFetch"…). */
  tool: string;
  /** O alvo: o comando, o arquivo ou o link. */
  detail: string;
}

/** Uma pergunta de múltipla escolha de um agente (2 a 4 opções; "outra resposta" a tela sempre oferece). */
export interface AgentQuestion {
  question: string;
  /** Rótulo curto do assunto ("Login", "Banco"). */
  header?: string;
  options: Array<{ label: string; description?: string }>;
  /** Pode escolher mais de uma. */
  multiSelect: boolean;
}

/** As respostas, pelo texto de cada pergunta. Várias escolhas vêm separadas por vírgula. */
export type QuestionAnswers = Record<string, string>;

export interface AgentProgress {
  /** "notice": um aviso do app no meio do trabalho (ex.: a troca de fonte de IA), não uma fala do agente. */
  kind: "text" | "tool" | "notice";
  text: string;
}

/** O que o modelo está escrevendo agora: a resposta (`text`) ou o raciocínio (`thinking`, só o aviso de que pensa). */
export interface AgentDraft {
  kind: "text" | "thinking";
  text: string;
}

/**
 * Tokens de uma etapa. `input` é só a entrada nova (cobrada inteira); `cacheRead` saiu do cache (bem mais barato) e
 * `cacheWrite` foi gravado nele. Somados, são tudo o que o modelo leu.
 */
export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Os modelos que trabalharam, do que mais escreveu para o que menos (quando a ferramenta diz). */
  models?: string[];
}

export interface AgentRunResult {
  /** Saída estruturada (se o nó tem outputSchema) ou `{ text }`. É o que as arestas avaliam. */
  output: unknown;
  text: string;
  costUsd: number;
  /** Tokens gastos, quando a ferramenta informa. */
  usage?: TokenUsage;
  turns?: number;
  /** Sessão do agente, quando o pedido tinha `session` (para continuar no próximo pedido). */
  sessionId?: string;
}

export interface AgentRunner {
  run(req: AgentRunRequest): Promise<AgentRunResult>;
}

// ── Gate (aprovação humana) ─────────────────────────────────────────────

export interface GateRequest {
  runId: string;
  nodeId: string;
  prompt: string;
  /** Saída do nó anterior, para o humano decidir com contexto. */
  context: unknown;
  /** Aprovação do trabalho de um agente (etapa com `approval`): a saída dele é o `context`. */
  agent?: string;
}

export interface GateDecision {
  approved: boolean;
  comment?: string;
  /** Na aprovação de um agente: reprovado, mas devolve a etapa a ele com o `comment` como pedido de ajuste. */
  rework?: boolean;
}

export type GateHandler = (req: GateRequest, signal?: AbortSignal) => Promise<GateDecision>;

// ── Permissão pedida por um agente no meio da execução ──────────────────

export interface PermissionRequest extends PermissionAsk {
  runId: string;
  nodeId: string;
  visit: number;
  /** Ramo de fork em que o agente está; ausente = linha principal. */
  branch?: string;
}

export interface QuestionRequest {
  runId: string;
  nodeId: string;
  visit: number;
  questions: AgentQuestion[];
  branch?: string;
}

/** null = a pessoa pulou as perguntas. */
export type QuestionHandler = (req: QuestionRequest, signal?: AbortSignal) => Promise<QuestionAnswers | null>;

export type PermissionHandler = (req: PermissionRequest, signal?: AbortSignal) => Promise<{ allow: boolean }>;

// ── Eventos ─────────────────────────────────────────────────────────────
// A run inteira é descrita por uma sequência de eventos (event sourcing leve):
// a UI e o store de histórico consomem o mesmo fluxo.

export type RunStatus = "completed" | "failed" | "cancelled";

export type FailureReason =
  | "node_error"
  | "visit_limit"
  | "budget_exceeded"
  | "gate_rejected"
  | "no_edge"
  | "end_failure"
  /** Todos os ramos de um fork falharam e nenhum chegou ao join. */
  | "branch_failed"
  /** Não foi possível preparar o isolamento (worktree) de um ramo. */
  | "isolation_error"
  /** Ramo cujo merge no join teve conflito (só aparece dentro do join, como dado). */
  | "merge_conflict"
  /** A revisão com volta ainda reprovou depois do número máximo de voltas para correção. */
  | "review_rejected";

/** O que um nó mudou nos arquivos da pasta de trabalho (diferença entre duas árvores do git). */
export interface NodeChanges {
  files: Array<{ path: string; additions: number; deletions: number; binary: boolean }>;
  additions: number;
  deletions: number;
  /** Diff unificado; cortado em `MAX_PATCH_CHARS` (veja `truncated`). */
  patch: string;
  truncated: boolean;
}

/** Worktree git criado para uma run: o trabalho dos agentes acontece nele, não na pasta do usuário. */
export interface WorkspaceInfo {
  kind: "worktree";
  /** Raiz do repositório original (onde o trabalho será integrado). */
  repo: string;
  /** Pasta do worktree (é o `cwd` da run). */
  path: string;
  branch: string;
  baseCommit: string;
}

// ── Verificações ───────────────────────────────────────────────────────

/** Números lidos da saída de uma verificação (os que a ferramenta mostrou). */
export interface CheckMetrics {
  passed?: number;
  failed?: number;
  errors?: number;
  warnings?: number;
  vulnerabilities?: number;
  /** Achados de segredos, infraestrutura ou SonarQube. */
  findings?: number;
  /** Desempenho: o número medido (mediana das repetições) e a unidade ("ms" quando é o tempo). */
  value?: number;
  unit?: string;
  /** Teste no ar: status HTTP e tempo de resposta (mediana). */
  status?: number;
  latencyMs?: number;
}

export interface CheckResult {
  /** Identifica a verificação para comparar antes × depois: tipo + comando. */
  key: string;
  kind: CheckKind;
  label: string;
  /** null quando não foi possível descobrir o comando (`skipped` explica). */
  command: string | null;
  skipped?: string;
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  metrics: CheckMetrics;
  /** Linhas relevantes da saída quando falhou (o que o agente precisa corrigir). */
  problems: string[];
  /** Desempenho: como comparar o número medido. */
  bench?: { lowerIsBetter: boolean; tolerancePct: number };
  /** SonarQube: onde ver a análise, quantos problemas ela trouxe e o quality gate (OK, ERROR ou NONE). */
  sonar?: { projectKey: string; url: string; newIssues: number; qualityGate: string };
  /** SonarQube com fila: quanto esperou outra análise terminar antes de começar (fora de `durationMs`). */
  queuedMs?: number;
}

export type Comparison = "better" | "worse" | "same" | "no_baseline";

export type RunEventBody =
  | { type: "run.started"; graphId: string; graphName?: string; task: string; cwd: string; workspace?: WorkspaceInfo; attachments?: FileRef[] }
  /** A run continua de onde parou (mesmo runId e sequência de eventos). */
  | { type: "run.resumed"; fromNode: string }
  | { type: "node.started"; nodeId: string; visit: number }
  /** O que um agente recebeu: o pedido inteiro, como foi para ele (cortado em `MAX_INPUT_CHARS`). */
  | { type: "node.input"; nodeId: string; visit: number; prompt: string; attachments?: FileRef[] }
  | { type: "node.progress"; nodeId: string; visit: number; kind: "text" | "tool" | "notice"; text: string }
  | {
      type: "node.finished";
      nodeId: string;
      visit: number;
      output: unknown;
      costUsd: number;
      /** Tokens desta visita (só etapas de agente, quando a ferramenta informa). */
      usage?: TokenUsage;
      durationMs: number;
      /** Só quando a pasta é um repositório git e o nó alterou arquivos. */
      changes?: NodeChanges;
      /** Arquivos e imagens que o agente entregou (citados na resposta ou imagens que ele criou). */
      files?: FileRef[];
    }
  | { type: "node.failed"; nodeId: string; visit: number; error: string }
  | { type: "gate.requested"; nodeId: string; prompt: string }
  /** A decisão de quem aprovou (para a linha do tempo e a auditoria). `agent`: a aprovação era do trabalho deste agente. */
  | { type: "gate.decided"; nodeId: string; label?: string; approved: boolean; rework?: boolean; comment?: string; agent?: string }
  /** O agente quer usar algo não liberado e a run espera alguém responder. */
  | { type: "permission.requested"; nodeId: string; visit: number; tool: string; detail: string }
  | { type: "permission.resolved"; nodeId: string; visit: number; tool: string; detail: string; allowed: boolean }
  /** O agente fez perguntas de múltipla escolha e a run espera a pessoa responder (ou pular). */
  | { type: "question.requested"; nodeId: string; visit: number; questions: AgentQuestion[] }
  | { type: "question.resolved"; nodeId: string; visit: number; answers: Array<{ question: string; answer: string }>; skipped: boolean }
  | { type: "edge.taken"; edgeId: string; from: string; to: string }
  /** Um recado da pessoa chegou a este agente (entrou no pedido desta visita). */
  | { type: "note.delivered"; nodeId: string; visit: number; text: string }
  /** Um agente (ou o chat) chamou outro bloco por uma ligação "pode chamar"; os eventos do chamado vêm no ramo `callId`. */
  | { type: "call.started"; callId: string; from: string; to: string; request: string }
  | { type: "call.finished"; callId: string; from: string; to: string; ok: boolean; result: string }
  /** Medição do projeto antes de qualquer mudança, para as etapas de verificação compararem. */
  | { type: "baseline.started"; checks: string[] }
  | { type: "baseline.measured"; results: CheckResult[] }
  /** O fork abriu ramos em paralelo; o ramo `branchId` começa em `to` (num worktree próprio se `cwd`/`ref`). */
  | {
      type: "fork.started";
      nodeId: string;
      groupId: string;
      isolated: boolean;
      branches: Array<{ branchId: string; to: string; cwd?: string; ref?: string }>;
    }
  /** Ramo terminou sem chegar ao join (nó de fim ou sem saída). */
  | { type: "branch.ended"; groupId: string; branchId: string }
  /** Ramo falhou; os irmãos seguem. A falha chega ao join como dado. */
  | { type: "branch.failed"; groupId: string; branchId: string; reason: FailureReason; message: string }
  | { type: "join.arrived"; nodeId: string; groupId: string; branchId: string; from?: string }
  /** Todos os ramos do grupo se resolveram: o join vai executar (mescla os worktrees, se houver). */
  | { type: "join.released"; nodeId: string; groupId: string }
  /** O trabalho do worktree da run foi mesclado na branch do repositório original. */
  | { type: "workspace.integrated"; branch: string; into: string; commit?: string }
  /** O worktree da run foi descartado (pasta e branch removidas). */
  | { type: "workspace.discarded"; branch: string }
  | { type: "run.finished"; status: RunStatus; reason?: FailureReason; message?: string; costUsd: number };

/** `branch` identifica o ramo em que o evento ocorreu; ausente = linha principal. */
export type RunEvent = RunEventBody & { runId: string; seq: number; ts: string; branch?: string };

export interface EventSink {
  emit(event: RunEvent): void | Promise<void>;
}

// ── Workspace (arquivos alterados por nó) ───────────────────────────────

/** Tira "fotos" da pasta de trabalho para calcular o que cada nó mudou. */
export interface WorkspaceTracker {
  /** Identificador do estado atual dos arquivos, ou null se não há como rastrear (não é repositório git). */
  snapshot(): Promise<string | null>;
  /** Mudanças entre dois snapshots; null se iguais. */
  diff(before: string, after: string): Promise<NodeChanges | null>;
}

// ── Isolamento (worktrees) ──────────────────────────────────────────────

export interface BranchWorkspace {
  cwd: string;
  /** Nome da branch git do ramo. */
  ref: string;
}

export interface MergeResult {
  ok: boolean;
  /** Arquivos em conflito (quando `ok` é false). */
  conflicts: string[];
  message?: string;
}

/**
 * Operações de git que o engine usa para isolar trabalho. Implementação real: `gitIsolation`.
 * Nos testes, um fake permite exercitar o paralelismo sem repositório.
 */
export interface BranchIsolation {
  /** Grava como commit o que estiver pendente em `cwd` (nada pendente = não faz nada). */
  commit(cwd: string, message: string): Promise<void>;
  /** Cria um worktree + branch novos a partir do HEAD de `parentCwd`. */
  create(parentCwd: string, name: string): Promise<BranchWorkspace>;
  /** Mescla a branch `ref` em `parentCwd`; em conflito, desfaz o merge e informa os arquivos. */
  merge(parentCwd: string, ref: string): Promise<MergeResult>;
  /** Remove o worktree e a branch do ramo. */
  remove(branch: BranchWorkspace): Promise<void>;
}

// ── Retomada ────────────────────────────────────────────────────────────

/** Um "cursor" de execução: a linha principal ou um ramo de fork. */
export interface TokenSnapshot {
  /** "main" ou o id do ramo. */
  id: string;
  /** Nó que roda a seguir. */
  current: string;
  prevId?: string;
  prevOutput?: unknown;
  cwd: string;
  /** Pilha de forks em que este cursor está (o último é o mais interno). */
  groups: string[];
}

export interface GroupSnapshot {
  id: string;
  forkNode: string;
  isolated: boolean;
  /** Cursor que abriu o fork e fica parado até o join. */
  parent: TokenSnapshot;
  branches: Array<{ id: string; to: string; ws?: BranchWorkspace }>;
  /** Ramos já resolvidos (chegaram ao join, terminaram ou falharam). */
  settled: string[];
  /** Ramo → nó de onde chegou ao join. */
  arrived: Record<string, { from?: string }>;
  failed: Record<string, { reason: FailureReason; message: string }>;
  joinNode?: string;
}

/** Estado reconstruído dos eventos de uma run interrompida, para continuar de onde parou. */
export interface ResumeState {
  runId: string;
  task: string;
  cwd: string;
  /** Cursores que voltam a rodar (a linha principal e/ou ramos ainda ativos). */
  tokens: TokenSnapshot[];
  /** Forks ainda sem join concluído. */
  groups: GroupSnapshot[];
  /** Atalho para runs sem paralelismo: o primeiro cursor. */
  currentNodeId: string;
  prevId?: string;
  prevOutput?: unknown;
  outputs: Record<string, unknown>;
  visits: Record<string, number>;
  costUsd: number;
  /** Último `seq` já gravado; os novos eventos continuam a partir dele. */
  lastSeq: number;
  /** Medição de antes das mudanças (etapas de verificação), se a run fez uma. */
  baseline?: CheckResult[];
  workspace?: WorkspaceInfo;
}

// ── Resultado ───────────────────────────────────────────────────────────

export interface RunResult {
  runId: string;
  status: RunStatus;
  reason?: FailureReason;
  message?: string;
  costUsd: number;
  /** Última saída de cada nó. */
  outputs: Record<string, unknown>;
  visits: Record<string, number>;
}

// ── Revisão de código (veja review.ts) ──

export type ReviewAuthor =
  | { kind: "agent"; name: string; step: string; runId?: string }
  | { kind: "person"; name: string; email: string; you: boolean };

export interface ReviewCommit {
  sha: string;
  author: ReviewAuthor;
  /** ISO 8601. */
  date: string;
  subject: string;
}

export interface ReviewLine {
  kind: "ctx" | "add" | "del";
  /** Número da linha na versão antiga (contexto e removidas) e na nova (contexto e adicionadas). */
  old?: number;
  new?: number;
  text: string;
  /** Quem escreveu (adicionadas) ou quem tirou (removidas). */
  commit?: string;
}

export interface ReviewHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: ReviewLine[];
  /** Os commits por trás deste trecho, do mais antigo ao mais novo. */
  commits: string[];
  /** As linhas como vieram do git: é o que permite desfazer só este trecho. */
  raw: string[];
}

export interface ReviewFile {
  path: string;
  oldPath?: string;
  status: "added" | "deleted" | "modified" | "renamed";
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: ReviewHunk[];
  commits: string[];
  /** O cabeçalho do arquivo no patch (diff --git, modos, ---/+++). */
  rawHeader: string[];
}

export interface Review {
  base: string;
  head: string;
  files: ReviewFile[];
  commits: Record<string, ReviewCommit>;
}

// ── Merge com conflitos (veja merge.ts) ──

export type MergeSegment = { kind: "text"; lines: string[] } | { kind: "conflict"; ours: string[]; base: string[]; theirs: string[] };

export interface ConflictFile {
  path: string;
  /** Ainda tem marcadores de conflito? (um agente pode já ter resolvido; falta você aprovar) */
  resolved: boolean;
  segments: MergeSegment[];
  /** Um lado apagou o arquivo e o outro mudou: escolha a versão inteira. */
  deletedIn?: "ours" | "theirs";
  binary?: boolean;
  /** O conteúdo atual (com ou sem marcadores). */
  content: string;
}
