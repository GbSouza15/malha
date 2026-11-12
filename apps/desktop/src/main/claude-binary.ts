import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

/**
 * Onde está o binário do Claude Code que o SDK executa.
 *  - App instalado: o instalador o leva em `resources/claude/` (fora do asar, para poder ser executado).
 *  - Desenvolvimento: o pacote da plataforma instalado em node_modules.
 * Devolve undefined quando não acha: aí o SDK tenta resolver sozinho (e falha com uma mensagem própria).
 */
export function resolveClaudeBinary(opts: {
  packaged: boolean;
  resourcesPath: string;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Para testes: substitui a busca em node_modules. */
  resolveModule?: (id: string) => string;
}): string | undefined {
  const platform = opts.platform ?? process.platform;
  const exe = platform === "win32" ? "claude.exe" : "claude";

  if (opts.packaged) {
    const bundled = join(opts.resourcesPath, "claude", exe);
    return existsSync(bundled) ? bundled : undefined;
  }
  try {
    const resolve = opts.resolveModule ?? ((id: string) => createRequire(__filename).resolve(id));
    return resolve(`@anthropic-ai/claude-agent-sdk-${platform}-${opts.arch ?? process.arch}/${exe}`);
  } catch {
    return undefined;
  }
}
