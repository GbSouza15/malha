// O caminho que o agente escreveu (absoluto, com \\ ou /) como caminho da sessão, para achar o arquivo na lista.

/** Caminho do agente (absoluto ou relativo) como caminho da sessão; null se for fora dela. */
export function relativeTo(root: string, path: string): string | null {
  const norm = (p: string) => p.replaceAll("\\", "/").replace(/\/+$/, "");
  const r = norm(root);
  const p = norm(path);
  const abs = /^([a-zA-Z]:)?\//.test(p);
  if (!abs) return p.replace(/^\.\//, "") || null;
  const win = /^[a-zA-Z]:/.test(r);
  const a = win ? p.toLowerCase() : p;
  const b = win ? r.toLowerCase() : r;
  if (a === b || !a.startsWith(`${b}/`)) return null;
  return p.slice(r.length + 1);
}
