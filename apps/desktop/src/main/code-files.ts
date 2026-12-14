import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { git } from "@malha/engine";
import type { SessionFile } from "../shared/api";

// O modo Código: abrir um arquivo da sessão (como era antes dela e como está agora) e salvar o que a pessoa editou.
// Só dentro da pasta da sessão, nada dentro do .git, nada por link simbólico (que levaria para fora).

/** Arquivos maiores que isto abrem só para ver no editor completo (VS Code). */
export const MAX_EDIT_BYTES = 2 * 1024 * 1024;

/** O caminho relativo vindo da tela, conferido: dentro da pasta, sem "..", sem .git. Devolve o caminho absoluto. */
export function checkRelPath(cwd: string, raw: unknown): { rel: string; abs: string } {
  if (typeof raw !== "string" || !raw || raw.length > 1000 || raw.includes("\0")) throw new Error("arquivo inválido");
  const rel = raw.replaceAll("\\", "/");
  if (isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) throw new Error("arquivo inválido");
  const parts = rel.split("/");
  if (parts.some((p) => p === ".." || p === "" || p === ".") || parts[0]!.toLowerCase() === ".git") throw new Error("arquivo inválido");
  const root = resolve(cwd);
  const abs = resolve(root, ...parts);
  const back = relative(root, abs);
  if (!back || back.startsWith("..") || isAbsolute(back)) throw new Error("arquivo inválido");
  return { rel: parts.join("/"), abs };
}

/** A pasta do arquivo, resolvida de verdade (links incluídos), ainda dentro da pasta da sessão. */
async function assertInside(cwd: string, abs: string): Promise<void> {
  const root = await realpath(cwd);
  let dir = dirname(abs);
  // A pasta pode não existir mais (arquivo apagado numa pasta apagada): sobe até uma que exista.
  for (;;) {
    try {
      const real = await realpath(dir);
      if (real !== root && !real.startsWith(root.endsWith(sep) ? root : root + sep)) throw new Error("arquivo fora da pasta da sessão");
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      const up = dirname(dir);
      if (up === dir) throw new Error("arquivo fora da pasta da sessão");
      dir = up;
    }
  }
}

const isBinary = (b: Buffer) => b.subarray(0, 8000).includes(0);

/** O arquivo antes da sessão (pela base dela) e agora. */
export async function readSessionFile(cwd: string, base: string | null, raw: unknown): Promise<SessionFile> {
  const { rel, abs } = checkRelPath(cwd, raw);
  await assertInside(cwd, abs);
  let now: Buffer | null = null;
  const st = await lstat(abs).catch(() => null);
  if (st?.isSymbolicLink()) throw new Error("este arquivo é um link: abra no editor completo");
  if (st?.isFile()) now = st.size > MAX_EDIT_BYTES ? null : await readFile(abs);
  const tooBigNow = !!st?.isFile() && st.size > MAX_EDIT_BYTES;
  let before: string | null = null;
  let binary = !!now && isBinary(now);
  let tooBig = tooBigNow;
  if (base) {
    // O caminho vai depois de ":", num único argumento (não vira opção do git); "./" é relativo à pasta da sessão.
    const size = await git(cwd, ["cat-file", "-s", `${base}:./${rel}`]).catch(() => null);
    if (size?.code === 0) {
      if (Number(size.stdout.trim()) > MAX_EDIT_BYTES) tooBig = true;
      else {
        const r = await git(cwd, ["cat-file", "blob", `${base}:./${rel}`]).catch(() => null);
        if (r?.code === 0) {
          before = r.stdout;
          if (before.slice(0, 8000).includes("\0")) binary = true;
        }
      }
    }
  }
  return { path: rel, before: binary || tooBig ? null : before, now: binary || tooBig || !now ? null : now.toString("utf8"), binary, tooBig };
}

/**
 * Salva o que a pessoa editou. `expected` é o arquivo como ela o abriu: se ele mudou desde então (outro programa,
 * outro pedido), nada é gravado, para não apagar o que o outro fez.
 */
export async function writeSessionFile(cwd: string, raw: unknown, text: unknown, expected: unknown): Promise<string> {
  const { rel, abs } = checkRelPath(cwd, raw);
  if (typeof text !== "string" || Buffer.byteLength(text) > MAX_EDIT_BYTES) throw new Error("conteúdo inválido");
  await assertInside(cwd, abs);
  const st = await lstat(abs).catch(() => null);
  if (st?.isSymbolicLink() || (st && !st.isFile())) throw new Error("este arquivo não pode ser salvo por aqui");
  const current = st ? await readFile(abs, "utf8") : null;
  if ((expected ?? null) !== current) throw new Error("o arquivo mudou desde que você abriu: abra de novo para ver a versão atual");
  await writeFile(abs, text, "utf8");
  return rel;
}

/** O que a pessoa editou à mão em cada conversa desde o último pedido: vai junto no próximo, para o time não desfazer. */
const userEdits = new Map<string, Set<string>>();

export function noteUserEdit(conversationId: string, rel: string): void {
  const set = userEdits.get(conversationId) ?? new Set<string>();
  set.add(rel);
  userEdits.set(conversationId, set);
}

export function userEditsOf(conversationId: string): string[] {
  return [...(userEdits.get(conversationId) ?? [])];
}

/** O aviso que vai no pedido (e esvazia a lista). */
export function takeUserEditsNote(conversationId: string): string {
  const files = userEditsOf(conversationId);
  userEdits.delete(conversationId);
  if (!files.length) return "";
  const list = files.slice(0, 30).map((f) => `- ${f}`).join("\n");
  return `\n\n# A pessoa editou à mão depois da última resposta\n${list}\nEssas mudanças são dela: leia o arquivo antes de mexer e não desfaça o que ela fez.`;
}

export const joinRel = (cwd: string, rel: string) => join(cwd, ...rel.split("/"));
