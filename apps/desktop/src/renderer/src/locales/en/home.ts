// Início, histórico, relatório da execução, modelos de pipeline e escolha de modelo.
const en: Record<string, string> = {
  // ── Tela de início ──────────────────────────────────────────────────
  "Novo pipeline": "New pipeline",
  pipeline: "pipeline",
  conversar: "chat",
  "Gasto estimado pelo preço da API: na assinatura, o que limita são os limites do plano. Clique para ver o uso.":
    "Estimated spend at API prices: on a subscription, what limits you is the plan's limits. Click to see usage.",
  hoje: "today",
  "30 dias": "30 days",
  "{n} tokens": "{n} tokens",
  Personalizar: "Customize",
  Fechar: "Close",
  "A foto vem do Bing (Microsoft), uma por dia, e fica guardada neste computador.":
    "The photo comes from Bing (Microsoft), one per day, and is stored on this computer.",
  Mostrar: "Show",
  Início: "Home",
  Pipelines: "Pipelines",
  "Boa madrugada": "Good evening",
  "Bom dia": "Good morning",
  "Boa tarde": "Good afternoon",
  "Boa noite": "Good evening",

  // ── Histórico de execuções ──────────────────────────────────────────
  executando: "running",
  concluída: "completed",
  falhou: "failed",
  cancelada: "cancelled",
  interrompida: "interrupted",
  "Há uma execução em andamento: aguarde terminar ou cancele para abrir outra.":
    "A run is in progress: wait for it to finish or cancel it to open another.",
  "Carregando…": "Loading…",
  Execuções: "Runs",
  "US$ {v}": "${v}",
  Ver: "View",
  'Abra o pipeline "{id}" no editor para retomar': 'Open the "{id}" pipeline in the editor to resume',
  Retomar: "Resume",
  Atualizar: "Refresh",

  // ── Relatório da execução ───────────────────────────────────────────
  Concluída: "Completed",
  Falhou: "Failed",
  Cancelada: "Cancelled",
  Interrompida: "Interrupted",
  "Relatório da execução": "Run report",
  Copiar: "Copy",
  "Pontos de atenção": "Points of attention",
  passou: "passed",
  reprovou: "failed",
  Verificação: "Check",
  Antes: "Before",
  Depois: "After",
  pulado: "skipped",
  "Arquivos alterados": "Changed files",
  "Chamadas entre agentes": "Calls between agents",
  "{n} vezes": "{n} times",
  "Falhou: {error}": "Failed: {error}",
  "mudou as dependências": "changed the dependencies",
  "mudou o lockfile": "changed the lockfile",
  "mexeu num arquivo de ambiente (.env)": "touched an environment file (.env)",
  "mudou a esteira de CI": "changed the CI pipeline",
  "mudou a infraestrutura": "changed the infrastructure",
  "criou ou mudou migração de banco": "created or changed a database migration",
  "mexeu em código de autenticação/segurança": "touched authentication/security code",
  aprovado: "approved",
  reprovado: "rejected",
  "terminou sem erro": "finished without errors",
  "falhou (código {code})": "failed (code {code})",
  "{n} passando": "{n} passing",
  "{n} falhando": "{n} failing",
  "{n} erro": "{n} error",
  "{n} erros": "{n} errors",
  "{n} aviso": "{n} warning",
  "{n} avisos": "{n} warnings",
  "{n} vulnerabilidade": "{n} vulnerability",
  "{n} vulnerabilidades": "{n} vulnerabilities",
  "nada encontrado": "nothing found",
  "{n} achado": "{n} finding",
  "{n} achados": "{n} findings",
  "{to} não conseguiu atender {from}: {result}": "{to} couldn't handle the request from {from}: {result}",
  "{step} pediu para usar {tool} ({detail}) e foi negado": "{step} asked to use {tool} ({detail}) and was denied",
  "{step} rodou com sua permissão: {detail}": "{step} ran with your permission: {detail}",
  '{name} piorou em "{label}": {before} → {after}': '{name} got worse in "{label}": {before} → {after}',
  '{name} está falhando em "{label}" ({after})': '{name} is failing in "{label}" ({after})',
  "Há senhas ou chaves no código (veja a verificação de segredos)": "There are passwords or keys in the code (see the secrets check)",
  "{step} falhou: {error}": "{step} failed: {error}",
  "Mudança grande ({n} linhas): mais difícil de revisar com segurança": "Large change ({n} lines): harder to review safely",
  "Nada foi verificado automaticamente: adicione uma etapa Verificação para medir antes × depois":
    "Nothing was checked automatically: add a Check step to measure before × after",
  "O projeto foi medido no início, mas a execução parou antes de chegar à verificação":
    "The project was measured at the start, but the run stopped before reaching the check",
  "em andamento": "in progress",
  melhorou: "improved",
  piorou: "got worse",
  igual: "same",
  "Tarefa:": "Task:",
  "Resultado:": "Result:",
  "Verificação: {label} — {result}": "Check: {label} — {result}",
  "Problemas:": "Issues:",
  Etapas: "Steps",

  // ── Modelos de pipeline ─────────────────────────────────────────────
  'Modelo "{title}" aberto. Ajuste os agentes ao seu projeto e salve para guardar a sua versão.':
    'Template "{title}" opened. Adjust the agents to your project and save to keep your version.',
  "Pontos de partida prontos. Abrir um modelo não executa nada: você ajusta e decide quando rodar.":
    "Ready-made starting points. Opening a template doesn't run anything: you adjust it and decide when to run.",
  Usar: "Use",
  // Categorias (CATEGORY_LABEL de @malha/templates)
  Básico: "Basic",
  Qualidade: "Quality",
  Planejamento: "Planning",
  Pesquisa: "Research",
  Conversa: "Chat",
  Demonstração: "Demo",
  // Títulos e resumos dos modelos embutidos (@malha/templates)
  "O mínimo: um agente executa a tarefa e o pipeline termina. Bom ponto de partida para montar o seu.":
    "The bare minimum: one agent does the task and the pipeline ends. A good starting point for building your own.",
  "Um agente implementa, os testes rodam, um revisor aprova ou devolve, e você dá a palavra final. Corrige sozinho até passar.":
    "An agent implements, the tests run, a reviewer approves or sends it back, and you have the final say. It fixes things on its own until they pass.",
  "Um agente recebe os problemas que o SonarQube aponta no projeto, corrige os mais graves e sugere o resto; depois a verificação analisa de novo e, se o quality gate reprovar, ele recebe a lista e continua. Precisa do SonarQube conectado (sem ele, o agente segue sem a lista e a verificação é pulada).":
    "An agent gets the issues SonarQube reports in the project, fixes the most severe ones and suggests the rest; then the check analyzes again and, if the quality gate fails, the agent gets the list and keeps going. Requires SonarQube to be connected (without it, the agent proceeds without the list and the check is skipped).",
  "Um agente implementa e uma verificação roda testes, tipos, lint e busca de segredos, comparando com o projeto antes das mudanças. Se algo piorar, ele recebe a lista e corrige.":
    "An agent implements and a check runs tests, types, lint and a secrets scan, comparing against the project before the changes. If anything gets worse, the agent gets the list and fixes it.",
  "Três revisores (segurança, qualidade e testes) leem o código ao mesmo tempo e um quarto agente junta tudo num relatório.":
    "Three reviewers (security, quality and tests) read the code at the same time and a fourth agent combines everything into a report.",
  "Um agente só planeja; você aprova o plano; outro implementa; um revisor confere. Nada é alterado antes da sua aprovação.":
    "One agent only plans; you approve the plan; another implements; a reviewer checks. Nothing is changed before you approve.",
  "Um pesquisador busca na internet e junta os dados com as fontes; um analista compara, calcula e escreve um relatório em Markdown; um checador confere o relatório nas fontes e manda pesquisar de novo o que não bate. Não mexe no seu código: só cria o relatório.":
    "A researcher searches the web and gathers data with sources; an analyst compares, calculates and writes a Markdown report; a fact-checker verifies the report against the sources and sends back for more research whatever doesn't match. It doesn't touch your code: it only creates the report.",
  "Não usa agentes nem gasta nada: dois comandos rodam ao mesmo tempo em worktrees separados. Bom para conhecer o app.":
    "Uses no agents and costs nothing: two commands run at the same time in separate worktrees. Good for getting to know the app.",
  "Você conversa com um agente que implementa. Cada pedido passa por uma verificação (testes, tipos, lint e segredos); se algo piorar, ele corrige antes de responder. Ele lembra do que já fez na conversa.":
    "You chat with an agent that implements. Each request goes through a check (tests, types, lint and secrets); if anything gets worse, it fixes it before replying. It remembers what it has already done in the chat.",
  "Você pede pelo chat e um coordenador decide quem chamar: o Dev implementa (e tudo o que ele faz passa pela verificação) e o Revisor revisa. Perguntas sobre o código ele responde sozinho, lendo o projeto.":
    "You ask in the chat and a coordinator decides whom to call: the Dev implements (and everything it does goes through the check) and the Reviewer reviews. Questions about the code it answers on its own, by reading the project.",

  // ── Escolha de modelo ───────────────────────────────────────────────
  Modelo: "Model",
  "{model} (fora da lista)": "{model} (not in the list)",
  "Sempre a versão mais nova": "Always the latest version",
  "Versão fixa": "Pinned version",
  "Consultar de novo os modelos disponíveis": "Check the available models again",
  "Atualizar a lista de modelos": "Refresh the model list",
  "Lista do Claude Code instalado neste computador.": "List from the Claude Code installed on this computer.",
  "Lista da sua conta da Anthropic.": "List from your Anthropic account.",
};
export default en;
