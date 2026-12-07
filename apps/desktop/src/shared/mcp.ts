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

export type McpGroup = "Para programar" | "Pesquisa e documentação" | "Dados" | "Trabalho em equipe" | "Outro";
export const MCP_GROUPS: McpGroup[] = ["Para programar", "Pesquisa e documentação", "Dados", "Trabalho em equipe", "Outro"];

/** Ferramentas prontas para começar. Os pacotes mudam: a documentação de cada uma tem a palavra final. */
export interface McpPreset {
  key: string;
  /** Em que parte do catálogo aparece. */
  group: McpGroup;
  name: string;
  description: string;
  input: Omit<McpServerInput, "name">;
  /** O que a pessoa precisa preencher antes de salvar. */
  needs?: string;
}

export const MCP_PRESETS: McpPreset[] = [
  {
    key: "navegador",
    group: "Para programar",
    name: "Navegador",
    description: "Abre páginas, clica, preenche e lê sites num navegador de verdade (Playwright). Bom para testar a aplicação e pesquisar.",
    input: { transport: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest"] },
  },
  {
    key: "arquivos",
    group: "Dados",
    name: "Arquivos de uma pasta",
    description: "Lê e escreve arquivos de uma pasta fora do projeto (documentos, planilhas exportadas, dados).",
    input: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\caminho\\da\\pasta"] },
    needs: "Troque o último argumento pela pasta que o agente pode usar.",
  },
  {
    key: "memoria",
    group: "Dados",
    name: "Memória de longo prazo",
    description: "Um caderno de fatos (pessoas, decisões, relações) que o agente consulta e atualiza entre as execuções.",
    input: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"] },
  },
  {
    key: "devtools",
    group: "Para programar",
    name: "Chrome DevTools",
    description: "Abre a aplicação no Chrome e lê o console, a rede e o desempenho: bom para o agente achar o erro que só aparece no navegador.",
    input: { transport: "stdio", command: "npx", args: ["-y", "chrome-devtools-mcp@latest"] },
  },
  {
    key: "github",
    group: "Para programar",
    name: "GitHub",
    description: "Issues, pull requests, Actions e código dos seus repositórios no GitHub (servidor oficial, pelo endereço).",
    input: { transport: "http", url: "https://api.githubcopilot.com/mcp/", headers: [{ key: "Authorization" }] },
    needs: "No cabeçalho Authorization, escreva Bearer seguido de um token do GitHub (Settings → Developer settings → Personal access tokens).",
  },
  {
    key: "context7",
    group: "Pesquisa e documentação",
    name: "Documentação de bibliotecas (Context7)",
    description: "A documentação atual de milhares de bibliotecas e frameworks, para o agente não usar uma API velha.",
    input: { transport: "stdio", command: "npx", args: ["-y", "@upstash/context7-mcp"] },
  },
  {
    key: "fetch",
    group: "Pesquisa e documentação",
    name: "Ler páginas da web",
    description: "Busca uma página e devolve o texto dela em Markdown (sem abrir um navegador).",
    input: { transport: "stdio", command: "uvx", args: ["mcp-server-fetch"] },
    needs: "Precisa do uv instalado (https://docs.astral.sh/uv).",
  },
  {
    key: "pensar",
    group: "Pesquisa e documentação",
    name: "Pensar passo a passo",
    description: "Uma ferramenta para o agente organizar um problema difícil em passos, revisar e mudar de ideia no caminho.",
    input: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-sequential-thinking"] },
  },
  {
    key: "postgres",
    group: "Dados",
    name: "PostgreSQL",
    description: "Consulta um banco PostgreSQL (só leitura): o agente vê as tabelas e roda SELECTs.",
    input: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres", "postgresql://usuario:senha@localhost:5432/banco"] },
    needs: "Troque o último argumento pela conexão do banco. Use um usuário só de leitura: o endereço fica guardado sem cifra.",
  },
  {
    key: "supabase",
    group: "Dados",
    name: "Supabase",
    description: "Tabelas, consultas, logs e funções de um projeto do Supabase (aqui em modo só leitura).",
    input: { transport: "stdio", command: "npx", args: ["-y", "@supabase/mcp-server-supabase@latest", "--read-only", "--project-ref=SEU_PROJETO"], env: [{ key: "SUPABASE_ACCESS_TOKEN" }] },
    needs: "Troque SEU_PROJETO pelo id do projeto e cole um token de acesso do Supabase (Account → Access Tokens).",
  },
  {
    key: "notion",
    group: "Trabalho em equipe",
    name: "Notion",
    description: "Lê e escreve páginas e bancos do Notion que você compartilhou com a integração.",
    input: { transport: "stdio", command: "npx", args: ["-y", "@notionhq/notion-mcp-server"], env: [{ key: "NOTION_TOKEN" }] },
    needs: "Crie uma integração no Notion (Settings → Connections → Develop or manage integrations), cole o token e compartilhe as páginas com ela.",
  },
  {
    key: "figma",
    group: "Trabalho em equipe",
    name: "Figma",
    description: "O agente lê o design selecionado no app do Figma (camadas, medidas, variáveis) para implementar a tela.",
    input: { transport: "http", url: "http://127.0.0.1:3845/mcp" },
    needs: "Ligue o servidor MCP no app do Figma (Preferências → servidor MCP do Dev Mode) e deixe o Figma aberto.",
  },
  {
    key: "linear",
    group: "Trabalho em equipe",
    name: "Linear",
    description: "Lê e cria issues, projetos e comentários no Linear.",
    input: { transport: "http", url: "https://mcp.linear.app/mcp", headers: [{ key: "Authorization" }] },
    needs: "No cabeçalho Authorization, escreva Bearer seguido de uma chave de API do Linear (Settings → Security & access → Personal API keys).",
  },
  {
    key: "stripe",
    group: "Dados",
    name: "Stripe",
    description: "Consulta clientes, pagamentos, assinaturas e faturas do Stripe; cria links de pagamento.",
    input: { transport: "http", url: "https://mcp.stripe.com", headers: [{ key: "Authorization" }] },
    needs: "No cabeçalho Authorization, escreva Bearer seguido de uma chave restrita do Stripe (Developers → API keys → Create restricted key), só com o que o agente precisa. Comece pela chave de teste.",
  },
  {
    key: "sentry",
    group: "Para programar",
    name: "Sentry",
    description: "Lê os erros e os problemas do Sentry para o agente investigar e corrigir.",
    input: { transport: "stdio", command: "npx", args: ["-y", "@sentry/mcp-server@latest"], env: [{ key: "SENTRY_ACCESS_TOKEN" }] },
    needs: "Cole um token de usuário do Sentry (User settings → Personal Tokens) com leitura de org, projetos e eventos.",
  },
  {
    key: "brave",
    group: "Pesquisa e documentação",
    name: "Busca na web (Brave)",
    description: "Pesquisa na web e em notícias pelo Brave Search, sem abrir o navegador.",
    input: { transport: "stdio", command: "npx", args: ["-y", "@brave/brave-search-mcp-server"], env: [{ key: "BRAVE_API_KEY" }] },
    needs: "Crie uma chave gratuita em brave.com/search/api e cole aqui.",
  },
  {
    key: "programa",
    group: "Outro",
    name: "Outro programa (stdio)",
    description: "Qualquer servidor MCP que roda no seu computador: o comando e os argumentos que a documentação dele indica.",
    input: { transport: "stdio", command: "", args: [] },
    needs: "Preencha o comando, os argumentos e, se ele pedir, as variáveis de ambiente (chaves ficam cifradas).",
  },
  {
    key: "endereco",
    group: "Outro",
    name: "Endereço (HTTP)",
    description: "Um servidor MCP remoto pelo endereço dele. Se ele pedir uma chave, coloque no cabeçalho Authorization.",
    input: { transport: "http", url: "https://" },
    needs: "Preencha o endereço (e o cabeçalho de autorização, se precisar).",
  },
];
