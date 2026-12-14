import { fenceExternal } from "./fence";

// Aba Segurança da sessão: o que o SonarQube acha no código e o que o ZAP acha no app rodando, numa lista só.

export type SecuritySeverity = "high" | "medium" | "low" | "info";

export const SEVERITY_ORDER: SecuritySeverity[] = ["high", "medium", "low", "info"];

export interface SecurityFinding {
  /** Estável entre conferências (mesma regra no mesmo lugar). */
  id: string;
  /** "traffic": um teste feito na aba Tráfego que virou achado. */
  source: "sonar" | "zap" | "traffic";
  severity: SecuritySeverity;
  title: string;
  /** Arquivo:linha (código) ou endereço (app). */
  where: string;
  /** Explicação curta, em texto (sem HTML). */
  detail?: string;
  /** Como corrigir, quando a ferramenta diz. */
  fix?: string;
  /** Regra (Sonar) ou CWE/plugin (ZAP). */
  rule?: string;
  /** Sonar: ponto a revisar (pode não ser um problema). */
  review?: boolean;
}

export interface CodeScanResult {
  findings: SecurityFinding[];
  /** A página do projeto no SonarQube. */
  url: string;
  /** "OK", "ERROR" ou "NONE". */
  gate: string;
  at: string;
  /** Quem conversa com você conferiu sozinho, depois de mudar o código. */
  auto?: true;
}

export interface AppScanResult {
  findings: SecurityFinding[];
  url: string;
  active: boolean;
  at: string;
  /** Quem conversa com você conferiu sozinho, depois de mudar o código. */
  auto?: true;
  /** Quantos alertas ficaram de fora (ignorados no projeto, ou "Info" escondidos). */
  hidden?: number;
  /** As etapas e quanto do app cada uma viu. */
  phases?: ZapProgressPhase[];
  depth?: "quick" | "complete";
}

/** As etapas de uma conferência do ZAP, na ordem em que aparecem na tela. */
export type ZapPhaseId = "login" | "links" | "js" | "api" | "passive" | "active";
export type ZapPhaseState = "wait" | "run" | "ok" | "fail";

export interface ZapProgressPhase {
  id: ZapPhaseId;
  state: ZapPhaseState;
  /** Endereços achados (links, JavaScript) ou rotas (API). */
  count?: number;
}

export interface SecurityLog {
  projectId: string;
  line: string;
  /** O andamento da conferência do ZAP, quando muda. */
  phases?: ZapProgressPhase[];
  /** Um resultado que chegou sem a tela pedir (o Claude conferiu sozinho depois de mudar o código). */
  code?: CodeScanResult;
  app?: AppScanResult;
}

export const bySeverity = (a: SecurityFinding, b: SecurityFinding) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity);

export const sourceName = (f: SecurityFinding) => (f.source === "sonar" ? "SonarQube" : f.source === "traffic" ? "Tráfego" : "ZAP");

/** O pedido para o time: o achado vem de uma ferramenta (texto de fora), então vai num envelope. */
export function fixRequest(findings: SecurityFinding[]): string {
  const body = findings
    .map((f) => [`[${f.severity}] ${f.title}`, `onde: ${f.where}`, f.rule ? `regra: ${f.rule}` : "", f.detail ? `detalhe: ${f.detail}` : "", f.fix ? `sugestão da ferramenta: ${f.fix}` : ""].filter(Boolean).join("\n"))
    .join("\n\n");
  const one = findings.length === 1;
  return `${one ? "Corrija este problema de segurança" : `Corrija estes ${findings.length} problemas de segurança`} apontado${one ? "" : "s"} pela aba Segurança (${[...new Set(findings.map(sourceName))].join(" e ")}). Confirme no código antes de mudar; se algum for falso positivo, diga por quê e não mude. Depois conte o que mudou.\n\n${fenceExternal("achados-de-seguranca", body)}`;
}
