import { z } from "zod";

export const GRAPH_SCHEMA_VERSION = 1;

const Position = z.object({ x: z.number(), y: z.number() });

/**
 * Quanto o modelo pensa antes de agir: mais alto, melhor em tarefas difíceis, mas gasta mais tokens e tempo.
 * Vazio: o padrão do modelo. No Codex, "max" vira "xhigh" (o mais alto que ele tem).
 */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export const Effort = z.enum(EFFORT_LEVELS);
export type EffortLevel = z.infer<typeof Effort>;

/**
 * Ids que não podem nomear um nó: o engine guarda contadores e saídas por id, e "__proto__" e afins mexeriam no
 * protótipo do objeto em vez de criar uma chave (o limite de visitas deixaria de valer).
 */
export const RESERVED_NODE_IDS = new Set(["__proto__", "constructor", "prototype"]);

const NodeBase = {
  id: z
    .string()
    .min(1, "não pode ficar vazio")
    .refine((id) => !RESERVED_NODE_IDS.has(id), { message: "id reservado; escolha outro nome para o nó" }),
  label: z.string().optional(),
  // Só o editor visual usa; o engine ignora.
  position: Position.optional(),
};

/** Quantas vezes a revisão pode devolver o trabalho, no máximo. */
export const REVIEW_MAX_ROUNDS = 10;
export const REVIEW_DEFAULT_ROUNDS = 3;

export const ReviewLoop = z.object({
  returnTo: z.string().min(1, "escolha quem corrige"),
  maxRounds: z.number().int("precisa ser um número inteiro").min(1, "pelo menos 1").max(REVIEW_MAX_ROUNDS, `no máximo ${REVIEW_MAX_ROUNDS}`).default(REVIEW_DEFAULT_ROUNDS),
});

/** A ligação de volta que a revisão cria (não fica salva: o Malha a monta a partir de `review`). */
export const reviewEdgeId = (reviewerId: string) => `revisao:${reviewerId}`;
export const isReviewEdgeId = (id: string) => id.startsWith("revisao:");

export const AgentNode = z.object({
  ...NodeBase,
  type: z.literal("agent"),
  role: z.string().min(1, "não pode ficar vazio"),
  systemPrompt: z.string(),
  model: z.string().optional(),
  effort: Effort.optional(),
  allowedTools: z.array(z.string()).default([]),
  // manual = pergunta a uma pessoa antes do que não está em allowedTools; auto = faz tudo sem perguntar
  // (não é o modo "auto" do Claude Code, que usa um classificador).
  permissionMode: z
    .enum(["plan", "acceptEdits", "dontAsk", "manual", "auto"])
    .default("acceptEdits"),
  maxTurns: z.number().int("precisa ser um número inteiro").positive("precisa ser maior que zero").optional(),
  // JSON Schema da saída estruturada; é o contrato que os roteadores leem.
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  // Numa conversa (bloco chat): o agente lembra dos pedidos anteriores. Sem chat, não faz nada.
  memory: z.boolean().optional(),
  // Etapa que chama um agente salvo no app (a área de Agentes): o propósito, a assinatura e o modo vêm dele, na hora de
  // rodar; `systemPrompt` é só o que fazer nesta etapa. `role` e `label` guardam o nome de quando foi escolhido.
  agentId: z.string().optional(),
  // O agente salvo de onde esta etapa veio, depois de resolvida (só informativo: as lições dele chegam aqui).
  fromAgent: z.string().optional(),
  // Ferramentas externas (servidores MCP do cadastro do app) que este agente pode usar. Ligar é liberar.
  mcp: z.array(z.string().regex(/^[a-z0-9][a-z0-9_-]*$/i, "id de ferramenta inválido")).optional(),
  // Ações (do catálogo do app) que este agente pode usar: postar, enviar mensagem… As que mandam algo para fora pedem
  // confirmação à pessoa antes de cada uso.
  actions: z.array(z.string().regex(/^[a-z0-9][a-z0-9_-]*$/i, "id de ação inválido")).optional(),
  // Conectores do próprio Malha: "navegador" (o navegador embutido no app) e "email" (a caixa de e-mail configurada).
  // Ler é livre; clicar e digitar num site, ou mandar e-mail, pedem a confirmação da pessoa.
  connectors: z.array(z.enum(["navegador", "email"])).optional(),
  // O que o SonarQube aponta no projeto entra no pedido do agente: "issues" lê o que já está no servidor;
  // "analyze" analisa o projeto antes. Sem o SonarQube configurado (ou desligado), o agente segue sem.
  sonar: z.enum(["issues", "analyze"]).optional(),
  // Conferências que o agente pode rodar sozinho, como ferramentas: "sonar" analisa o código no SonarQube; "zap" faz a
  // conferência rápida (sem ataques) do app rodando neste computador. Quem dá as ferramentas é o app.
  selfCheck: z.array(z.enum(["sonar", "zap"])).optional(),
  // Etapa de um agente salvo que pergunta antes de comandos: roda sem perguntar (o time no modo Automático). Quem só lê
  // continua só lendo.
  forceAuto: z.boolean().optional(),
  // Qual IA roda este agente. Sem isto, a fonte configurada no app (Claude). "codex" usa o Codex instalado, com a assinatura de quem está logado.
  provider: z.enum(["claude", "codex"]).optional(),
  // O que ele entregar passa pela sua aprovação antes de o fluxo seguir. Reprovar com um pedido devolve a etapa a ele
  // (conta como mais uma visita); reprovar sem pedido para a execução. Sem isto, ele decide sozinho.
  approval: z.boolean().optional(),
  // Esta etapa revisa o trabalho de outra e pode devolver: reprovou, o trabalho volta para `returnTo` só com o que
  // corrigir e passa por esta revisão de novo; aprovou, segue (sem ligação depois, a execução termina com o relatório).
  // O Malha cuida da saída (aprovado, relatório, o que corrigir): não precisa de bloco de decisão nem de perguntas.
  review: ReviewLoop.optional(),
});

export const CommandNode = z.object({
  ...NodeBase,
  type: z.literal("command"),
  command: z.string().min(1, "não pode ficar vazio"),
  timeoutMs: z.number().int("precisa ser um número inteiro").positive("precisa ser maior que zero").optional(),
});

// Uma verificação da etapa `check`. Sem `command`, o engine descobre o comando pelo projeto
// (package.json, pyproject.toml, go.mod, Cargo.toml…).
// - secrets: procura senhas e chaves no código
// - sonar: analisa o projeto num servidor SonarQube do usuário (ex.: o Community no Docker) com o SonarScanner
// - infra: Dockerfile, Terraform e compose (Trivy ou Checkov se instalados; senão regras embutidas)
// - bench: um comando de desempenho, repetido; compara o tempo ou o número que `metric` captura
// - smoke: abre uma URL (ex.: staging) e confere o status, um texto e o tempo de resposta
// - command: qualquer comando, passa se terminar sem erro
export const CheckKind = z.enum(["tests", "types", "lint", "audit", "secrets", "sonar", "infra", "bench", "smoke", "command"]);

export const CheckItem = z
  .object({
    kind: CheckKind,
    command: z.string().optional(),
    label: z.string().optional(),
    // bench: expressão regular cujo primeiro grupo é o número medido (ex.: "(\\d+) ops/s"); sem ela, o tempo.
    metric: z.string().optional(),
    lowerIsBetter: z.boolean().optional(),
    tolerancePct: z.number().nonnegative().optional(),
    repeat: z.number().int().positive().max(20).optional(),
    // smoke
    url: z.string().optional(),
    contains: z.string().optional(),
  })
  .superRefine((c, ctx) => {
    if ((c.kind === "command" || c.kind === "bench") && !c.command?.trim()) {
      ctx.addIssue({ code: "custom", message: "informe o comando", path: ["command"] });
    }
    if (c.kind === "smoke" && !/^https?:\/\/\S+$/.test(c.url?.trim() ?? "")) {
      ctx.addIssue({ code: "custom", message: "informe um endereço http(s)", path: ["url"] });
    }
    if (c.metric) {
      try {
        new RegExp(c.metric);
      } catch {
        ctx.addIssue({ code: "custom", message: "expressão regular inválida", path: ["metric"] });
      }
    }
  });

// Roda testes, tipos, lint e auditoria de dependências e compara com o projeto antes da run.
// Entrega `{ passou, piorou, melhorou, resumo, problemas, verificacoes }` às arestas seguintes.
export const CheckNode = z.object({
  ...NodeBase,
  type: z.literal("check"),
  checks: z.array(CheckItem).min(1, "escolha ao menos uma verificação"),
  // Mede o projeto no início da run (antes de qualquer mudança) para comparar.
  compare: z.boolean().default(true),
  // "worse": só reprova se piorou em relação a antes; "fail": reprova se qualquer verificação falhar.
  failOn: z.enum(["worse", "fail"]).default("worse"),
  timeoutMs: z.number().int("precisa ser um número inteiro").positive("precisa ser maior que zero").optional(),
});

// Conversa: cada mensagem da pessoa é um pedido que entra no grafo por aqui, e voltar a este bloco devolve a
// resposta. Ligado por ligações comuns, a mensagem segue direto por elas. Ligado por ligações "pode chamar"
// (`kind: "call"`), o chat vira um coordenador: decide quem da equipe chamar para cada pedido.
const Usd = z.number().positive("precisa ser maior que zero");
export const ChatNode = z.object({
  ...NodeBase,
  type: z.literal("chat"),
  // O que o chat deve fazer com cada pedido (ex.: "confirme comigo antes de mudanças grandes").
  instructions: z.string().default(""),
  // Modelo e esforço do coordenador (só quando ele decide quem chamar).
  model: z.string().optional(),
  effort: Effort.optional(),
  // Os agentes lembram da conversa entre um pedido e outro.
  memory: z.boolean().default(true),
  // O coordenador pode ler os arquivos do projeto para responder perguntas.
  readFiles: z.boolean().default(true),
  // Tetos opcionais: sem eles, nada trava (o custo de cada mensagem aparece mesmo assim).
  maxCostPerMessageUsd: Usd.optional(),
  maxCostUsd: Usd.optional(),
  maxCallsPerMessage: z.number().int("precisa ser um número inteiro").positive("precisa ser maior que zero").optional(),
});

// Faz o pipeline rodar sozinho, sem ninguém clicar em Executar: num horário, quando um arquivo muda ou quando
// chega um webhook. Quem dispara é o app; para o engine, é só um ponto de partida que repassa o fluxo.
export const TriggerNode = z.object({
  ...NodeBase,
  type: z.literal("trigger"),
  kind: z.enum(["schedule", "file", "webhook"]).default("schedule"),
  // O que as etapas devem fazer quando ele disparar, e onde.
  task: z.string().default(""),
  cwd: z.string().default(""),
  // Cada disparo num worktree próprio, para integrar ou descartar depois.
  isolate: z.boolean().default(true),
  // kind "schedule"
  scheduleMode: z.enum(["interval", "daily"]).default("daily"),
  everyMinutes: z.number().int("precisa ser um número inteiro").positive("precisa ser maior que zero").optional(),
  time: z.string().optional(), // "09:00"
  days: z.array(z.number().int().min(0).max(6)).optional(), // 0 = domingo
  // kind "file": pasta dentro de cwd e padrões separados por vírgula ("*.ts, docs/**/*.md")
  watchPath: z.string().optional(),
  pattern: z.string().optional(),
});

export const RouterNode = z.object({
  ...NodeBase,
  type: z.literal("router"),
});

export const GateNode = z.object({
  ...NodeBase,
  type: z.literal("gate"),
  prompt: z.string().optional(),
});

// Ponto final explícito do fluxo. Sem ele, uma aresta condicional que não casa
// é erro (`no_edge`), então o "fim feliz" de um loop precisa apontar para um `end`.
export const EndNode = z.object({
  ...NodeBase,
  type: z.literal("end"),
  outcome: z.enum(["success", "failure"]).default("success"),
});

// Abre ramos em paralelo: TODAS as arestas de saída são seguidas ao mesmo tempo (sem condição).
// `isolate`: cada ramo trabalha num worktree git próprio, mesclado de volta no `join`
// (só vale quando a run roda isolada num repositório git; senão os ramos dividem a pasta).
export const ForkNode = z.object({
  ...NodeBase,
  type: z.literal("fork"),
  isolate: z.boolean().default(true),
});

// Espera os ramos do fork e entrega `{ ok, results, failed, conflicts }` às arestas seguintes.
// Um ramo que falha não derruba os irmãos: a falha chega aqui como dado (`ok: false`).
export const JoinNode = z.object({
  ...NodeBase,
  type: z.literal("join"),
});

export const GraphNode = z.discriminatedUnion("type", [
  AgentNode,
  CommandNode,
  CheckNode,
  RouterNode,
  GateNode,
  EndNode,
  ForkNode,
  JoinNode,
  ChatNode,
  TriggerNode,
]);

// Anotações do canvas: só para quem lê o pipeline; o engine ignora.
const AnnotationBase = {
  id: z.string().min(1),
  x: z.number(),
  y: z.number(),
  color: z.string().optional(),
};
const Sized = { w: z.number().positive(), h: z.number().positive() };
export const Annotation = z.discriminatedUnion("type", [
  z.object({ ...AnnotationBase, ...Sized, type: z.literal("note"), text: z.string().default("") }),
  z.object({ ...AnnotationBase, type: z.literal("text"), text: z.string().default(""), size: z.number().positive().optional() }),
  z.object({ ...AnnotationBase, ...Sized, type: z.literal("shape"), shape: z.enum(["rect", "ellipse", "diamond"]).default("rect") }),
  // Pontos relativos a (x, y), em pares: [x1, y1, x2, y2, …].
  z.object({ ...AnnotationBase, ...Sized, type: z.literal("drawing"), points: z.array(z.number()) }),
]);

// Condição sobre a saída do nó de origem: `path` aponta para um campo
// (ex.: "approved") e `equals` é o valor esperado. Sem condição = sempre segue.
export const EdgeCondition = z.object({
  path: z.string().min(1, "não pode ficar vazio"),
  equals: z.union([z.string(), z.number(), z.boolean(), z.null()]),
});

export const GraphEdge = z.object({
  id: z.string().min(1, "não pode ficar vazio"),
  from: z.string().min(1, "não pode ficar vazio"),
  to: z.string().min(1, "não pode ficar vazio"),
  label: z.string().optional(),
  condition: EdgeCondition.optional(),
  // "call" = "pode chamar": não é um caminho do fluxo, é uma ferramenta de quem está na origem (agente ou chat),
  // que decide se e quando chamar o bloco de destino. Sem `kind` = ligação comum (o fluxo sempre passa por ela).
  kind: z.literal("call").optional(),
});

export const GraphLimits = z.object({
  // Teto de execuções por nó: protege loops dev ⇄ revisor.
  maxVisitsPerNode: z.number().int("precisa ser um número inteiro").positive("precisa ser maior que zero").default(5),
  maxBudgetUsd: z.number().positive("precisa ser maior que zero").optional(),
  // Teto de chamadas entre agentes (ligações "pode chamar") numa execução. Sem ele, só valem as visitas.
  maxCalls: z.number().int("precisa ser um número inteiro").positive("precisa ser maior que zero").optional(),
  // Teto de passagens: chamadas feitas por quem já foi chamado (um ajudante passando para outro). Depois, devolve.
  maxHandoffs: z.number().int("precisa ser um número inteiro").positive("precisa ser maior que zero").optional(),
});

/** Blocos que dá para chamar por uma ligação "pode chamar". */
const CALLABLE = new Set(["agent", "command", "check", "gate"]);

export const Graph = z
  .object({
    version: z.literal(GRAPH_SCHEMA_VERSION),
    id: z.string().min(1, "não pode ficar vazio"),
    name: z.string().min(1, "não pode ficar vazio"),
    // Para quem abrir o arquivo depois (galeria de modelos, nuvem): o engine ignora.
    description: z.string().optional(),
    entry: z.string().min(1, "não pode ficar vazio"),
    nodes: z.array(GraphNode).min(1, "o pipeline precisa de ao menos um nó"),
    edges: z.array(GraphEdge).default([]),
    limits: GraphLimits.default({ maxVisitsPerNode: 5 }),
    annotations: z.array(Annotation).optional(),
  })
  .superRefine((g, ctx) => {
    const ids = new Set<string>();
    for (const [i, n] of g.nodes.entries()) {
      if (ids.has(n.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["nodes", i, "id"],
          message: `id de nó duplicado: ${n.id}`,
        });
      }
      ids.add(n.id);
    }
    if (!ids.has(g.entry)) {
      ctx.addIssue({
        code: "custom",
        path: ["entry"],
        message: `nó de entrada inexistente: ${g.entry}`,
      });
    }
    const edgeIds = new Set<string>();
    for (const [i, e] of g.edges.entries()) {
      if (edgeIds.has(e.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["edges", i, "id"],
          message: `id de aresta duplicado: ${e.id}`,
        });
      }
      edgeIds.add(e.id);
      for (const end of ["from", "to"] as const) {
        if (!ids.has(e[end])) {
          ctx.addIssue({
            code: "custom",
            path: ["edges", i, end],
            message: `aresta aponta para nó inexistente: ${e[end]}`,
          });
        }
      }
    }

    // Ligações "pode chamar": de um agente ou do chat para um bloco que faz algo, sem condição.
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    for (const [i, e] of g.edges.entries()) {
      if (e.kind !== "call") continue;
      const from = byId.get(e.from);
      const to = byId.get(e.to);
      if (from && from.type !== "agent" && from.type !== "chat") {
        ctx.addIssue({ code: "custom", path: ["edges", i, "from"], message: "só um agente ou o chat podem chamar outro bloco" });
      }
      if (to && !CALLABLE.has(to.type)) {
        ctx.addIssue({ code: "custom", path: ["edges", i, "to"], message: "dá para chamar um agente, um comando, uma verificação ou uma aprovação" });
      }
      if (e.from === e.to) ctx.addIssue({ code: "custom", path: ["edges", i, "to"], message: "um bloco não pode chamar a si mesmo" });
      if (e.condition) ctx.addIssue({ code: "custom", path: ["edges", i, "condition"], message: "uma ligação \"pode chamar\" não tem condição: quem chama decide" });
    }

    // Chat: no máximo um, é a entrada, e sai por ligações comuns OU por ligações "pode chamar" (não as duas).
    const chats = g.nodes.filter((n) => n.type === "chat");
    if (chats.length > 1) {
      ctx.addIssue({ code: "custom", path: ["nodes", g.nodes.indexOf(chats[1]!), "type"], message: "o pipeline só pode ter um bloco de chat" });
    }
    const chat = chats[0];
    if (chat) {
      if (g.entry !== chat.id) ctx.addIssue({ code: "custom", path: ["entry"], message: `numa conversa, a entrada é o chat ("${chat.id}")` });
      const outs = g.edges.map((e, index) => ({ e, index })).filter(({ e }) => e.from === chat.id);
      const calls = outs.filter(({ e }) => e.kind === "call");
      const flows = outs.filter(({ e }) => e.kind !== "call");
      if (outs.length === 0) {
        ctx.addIssue({ code: "custom", path: ["nodes", g.nodes.indexOf(chat), "id"], message: "ligue o chat a quem vai atender os pedidos" });
      }
      if (calls.length > 0 && flows.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["edges", flows[0]!.index, "kind"],
          message: "do chat, use só ligações comuns (direto) ou só \"pode chamar\" (o chat escolhe), não as duas",
        });
      }
      if (flows.length > 1) {
        ctx.addIssue({ code: "custom", path: ["edges", flows[1]!.index, "from"], message: "o chat manda cada pedido por uma ligação só; para vários, use \"pode chamar\"" });
      }
      for (const { e, index } of flows) {
        if (e.condition) ctx.addIssue({ code: "custom", path: ["edges", index, "condition"], message: "a ligação que sai do chat não tem condição" });
      }
    }

    // Gatilho: só um começo. Nada entra nele, precisa levar a algum lugar, e conversa e gatilho não se misturam.
    for (const [i, n] of g.nodes.entries()) {
      if (n.type !== "trigger") continue;
      if (g.edges.some((e) => e.to === n.id)) ctx.addIssue({ code: "custom", path: ["nodes", i, "id"], message: `nada pode entrar no gatilho "${n.id}": ele é um começo` });
      if (!g.edges.some((e) => e.from === n.id)) ctx.addIssue({ code: "custom", path: ["nodes", i, "id"], message: `ligue o gatilho "${n.id}" à primeira etapa` });
      if (chat) ctx.addIssue({ code: "custom", path: ["nodes", i, "type"], message: "uma conversa não usa gatilho: ela começa pelas mensagens" });
    }

    // Revisão com volta: devolve para um agente que existe e não é ela mesma.
    for (const [i, n] of g.nodes.entries()) {
      if (n.type !== "agent" || !n.review) continue;
      const returnTo = n.review.returnTo;
      const to = byId.get(returnTo);
      const at = ["nodes", i, "review", "returnTo"];
      if (!to) ctx.addIssue({ code: "custom", path: at, message: `a revisão "${n.label?.trim() || n.id}" devolve para uma etapa que não existe` });
      else if (to.id === n.id) ctx.addIssue({ code: "custom", path: at, message: `a revisão "${n.label?.trim() || n.id}" não pode devolver para ela mesma` });
      else if (to.type !== "agent") ctx.addIssue({ code: "custom", path: at, message: `a revisão "${n.label?.trim() || n.id}" devolve para um agente (quem corrige)` });
      // A volta já é da revisão: uma ligação comum para o mesmo lugar voltaria até quando ela aprova.
      const dup = g.edges.findIndex((e) => e.from === n.id && e.to === returnTo && e.kind !== "call");
      if (dup >= 0) {
        ctx.addIssue({
          code: "custom",
          path: ["edges", dup, "to"],
          message: `apague a ligação de "${n.label?.trim() || n.id}" para "${to?.label?.trim() || returnTo}": a revisão já faz essa volta quando reprova (com a ligação, volta até quando aprova)`,
        });
      }
    }
    for (const [i, e] of g.edges.entries()) {
      if (isReviewEdgeId(e.id)) ctx.addIssue({ code: "custom", path: ["edges", i, "id"], message: `o id "${e.id}" é reservado para a volta da revisão` });
    }

    // Regras do fork: todas as saídas valem (sem condição), há ao menos duas, e cada uma vai para um nó diferente.
    for (const node of g.nodes) {
      if (node.type !== "fork") continue;
      const outs = g.edges.map((e, index) => ({ e, index })).filter(({ e }) => e.from === node.id && e.kind !== "call");
      if (outs.length < 2) {
        ctx.addIssue({
          code: "custom",
          path: ["nodes", g.nodes.indexOf(node), "id"],
          message: `o fork "${node.id}" precisa de ao menos 2 saídas (tem ${outs.length})`,
        });
      }
      const targets = new Set<string>();
      for (const { e, index } of outs) {
        if (e.condition) {
          ctx.addIssue({
            code: "custom",
            path: ["edges", index, "condition"],
            message: `as saídas do fork "${node.id}" são todas seguidas em paralelo: remova a condição`,
          });
        }
        if (targets.has(e.to)) {
          ctx.addIssue({
            code: "custom",
            path: ["edges", index, "to"],
            message: `o fork "${node.id}" tem duas saídas para "${e.to}"`,
          });
        }
        targets.add(e.to);
      }
    }
  });

export type Graph = z.infer<typeof Graph>;
export type ChatNode = z.infer<typeof ChatNode>;
export type TriggerNode = z.infer<typeof TriggerNode>;
export type Annotation = z.infer<typeof Annotation>;
export type GraphNode = z.infer<typeof GraphNode>;
export type GraphEdge = z.infer<typeof GraphEdge>;
export type AgentNode = z.infer<typeof AgentNode>;
export type ReviewLoop = z.infer<typeof ReviewLoop>;
export type CheckNode = z.infer<typeof CheckNode>;
export type CheckItem = z.infer<typeof CheckItem>;
export type CheckKind = z.infer<typeof CheckKind>;

export function parseGraph(input: unknown): Graph {
  return Graph.parse(input);
}
