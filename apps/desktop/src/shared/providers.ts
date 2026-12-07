// Outros provedores de IA. Todos falam o mesmo formato da API da Anthropic (Messages), então o mesmo motor de agente
// (o Agent SDK) roda com eles, com todas as ferramentas: muda só o endereço, a chave e o modelo. Os nomes de modelo
// mudam muito: a lista vem do próprio provedor quando ele tem uma; os exemplos aqui são só ponto de partida.

export type CompatId = "openrouter" | "deepseek" | "kimi" | "glm" | "ollama" | "custom";

export interface CompatPreset {
  id: CompatId;
  name: string;
  /** Uma linha para a tela. */
  blurb: string;
  /** Endereço base (o Claude Code acrescenta /v1/messages). Vazio em "custom". */
  baseUrl: string;
  /** Onde criar a chave. */
  keyUrl?: string;
  /** Roda neste computador: não precisa de chave. */
  local?: boolean;
  /** De onde vem a lista de modelos (mesmo servidor da chave). */
  models?: { url: string; format: "openai" | "ollama"; auth: boolean };
  /** Exemplo de modelo para o campo vazio. */
  example: string;
}

export const COMPAT_PRESETS: readonly CompatPreset[] = [
  {
    id: "openrouter",
    name: "OpenRouter",
    blurb: "Centenas de modelos (GPT, Gemini, Llama, DeepSeek, Qwen…) com uma chave só.",
    baseUrl: "https://openrouter.ai/api",
    keyUrl: "https://openrouter.ai/settings/keys",
    models: { url: "https://openrouter.ai/api/v1/models", format: "openai", auth: false },
    example: "openai/gpt-5",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    blurb: "Modelos fortes em código e bem mais baratos.",
    baseUrl: "https://api.deepseek.com/anthropic",
    keyUrl: "https://platform.deepseek.com/api_keys",
    models: { url: "https://api.deepseek.com/models", format: "openai", auth: true },
    example: "deepseek-v4-pro",
  },
  {
    id: "kimi",
    name: "Kimi (Moonshot)",
    blurb: "Os modelos Kimi, feitos para agentes e contexto longo.",
    baseUrl: "https://api.moonshot.ai/anthropic",
    keyUrl: "https://platform.moonshot.ai",
    models: { url: "https://api.moonshot.ai/v1/models", format: "openai", auth: true },
    example: "kimi-k2.5",
  },
  {
    id: "glm",
    name: "GLM (Z.ai)",
    blurb: "Os modelos GLM; combina com o plano de código da Z.ai.",
    baseUrl: "https://api.z.ai/api/anthropic",
    keyUrl: "https://z.ai",
    example: "glm-4.6",
  },
  {
    id: "ollama",
    name: "Ollama (no seu computador)",
    blurb: "Modelos abertos rodando aqui, sem custo por uso e sem mandar o código para fora. Precisa do Ollama 0.14 ou mais novo.",
    baseUrl: "http://localhost:11434",
    local: true,
    models: { url: "http://localhost:11434/api/tags", format: "ollama", auth: false },
    example: "qwen3-coder",
  },
  {
    id: "custom",
    name: "Outro compatível com a Anthropic",
    blurb: "Qualquer servidor que fale o formato da API da Anthropic (LiteLLM, vLLM, llama.cpp, um gateway da empresa…).",
    baseUrl: "",
    example: "nome-do-modelo",
  },
];

export const compatPreset = (id: string): CompatPreset | undefined => COMPAT_PRESETS.find((p) => p.id === id);

/** O provedor configurado, como a tela vê (a chave nunca vem). */
export interface CompatPublic {
  id: CompatId;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  keyHint: string | null;
}

export interface CompatInput {
  id: CompatId;
  /** Só vale em "custom"; os outros usam o endereço do provedor. */
  baseUrl?: string;
  model: string;
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$/i;

/** Confere o endereço: https, ou http só neste computador; sem usuário e senha; sem /v1 no fim (o Claude Code põe). */
export function validateBaseUrl(raw: string): { ok: true; url: string } | { ok: false; reason: string } {
  const text = raw.trim().replace(/\/+$/, "");
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, reason: "endereço inválido (ex.: https://meu-gateway.exemplo.com)" };
  }
  if (u.username || u.password) return { ok: false, reason: "não coloque usuário ou senha no endereço; use a chave" };
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOCAL_HOST.test(u.hostname))) return { ok: false, reason: "use https (http só para um servidor neste computador)" };
  if (u.search || u.hash) return { ok: false, reason: "o endereço não pode ter ? nem #" };
  if (/\/v1$/i.test(u.pathname.replace(/\/+$/, ""))) return { ok: false, reason: "tire o /v1 do fim: ele é acrescentado sozinho" };
  return { ok: true, url: text };
}

/** Nome de modelo: letras, números e . _ - / : [ ] (ex.: openai/gpt-5, qwen3-coder:30b, deepseek-v4-pro[1m]). */
export function validateModel(raw: string): { ok: true; model: string } | { ok: false; reason: string } {
  const model = raw.trim();
  if (!model) return { ok: false, reason: "escolha um modelo" };
  if (model.length > 120 || !/^[A-Za-z0-9._\-/:@[\]]+$/.test(model)) return { ok: false, reason: "nome de modelo inválido" };
  return { ok: true, model };
}

/** Confere a configuração inteira e devolve o endereço que vale. */
export function checkCompat(input: CompatInput): { id: CompatId; baseUrl: string; model: string } {
  const preset = compatPreset(input.id);
  if (!preset) throw new Error("provedor desconhecido");
  const url = validateBaseUrl(preset.id === "custom" || preset.local ? (input.baseUrl ?? preset.baseUrl) : preset.baseUrl);
  if (!url.ok) throw new Error(`endereço: ${url.reason}`);
  const model = validateModel(input.model);
  if (!model.ok) throw new Error(`modelo: ${model.reason}`);
  return { id: preset.id, baseUrl: url.url, model: model.model };
}

/** Os nomes de modelo de uma resposta de lista (formato OpenAI: data[].id; Ollama: models[].name), em ordem. */
export function parseModelList(body: unknown, format: "openai" | "ollama"): string[] {
  const list = body && typeof body === "object" ? (body as Record<string, unknown>)[format === "openai" ? "data" : "models"] : undefined;
  if (!Array.isArray(list)) return [];
  const key = format === "openai" ? "id" : "name";
  const names = list.map((m) => (m && typeof m === "object" ? (m as Record<string, unknown>)[key] : undefined)).filter((x): x is string => typeof x === "string" && validateModel(x).ok);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b)).slice(0, 1000);
}
