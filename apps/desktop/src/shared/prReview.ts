import type { Review } from "@malha/engine/types";

// Revisar PRs dos outros: o PR do GitHub abre na Revisão do Malha (diff, quem fez cada trecho), um agente pode fazer
// uma primeira revisão (só lê), e a sua revisão (com os comentários dele que você aceitar) vai para o GitHub.

export interface PullRequest {
  number: number;
  title: string;
  body: string;
  url: string;
  author: string;
  head: string;
  base: string;
  draft: boolean;
  updatedAt: string;
  additions: number;
  deletions: number;
}

export type Severity = "alta" | "media" | "baixa";
export type Verdict = "aprovar" | "mudancas" | "comentar";

export interface AgentComment {
  path: string;
  line: number;
  severity: Severity;
  text: string;
}

export interface AgentReview {
  summary: string;
  verdict: Verdict;
  comments: AgentComment[];
}

/** Um comentário que vai para o GitHub, preso a uma linha do diff. */
export interface PrComment {
  path: string;
  line: number;
  side: "LEFT" | "RIGHT";
  body: string;
}

export type ReviewEvent = "COMMENT" | "APPROVE" | "REQUEST_CHANGES";

export const PR_REVIEW_GRAPH_ID = "malha-revisar-pr";
export const PR_REVIEWER = "revisor";
const PATCH_LIMIT = 80_000;

/** O que o `gh pr list --json …` devolve, já limpo. */
export function parsePullRequests(json: string): PullRequest[] {
  const raw = JSON.parse(json) as unknown;
  if (!Array.isArray(raw)) throw new Error("resposta inesperada do GitHub");
  return raw.flatMap((x): PullRequest[] => {
    const p = x as Record<string, unknown>;
    if (typeof p.number !== "number" || typeof p.title !== "string" || typeof p.headRefName !== "string" || typeof p.baseRefName !== "string") return [];
    const author = (p.author as { login?: unknown } | undefined)?.login;
    return [
      {
        number: p.number,
        title: p.title,
        body: typeof p.body === "string" ? p.body : "",
        url: typeof p.url === "string" ? p.url : "",
        author: typeof author === "string" ? author : "",
        head: p.headRefName,
        base: p.baseRefName,
        draft: p.isDraft === true,
        updatedAt: typeof p.updatedAt === "string" ? p.updatedAt : "",
        additions: typeof p.additions === "number" ? p.additions : 0,
        deletions: typeof p.deletions === "number" ? p.deletions : 0,
      },
    ];
  });
}

/** O revisor: só lê o código (na versão do PR) e devolve a revisão em formato fixo. */
export function prReviewGraph(agent: { agentId?: string; name?: string; model?: string }): unknown {
  const schema = {
    type: "object",
    required: ["resumo", "veredito", "comentarios"],
    properties: {
      resumo: { type: "string", description: "A revisão em poucas linhas: o que o PR faz e o que mais importa." },
      veredito: { type: "string", enum: ["aprovar", "mudancas", "comentar"] },
      comentarios: {
        type: "array",
        items: {
          type: "object",
          required: ["arquivo", "linha", "gravidade", "texto"],
          properties: {
            arquivo: { type: "string" },
            linha: { type: "number", description: "Linha na versão nova do arquivo (a do PR)." },
            gravidade: { type: "string", enum: ["alta", "media", "baixa"] },
            texto: { type: "string" },
          },
        },
      },
    },
  };
  const base = agent.agentId
    ? { id: PR_REVIEWER, type: "agent", agentId: agent.agentId, label: agent.name ?? "Revisor", role: agent.name ?? "Revisor", systemPrompt: "Revise o pull request." }
    : {
        id: PR_REVIEWER,
        type: "agent",
        label: "Revisor",
        role: "revisor de código",
        systemPrompt:
          "Você revisa pull requests com cuidado e respeito. Aponte só o que importa: erros, riscos de segurança, casos esquecidos, testes faltando e o que vai confundir quem mantém. Não comente estilo que o projeto já aceita. Seja específico e sugira a correção.",
      };
  return {
    version: 1,
    id: PR_REVIEW_GRAPH_ID,
    name: "Revisar PR",
    entry: PR_REVIEWER,
    limits: { maxVisitsPerNode: 1, maxBudgetUsd: 3 },
    nodes: [
      {
        ...base,
        // Só lê: nada muda no repositório de ninguém
        allowedTools: ["Read", "Glob", "Grep"],
        permissionMode: "dontAsk",
        outputSchema: schema,
        ...(agent.model ? { model: agent.model } : {}),
      },
    ],
    edges: [],
  };
}

export function prReviewTask(pr: PullRequest, patch: string): string {
  const diff = patch.length > PATCH_LIMIT ? `${patch.slice(0, PATCH_LIMIT)}\n… (o diff continua; leia os arquivos para ver o resto)` : patch;
  return [
    `Revise o pull request #${pr.number} de @${pr.author || "alguém"}: ${pr.title}`,
    pr.body.trim() ? `\nO que o autor escreveu:\n${pr.body.trim().slice(0, 4000)}` : "",
    `\nA pasta atual está na versão do PR (branch ${pr.head}, que vai para ${pr.base}). Leia os arquivos quando precisar de contexto.`,
    "\nO diff:\n```diff\n" + diff + "\n```",
    "\nNos comentários, use o caminho do arquivo como está no diff e a linha da versão nova. Comente só linhas que mudaram ou estão perto delas.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** A saída do agente, conferida (o que não fizer sentido fica de fora). */
export function parseAgentReview(output: unknown): AgentReview | null {
  const o = (output ?? {}) as Record<string, unknown>;
  const s = typeof o.resumo === "string" ? o.resumo.trim() : typeof o.text === "string" ? o.text.trim() : "";
  if (!s && !Array.isArray(o.comentarios)) return null;
  const verdict: Verdict = o.veredito === "aprovar" || o.veredito === "mudancas" ? o.veredito : "comentar";
  const comments = (Array.isArray(o.comentarios) ? o.comentarios : []).flatMap((c): AgentComment[] => {
    const x = c as Record<string, unknown>;
    const line = typeof x.linha === "number" ? Math.round(x.linha) : Number(x.linha);
    if (typeof x.arquivo !== "string" || !Number.isFinite(line) || line < 1 || typeof x.texto !== "string" || !x.texto.trim()) return [];
    const severity: Severity = x.gravidade === "alta" || x.gravidade === "baixa" ? x.gravidade : "media";
    return [{ path: x.arquivo.replace(/^\.?\//, "").replace(/\\/g, "/"), line, severity, text: x.texto.trim() }];
  });
  return { summary: s, verdict, comments };
}

/** Onde um comentário pode ir no diff do GitHub (só em linhas do diff); null se a linha está fora dele. */
export function placeComment(review: Review, path: string, line: number): { line: number; side: "LEFT" | "RIGHT"; hunk: number } | null {
  const file = review.files.find((f) => f.path === path);
  if (!file) return null;
  for (let h = 0; h < file.hunks.length; h++) {
    for (const l of file.hunks[h]!.lines) {
      if (l.kind !== "del" && l.new === line) return { line, side: "RIGHT", hunk: h };
    }
  }
  for (let h = 0; h < file.hunks.length; h++) {
    for (const l of file.hunks[h]!.lines) if (l.kind === "del" && l.old === line) return { line, side: "LEFT", hunk: h };
  }
  return null;
}

/** A linha de um trecho onde vai um comentário seu: a última linha nova (ou a última removida). */
export function hunkAnchor(hunk: Review["files"][number]["hunks"][number]): { line: number; side: "LEFT" | "RIGHT" } | null {
  const added = [...hunk.lines].reverse().find((l) => l.kind === "add" && l.new);
  if (added?.new) return { line: added.new, side: "RIGHT" };
  const ctx = [...hunk.lines].reverse().find((l) => l.kind === "ctx" && l.new);
  if (ctx?.new) return { line: ctx.new, side: "RIGHT" };
  const del = [...hunk.lines].reverse().find((l) => l.kind === "del" && l.old);
  return del?.old ? { line: del.old, side: "LEFT" } : null;
}

const SEVERITY_LABEL: Record<Severity, string> = { alta: "🔴 Importante", media: "🟡 Atenção", baixa: "⚪ Detalhe" };

/** O corpo de um comentário do agente quando vai para o GitHub. */
export const agentCommentBody = (c: AgentComment, agent: string) => `**${SEVERITY_LABEL[c.severity]}** · ${c.text}\n\n<sub>Sugerido por ${agent} (Malha)</sub>`;

/** O que vai para a API de revisões do GitHub. Comentários fora do diff entram no texto geral. */
export function reviewPayload(event: ReviewEvent, body: string, comments: PrComment[], loose: string[] = []): { event: ReviewEvent; body: string; comments: PrComment[] } {
  const extra = loose.length ? `\n\n---\n${loose.map((l) => `- ${l}`).join("\n")}` : "";
  const text = (body.trim() + extra).trim();
  if (event !== "APPROVE" && !text && !comments.length) throw new Error("escreva alguma coisa ou adicione um comentário");
  if (event === "REQUEST_CHANGES" && !text) throw new Error("ao pedir mudanças, diga o que precisa mudar");
  return { event, body: text, comments };
}
