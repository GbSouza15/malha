/// <reference types="vite/client" />
// Idioma da interface: português do Brasil (o texto do código) ou inglês.
//
// O texto em português é a própria chave: `t("Novo pipeline")`. Em inglês, ele é procurado nos dicionários de
// `locales/en/*.ts`; se faltar, aparece o português (e o teste de i18n acusa a falta). Variáveis vão entre chaves:
// `t("Plano {name}", { name })`. Trocar o idioma recarrega a janela, para valer também nos textos montados na
// inicialização (listas de modos, rótulos fixos…).

export type Locale = "pt-BR" | "en";
export const LOCALES: Array<{ id: Locale; label: string }> = [
  { id: "pt-BR", label: "Português (Brasil)" },
  { id: "en", label: "English" },
];

const KEY = "malha.locale";

function detect(): Locale {
  try {
    const saved = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
    if (saved === "pt-BR" || saved === "en") return saved;
  } catch {
    // sem localStorage (testes): fica o padrão
  }
  const nav = typeof navigator === "undefined" ? "pt-BR" : navigator.language || "pt-BR";
  return nav.toLowerCase().startsWith("pt") ? "pt-BR" : "en";
}

let current: Locale = detect();

const EN: Record<string, string> = Object.assign(
  {},
  ...Object.values(import.meta.glob<Record<string, string>>("../locales/en/*.ts", { eager: true, import: "default" })),
);

/** O idioma em uso. */
export const locale = (): Locale => current;
/** Para `toLocaleString`, `Intl` e afins. */
export const intlLocale = (): string => (current === "en" ? "en-US" : "pt-BR");

/** Escolhe o idioma e recarrega a janela. */
export function setLocale(next: Locale): void {
  if (next === current) return;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // ignora: sem onde guardar, vale só até fechar
  }
  current = next;
  if (typeof location !== "undefined") location.reload();
}

const fill = (text: string, vars?: Record<string, string | number>) =>
  vars ? text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : text;

/** O texto no idioma da interface. */
export function t(pt: string, vars?: Record<string, string | number>): string {
  return fill(current === "en" ? (EN[pt] ?? pt) : pt, vars);
}

/** Só para testes: troca o idioma sem recarregar. */
export function __setLocaleForTests(next: Locale): void {
  current = next;
}
/** Só para testes: o dicionário em inglês. */
export const __EN = EN;
