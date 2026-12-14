import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

// O que o app tem, olhando a pasta do projeto: se as páginas são feitas em JavaScript (React, Vue…) e se existe a
// descrição da API (OpenAPI/Swagger). O ZAP liga o que precisa sozinho; a pessoa pode mudar na tela Segurança.

/** Pacotes que desenham as páginas no navegador (o rastreador comum não vê o que eles mostram). */
const JS_APPS: Array<[string, string]> = [
  ["next", "Next.js"],
  ["nuxt", "Nuxt"],
  ["@angular/core", "Angular"],
  ["@sveltejs/kit", "SvelteKit"],
  ["svelte", "Svelte"],
  ["solid-js", "Solid"],
  ["vue", "Vue"],
  ["preact", "Preact"],
  ["react", "React"],
];

const API_NAMES = ["openapi.json", "openapi.yaml", "openapi.yml", "swagger.json", "swagger.yaml", "swagger.yml"];
const API_DIRS = ["", "docs", "doc", "api", "spec", "specs", "openapi", "public", "static", "src", "src/main/resources", "src/main/resources/static"];
/** Descrição de API maior que isso não vai para o ZAP. */
export const API_MAX_BYTES = 5 * 1024 * 1024;

export interface AppTraits {
  /** O nome do que desenha as páginas (ex.: "Vite + React"), ou null. */
  js: string | null;
  /** O caminho da descrição da API, relativo ao projeto (com "/"), ou null. */
  apiFile: string | null;
}

function deps(repo: string): Record<string, string> {
  try {
    const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return { ...(pkg.devDependencies ?? {}), ...(pkg.dependencies ?? {}) };
  } catch {
    return {};
  }
}

export function detectApp(repo: string): AppTraits {
  const d = deps(repo);
  const lib = JS_APPS.find(([name]) => name in d)?.[1] ?? null;
  const js = lib ? ("vite" in d && !/Next|Nuxt|SvelteKit/.test(lib) ? `Vite + ${lib}` : lib) : null;
  let apiFile: string | null = null;
  outer: for (const dir of API_DIRS) {
    for (const name of API_NAMES) {
      const p = join(repo, dir, name);
      try {
        if (existsSync(p) && statSync(p).isFile() && statSync(p).size <= API_MAX_BYTES) {
          apiFile = (dir ? `${dir}/${name}` : name).replace(/\\/g, "/");
          break outer;
        }
      } catch {
        // sem acesso: segue procurando
      }
    }
  }
  return { js, apiFile };
}

/** O arquivo da API dentro do projeto (sem sair da pasta), ou null. */
export function apiFilePath(repo: string, rel: string): string | null {
  if (!/^[\w\-./]{1,200}$/.test(rel) || rel.includes("..")) return null;
  const root = resolve(repo);
  const full = resolve(root, rel);
  if (full !== root && !full.startsWith(root + sep)) return null;
  if (relative(root, full).startsWith("..")) return null;
  try {
    const st = statSync(full);
    return st.isFile() && st.size <= API_MAX_BYTES ? full : null;
  } catch {
    return null;
  }
}
