import { t } from "./i18n";

/** O que o agente quer fazer, no idioma da interface, a partir do nome da ferramenta do Claude Code. */
const ACTION: Record<string, () => string> = {
  Bash: () => t("rodar um comando"),
  PowerShell: () => t("rodar um comando"),
  Edit: () => t("editar um arquivo"),
  MultiEdit: () => t("editar um arquivo"),
  Write: () => t("criar ou reescrever um arquivo"),
  NotebookEdit: () => t("editar um notebook"),
  Read: () => t("ler um arquivo"),
  Glob: () => t("procurar arquivos"),
  Grep: () => t("buscar dentro dos arquivos"),
  WebFetch: () => t("abrir um link"),
  WebSearch: () => t("pesquisar na internet"),
  Task: () => t("chamar outro agente"),
  Agent: () => t("chamar outro agente"),
};

/** Prefixo com que o processo principal pede confirmação de uma Ação (veja main/actions.ts). */
const ACTION_PREFIX = "Ação: ";

export const permissionAction = (tool: string) =>
  tool.startsWith(ACTION_PREFIX) ? t("usar a Ação “{name}” (confira o conteúdo antes de permitir)", { name: tool.slice(ACTION_PREFIX.length) }) : (ACTION[tool]?.() ?? t("usar a ferramenta {tool}", { tool }));
