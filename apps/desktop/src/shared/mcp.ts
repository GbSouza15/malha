// Ferramentas externas (servidores MCP): o que a tela vê e manda. Os valores do ambiente e dos cabeçalhos nunca voltam
// para a tela: ela só sabe os nomes (para mostrar e para trocar o valor).

export interface McpServerPublic {
  /** O nome que o agente vê (mcp__<id>__<ferramenta>). */
  id: string;
  name: string;
  description?: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  envKeys: string[];
  headerKeys: string[];
  createdAt: string;
  /** Sem cofre no sistema: os valores ficaram guardados sem cifra. */
  unencrypted?: boolean;
  /** Veio de um pacote sem estes valores: preencha antes de usar. */
  missingKeys?: string[];
}

export interface McpServerInput {
  id?: string;
  name: string;
  description?: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  /** Sem `value` (ou vazio) numa chave que já existia: mantém o valor guardado. */
  env?: Array<{ key: string; value?: string }>;
  headers?: Array<{ key: string; value?: string }>;
}

export interface McpToolInfo {
  name: string;
  description?: string;
}

/** Ferramentas prontas para começar (todas rodam no seu computador, de graça). */
export interface McpPreset {
  key: string;
  name: string;
  description: string;
  input: Omit<McpServerInput, "name">;
  /** O que a pessoa precisa preencher antes de salvar. */
  needs?: string;
}

export const MCP_PRESETS: McpPreset[] = [
  {
    key: "navegador",
    name: "Navegador",
    description: "Abre páginas, clica, preenche e lê sites num navegador de verdade (Playwright). Bom para testar a aplicação e pesquisar.",
    input: { transport: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest"] },
  },
  {
    key: "arquivos",
    name: "Arquivos de uma pasta",
    description: "Lê e escreve arquivos de uma pasta fora do projeto (documentos, planilhas exportadas, dados).",
    input: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\caminho\\da\\pasta"] },
    needs: "Troque o último argumento pela pasta que o agente pode usar.",
  },
  {
    key: "memoria",
    name: "Memória de longo prazo",
    description: "Um caderno de fatos (pessoas, decisões, relações) que o agente consulta e atualiza entre as execuções.",
    input: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"] },
  },
  {
    key: "programa",
    name: "Outro programa (stdio)",
    description: "Qualquer servidor MCP que roda no seu computador: o comando e os argumentos que a documentação dele indica.",
    input: { transport: "stdio", command: "", args: [] },
    needs: "Preencha o comando, os argumentos e, se ele pedir, as variáveis de ambiente (chaves ficam cifradas).",
  },
  {
    key: "endereco",
    name: "Endereço (HTTP)",
    description: "Um servidor MCP remoto pelo endereço dele. Se ele pedir uma chave, coloque no cabeçalho Authorization.",
    input: { transport: "http", url: "https://" },
    needs: "Preencha o endereço (e o cabeçalho de autorização, se precisar).",
  },
];
