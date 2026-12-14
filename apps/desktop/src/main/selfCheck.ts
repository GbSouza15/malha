import type { AgentTool } from "@malha/engine/types";
import { fenceExternal } from "../shared/fence";
import type { AppScanResult, CodeScanResult, SecurityFinding } from "../shared/security";
import { isLocalUrl } from "./proc";

// "Conferir sozinho depois de mudar" (Time do projeto): o SonarQube e a conferência rápida do ZAP viram ferramentas de
// quem conversa com você. Ele roda depois de mudar o código e corrige o que aparecer de novo. Ataques do ZAP nunca:
// a varredura ativa só sai do botão, com confirmação.

export type SelfCheckKind = "sonar" | "zap";

export const SELF_CHECK_TOOLS = { sonar: "conferir_codigo", zap: "conferir_app" } as const;

/** O resultado de uma análise do Sonar, com o que veio a mais da análise (problemas novos e o quality gate). */
export type CodeCheckResult = CodeScanResult & { newIssues?: number; gateStatus?: string; problems?: string[] };

export interface SelfCheckDeps {
  code(cwd: string): Promise<CodeCheckResult>;
  app(url: string): Promise<AppScanResult>;
  /** O endereço fixo do app no projeto, se houver. */
  fixedUrl(): string | undefined;
}

const MAX_FINDINGS = 15;

const line = (f: SecurityFinding) => `- [${f.severity}] ${f.title}${f.where ? ` (${f.where})` : ""}`;

/** O que o Sonar achou, em texto para o agente. */
export function codeReport(r: CodeCheckResult): string {
  const head = [
    r.gateStatus ? `Quality gate: ${r.gateStatus === "OK" ? "aprovado" : r.gateStatus === "ERROR" ? "reprovado" : r.gateStatus}.` : "",
    r.newIssues !== undefined ? `${r.newIssues} ${r.newIssues === 1 ? "problema novo" : "problemas novos"} nesta análise.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const problems = r.problems?.length ? `\nProblemas:\n${r.problems.map((p) => `- ${p}`).join("\n")}` : "";
  const sec = r.findings.length
    ? `\nSegurança (${r.findings.length}):\n${r.findings.slice(0, MAX_FINDINGS).map(line).join("\n")}${r.findings.length > MAX_FINDINGS ? `\n… e mais ${r.findings.length - MAX_FINDINGS}` : ""}`
    : "\nSegurança: nada apontado.";
  return `SonarQube${head ? ` · ${head}` : ""}${problems}${sec}${r.url ? `\nAnálise completa: ${r.url}` : ""}`;
}

/** O que o ZAP achou, em texto para o agente (o que vem do app fica dentro de um envelope). */
export function appReport(r: AppScanResult): string {
  if (!r.findings.length) return `ZAP (conferência rápida, sem ataques) em ${r.url}: nada apontado.`;
  const list = r.findings.slice(0, MAX_FINDINGS).map(line).join("\n");
  const more = r.findings.length > MAX_FINDINGS ? `\n… e mais ${r.findings.length - MAX_FINDINGS}` : "";
  return `ZAP (conferência rápida, sem ataques) em ${r.url}: ${r.findings.length} ${r.findings.length === 1 ? "achado" : "achados"}.\n${fenceExternal("achados-zap", list + more)}`;
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** As ferramentas de conferir sozinho. Falhar não derruba o trabalho: volta um texto que explica. */
export function selfCheckTools(kinds: readonly SelfCheckKind[], cwd: string, deps: SelfCheckDeps): AgentTool[] {
  const tools: AgentTool[] = [];
  if (kinds.includes("sonar")) {
    tools.push({
      name: SELF_CHECK_TOOLS.sonar,
      description:
        "Analisa no SonarQube o código desta pasta, como está agora, e devolve o quality gate, os problemas novos e os achados de segurança. Use depois de mudar o código, antes de responder. Leva de 1 a 5 minutos.",
      params: [],
      run: async () => {
        try {
          return codeReport(await deps.code(cwd));
        } catch (err) {
          return `Não consegui analisar no SonarQube: ${errText(err)}. Siga sem e diga isso na resposta.`;
        }
      },
    });
  }
  if (kinds.includes("zap")) {
    tools.push({
      name: SELF_CHECK_TOOLS.zap,
      description:
        "Faz a conferência rápida do ZAP (só observa, sem ataques) no app rodando neste computador e devolve o que ele achou: cabeçalhos, cookies, dados vazando. Precisa do app rodando. Leva uns 2 minutos.",
      params: [{ name: "endereco", description: "Endereço do app rodando neste computador (ex.: http://localhost:5173). Sem isto, o endereço configurado no projeto.", type: "string", required: false }],
      run: async (json) => {
        let asked = "";
        try {
          const v = JSON.parse(json || "{}") as { endereco?: unknown };
          if (typeof v.endereco === "string") asked = v.endereco.trim();
        } catch {
          /* sem endereço */
        }
        const url = deps.fixedUrl() || asked;
        if (!url) return "Não sei o endereço do app: suba o app (no terminal) e chame de novo com o endereço, ou siga sem e diga isso na resposta.";
        if (!isLocalUrl(url)) return "O ZAP só confere endereços deste computador (localhost). Não conferi.";
        try {
          return appReport(await deps.app(url));
        } catch (err) {
          return `Não consegui conferir com o ZAP: ${errText(err)}. Siga sem e diga isso na resposta.`;
        }
      },
    });
  }
  return tools;
}
