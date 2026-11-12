// Confere uma API key com a Anthropic sem gastar tokens: lista modelos (GET /v1/models), que só exige a chave válida.
// O processo principal faz a chamada; a chave não passa pela interface e só vai para a Anthropic.

export type KeyCheck = { ok: true } | { ok: false; reason: string };

export async function checkApiKey(
  key: string,
  fetchFn: typeof fetch = fetch,
  baseUrl = "https://api.anthropic.com",
): Promise<KeyCheck> {
  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}/v1/models?limit=1`, {
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timeout ? "a Anthropic não respondeu a tempo" : "não foi possível falar com a Anthropic (sem internet ou proxy bloqueando?)" };
  }
  if (res.ok) return { ok: true };
  if (res.status === 401) return { ok: false, reason: "a Anthropic recusou a chave (inválida ou revogada)" };
  if (res.status === 403) return { ok: false, reason: "a chave é válida, mas não tem permissão para esta operação" };
  if (res.status === 429) return { ok: true }; // limite de uso: a chave em si foi aceita
  return { ok: false, reason: `a Anthropic respondeu com erro ${res.status}` };
}
