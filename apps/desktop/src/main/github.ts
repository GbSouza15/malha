import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "@malha/engine";
import { findOnPath } from "./models";
import { parseIssues, type Issue } from "../shared/tickets";
import { parsePullRequests, type PullRequest } from "../shared/prReview";
import { parsePrStatus, type PrStatus } from "../shared/prCycle";

// Pull request no GitHub a partir de uma revisão: envia a branch para o `origin` e abre o PR com o GitHub CLI (`gh`),
// usando o login que você já fez nele. Nada de token guardado no Malha.

function run(cmd: string, args: string[], cwd: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", (e) => resolve({ code: -1, out: e.message }));
    child.on("close", (code) => resolve({ code, out }));
  });
}

/** O GitHub CLI instalado (no PATH ou no lugar padrão do instalador do Windows). */
export function findGh(env: NodeJS.ProcessEnv = process.env): string | null {
  const onPath = findOnPath("gh", env);
  if (onPath) return onPath;
  for (const base of [env["ProgramFiles"], env["ProgramFiles(x86)"], env["LOCALAPPDATA"] && join(env["LOCALAPPDATA"], "Programs")]) {
    if (!base) continue;
    const p = join(base, "GitHub CLI", "gh.exe");
    if (existsSync(p)) return p;
  }
  return null;
}

export interface PullRequestArgs {
  repo: string;
  branch: string;
  base: string;
  title: string;
  body: string;
}

export async function createPullRequest(a: PullRequestArgs): Promise<{ url: string }> {
  const gh = findGh();
  if (!gh) throw new Error("o GitHub CLI (gh) não está instalado. Instale em https://cli.github.com e rode \"gh auth login\" uma vez.");
  const auth = await run(gh, ["auth", "status"], a.repo);
  if (auth.code !== 0) throw new Error("o GitHub CLI não está conectado: rode \"gh auth login\" no terminal e tente de novo.");
  const origin = await git(a.repo, ["remote", "get-url", "origin"]);
  if (origin.code !== 0) throw new Error("este repositório não tem um remoto \"origin\" no GitHub.");
  const push = await git(a.repo, ["push", "-u", "origin", `${a.branch}:${a.branch}`]);
  if (push.code !== 0) throw new Error(`não deu para enviar a branch: ${(push.stderr || push.stdout).trim()}`);
  const dir = await mkdtemp(join(tmpdir(), "malha-pr-"));
  try {
    const bodyFile = join(dir, "corpo.md");
    await writeFile(bodyFile, a.body);
    const pr = await run(gh, ["pr", "create", "--base", a.base, "--head", a.branch, "--title", a.title, "--body-file", bodyFile], a.repo);
    if (pr.code !== 0) throw new Error(`o GitHub recusou o pull request: ${pr.out.trim()}`);
    const url = /https:\/\/\S+\/pull\/\d+/.exec(pr.out)?.[0];
    return { url: url ?? pr.out.trim() };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ── Issues (ticket → PR) ──────────────────────────────────────────────

/** O gh instalado e conectado, com um remoto no GitHub; senão, um erro que diz o que fazer. */
async function ghFor(repo: string): Promise<string> {
  const gh = findGh();
  if (!gh) throw new Error("o GitHub CLI (gh) não está instalado: use o assistente do GitHub nas Configurações.");
  const auth = await run(gh, ["auth", "status"], repo);
  if (auth.code !== 0) throw new Error("o GitHub CLI não está conectado: use o assistente do GitHub nas Configurações.");
  const origin = await git(repo, ["remote", "get-url", "origin"]);
  if (origin.code !== 0) throw new Error("este repositório não tem um remoto \"origin\" no GitHub.");
  return gh;
}

const ISSUE_FIELDS = "number,title,body,url,labels,author,updatedAt";

/** As issues abertas do repositório (as mais recentes primeiro). */
export async function listIssues(repo: string, limit = 100): Promise<Issue[]> {
  const gh = await ghFor(repo);
  const res = await run(gh, ["issue", "list", "--state", "open", "--limit", String(limit), "--json", ISSUE_FIELDS], repo);
  if (res.code !== 0) throw new Error(`o GitHub não devolveu as issues: ${res.out.trim()}`);
  return parseIssues(res.out);
}

export async function viewIssue(repo: string, n: number): Promise<Issue> {
  const gh = await ghFor(repo);
  const res = await run(gh, ["issue", "view", String(n), "--json", ISSUE_FIELDS], repo);
  if (res.code !== 0) throw new Error(`a issue #${n} não foi encontrada: ${res.out.trim()}`);
  const [issue] = parseIssues(`[${res.out}]`);
  if (!issue) throw new Error(`a issue #${n} veio vazia`);
  return issue;
}

/** Mescla o PR (squash). A branch remota é apagada depois, pelo git (o gh tentaria mexer na branch local). */
export async function mergePullRequest(repo: string, url: string, branch: string): Promise<void> {
  const gh = await ghFor(repo);
  const res = await run(gh, ["pr", "merge", url, "--squash"], repo);
  if (res.code !== 0) throw new Error(`o GitHub não deixou mesclar: ${res.out.trim()}`);
  await git(repo, ["push", "origin", "--delete", branch]).catch(() => undefined);
}

// ── Pull requests dos outros (revisar) ────────────────────────────────

const PR_FIELDS = "number,title,body,url,author,headRefName,baseRefName,isDraft,updatedAt,additions,deletions";

export async function listPullRequests(repo: string, limit = 50): Promise<PullRequest[]> {
  const gh = await ghFor(repo);
  const res = await run(gh, ["pr", "list", "--state", "open", "--limit", String(limit), "--json", PR_FIELDS], repo);
  if (res.code !== 0) throw new Error(`o GitHub não devolveu os pull requests: ${res.out.trim()}`);
  return parsePullRequests(res.out);
}

export async function viewPullRequest(repo: string, n: number): Promise<PullRequest> {
  const gh = await ghFor(repo);
  const res = await run(gh, ["pr", "view", String(n), "--json", PR_FIELDS], repo);
  if (res.code !== 0) throw new Error(`o pull request #${n} não foi encontrado: ${res.out.trim()}`);
  const [pr] = parsePullRequests(`[${res.out}]`);
  if (!pr) throw new Error(`o pull request #${n} veio vazio`);
  return pr;
}

/** Envia a sua revisão (com os comentários nas linhas) pela API do GitHub. Devolve o link dela. */
export async function postPullRequestReview(repo: string, n: number, payload: { event: string; body: string; comments: unknown[] }): Promise<string> {
  const gh = await ghFor(repo);
  const dir = await mkdtemp(join(tmpdir(), "malha-review-"));
  try {
    const file = join(dir, "revisao.json");
    await writeFile(file, JSON.stringify(payload));
    const res = await run(gh, ["api", "-X", "POST", `repos/{owner}/{repo}/pulls/${n}/reviews`, "--input", file], repo);
    if (res.code !== 0) throw new Error(`o GitHub recusou a revisão: ${res.out.trim().slice(0, 600)}`);
    try {
      const url = (JSON.parse(res.out) as { html_url?: unknown }).html_url;
      return typeof url === "string" ? url : "";
    } catch {
      return "";
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ── O PR de uma conversa: CI e comentários ────────────────────────────

/** O PR aberto a partir de uma branch (null: nenhum), com o CI e os comentários. */
export async function pullRequestStatus(repo: string, branch: string): Promise<PrStatus | null> {
  const gh = await ghFor(repo);
  const res = await run(gh, ["pr", "view", branch, "--json", "url,number,state,statusCheckRollup,comments,reviews"], repo);
  if (res.code !== 0) {
    if (/no (open )?pull requests? found/i.test(res.out)) return null;
    throw new Error(`o GitHub não devolveu o pull request: ${res.out.trim().slice(0, 400)}`);
  }
  let view: unknown;
  try {
    view = JSON.parse(res.out);
  } catch {
    throw new Error("o GitHub devolveu uma resposta que não entendi");
  }
  const n = (view as { number?: unknown }).number;
  let inline: unknown = [];
  if (typeof n === "number") {
    const r = await run(gh, ["api", `repos/{owner}/{repo}/pulls/${n}/comments?per_page=100`], repo);
    if (r.code === 0) {
      try {
        inline = JSON.parse(r.out);
      } catch {
        inline = [];
      }
    }
  }
  return parsePrStatus(view, inline);
}

/** As últimas linhas do log do que falhou numa execução do GitHub Actions. */
export async function failedRunLog(repo: string, runId: string, maxLines = 150): Promise<string> {
  if (!/^\d{1,20}$/.test(runId)) return "";
  const gh = await ghFor(repo);
  const res = await run(gh, ["run", "view", runId, "--log-failed"], repo);
  if (res.code !== 0) return "";
  return res.out.split(/\r?\n/).slice(-maxLines).join("\n");
}
