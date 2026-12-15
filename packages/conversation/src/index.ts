import type { ChatNode, EffortLevel, Graph, GraphNode } from "@malha/graph-schema";
import type { RunEvent, RunStatus } from "@malha/engine/types";
import { isReviewOutput, reviewRounds } from "@malha/engine/review-loop";

// Modo conversa: um pipeline com um bloco "chat" vira uma conversa. Cada mensagem da pessoa é um pedido que
// roda como uma run comum do engine (com histórico, verificações e relatório); este módulo monta o pedido
// (tarefa, limites, memória) e transforma a run numa resposta. Sem dependências do Node: a interface usa também.

export function chatOf(graph: Pick<Graph, "nodes">): ChatNode | undefined {
  return graph.nodes.find((n): n is ChatNode => n.type === "chat");
}

export const isConversation = (graph: Pick<Graph, "nodes">) => chatOf(graph) !== undefined;

/** "direct": a mensagem segue pela ligação do chat; "team": o chat decide quem chamar. */
export function chatMode(graph: Pick<Graph, "nodes" | "edges">): "direct" | "team" | null {
  const chat = chatOf(graph);
  if (!chat) return null;
  return graph.edges.some((e) => e.from === chat.id && e.kind === "call") ? "team" : "direct";
}

/** Nós que lembram da conversa: com a memória do chat ligada, os agentes que não a desligaram (e o coordenador). */
export function rememberingNodes(graph: Pick<Graph, "nodes" | "edges">): Set<string> {
  const chat = chatOf(graph);
  const out = new Set<string>();
  if (!chat?.memory) return out;
  if (chatMode(graph) === "team") out.add(chat.id);
  for (const n of graph.nodes) if (n.type === "agent" && n.memory !== false) out.add(n.id);
  return out;
}

/** O `memoryFor` do engine para um pedido: continua as sessões guardadas e avisa quando uma muda. */
export function memoryFor(graph: Pick<Graph, "nodes" | "edges">, sessions: Record<string, string>, onSave: (nodeId: string, sessionId: string) => void) {
  const nodes = rememberingNodes(graph);
  return (nodeId: string) =>
    nodes.has(nodeId)
      ? {
          resume: sessions[nodeId],
          save: (sessionId: string) => {
            sessions[nodeId] = sessionId;
            onSave(nodeId, sessionId);
          },
        }
      : undefined;
}

export type TurnPlan = { ok: true; graph: Graph; task: string } | { ok: false; reason: string };

const usd = (n: number) => `US$ ${n.toFixed(2)}`;

/**
 * Prepara a run de um pedido: a tarefa (com as instruções do chat, no modo direto) e os limites do chat
 * aplicados aos do grafo. Recusa quando o teto da conversa já foi atingido.
 */
export function planTurn(graph: Graph, message: string, spentUsd: number): TurnPlan {
  const chat = chatOf(graph);
  if (!chat) return { ok: false, reason: "este pipeline não tem um bloco de chat" };
  const text = message.trim();
  if (!text) return { ok: false, reason: "escreva o pedido" };

  const budgets: number[] = [];
  if (graph.limits.maxBudgetUsd !== undefined) budgets.push(graph.limits.maxBudgetUsd);
  if (chat.maxCostPerMessageUsd !== undefined) budgets.push(chat.maxCostPerMessageUsd);
  if (chat.maxCostUsd !== undefined) {
    const left = chat.maxCostUsd - spentUsd;
    if (left <= 0.0001) {
      return { ok: false, reason: `esta conversa já gastou ${usd(spentUsd)} e o teto dela é ${usd(chat.maxCostUsd)}: aumente o teto no bloco de chat ou comece outra conversa` };
    }
    budgets.push(left);
  }
  const limits = {
    ...graph.limits,
    ...(budgets.length ? { maxBudgetUsd: Math.min(...budgets) } : {}),
    ...(chat.maxCallsPerMessage !== undefined ? { maxCalls: chat.maxCallsPerMessage } : {}),
  };
  // No modo direto não há coordenador para ler as instruções: elas vão junto com cada pedido.
  const instructions = chatMode(graph) === "direct" ? chat.instructions.trim() : "";
  const task = instructions ? `${text}\n\n(Instruções desta conversa: ${instructions})` : text;
  return { ok: true, graph: { ...graph, limits }, task };
}

/** Título da conversa a partir do primeiro pedido. */
export function conversationTitle(message: string): string {
  const line = message.trim().split(/\r?\n/)[0]!.replace(/\s+/g, " ");
  return line.length > 60 ? `${line.slice(0, 57)}…` : line || "Conversa";
}

// ── A resposta ──────────────────────────────────────────────────────────

export interface TurnStep {
  nodeId: string;
  label: string;
  /** Quem chamou este bloco, quando foi uma chamada ("pode chamar"). */
  calledBy?: string;
  ok: boolean;
  costUsd: number;
  durationMs: number;
  files: number;
}

export interface TurnReply {
  text: string;
  status: RunStatus | "running";
  costUsd: number;
  steps: TurnStep[];
  calls: number;
  /** As perguntas de múltipla escolha que a pessoa respondeu no meio (para a conversa mostrar, recolhidas). */
  answered?: Array<{ question: string; answer: string }>;
}

const labelOf = (graph: Pick<Graph, "nodes">, id: string) => {
  const n = graph.nodes.find((x) => x.id === id);
  return n?.label?.trim() || id;
};

/** O texto que uma saída vira no chat: texto do agente, resumo da verificação, saída do comando… */
export function outputText(output: unknown): string {
  if (output === undefined || output === null) return "";
  if (typeof output !== "object") return String(output);
  const o = output as Record<string, unknown>;
  if (typeof o.text === "string") return o.text;
  if (typeof o.resumo === "string") return o.resumo;
  // Revisão com volta: a resposta é o relatório (e, se reprovou, o que faltou corrigir).
  if (typeof o.aprovado === "boolean" && typeof o.relatorio === "string") {
    const fix = typeof o.correcoes === "string" ? o.correcoes.trim() : "";
    return o.aprovado || !fix ? o.relatorio : `${o.relatorio}\n\n## O que ainda falta corrigir\n${fix}`;
  }
  if ("exitCode" in o) {
    const out = typeof o.stdout === "string" && o.stdout.trim() ? o.stdout : typeof o.stderr === "string" ? o.stderr : "";
    return `${o.ok ? "O comando terminou sem erro." : `O comando falhou (código ${String(o.exitCode)}).`}${out.trim() ? `\n\n${out.trim().slice(-2000)}` : ""}`;
  }
  if (typeof o.approved === "boolean") return o.approved ? "Aprovado." : "Reprovado.";
  return Object.entries(o)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join("\n");
}

const PASSTHROUGH = new Set<GraphNode["type"]>(["end", "router", "join", "fork"]);

/** A resposta de um pedido, a partir dos eventos da run que o atendeu. */
/** Os únicos tipos de evento que `replyOf` lê: quem busca no histórico pede só estes (sem pedidos e andamento). */
export const REPLY_EVENT_TYPES = ["call.started", "node.finished", "node.failed", "run.finished", "question.resolved"] as const;

export function replyOf(graph: Pick<Graph, "nodes" | "edges">, events: RunEvent[]): TurnReply {
  const chat = chatOf(graph);
  const types = new Map(graph.nodes.map((n) => [n.id, n.type]));
  const callers = new Map<string, string>();
  const steps: TurnStep[] = [];
  let calls = 0;
  let last: unknown;
  let lastNode: string | undefined;
  let chatOutput: unknown;
  let finished: Extract<RunEvent, { type: "run.finished" }> | undefined;
  let lastError: string | undefined;
  const answered: Array<{ question: string; answer: string }> = [];

  for (const e of events) {
    if (e.type === "question.resolved") {
      answered.push(...e.answers);
    } else if (e.type === "call.started") {
      calls++;
      callers.set(e.callId, e.from);
    } else if (e.type === "node.finished") {
      const type = types.get(e.nodeId);
      if (e.nodeId === chat?.id) {
        if (e.output !== undefined) chatOutput = e.output;
        continue;
      }
      if (!type || PASSTHROUGH.has(type)) continue;
      // A resposta do modo direto é o que a última etapa da linha principal entregou.
      if (!e.branch) {
        last = e.output;
        lastNode = e.nodeId;
      }
      const by = e.branch ? callers.get(e.branch) : undefined;
      steps.push({
        nodeId: e.nodeId,
        label: labelOf(graph, e.nodeId),
        ...(by ? { calledBy: labelOf(graph, by) } : {}),
        ok: true,
        costUsd: e.costUsd,
        durationMs: e.durationMs,
        files: e.changes?.files.length ?? 0,
      });
    } else if (e.type === "node.failed") {
      lastError = e.error;
      steps.push({ nodeId: e.nodeId, label: labelOf(graph, e.nodeId), ok: false, costUsd: 0, durationMs: 0, files: 0 });
    } else if (e.type === "run.finished") {
      finished = e;
    }
  }

  let answer = outputText(chatOutput ?? last).trim();
  // Terminou numa revisão com volta: o veredito e as voltas vêm antes do relatório, à vista.
  if (chatOutput === undefined && lastNode && isReviewOutput(last)) {
    const n = reviewRounds(events, lastNode);
    const voltas = (k: number) => (k === 1 ? "1 volta para correção" : `${k} voltas para correção`);
    // Reprovou no fim: a última entrega reprovada não voltou para ninguém.
    const head = last.aprovado ? `**✅ Revisão aprovada** · ${n === 0 ? "de primeira" : voltas(n)}` : `**❌ Revisão reprovada** · depois de ${voltas(Math.max(0, n - 1))}`;
    answer = `${head}\n\n${answer}`;
  }
  let text: string;
  if (!finished) text = answer;
  else if (finished.status === "cancelled") text = answer ? `${answer}\n\n(Pedido interrompido.)` : "Pedido interrompido.";
  else if (finished.status === "failed") {
    const why = finished.message ?? lastError ?? finished.reason ?? "erro desconhecido";
    text = `${answer ? `${answer}\n\n` : ""}Não consegui terminar: ${why}`;
  } else text = answer || "Pronto.";

  return {
    text,
    status: finished?.status ?? "running",
    costUsd: finished?.costUsd ?? steps.reduce((s, x) => s + x.costUsd, 0),
    steps,
    calls,
    ...(answered.length ? { answered } : {}),
  };
}

// ── Agentes (a área de agentes do app) ───────────────────────────────────

export type AgentProvider = "claude" | "codex";
/** "ask": pergunta antes do que não está liberado (só Claude). "auto": trabalha sozinho. "readonly": só lê. */
export type AgentMode = "ask" | "auto" | "readonly";

export interface AgentProfile {
  id: string;
  name: string;
  /** Em que este agente deve ajudar: vira as instruções dele. */
  purpose: string;
  provider: AgentProvider;
  /** Vazio: o padrão da assinatura. */
  model: string | null;
  /** Quanto o modelo pensa; vazio é o padrão do modelo. */
  effort?: EffortLevel;
  mode: AgentMode;
  color: string;
  icon: string;
  /** Onde ele trabalha. */
  cwd: string;
  /** Cada conversa num worktree próprio (branch `malha/chat-…`). */
  isolate: boolean;
  createdAt: string;
  /** Usa o que o SonarQube aponta no projeto (veja `AgentNode.sonar`). */
  sonar?: "issues" | "analyze";
  /** Pode pesquisar na internet e ler páginas sem perguntar, mesmo em "Só ler" (só Claude). */
  web?: boolean;
  /** Ferramentas externas (ids do cadastro de MCP do app) que ele pode usar, em qualquer pipeline ou conversa. */
  mcp?: string[];
  /** O projeto (espaço de trabalho) a que o agente pertence; sem isto, é geral (serve a todos). */
  projectId?: string;
}

const READ_TOOLS = ["Read", "Glob", "Grep"];
/** Pesquisar e ler páginas: não muda nada no computador. */
export const WEB_TOOLS = ["WebSearch", "WebFetch"];

/** O que cada modo permite, no formato do nó de agente. Com `web`, a internet entra sem perguntar. */
export function agentPermission(mode: AgentMode, web = false): { permissionMode: "auto" | "manual" | "dontAsk"; allowedTools: string[] } {
  if (mode === "auto") return { permissionMode: "auto", allowedTools: [] };
  return { permissionMode: mode === "ask" ? "manual" : "dontAsk", allowedTools: web ? [...READ_TOOLS, ...WEB_TOOLS] : READ_TOOLS };
}

/**
 * Troca as etapas que chamam um agente salvo pelo que ele é agora: editar o agente vale para os pipelines que o usam.
 * O propósito dele vem primeiro; o que foi escrito na etapa diz o que fazer ali. O modelo da etapa, se houver, tem prioridade.
 * A pasta é a da execução: o agente trabalha onde o pipeline está rodando.
 */
export function resolveAgentRefs(graph: Graph, find: (id: string) => AgentProfile | undefined): Graph {
  return {
    ...graph,
    nodes: graph.nodes.map((n) => {
      if (n.type !== "agent" || !n.agentId) return n;
      const p = find(n.agentId);
      if (!p) throw new Error(`a etapa "${n.label?.trim() || n.id}" chama um agente que foi apagado: escolha outro`);
      const step = n.systemPrompt.trim();
      const purpose = p.purpose.trim();
      return {
        ...n,
        agentId: undefined,
        fromAgent: p.id,
        role: p.name,
        systemPrompt: [purpose, step ? `Nesta etapa: ${step}` : ""].filter(Boolean).join("\n\n"),
        provider: p.provider,
        model: n.model ?? p.model ?? undefined,
        effort: n.effort ?? p.effort,
        // A etapa pode ligar o SonarQube por conta própria (ex.: a revisão), mesmo que o agente não use.
        sonar: n.sonar ?? p.sonar,
        ...(p.mcp?.length || n.mcp?.length ? { mcp: [...new Set([...(p.mcp ?? []), ...(n.mcp ?? [])])] } : {}),
        ...agentPermission(n.forceAuto && p.mode === "ask" ? "auto" : p.mode, p.web === true && p.provider === "claude"),
      };
    }),
  };
}

export const agentGraphId = (id: string) => `agente-${id}`;
export const AGENT_NODE_ID = "agente";

/** Cada agente é um pipeline de conversa pequeno (chat → agente): usa as mesmas conversas, memória e relatório. */
export function agentGraphInput(a: Pick<AgentProfile, "id" | "name" | "purpose" | "provider" | "model" | "effort" | "mode" | "sonar" | "web" | "mcp">) {
  return {
    version: 1,
    id: agentGraphId(a.id),
    name: a.name,
    entry: "chat",
    limits: { maxVisitsPerNode: 5 },
    nodes: [
      { id: "chat", type: "chat", label: "Chat", instructions: "", memory: true, readFiles: true },
      {
        id: AGENT_NODE_ID,
        type: "agent",
        fromAgent: a.id,
        label: a.name,
        role: a.name,
        systemPrompt: a.purpose.trim() || "Ajude a pessoa com o que ela pedir.",
        provider: a.provider,
        ...(a.model ? { model: a.model } : {}),
        ...(a.effort ? { effort: a.effort } : {}),
        ...(a.sonar ? { sonar: a.sonar } : {}),
        ...(a.mcp?.length ? { mcp: a.mcp } : {}),
        ...agentPermission(a.mode, a.web === true && a.provider === "claude"),
      },
    ],
    edges: [{ id: "chat-agente", from: "chat", to: AGENT_NODE_ID }],
  };
}
