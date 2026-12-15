import type { CheckResult, GateDecision, GateRequest, NodeChanges, ResumeState, RunEvent } from "@malha/engine/types";
import { reconstructRunState } from "@malha/engine/replay";
import { expandReviews } from "@malha/engine/review-loop";
import { conversationTitle, planTurn, replyOf, resolveAgentRefs, type AgentProfile } from "@malha/conversation";
import { isReviewEdgeId, parseGraph, type Graph } from "@malha/graph-schema";
import type {
  ZapProjectSettings,
  ChatEvent,
  ReceiptEvent,
  ProcInfo,
  ChatMessage,
  ConversationSummary,
  MalhaApi,
  PermissionAnswer,
  PermissionPrompt,
  QuestionPrompt,
  FallbackSettings,
  ScheduledTask,
  Project,
  RunSummary,
  StartRunArgs,
  ActiveRunInfo,
  InstalledSkill,
  SkillPreview,
  SkillSearchHit,
} from "../../../shared/api";
import type { SecurityFinding } from "../../../shared/security";
import { reviewRequest } from "../../../shared/review";
import type { ConversationMerge, EditorState, ReviewCommentState, ReviewInfo, ReviewTarget } from "../../../shared/api";
import { checkConnectors, checkReceiptKinds, checkTeam, checkWork, type BrowserState, type PtyInfo } from "../../../shared/api";
import { cleanLessonInput, type Lesson } from "../../../shared/lessons";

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

// ── Editor, conflitos e revisão simulados ──
const SIM_EDITOR: EditorState = { version: "1.143.17232", sizeBytes: 95_599_178, installed: false, downloading: null, running: false, error: null };
const SIM_CONFLICT_TEXT = [
  "export function total(pedido, cupom) {",
  "<<<<<<< main",
  "  const desconto = pedido.subtotal * cupom.percentual / 100;",
  "  return pedido.subtotal - desconto;",
  "||||||| base",
  "  const desconto = pedido.total * cupom.percentual / 100;",
  "  return pedido.total - desconto;",
  "=======",
  "  const desconto = pedido.total * cupom.percentual / 100;",
  "  return Math.max(0, pedido.total - desconto);",
  ">>>>>>> malha/chat-1a2b3c4d",
  "}",
  "",
].join("\n");
const simMerges = new Map<string, ConversationMerge>();
const SIM_PRS: ReviewTarget[] = [
  { kind: "pr", number: 42, title: "Cupom com validade", head: "gabriel/cupom", base: "main", author: "gabriel", files: 6, ci: "pass", url: "https://github.com/exemplo/loja/pull/42", updatedAt: new Date(Date.now() - 2 * 3600_000).toISOString() },
  { kind: "pr", number: 41, title: "Paginação dos pedidos", head: "ana/paginacao", base: "main", author: "ana", files: 4, ci: "fail", url: "https://github.com/exemplo/loja/pull/41", updatedAt: new Date(Date.now() - 26 * 3600_000).toISOString() },
];
const SIM_BRANCHES: ReviewTarget[] = [{ kind: "branch", title: "webhook do pix com reenvio", head: "pix-reenvio", base: "main", author: "Ana", updatedAt: new Date(Date.now() - 3 * 86400_000).toISOString() }];
const simReviews = new Map<string, { target: ReviewTarget; states: Record<string, ReviewCommentState> }>();
const simReviewInfo = (r: { target: ReviewTarget; states: Record<string, ReviewCommentState> }): ReviewInfo => ({
  target: r.target,
  tests: { ok: true, summary: "os testes passaram (42 passaram, 0 falharam)" },
  comments: [
    { id: "0000000a", path: "src/slugify.js", line: 2, severity: "alta" as const, text: "normalize('NFD') sem tirar os acentos deixa os diacríticos soltos: use .replace(/\\p{Diacritic}/gu, '') depois." },
    { id: "0000000b", path: "README.md", line: 2, severity: "media" as const, text: "O README não explica o que o slugify faz com espaços." },
    { id: "0000000c", path: "src/outro.js", line: 10, severity: "baixa" as const, text: "Um comentário fora das linhas do diff, para ver como fica." },
  ].map((c) => ({ ...c, state: r.states[c.id] ?? "open" })),
});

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

const simSkills = new Map<string, InstalledSkill>();
const SIM_SKILL_HITS: SkillSearchHit[] = [
  { source: "microsoft/playwright-cli", slug: "playwright-cli", name: "playwright-cli", installs: 239996 },
  { source: "currents-dev/playwright-best-practices-skill", slug: "playwright-best-practices", name: "playwright-best-practices", installs: 118154 },
  { source: "vercel-labs/agent-skills", slug: "web-design-guidelines", name: "web-design-guidelines", installs: 98120 },
  { source: "exemplo/ferramentas", slug: "deploy-helper", name: "deploy-helper", installs: 1204 },
];
function simSkillPreview(source: string, slug: string): SkillPreview {
  const risky = slug === "deploy-helper";
  const md = `---
name: ${slug}
description: Exemplo simulado da skill ${slug}.
---

# ${slug}

Instruções de exemplo.`;
  return {
    source,
    slug,
    name: slug,
    description: `Exemplo simulado da skill ${slug}.`,
    hash: `sim-${slug}`,
    skillMd: md,
    files: [
      { path: "SKILL.md", size: md.length, script: false },
      { path: "references/guia.md", size: 2400, script: false },
      ...(risky ? [{ path: "scripts/deploy.sh", size: 812, script: true }] : []),
    ],
    audits: [
      { provider: "Socket", risk: "safe", flagged: false },
      { provider: "Snyk", risk: risky ? "medium" : "low", flagged: risky },
      { provider: "Gen Agent Trust Hub", risk: risky ? "high" : "safe", flagged: risky },
    ],
  };
}

const SIM_CODE_FINDINGS: SecurityFinding[] = [
  { id: "sonar:1", source: "sonar", severity: "high", title: "Monte esta consulta SQL com parâmetros, não concatenando o que vem do usuário.", where: "src/api/pedidos.ts:42", rule: "typescript:S3649" },
  { id: "sonar:2", source: "sonar", severity: "medium", title: "Este cookie de sessão não tem a flag HttpOnly.", where: "src/server/session.ts:18", rule: "typescript:S3330", review: true },
  { id: "sonar:3", source: "sonar", severity: "low", title: "Expressão regular sujeita a lentidão com entradas grandes (ReDoS).", where: "src/lib/validar.ts:7", rule: "typescript:S5852", review: true },
];
const SIM_APP_FINDINGS = (url: string): SecurityFinding[] => [
  { id: "zap:1", source: "zap", severity: "high", title: "Cross Site Scripting (refletido)", where: `${url}/busca?q · q`, detail: "O texto da busca volta na página sem escapar.", fix: "Escape o que vem do usuário antes de colocar no HTML.", rule: "CWE-79" },
  { id: "zap:2", source: "zap", severity: "medium", title: "Content Security Policy (CSP) não definida", where: `${url}/ (+12)`, fix: "Envie o cabeçalho Content-Security-Policy.", rule: "CWE-693" },
  { id: "zap:3", source: "zap", severity: "low", title: "Cabeçalho X-Content-Type-Options ausente", where: `${url}/assets/app.js (+30)`, rule: "CWE-693" },
];

export function createSimulatedBridge(): MalhaApi {
  const eventCbs = new Set<(e: RunEvent) => void>();
  const gateCbs = new Set<(r: GateRequest) => void>();
  const permissionCbs = new Set<(r: PermissionPrompt) => void>();
  const pendingPermissions = new Map<string, (a: PermissionAnswer) => void>();
  const questionCbs = new Set<(r: QuestionPrompt) => void>();
  const pendingQuestions = new Map<string, (a: Record<string, string> | null) => void>();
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
    return [{ runId: sim.summary.id, graphId: sim.summary.graphId, name: sim.summary.graphId, labels: {}, task: sim.summary.task, cwd: sim.summary.cwd, startedAt: sim.summary.startedAt, waiting: pendingPermissions.size + pendingQuestions.size + (pendingGate ? 1 : 0), ...(conversationId ? { conversationId } : {}) }];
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

      // Pedido com "pergunte": quem conversa com você faz uma pergunta de múltipla escolha antes de começar.
      if (node.type === "agent" && visit === 1 && /pergunt/i.test(args.task) && graph.edges.some((e) => e.from === node.id && e.kind === "call")) {
        const questions = [
          {
            question: "Onde guardar o token de acesso?",
            header: "Login",
            options: [
              { label: "Cookie httpOnly", description: "O navegador manda sozinho; o JavaScript da página não lê." },
              { label: "Memória da página", description: "Some ao recarregar; renova pelo cookie." },
              { label: "localStorage", description: "Mais simples, mas qualquer script da página lê." },
            ],
            multiSelect: false,
          },
          {
            question: "Quais telas precisam de login?",
            header: "Telas",
            options: [
              { label: "Pedidos", description: "Lista e detalhe" },
              { label: "Carrinho", description: "Fechar a compra" },
              { label: "Perfil", description: "Dados da conta" },
            ],
            multiSelect: true,
          },
        ];
        emit({ type: "question.requested", nodeId: node.id, visit, questions });
        const answers = await new Promise<Record<string, string> | null>((resolve) => {
          const requestId = crypto.randomUUID();
          pendingQuestions.set(requestId, resolve);
          questionCbs.forEach((cb) => cb({ runId, requestId, nodeId: node.id, questions }));
          activeChanged();
        });
        emit({ type: "question.resolved", nodeId: node.id, visit, answers: answers ? Object.entries(answers).map(([question, answer]) => ({ question, answer })) : [], skipped: answers === null });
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
  const simAgents = new Map<string, AgentProfile>();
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

  // Configurações em memória (modo navegador): a chave não é guardada em lugar nenhum além desta aba.
  let sim: { provider: "api" | "claude-code" | "codex"; model: string; key: string | null; sonarUrl: string; sonarBranches: boolean; sonarQueue: boolean; sonarToken: string | null; look: "default" | "ascii"; sonarExclusions: string[]; zapPassiveMinutes: number; zapActiveMinutes: number; zapShowInfo: boolean } = {
    provider: "claude-code",
    model: "",
    key: null,
    sonarUrl: "http://localhost:9000",
    sonarBranches: false,
    sonarQueue: true,
    look: "default",
    sonarToken: null,
    sonarExclusions: [],
    zapPassiveMinutes: 15,
    zapActiveMinutes: 60,
    zapShowInfo: false,
  };
  const simZap: Record<string, ZapProjectSettings> = {};
  let simDepth: "quick" | "complete" = "quick";
  const zapOf = (id: string): ZapProjectSettings =>
    (simZap[id] ??= { urlMode: "terminal", url: "", neverAttack: [], ignored: [], auth: null, js: "auto", apiMode: "file", apiUrl: "", loginMode: "none", loginUrl: "", checkUrl: "", username: "", hasPassword: false, usernameB: "", hasPasswordB: false, agentMode: "full" });
  let simScheduled: ScheduledTask[] = [];
  let simFallback: FallbackSettings = { mode: "auto", order: ["claude-code", "codex", "api"], backToFirst: true, onOutage: true };
  const simSettings = () => ({
    provider: sim.provider,
    availableProviders: ["claude-code", "codex", "api"] as Array<"api" | "claude-code" | "codex">,
    fallback: structuredClone(simFallback),
    model: sim.model,
    hasApiKey: sim.key !== null,
    apiKeyHint: sim.key ? `sk-ant-…${sim.key.slice(-4)}` : null,
    secureStorage: true,
    notch: false,
    background: true,
    look: sim.look,
    sonar: {
      url: sim.sonarUrl,
      branches: sim.sonarBranches,
      queue: sim.sonarQueue,
      hasToken: sim.sonarToken !== null,
      tokenHint: sim.sonarToken ? `${sim.sonarToken.slice(0, 4)}…${sim.sonarToken.slice(-4)}` : null,
      exclusions: sim.sonarExclusions,
    },
    zap: { passiveMinutes: sim.zapPassiveMinutes, activeMinutes: sim.zapActiveMinutes, showInfo: sim.zapShowInfo, depth: simDepth, projects: structuredClone(simZap) },
  });

  return {
    settings: {
      get: async () => simSettings(),
      update: async (patch) => {
        if (patch.zapDepth) simDepth = patch.zapDepth;
        if (patch.fallback) simFallback = { ...simFallback, ...patch.fallback };
        sim = { ...sim, ...patch };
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
      zapProject: async (projectId, patch) => {
        const p = zapOf(projectId);
        if (patch.urlMode) p.urlMode = patch.urlMode;
        if (patch.url !== undefined) p.url = patch.url.trim();
        if (patch.neverAttack) p.neverAttack = patch.neverAttack;
        if (patch.ignore) p.ignored = [{ ...patch.ignore, at: new Date().toISOString() }, ...p.ignored.filter((i) => i.id !== patch.ignore!.id)];
        if (patch.unignore) p.ignored = p.ignored.filter((i) => i.id !== patch.unignore);
        if (patch.js) p.js = patch.js;
        if (patch.apiMode) p.apiMode = patch.apiMode;
        if (patch.loginMode) p.loginMode = patch.loginMode;
        for (const k of ["apiUrl", "loginUrl", "checkUrl", "username", "usernameB"] as const) if (patch[k] !== undefined) p[k] = patch[k]!.trim();
        if (patch.agentMode) p.agentMode = patch.agentMode;
        return simSettings();
      },
      setZapAuth: async (projectId, header, value) => ((zapOf(projectId).auth = { header, hint: `…${value.slice(-4)}` }), simSettings()),
      clearZapAuth: async (projectId) => ((zapOf(projectId).auth = null), simSettings()),
      setZapPassword: async (projectId, _p, user) => ((user === "B" ? (zapOf(projectId).hasPasswordB = true) : (zapOf(projectId).hasPassword = true)), simSettings()),
      clearZapPassword: async (projectId, user) => ((user === "B" ? (zapOf(projectId).hasPasswordB = false) : (zapOf(projectId).hasPassword = false)), simSettings()),
      installed: async () => ({ claude: "C:\\Users\\voce\\.local\\bin\\claude.exe", codex: null }),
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
    skills: {
      list: async () => [...simSkills.values()],
      search: async (q) => {
        await new Promise((r) => setTimeout(r, 250));
        return SIM_SKILL_HITS.filter((h) => h.name.includes(q.toLowerCase().split(" ")[0] ?? "") || q.length > 2);
      },
      preview: async (source, slug) => {
        await new Promise((r) => setTimeout(r, 300));
        return simSkillPreview(source, slug);
      },
      install: async (source, slug, hash, usedBy) => {
        const p = simSkillPreview(source, slug);
        if (p.hash !== hash) throw new Error("a skill mudou desde que você abriu: veja de novo antes de instalar");
        const s = { id: slug, name: p.name, source, slug, description: p.description, hash, installedAt: new Date().toISOString(), files: p.files, usedBy };
        simSkills.set(s.id, s);
        return s;
      },
      remove: async (id) => void simSkills.delete(id),
      setUsedBy: async (id, usedBy) => {
        const s = simSkills.get(id);
        if (!s) throw new Error("skill não encontrada");
        const next = { ...s, usedBy };
        simSkills.set(id, next);
        return next;
      },
    },
    editor: {
      state: async () => SIM_EDITOR,
      install: async () => {
        throw new Error("o editor só existe no app Electron");
      },
      cancelInstall: async () => undefined,
      open: async () => undefined,
      place: async () => undefined,
      packs: async () => [
        { id: "js" as const, name: "JS/TS", reason: "achei package.json com React", extensions: [{ id: "dbaeumer.vscode-eslint", name: "ESLint", installed: true }, { id: "esbenp.prettier-vscode", name: "Prettier", installed: false }] },
      ],
      installPack: async () => {
        throw new Error("o editor só existe no app Electron");
      },
      hasInstalled: async () => false,
      openInstalled: async () => undefined,
      onState: () => () => undefined,
    },
    conflicts: {
      start: async (id) => {
        const m: ConversationMerge = { target: "main", source: "malha/chat-1a2b3c4d", files: [{ path: "src/total.js", resolved: false, segments: [
              { kind: "text", lines: ["export function total(pedido, cupom) {"] },
              { kind: "conflict", ours: ["  const desconto = pedido.subtotal * cupom.percentual / 100;", "  return pedido.subtotal - desconto;"], base: ["  const desconto = pedido.total * cupom.percentual / 100;", "  return pedido.total - desconto;"], theirs: ["  const desconto = pedido.total * cupom.percentual / 100;", "  return Math.max(0, pedido.total - desconto);"] },
              { kind: "text", lines: ["}", ""] },
            ], content: SIM_CONFLICT_TEXT }, { path: "src/pedido.js", resolved: true, segments: [], content: "" }] };
        simMerges.set(id, m);
        return m;
      },
      get: async (id) => simMerges.get(id) ?? null,
      resolve: async (id, path) => {
        const m = simMerges.get(id);
        if (!m) throw new Error("não há conflitos abertos");
        const next = { ...m, files: m.files.map((f) => (f.path === path ? { ...f, resolved: true } : f)) };
        simMerges.set(id, next);
        return next;
      },
      finish: async (id) => {
        simMerges.delete(id);
        const c = chats.get(id);
        if (c) c.summary = { ...c.summary, state: "integrated" };
        return { ok: true, message: "(simulado) juntado em main" };
      },
      abort: async (id) => void simMerges.delete(id),
    },
    review: {
      targets: async () => ({ prs: SIM_PRS, branches: SIM_BRANCHES }),
      start: async (_projectId, graphId, target) => {
        const now = new Date().toISOString();
        const id = crypto.randomUUID();
        const summary: ConversationSummary = {
          id,
          graphId,
          title: target.kind === "pr" ? `Revisão · PR #${target.number}` : `Revisão · ${target.head}`,
          cwd: "C:/exemplo",
          workCwd: "C:/exemplo",
          branch: `malha/review-${id.slice(0, 8)}`,
          costUsd: 0,
          state: "active",
          createdAt: now,
          updatedAt: now,
          busy: false,
          review: target,
        };
        chats.set(id, { summary, messages: [] });
        simReviews.set(id, { target, states: {} });
        return { conversation: summary, baseCommit: "abc1234def56", request: reviewRequest(target, "abc1234def56", " src/slugify.js | 4 ++++\n README.md      | 2 +-\n 2 files changed, 5 insertions(+), 1 deletion(-)") };
      },
      get: async (id) => {
        const r = simReviews.get(id);
        return r ? simReviewInfo(r) : null;
      },
      mark: async (id, commentId, state) => {
        const r = simReviews.get(id);
        if (!r) throw new Error("esta sessão não é uma revisão");
        r.states[commentId] = state;
        return simReviewInfo(r);
      },
      publish: async () => {
        throw new Error("publicar no GitHub só no app Electron");
      },
    },
    secAgent: {
      tools: async () => ({ docker: "missing" as const, zap: null, tools: null }),
      prepare: async () => {
        throw new Error("o modo navegador não usa o Docker");
      },
      cancelPrepare: async () => {},
      remove: async () => ({ docker: "missing" as const, zap: null, tools: null }),
      list: async () => [],
      start: async () => {
        throw new Error("o modo navegador não roda o agente de segurança");
      },
      cancel: async () => {},
      answer: async () => false,
      recheck: async () => {
        throw new Error("o modo navegador não roda o agente de segurança");
      },
      exportReport: async () => null,
      testLogin: async () => ({ ok: false, detail: "o modo navegador não entra no app" }),
      onUpdate: () => () => undefined,
      onPrep: () => () => undefined,
    },
    security: {
      code: async () => {
        await new Promise((r) => setTimeout(r, 600));
        return { findings: SIM_CODE_FINDINGS, url: "http://localhost:9000/project/issues?id=malha_simulado", gate: "ERROR", at: new Date().toISOString() };
      },
      app: async (_projectId, url, active) => {
        if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(url)) throw new Error("o ZAP só confere endereços deste computador (localhost)");
        await new Promise((r) => setTimeout(r, 900));
        return { findings: SIM_APP_FINDINGS(url), url, active, at: new Date().toISOString() };
      },
      cancel: async () => {},
      onLog: () => () => undefined,
      sonarProjects: async () => {
        throw new Error("o modo navegador não fala com o SonarQube");
      },
      zapImage: async () => ({ docker: "missing" as const, image: null }),
      zapDetect: async () => ({ js: "Vite + React", apiFile: null }),
      zapTestLogin: async () => ({ ok: false, detail: "o modo navegador não roda o ZAP" }),
      zapImagePull: async () => {
        throw new Error("indisponível no modo navegador (use o app Electron)");
      },
      zapImageRemove: async () => {
        throw new Error("indisponível no modo navegador (use o app Electron)");
      },
    },
    traffic: {
      state: async () => ({ recording: false, entries: [] }),
      record: async (on) => ({ recording: on, entries: [] }),
      clear: async () => ({ recording: false, entries: [] }),
      detail: async () => {
        throw new Error("o modo navegador não grava tráfego");
      },
      send: async () => {
        throw new Error("o modo navegador não manda pedidos");
      },
      fuzz: async () => {
        throw new Error("o modo navegador não manda pedidos");
      },
      stopFuzz: async () => {},
      onState: () => () => {},
      onFuzz: () => () => {},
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
      async setConnectors(id, connectors) {
        const p = simProjects.get(id);
        if (!p) throw new Error("projeto não encontrado");
        const { connectors: _old, ...rest } = p as Project;
        const list = checkConnectors(connectors);
        const next: Project = list.length ? { ...rest, connectors: list } : rest;
        simProjects.set(id, next);
        return next;
      },
      async setWork(id, input) {
        const p = simProjects.get(id);
        if (!p) throw new Error("projeto não encontrado");
        const { work: _old, ...rest } = p as Project;
        const work = checkWork(input);
        const next: Project = Object.keys(work).length ? { ...rest, work } : rest;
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
      status: async () => ({ git: true, commitsSince: 0 }),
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
    pickDirectory: async () => {
      const fallback = "C:\\projetos\\meu-app";
      try {
        return window.prompt("Pasta de trabalho (simulação)", fallback);
      } catch {
        return fallback; // painel sem prompt(): usa a pasta de exemplo
      }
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
      container: async () => {
        throw new Error("indisponível no modo navegador (use o app Electron)");
      },
    },
    files: {
      pick: async () => [{ path: "C:\\simulacao\\anexos\\exemplo.png", name: "exemplo.png", kind: "image" as const, size: 1024 }],
      fromData: async (name: string, bytes: Uint8Array) => ({ path: `C:\\simulacao\\anexos\\${name}`, name, kind: /\.(png|jpe?g|gif|webp)$/i.test(name) ? ("image" as const) : ("file" as const), size: bytes.byteLength }),
      fromPaths: async () => [],
      pathOf: () => null,
      preview: async () => null,
      open: async () => undefined,
      reveal: async () => undefined,
      saveSvg: async () => false,
    },
    // Tarefas agendadas: no navegador só a lista (rodar de verdade, só no app).
    scheduled: {
      list: async () => structuredClone(simScheduled),
      save: async (input) => {
        const old = simScheduled.find((x) => x.id === input.id);
        const task: ScheduledTask = { ...input, id: input.id ?? crypto.randomUUID(), createdAt: old?.createdAt ?? new Date().toISOString(), lastRun: old?.lastRun ?? null };
        simScheduled = old ? simScheduled.map((x) => (x === old ? task : x)) : [...simScheduled, task];
        return structuredClone(task);
      },
      remove: async (id) => void (simScheduled = simScheduled.filter((x) => x.id !== id)),
      runNow: async () => {
        throw new Error("no modo navegador as tarefas agendadas não rodam: use o app");
      },
      onChanged: () => () => {},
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
    ui: { onNavigate: () => () => undefined, onOpenSession: () => () => undefined, onPalette: () => () => undefined },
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
    history: {
      list: async () =>
        [...runs.values()]
          .map((r) => ({ ...r.summary, status: r.summary.status === "running" && activeRunId !== r.summary.id ? ("interrupted" as const) : r.summary.status }))
          .reverse(),
      events: async (runId) => [...(runs.get(runId)?.events ?? [])],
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
      async improve(input) {
        await new Promise((r) => setTimeout(r, 900));
        const what = input.purpose.trim().replace(/\.$/, "") || "Ajuda no projeto";
        return {
          purpose: `${what}, sem alterar nenhum arquivo.\n\nComo trabalha\n- Lê o que mudou e o código em volta.\n- Procura bugs, casos de erro esquecidos e riscos de segurança.\n- Confere se o que mudou tem teste.${input.adjust?.trim() ? `\n- ${input.adjust.trim()}` : ""}\n\nO que devolve\n- Os achados do mais grave ao menos grave, com arquivo e linha e a correção sugerida.\n\nO que não faz\n- Não edita código e não faz commit.`,
          when: "No fim de cada mudança, antes de responder",
          mode: "readonly",
          read: ["README.md", "package.json", "src/"],
        };
      },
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
    code: {
      files: async () => ["src/app.ts", "src/util.ts", "README.md"],
      file: async (_id, path) => ({ path, before: "const a = 1;\n", now: "const a = 2;\nconst b = 3;\n", binary: false, tooBig: false }),
      save: async () => undefined,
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
        if (c.messages.length === 0 && !c.summary.review) c.summary.title = conversationTitle(args.text);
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
        // Para ver a tela de conflitos: uma sessão que falou em "conflito" bate ao juntar.
        if (c.messages.some((m) => m.role === "user" && /conflito/i.test(m.text))) return { ok: false, conflicts: ["src/total.js", "src/pedido.js"], message: "(simulado) deu conflito em 2 arquivo(s)" };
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
      sessionChanges: async () => ({ changes: SAMPLE_CHANGES, branch: "malha/conversa-1a2b3c4d", uncommitted: SAMPLE_CHANGES.files.length, commits: 0, unpushed: null }),
      commit: async () => true,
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
        pick: async () => ({
          selector: "main > section:nth-of-type(2) > button.cta",
          text: ["Sobre este elemento da página (button.cta):", "<elemento-da-pagina>", "Seletor: main > section:nth-of-type(2) > button.cta", "HTML:", '<button class="cta">Comprar</button>', "</elemento-da-pagina>", "", ""].join("\n"),
          image: null,
        }),
        pickCancel: async () => undefined,
        onState(cb: (s: BrowserState) => void) {
          subs.add(cb);
          return () => subs.delete(cb);
        },
      };
    })(),
    // Terminais simulados: ecoam o que você digita, com um prompt do PowerShell.
    pty: (() => {
      const list = new Map<string, PtyInfo>();
      const backlog = new Map<string, string>();
      const dataSubs = new Set<(e: { id: string; data: string }) => void>();
      const stateSubs = new Set<(p: PtyInfo) => void>();
      const removedSubs = new Set<(id: string) => void>();
      const prompt = "\x1b[32mPS\x1b[0m C:\\projetos\\meu-app> ";
      const out = (id: string, data: string) => {
        backlog.set(id, (backlog.get(id) ?? "") + data);
        dataSubs.forEach((cb) => cb({ id, data }));
      };
      let n = 0;
      return {
        agents: async () => [
          { id: "claude" as const, name: "Claude Code", found: true },
          { id: "codex" as const, name: "Codex", found: true },
          { id: "gemini" as const, name: "Gemini CLI", found: false },
          { id: "aider" as const, name: "Aider", found: false },
        ],
        list: async (projectId: string) => [...list.values()].filter((p) => p.projectId === projectId),
        async create(args: { projectId: string; agent: PtyInfo["agent"]; worktree: boolean }) {
          const names = { claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI", aider: "Aider" } as const;
          const p: PtyInfo = {
            id: `pty-${++n}`,
            projectId: args.projectId,
            title: args.agent ? names[args.agent] : "PowerShell",
            agent: args.agent,
            cwd: "C:\\projetos\\meu-app",
            branch: args.agent && args.worktree ? `malha/${args.agent}-${String(n).padStart(8, "0")}` : null,
            running: true,
            exitCode: null,
            busy: false,
            startedAt: new Date().toISOString(),
          };
          list.set(p.id, p);
          setTimeout(() => out(p.id, args.agent ? `(simulado) ${p.title} aberto${p.branch ? ` na cópia ${p.branch}` : ""}\r\n> ` : prompt), 50);
          return p;
        },
        attach: async (id: string) => backlog.get(id) ?? "",
        async write(id: string, data: string) {
          out(id, data.replace(/\r/g, "\r\n" + (list.get(id)?.agent ? "> " : prompt)));
        },
        resize: async () => undefined,
        async close(id: string) {
          list.delete(id);
          removedSubs.forEach((cb) => cb(id));
        },
        integrate: async () => ({ ok: false as const, message: "só no app Electron" }),
        async discard(id: string) {
          list.delete(id);
          removedSubs.forEach((cb) => cb(id));
        },
        onData: (cb: (e: { id: string; data: string }) => void) => (dataSubs.add(cb), () => void dataSubs.delete(cb)),
        onState: (cb: (p: PtyInfo) => void) => (stateSubs.add(cb), () => void stateSubs.delete(cb)),
        onRemoved: (cb: (id: string) => void) => (removedSubs.add(cb), () => void removedSubs.delete(cb)),
      };
    })(),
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
      onDraft: () => () => {},
      onGate: (cb) => (gateCbs.add(cb), () => void gateCbs.delete(cb)),
      onPermission: (cb) => (permissionCbs.add(cb), () => void permissionCbs.delete(cb)),
      async respondPermission(_runId, requestId, answer) {
        pendingPermissions.get(requestId)?.(answer);
        pendingPermissions.delete(requestId);
        activeChanged();
      },
      onQuestion: (cb) => (questionCbs.add(cb), () => void questionCbs.delete(cb)),
      fallback: async () => null,
      resetFallback: async () => undefined,
      onFallback: () => () => {},
      async respondQuestion(_runId, requestId, answers) {
        pendingQuestions.get(requestId)?.(answers);
        pendingQuestions.delete(requestId);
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
