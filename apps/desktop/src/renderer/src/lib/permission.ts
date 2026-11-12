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

export const permissionAction = (tool: string) => ACTION[tool]?.() ?? t("usar a ferramenta {tool}", { tool });
