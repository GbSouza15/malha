// O mesmo critério do processo principal: uma pasta é do projeto se está dentro da pasta dele (sem confundir
// "loja" com "loja-antiga"). No Windows, maiúsculas e as duas barras contam igual.

const norm = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();

export function insideFolder(path: string | undefined | null, folder: string | undefined | null): boolean {
  if (!path || !folder) return false;
  const a = norm(path);
  const b = norm(folder);
  return a === b || a.startsWith(b + "/");
}

/** O último pedaço de um caminho (arquivo ou pasta), com \ ou / e tolerando a barra no fim. */
export const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
