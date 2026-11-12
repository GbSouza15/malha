import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, gitOrThrow } from "./git.js";
import type { Review, ReviewCommit, ReviewFile, ReviewHunk } from "./types.js";

export type { Review, ReviewAuthor, ReviewCommit, ReviewFile, ReviewHunk, ReviewLine } from "./types.js";

// Revisão de código: o diff entre dois commits, arquivo por arquivo e trecho por trecho, dizendo quem escreveu cada
// linha. Os commits que o Malha faz para um agente levam "trailers" (Malha-Agent, Malha-Step, Malha-Run); qualquer
// outro commit é de uma pessoa, pelo autor do git (você, se o e-mail for o seu). Só lê o repositório; a única escrita
// é `rejectHunk`, que desfaz um trecho numa cópia de trabalho (o worktree de uma run) e grava isso como commit.

// ── Patch ───────────────────────────────────────────────────────────────

const unquote = (p: string) => (p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1).replace(/\\(.)/g, "$1") : p);
const stripPrefix = (p: string) => unquote(p).replace(/^[ab]\//, "");

/** Lê a saída de `git diff` (formato unificado). */
export function parsePatch(text: string): ReviewFile[] {
  const files: ReviewFile[] = [];
  let file: ReviewFile | null = null;
  let hunk: ReviewHunk | null = null;
  let oldNo = 0,
    newNo = 0;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const m = /^diff --git (?:"?a\/)(.+?)"? (?:"?b\/)(.+?)"?$/.exec(line);
      file = { path: m?.[2] ?? "", status: "modified", binary: false, additions: 0, deletions: 0, hunks: [], commits: [], rawHeader: [line] };
      if (m && m[1] !== m[2]) file.oldPath = m[1];
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
    if (h) {
      hunk = {
        header: line,
        oldStart: Number(h[1]),
        oldLines: h[2] === undefined ? 1 : Number(h[2]),
        newStart: Number(h[3]),
        newLines: h[4] === undefined ? 1 : Number(h[4]),
        lines: [],
        commits: [],
        raw: [line],
      };
      oldNo = hunk.oldStart;
      newNo = hunk.newStart;
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk) {
      file.rawHeader.push(line);
      if (line.startsWith("new file mode")) file.status = "added";
      else if (line.startsWith("deleted file mode")) file.status = "deleted";
      else if (line.startsWith("rename from ")) {
        file.status = "renamed";
        file.oldPath = unquote(line.slice("rename from ".length));
      } else if (line.startsWith("rename to ")) file.path = unquote(line.slice("rename to ".length));
      else if (line.startsWith("Binary files ") || line === "GIT binary patch") file.binary = true;
      else if (line.startsWith("--- ") && line !== "--- /dev/null") file.oldPath ??= stripPrefix(line.slice(4));
      else if (line.startsWith("+++ ") && line !== "+++ /dev/null") file.path = stripPrefix(line.slice(4));
      continue;
    }
    hunk.raw.push(line);
    const body = line.slice(1).replace(/\r$/, "");
    if (line.startsWith("+")) {
      hunk.lines.push({ kind: "add", new: newNo++, text: body });
      file.additions++;
    } else if (line.startsWith("-")) {
      hunk.lines.push({ kind: "del", old: oldNo++, text: body });
      file.deletions++;
    } else if (line.startsWith(" ") || line === "") {
      hunk.lines.push({ kind: "ctx", old: oldNo++, new: newNo++, text: body });
    }
    // "\ No newline at end of file" fica só no `raw`
  }
  for (const f of files) if (f.oldPath === f.path) delete f.oldPath;
  return files;
}

// ── Autoria ─────────────────────────────────────────────────────────────

/** Os trailers que o Malha grava nos commits de um agente. */
export function agentTrailers(name: string, step: string, runId?: string): string {
  const clean = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
  return [`Malha-Agent: ${clean(name) || clean(step)}`, `Malha-Step: ${clean(step)}`, ...(runId ? [`Malha-Run: ${clean(runId)}`] : [])].join("\n");
}

function trailer(body: string, key: string): string | undefined {
  const m = new RegExp(`^${key}:[ \\t]*(.+)$`, "mi").exec(body);
  return m?.[1]?.trim();
}

/**
 * Lê as linhas do `git blame --porcelain`: número da linha → commit. Commits "boundary" (de antes do intervalo) ficam de
 * fora, menos no blame reverso, onde a base quer dizer justamente "a linha existia até ali".
 */
export function parseBlame(text: string, keepBoundary = false): Map<number, string> {
  const out = new Map<number, string>();
  const boundary = new Set<string>();
  let sha = "",
    line = 0;
  for (const l of text.split("\n")) {
    const h = /^([0-9a-f]{40}) \d+ (\d+)/.exec(l);
    if (h) {
      sha = h[1]!;
      line = Number(h[2]);
    } else if (l === "boundary") boundary.add(sha);
    else if (l.startsWith("\t") && sha && (keepBoundary || !boundary.has(sha))) out.set(line, sha);
  }
  return out;
}

async function commitsOf(repo: string, base: string, head: string, you: string): Promise<Record<string, ReviewCommit>> {
  const r = await gitOrThrow(repo, ["log", "--format=%H%x1f%an%x1f%ae%x1f%aI%x1f%B%x1e", `${base}..${head}`]);
  const out: Record<string, ReviewCommit> = {};
  for (const rec of r.split("\x1e")) {
    const [sha, name = "", email = "", date = "", body = ""] = rec.trim().split("\x1f");
    if (!sha) continue;
    const agent = trailer(body, "Malha-Agent");
    const step = trailer(body, "Malha-Step");
    const runId = trailer(body, "Malha-Run");
    out[sha] = {
      sha,
      date,
      subject: body.split("\n")[0]!.trim(),
      author: agent ? { kind: "agent", name: agent, step: step ?? "", ...(runId ? { runId } : {}) } : { kind: "person", name, email, you: !!you && email.toLowerCase() === you.toLowerCase() },
    };
  }
  return out;
}

/** O primeiro commit depois de `sha` no caminho até `head`: quem tirou uma linha que existia até `sha`. */
async function nextOnPath(repo: string, sha: string, head: string, cache: Map<string, string | null>): Promise<string | null> {
  if (cache.has(sha)) return cache.get(sha)!;
  const r = await git(repo, ["rev-list", "--ancestry-path", "--reverse", `${sha}..${head}`]);
  const next = r.code === 0 ? (r.stdout.split("\n")[0]?.trim() ?? "") || null : null;
  cache.set(sha, next);
  return next;
}

/** O diff entre `base` e `head`, com o autor de cada linha adicionada ou removida. */
export async function reviewRange(repo: string, base: string, head: string): Promise<Review> {
  const [baseSha, headSha] = await Promise.all([gitOrThrow(repo, ["rev-parse", base]), gitOrThrow(repo, ["rev-parse", head])]).then((v) => v.map((s) => s.trim()));
  const you = (await git(repo, ["config", "user.email"])).stdout.trim();
  const patch = await gitOrThrow(repo, ["-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "-M", "-U3", baseSha!, headSha!]);
  const files = parsePatch(patch);
  const commits = await commitsOf(repo, baseSha!, headSha!, you);
  const next = new Map<string, string | null>();
  for (const f of files) {
    if (f.binary || f.hunks.length === 0) continue;
    const added = f.status !== "deleted" ? parseBlame((await git(repo, ["blame", "--porcelain", "-M", `${baseSha}..${headSha}`, "--", f.path])).stdout) : new Map<number, string>();
    const keptUntil =
      f.status !== "added" ? parseBlame((await git(repo, ["blame", "--porcelain", "--reverse", `${baseSha}..${headSha}`, "--", f.oldPath ?? f.path])).stdout, true) : new Map<number, string>();
    for (const h of f.hunks) {
      for (const l of h.lines) {
        if (l.kind === "add" && l.new !== undefined) l.commit = added.get(l.new);
        else if (l.kind === "del" && l.old !== undefined) {
          const last = keptUntil.get(l.old);
          l.commit = (last && (await nextOnPath(repo, last, headSha!, next))) || undefined;
        }
        if (l.commit && !commits[l.commit]) l.commit = undefined; // fora do intervalo (não deveria acontecer)
      }
      h.commits = order(h.lines.flatMap((l) => (l.commit ? [l.commit] : [])), commits);
    }
    f.commits = order(f.hunks.flatMap((h) => h.commits), commits);
  }
  return { base: baseSha!, head: headSha!, files, commits };
}

/** Sem repetir, do mais antigo ao mais novo. */
function order(shas: string[], commits: Record<string, ReviewCommit>): string[] {
  return [...new Set(shas)].sort((a, b) => (commits[a]?.date ?? "").localeCompare(commits[b]?.date ?? ""));
}

// ── Desfazer um trecho ──────────────────────────────────────────────────

/** O patch de um trecho só, pronto para `git apply`. Arquivos renomeados viram uma mudança no nome novo. */
export function hunkPatch(file: ReviewFile, hunk: ReviewHunk): string {
  const header =
    file.status === "renamed"
      ? [`diff --git a/${file.path} b/${file.path}`, `--- a/${file.path}`, `+++ b/${file.path}`]
      : file.rawHeader.filter((l) => !/^(similarity|dissimilarity) index /.test(l));
  return [...header, ...hunk.raw, ""].join("\n");
}

/**
 * Desfaz um trecho na cópia de trabalho `cwd` (que deve estar em `review.head`) e grava isso como commit seu.
 * Um arquivo novo inteiro rejeitado é apagado; um arquivo apagado volta.
 */
export async function rejectHunk(cwd: string, file: ReviewFile, hunkIndex: number, message: string): Promise<void> {
  const hunk = file.hunks[hunkIndex];
  if (!hunk) throw new Error("trecho não encontrado");
  const dir = await mkdtemp(join(tmpdir(), "malha-hunk-"));
  try {
    const p = join(dir, "trecho.patch");
    await writeFile(p, hunkPatch(file, hunk));
    const r = await git(cwd, ["apply", "-R", "--whitespace=nowarn", p]);
    if (r.code !== 0) throw new Error(`não deu para desfazer o trecho: ${(r.stderr || r.stdout).trim()}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await gitOrThrow(cwd, ["add", "-A"]);
  const id = await Promise.all([git(cwd, ["config", "user.name"]), git(cwd, ["config", "user.email"])]);
  const identity = id.some((x) => !x.stdout.trim()) ? ["-c", "user.name=Malha", "-c", "user.email=malha@localhost"] : [];
  await gitOrThrow(cwd, [...identity, "-c", "commit.gpgsign=false", "commit", "--no-verify", "-m", message]);
}
