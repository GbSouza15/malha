import type { CheckResult, GateDecision, GateRequest, NodeChanges, ResumeState, RunEvent } from "@malha/engine/types";
import { reconstructRunState } from "@malha/engine/replay";
import { expandReviews } from "@malha/engine/review-loop";
import { conversationTitle, planTurn, replyOf, resolveAgentRefs, type AgentProfile } from "@malha/conversation";
import { isReviewEdgeId, parseGraph, type Graph } from "@malha/graph-schema";
import type {
  ChatEvent,
  ChatMessage,
  ConversationSummary,
  MalhaApi,
  PermissionAnswer,
  PermissionPrompt,
  RecentPipeline,
  RunSummary,
  StartRunArgs,
} from "../../../shared/api";
import { cleanLessonInput, type Lesson } from "../../../shared/lessons";
import { describeTrigger, graphFingerprint, nextRun, triggerProblem, type TriggerStatus } from "../../../shared/triggers";

// Ponte de simulação, só em desenvolvimento fora do Electron (navegador, `pnpm dev:web`): abre/salva via arquivo
// do navegador e "executa" o grafo sem chamar o Claude. Serve para desenvolver e conferir a interface; não é um
// modo de uso do produto e não entra no build (lib/bridge.ts só a carrega com import.meta.env.DEV).
//
// Atalho de teste: um marcador `[falhar:<idDoNó>]` na tarefa faz esse nó falhar na primeira vez
// (não ao retomar), para exercitar "retomar" na interface.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SAMPLE_PATCH = [
  "diff --git a/src/slugify.js b/src/slugify.js",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/src/slugify.js",
  "@@ -0,0 +1,4 @@",
  "+export function slugify(texto) {",
  "+  return texto.normalize('NFD').toLowerCase();",
  "+}",
  "+",
  "diff --git a/README.md b/README.md",
  "--- a/README.md",
  "+++ b/README.md",
  "@@ -1,3 +1,3 @@",
  " # demo",
  "-texto antigo",
  "+texto novo",
  " fim",
  "",
].join("\n");

/** Medição de "antes" da simulação (etapas de verificação). */
const SIM_BASELINE: CheckResult[] = [
  { key: "tests:auto", kind: "tests", label: "Testes", command: "npm test", ok: true, exitCode: 0, durationMs: 900, metrics: { passed: 12, failed: 0 }, problems: [] },
  { key: "types:auto", kind: "types", label: "Tipos", command: "npx tsc --noEmit", ok: true, exitCode: 0, durationMs: 700, metrics: { errors: 0 }, problems: [] },
  { key: "lint:auto", kind: "lint", label: "Lint", command: "npm run lint", ok: true, exitCode: 0, durationMs: 500, metrics: { errors: 0, warnings: 3 }, problems: [] },
];

const SAMPLE_CHANGES: NodeChanges = {
  files: [
    { path: "src/slugify.js", additions: 4, deletions: 0, binary: false },
    { path: "README.md", additions: 1, deletions: 1, binary: false },
  ],
  additions: 5,
  deletions: 1,
  patch: SAMPLE_PATCH,
  truncated: false,
};

interface SimRun {
  summary: RunSummary;
  events: RunEvent[];
  graph: Graph;
}

export function createSimulatedBridge(): MalhaApi {
  const eventCbs = new Set<(e: RunEvent) => void>();
  const gateCbs = new Set<(r: GateRequest) => void>();
  const permissionCbs = new Set<(r: PermissionPrompt) => void>();
  const pendingPermissions = new Map<string, (a: PermissionAnswer) => void>();
  const runs = new Map<string, SimRun>();
  let pendingGate: ((d: GateDecision) => void) | null = null;
  let cancelled = false;
  let activeRunId: string | null = null;

  const getPath = (v: unknown, path: string): unknown =>
    path.split(".").reduce<unknown>((cur, k) => (cur && typeof cur === "object" ? (cur as Record<string, unknown>)[k] : undefined), v);

  // Recados para os agentes (modo conversa): entregues quando o agente começa.
  const simNotes = new Map<string, string[]>();
  const simPending = () => Object.fromEntries([...simNotes].filter(([, l]) => l.length > 0));

  async function simulate(args: { task: string; cwd: string; graph: Graph }, runId: string, resume?: ResumeState, onDone?: () => void) {
    const { graph } = args;
    const sim = runs.get(runId)!;
    let seq = resume?.lastSeq ?? 0;
    const emit = (body: Record<string, unknown>) => {
      const e = { ...body, runId, seq: ++seq, ts: new Date().toISOString() } as unknown as RunEvent;
      sim.events.push(e);
      if (e.type === "run.resumed") Object.assign(sim.summary, { status: "running", reason: null, message: null, finishedAt: null });
      if (e.type === "run.finished") {
        Object.assign(sim.summary, { status: e.status, reason: e.reason ?? null, message: e.message ?? null, costUsd: e.costUsd, finishedAt: e.ts });
      }
      eventCbs.forEach((cb) => cb(e));
    };
    const finish = (status: string, extra: Record<string, unknown> = {}) => {
      emit({ type: "run.finished", status, costUsd: cost, ...extra });
      activeRunId = null;
      onDone?.();
    };
    // Ligações "pode chamar" não são caminhos do fluxo.
    // A revisão com volta vira a ligação de volta, como no engine.
    const flow = expandReviews({ ...graph, edges: graph.edges.filter((e) => e.kind !== "call") }).edges;

    const visits: Record<string, number> = { ...resume?.visits };
    let cost = resume?.costUsd ?? 0;
    let current = resume?.currentNodeId ?? graph.entry;
    let prev: unknown = resume?.prevOutput;
    const failTarget = /\[falhar:([^\]]+)\]/.exec(args.task)?.[1];

    if (resume) emit({ type: "run.resumed", fromNode: current });
    else {
      emit({ type: "run.started", graphId: graph.id, task: args.task, cwd: args.cwd });
      if (graph.nodes.some((n) => n.type === "check" && n.compare)) {
        emit({ type: "baseline.started", checks: ["Testes", "Tipos", "Lint"] });
        await sleep(500);
        emit({ type: "baseline.measured", results: SIM_BASELINE });
      }
    }

    for (let step = 0; step < 40; step++) {
      if (cancelled) return finish("cancelled");
      const node = graph.nodes.find((n) => n.id === current)!;
      // Voltar ao chat encerra o pedido.
      if (node.type === "chat" && step > 0) return finish("completed");

      // Chat com equipe: o coordenador chama o primeiro da equipe (simulado) e responde.
      const team = node.type === "chat" ? graph.edges.filter((e) => e.from === node.id && e.kind === "call").map((e) => e.to) : [];
      if (node.type === "chat" && team.length) {
        emit({ type: "node.started", nodeId: node.id, visit: 1 });
        const callee = graph.nodes.find((n) => n.id === team[0])!;
        await sleep(300);
        emit({ type: "node.progress", nodeId: node.id, visit: 1, kind: "text", text: `Vou pedir ao ${callee.label ?? callee.id}.` });
        emit({ type: "call.started", callId: "call:1", from: node.id, to: callee.id, request: args.task });
        emit({ type: "node.started", nodeId: callee.id, visit: 1, branch: "call:1" });
        for (const text of ["Read README.md", "Edit src/slugify.js"]) {
          await sleep(300);
          emit({ type: "node.progress", nodeId: callee.id, visit: 1, kind: "tool", text, branch: "call:1" });
        }
        cost += 0.05;
        emit({ type: "node.finished", nodeId: callee.id, visit: 1, output: { text: "(simulado) feito" }, costUsd: 0.05, durationMs: 650, changes: SAMPLE_CHANGES, branch: "call:1" });
        emit({ type: "call.finished", callId: "call:1", from: node.id, to: callee.id, ok: true, result: "(simulado) feito" });
        await sleep(300);
        cost += 0.01;
        const text = `(simulado) Pedi ao ${callee.label ?? callee.id} e ele terminou: criou src/slugify.js e atualizou o README.`;
        emit({ type: "node.finished", nodeId: node.id, visit: 1, output: { text }, costUsd: 0.01, usage: { input: 1200, output: 380, cacheRead: 14800, cacheWrite: 2100, models: ["claude-sonnet-5-5"] }, durationMs: 900 });
        return finish("completed");
      }
      const visit = (visits[node.id] = (visits[node.id] ?? 0) + 1);
      if (visit > graph.limits.maxVisitsPerNode) {
        return finish("failed", { reason: "visit_limit", message: `nó "${node.id}" excedeu maxVisitsPerNode (${graph.limits.maxVisitsPerNode})` });
      }
      emit({ type: "node.started", nodeId: node.id, visit });
      if (node.type === "agent") {
        for (const text of simNotes.get(node.id) ?? []) emit({ type: "note.delivered", nodeId: node.id, visit, text });
        simNotes.delete(node.id);
      }

      // O modo navegador não executa ramos em paralelo nem worktrees: para esses nós, só o app Electron.
      if (node.type === "fork") {
        const error = "fork/join não são simulados no modo navegador (use o app Electron)";
        emit({ type: "node.failed", nodeId: node.id, visit, error });
        return finish("failed", { reason: "node_error", message: `nó "${node.id}": ${error}` });
      }

      // Agente que pergunta: pede uma vez para instalar dependências, para a janela de permissão aparecer.
      if (node.type === "agent" && node.permissionMode === "manual" && visit === 1) {
        const ask = { tool: "Bash", detail: "npm install" };
        emit({ type: "permission.requested", nodeId: node.id, visit, ...ask });
        const answer = await new Promise<PermissionAnswer>((resolve) => {
          const requestId = crypto.randomUUID();
          pendingPermissions.set(requestId, resolve);
          permissionCbs.forEach((cb) => cb({ runId, requestId, nodeId: node.id, ...ask }));
        });
        emit({ type: "permission.resolved", nodeId: node.id, visit, ...ask, allowed: answer.allow });
      }

      if (node.type === "agent") {
        for (const p of [
          { kind: "text", text: `Vou analisar a tarefa como ${node.role}.` },
          { kind: "tool", text: "Read README.md" },
          { kind: "tool", text: "Edit src/slugify.js" },
        ]) {
          await sleep(260);
          emit({ type: "node.progress", nodeId: node.id, visit, ...p });
        }
      }
      await sleep(350);

      if (!resume && failTarget === node.id && visit === 1) {
        emit({ type: "node.failed", nodeId: node.id, visit, error: "falha simulada ([falhar])" });
        return finish("failed", { reason: "node_error", message: `nó "${node.id}": falha simulada` });
      }

      let output: unknown = prev ?? {};
      let nodeCost = 0;
      let changes: NodeChanges | undefined;
      if (node.type === "agent") {
        nodeCost = 0.05;
        changes = visit === 1 ? SAMPLE_CHANGES : undefined;
        const props = (node.outputSchema as { properties?: Record<string, unknown> } | undefined)?.properties;
        // Na simulação o revisor reprova na primeira visita e aprova na segunda, para exibir o loop.
        output = node.review
          ? visit > 1
            ? {
                aprovado: true,
                relatorio: "## Relatório final (simulado)\n- Quality Gate do SonarQube: **passou**\n- Critérios de aceite: todos atendidos\n\n| Arquivo | Mudança |\n|---|---|\n| src/slugify.js | trata acentos |",
                correcoes: "",
              }
            : {
                aprovado: false,
                relatorio: "## Revisão (simulada)\nO Quality Gate falhou: 1 bug novo.",
                correcoes: "- src/slugify.js: remover acentos antes de trocar espaços\n- Adicionar teste para \"ação\"",
              }
          : props
            ? { approved: visit > 1, issues: [] }
            : { text: `(simulado) ${node.role} executou` };
      } else if (node.type === "check") {
        // Na simulação a primeira verificação piora (um teste quebra) e a segunda passa, para exibir o loop.
        const broke = visit === 1;
        const lines = broke
          ? ["✗ Testes: 11 passando, 1 falhando (antes: 12 passando, 0 falhando) · piorou", "✓ Tipos: 0 erros (antes: 0 erros) · igual", "✓ Lint: 0 erros, 2 avisos (antes: 0 erros, 3 avisos) · melhorou"]
          : ["✓ Testes: 13 passando, 0 falhando (antes: 12 passando, 0 falhando) · melhorou", "✓ Tipos: 0 erros (antes: 0 erros) · igual", "✓ Lint: 0 erros, 2 avisos (antes: 0 erros, 3 avisos) · melhorou"];
        for (const text of lines) {
          await sleep(300);
          emit({ type: "node.progress", nodeId: node.id, visit, kind: "text", text });
        }
        output = {
          passou: !broke,
          piorou: broke,
          melhorou: !broke,
          resumo: lines.join("\n"),
          problemas: broke ? ["[Testes] FAIL src/slugify.test.js > remove acentos", "[Testes] AssertionError: expected 'acao' to be 'ação'"] : [],
          verificacoes: [],
        };
      } else if (node.type === "command") {
        output = { ok: true, exitCode: 0, stdout: "(simulado)", stderr: "", timedOut: false };
      } else if (node.type === "gate") {
        const prompt = node.prompt ?? "Aprovar?";
        emit({ type: "gate.requested", nodeId: node.id, prompt });
        const decision = await new Promise<GateDecision>((resolve) => {
          pendingGate = resolve;
          gateCbs.forEach((cb) => cb({ runId, nodeId: node.id, prompt, context: prev }));
        });
        output = decision;
      }
      // Como no engine: o chat direto e o gatilho não entregam nada (a mensagem segue pela ligação).
      if (node.type === "chat" || node.type === "trigger") output = undefined;
      cost += nodeCost;
      emit({ type: "node.finished", nodeId: node.id, visit, output, costUsd: nodeCost, ...(node.type === "agent" ? { usage: { input: 1200, output: 380, cacheRead: 14800, cacheWrite: 2100, models: ["claude-sonnet-5-5"] } } : {}), durationMs: 650, changes });

      if (node.type === "end") {
        return node.outcome === "failure"
          ? finish("failed", { reason: "end_failure" })
          : finish("completed");
      }
      const edge = flow.find(
        (e) => e.from === node.id && (!e.condition || getPath(output, e.condition.path) === e.condition.equals),
      );
      if (!edge) {
        const hasOut = flow.some((e) => e.from === node.id && !isReviewEdgeId(e.id));
        const rejected = node.type === "gate" && (output as { approved?: boolean }).approved === false;
        if (rejected) return finish("failed", { reason: "gate_rejected", message: `gate "${node.id}" reprovado` });
        return hasOut ? finish("failed", { reason: "no_edge", message: `nenhuma aresta de "${node.id}" casou` }) : finish("completed");
      }
      emit({ type: "edge.taken", edgeId: edge.id, from: edge.from, to: edge.to });
      prev = output;
      current = edge.to;
    }
    finish("failed", { reason: "visit_limit", message: "limite da simulação" });
  }

  function begin(args: StartRunArgs, runId: string, graph: Graph, resume?: ResumeState, onDone?: () => void) {
    cancelled = false;
    activeRunId = runId;
    if (!runs.has(runId)) {
      runs.set(runId, {
        graph,
        events: [],
        summary: { id: runId, graphId: graph.id, task: args.task, cwd: args.cwd, status: "running", reason: null, message: null, costUsd: 0, startedAt: new Date().toISOString(), finishedAt: null },
      });
    }
    void simulate({ task: args.task, cwd: args.cwd, graph }, runId, resume, onDone);
  }

  const simProjects = new Map<string, import("../../../shared/api").Project>();
  const simInstructions = new Map<string, string>();
  const simLessons = new Map<string, Lesson>();

  const simAgents = new Map<string, AgentProfile>();
  const simTriggers = new Map<string, TriggerStatus>();
  // Conversas em memória (modo navegador).
  const chats = new Map<string, { summary: ConversationSummary; messages: ChatMessage[] }>();
  const chatCbs = new Set<(e: ChatEvent) => void>();
  const chatOf = (id: string) => {
    const c = chats.get(id);
    if (!c) throw new Error("conversa não encontrada");
    return c;
  };
  const pushMessage = (c: { messages: ChatMessage[] }, m: Omit<ChatMessage, "seq" | "ts">): ChatMessage => {
    const msg = { ...m, seq: c.messages.length + 1, ts: new Date().toISOString() };
    c.messages.push(msg);
    return msg;
  };

  // "Meus pipelines" em memória: o navegador não tem caminhos de verdade, então guarda o texto.
  const library = new Map<string, { entry: RecentPipeline; text: string }>();
  const remember = (path: string, text: string) => {
    let name = path.replace(/\.json$/i, "");
    try {
      name = (JSON.parse(text) as { name?: string }).name || name;
    } catch {
      /* fica o nome do arquivo */
    }
    const item = { entry: { path, name, savedAt: new Date().toISOString() }, text };
    if (library.has(path)) return void library.set(path, item); // mantém a posição
    // Novos no topo, como no app.
    const rest = [...library.entries()];
    library.clear();
    library.set(path, item);
    rest.forEach(([k, v]) => library.set(k, v));
  };

  // Configurações em memória (modo navegador): a chave não é guardada em lugar nenhum além desta aba.
  let sim: { provider: "api" | "claude-code"; model: string; key: string | null; sonarUrl: string; sonarBranches: boolean; sonarQueue: boolean; sonarToken: string | null; look: "default" | "ascii" } = {
    provider: "api",
    model: "",
    key: null,
    sonarUrl: "http://localhost:9000",
    sonarBranches: false,
    sonarQueue: true,
    look: "default",
    sonarToken: null,
  };
  const simSettings = () => ({
    provider: sim.provider,
    availableProviders: ["api", "claude-code"] as Array<"api" | "claude-code">,
    model: sim.model,
    hasApiKey: sim.key !== null,
    apiKeyHint: sim.key ? `sk-ant-…${sim.key.slice(-4)}` : null,
    secureStorage: true,
    notch: false,
    look: sim.look,
    sonar: {
      url: sim.sonarUrl,
      branches: sim.sonarBranches,
      queue: sim.sonarQueue,
      hasToken: sim.sonarToken !== null,
      tokenHint: sim.sonarToken ? `${sim.sonarToken.slice(0, 4)}…${sim.sonarToken.slice(-4)}` : null,
    },
  });

  // No navegador não há servidor Malha: o app se comporta como o instalado sem servidor (local, sem contas).
  const noServer = { ok: false as const, code: "other" as const, message: "O modo navegador não tem servidor Malha." };
  const localStatus = {
    configured: false,
    signedIn: false,
    email: null,
    plan: null,
    limits: null,
    license: "none" as const,
    licenseExpiresAt: null,
    server: null,
  };

  return {
    account: {
      status: async () => localStatus,
      signup: async () => ({ ok: false as const, message: noServer.message }),
      login: async () => ({ ok: false as const, message: noServer.message }),
      logout: async () => localStatus,
      refreshLicense: async () => ({ ok: false as const, message: noServer.message }),
      onChange: () => () => undefined,
    },
    cloud: {
      list: async () => noServer,
      open: async () => noServer,
      save: async () => noServer,
      remove: async () => noServer,
    },
    templates: { remote: async () => [] },
    settings: {
      get: async () => simSettings(),
      update: async (patch) => ((sim = { ...sim, ...patch }), simSettings()),
      setApiKey: async (key) => {
        if (!key.trim().startsWith("sk-ant-")) throw new Error('API key inválida: chaves da Anthropic começam com "sk-ant-"');
        sim = { ...sim, key: key.trim() };
        return simSettings();
      },
      clearApiKey: async () => ((sim = { ...sim, key: null }), simSettings()),
      testApiKey: async () => ({ ok: false as const, reason: "o modo navegador não fala com a Anthropic" }),
      setSonarToken: async (token) => ((sim = { ...sim, sonarToken: token.trim() }), simSettings()),
      clearSonarToken: async () => ((sim = { ...sim, sonarToken: null }), simSettings()),
      testSonar: async () => ({ ok: false as const, reason: "o modo navegador não fala com o SonarQube" }),
    },
    app: {
      info: async () => ({ version: "navegador", packaged: false }),
      update: {
        status: async () => ({ state: "disabled" as const, reason: "o modo navegador não tem atualizações" }),
        check: async () => ({ state: "disabled" as const, reason: "o modo navegador não tem atualizações" }),
        install: async () => {
          throw new Error("indisponível no modo navegador");
        },
        onStatus: () => () => undefined,
      },
    },
    file: {
      open: () =>
        new Promise((resolve) => {
          const input = document.createElement("input");
          input.type = "file";
          input.accept = ".json,application/json";
          input.onchange = async () => {
            const file = input.files?.[0];
            if (!file) return resolve(null);
            const text = await file.text();
            remember(file.name, text);
            resolve({ path: file.name, text });
          };
          input.addEventListener("cancel", () => resolve(null));
          input.click();
        }),
      save: async ({ text, path, suggestedName }) => {
        const name = path ?? suggestedName ?? "pipeline.json";
        const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
        const a = Object.assign(document.createElement("a"), { href: url, download: name });
        a.click();
        URL.revokeObjectURL(url);
        remember(name, text);
        return { path: name };
      },
      recent: async () => [...library.values()].map((v) => v.entry),
      openRecent: async (path) => {
        const item = library.get(path);
        if (!item) throw new Error("este arquivo não está em Meus pipelines");
        return { path, text: item.text };
      },
      forget: async (path) => (library.delete(path), [...library.values()].map((v) => v.entry)),
      assign: async (path, projectId) => {
        const item = library.get(path);
        if (item) item.entry = { ...item.entry, ...(projectId ? { projectId } : { projectId: undefined }) };
        return [...library.values()].map((v) => v.entry);
      },
    },
    tickets: {
      issues: async () => {
        throw new Error("os tickets do GitHub só funcionam no app Electron");
      },
      list: async () => [],
      start: async () => {
        throw new Error("os tickets do GitHub só funcionam no app Electron");
      },
      onChanged: () => () => {},
    },
    timeline: {
      list: async () => ({ since: new Date(0).toISOString(), items: [], totals: { runs: 0, failed: 0, costUsd: 0, approvals: 0, corrections: 0, lessons: 0, shipped: 0 } }),
      exportCsv: async () => null,
    },
    packages: {
      export: async () => {
        throw new Error("pacotes só funcionam no app Electron");
      },
      open: async () => {
        throw new Error("pacotes só funcionam no app Electron");
      },
      import: async () => {
        throw new Error("pacotes só funcionam no app Electron");
      },
    },
    mcp: {
      list: async () => [],
      save: async () => {
        throw new Error("ferramentas externas só funcionam no app Electron");
      },
      remove: async () => {},
      test: async () => {
        throw new Error("ferramentas externas só funcionam no app Electron");
      },
    },
    lessons: {
      list: async (key) => [...simLessons.values()].filter((l) => !key || l.key === key).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      async save(input) {
        const clean = cleanLessonInput(input);
        const prev = clean.id ? simLessons.get(clean.id) : undefined;
        const l: Lesson = { ...clean, id: prev?.id ?? crypto.randomUUID(), enabled: clean.enabled !== false, source: clean.source ?? "manual", createdAt: prev?.createdAt ?? new Date().toISOString() };
        simLessons.set(l.id, l);
        return l;
      },
      remove: async (id) => void simLessons.delete(id),
      fromRun: async () => {
        throw new Error("guardar lições de uma execução só funciona no app Electron");
      },
    },
    projects: {
      list: async () => [...simProjects.values()],
      async save(input) {
        if (!input.name.trim()) throw new Error("dê um nome ao projeto");
        const id = input.id ?? crypto.randomUUID();
        const prev = simProjects.get(id);
        const p = { ...(prev ?? { createdAt: new Date().toISOString() }), id, name: input.name.trim(), repo: input.repo, icon: input.icon ?? prev?.icon ?? "terra" };
        simProjects.set(id, p);
        return p;
      },
      remove: async (id) => void simProjects.delete(id),
      map: async () => {
        throw new Error("mapear o projeto só funciona no app Electron");
      },
      async setMemory(id, memory) {
        const p = simProjects.get(id);
        if (!p) throw new Error("projeto não encontrado");
        const next = { ...p, memory, memoryAt: new Date().toISOString() };
        simProjects.set(id, next);
        return next;
      },
      status: async () => ({ git: false, commitsSince: null }),
      async instructions(id) {
        const p = simProjects.get(id);
        if (!p) throw new Error("projeto não encontrado");
        const text = simInstructions.get(id);
        return { path: `${p.repo}\\CLAUDE.md`, text: text ?? "", exists: text !== undefined };
      },
      async setInstructions(id, text) {
        const p = simProjects.get(id);
        if (!p) throw new Error("projeto não encontrado");
        simInstructions.set(id, text);
        return { path: `${p.repo}\\CLAUDE.md`, text, exists: true };
      },
    },
    models: {
      // Uma amostra do que o Claude Code devolve, para ver o seletor no navegador.
      list: async () => ({
        source: "fallback" as const,
        defaultName: "Sonnet 5.5",
        note: "Modo navegador: lista de exemplo.",
        models: [
          { value: "opus", name: "Opus 5.5", description: "Para tarefas complexas do dia a dia" },
          { value: "fable", name: "Fable 5.1", description: "O mais capaz, para as tarefas mais difíceis e longas" },
          { value: "sonnet", name: "Sonnet 5.5", description: "Eficiente para tarefas de rotina" },
          { value: "haiku", name: "Haiku 5.5", description: "O mais rápido, para respostas curtas" },
          { value: "claude-opus-5", name: "Opus 5", description: "Para tarefas complexas do dia a dia" },
          { value: "claude-sonnet-4-6", name: "Sonnet 4.6", description: "Eficiente para tarefas de rotina" },
        ],
      }),
    },
    pickDirectory: async () => window.prompt("Pasta de trabalho (simulação)", "C:\\projetos\\meu-app"),
    home: {
      photo: async () => {
        throw new Error("a foto do dia só existe no app Electron");
      },
    },
    sonarSetup: {
      docker: async () => ({ installed: false, running: false, canOpenDesktop: false, container: null, image: false }),
      openDocker: async () => undefined,
      start: async () => {
        throw new Error("indisponível no modo navegador (use o app Electron)");
      },
      status: async () => ({ state: "down" as const }),
      generateToken: async () => {
        throw new Error("indisponível no modo navegador (use o app Electron)");
      },
      open: async () => undefined,
      openDocs: async () => undefined,
      onLog: () => () => undefined,
    },
    files: {
      pick: async () => [{ path: "C:\\simulacao\\anexos\\exemplo.png", name: "exemplo.png", kind: "image" as const, size: 1024 }],
      fromData: async (name: string, bytes: Uint8Array) => ({ path: `C:\\simulacao\\anexos\\${name}`, name, kind: /\.(png|jpe?g|gif|webp)$/i.test(name) ? ("image" as const) : ("file" as const), size: bytes.byteLength }),
      fromPaths: async () => [],
      pathOf: () => null,
      preview: async () => null,
      open: async () => undefined,
      reveal: async () => undefined,
    },
    merge: {
      preview: async () => ({ clean: true, conflicts: [], files: [] }),
      start: async () => {
        throw new Error("o merge só existe no app Electron");
      },
      state: async () => {
        throw new Error("o merge só existe no app Electron");
      },
      resolve: async () => {
        throw new Error("o merge só existe no app Electron");
      },
      agent: async () => {
        throw new Error("o merge só existe no app Electron");
      },
      finish: async () => {
        throw new Error("o merge só existe no app Electron");
      },
      abort: async () => undefined,
      undo: async () => ({ message: "" }),
    },
    // O entalhe só existe no app Electron; no navegador, nada acontece.
    notch: {
      state: async () => ({ actives: [], gates: [], permissions: [], media: null, top: false, look: sim.look }),
      respondGate: async () => undefined,
      respondPermission: async () => undefined,
      media: async () => undefined,
      action: async () => undefined,
      setShape: async () => undefined,
      onPointer: () => () => undefined,
      plans: async () => ({ claude: { available: false, signedIn: false, plan: null, version: null, problem: null, models: [], windows: [] }, codex: { available: false, signedIn: false, plan: null, version: null, problem: null, models: [], windows: [] }, readAt: new Date().toISOString() }),
      claudeDays: async () => [],
      auth: async () => ({ installed: true, loggedIn: true, method: "claude.ai", plan: "max" }),
      onMedia: () => () => undefined,
      onTop: () => () => undefined,
      onLook: () => () => undefined,
      onAskResolved: () => () => undefined,
    },
    ui: { onNavigate: () => () => undefined },
    // Simulado: começa logado; ?login=expirado na URL mostra o aviso, e colar qualquer código "entra".
    claudeAuth: (() => {
      let logged = !/[?&]login=expirado/.test(location.search);
      let finish: (() => void) | null = null;
      const urlCbs = new Set<(u: string) => void>();
      return {
        state: async () => ({ installed: true, loggedIn: logged, method: logged ? "claude.ai" : null, plan: logged ? "max" : null }),
        login: () =>
          new Promise<void>((resolve) => {
            finish = () => {
              logged = true;
              resolve();
            };
            setTimeout(() => urlCbs.forEach((cb) => cb("https://claude.com/cai/oauth/authorize?simulado=1")), 300);
          }),
        sendCode: async () => {
          setTimeout(() => finish?.(), 400);
        },
        cancel: async () => undefined,
        openLink: async () => undefined,
        onUrl: (cb: (u: string) => void) => {
          urlCbs.add(cb);
          return () => urlCbs.delete(cb);
        },
      };
    })(),
    githubSetup: {
      state: async () => ({ installed: false, winget: false, loggedIn: false }),
      install: async () => {
        throw new Error("indisponível no modo navegador (use o app Electron)");
      },
      login: async () => {
        throw new Error("indisponível no modo navegador (use o app Electron)");
      },
      cancelLogin: async () => undefined,
      open: async () => undefined,
      onLog: () => () => undefined,
      onCode: () => () => undefined,
    },
    github: {
      available: async () => false,
      pullRequest: async () => {
        throw new Error("pull requests só existem no app Electron");
      },
    },
    review: {
      runs: async () => [],
      branches: async () => ({ current: "main", branches: ["main"] }),
      open: async () => {
        throw new Error("a revisão só existe no app Electron");
      },
      reject: async () => {
        throw new Error("a revisão só existe no app Electron");
      },
      fix: async () => {
        throw new Error("a revisão só existe no app Electron");
      },
      pullRequests: async () => {
        throw new Error("os pull requests do GitHub só funcionam no app Electron");
      },
      agentReview: async () => {
        throw new Error("a revisão por agente só funciona no app Electron");
      },
      submitReview: async () => {
        throw new Error("enviar ao GitHub só funciona no app Electron");
      },
    },
    workspace: {
      integrate: async () => ({ ok: false, message: "worktrees não existem no modo navegador (use o app Electron)" }),
      discard: async () => ({ ok: false, message: "worktrees não existem no modo navegador (use o app Electron)" }),
      reveal: async () => {
        throw new Error("indisponível no modo navegador");
      },
    },
    history: {
      list: async () =>
        [...runs.values()]
          .map((r) => ({ ...r.summary, status: r.summary.status === "running" && activeRunId !== r.summary.id ? ("interrupted" as const) : r.summary.status }))
          .reverse(),
      events: async (runId) => [...(runs.get(runId)?.events ?? [])],
    },
    triggers: {
      list: async () => [...simTriggers.values()],
      async activate(graphArg, nodeId) {
        const graph = parseGraph(graphArg);
        const node = graph.nodes.find((n) => n.id === nodeId);
        if (node?.type !== "trigger") throw new Error("este bloco não é um gatilho");
        const problem = triggerProblem(node);
        if (problem) throw new Error(problem);
        const id = `${graph.id}:${node.id}`;
        const next = nextRun(node, Date.now());
        simTriggers.set(id, {
          id,
          graphId: graph.id,
          nodeId: node.id,
          pipeline: graph.name,
          cwd: (node as { cwd?: string }).cwd ?? "",
          name: node.label ?? node.id,
          summary: describeTrigger(node),
          kind: node.kind,
          enabled: true,
          nextRunAt: next ? new Date(next).toISOString() : null,
          lastRunAt: null,
          lastRunId: null,
          lastStatus: null,
          lastError: null,
          webhookUrl: node.kind === "webhook" ? "http://127.0.0.1:47821/gatilho/simulado" : null,
          fingerprint: graphFingerprint(graph),
        });
        return [...simTriggers.values()];
      },
      async setEnabled(id, enabled) {
        const t = simTriggers.get(id);
        if (t) simTriggers.set(id, { ...t, enabled });
        return [...simTriggers.values()];
      },
      async remove(id) {
        simTriggers.delete(id);
        return [...simTriggers.values()];
      },
      runNow: async () => undefined,
      onChange: () => () => undefined,
      onFired: () => () => undefined,
    },
    agents: {
      list: async () => [...simAgents.values()].reverse(),
      async save(input) {
        if (!input.name.trim()) throw new Error("dê um nome ao agente");
        const id = input.id ?? crypto.randomUUID();
        const profile: AgentProfile = { ...input, id, cwd: input.cwd.trim() || "(simulado) Documentos\\Malha\\agentes", createdAt: simAgents.get(id)?.createdAt ?? new Date().toISOString() };
        simAgents.set(id, profile);
        return profile;
      },
      remove: async (id) => void simAgents.delete(id),
    },
    usage: {
      plans: async () => {
        const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
        return {
          claude: { available: true, signedIn: true, plan: "max", version: null, problem: null, models: [], windows: [{ minutes: 300, usedPercent: 6, resetsAt: inDays(0.1) }, { minutes: 10080, usedPercent: 31, resetsAt: inDays(4.2) }] },
          codex: {
            available: true,
            signedIn: true,
            plan: "free",
            version: "0.166.0",
            problem: null,
            windows: [{ minutes: 43200, usedPercent: 12, resetsAt: inDays(11) }],
            models: [{ id: "gpt-exemplo", name: "GPT Exemplo", description: "Modo navegador: lista de exemplo.", isDefault: true }],
          },
          readAt: new Date().toISOString(),
        };
      },
      activity: async () => {
        const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
        const wave = (i: number, base: number) => Math.round(base * (0.25 + Math.abs(Math.sin(i * 0.9)) * (i % 7 > 4 ? 0.2 : 1)));
        return {
          claude: Array.from({ length: 30 }, (_, i) => ({ date: day(i), model: i % 3 ? "claude-opus-5-5" : "claude-sonnet-5-5", input: wave(i, 1_800_000), output: wave(i, 400_000), cacheRead: wave(i, 90_000_000), responses: wave(i, 300) })),
          codex: Array.from({ length: 6 }, (_, i) => ({ date: day(i * 2), model: "gpt-exemplo", input: wave(i, 90_000), output: wave(i, 8_000), cacheRead: wave(i, 300_000), responses: wave(i, 20) })),
          conversations: [...simAgents.values()].map((a, i) => ({ graphId: `agente-${a.id}`, name: a.name, requests7: 3 + i, requests30: 9 + i, cost7: 0.4, cost30: 1.2 })),
          readAt: new Date().toISOString(),
        };
      },
    },
    chat: {
      list: async (graphId) => [...chats.values()].map((c) => c.summary).filter((c) => c.graphId === graphId).reverse(),
      async create(args) {
        const now = new Date().toISOString();
        const id = crypto.randomUUID();
        const summary: ConversationSummary = {
          id,
          graphId: args.graphId,
          title: "Nova conversa",
          cwd: args.cwd,
          workCwd: args.cwd,
          branch: args.isolate ? `malha/chat-${id.slice(0, 8)}` : null,
          costUsd: 0,
          state: "active",
          createdAt: now,
          updatedAt: now,
          busy: false,
        };
        chats.set(id, { summary, messages: [] });
        return summary;
      },
      messages: async (id) => [...chatOf(id).messages],
      async send(args) {
        if (activeRunId) throw new Error("já existe uma execução em andamento");
        const c = chatOf(args.conversationId);
        const graph = parseGraph(args.graph);
        const plan = planTurn(graph, args.text, c.summary.costUsd);
        if (!plan.ok) throw new Error(plan.reason);
        if (c.messages.length === 0) c.summary.title = conversationTitle(args.text);
        const message = pushMessage(c, { role: "user", text: args.text.trim(), runId: null, costUsd: 0, status: null });
        const runId = crypto.randomUUID();
        c.summary.busy = true;
        begin({ graph: plan.graph, task: plan.task, cwd: c.summary.workCwd }, runId, plan.graph, undefined, () => {
          const reply = replyOf(graph, runs.get(runId)?.events ?? []);
          const status = reply.status === "running" ? "failed" : reply.status;
          const msg = pushMessage(c, { role: "assistant", text: reply.text, runId, costUsd: reply.costUsd, status, steps: reply.steps, calls: reply.calls });
          c.summary = { ...c.summary, busy: false, costUsd: c.summary.costUsd + reply.costUsd, updatedAt: msg.ts };
          chatCbs.forEach((cb) => cb({ conversationId: c.summary.id, message: msg, conversation: c.summary }));
        });
        return { runId, message, conversation: { ...c.summary } };
      },
      async cancel() {
        cancelled = true;
      },
      async integrate(id) {
        const c = chatOf(id);
        c.summary = { ...c.summary, state: "integrated" };
        return { ok: true, message: "(simulado) integrado" };
      },
      async discard(id) {
        const c = chatOf(id);
        c.summary = { ...c.summary, state: "discarded" };
        return { ok: true, message: "(simulado) descartado" };
      },
      reveal: async () => undefined,
      note: async (_id, nodeId, text) => (simNotes.set(nodeId, [...(simNotes.get(nodeId) ?? []), text.trim()]), simPending()),
      notes: async () => simPending(),
      onEvent: (cb) => (chatCbs.add(cb), () => void chatCbs.delete(cb)),
    },
    run: {
      async start(args) {
        const graph = resolveAgentRefs(parseGraph(args.graph), (id) => simAgents.get(id)); // mesma validação do processo principal
        const runId = crypto.randomUUID();
        begin(args, runId, graph);
        return { runId };
      },
      async resume(args) {
        const sim = runs.get(args.runId);
        if (!sim) throw new Error("run não encontrada no histórico");
        if (activeRunId) throw new Error("já existe uma execução em andamento");
        const graph = parseGraph(args.graph);
        if (graph.id !== sim.summary.graphId) throw new Error(`a run é do pipeline "${sim.summary.graphId}", mas o aberto no editor é "${graph.id}"`);
        const check = reconstructRunState(graph, sim.events);
        if (!check.ok) throw new Error(`não dá para retomar: ${check.reason}`);
        begin({ graph, task: check.state.task, cwd: check.state.cwd }, args.runId, graph, check.state);
        return { runId: args.runId };
      },
      async cancel() {
        cancelled = true;
        pendingGate?.({ approved: false });
        pendingPermissions.forEach((resolve) => resolve({ allow: false }));
        pendingPermissions.clear();
      },
      async active() {
        const sim = activeRunId ? runs.get(activeRunId) : undefined;
        return sim ? [{ runId: sim.summary.id, graphId: sim.summary.graphId, name: sim.summary.graphId, labels: {}, task: sim.summary.task, cwd: sim.summary.cwd, startedAt: sim.summary.startedAt, waiting: 0 }] : [];
      },
      onActiveChanged: () => () => {},
      async graph() {
        return null;
      },
      onEvent: (cb) => (eventCbs.add(cb), () => void eventCbs.delete(cb)),
      onGate: (cb) => (gateCbs.add(cb), () => void gateCbs.delete(cb)),
      onPermission: (cb) => (permissionCbs.add(cb), () => void permissionCbs.delete(cb)),
      async respondPermission(_runId, requestId, answer) {
        pendingPermissions.get(requestId)?.(answer);
        pendingPermissions.delete(requestId);
      },
      async respondGate(_runId, _nodeId, decision) {
        pendingGate?.(decision);
        pendingGate = null;
      },
    },
  };
}
