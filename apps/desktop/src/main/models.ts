import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { query, type ModelInfo, type SettingSource } from "@anthropic-ai/claude-agent-sdk";
import type { ModelList, ModelOption } from "../shared/api";

/** As descrições vêm em inglês do Claude Code; as conhecidas ganham versão em português. */
const DESCRIPTION_PT: Record<string, string> = {
  "Best for everyday, complex tasks": "Para tarefas complexas do dia a dia",
  "Efficient for routine tasks": "Eficiente para tarefas de rotina",
  "Fastest for quick answers": "O mais rápido, para respostas curtas",
  "Most capable for your hardest and longest-running tasks": "O mais capaz, para as tarefas mais difíceis e longas",
};

const translate = (d: string) => DESCRIPTION_PT[d.trim()] ?? d;

/** Usada quando não dá para perguntar ao Claude Code: os apelidos, que sempre apontam para a versão mais nova. */
export const FALLBACK_MODELS: ModelOption[] = [
  { value: "opus", name: "Opus", description: DESCRIPTION_PT["Best for everyday, complex tasks"]! },
  { value: "sonnet", name: "Sonnet", description: DESCRIPTION_PT["Efficient for routine tasks"]! },
  { value: "haiku", name: "Haiku", description: DESCRIPTION_PT["Fastest for quick answers"]! },
];

/**
 * A lista de outro provedor: o modelo escolhido nas configurações é o padrão; os da lista dele (até 300) entram como
 * opção para um agente usar outro. Sem nível de esforço (é coisa do Claude).
 */
export function compatModelList(chosen: string, names: string[]): ModelList {
  const others = names.filter((n) => n !== chosen).slice(0, 300);
  return {
    source: "compat",
    models: [chosen, ...others].map((value) => ({ value, name: value, description: value === chosen ? "o modelo escolhido nas Configurações" : "", efforts: [] })),
    defaultName: chosen,
    defaultEfforts: [],
  };
}

export function fallbackList(note: string): ModelList {
  return { source: "fallback", models: FALLBACK_MODELS, defaultName: null, note };
}

/**
 * Converte a lista do Claude Code. A linha "default" não vira opção: ela é o que acontece com o campo
 * vazio, e o nome do modelo dela (ex.: "Sonnet 5.5") rotula essa opção.
 */
export function toModelList(infos: ModelInfo[], source: ModelList["source"]): ModelList {
  const def = infos.find((m) => m.value === "default");
  // Sem suporte a esforço: lista vazia (o seletor some). Sem a informação: ausente (vale qualquer nível).
  const efforts = (m: ModelInfo) => (m.supportsEffort === false ? { efforts: [] } : m.supportedEffortLevels?.length ? { efforts: [...m.supportedEffortLevels] } : {});
  const models = infos
    .filter((m) => m.value !== "default")
    .map((m) => ({ value: m.value, name: m.displayName, description: translate(m.description), ...efforts(m) }));
  const defaultName = def ? (def.description.split("·")[0]?.trim() ?? null) : null;
  const defaultEfforts = def ? efforts(def).efforts : undefined;
  return { source, models, defaultName: defaultName || null, ...(defaultEfforts ? { defaultEfforts } : {}) };
}

/** Procura um executável no PATH (no Windows, o `.exe`). */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dirs = (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? [".exe"] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Nunca entrega mensagens: a sessão só existe para responder `supportedModels()` e é fechada logo depois. */
async function* noPrompt(): AsyncGenerator<never> {
  await new Promise(() => undefined);
}

/** Pergunta ao Claude Code quais modelos ele oferece. Não envia prompt, então não gasta tokens (~1 s). */
export async function probeModels(opts: {
  /** Sem caminho, o SDK usa o binário que vem com ele. */
  executable?: string;
  env?: Record<string, string>;
  settingSources?: SettingSource[];
  timeoutMs?: number;
}): Promise<ModelInfo[]> {
  const q = query({
    prompt: noPrompt(),
    options: {
      ...(opts.executable ? { pathToClaudeCodeExecutable: opts.executable } : {}),
      settingSources: opts.settingSources ?? [],
      persistSession: false,
      ...(opts.env ? { env: opts.env } : {}),
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      q.supportedModels(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("o Claude Code demorou demais para responder")), opts.timeoutMs ?? 20_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    q.close();
  }
}
