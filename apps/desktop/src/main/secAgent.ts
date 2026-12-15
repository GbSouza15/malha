import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";
import type { AgentRunner } from "@malha/engine";
import { parseGraph, type Graph } from "@malha/graph-schema";
import type { Project } from "../shared/api";
import {
  askText,
  curlFor,
  firstPrompt,
  freshItems,
  isFinalItem,
  isOwasp,
  nextPrompt,
  planHttp,
  planTool,
  readRound,
  redactSecrets,
  ROUND_SCHEMA,
  SEC_SEVERITIES,
  summarizeTool,
  systemPrompt,
  toolInfo,
  type ActionResult,
  type HttpPlan,
  type OwaspCode,
  type SecAction,
  type SecAsk,
  type SecAskKind,
  type SecItemState,
  type SecMode,
  type SecSeverity,
  type SecTest,
  type SecTestFinding,
  type SecToolId,
  type SecUser,
  type ToolPlan,
} from "../shared/secAgent";
import type { SecurityFinding } from "../shared/security";
import { loginFromHeader, loginWithBrowser, type SecLogin } from "./secLogin";
import { openSandbox, type Sandbox } from "./secTools";
import { apiFilePath, detectApp } from "./zapDetect";

// O agente de segurança: rodadas com a IA (que só lê o código e pede ações em JSON) e o Malha executando cada ação com
// as regras do código. Um teste por projeto de cada vez; o estado vai para a tela a cada mudança e fica guardado.

export const AGENT_NODE = "seguranca";

export interface SecDeps {
  project: Project;
  conversationId: string | null;
  /** A pasta que o agente lê (a cópia da sessão, ou a do projeto). */
  cwd: string;
  url: string;
  mode: SecMode;
  docker: string;
  config: {
    never: string[];
    api: { mode: "file" } | { mode: "url"; path: string } | { mode: "off" };
    login?: { loginPath: string; checkPath: string; username: string; password: string };
    loginB?: { loginPath: string; checkPath: string; username: string; password: string };
    auth?: { header: string; value: string };
  };
  /** O runner da IA para um grafo (o mesmo de "Melhorar com IA"). */
  runnerFor(graph: Graph): AgentRunner;
  /** A conferência do ZAP do Malha (a mesma da aba Segurança). */
  zap(active: boolean, signal: AbortSignal): Promise<SecurityFinding[]>;
  onChange(t: SecTest): void;
  audit(command: string): void;
}

const LIMITS: Record<SecMode, { minutes: number; rounds: number; budgetUsd: number }> = {
  light: { minutes: 12, rounds: 15, budgetUsd: 2 },
  full: { minutes: 45, rounds: 45, budgetUsd: 6 },
};

/** Pedidos por segundo ao app, no máximo (os da IA; as ferramentas têm o limite delas na linha de comando). */
const RATE = 20;

const ASK_ITEM: Record<SecAskKind, OwaspCode> = { mudar: "A01", "zap-ativo": "A05", sqlmap: "A05", dalfox: "A05", schemathesis: "A10" };

// ── Guardar ──

const dir = () => join(app.getPath("userData"), "seguranca");
const fileOf = (projectId: string) => join(dir(), `${projectId.replace(/[^\w-]/g, "_")}.json`);

export function savedTests(projectId: string): SecTest[] {
  try {
    const all = JSON.parse(readFileSync(fileOf(projectId), "utf8")) as SecTest[];
    return Array.isArray(all) ? all.filter((t) => t && typeof t.id === "string") : [];
  } catch {
    return [];
  }
}

export function saveTest(t: SecTest): void {
  mkdirSync(dir(), { recursive: true });
  const all = [t, ...savedTests(t.projectId).filter((x) => x.id !== t.id)].slice(0, 10).map((x) => ({ ...x, log: x.log.slice(-300) }));
  const f = fileOf(t.projectId);
  writeFileSync(`${f}.tmp`, JSON.stringify(all, null, 1), "utf8");
  renameSync(`${f}.tmp`, f);
}

// ── Um teste ──

interface Sent {
  plan: HttpPlan;
  status: number;
  length: number;
  hash: string;
  summary: string;
}

export class SecRun {
  readonly test: SecTest;
  private readonly ctl = new AbortController();
  private readonly granted = new Set<SecAskKind>();
  private readonly denied = new Set<SecAskKind>();
  private pending: { ask: SecAsk; resolve(ok: boolean): void } | null = null;
  private readonly sent = new Map<number, Sent>();
  private readonly toolsRan = new Set<SecToolId>();
  private logins = new Map<SecUser, SecLogin>();
  private sandbox: Sandbox | null = null;
  private nextReq = 1;
  private lastSend = 0;
  private workMs = 0;
  private costUsd = 0;

  constructor(private readonly d: SecDeps) {
    this.test = {
      id: randomUUID(),
      projectId: d.project.id,
      conversationId: d.conversationId,
      mode: d.mode,
      url: d.url,
      startedAt: new Date().toISOString(),
      status: "preparing",
      items: freshItems(),
      findings: [],
      log: [],
      messages: [],
      requests: 0,
      logins: [],
    };
  }

  get signal() {
    return this.ctl.signal;
  }

  cancel(): void {
    this.ctl.abort();
    this.pending?.resolve(false);
  }

  answer(askId: string, ok: boolean): boolean {
    if (!this.pending || this.pending.ask.id !== askId) return false;
    this.pending.resolve(ok);
    return true;
  }

  private changed(): void {
    this.d.onChange(this.test);
  }

  private log(who: string, text: string, tone?: "ok" | "bad"): void {
    this.test.log.push({ at: new Date().toISOString(), who, text: redactSecrets(text).slice(0, 400), ...(tone ? { tone } : {}) });
    if (this.test.log.length > 500) this.test.log.splice(0, this.test.log.length - 500);
    this.changed();
  }

  private setItem(code: OwaspCode, state: SecItemState, summary?: string): void {
    const it = this.test.items.find((i) => i.code === code);
    if (!it) return;
    // Um item que já tem achado não volta a "sem achado".
    if (it.state === "achado" && (state === "sem_achado" || state === "checando")) return;
    const was = it.state;
    it.state = state;
    if (summary !== undefined && summary.trim()) it.summary = summary.trim().slice(0, 240);
    // Terminou sem dizer o resultado: não deixa o texto de quando começou ("Verificando…").
    else if (was === "checando" && isFinalItem(state)) it.summary = "";
    this.changed();
  }

  /** Roda o teste até o fim (ou até parar). Nunca lança: o erro vira o estado "falhou". */
  async run(): Promise<SecTest> {
    const started = Date.now();
    const lim = LIMITS[this.d.mode];
    try {
      this.d.audit(`Agente de segurança: teste ${this.d.mode === "light" ? "leve" : "completo"} em ${this.d.url}`);
      await this.loginAll();
      this.log("Malha", "preparando a rede isolada do teste…");
      this.sandbox = await openSandbox(this.d.docker, this.d.url, this.d.cwd);
      this.test.status = "running";
      this.changed();

      const graph = parseGraph({
        version: 1,
        id: "malha-agente-seguranca",
        name: "Agente de segurança",
        entry: AGENT_NODE,
        limits: { maxVisitsPerNode: 1, maxBudgetUsd: lim.budgetUsd },
        nodes: [{ id: AGENT_NODE, type: "agent", label: "Agente de segurança", role: "testador de segurança de apps web", systemPrompt: systemPrompt(), allowedTools: ["Read", "Glob", "Grep"], permissionMode: "dontAsk", outputSchema: ROUND_SCHEMA }],
        edges: [],
      });
      const node = graph.nodes.find((n) => n.id === AGENT_NODE);
      if (!node || node.type !== "agent") throw new Error("agente ausente");
      const runner = this.d.runnerFor(graph);
      const apiDesc = this.apiCtx();
      let prompt = firstPrompt({
        project: this.d.project.name,
        url: this.d.url,
        mode: this.d.mode,
        never: this.d.config.never,
        users: this.test.logins,
        ...(apiDesc ? { api: "file" in apiDesc ? `arquivo ${apiDesc.file}` : `no app em ${apiDesc.path}` } : {}),
        minutes: lim.minutes,
      });
      let resume: string | undefined;
      let round = 0;
      let quiet = 0;
      let tick = Date.now();
      const work = () => {
        if (this.test.status !== "waiting") this.workMs += Date.now() - tick;
        tick = Date.now();
      };
      while (true) {
        work();
        if (this.signal.aborted) throw new Error("teste cancelado");
        if (this.workMs > lim.minutes * 60_000) {
          this.log("Malha", `o tempo do teste (${lim.minutes} min) acabou`);
          break;
        }
        if (++round > lim.rounds) {
          this.log("Malha", "o número de rodadas acabou");
          break;
        }
        if (this.costUsd > lim.budgetUsd) {
          this.log("Malha", "o limite de custo do teste acabou");
          break;
        }
        const result = await runner.run({ node, prompt, cwd: this.d.cwd, signal: this.signal, session: resume ? { resume } : {} });
        if (result.sessionId) resume = result.sessionId;
        this.costUsd += result.costUsd ?? 0;
        const r = readRound(result.output);
        if (r.mensagem) {
          this.test.messages.push({ at: new Date().toISOString(), text: r.mensagem });
          this.log("agente", r.mensagem);
        }
        const results: ActionResult[] = [];
        for (const a of r.acoes) {
          if (this.signal.aborted) break;
          results.push(await this.act(a, () => work()));
        }
        work();
        const left = Math.max(0, Math.round((lim.minutes * 60_000 - this.workMs) / 60_000));
        if (r.fim) break;
        quiet = r.acoes.length ? 0 : quiet + 1;
        if (quiet >= 3) {
          this.log("Malha", "o agente parou de mandar ações");
          break;
        }
        prompt = nextPrompt(round, results, { items: this.test.items, minutesLeft: left, requests: this.test.requests });
      }
      for (const i of this.test.items) if (!isFinalItem(i.state)) ((i.state = "pulado"), (i.summary ||= "não deu tempo de testar"));
      this.test.status = "done";
      this.test.why = undefined;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.test.status = this.signal.aborted ? "cancelled" : "failed";
      this.test.why = this.signal.aborted ? "teste parado" : msg.slice(0, 400);
      this.log("Malha", this.signal.aborted ? "teste parado" : `o teste parou: ${msg}`, "bad");
    } finally {
      this.pending = null;
      this.test.ask = undefined;
      await this.sandbox?.close().catch(() => undefined);
      this.test.endedAt = new Date().toISOString();
      this.log("Malha", `fim · ${Math.round((Date.now() - started) / 60_000)} min · ${this.test.findings.length} achado(s) confirmado(s)`);
      this.changed();
    }
    return this.test;
  }

  private apiCtx(): { file: string } | { path: string } | undefined {
    const api = this.d.config.api;
    if (api.mode === "url") return { path: api.path };
    if (api.mode === "off") return undefined;
    const traits = detectApp(this.d.project.repo);
    if (!traits.apiFile || !apiFilePath(this.d.project.repo, traits.apiFile)) return undefined;
    return { file: traits.apiFile };
  }

  private async loginAll(): Promise<void> {
    const origin = new URL(this.d.url).origin;
    const c = this.d.config;
    if (c.auth) {
      this.logins.set("A", loginFromHeader(c.auth.header, c.auth.value));
      this.test.logins.push({ who: "A", ok: true, detail: `cabeçalho ${c.auth.header}` });
    }
    for (const [who, l] of [["A", c.login], ["B", c.loginB]] as const) {
      if (!l || this.logins.has(who)) continue;
      this.log("Malha", `entrando como Usuário ${who}…`);
      const r = await loginWithBrowser({ origin, loginPath: l.loginPath, checkPath: l.checkPath, username: l.username, password: l.password }).catch((e: unknown) => ({ ok: false, detail: e instanceof Error ? e.message : "erro", login: undefined }));
      if (r.ok && r.login) this.logins.set(who, r.login);
      this.test.logins.push({ who, ok: r.ok, detail: r.detail });
      this.log("Malha", `Usuário ${who}: ${r.detail}`, r.ok ? "ok" : "bad");
    }
  }

  /** Pergunta à pessoa (uma vez por tipo, por teste). Enquanto espera, o tempo do teste não corre. */
  private async permit(kind: SecAskKind, o: { targets?: string[]; estimate?: number }): Promise<boolean> {
    if (this.granted.has(kind)) return true;
    if (this.denied.has(kind)) return false;
    const host = new URL(this.d.url).host;
    const text = askText(kind, { host, ...o, never: this.d.config.never.length });
    const ask: SecAsk = { id: randomUUID(), kind, ...text };
    const item = this.test.items.find((i) => i.code === ASK_ITEM[kind]);
    const before = item?.state;
    if (item && !isFinalItem(item.state)) item.state = "esperando";
    this.test.ask = ask;
    this.test.status = "waiting";
    this.log("Malha", `esperando você: ${ask.title}`);
    const ok = await new Promise<boolean>((resolve) => (this.pending = { ask, resolve }));
    this.pending = null;
    this.test.ask = undefined;
    if (this.signal.aborted) return false;
    this.test.status = "running";
    if (item && item.state === "esperando") item.state = before === "esperando" || !before ? "checando" : before;
    (ok ? this.granted : this.denied).add(kind);
    this.log("você", ok ? `liberou: ${ask.title}` : `não liberou: ${ask.title}`, ok ? "ok" : undefined);
    return ok;
  }

  private async act(a: SecAction, work: () => void): Promise<ActionResult> {
    try {
      switch (a.tipo) {
        case "item":
          return this.actItem(a);
        case "achado":
          return await this.actFinding(a);
        case "http":
          return await this.actHttp(a, work);
        case "ferramenta":
          return await this.actTool(a, work);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (this.signal.aborted) throw err;
      return { label: `${a.tipo}`, text: `erro: ${msg.slice(0, 300)}` };
    }
  }

  private actItem(a: SecAction): ActionResult {
    if (!isOwasp(a.codigo)) return { label: `item ${a.codigo}`, text: "código inválido: use A01 a A10" };
    const states: SecItemState[] = ["checando", "sem_achado", "achado", "decidir", "pulado"];
    const st = states.find((s) => s === a.estado);
    if (!st) return { label: `item ${a.codigo}`, text: "estado inválido" };
    if (st === "achado" && !this.test.findings.some((f) => f.code === a.codigo)) return { label: `item ${a.codigo}`, text: "sem achado confirmado neste item ainda: mande o achado com a prova antes" };
    this.setItem(a.codigo, st, a.texto);
    return { label: `item ${a.codigo} → ${st}`, text: "ok" };
  }

  private async actFinding(a: SecAction): Promise<ActionResult> {
    const label = `achado ${a.codigo} ${a.titulo.slice(0, 60)}`;
    if (!isOwasp(a.codigo)) return { label, text: "código inválido: use A01 a A10" };
    const severity = SEC_SEVERITIES.find((s) => s === a.gravidade) as SecSeverity | undefined;
    if (!severity) return { label, text: "gravidade inválida: alta, media ou baixa" };
    if (!a.titulo) return { label, text: "falta o título" };
    const base = { id: randomUUID(), code: a.codigo, severity, title: a.titulo, explain: a.texto, ...(a.onde ? { where: a.onde } : {}), ...(a.corrigir ? { fix: a.corrigir } : {}) };
    let finding: SecTestFinding | null = null;
    const ref = a.prova.match(/^#?(\d+)$/);
    if (ref) {
      const sent = this.sent.get(Number(ref[1]));
      if (!sent) return { label, text: `não existe o pedido #${ref[1]}` };
      // Repete o mesmo pedido: só entra se der igual.
      const again = await this.send(sent.plan);
      const same = again.status === sent.status && (again.hash === sent.hash || Math.abs(again.length - sent.length) <= Math.max(40, sent.length * 0.1));
      this.log("Malha", `repetiu #${ref[1]}: ${same ? "deu igual" : `deu diferente (${sent.status} → ${again.status})`}`, same ? "ok" : undefined);
      if (!same) return { label, text: `repeti o pedido #${ref[1]} e não deu igual (${sent.status} → ${again.status}, ${sent.length} → ${again.length} bytes): não entrou no relatório. Confira e mande de novo se for o caso.` };
      const who = sent.plan.as === "anonimo" ? "sem login" : `como Usuário ${sent.plan.as}`;
      finding = {
        ...base,
        confirmed: "duas_vezes",
        proof: { request: `${sent.plan.method} ${sent.plan.url.pathname}${sent.plan.url.search} (${who})`, response: `→ ${sent.summary}` },
        repeat: curlFor(sent.plan),
        replay: { method: sent.plan.method, path: `${sent.plan.url.pathname}${sent.plan.url.search}`, as: sent.plan.as, headers: sent.plan.headers, ...(sent.plan.body !== undefined ? { body: sent.plan.body } : {}), status: sent.status },
      };
    } else if (a.prova && this.toolsRan.has((a.prova.toLowerCase() === "testssl.sh" ? "testssl" : a.prova.toLowerCase() === "osv-scanner" ? "osv" : a.prova.toLowerCase()) as SecToolId)) {
      finding = { ...base, confirmed: "ferramenta", tool: a.prova };
    } else if (!a.prova && a.onde) {
      finding = { ...base, confirmed: "codigo" };
    } else {
      return { label, text: "achado sem prova: diga o número do pedido (#n), uma ferramenta que você rodou, ou o arquivo:linha em onde" };
    }
    // O mesmo problema duas vezes vira um só.
    const dup = this.test.findings.find((f) => f.code === finding!.code && f.title.toLowerCase() === finding!.title.toLowerCase());
    if (dup) return { label, text: "já está no relatório" };
    this.test.findings.push(finding);
    this.setItem(finding.code, "achado");
    this.log("Malha", `achado confirmado (${finding.severity}): ${finding.title}`, "bad");
    return { label, text: "entrou no relatório" };
  }

  private async actHttp(a: SecAction, work: () => void): Promise<ActionResult> {
    const users = [...this.logins.keys()];
    const p = planHttp(a, { origin: new URL(this.d.url).origin, never: this.d.config.never, users });
    if (!p.ok) return { label: `http ${a.metodo} ${a.caminho}`, text: `recusado: ${p.why}` };
    if (p.plan.writes) {
      if (this.d.mode === "light") return { label: `http ${a.metodo} ${a.caminho}`, text: "recusado: o teste leve só lê (GET, HEAD, OPTIONS)" };
      work();
      if (!(await this.permit("mudar", {}))) return { label: `http ${a.metodo} ${a.caminho}`, text: "a pessoa não liberou pedidos que mudam dados: siga sem eles" };
    }
    const n = this.nextReq++;
    const res = await this.send(p.plan);
    this.sent.set(n, { plan: p.plan, ...res });
    const who = p.plan.as === "anonimo" ? "sem login" : `como ${p.plan.as}`;
    this.log("agente", `#${n} ${p.plan.method} ${p.plan.url.pathname}${p.plan.url.search} ${who} → ${res.status || "falhou"}`);
    return { label: `#${n} http ${p.plan.method} ${p.plan.url.pathname}${p.plan.url.search} (${who})`, text: res.text };
  }

  /** Manda um pedido ao app (com o login do usuário) e devolve o resumo que a IA vê, sem os segredos. */
  private async send(plan: HttpPlan): Promise<{ status: number; length: number; hash: string; summary: string; text: string }> {
    const gap = 1000 / RATE - (Date.now() - this.lastSend);
    if (gap > 0) await new Promise((r) => setTimeout(r, gap));
    this.lastSend = Date.now();
    this.test.requests++;
    const headers = new Headers();
    for (const [k, v] of plan.headers) headers.set(k, v);
    const login = plan.as !== "anonimo" ? this.logins.get(plan.as) : undefined;
    if (login?.cookie) headers.set("Cookie", login.cookie);
    if (login?.auth) headers.set("Authorization", login.auth);
    if (login?.extra) headers.set(login.extra[0], login.extra[1]);
    if (plan.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", /^\s*[[{]/.test(plan.body) ? "application/json" : "application/x-www-form-urlencoded");
    try {
      const res = await fetch(plan.url, { method: plan.method, headers, ...(plan.body !== undefined ? { body: plan.body } : {}), redirect: "manual", signal: AbortSignal.any([this.signal, AbortSignal.timeout(20_000)]) });
      const buf = Buffer.from(await res.arrayBuffer());
      const body = buf.subarray(0, 60_000).toString("utf8");
      const type = res.headers.get("content-type") ?? "";
      const watch = ["content-type", "location", "access-control-allow-origin", "access-control-allow-credentials", "content-security-policy", "x-content-type-options", "x-frame-options", "strict-transport-security", "server", "x-powered-by", "www-authenticate"];
      const hdr = watch.flatMap((k) => (res.headers.has(k) ? [`${k}: ${(res.headers.get(k) ?? "").slice(0, 200)}`] : []));
      const cookies = (res.headers.getSetCookie?.() ?? []).map((c) => {
        const [pair, ...attrs] = c.split(";");
        return `set-cookie: ${pair!.split("=")[0]}=[valor]; ${attrs.map((x) => x.trim()).join("; ")}`;
      });
      const summary = `${res.status} ${res.statusText} · ${type.split(";")[0] || "sem tipo"} · ${buf.length} bytes`;
      const shown = /json|text|xml|html|javascript|problem/i.test(type) || !type ? body.slice(0, 2500) : `(${buf.length} bytes de ${type})`;
      const text = redactSecrets([`HTTP ${res.status} ${res.statusText}`, ...hdr, ...cookies, "", shown].join("\n"));
      return { status: res.status, length: buf.length, hash: createHash("sha256").update(buf).digest("hex"), summary, text };
    } catch (err) {
      if (this.signal.aborted) throw err;
      const msg = err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : String(err);
      return { status: 0, length: 0, hash: "", summary: "sem resposta", text: `o pedido falhou: ${msg.slice(0, 200)}` };
    }
  }

  private toolCtx() {
    const api = this.apiCtx();
    return { origin: new URL(this.d.url).origin, never: this.d.config.never, mode: this.d.mode, ...(api ? { api } : {}), login: this.logins.has("A") };
  }

  private async actTool(a: SecAction, work: () => void): Promise<ActionResult> {
    const p = planTool(a, this.toolCtx());
    const name = isToolName(a.ferramenta) ? toolInfo(a.ferramenta).name : a.ferramenta;
    if (!p.ok) return { label: `ferramenta ${name}`, text: `recusado: ${p.why}` };
    const plan = p.plan;
    if (plan.ask) {
      work();
      if (!(await this.permit(plan.ask, { ...(plan.targets ? { targets: plan.targets } : {}), ...(plan.estimate ? { estimate: plan.estimate } : {}) }))) {
        return { label: `ferramenta ${name}`, text: "a pessoa não liberou esta ferramenta: siga sem ela" };
      }
    }
    this.toolsRan.add(plan.tool);
    this.log(name, plan.targets?.length ? `rodando em ${plan.targets.length} caminho(s)…` : "rodando…");
    const text = plan.tool === "zap" ? await this.runZap(plan) : await this.runContainer(plan);
    this.log(name, text.split("\n")[0]!.slice(0, 200));
    return { label: `ferramenta ${name}${plan.active ? " (ativo)" : ""}`, text };
  }

  private async runZap(plan: ToolPlan): Promise<string> {
    const findings = await this.d.zap(!!plan.active, this.signal);
    if (!findings.length) return "o ZAP não apontou nada";
    return findings
      .slice(0, 50)
      .map((f) => `[${f.severity}] ${f.title} · ${f.where}${f.rule ? ` (${f.rule})` : ""}`)
      .join("\n");
  }

  private async runContainer(plan: ToolPlan): Promise<string> {
    if (!this.sandbox) throw new Error("a rede do teste não está pronta");
    const login = this.logins.get("A");
    const parts: string[] = [];
    for (const argv of plan.runs) {
      const r = await this.sandbox.run(argv, { net: plan.net, timeoutMs: plan.timeoutMs, signal: this.signal, ...(login && plan.net === "app" ? { login: { cookie: login.cookie, auth: login.auth } } : {}) });
      if (this.signal.aborted) throw new Error("teste cancelado");
      if (/Unable to find image|No such image/i.test(r.err)) throw new Error("as ferramentas não estão prontas: prepare em Segurança › Agente de segurança");
      // Falhou sem dizer nada no stdout: o motivo está no stderr (o resumo passa por redactSecrets).
      const head = plan.runs.length > 1 ? `${argv.find((x) => x.startsWith("http")) ?? ""}\n` : "";
      parts.push(head + summarizeTool(plan.tool, `${r.out}\n${plan.tool === "sqlmap" || (r.code !== 0 && !r.out.trim()) ? r.err.slice(-4000) : ""}`, r.code) + (r.timedOut ? "\n(passou do tempo e foi parada)" : ""));
    }
    return parts.join("\n\n").slice(0, 8000);
  }
}

const isToolName = (v: string): v is SecToolId => ["zap", "nuclei", "sqlmap", "dalfox", "schemathesis", "ffuf", "testssl", "semgrep", "gitleaks", "osv"].includes(v);

/**
 * "Testar de novo" um achado: entra de novo como o mesmo usuário e manda o pedido da prova. Se a resposta mudou para
 * uma recusa (4xx), conta como corrigido; se continua igual, o problema continua.
 */
export async function recheckFinding(o: { url: string; finding: SecTestFinding; config: SecDeps["config"] }): Promise<NonNullable<SecTestFinding["recheck"]>> {
  const r = o.finding.replay;
  if (!r) throw new Error("este achado não veio de um pedido: peça um teste novo para conferir");
  const origin = new URL(o.url).origin;
  const where = new URL(r.path, origin);
  if (where.origin !== origin) throw new Error("só o endereço do app do projeto");
  const headers = new Headers(r.headers);
  if (r.as !== "anonimo") {
    const l = r.as === "A" ? o.config.login : o.config.loginB;
    let login: SecLogin | undefined;
    if (r.as === "A" && o.config.auth) login = loginFromHeader(o.config.auth.header, o.config.auth.value);
    else if (l) {
      const got = await loginWithBrowser({ origin, loginPath: l.loginPath, checkPath: l.checkPath, username: l.username, password: l.password });
      if (!got.ok || !got.login) throw new Error(`o Usuário ${r.as} não entrou: ${got.detail}`);
      login = got.login;
    }
    if (!login) throw new Error(`o Usuário ${r.as} não está configurado`);
    if (login.cookie) headers.set("Cookie", login.cookie);
    if (login.auth) headers.set("Authorization", login.auth);
    if (login.extra) headers.set(login.extra[0], login.extra[1]);
  }
  if (r.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", /^\s*[[{]/.test(r.body) ? "application/json" : "application/x-www-form-urlencoded");
  const res = await fetch(where, { method: r.method, headers, ...(r.body !== undefined ? { body: r.body } : {}), redirect: "manual", signal: AbortSignal.timeout(20_000) });
  await res.arrayBuffer().catch(() => undefined);
  const fixed = res.status !== r.status && res.status >= 400 && res.status < 500;
  return { at: new Date().toISOString(), fixed, detail: fixed ? `agora responde ${res.status} (antes ${r.status}): corrigido` : `ainda responde ${res.status}${res.status === r.status ? ", igual a antes" : ` (antes ${r.status})`}` };
}
