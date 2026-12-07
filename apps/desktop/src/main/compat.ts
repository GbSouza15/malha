import type { KeyCheckResult } from "../shared/api";
import { compatPreset, parseModelList, type CompatId } from "../shared/providers";

// Conversa com outro provedor fora da execução: a lista de modelos e o teste da chave. A chave só vai ao endereço do
// próprio provedor (o da lista é do mesmo servidor), e nunca aparece numa mensagem de erro.

export type CompatFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown>; text(): Promise<string> }>;

const hide = (text: string, key?: string) => (key && key.length > 3 ? text.split(key).join("•••") : text);

async function call(f: CompatFetch, url: string, init: { method: string; headers: Record<string, string>; body?: string }, ms: number) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await f(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** A lista de modelos do provedor (vazia se ele não tem lista ou não respondeu). */
export async function listCompatModels(c: { id: CompatId; baseUrl: string }, key: string | undefined, f: CompatFetch): Promise<string[]> {
  const preset = compatPreset(c.id);
  if (!preset) return [];
  // Ollama e "outro": a lista sai do endereço que a pessoa deu; os demais têm o endereço conhecido do provedor.
  const spec =
    preset.id === "custom"
      ? { url: `${c.baseUrl}/v1/models`, format: "openai" as const, auth: true }
      : preset.id === "ollama"
        ? { url: `${c.baseUrl}/api/tags`, format: "ollama" as const, auth: false }
        : preset.models;
  if (!spec) return [];
  const headers: Record<string, string> = { accept: "application/json" };
  if (spec.auth && key) Object.assign(headers, { authorization: `Bearer ${key}`, "x-api-key": key, "anthropic-version": "2023-06-01" });
  try {
    const res = await call(f, spec.url, { method: "GET", headers }, 10_000);
    if (res.status !== 200) return [];
    return parseModelList(await res.json(), spec.format);
  } catch {
    return [];
  }
}

/** Uma mensagem de 1 token ao provedor: confere endereço, chave e modelo de uma vez. */
export async function testCompat(c: { id: CompatId; baseUrl: string; model: string }, key: string | undefined, f: CompatFetch): Promise<KeyCheckResult> {
  if (!key) return { ok: false, reason: "nenhuma chave guardada" };
  try {
    const res = await call(
      f,
      `${c.baseUrl}/v1/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}`, "x-api-key": key, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: c.model, max_tokens: 1, messages: [{ role: "user", content: "oi" }] }),
      },
      30_000,
    );
    if (res.status === 200) return { ok: true };
    let detail = "";
    try {
      const body = (await res.json()) as { error?: { message?: string } | string; message?: string };
      detail = typeof body.error === "string" ? body.error : (body.error?.message ?? body.message ?? "");
    } catch {
      // resposta sem JSON
    }
    const why =
      res.status === 401 || res.status === 403
        ? "o provedor recusou a chave"
        : res.status === 404
          ? "endereço ou modelo não encontrado"
          : res.status === 402
            ? "sem créditos na conta do provedor"
            : res.status === 429
              ? "limite de uso do provedor (tente daqui a pouco)"
              : `o provedor respondeu ${res.status}`;
    return { ok: false, reason: hide(detail ? `${why}: ${detail.slice(0, 200)}` : why, key) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: hide(/abort/i.test(msg) ? "o provedor não respondeu a tempo" : `não consegui falar com o provedor (${msg})`, key) };
  }
}
