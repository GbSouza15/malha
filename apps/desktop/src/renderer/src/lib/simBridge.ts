import type { CheckResult, GateDecision, GateRequest, NodeChanges, ResumeState, RunEvent } from "@malha/engine/types";
import { reconstructRunState } from "@malha/engine/replay";
import { expandReviews } from "@malha/engine/review-loop";
import { conversationTitle, planTurn, replyOf, resolveAgentRefs, type AgentProfile } from "@malha/conversation";
import { isReviewEdgeId, parseGraph, type Graph } from "@malha/graph-schema";
import type {
  ChatEvent,
  ReceiptEvent,
  ProcInfo,
  ChatMessage,
  ConversationSummary,
  MalhaApi,
  PermissionAnswer,
  PermissionPrompt,
  Project,
  RecentPipeline,
  RunSummary,
  StartRunArgs,
  ActiveRunInfo,
} from "../../../shared/api";
import { checkCompat, type CompatId } from "../../../shared/providers";
import { checkEmailConfig, type EmailConfig, type EmailStatus } from "../../../shared/email";
import { checkConnectors, checkReceiptKinds, checkTeam, type BrowserState, type CatalogEntry, type TelegramIncoming, type TelegramStatus } from "../../../shared/api";
import { cleanLessonInput, type Lesson } from "../../../shared/lessons";
import { checkInputs, checkManifest, type ActionManifest, type ActionPublic } from "../../../shared/actions";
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
  // A lista "rodando agora" (com o que espera por você), como o main manda à barra de sessões.
  const activeCbs = new Set<(list: ActiveRunInfo[]) => void>();
  const runConversation = new Map<string, string>();
  const activeList = (): ActiveRunInfo[] => {
    const sim = activeRunId ? runs.get(activeRunId) : undefined;
    if (!sim) return [];
    const conversationId = runConversation.get(sim.summary.id);
    return [{ runId: sim.summary.id, graphId: sim.summary.graphId, name: sim.summary.graphId, labels: {}, task: sim.summary.task, cwd: sim.summary.cwd, startedAt: sim.summary.startedAt, waiting: pendingPermissions.size + (pendingGate ? 1 : 0), ...(conversationId ? { conversationId } : {}) }];
  };
  const activeChanged = () => queueMicrotask(() => activeCbs.forEach((cb) => cb(activeList())));

  const getPath = (v: unknown, path: string): unknown =>
    path.split(".").reduce<unknown>((cur, k) => (cur && typeof cur === "object" ? (cur as Record<string, unknown>)[k] : undefined), v);

  // Recados para os agentes (modo conversa): entregues quando o agente começa.
  const simNotes = new Map<string, string[]>();
  const simUndone = new Set<string>();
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
      activeChanged();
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
          activeChanged();
        });
        emit({ type: "permission.resolved", nodeId: node.id, visit, ...ask, allowed: answer.allow });
      }

      // Quem pode chamar outros (o Dev do time): fala ao vivo, recebe mensagens no meio do trabalho e chama o último.
      const callees = node.type === "agent" ? graph.edges.filter((e) => e.from === node.id && e.kind === "call").map((e) => e.to) : [];
      let finalText: string | undefined;
      if (node.type === "agent" && callees.length) {
        const deliverNotes = () => {
          const notes = simNotes.get(node.id) ?? [];
          simNotes.delete(node.id);
          for (const text of notes) emit({ type: "note.delivered", nodeId: node.id, visit, text });
          return notes;
        };
        const say = (text: string) => emit({ type: "node.progress", nodeId: node.id, visit, kind: "text", text });
        await sleep(300);
        say("Vou olhar o projeto e fazer a mudança.");
        let heard: string[] = [];
        for (const text of ["Read README.md", "Grep slugify", "Read src/slugify.js", "Edit src/slugify.js", "Bash npm test"]) {
          await sleep(900);
          emit({ type: "node.progress", nodeId: node.id, visit, kind: "tool", text });
          heard = [...heard, ...deliverNotes()];
        }
        if (heard.length) say(`Entendi: ${heard.at(-1)} Ajustei isso também.`);
        const callee = graph.nodes.find((n) => n.id === callees.at(-1))!;
        const callId = `call:${visit}`;
        await sleep(300);
        emit({ type: "call.started", callId, from: node.id, to: callee.id, request: "Confira a mudança em src/slugify.js: trata acentos; npm test passou." });
        emit({ type: "node.started", nodeId: callee.id, visit: 1, branch: callId });
        for (const text of ["Bash git diff", "Read src/slugify.js"]) {
          await sleep(400);
          emit({ type: "node.progress", nodeId: callee.id, visit: 1, kind: "tool", text, branch: callId });
        }
        const verdict = "(simulado) A mudança faz o que o pedido diz e o teste cobre \"ação\". APROVADO";
        emit({ type: "node.finished", nodeId: callee.id, visit: 1, output: { text: verdict }, costUsd: 0.02, durationMs: 800, branch: callId });
        emit({ type: "call.finished", callId, from: node.id, to: callee.id, ok: true, result: verdict });
        await sleep(300);
        finalText = "(simulado) Pronto: src/slugify.js agora remove acentos antes de trocar espaços, com um teste para \"ação\". `npm test` passou e o Revisor aprovou.";
        say(finalText);
      } else if (node.type === "agent") {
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
            : { text: finalText ?? `(simulado) ${node.role} executou` };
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
          activeChanged();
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
    activeChanged();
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
  const simActions = new Map<string, ActionPublic>();
  // Telegram simulado: o pareamento acontece sozinho em 4 s; window.__simTelegram("texto") faz de conta que chegou
  // uma mensagem do celular; o que o Malha mandaria ao Telegram aparece no console.
  let tg: TelegramStatus = { configured: false, bot: null, owner: null, pairing: null, projectId: null, enabled: true, state: "off", error: null };
  const tgStatusCbs = new Set<(s: TelegramStatus) => void>();
  const tgIncomingCbs = new Set<(m: TelegramIncoming) => void>();
  const tgSet = (next: Partial<TelegramStatus>) => {
    tg = { ...tg, ...next };
    if (!tg.projectId || !simProjects.has(tg.projectId)) tg = { ...tg, projectId: [...simProjects.keys()][0] ?? null };
    for (const cb of tgStatusCbs) cb(tg);
    return tg;
  };
  const tgPair = () => {
    const code = String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
    const s = tgSet({ pairing: { code, expiresAt: new Date(Date.now() + 600_000).toISOString(), link: `https://t.me/${tg.bot!.username}?start=${code}` } });
    setTimeout(() => {
      if (tg.pairing?.code === code) tgSet({ pairing: null, owner: { name: "Você (simulado)", username: "voce" } });
    }, 4_000);
    return s;
  };
  (window as unknown as { __simTelegram?: (text: string) => void }).__simTelegram = (text: string) => {
    tgSet({});
    if (!tg.owner || !tg.projectId) return console.warn("[telegram simulado] pareie e crie um projeto primeiro");
    for (const cb of tgIncomingCbs) cb({ text, projectId: tg.projectId, forwarded: false });
  };
  // Catálogo simulado: duas Ações de exemplo; publicar daqui entra como "suas".
  const catalogSeed: Array<{ manifest: ActionManifest; installs: number; verified: boolean; mine?: boolean }> = [
    {
      verified: true,
      installs: 1280,
      manifest: checkManifest({
        format: 1,
        id: "github-issue",
        name: "Abrir issue no GitHub",
        description: "Abre uma issue num repositório do GitHub com título e texto.",
        version: "1.1.0",
        author: "equipe-exemplo",
        sends: true,
        hosts: ["api.github.com"],
        inputs: [
          { name: "repo", label: "Repositório (dono/nome)", type: "text", required: true },
          { name: "titulo", label: "Título", type: "text", required: true },
          { name: "texto", label: "Texto", type: "text" },
        ],
        credentials: [{ name: "token", label: "Token do GitHub" }],
        request: {
          method: "POST",
          url: "https://api.github.com/repos/{{input.repo}}/issues",
          headers: { Authorization: "Bearer {{cred.token}}", Accept: "application/vnd.github+json" },
          body: { title: "{{input.titulo}}", body: "{{input.texto}}" },
        },
        outputs: { numero: "number", endereco: "html_url" },
      }),
    },
    {
      verified: false,
      installs: 42,
      manifest: checkManifest({
        format: 1,
        id: "clima-agora",
        name: "Clima agora",
        description: "Lê a temperatura atual de uma cidade (só leitura, não envia nada).",
        version: "0.3.0",
        author: "ana",
        sends: false,
        hosts: ["api.open-meteo.com"],
        inputs: [
          { name: "lat", label: "Latitude", type: "number", required: true },
          { name: "lon", label: "Longitude", type: "number", required: true },
        ],
        request: { method: "GET", url: "https://api.open-meteo.com/v1/forecast?latitude={{input.lat}}&longitude={{input.lon}}&current=temperature_2m" },
        outputs: { temperatura: "current.temperature_2m" },
      }),
    },
  ];
  const simCatalog = new Map(catalogSeed.map((c) => [c.manifest.id, { ...c, updatedAt: "2026-11-28T12:00:00.000Z", hidden: false }]));
  const catalogEntryOf = (c: { manifest: ActionManifest; installs: number; verified: boolean; updatedAt: string; hidden: boolean; mine?: boolean }, mine = false): CatalogEntry => ({
    id: c.manifest.id,
    name: c.manifest.name,
    description: c.manifest.description,
    version: c.manifest.version,
    author: c.manifest.author ?? null,
    sends: c.manifest.sends,
    hosts: c.manifest.hosts,
    installs: c.installs,
    verified: c.verified,
    updatedAt: c.updatedAt,
    ...(mine ? { hidden: c.hidden } : {}),
  });

  const simAgents = new Map<string, AgentProfile>();
  const simTriggers = new Map<string, TriggerStatus>();
  // Conversas em memória (modo navegador).
  const chats = new Map<string, { summary: ConversationSummary; messages: ChatMessage[] }>();
  // O app e o terminal simulados: linhas que chegam aos poucos.
  const simProcs = new Map<string, ProcInfo>();
  const simOutCbs = new Set<(e: { id: string; lines: string[]; url?: string }) => void>();
  const simExitCbs = new Set<(e: { id: string; exitCode: number | null }) => void>();
  const simProc = (projectId: string, kind: ProcInfo["kind"], command: string): ProcInfo => {
    const p: ProcInfo = { id: crypto.randomUUID(), projectId, kind, command, running: true, exitCode: null, url: null, startedAt: new Date().toISOString(), lines: [] };
    simProcs.set(p.id, p);
    return p;
  };
  const simSay = (p: ProcInfo, lines: string[], afterMs: number, exitCode?: number) => {
    setTimeout(() => {
      if (!p.running) return;
      p.lines.push(...lines);
      const url = lines.map((l) => /http:\/\/localhost:\d+\//.exec(l)?.[0]).find(Boolean);
      if (url) p.url = url;
      simOutCbs.forEach((cb) => cb({ id: p.id, lines, ...(p.url ? { url: p.url } : {}) }));
      if (exitCode !== undefined) {
        p.running = false;
        p.exitCode = exitCode;
        simExitCbs.forEach((cb) => cb({ id: p.id, exitCode }));
      }
    }, afterMs);
  };
  const chatCbs = new Set<(e: ChatEvent) => void>();
  const receiptCbs = new Set<(e: ReceiptEvent) => void>();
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
  let sim: { provider: "api" | "claude-code" | "compat"; compat?: { id: CompatId; baseUrl: string; model: string }; compatKey?: string | null; model: string; key: string | null; sonarUrl: string; sonarBranches: boolean; sonarQueue: boolean; sonarToken: string | null; look: "default" | "ascii" } = {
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
    availableProviders: ["api", "claude-code", "compat"] as Array<"api" | "claude-code" | "compat">,
    compat: sim.compat ? { ...sim.compat, hasKey: !!sim.compatKey || sim.compat.id === "ollama", keyHint: sim.compatKey ? `…${sim.compatKey.slice(-4)}` : null } : null,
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

  // No navegador não há servidor de catálogo: o app se comporta como o instalado sem servidor (sem conta).
  const noServer = { ok: false as const, message: "O modo navegador não tem servidor de catálogo." };
  const localStatus = { configured: false, signedIn: false, email: null, server: null };

  return {
    account: {
      status: async () => localStatus,
      signup: async () => ({ ok: false as const, message: noServer.message }),
      login: async () => ({ ok: false as const, message: noServer.message }),
      logout: async () => localStatus,
      onChange: () => () => undefined,
    },
    templates: { remote: async () => [] },
    settings: {
      get: async () => simSettings(),
      update: async (patch) => {
        const { compat, ...rest } = patch;
        sim = { ...sim, ...rest, ...(compat ? { compat: checkCompat(compat), compatKey: sim.compat?.id === compat.id ? sim.compatKey : null } : {}) };
        return simSettings();
      },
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
      setCompatKey: async (key) => ((sim = { ...sim, compatKey: key.trim() }), simSettings()),
      clearCompatKey: async () => ((sim = { ...sim, compatKey: null }), simSettings()),
      compatModels: async (input) => (input.id === "openrouter" ? ["anthropic/claude-sonnet-4.5", "deepseek/deepseek-chat", "google/gemini-2.5-pro", "openai/gpt-5", "qwen/qwen3-coder"] : input.id === "ollama" ? ["qwen3-coder:30b", "gpt-oss:20b"] : []),
      testCompat: async () => ({ ok: false as const, reason: "o modo navegador não fala com provedores" }),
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
    actions: {
      list: async () => [...simActions.values()],
      async install(manifest, origin) {
        const m = checkManifest(manifest);
        const prev = simActions.get(m.id);
        // Como o app: mesmos endereços mantêm as credenciais; endereços novos descartam.
        const sameHosts = !!prev && prev.manifest.hosts.join(" ") === m.hosts.join(" ");
        const missing = m.credentials.map((c) => c.name).filter((n) => !sameHosts || prev!.missing.includes(n) || !prev!.manifest.credentials.some((c) => c.name === n));
        const a: ActionPublic = {
          manifest: m,
          installedAt: prev?.installedAt ?? new Date().toISOString(),
          confirm: prev?.confirm ?? true,
          missing,
          ...(origin === "catalog" ? { origin } : prev?.origin ? { origin: prev.origin } : {}),
        };
        simActions.set(m.id, a);
        if (origin === "catalog") {
          const c = simCatalog.get(m.id);
          if (c) c.installs++;
        }
        return a;
      },
      async setCredentials(id, values) {
        const a = simActions.get(id);
        if (!a) throw new Error("Ação não instalada");
        const next = { ...a, missing: a.missing.filter((n) => !values[n]?.trim()) };
        simActions.set(id, next);
        return next;
      },
      async setConfirm(id, confirm) {
        const a = simActions.get(id);
        if (!a) throw new Error("Ação não instalada");
        const next = { ...a, confirm };
        simActions.set(id, next);
        return next;
      },
      remove: async (id) => void simActions.delete(id),
      async test(id, inputs) {
        const a = simActions.get(id);
        if (!a) throw new Error("Ação não instalada");
        checkInputs(a.manifest, inputs);
        await sleep(600);
        return { ok: true, status: 200, outputs: Object.fromEntries(Object.keys(a.manifest.outputs ?? {}).map((k, i) => [k, String(1000 + i)])), body: "{}", durationMs: 412 };
      },
      async manifest(id) {
        const a = simActions.get(id);
        if (!a) throw new Error("Ação não instalada");
        return a.manifest;
      },
    },
    catalog: {
      async list(query) {
        await sleep(250);
        const q = query.trim().toLowerCase();
        return [...simCatalog.values()]
          .filter((c) => !c.hidden && (!q || `${c.manifest.id} ${c.manifest.name} ${c.manifest.description}`.toLowerCase().includes(q)))
          .sort((a, b) => Number(b.verified) - Number(a.verified) || b.installs - a.installs)
          .map((c) => catalogEntryOf(c));
      },
      async get(id) {
        await sleep(200);
        const c = simCatalog.get(id);
        if (!c || c.hidden) throw new Error("Ação não encontrada no catálogo.");
        return { entry: catalogEntryOf(c), manifest: checkManifest(JSON.parse(JSON.stringify(c.manifest))) };
      },
      async publish(actionId) {
        const a = simActions.get(actionId);
        if (!a) throw new Error("Ação não instalada");
        const prev = simCatalog.get(actionId);
        if (prev && !prev.mine) throw new Error("Já existe uma Ação com este id no catálogo, de outra pessoa. Troque o id.");
        if (prev && prev.manifest.version === a.manifest.version) throw new Error(`A versão ${a.manifest.version} já foi publicada. Aumente a versão para publicar de novo.`);
        const next = { manifest: a.manifest, installs: prev?.installs ?? 0, verified: false, mine: true, hidden: false, updatedAt: new Date().toISOString() };
        simCatalog.set(actionId, next);
        return catalogEntryOf(next, true);
      },
      async unpublish(id) {
        const c = simCatalog.get(id);
        if (!c?.mine) throw new Error("Ação não encontrada no catálogo.");
        simCatalog.delete(id);
      },
      mine: async () => [...simCatalog.values()].filter((c) => c.mine).map((c) => catalogEntryOf(c, true)),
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
      async setTeam(id, team) {
        const p = simProjects.get(id);
        if (!p) throw new Error("projeto não encontrado");
        const { team: _old, ...rest } = p as Project;
        const next: Project = team === null ? rest : { ...rest, team: checkTeam(team) };
        simProjects.set(id, next);
        return next;
      },
      checks: async () => [
        { kind: "types" as const, command: "npm run typecheck" },
        { kind: "tests" as const, command: "npm test" },
      ],
      async setActions(id, actionIds) {
        const p = simProjects.get(id);
        if (!p) throw new Error("projeto não encontrado");
        const { actions: _old, ...rest } = p as Project;
        const list = actionIds.filter((x) => simActions.has(x));
        const next: Project = list.length ? { ...rest, actions: list } : rest;
        simProjects.set(id, next);
        return next;
      },
      async setConnectors(id, connectors) {
        const p = simProjects.get(id);
        if (!p) throw new Error("projeto não encontrado");
        const { connectors: _old, ...rest } = p as Project;
        const list = checkConnectors(connectors);
        const next: Project = list.length ? { ...rest, connectors: list } : rest;
        simProjects.set(id, next);
        return next;
      },
      async setChecks(id, kinds) {
        const p = simProjects.get(id);
        if (!p) throw new Error("projeto não encontrado");
        const { checks: _old, ...rest } = p as Project;
        const list = checkReceiptKinds(kinds);
        const next: Project = list.length ? { ...rest, checks: list } : rest;
        simProjects.set(id, next);
        return next;
      },
      files: async (_id, query) =>
        ["README.md", "package.json", "src/slugify.js", "src/slugify.test.js", "src/index.js", "docs/guia.md"].filter((f) => f.toLowerCase().includes(query.toLowerCase())),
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
        runConversation.set(runId, c.summary.id);
        c.summary.busy = true;
        const startedAt = Date.now();
        const checks = args.checks ?? [];
        begin({ graph: plan.graph, task: plan.task, cwd: c.summary.workCwd }, runId, plan.graph, undefined, () => {
          const reply = replyOf(graph, runs.get(runId)?.events ?? []);
          const status = reply.status === "running" ? "failed" : reply.status;
          const durationMs = Date.now() - startedAt;
          const checking = checks.length > 0 && status === "completed";
          const msg = pushMessage(c, { role: "assistant", text: reply.text, runId, costUsd: reply.costUsd, status, steps: reply.steps, calls: reply.calls, receipt: { durationMs, ...(checking ? { checking: true } : {}) } });
          // As conferências simuladas: tipos passam; os testes passam (antes, falhavam) — para ver o "consertou".
          if (checking) {
            setTimeout(() => {
              const receipt = {
                durationMs,
                checks: checks.map((kind) =>
                  kind === "tests"
                    ? { kind, command: "npm test", ok: true, before: false, durationMs: 2400, metrics: { passed: 42 } }
                    : { kind, command: kind === "types" ? "npm run typecheck" : "npm run lint", ok: true, before: true, durationMs: 1800 },
                ),
              };
              msg.receipt = receipt;
              receiptCbs.forEach((cb) => cb({ conversationId: c.summary.id, seq: msg.seq, receipt }));
            }, 1500);
          }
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
      // Todo pedido simulado "mudou" os arquivos de exemplo; desfazer só marca.
      changes: async (_id, runId) => ({ changes: SAMPLE_CHANGES, canUndo: !simUndone.has(runId), undone: simUndone.has(runId) }),
      async undo(_id, runId) {
        if (simUndone.has(runId)) throw new Error("este pedido já foi desfeito");
        simUndone.add(runId);
        return { restored: SAMPLE_CHANGES.files.map((f) => f.path), kept: [] };
      },
      notes: async () => simPending(),
      pullRequest: async () => {
        throw new Error("o pull request só existe no app Electron");
      },
      prStatus: async () => null,
      prFeedback: async () => {
        throw new Error("o pull request só existe no app Electron");
      },
      prPush: async () => {
        throw new Error("o pull request só existe no app Electron");
      },
      onEvent: (cb) => (chatCbs.add(cb), () => void chatCbs.delete(cb)),
      onReceipt: (cb) => (receiptCbs.add(cb), () => void receiptCbs.delete(cb)),
    },
    // Sem Electron não há página: o navegador simulado só guarda o endereço.
    browser: (() => {
      let st: BrowserState = { alive: false, url: "", title: "", loading: false, canGoBack: false, canGoForward: false, agent: null, notice: null };
      const subs = new Set<(s: BrowserState) => void>();
      const set = (patch: Partial<BrowserState>) => {
        st = { ...st, ...patch };
        subs.forEach((cb) => cb(st));
        return st;
      };
      return {
        state: async () => st,
        place: async () => undefined,
        async open(url: string) {
          const target = /^https?:\/\//i.test(url) ? url : /\s/.test(url) || !url.includes(".") ? `https://duckduckgo.com/?q=${encodeURIComponent(url)}` : `https://${url}`;
          return set({ alive: true, url: target, title: target, canGoBack: st.alive });
        },
        back: async () => undefined,
        forward: async () => undefined,
        reload: async () => undefined,
        clearData: async () => void set({ notice: "logins e cookies apagados (simulado)" }),
        onState(cb: (s: BrowserState) => void) {
          subs.add(cb);
          return () => subs.delete(cb);
        },
      };
    })(),
    // E-mail simulado: guarda a configuração; a senha só "existe" (a tela nunca a recebe de volta).
    email: (() => {
      let st: EmailStatus = { configured: false, config: null, hasPassword: false, secureStorage: true };
      return {
        status: async () => st,
        async save(config: unknown, password?: string) {
          const cfg: EmailConfig = checkEmailConfig(config);
          const same = st.config?.user === cfg.user && st.config.imap.host === cfg.imap.host;
          st = { ...st, configured: true, config: cfg, hasPassword: Boolean(password?.trim()) || (same && st.hasPassword) };
          return st;
        },
        async test(config: unknown, password?: string) {
          try {
            checkEmailConfig(config);
          } catch (err) {
            return { ok: false as const, reason: err instanceof Error ? err.message : String(err) };
          }
          await sleep(600);
          if (!password?.trim() && !st.hasPassword) return { ok: false as const, reason: "falta a senha de app" };
          return { ok: true as const };
        },
        remove: async () => (st = { ...st, configured: false, config: null, hasPassword: false }),
      };
    })(),
    telegram: {
      status: async () => tgSet({}),
      async setToken(token) {
        if (!/^\d{5,15}:[A-Za-z0-9_-]{30,60}$/.test(token.trim())) throw new Error("Isso não parece um token de bot. Ele tem o formato 123456789:AA… e vem do @BotFather.");
        await sleep(500);
        tgSet({ configured: true, bot: { username: "malha_teste_bot", name: "Malha teste" }, owner: null, state: "online", enabled: true });
        return tgPair();
      },
      pair: async () => tgPair(),
      unpair: async () => (tgSet({ owner: null }), tgPair()),
      remove: async () => tgSet({ configured: false, bot: null, owner: null, pairing: null, state: "off" }),
      setEnabled: async (on) => tgSet({ enabled: on, state: on ? "online" : "off" }),
      async setProject(projectId) {
        if (!simProjects.has(projectId)) throw new Error("projeto não encontrado");
        return tgSet({ projectId });
      },
      notify: async (text) => console.info("[telegram simulado] →", text),
      onStatus(cb) {
        tgStatusCbs.add(cb);
        return () => tgStatusCbs.delete(cb);
      },
      onIncoming(cb) {
        tgIncomingCbs.add(cb);
        return () => tgIncomingCbs.delete(cb);
      },
    },
    console: {
      list: async (projectId) => [...simProcs.values()].filter((p) => p.projectId === projectId).map((p) => ({ ...p, lines: [...p.lines] })),
      appCommand: async () => "npm run dev",
      async startApp(projectId) {
        if ([...simProcs.values()].some((p) => p.projectId === projectId && p.kind === "app" && p.running)) throw new Error("o app deste projeto já está rodando");
        const p = simProc(projectId, "app", "npm run dev");
        simSay(p, ["> loja@1.0.0 dev", "> vite", "", "  VITE v6.0.0  ready in 312 ms", "", "  ➜  Local:   http://localhost:5173/"], 400);
        return { ...p, lines: [] };
      },
      async run(projectId, command) {
        const p = simProc(projectId, "cmd", command);
        simSay(p, [`(simulado) ${command}`, "pronto"], 300, 0);
        return { ...p, lines: [] };
      },
      async stop(id) {
        const p = simProcs.get(id);
        if (!p) return;
        if (!p.running) return void simProcs.delete(id);
        p.running = false;
        p.exitCode = 1;
        simExitCbs.forEach((cb) => cb({ id, exitCode: 1 }));
      },
      openUrl: async () => {
        throw new Error("abrir o navegador só existe no app Electron");
      },
      openEditor: async () => {
        throw new Error("abrir o VS Code só existe no app Electron");
      },
      onOutput: (cb) => (simOutCbs.add(cb), () => void simOutCbs.delete(cb)),
      onExit: (cb) => (simExitCbs.add(cb), () => void simExitCbs.delete(cb)),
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
        return activeList();
      },
      onActiveChanged: (cb) => (activeCbs.add(cb), () => void activeCbs.delete(cb)),
      async graph() {
        return null;
      },
      onEvent: (cb) => (eventCbs.add(cb), () => void eventCbs.delete(cb)),
      onGate: (cb) => (gateCbs.add(cb), () => void gateCbs.delete(cb)),
      onPermission: (cb) => (permissionCbs.add(cb), () => void permissionCbs.delete(cb)),
      async respondPermission(_runId, requestId, answer) {
        pendingPermissions.get(requestId)?.(answer);
        pendingPermissions.delete(requestId);
        activeChanged();
      },
      async respondGate(_runId, _nodeId, decision) {
        pendingGate?.(decision);
        pendingGate = null;
        activeChanged();
      },
    },
  };
}
