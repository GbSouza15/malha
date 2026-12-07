import { join } from "node:path";
import { app, ipcMain } from "electron";
import type { AgentRunner } from "@malha/engine";
import type { Graph } from "@malha/graph-schema";
import { AgentSdkRunner, buildSdkEnv } from "@malha/runner-agent-sdk";
import { ClaudeCliRunner } from "@malha/runner-claude-cli";
import { CodexRunner } from "@malha/runner-codex";
import { resolveClaudeBinary } from "../claude-binary";
import { listCompatModels, type CompatFetch } from "../compat";
import { compatModelList, fallbackList, findOnPath, probeModels, toModelList } from "../models";
import { IPC, type ModelList } from "../../shared/api";
import { browserTools } from "../browser";
import { getActions, getMcp, getSettings, trusted } from "./context";
import { getBrowser } from "./browser";
import { emailToolsFor } from "./email";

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
    if (pub.provider === "compat") {
      const c = cfg.compat();
      if (!c) return { source: "compat", models: [], defaultName: null, note: "Escolha o provedor nas Configurações." };
      const names = await listCompatModels(c, c.key, fetch as unknown as CompatFetch);
      return compatModelList(c.model, names);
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
      if (req.node.permissionMode !== "manual" && !req.tools?.length && !req.followUps) return cli.run(req);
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
export const subscriptionsAllowed = () => getSettings().get().availableProviders.includes("claude-code");

let codexRunner: CodexRunner | null = null;

/** Cada agente recebe só as ferramentas externas ligadas a ele, já prontas (com os segredos). */
function withMcp(runner: AgentRunner): AgentRunner {
  return {
    run: (req) => (req.node.mcp?.length ? runner.run({ ...req, mcpServers: getMcp().resolve(req.node.mcp) }) : runner.run(req)),
  };
}

/**
 * As Ações ligadas ao agente viram ferramentas dele (no Agent SDK, como as chamadas da equipe). As que mandam algo para
 * fora perguntam à pessoa, pelo mesmo pedido de permissão da execução.
 */
function withActions(runner: AgentRunner): AgentRunner {
  return {
    run: (req) =>
      req.node.actions?.length ? runner.run({ ...req, tools: [...(req.tools ?? []), ...getActions().tools(req.node.actions, req.askPermission, req.signal, req.cwd)] }) : runner.run(req),
  };
}

/**
 * Os conectores do Malha ligados ao agente (navegador, e-mail) viram ferramentas dele. Ler é livre; o que age em nome
 * da pessoa (clicar e digitar num site, mandar e-mail) pede a confirmação dela pela pergunta de permissão da execução.
 */
function withConnectors(runner: AgentRunner): AgentRunner {
  return {
    run: (req) => {
      const on = req.node.connectors ?? [];
      if (!on.length) return runner.run(req);
      const who = req.node.label ?? req.node.role ?? "O agente";
      const extra = [
        ...(on.includes("navegador") ? browserTools({ driver: getBrowser(), ask: req.askPermission, who, signal: req.signal }) : []),
        ...(on.includes("email") ? emailToolsFor(req.askPermission, req.signal) : []),
      ];
      return runner.run({ ...req, tools: [...(req.tools ?? []), ...extra] });
    },
  };
}

export function makeRunner(graph: Graph, modelOverride?: string): AgentRunner {
  // Ferramenta ou Ação apagada (ou sem credencial): avisa antes de começar, e não no meio da execução
  const ids = graph.nodes.flatMap((n) => (n.type === "agent" ? (n.mcp ?? []) : []));
  if (ids.length) getMcp().resolve(ids);
  const actions = graph.nodes.flatMap((n) => (n.type === "agent" ? (n.actions ?? []) : []));
  if (actions.length) getActions().assertReady(actions);
  return withConnectors(withActions(withMcp(makeBaseRunner(graph, modelOverride))));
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
  if (pub.provider === "compat") {
    const c = cfg.compat();
    if (!c) throw new Error("Escolha o provedor de IA e o modelo em Configurações antes de executar.");
    if (!c.key) throw new Error(`Configure a chave do provedor (${c.id}) em Configurações antes de executar.`);
    return new AgentSdkRunner({
      apiKey: () => cfg.compat()?.key,
      configDir: join(app.getPath("userData"), "claude-config"),
      // O modelo escolhido ao executar (se não for do Claude) vale; senão, o do provedor.
      gateway: { model: modelOverride?.trim() && !/^(claude|opus|sonnet|haiku)/i.test(modelOverride.trim()) ? modelOverride.trim() : c.model },
      pathToClaudeCodeExecutable: resolveClaudeBinary({ packaged: app.isPackaged, resourcesPath: process.resourcesPath }),
      baseUrl: c.baseUrl,
    });
  }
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

export function registerRunners(): void {
  ipcMain.handle(IPC.modelsList, async (event, refresh?: unknown): Promise<ModelList> => {
    trusted(event);
    const pub = getSettings().get();
    const key = `${pub.provider}:${pub.apiKeyHint ?? ""}:${pub.compat ? `${pub.compat.id}|${pub.compat.baseUrl}|${pub.compat.model}|${pub.compat.keyHint ?? ""}` : ""}`;
    if (refresh !== true && modelCache?.key === key) return modelCache.list;
    const list = await loadModels();
    modelCache = { key, list };
    return list;
  });

}
