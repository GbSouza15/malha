import { t } from "./i18n";

// Os passos de um agente (as ferramentas que ele usou entre duas falas) em linhas curtas: "Leu 3 arquivos",
// "Editou ListaPedidos.tsx", "Rodou pnpm test". Cada passo chega como "Ferramenta argumento" (do Claude Code e do
// Codex); leituras e buscas seguidas viram uma linha só.

export type StepKind = "read" | "search" | "edit" | "create" | "run" | "web" | "plan" | "call" | "other";

export interface StepLine {
  kind: StepKind;
  /** O verbo ("Leu", "Editou"…). */
  verb: string;
  /** O alvo, em fonte de código: o arquivo, o comando, o termo buscado. Vazio quando a linha agrupa vários. */
  target: string;
  /** Quantos passos a linha junta (leituras seguidas, por exemplo). */
  count: number;
  /** Os passos como chegaram, para abrir a linha. */
  raw: string[];
}

const KIND: Record<string, StepKind> = {
  Read: "read",
  NotebookRead: "read",
  LS: "read",
  Grep: "search",
  Glob: "search",
  ToolSearch: "search",
  Edit: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  Write: "create",
  Bash: "run",
  PowerShell: "run",
  BashOutput: "run",
  WebFetch: "web",
  WebSearch: "web",
  TodoWrite: "plan",
  Task: "call",
  Agent: "call",
};

const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) ?? p;

/** "20441" → "20 mil". */
const thousands = (n: string) => t("{n} mil", { n: Math.max(1, Math.round(Number(n) / 1000)) });

function parse(step: string): { kind: StepKind; tool: string; arg: string } {
  const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(step.trim());
  const tool = m?.[1] ?? step;
  const arg = (m?.[2] ?? "").trim();
  // Um aviso solto (não é "Ferramenta argumento"): vai inteiro.
  if (!/^[A-Za-z_][\w-]*$/.test(tool)) return { kind: "other", tool: step.trim(), arg: "" };
  if (tool.startsWith("mcp__")) return { kind: "other", tool, arg };
  return { kind: KIND[tool] ?? "other", tool, arg };
}

function verbOf(kind: StepKind, tool: string, many: boolean): string {
  switch (kind) {
    case "read":
      return t("Leu");
    case "search":
      return t("Buscou");
    case "edit":
      return t("Editou");
    case "create":
      return t("Criou");
    case "run":
      return t("Rodou");
    case "web":
      return tool === "WebSearch" ? t("Pesquisou") : t("Abriu");
    case "plan":
      return t("Atualizou o plano");
    case "call":
      return t("Chamou um ajudante");
    default:
      // As conferências do Malha (Time › Conferir sozinho depois de mudar)
      if (tool === "mcp__malha__conferir_codigo") return t("Conferiu o código no SonarQube");
      if (tool === "mcp__malha__conferir_app") return t("Conferiu o app no ZAP, sem ataques");
      return many ? t("Usou {tool}", { tool: toolName(tool) }) : toolName(tool);
  }
}

/** "mcp__github__create_issue" → "github create_issue". */
function toolName(tool: string): string {
  return tool.startsWith("mcp__") ? tool.slice(5).replace(/__/g, " ") : tool;
}

function targetOf(kind: StepKind, tool: string, arg: string): string {
  if (kind === "read" || kind === "edit" || kind === "create") return baseName(arg);
  if (kind === "plan" || kind === "call" || tool.startsWith("mcp__")) return "";
  return arg;
}

/** Junta leituras e buscas seguidas; o resto fica uma linha por passo. */
export function stepLines(steps: readonly string[]): StepLine[] {
  const out: StepLine[] = [];
  for (const step of steps) {
    const { kind, tool, arg } = parse(step);
    // Chamar alguém do time já aparece como um bloco na conversa ("Claude pede a Dev"): o passo técnico some.
    if (tool.startsWith("mcp__malha__chamar_")) continue;
    // A conversa compactada (o passo "Compact <antes> <depois>" do runner): "Compactou a conversa · 20 mil → 2 mil tokens"
    if (tool === "Compact") {
      const [pre, post] = arg.split(/\s+/);
      const target = pre && post ? t("{pre} → {post} tokens", { pre: thousands(pre), post: thousands(post) }) : "";
      out.push({ kind: "other", verb: t("Compactou a conversa"), target, count: 1, raw: [step] });
      continue;
    }
    const last = out.at(-1);
    if (last && last.kind === kind && (kind === "read" || kind === "search" || kind === "plan")) {
      last.count += 1;
      last.raw.push(step);
      if (kind === "read") {
        const files = new Set(last.raw.map((r) => parse(r).arg));
        last.verb = t("Leu");
        last.target = files.size === 1 ? baseName(arg) : "";
        last.count = files.size;
      } else if (kind === "search") last.target = "";
      continue;
    }
    out.push({ kind, verb: verbOf(kind, tool, false), target: targetOf(kind, tool, arg), count: 1, raw: [step] });
  }
  return out;
}

/** O texto da linha sem o alvo: "Leu 3 arquivos", "Buscou 2 vezes". */
export function stepLabel(line: StepLine): string {
  if (line.count > 1 && line.kind === "read") return t("Leu {n} arquivos", { n: line.count });
  if (line.count > 1 && line.kind === "search") return t("Buscou {n} vezes", { n: line.count });
  return line.verb;
}
