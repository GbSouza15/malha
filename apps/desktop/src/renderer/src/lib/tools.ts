// Tradução entre a lista de ferramentas do Claude Code (`allowedTools`) e as opções em português da tela.
// Por baixo continua a lista do Claude Code: "Read", "Edit"… (e regras como `Bash(node *)`, que a tela mantém).

import { t } from "./i18n";

/** As ferramentas mais usadas, com o que cada uma deixa o agente fazer. */
export const TOOLS = [
  { name: "Read", label: t("Ler arquivos"), hint: t("Abre e lê os arquivos do projeto.") },
  { name: "Glob", label: t("Encontrar arquivos"), hint: t("Procura arquivos pelo nome (ex.: todos os .ts).") },
  { name: "Grep", label: t("Buscar dentro dos arquivos"), hint: t("Procura um texto em todos os arquivos.") },
  { name: "Edit", label: t("Editar arquivos"), hint: t("Altera arquivos que já existem.") },
  { name: "Write", label: t("Criar arquivos"), hint: t("Cria arquivos novos ou reescreve um inteiro.") },
  { name: "Bash", label: t("Rodar qualquer comando"), hint: t("Terminal livre: instalar pacotes, git, apagar arquivos… Use com cuidado.") },
  { name: "WebSearch", label: t("Pesquisar na internet"), hint: t("Faz buscas na web.") },
  { name: "WebFetch", label: t("Abrir links"), hint: t("Lê o conteúdo de uma página da internet.") },
] as const;

const KNOWN_TOOLS = new Set<string>(TOOLS.map((t) => t.name));

/** "Bash(npm test)" → "npm test"; null se não é uma regra de comando. */
export const commandOf = (entry: string) => /^Bash\((.*)\)$/s.exec(entry.trim())?.[1] ?? null;

export interface ToolSelection {
  /** Ferramentas conhecidas marcadas ("Read", "Bash"…). */
  tools: Set<string>;
  /** O resto (regras de comando como "Bash(node *)", ferramentas de MCP…): é mantido como está. */
  others: string[];
}

export function readTools(value: string[]): ToolSelection {
  return {
    tools: new Set(value.filter((v) => KNOWN_TOOLS.has(v))),
    others: value.filter((v) => !KNOWN_TOOLS.has(v)),
  };
}

export function writeTools(sel: ToolSelection): string[] {
  return [...TOOLS.map((t) => t.name).filter((n) => sel.tools.has(n)), ...sel.others];
}

/** Como mostrar uma regra que a tela não edita: "Bash(node *)" vira "o comando node *". */
export const describeOther = (entry: string) => {
  const cmd = commandOf(entry);
  return cmd === null ? entry : t("o comando {cmd}", { cmd });
};
