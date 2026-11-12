// Cliente HTTP do servidor Malha (contas, licença, nuvem, modelos). Roda só no processo principal:
// o token de sessão nunca chega à interface.

export class ApiError extends Error {
  constructor(
    /** 0 = não houve resposta (rede). */
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export interface ApiResponse<T> {
  status: number;
  body: T;
}

export class ServerApi {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly timeoutMs = 15_000,
  ) {}

  async request<T = unknown>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<ApiResponse<T>> {
    let res: Response;
    try {
      res = await this.fetchFn(new URL(path, this.baseUrl), {
        method,
        headers: {
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
          ...opts.headers,
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        // Nunca segue redirecionamento: o token só vai para o endereço configurado no build.
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new ApiError(0, "network", timeout ? "O servidor Malha não respondeu a tempo." : "Não foi possível falar com o servidor Malha (sem internet?).");
    }

    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const e = (json as { error?: { code?: string; message?: string } & Record<string, unknown> } | undefined)?.error;
      const { code, message, ...extra } = e ?? {};
      throw new ApiError(res.status, typeof code === "string" ? code : "http_error", typeof message === "string" ? message : `O servidor respondeu com erro ${res.status}.`, extra);
    }
    return { status: res.status, body: json as T };
  }
}
