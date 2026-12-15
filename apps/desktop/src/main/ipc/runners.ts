import { join } from "node:path";
import { app, ipcMain } from "electron";
import type { AgentRunner } from "@malha/engine";
import type { Graph } from "@malha/graph-schema";
import { AgentSdkRunner, buildSdkEnv } from "@malha/runner-agent-sdk";
import { ClaudeCliRunner } from "@malha/runner-claude-cli";
import { CodexRunner, findCodex } from "@malha/runner-codex";
import type { AgentQuestion, AgentRunRequest, AgentRunResult } from "@malha/engine/types";
import { classifyFailure, nextProviders, PROVIDER_NAME, resetTimeOf, switchNote, takeoverPreamble } from "../fallback";
import { resolveClaudeBinary } from "../claude-binary";
import { fallbackList, findOnPath, probeModels, toModelList } from "../models";
import { IPC, type FallbackState, type ModelList, type Provider } from "../../shared/api";
import { browserTools } from "../browser";
import { selfCheckTools } from "../selfCheck";
import { getMcp, getSettings, getSkills, mainWindowOf, trusted } from "./context";
import { appCheck, codeCheck } from "./security";
import { getBrowser } from "./browser";

// Quem roda cada etapa (Claude Code, Agent SDK, Codex) e a lista de modelos.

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
    // O Codex escolhe o modelo dele (o padrão da conta); a lista do Claude não vale para ele.
    if (pub.provider === "codex") return { source: "fallback", models: [], defaultName: null, note: "O Codex usa o modelo padrão da sua conta." };
    const key = cfg.apiKey();
    if (!key) return fallbackList("Configure a API key para ver os modelos da sua conta: mostrando a lista padrão.");
    const env = buildSdkEnv(process.env, key, join(app.getPath("userData"), "claude-config"), devApiBase());
    const exe = resolveClaudeBinary({ packaged: app.isPackaged, resourcesPath: process.resourcesPath });
    return toModelList(await probeModels({ executable: exe, env }), "api");
  } catch (err) {
    return fallbackList(`Não consegui consultar os modelos (${err instanceof Error ? err.message : String(err)}): mostrando a lista padrão.`);
  }
}

/** Endereço alternativo da API, SÓ em desenvolvimento (testes com uma API falsa). O app instalado ignora a variável. */
export const devApiBase = () => (app.isPackaged ? undefined : process.env["MALHA_API_BASE_URL"]);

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
      // Perguntar permissão, chamar outros blocos ("pode chamar") e receber mensagens no meio do trabalho só o Agent SDK sabe fazer.
      // No Automático com alguém para responder, push e PR ainda perguntam: isso também só o Agent SDK faz.
      const autoAsks = req.node.permissionMode === "auto" && !!req.askPermission;
      if (req.node.permissionMode !== "manual" && !autoAsks && !req.tools?.length && !req.followUps) return cli.run(req);
      sdk ??= new AgentSdkRunner({ localLogin: true, defaultModel: model, pathToClaudeCodeExecutable: findOnPath("claude") });
      return sdk.run(req);
    },
  };
}

/** O runner conforme as configurações. Lança com uma explicação se não dá para executar (ex.: falta a chave). */
/** Com o Codex como fonte de IA, os agentes que não escolheram outro rodam nele; os demais, no Claude. */
const onCodex = (n: Graph["nodes"][number], source: string) => n.type === "agent" && (n.provider === "codex" || (n.provider === undefined && source === "codex"));

/** O chat com equipe é um coordenador: um agente do Claude, mesmo sem nenhum nó de agente no grafo. */
const usesClaude = (graph: Graph, source: string) =>
  graph.nodes.some((n) => (n.type === "agent" && !onCodex(n, source)) || (n.type === "chat" && graph.edges.some((e) => e.from === n.id && e.kind === "call")));

let codexRunner: CodexRunner | null = null;

/** Cada agente recebe só as ferramentas externas ligadas a ele, já prontas (com os segredos). */
function withMcp(runner: AgentRunner): AgentRunner {
  return {
    run: (req) => (req.node.mcp?.length ? runner.run({ ...req, mcpServers: getMcp().resolve(req.node.mcp) }) : runner.run(req)),
  };
}

/**
 * O navegador do Malha, quando ligado ao agente, vira ferramenta dele. Ler é livre; clicar e digitar num site pede a
 * confirmação da pessoa pela pergunta de permissão da execução.
 */
function withConnectors(runner: AgentRunner): AgentRunner {
  return {
    run: (req) => {
      if (!req.node.connectors?.includes("navegador")) return runner.run(req);
      const who = req.node.label ?? req.node.role ?? "O agente";
      const extra = browserTools({ driver: getBrowser(), ask: req.askPermission, who, signal: req.signal });
      return runner.run({ ...req, tools: [...(req.tools ?? []), ...extra] });
    },
  };
}

/**
 * "Conferir sozinho depois de mudar": quem conversa com você ganha as ferramentas do SonarQube e da conferência rápida
 * do ZAP, presas ao projeto do time (o resultado também aparece na aba Segurança).
 */
function withSelfCheck(runner: AgentRunner, projectId: string | null): AgentRunner {
  return {
    run: (req) => {
      const kinds = req.node.selfCheck ?? [];
      if (!kinds.length || !projectId || req.node.provider === "codex") return runner.run(req);
      const extra = selfCheckTools(kinds, req.cwd, {
        code: (cwd) => codeCheck(projectId, cwd, true, { broadcast: true }),
        app: (url) => appCheck(projectId, url, false, { broadcast: true, depth: "quick" }),
        fixedUrl: () => {
          const z = getSettings().get().zap.projects[projectId];
          return z?.urlMode === "fixed" && z.url ? z.url : undefined;
        },
      });
      return runner.run({ ...req, tools: [...(req.tools ?? []), ...extra] });
    },
  };
}

/** O projeto de um time ("time-<id>"), para as ferramentas que precisam dele. */
const teamProject = (graph: Graph): string | null => (graph.id.startsWith("time-") ? graph.id.slice("time-".length) : null);

/** As skills ligadas ao agente (ou ao time, para os papéis prontos) entram como plugins locais. O Codex não tem skills. */
function withSkills(runner: AgentRunner): AgentRunner {
  return {
    run: (req) => {
      const plugins = req.node.provider === "codex" ? [] : getSkills().pluginDirs(req.node.fromAgent);
      return runner.run(plugins.length ? { ...req, plugins } : req);
    },
  };
}

export function makeRunner(graph: Graph, modelOverride?: string, opts: { instructionsFrom?: string; history?: () => string } = {}): AgentRunner {
  // Ferramenta apagada (ou sem credencial): avisa antes de começar, e não no meio da execução
  const ids = graph.nodes.flatMap((n) => (n.type === "agent" ? (n.mcp ?? []) : []));
  if (ids.length) getMcp().resolve(ids);
  const runner = withSkills(withSelfCheck(withConnectors(withMcp(makeBaseRunner(graph, modelOverride, opts.history))), teamProject(graph)));
  const from = opts.instructionsFrom;
  return from === undefined ? runner : { run: (req) => runner.run({ ...req, instructionsFrom: from }) };
}

function makeBaseRunner(graph: Graph, modelOverride?: string, history?: () => string): AgentRunner {
  const source = getSettings().get().provider;
  const base = usesClaude(graph, source) ? makeClaudeRunner(modelOverride) : NO_AGENTS_RUNNER;
  const primary: AgentRunner = !graph.nodes.some((n) => onCodex(n, source))
    ? base
    : { run: (req) => (onCodex(req.node, source) ? (codexRunner ??= new CodexRunner()).run({ ...req, node: { ...req.node, provider: "codex" } }) : base.run(req)) };
  if (base === NO_AGENTS_RUNNER && !graph.nodes.some((n) => onCodex(n, source))) return primary;
  const model = modelOverride?.trim() || getSettings().get().model || undefined;
  return withFallback(primary, (node) => (onCodex(node, source) ? "codex" : source), model, history);
}

// ── Modelo reserva: o plano acabou (ou a fonte caiu) e outra continua ──

let fallbackState: FallbackState | null = null;

function setFallback(state: FallbackState | null): void {
  fallbackState = state;
  const win = mainWindowOf();
  if (win && !win.isDestroyed()) win.webContents.send(IPC.fallbackChanged, state);
}

/** A troca em vigor para quem começa em `native`, se ainda vale (sem passar da hora de voltar). */
function stickyFor(native: Provider): Provider | null {
  const s = fallbackState;
  if (!s || s.from !== native) return null;
  if (getSettings().get().fallback.backToFirst) {
    // Sem a hora de liberar, tenta a de antes depois de uma hora.
    const back = s.until ? Date.parse(s.until) : Date.parse(s.at) + 60 * 60_000;
    if (Date.now() >= back) {
      setFallback(null);
      return null;
    }
  }
  return s.to;
}

export const currentFallback = (): FallbackState | null => (fallbackState && stickyFor(fallbackState.from) ? fallbackState : null);

/** Quem pode assumir agora: instalado, com login ou com a chave. */
async function readyProviders(): Promise<Set<Provider>> {
  const pub = getSettings().get();
  const ready = new Set<Provider>();
  if (findOnPath("claude")) ready.add("claude-code");
  if (pub.hasApiKey) ready.add("api");
  if (await findCodex().catch(() => null)) ready.add("codex");
  return ready;
}

function runnerFor(p: Provider, model: string | undefined): AgentRunner {
  if (p === "codex") return (codexRunner ??= new CodexRunner());
  if (p === "claude-code") return personalRunner(model);
  return apiRunner(model);
}

/** O pedido do jeito que a outra fonte entende: sem a sessão da anterior e, no Codex, sem o que ele não tem. */
function takeover(req: AgentRunRequest, to: Provider, from: Provider, reason: "limit" | "outage", history: string): AgentRunRequest {
  const codex = to === "codex";
  const alone = codex && !!req.tools?.length;
  const { tools, mcpServers, plugins, followUps, session, ...rest } = req;
  return {
    ...rest,
    ...(codex ? {} : { ...(tools ? { tools } : {}), ...(mcpServers ? { mcpServers } : {}), ...(plugins ? { plugins } : {}), ...(followUps ? { followUps } : {}) }),
    ...(session ? { session: {} } : {}),
    node: codex ? { ...req.node, provider: "codex", model: undefined } : { ...req.node, provider: undefined, ...(req.node.provider === "codex" ? { model: undefined } : {}) },
    prompt: `${takeoverPreamble(from, reason, history, alone)}\n${req.prompt}`,
  };
}

/** A sessão de outra fonte não serve para a de origem: a resposta de quem assumiu não troca a memória. */
const withoutSession = (r: AgentRunResult): AgentRunResult => {
  const { sessionId: _drop, ...rest } = r;
  return rest;
};

function withFallback(primary: AgentRunner, nativeOf: (node: AgentRunRequest["node"]) => Provider, model: string | undefined, history?: () => string): AgentRunner {
  return {
    run: async (req) => {
      const native = nativeOf(req.node);
      const sticky = stickyFor(native);
      const hist = () => {
        try {
          return history?.() ?? "";
        } catch {
          return "";
        }
      };
      let current: Provider = native;
      let lastError: unknown;
      try {
        if (sticky && sticky !== native) {
          current = sticky;
          return withoutSession(await runnerFor(sticky, model).run(takeover(req, sticky, native, fallbackState?.reason ?? "limit", hist())));
        }
        return await primary.run(req);
      } catch (err) {
        lastError = err;
      }
      for (;;) {
        const msg = lastError instanceof Error ? lastError.message : String(lastError);
        const kind = classifyFailure(msg);
        const fb = getSettings().get().fallback;
        if (req.signal?.aborted || !kind || (kind === "outage" && !fb.onOutage)) throw lastError;
        if (fb.mode === "stop") throw new Error(`${msg}\n\nPara outra fonte continuar quando isso acontecer, escolha “Troca sozinho” em Time › Se o plano acabar.`);
        const ready = await readyProviders();
        const options = nextProviders(fb.order, current, (p) => ready.has(p) && p !== native);
        const until = kind === "limit" ? resetTimeOf(msg) : null;
        let next: Provider | undefined;
        for (const p of options) {
          // A API key cobra por uso: sempre pergunta antes. No "Pergunta antes", todas.
          if (p !== "api" && fb.mode === "auto") {
            next = p;
            break;
          }
          if (!req.askQuestions) continue;
          const yes = `Continuar com ${p === "api" ? "a API key" : `o ${PROVIDER_NAME[p]}`}`;
          const q: AgentQuestion = {
            question: `${switchNote(current, p, kind, until).split(". ")[0]}. Continuar com ${PROVIDER_NAME[p]}?`,
            header: "Plano",
            options: [
              { label: yes, description: p === "api" ? "Cobra por uso, na sua chave." : "Com a conversa e a mesma cópia do projeto." },
              { label: "Parar aqui", description: "O pedido para; o que já mudou fica." },
            ],
            multiSelect: false,
          };
          const answer = await req.askQuestions([q]);
          if (answer?.[q.question] === yes) next = p;
          break;
        }
        if (!next) throw lastError;
        req.onProgress?.({ kind: "notice", text: switchNote(current, next, kind, until) });
        setFallback({ from: native, to: next, reason: kind, until: until?.toISOString() ?? null, at: new Date().toISOString() });
        const from = current;
        current = next;
        try {
          return next === native ? await primary.run(req) : withoutSession(await runnerFor(next, model).run(takeover(req, next, from, kind, hist())));
        } catch (err) {
          lastError = err;
        }
      }
    },
  };
}

function makeClaudeRunner(modelOverride?: string): AgentRunner {
  const cfg = getSettings();
  const pub = cfg.get();
  const model = modelOverride?.trim() || pub.model || undefined;
  if (pub.provider === "claude-code") return personalRunner(model);
  if (pub.provider === "codex") {
    throw new Error("Este pedido precisa do Claude: um agente configurado para o Claude, ou o time que chama outros agentes. Em Configurações, troque a Fonte de IA para o Claude Code ou a API key, ou mude o agente para o Codex.");
  }
  if (!pub.hasApiKey) {
    throw new Error("Configure a sua API key da Anthropic em Configurações antes de executar (ela fica guardada cifrada neste computador).");
  }
  return apiRunner(model);
}

function apiRunner(model: string | undefined): AgentRunner {
  const cfg = getSettings();
  return new AgentSdkRunner({
    apiKey: () => cfg.apiKey(),
    // Pasta própria do Claude Code: sem o login, as configurações nem o CLAUDE.md de quem usa o computador.
    configDir: join(app.getPath("userData"), "claude-config"),
    defaultModel: model,
    pathToClaudeCodeExecutable: resolveClaudeBinary({ packaged: app.isPackaged, resourcesPath: process.resourcesPath }),
    baseUrl: devApiBase(),
  });
}

export function registerRunners(): void {
  ipcMain.handle(IPC.fallbackState, (event) => {
    trusted(event);
    return currentFallback();
  });
  ipcMain.handle(IPC.fallbackReset, (event) => {
    trusted(event);
    setFallback(null);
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

}
