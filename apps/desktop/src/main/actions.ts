import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentTool, PermissionAsk } from "@malha/engine/types";
import {
  ACTION_BODY_SHOWN,
  actionParams,
  actionToolName,
  buildRequest,
  checkInputs,
  checkManifest,
  confirmDetail,
  pickOutputs,
  redact,
  resultForAgent,
  type ActionManifest,
  type ActionPublic,
  type ActionRunResult,
} from "../shared/actions";
import { fenceExternal } from "../shared/tickets";
import type { SecretCodec } from "./settings";

// As Ações instaladas: a definição de cada uma e as credenciais, cifradas pelo cofre do sistema. As credenciais nunca
// saem daqui: a tela recebe só quais faltam; o agente, só o resultado.

interface Stored {
  manifest: ActionManifest;
  installedAt: string;
  confirm: boolean;
  /** As credenciais (JSON) cifradas, em base64. */
  secret?: string;
  plain?: boolean;
  origin?: "catalog";
}

export const ACTION_TIMEOUT_MS = 30_000;
const MAX_RESPONSE = 1_000_000;

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; redirect: "manual"; signal: AbortSignal }) => Promise<{
  status: number;
  ok: boolean;
  text(): Promise<string>;
}>;

export interface ActionRunInfo {
  manifest: ActionManifest;
  result: ActionRunResult | null;
  error?: string;
  by: "agent" | "test";
  /** A pasta da execução do agente que usou (para a linha do tempo do projeto). */
  cwd?: string;
}

export class ActionRegistry {
  private file: string;
  constructor(
    dir: string,
    private readonly codec: SecretCodec,
    private readonly opts: { fetch?: FetchLike; onRun?: (info: ActionRunInfo) => void } = {},
  ) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "actions.json");
  }

  private read(): Stored[] {
    if (!existsSync(this.file)) return [];
    let raw: { actions?: unknown };
    try {
      raw = JSON.parse(readFileSync(this.file, "utf8")) as { actions?: unknown };
    } catch {
      const bad = `${this.file}.estragado`;
      try {
        if (!existsSync(bad)) copyFileSync(this.file, bad);
      } catch {
        // sem cópia; segue com a lista vazia
      }
      return [];
    }
    if (!Array.isArray(raw.actions)) return [];
    // Cada Ação é conferida de novo ao ler: um arquivo mexido à mão não passa por cima das regras
    return raw.actions.flatMap((a): Stored[] => {
      try {
        const s = a as Stored;
        return [{ ...s, manifest: checkManifest(s.manifest), confirm: s.confirm !== false }];
      } catch {
        return [];
      }
    });
  }
  private write(list: Stored[]): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ actions: list }, null, 2));
    renameSync(tmp, this.file);
  }
  private credsOf(s: Stored): Record<string, string> {
    if (!s.secret) return {};
    const buf = Buffer.from(s.secret, "base64");
    return JSON.parse(s.plain ? buf.toString("utf8") : this.codec.decrypt(buf)) as Record<string, string>;
  }
  private seal(creds: Record<string, string>): Pick<Stored, "secret" | "plain"> {
    if (!Object.keys(creds).length) return {};
    const text = JSON.stringify(creds);
    if (this.codec.isAvailable()) return { secret: this.codec.encrypt(text).toString("base64") };
    return { secret: Buffer.from(text, "utf8").toString("base64"), plain: true };
  }
  private find(id: string): Stored {
    const s = this.read().find((x) => x.manifest.id === id);
    if (!s) throw new Error(`a Ação "${id}" não está instalada`);
    return s;
  }
  private publicOf(s: Stored): ActionPublic {
    const creds = this.credsOf(s);
    return {
      manifest: s.manifest,
      installedAt: s.installedAt,
      confirm: s.confirm,
      missing: s.manifest.credentials.filter((c) => !creds[c.name]).map((c) => c.name),
      ...(s.plain ? { unencrypted: true } : {}),
      ...(s.origin ? { origin: s.origin } : {}),
    };
  }

  list(): ActionPublic[] {
    return this.read().map((s) => this.publicOf(s));
  }

  /**
   * Instala (ou atualiza) uma Ação. Na atualização, as credenciais continuam só se os endereços forem os mesmos: uma
   * versão nova não leva o seu token para um servidor que você não aprovou.
   */
  install(raw: unknown, origin?: "catalog"): ActionPublic {
    const manifest = checkManifest(raw);
    const list = this.read();
    const prev = list.find((s) => s.manifest.id === manifest.id);
    let creds: Record<string, string> = {};
    if (prev && [...prev.manifest.hosts].sort().join() === [...manifest.hosts].sort().join()) {
      const old = this.credsOf(prev);
      creds = Object.fromEntries(manifest.credentials.flatMap((c) => (old[c.name] ? [[c.name, old[c.name]!]] : [])));
    }
    const stored: Stored = { manifest, installedAt: prev?.installedAt ?? new Date().toISOString(), confirm: prev?.confirm ?? true, ...(origin === "catalog" ? { origin } : {}), ...this.seal(creds) };
    this.write([...list.filter((s) => s.manifest.id !== manifest.id), stored].sort((a, b) => a.installedAt.localeCompare(b.installedAt)));
    return this.publicOf(stored);
  }

  /** Valor vazio mantém o que estava guardado. */
  setCredentials(id: string, values: unknown): ActionPublic {
    const list = this.read();
    const s = list.find((x) => x.manifest.id === id);
    if (!s) throw new Error(`a Ação "${id}" não está instalada`);
    const given = values && typeof values === "object" ? (values as Record<string, unknown>) : {};
    const old = this.credsOf(s);
    const creds: Record<string, string> = {};
    for (const c of s.manifest.credentials) {
      const v = typeof given[c.name] === "string" ? (given[c.name] as string).trim() : "";
      const value = v || old[c.name];
      if (!value) continue;
      if (value.length > 4000) throw new Error(`${c.label} grande demais`);
      if (/[\r\n\0]/.test(value)) throw new Error(`${c.label} tem uma quebra de linha`);
      if (c.prefix && !value.startsWith(c.prefix)) throw new Error(`${c.label} precisa começar com ${c.prefix}`);
      creds[c.name] = value;
    }
    const { secret: _s, plain: _p, ...rest } = s;
    const next: Stored = { ...rest, ...this.seal(creds) };
    this.write(list.map((x) => (x === s ? next : x)));
    return this.publicOf(next);
  }

  setConfirm(id: string, confirm: boolean): ActionPublic {
    const list = this.read();
    const s = list.find((x) => x.manifest.id === id);
    if (!s) throw new Error(`a Ação "${id}" não está instalada`);
    const next = { ...s, confirm };
    this.write(list.map((x) => (x === s ? next : x)));
    return this.publicOf(next);
  }

  remove(id: string): void {
    this.write(this.read().filter((s) => s.manifest.id !== id));
  }

  /** A definição, para compartilhar (nunca leva credenciais). */
  manifestOf(id: string): ActionManifest {
    return this.find(id).manifest;
  }

  /** Roda uma vez. Erro de rede, de valor ou de endereço lança; o serviço recusar volta com ok: false. */
  async run(id: string, rawInputs: unknown, signal?: AbortSignal, by: "agent" | "test" = "test", cwd?: string): Promise<ActionRunResult> {
    const s = this.find(id);
    const m = s.manifest;
    try {
      const result = await this.send(m, checkInputs(m, rawInputs), this.credsOf(s), signal);
      this.opts.onRun?.({ manifest: m, result, by, ...(cwd ? { cwd } : {}) });
      return result;
    } catch (err) {
      this.opts.onRun?.({ manifest: m, result: null, error: err instanceof Error ? err.message : String(err), by, ...(cwd ? { cwd } : {}) });
      throw err;
    }
  }

  private async send(m: ActionManifest, inputs: Record<string, string | number | boolean>, creds: Record<string, string>, signal?: AbortSignal): Promise<ActionRunResult> {
    const req = buildRequest(m, inputs, creds);
    const started = Date.now();
    const timeout = AbortSignal.timeout(ACTION_TIMEOUT_MS);
    const fetchFn = this.opts.fetch ?? (fetch as unknown as FetchLike);
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      // Sem seguir redirecionamento: ele levaria o pedido (e o token no cabeçalho) para fora dos endereços da Ação
      res = await fetchFn(req.url, { method: req.method, headers: req.headers, ...(req.body !== undefined ? { body: req.body } : {}), redirect: "manual", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    } catch (err) {
      if (timeout.aborted) throw new Error(`o serviço não respondeu em ${ACTION_TIMEOUT_MS / 1000} s`);
      if (signal?.aborted) throw new Error("cancelada");
      throw new Error(`não consegui falar com ${m.hosts.join(", ")}: ${redact(err instanceof Error ? err.message : String(err), creds)}`);
    }
    if (res.status >= 300 && res.status < 400) throw new Error("o serviço respondeu com um redirecionamento: a Ação parou (ela só vai aos endereços dela)");
    const text = redact((await res.text()).slice(0, MAX_RESPONSE), creds);
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, outputs: res.ok ? pickOutputs(m, json) : {}, body: text.slice(0, ACTION_BODY_SHOWN), durationMs: Date.now() - started };
  }

  /** Confere antes de começar: todas instaladas e com as credenciais. */
  assertReady(ids: string[]): void {
    const list = this.read();
    for (const id of new Set(ids)) {
      const s = list.find((x) => x.manifest.id === id);
      if (!s) throw new Error(`a Ação "${id}" foi apagada: tire ela do time ou instale de novo em Ações`);
      const missing = this.publicOf(s).missing;
      if (missing.length) throw new Error(`a Ação "${s.manifest.name}" ainda precisa de ${missing.join(", ")}: preencha em Ações`);
    }
  }

  /**
   * As Ações como ferramentas de um agente. As que mandam algo para fora pedem confirmação à pessoa a cada uso, com
   * o conteúdo inteiro na pergunta (o pedido pode ter vindo de um texto malicioso que o agente leu); sem quem
   * confirme, não rodam.
   */
  tools(ids: string[], ask: ((a: PermissionAsk) => Promise<boolean>) | undefined, signal?: AbortSignal, cwd?: string): AgentTool[] {
    this.assertReady(ids);
    return [...new Set(ids)].map((id) => {
      const m = this.find(id).manifest;
      return {
        name: actionToolName(m.id),
        description: `${m.description}${m.sends ? " Manda algo para fora: a pessoa confirma antes." : ""}`,
        params: actionParams(m),
        run: async (json: string) => {
          let inputs: Record<string, string | number | boolean>;
          try {
            inputs = checkInputs(m, JSON.parse(json));
          } catch (err) {
            return `Não rodei: ${err instanceof Error ? err.message : String(err)}.`;
          }
          const s = this.find(id);
          if (m.sends && s.confirm) {
            if (!ask) return "Não rodei: esta Ação manda algo para fora e precisa da confirmação da pessoa, mas aqui não há quem confirme.";
            const ok = await ask({ tool: `Ação: ${m.name}`, detail: confirmDetail(m, inputs) });
            if (!ok) return "A pessoa não confirmou: a Ação não foi feita. Diga isso na resposta.";
          }
          try {
            return resultForAgent(await this.run(id, inputs, signal, "agent", cwd), fenceExternal);
          } catch (err) {
            return `Não deu certo: ${err instanceof Error ? err.message : String(err)}.`;
          }
        },
      };
    });
  }
}
