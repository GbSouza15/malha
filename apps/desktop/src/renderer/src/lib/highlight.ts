import type { HighlighterCore } from "shiki/core";
import { baseName } from "./projectPath";

// Cores do código no diff (Shiki, o mesmo motor de cores do VS Code). Carrega sob demanda: o motor na primeira
// revisão aberta e cada linguagem na primeira vez que aparece. Usa o motor de expressões regulares em JavaScript
// (sem WebAssembly). Se a linguagem não for conhecida, o código fica sem cor, como antes.

export interface Token {
  text: string;
  color?: string;
}

const THEME = "github-dark-default";

/** Extensão → linguagem do Shiki. */
const BY_EXT: Record<string, string> = {
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "tsx", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx",
  json: "json", jsonc: "jsonc", css: "css", scss: "scss", less: "less", html: "html", htm: "html", vue: "vue", svelte: "svelte",
  md: "markdown", mdx: "mdx", py: "python", go: "go", rs: "rust", java: "java", kt: "kotlin", kts: "kotlin", cs: "csharp",
  php: "php", rb: "ruby", swift: "swift", c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp", sql: "sql", yml: "yaml", yaml: "yaml",
  toml: "toml", xml: "xml", sh: "shellscript", bash: "shellscript", ps1: "powershell", dockerfile: "docker", graphql: "graphql", prisma: "prisma", dart: "dart",
};

const LANGS: Record<string, () => Promise<{ default: unknown }>> = {
  typescript: () => import("shiki/dist/langs/typescript.mjs"),
  tsx: () => import("shiki/dist/langs/tsx.mjs"),
  javascript: () => import("shiki/dist/langs/javascript.mjs"),
  jsx: () => import("shiki/dist/langs/jsx.mjs"),
  json: () => import("shiki/dist/langs/json.mjs"),
  jsonc: () => import("shiki/dist/langs/jsonc.mjs"),
  css: () => import("shiki/dist/langs/css.mjs"),
  scss: () => import("shiki/dist/langs/scss.mjs"),
  less: () => import("shiki/dist/langs/less.mjs"),
  html: () => import("shiki/dist/langs/html.mjs"),
  vue: () => import("shiki/dist/langs/vue.mjs"),
  svelte: () => import("shiki/dist/langs/svelte.mjs"),
  markdown: () => import("shiki/dist/langs/markdown.mjs"),
  mdx: () => import("shiki/dist/langs/mdx.mjs"),
  python: () => import("shiki/dist/langs/python.mjs"),
  go: () => import("shiki/dist/langs/go.mjs"),
  rust: () => import("shiki/dist/langs/rust.mjs"),
  java: () => import("shiki/dist/langs/java.mjs"),
  kotlin: () => import("shiki/dist/langs/kotlin.mjs"),
  csharp: () => import("shiki/dist/langs/csharp.mjs"),
  php: () => import("shiki/dist/langs/php.mjs"),
  ruby: () => import("shiki/dist/langs/ruby.mjs"),
  swift: () => import("shiki/dist/langs/swift.mjs"),
  c: () => import("shiki/dist/langs/c.mjs"),
  cpp: () => import("shiki/dist/langs/cpp.mjs"),
  sql: () => import("shiki/dist/langs/sql.mjs"),
  yaml: () => import("shiki/dist/langs/yaml.mjs"),
  toml: () => import("shiki/dist/langs/toml.mjs"),
  xml: () => import("shiki/dist/langs/xml.mjs"),
  shellscript: () => import("shiki/dist/langs/shellscript.mjs"),
  powershell: () => import("shiki/dist/langs/powershell.mjs"),
  docker: () => import("shiki/dist/langs/docker.mjs"),
  graphql: () => import("shiki/dist/langs/graphql.mjs"),
  prisma: () => import("shiki/dist/langs/prisma.mjs"),
  dart: () => import("shiki/dist/langs/dart.mjs"),
};
const langLoader = (lang: string) => LANGS[lang];

export function langOf(path: string): string | null {
  const name = baseName(path).toLowerCase();
  if (name === "dockerfile") return "docker";
  const lang = BY_EXT[name.includes(".") ? name.split(".").pop()! : ""];
  return lang && langLoader(lang) ? lang : null;
}

let core: Promise<HighlighterCore> | null = null;
function highlighter(): Promise<HighlighterCore> {
  core ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, theme] = await Promise.all([
      import("shiki/core"),
      import("shiki/engine/javascript"),
      import("shiki/dist/themes/github-dark-default.mjs"),
    ]);
    return createHighlighterCore({ themes: [theme.default], langs: [], engine: createJavaScriptRegexEngine() });
  })();
  return core;
}

/** As cores de um bloco de linhas (contínuas, para a cor de uma linha poder depender da anterior). */
export async function tokenize(lines: string[], lang: string): Promise<Token[][]> {
  const h = await highlighter();
  if (!h.getLoadedLanguages().includes(lang)) {
    const load = langLoader(lang);
    if (!load) return lines.map((text) => [{ text }]);
    await h.loadLanguage((await load()).default as Parameters<HighlighterCore["loadLanguage"]>[0]);
  }
  const out = h.codeToTokensBase(lines.join("\n"), { lang, theme: THEME });
  return out.map((line) => line.map((t) => ({ text: t.content, ...(t.color ? { color: t.color } : {}) })));
}

/**
 * Junta as cores do código com o destaque do que mudou na linha: corta os dois nos mesmos pontos.
 * `pieces` cobre o texto todo (pedaços mudados e não mudados).
 */
export function mergeTokens(tokens: Token[], pieces: Array<{ text: string; changed: boolean }>): Array<Token & { changed: boolean }> {
  const out: Array<Token & { changed: boolean }> = [];
  let ti = 0,
    to = 0,
    pi = 0,
    po = 0;
  while (ti < tokens.length && pi < pieces.length) {
    const t = tokens[ti]!,
      p = pieces[pi]!;
    const n = Math.min(t.text.length - to, p.text.length - po);
    if (n > 0) {
      const text = t.text.slice(to, to + n);
      const last = out.at(-1);
      if (last && last.color === t.color && last.changed === p.changed) last.text += text;
      else out.push({ text, ...(t.color ? { color: t.color } : {}), changed: p.changed });
    }
    to += n;
    po += n;
    if (to >= t.text.length) (ti++, (to = 0));
    if (po >= p.text.length) (pi++, (po = 0));
  }
  return out;
}
