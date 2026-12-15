import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { argvSpawnSpec, type SonarIssue, type SonarSecurity } from "@malha/engine";
import type { ZapImageState } from "../shared/api";
import { bySeverity, type SecurityFinding, type SecuritySeverity, type ZapProgressPhase } from "../shared/security";
import { isLocalUrl } from "./proc";
import { DEPTH_MINUTES, type ZapDepth, ZapProgress, zapPlan } from "./zapPlan";

// Aba Segurança: o SonarQube olha o código; o ZAP (OWASP Zed Attack Proxy, num container do Docker) olha o app rodando.
//
// O ZAP só confere endereços deste computador (localhost): o app em desenvolvimento. Varrer um site de outra pessoa sem
// autorização é ataque, então endereços de fora são recusados aqui, não só na tela. A conferência passiva (baseline)
// só navega e observa as respostas; a ativa (full scan) manda ataques de verdade (injeção, XSS…) e só roda pelo botão,
// depois da confirmação da pessoa.

export const ZAP_IMAGE = "zaproxy/zap-stable";
const ACTIVE_TIMEOUT_MS = 60 * 60_000;
const MAX_TEXT = 600;

const SONAR_SEVERITY: Record<string, SecuritySeverity> = {
  BLOCKER: "high",
  CRITICAL: "high",
  HIGH: "high",
  MAJOR: "medium",
  MEDIUM: "medium",
  MINOR: "low",
  LOW: "low",
  INFO: "info",
};
const ZAP_RISK: Record<string, SecuritySeverity> = { "3": "high", "2": "medium", "1": "low", "0": "info" };
const HOTSPOT: Record<string, SecuritySeverity> = { HIGH: "high", MEDIUM: "medium", LOW: "low" };

/** Texto de um relatório (HTML simples) virando texto corrido e curto. */
export function plainText(html: unknown): string {
  if (typeof html !== "string") return "";
  const text = html
    .replace(/<\/(p|li|div)>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

const fileOf = (component?: string) => component?.replace(/^[^:]+:/, "") ?? "";
const place = (component?: string, line?: number) => [fileOf(component), line].filter((x) => x !== undefined && x !== "").join(":");

function issueSeverity(i: SonarIssue): SecuritySeverity {
  const sev = i.impacts?.find((x) => x.softwareQuality === "SECURITY")?.severity ?? i.impacts?.[0]?.severity ?? i.severity ?? "";
  return SONAR_SEVERITY[sev] ?? "medium";
}

/** Vulnerabilidades e pontos a revisar do SonarQube como achados. */
export function sonarFindings(s: Pick<SonarSecurity, "issues" | "hotspots">): SecurityFinding[] {
  const issues = s.issues.map(
    (i): SecurityFinding => ({
      id: `sonar:${i.rule ?? "?"}:${place(i.component, i.line)}`,
      source: "sonar",
      severity: issueSeverity(i),
      title: (i.message ?? "(sem mensagem)").slice(0, 300),
      where: place(i.component, i.line),
      ...(i.rule ? { rule: i.rule } : {}),
    }),
  );
  const hotspots = s.hotspots.map(
    (h): SecurityFinding => ({
      id: `sonar-hs:${h.key ?? h.ruleKey ?? "?"}:${place(h.component, h.line)}`,
      source: "sonar",
      severity: HOTSPOT[h.vulnerabilityProbability ?? ""] ?? "low",
      title: (h.message ?? "(sem mensagem)").slice(0, 300),
      where: place(h.component, h.line),
      ...(h.ruleKey ? { rule: h.ruleKey } : {}),
      review: true,
    }),
  );
  return [...issues, ...hotspots].sort(bySeverity);
}

interface ZapAlert {
  pluginid?: string;
  alertRef?: string;
  alert?: string;
  name?: string;
  riskcode?: string;
  desc?: string;
  solution?: string;
  cweid?: string;
  instances?: Array<{ uri?: string; method?: string; param?: string }>;
}

/** O relatório JSON do ZAP (`-J`) como achados: um por alerta, com o primeiro endereço onde apareceu. */
export function zapFindings(report: unknown, hostUrl?: string): SecurityFinding[] {
  const sites = (report as { site?: Array<{ alerts?: ZapAlert[] }> } | null)?.site;
  if (!Array.isArray(sites)) throw new Error("o ZAP não gerou um relatório válido");
  const seen = new Map<string, SecurityFinding>();
  for (const site of sites) {
    for (const a of site.alerts ?? []) {
      const id = `zap:${a.pluginid ?? "?"}:${a.alertRef ?? a.pluginid ?? "?"}`;
      if (seen.has(id)) continue;
      const inst = a.instances ?? [];
      // O ZAP enxerga o app pelo endereço do Docker: na tela, volta o endereço que a pessoa conhece.
      const first = (inst[0]?.uri ?? "").replace(/^https?:\/\/host\.docker\.internal(:\d+)?(?=[/?#]|$)/i, (m) => (hostUrl ? new URL(hostUrl).origin : m));
      const more = inst.length > 1 ? ` (+${inst.length - 1})` : "";
      seen.set(id, {
        id,
        source: "zap",
        severity: ZAP_RISK[a.riskcode ?? ""] ?? "info",
        title: plainText(a.alert ?? a.name ?? "alerta do ZAP").slice(0, 300),
        where: `${first}${inst[0]?.param ? ` · ${inst[0].param}` : ""}${more}`,
        ...(plainText(a.desc) ? { detail: plainText(a.desc) } : {}),
        ...(plainText(a.solution) ? { fix: plainText(a.solution) } : {}),
        ...(a.cweid && a.cweid !== "-1" && a.cweid !== "0" ? { rule: `CWE-${a.cweid}` } : {}),
      });
    }
  }
  return [...seen.values()].sort(bySeverity);
}

/** Um valor num arquivo .properties do Java: barra invertida dobrada e o que não for ASCII como \\uXXXX. */
export function propValue(v: string): string {
  if (/[\r\n\0]/.test(v)) throw new Error("valor com quebra de linha não vai para a configuração do ZAP");
  return v.replace(/\\/g, "\\\\").replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** "/api/pagamentos/**" → a expressão que o ZAP usa para deixar o endereço de fora (em qualquer host e porta). */
export function zapExcludeRegex(path: string): string {
  if (!/^\/[\w\-./*~%]{0,199}$/.test(path)) throw new Error(`caminho inválido para o ZAP: ${path.slice(0, 60)}`);
  const body = path
    .split("**")
    .map((part) => part.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*"))
    .join(".*");
  return `^https?://[^/]+${body}(?:[/?#].*)?$`;
}

/**
 * A configuração que o ZAP lê ao subir (arquivo na pasta de trabalho, fora da linha de comando: o login não aparece na
 * lista de processos). O cabeçalho Host volta a ser o original (servidores de desenvolvimento, como o Vite, recusam um
 * Host desconhecido); `neverAttack` fica fora de tudo (spider e ataques); `auth` entra em todo pedido.
 */
export function zapConfigFile(o: { host: string; neverAttack?: string[]; auth?: { header: string; value: string } }): string {
  const lines: string[] = [];
  const rule = (i: number, description: string, header: string, value: string) =>
    lines.push(
      `replacer.full_list(${i}).description=${description}`,
      `replacer.full_list(${i}).enabled=true`,
      `replacer.full_list(${i}).matchtype=REQ_HEADER`,
      `replacer.full_list(${i}).matchstr=${propValue(header)}`,
      `replacer.full_list(${i}).regex=false`,
      `replacer.full_list(${i}).replacement=${propValue(value)}`,
    );
  rule(0, "host", "Host", o.host);
  if (o.auth) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(o.auth.header) || /^host$/i.test(o.auth.header)) throw new Error("nome de cabeçalho inválido");
    rule(1, "login", o.auth.header, o.auth.value);
  }
  (o.neverAttack ?? []).forEach((path, i) => {
    lines.push(
      `globalexcludeurl.url_list.url(${i}).regex=${propValue(zapExcludeRegex(path))}`,
      `globalexcludeurl.url_list.url(${i}).description=${propValue(`nunca atacar ${path}`)}`,
      `globalexcludeurl.url_list.url(${i}).enabled=true`,
    );
  });
  return lines.join("\n") + "\n";
}

export const ZAP_CONFIG_FILE = "malha.prop";

export const ZAP_PLAN_FILE = "plan.yaml";

/**
 * Os argumentos do `docker run` do ZAP: o plano de automação (`ZAP_PLAN_FILE`) e a configuração (`ZAP_CONFIG_FILE`:
 * Host original, caminhos de fora, login por cabeçalho) ficam na pasta de trabalho, fora da linha de comando.
 */
export function zapDockerArgs(o: { workDir: string; name: string }): string[] {
  return ["run", "--rm", "--name", o.name, "-v", `${o.workDir}:/zap/wrk:rw`, ZAP_IMAGE, "zap.sh", "-cmd", "-configfile", `/zap/wrk/${ZAP_CONFIG_FILE}`, "-autorun", `/zap/wrk/${ZAP_PLAN_FILE}`];
}

/**
 * Uma ponte TCP só durante a conferência: escuta em 127.0.0.1 (o que o Docker alcança pelo host.docker.internal) numa
 * porta livre e repassa para o app onde ele estiver. Muitos servidores de desenvolvimento (Vite, Node 17+) escutam só
 * em [::1], que o Docker não alcança. Bytes passam sem mudança (https também).
 */
export function startRelay(url: string): Promise<{ port: number; close(): void }> {
  const u = new URL(url);
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const sockets = new Set<Socket>();
  const server = createServer((inbound) => {
    const outbound = connect({ host, port, autoSelectFamily: true });
    sockets.add(inbound).add(outbound);
    const end = () => {
      inbound.destroy();
      outbound.destroy();
      sockets.delete(inbound);
      sockets.delete(outbound);
    };
    inbound.on("error", end).on("close", end);
    outbound.on("error", end).on("close", end);
    inbound.pipe(outbound).pipe(inbound);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: (server.address() as AddressInfo).port,
        close: () => {
          server.close();
          for (const s of sockets) s.destroy();
        },
      }),
    );
  });
}

export interface ZapRunOptions {
  docker: string;
  url: string;
  active: boolean;
  depth: ZapDepth;
  /** Abrir o app num Firefox (páginas feitas em JavaScript). */
  js: boolean;
  /** A descrição da API: um arquivo do projeto (caminho completo) ou um caminho do app. */
  api?: { file: string } | { path: string };
  onLine(line: string): void;
  /** O andamento por etapa, quando muda. */
  onPhases?(phases: ZapProgressPhase[]): void;
  signal?: AbortSignal;
  /** Tempo máximo (padrão: o da profundidade; a ativa soma o dela). */
  timeoutMs?: number;
  neverAttack?: string[];
  auth?: { header: string; value: string };
  login?: { loginPath: string; checkPath: string; username: string; password: string };
  /** Só confere o login (sem varrer nada). */
  loginOnly?: boolean;
}

/** Roda o ZAP no Docker e devolve os achados e o que cada etapa viu. */
export async function runZap(o: ZapRunOptions): Promise<{ findings: SecurityFinding[]; phases: ZapProgressPhase[] }> {
  if (!isLocalUrl(o.url)) throw new Error("o ZAP só confere endereços deste computador (localhost)");
  const workDir = mkdtempSync(join(tmpdir(), "malha-zap-"));
  const name = `malha-zap-${Date.now()}`;
  const relay = await startRelay(o.url);
  try {
    const u = new URL(o.url);
    writeFileSync(join(workDir, ZAP_CONFIG_FILE), zapConfigFile({ host: u.host, neverAttack: o.neverAttack, auth: o.auth }), "latin1");
    let api: { file: string } | { path: string } | undefined;
    if (o.api && "file" in o.api) {
      const name = `api${extname(o.api.file).toLowerCase() === ".json" ? ".json" : ".yaml"}`;
      copyFileSync(o.api.file, join(workDir, name));
      api = { file: name };
    } else api = o.api;
    const plan = o.loginOnly
      ? loginOnlyPlan(`http://host.docker.internal:${relay.port}`, o.login)
      : zapPlan({ origin: `http://host.docker.internal:${relay.port}`, start: `${u.pathname}${u.search}` || "/", depth: o.depth, active: o.active, js: o.js, api, login: o.login, neverAttack: o.neverAttack });
    // O plano pode ter a senha da conta de teste: fica só na pasta de trabalho, que é apagada no fim.
    writeFileSync(join(workDir, ZAP_PLAN_FILE), plan.yaml, "utf8");
    const progress = new ZapProgress(plan.phases);
    o.onPhases?.(progress.snapshot());
    const spec = argvSpawnSpec(o.docker, zapDockerArgs({ workDir, name }));
    const tail: string[] = [];
    const limit = o.timeoutMs ?? DEPTH_MINUTES[o.depth].total * 60_000 + (o.active ? ACTIVE_TIMEOUT_MS : 0);
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(spec.command, spec.args, { windowsHide: true, windowsVerbatimArguments: spec.verbatim });
      const stop = () => {
        spawn(o.docker, ["rm", "-f", name], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
        child.kill();
      };
      const timer = setTimeout(() => {
        tail.push("passou do tempo limite");
        stop();
      }, limit);
      o.signal?.addEventListener("abort", stop, { once: true });
      // O ZAP 2.17 às vezes não fecha depois do plano (o Java fica aberto). O relatório já está gravado: dá um tempo
      // para ele sair sozinho e, se não sair, encerra o container.
      let closing: ReturnType<typeof setTimeout> | undefined;
      child.on("close", () => clearTimeout(closing));
      let last = "";
      const relayLines = (buf: Buffer) => {
        for (const raw of buf.toString().split(/\r?\n/)) {
          const line = raw.trim();
          if (!line || line === last) continue;
          last = line;
          tail.push(line);
          if (tail.length > 20) tail.shift();
          o.onLine(line.slice(0, 300));
          if (progress.read(line)) o.onPhases?.(progress.snapshot());
          if (!closing && /^Automation plan (succeeded|failures|warnings)/i.test(line)) closing = setTimeout(stop, 20_000);
        }
      };
      child.stdout.on("data", relayLines);
      child.stderr.on("data", relayLines);
      child.on("error", (e) => (clearTimeout(timer), reject(e)));
      child.on("close", (c) => (clearTimeout(timer), resolve(c)));
    });
    if (o.signal?.aborted) throw new Error("conferência cancelada");
    progress.finish();
    const phases = progress.snapshot();
    o.onPhases?.(phases);
    const why = () => tail.slice(-3).join(" · ") || `código ${code}`;
    const dockerFailed = (w: string) => /Unable to find image|pull access denied|error during connect|docker daemon/i.test(w);
    if (o.loginOnly) {
      if (dockerFailed(why())) throw new Error(`o Docker não conseguiu rodar o ZAP: ${why()}`);
      return { findings: [], phases };
    }
    let report: unknown;
    try {
      report = JSON.parse(readFileSync(join(workDir, "report.json"), "utf8"));
    } catch {
      throw new Error(dockerFailed(why()) ? `o Docker não conseguiu rodar o ZAP: ${why()}` : `o ZAP não terminou: ${why()}`);
    }
    return { findings: zapFindings(report, o.url), phases };
  } finally {
    relay.close();
    rmSync(workDir, { recursive: true, force: true });
  }
}

/** Só o pedido da página de quem entrou, já logado: diz se o login funciona. */
function loginOnlyPlan(origin: string, login: ZapRunOptions["login"]) {
  if (!login) throw new Error("configure o login por usuário e senha primeiro");
  const full = zapPlan({ origin, start: "/", depth: "quick", active: false, js: false, login });
  const yaml = full.yaml.slice(0, full.yaml.indexOf("  - type: spider"));
  return { yaml, phases: ["login" as const] };
}

/** A imagem do ZAP no Docker deste computador. */
export async function zapImageState(docker: string | null | undefined, running: boolean): Promise<ZapImageState> {
  if (!docker) return { docker: "missing", image: null };
  if (!running) return { docker: "stopped", image: null };
  const out = await new Promise<string | null>((resolve) => {
    const child = spawn(docker, ["image", "inspect", ZAP_IMAGE, "--format", "{{.Created}}|{{.Size}}"], { windowsHide: true });
    let text = "";
    child.stdout.on("data", (b: Buffer) => (text += b.toString()));
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code === 0 ? text.trim() : null));
  });
  if (!out) return { docker: "running", image: null };
  const [created, size] = out.split("|");
  return { docker: "running", image: { created: created ?? "", sizeBytes: Number(size) || 0 } };
}

/** `docker pull` ou `docker rmi` da imagem do ZAP, com o andamento em `onLine`. */
export function zapImageCommand(docker: string, action: "pull" | "remove", onLine: (line: string) => void, signal?: AbortSignal): Promise<void> {
  const args = action === "pull" ? ["pull", ZAP_IMAGE] : ["rmi", ZAP_IMAGE];
  return new Promise((resolve, reject) => {
    const child = spawn(docker, args, { windowsHide: true });
    let last = "";
    const relay = (b: Buffer) => {
      for (const l of b.toString().split(/\r?\n/)) {
        const t = l.trim();
        if (t && t !== last) onLine((last = t).slice(0, 300));
      }
    };
    child.stdout.on("data", relay);
    child.stderr.on("data", relay);
    signal?.addEventListener("abort", () => child.kill(), { once: true });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(/image is being used|conflict/i.test(last) ? "o ZAP está rodando agora: espere a conferência terminar" : `o Docker não conseguiu (${last || `código ${code}`})`)),
    );
  });
}
