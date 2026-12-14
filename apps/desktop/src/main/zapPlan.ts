import type { ZapPhaseId, ZapProgressPhase } from "../shared/security";
import { zapExcludeRegex } from "./security";

// O plano de automação do ZAP (zap.sh -cmd -autorun): um arquivo que diz o que fazer, em ordem. Junta numa conferência
// só o que antes eram scripts separados: seguir os links, abrir o app num Firefox (páginas feitas em JavaScript), testar
// as rotas da API (OpenAPI), entrar com uma conta de teste e, só quando a pessoa confirma, atacar.
//
// O ZAP enxerga o app pela ponte (veja `startRelay`), então todo endereço aqui é o da ponte (`origin`).

export type ZapDepth = "quick" | "complete";

export interface ZapPlanOptions {
  /** A origem que o ZAP usa (a ponte), ex.: http://host.docker.internal:40123. */
  origin: string;
  /** O caminho de partida (do endereço do app), ex.: "/" ou "/app". */
  start: string;
  depth: ZapDepth;
  active: boolean;
  /** Abrir o app num Firefox e clicar por ele. */
  js: boolean;
  /** A API: um arquivo copiado para a pasta de trabalho, ou um caminho do app (ex.: /v3/api-docs). */
  api?: { file: string } | { path: string };
  /** Entrar com usuário e senha pela página de login (o ZAP preenche num navegador e entra de novo se cair). */
  login?: { loginPath: string; checkPath: string; username: string; password: string };
  neverAttack?: string[];
}

/** Um texto entre aspas para o YAML (as aspas e escapes do JSON valem no YAML). */
const q = (s: string) => JSON.stringify(s);

/** Minutos de cada etapa por profundidade. */
export const DEPTH_MINUTES: Record<ZapDepth, { spider: number; ajax: number; passive: number; total: number }> = {
  quick: { spider: 1, ajax: 1, passive: 2, total: 8 },
  complete: { spider: 5, ajax: 5, passive: 5, total: 20 },
};

export const ZAP_USER = "malha-teste";

export function zapPlan(o: ZapPlanOptions): { yaml: string; phases: ZapPhaseId[] } {
  const m = DEPTH_MINUTES[o.depth];
  const at = (path: string) => `${o.origin}${path.startsWith("/") ? path : `/${path}`}`;
  const lines: string[] = [];
  const push = (...l: string[]) => lines.push(...l);
  const user = o.login ? `, user: ${q(ZAP_USER)}` : "";
  const phases: ZapPhaseId[] = [];

  push("env:", "  contexts:", `    - name: "malha"`, `      urls: [${q(at(o.start))}]`, `      includePaths: [${q(`^${o.origin.replace(/[.+?^${}()|[\]\\]/g, "\\$&")}.*`)}]`);
  const out = (o.neverAttack ?? []).map(zapExcludeRegex);
  if (out.length) push(`      excludePaths: [${out.map(q).join(", ")}]`);
  if (o.login) {
    push(
      "      authentication:",
      `        method: "browser"`,
      "        parameters:",
      `          loginPageUrl: ${q(at(o.login.loginPath))}`,
      `          browserId: "firefox-headless"`,
      "          loginPageWait: 3",
      // Confere a sessão pedindo a página de quem entrou: desvio (30x) ou 401/403 é "saiu". Com "autodetect" o ZAP
      // entrava de novo várias vezes no meio do rastreamento, e cada entrada abre um Firefox.
      "        verification:",
      `          method: "poll"`,
      `          pollUrl: ${q(at(o.login.checkPath))}`,
      "          pollFrequency: 60",
      `          pollUnits: "requests"`,
      `          loggedOutRegex: ${q("HTTP/[0-9.]+ (?:30[12378]|401|403)")}`,
      "      sessionManagement:",
      `        method: "cookie"`,
      "      users:",
      `        - name: ${q(ZAP_USER)}`,
      "          credentials:",
      `            username: ${q(o.login.username)}`,
      `            password: ${q(o.login.password)}`,
    );
  }
  push("  parameters:", "    failOnError: false", "    failOnWarning: false", "    progressToStdout: true", "jobs:");

  if (o.login) {
    // Pede a página de quem entrou já logado: confere o login (200, não um desvio para o login) e deixa a página no
    // mapa do ZAP, de onde o rastreador segue para o resto da área logada. (Um segundo rastreador começando nela
    // derruba o ZAP 2.17: "Connection pool shut down".)
    phases.push("login");
    push("  - type: requestor", `    parameters: { user: ${q(ZAP_USER)} }`, "    requests:", `      - url: ${q(at(o.login.checkPath))}`, `        method: "GET"`, "        responseCode: 200");
  }

  phases.push("links");
  push("  - type: spider", `    parameters: { context: "malha"${user}, maxDuration: ${m.spider} }`);

  if (o.js) {
    phases.push("js");
    // Sem a conta de teste: no ZAP 2.17 o Firefox do rastreador de JavaScript não consegue entrar ("proxyConnectFailure")
    // e a falha fecha as conexões do ZAP, derrubando as etapas seguintes. Ele olha o que um visitante vê.
    push("  - type: spiderAjax", `    parameters: { context: "malha"${user}, maxDuration: ${m.ajax}, browserId: "firefox-headless" }`);
  }
  if (o.api) {
    phases.push("api");
    const src = "file" in o.api ? `apiFile: ${q(`/zap/wrk/${o.api.file}`)}` : `apiUrl: ${q(at(o.api.path))}`;
    push("  - type: openapi", `    parameters: { ${src}, targetUrl: ${q(o.origin)} }`);
  }
  phases.push("passive");
  push("  - type: passiveScan-wait", `    parameters: { maxDuration: ${m.passive} }`);
  if (o.active) {
    phases.push("active");
    push("  - type: activeScan", `    parameters: { context: "malha"${user}, maxScanDurationInMins: 60 }`);
  }
  push("  - type: report", `    parameters: { template: "traditional-json", reportDir: "/zap/wrk", reportFile: "report.json" }`);
  return { yaml: lines.join("\n") + "\n", phases };
}

const JOB_PHASE: Record<string, ZapPhaseId> = {
  requestor: "login",
  spider: "links",
  spiderAjax: "js",
  openapi: "api",
  "passiveScan-wait": "passive",
  activeScan: "active",
};

/** O andamento da conferência a partir das linhas que o ZAP escreve ("Job spider found 12 URLs"…). */
export class ZapProgress {
  readonly phases: ZapProgressPhase[];
  constructor(ids: ZapPhaseId[]) {
    this.phases = [...new Set(ids)].map((id) => ({ id, state: "wait" }));
  }

  private of(job: string) {
    const id = JOB_PHASE[job];
    return id ? this.phases.find((p) => p.id === id) : undefined;
  }

  /** Lê uma linha; devolve true se o andamento mudou. */
  read(line: string): boolean {
    const m = /^Job (\S+) (started|finished|found (\d+) URLs|added (\d+) URLs)/i.exec(line.trim());
    if (m) {
      const p = this.of(m[1]!);
      if (!p) return false;
      if (m[2] === "started") {
        if (p.state === "ok" || p.state === "fail") return false; // a segunda vez (2º spider): continua contando
        p.state = "run";
      } else if (m[2] === "finished") {
        if (p.state !== "fail") p.state = "ok";
      } else {
        p.count = (p.count ?? 0) + Number(m[3] ?? m[4]);
      }
      return true;
    }
    // O pedido da página de quem entrou voltou com outro código (ex.: 302 para o login): o login não deu certo.
    if (/Difference in response code/i.test(line)) {
      const p = this.phases.find((x) => x.id === "login");
      if (p) {
        p.state = "fail";
        return true;
      }
    }
    return false;
  }

  /** Quando o ZAP termina: o que ainda estava rodando conta como feito. */
  finish(): void {
    for (const p of this.phases) if (p.state === "run") p.state = "ok";
  }

  snapshot(): ZapProgressPhase[] {
    return this.phases.map((p) => ({ ...p }));
  }
}
