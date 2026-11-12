// Regras puras (sem Electron) sobre de onde o app aceita buscar atualizações. Ficam à parte do updater
// para serem testáveis: o servidor de atualização é uma superfície de ataque (quem controla a URL
// controla o que roda na máquina do usuário).

/** Extrai a URL do feed do `app-update.yml` que o electron-builder grava ao lado do app. */
export function readFeedUrl(yml: string): string | undefined {
  const m = /^url:\s*['"]?([^\s'"]+)['"]?\s*$/m.exec(yml);
  return m?.[1];
}

export type FeedCheck = { ok: true; url: string } | { ok: false; reason: string };

/**
 * O feed precisa ser https. Exceção: um servidor na própria máquina (127.0.0.1, localhost, ::1),
 * usado para testar o fluxo de atualização sem publicar nada.
 */
export function checkFeedUrl(url: string | undefined): FeedCheck {
  if (!url) return { ok: false, reason: "este build não tem um servidor de atualização configurado" };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, reason: "a URL do servidor de atualização é inválida" };
  }
  if (u.protocol === "https:") return { ok: true, url };
  const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (u.protocol === "http:" && loopback) return { ok: true, url };
  return { ok: false, reason: "o servidor de atualização precisa usar https" };
}

/** Compara versões `x.y.z` (com sufixo de pré-lançamento ignorado). >0 se `a` é mais nova que `b`. */
export function compareVersions(a: string, b: string): number {
  const nums = (v: string) => v.split("-")[0]!.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [nums(a), nums(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
