import { git, gitOrThrow, parsePatch } from "@malha/engine";
import type { ConversationRow } from "@malha/store-sqlite";
import type { ReviewComment, ReviewTarget, StoredReview } from "../shared/review";

// Sessões de revisão: o que se revisa fica guardado na conversa (coluna `review`), junto com o estado de cada
// comentário. Aqui ficam as partes que falam com o git: listar o que dá para revisar, trazer o código do PR e
// separar o que pode virar comentário na linha do GitHub (só linhas que estão no diff).

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");

export function storedReview(conv: Pick<ConversationRow, "review">): StoredReview | null {
  const r = conv.review;
  if (!isObj(r) || !isObj(r["target"])) return null;
  const t = r["target"];
  if (t["kind"] !== "pr" && t["kind"] !== "branch") return null;
  return r as unknown as StoredReview;
}

export const reviewTargetOf = (conv: Pick<ConversationRow, "review">): ReviewTarget | null => storedReview(conv)?.target ?? null;

/** Nome de branch aceitável (sem opções disfarçadas nem caminhos estranhos). */
export function safeRef(name: unknown): string {
  const s = str(name).trim();
  if (!s || s.length > 200 || s.startsWith("-") || s.includes("..") || /[\s~^:?*[\\\x00-\x1f]/.test(s) || s.endsWith(".lock") || s.endsWith("/")) throw new Error(`nome de branch inválido: ${s.slice(0, 60)}`);
  return s;
}

function ciOf(rollup: unknown): ReviewTarget["ci"] {
  if (!Array.isArray(rollup) || rollup.length === 0) return null;
  let pending = false;
  for (const c of rollup) {
    if (!isObj(c)) continue;
    const conclusion = str(c["conclusion"]).toUpperCase();
    const state = str(c["state"]).toUpperCase();
    const status = str(c["status"]).toUpperCase();
    if (["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(conclusion) || state === "FAILURE" || state === "ERROR") return "fail";
    if ((status && status !== "COMPLETED") || state === "PENDING" || state === "EXPECTED") pending = true;
  }
  return pending ? "pending" : "pass";
}

/** Os PRs que o `gh` devolveu, no formato da tela. */
export function prTargets(list: unknown[]): ReviewTarget[] {
  const out: ReviewTarget[] = [];
  for (const p of list) {
    if (!isObj(p) || typeof p["number"] !== "number") continue;
    const author = isObj(p["author"]) ? str(p["author"]["login"]) : "";
    out.push({
      kind: "pr",
      number: p["number"],
      title: str(p["title"]).slice(0, 200) || `PR #${p["number"]}`,
      head: str(p["headRefName"]),
      base: str(p["baseRefName"]) || "main",
      ...(author ? { author } : {}),
      ...(str(p["url"]) ? { url: str(p["url"]) } : {}),
      ...(str(p["updatedAt"]) ? { updatedAt: str(p["updatedAt"]) } : {}),
      ...(typeof p["changedFiles"] === "number" ? { files: p["changedFiles"] } : {}),
      ci: ciOf(p["statusCheckRollup"]),
    });
  }
  return out;
}

/** A branch padrão do repositório (a do origin, ou main/master locais, ou a atual). */
export async function defaultBranch(repo: string): Promise<string> {
  const head = await git(repo, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (head.code === 0 && head.stdout.trim()) return head.stdout.trim().replace(/^origin\//, "");
  for (const b of ["main", "master", "develop"]) if ((await git(repo, ["rev-parse", "--verify", "-q", `refs/heads/${b}`])).code === 0) return b;
  return (await gitOrThrow(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
}

/** As branches locais (menos as do Malha), das mais novas para as mais velhas. */
export async function branchTargets(repo: string): Promise<ReviewTarget[]> {
  const base = await defaultBranch(repo);
  const r = await gitOrThrow(repo, ["for-each-ref", "--sort=-committerdate", "--count=60", "--format=%(refname:short)%09%(committerdate:iso-strict)%09%(authorname)%09%(contents:subject)", "refs/heads"]);
  const out: ReviewTarget[] = [];
  for (const line of r.split("\n")) {
    const [name = "", when = "", who = "", subject = ""] = line.split("\t");
    if (!name || name.startsWith("malha/") || name === base) continue;
    out.push({ kind: "branch", title: subject.slice(0, 200) || name, head: name, base, ...(who ? { author: who } : {}), ...(when ? { updatedAt: when } : {}) });
  }
  return out;
}

/** Traz o código do PR (e a base atualizada) sem mexer nas suas branches: fica em refs/malha/pr/N. */
export async function fetchTarget(repo: string, t: ReviewTarget): Promise<{ ref: string; base: string }> {
  const base = safeRef(t.base);
  if (t.kind === "branch") {
    const head = safeRef(t.head);
    await gitOrThrow(repo, ["rev-parse", "--verify", `refs/heads/${head}`]);
    const local = (await git(repo, ["rev-parse", "--verify", "-q", `refs/heads/${base}`])).code === 0;
    return { ref: `refs/heads/${head}`, base: local ? `refs/heads/${base}` : `refs/remotes/origin/${base}` };
  }
  if (!Number.isInteger(t.number) || (t.number ?? 0) < 1) throw new Error("número de PR inválido");
  const ref = `refs/malha/pr/${t.number}`;
  const f = await git(repo, ["fetch", "--no-tags", "origin", `+refs/pull/${t.number}/head:${ref}`, `+refs/heads/${base}:refs/remotes/origin/${base}`]);
  if (f.code !== 0) throw new Error(`não deu para baixar o PR do GitHub: ${(f.stderr || f.stdout).trim().slice(0, 300)}`);
  return { ref, base: `refs/remotes/origin/${base}` };
}

/** As linhas (do arquivo novo) que aparecem no diff, por arquivo: só nelas o GitHub aceita comentário. */
export function diffLines(patch: string): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const f of parsePatch(patch)) {
    const set = out.get(f.path) ?? new Set<number>();
    for (const h of f.hunks) for (const l of h.lines) if (l.kind !== "del" && typeof l.new === "number") set.add(l.new);
    out.set(f.path, set);
  }
  return out;
}

/** Separa os comentários aceitos em "na linha" (o GitHub aceita) e "fora do diff" (vão no texto da revisão). */
export function splitForGitHub(comments: ReviewComment[], lines: Map<string, Set<number>>): { inline: ReviewComment[]; outside: ReviewComment[] } {
  const inline: ReviewComment[] = [];
  const outside: ReviewComment[] = [];
  for (const c of comments) (lines.get(c.path)?.has(c.line) ? inline : outside).push(c);
  return { inline, outside };
}
