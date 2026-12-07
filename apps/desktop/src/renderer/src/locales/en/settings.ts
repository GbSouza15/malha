// Configurações, SonarQube, gatilhos, Uso, conta, nuvem e atualizações.
const en: Record<string, string> = {
  // ── SonarQube: assistente ───────────────────────────────────────────
  "Opcional. Com ele, a verificação “SonarQube” mostra os problemas que as mudanças trouxeram e os agentes podem corrigir o que ele aponta. Sem ele, o Malha funciona igual: essas partes só ficam de fora.":
    "Optional. With it, the “SonarQube” check shows the issues your changes introduced, and agents can fix what it reports. Without it, Malha works the same: those parts are just left out.",
  Fechar: "Close",
  Salvar: "Save",
  "Conferindo…": "Checking…",
  "O Docker não está instalado. Ele é grátis para uso pessoal; instale, abra uma vez e volte aqui.":
    "Docker isn't installed. It's free for personal use: install it, open it once and come back here.",
  "Vai baixar a imagem do SonarQube Community (cerca de 1 GB, só na primeira vez) e criar o container malha-sonarqube na porta 9000.":
    "This downloads the SonarQube Community image (about 1 GB, first time only) and creates the malha-sonarqube container on port 9000.",
  "O endereço configurado não é deste computador ({url}). Para usar o do Docker, ele volta a ser http://localhost:9000.":
    "The configured address isn't on this computer ({url}). To use the Docker one, it goes back to http://localhost:9000.",
  "Na primeira vez, abra o SonarQube, entre com <c>admin</c> / <c>admin</c> e troque a senha (ele pede). Depois gere o token aqui com o seu login: a senha vai só para o seu servidor e não fica guardada.":
    "The first time, open SonarQube, sign in with <c>admin</c> / <c>admin</c> and change the password (it will ask). Then generate the token here with your login: the password only goes to your server and isn't stored.",
  login: "username",
  senha: "password",
  "Num bloco <b>Verificação</b>, marque <b>SonarQube</b>: ele analisa o projeto antes e depois das mudanças.":
    "In a <b>Check</b> block, select <b>SonarQube</b>: it analyzes the project before and after the changes.",
  "Num <b>agente</b>, escolha <b>Usar o SonarQube</b>: ele recebe o que o SonarQube aponta, corrige o que for da tarefa e sugere o resto.":
    "In an <b>agent</b>, pick <b>Use SonarQube</b>: it gets what SonarQube reports, fixes what belongs to the task and suggests the rest.",
  Pronto: "Done",
  "Analisa o projeto (leva alguns minutos) e o agente recebe os problemas em aberto, do mais grave para o menos: corrige o que for da tarefa e sugere o resto.":
    "Analyzes the project (takes a few minutes) and the agent gets the open issues, most severe first: it fixes what belongs to the task and suggests the rest.",
  "O agente recebe os problemas em aberto da última análise no servidor: corrige o que for da tarefa e sugere o resto.":
    "The agent gets the open issues from the server's latest analysis: it fixes what belongs to the task and suggests the rest.",

  // ── Configurações ───────────────────────────────────────────────────
  "Para a verificação “SonarQube” e para os agentes corrigirem o que ele aponta. Use o seu próprio servidor: o Community é grátis e roda no Docker. Sem ele, o Malha funciona igual.":
    "For the “SonarQube” check and for agents to fix what it reports. Use your own server: Community is free and runs in Docker. Without it, Malha works the same.",
  "Prefere o terminal?": "Prefer the terminal?",
  "Depois abra o endereço, entre com admin / admin (ele pede para trocar a senha) e gere um token em My Account → Security. A análise usa o SonarScanner, se instalado, ou o Docker.":
    "Then open the address, sign in with admin / admin (it asks you to change the password) and generate a token under My Account → Security. Analysis uses SonarScanner if installed, or Docker.",
  Endereço: "Address",
  Testar: "Test",
  Remover: "Remove",
  "Várias execuções ao mesmo tempo":
    "Several runs at the same time",
  "Para cada execução analisar no seu branch, use a imagem com o plugin de branches da comunidade (os dados ficam nos mesmos volumes):":
    "For each run to analyze on its own branch, use the image with the community branch plugin (data stays in the same volumes):",
  "Vale quando mais de um agente analisa o mesmo repositório ao mesmo tempo. Repositórios diferentes já ficam em projetos separados no SonarQube.":
    "Applies when more than one agent analyzes the same repository at the same time. Different repositories already get separate projects in SonarQube.",
  "Uma análise por vez (fila)":
    "One analysis at a time (queue)",
  "As análises esperam a vez: cada execução analisa e lê o próprio resultado antes da próxima começar, e o computador não roda vários scanners juntos (cada um é um Java de centenas de MB). O Community já processa uma análise por vez, então a espera é pequena.":
    "Analyses wait their turn: each run analyzes and reads its own result before the next one starts, and your computer never runs several scanners at once (each one is a Java process of hundreds of MB). Community already processes one analysis at a time, so the wait is short.",
  "Cada execução no seu branch":
    "Each run on its own branch",
  "Isola de verdade: o “antes” fica no branch principal e cada execução analisa no seu, então o que um agente faz nunca aparece para outro. Precisa de um servidor que aceite branches: edição paga, ou o Community com o plugin de branches da comunidade (de terceiros, não da SonarSource; a versão dele tem que ser a mesma do SonarQube).":
    "Real isolation: the “before” stays on the main branch and each run analyzes on its own, so what one agent does never shows up for another. Needs a server that supports branches: a paid edition, or Community with the community branch plugin (third-party, not from SonarSource; its version must match SonarQube's).",
  "Este servidor aceita branches (edição paga).":
    "This server supports branches (paid edition).",
  "Este servidor aceita branches: o plugin da comunidade está instalado.":
    "This server supports branches: the community plugin is installed.",
  "Este servidor não aceita branches: é o Community sem o plugin. Com a opção ligada, a análise falha.":
    "This server doesn't support branches: it's Community without the plugin. With the option on, the analysis fails.",
  "Não deu para conferir se este servidor aceita branches (o token não pode listar os plugins).":
    "Couldn't check whether this server supports branches (the token can't list plugins).",
  "Como fica:":
    "What you get:",
  "Isolado e leve: cada execução analisa no seu branch, e um scanner roda por vez.":
    "Isolated and light: each run analyzes on its own branch, and one scanner runs at a time.",
  "Isolado e em paralelo: cada execução no seu branch, com as análises rodando juntas. Mais rápido com vários agentes, mas vários scanners ao mesmo tempo pesam no computador.":
    "Isolated and in parallel: each run on its own branch, with analyses running together. Faster with several agents, but several scanners at once weigh on your computer.",
  "Cada execução lê o próprio resultado, uma de cada vez. Os agentes que consultam o SonarQube antes de trabalhar veem a última análise do projeto, que pode ser de outra execução.":
    "Each run reads its own result, one at a time. Agents that check SonarQube before working see the project's latest analysis, which may be from another run.",
  "Sem isolamento: com várias execuções no mesmo repositório ao mesmo tempo, os resultados de uma podem aparecer para a outra. Bom só se você roda um agente por vez.":
    "No isolation: with several runs on the same repository at the same time, one run's results may show up for another. Fine only if you run one agent at a time.",
  "Chave guardada, cifrada neste computador.": "Key saved, encrypted on this computer.",
  "Conferindo com a Anthropic…": "Checking with Anthropic…",
  "A Anthropic aceitou a chave.": "Anthropic accepted the key.",
  "Chave não confirmada: {reason}.": "Key not confirmed: {reason}.",
  Configurações: "Settings",
  "A janela recarrega para trocar o idioma.": "The window reloads to change the language.",
  "Carregando…": "Loading…",
  "Fonte de IA": "AI source",
  "Minha API key da Anthropic": "My Anthropic API key",
  "O uso é cobrado direto na sua conta da Anthropic. A chave fica cifrada neste computador e nunca é enviada à Malha.":
    "Usage is billed directly to your Anthropic account. The key stays encrypted on this computer and is never sent to Malha.",
  "Claude Code instalado neste computador (uso pessoal)": "Claude Code installed on this computer (personal use)",
  "Usa o seu login do": "Uses your",
  ". Serve para desenvolver e testar; não deve ser oferecido a clientes.": " login. For development and testing; don't offer it to customers.",
  "Chave guardada:": "Saved key:",
  "Nenhuma chave guardada. Crie uma no console da Anthropic e cole abaixo.": "No key saved. Create one in the Anthropic console and paste it below.",
  "Este sistema não oferece armazenamento seguro de segredos: por segurança, a chave não pode ser guardada.":
    "This system doesn't offer secure secret storage: for safety, the key can't be saved.",
  "Cole uma nova chave para substituir": "Paste a new key to replace it",
  "API key da Anthropic": "Anthropic API key",
  "Salvar chave": "Save key",
  "Chave removida deste computador.": "Key removed from this computer.",
  "Para criar uma chave:": "To create a key:",
  ". O Testar não gasta créditos.": ". Testing doesn't use credits.",
  "Modelo padrão": "Default model",
  "Padrão do Claude": "Claude default",
  "Padrão do Claude Code": "Claude Code default",
  "Vale para os agentes que não escolheram um modelo. O modelo escolhido ao executar tem prioridade.":
    "Applies to agents that haven't picked a model. The model chosen when running takes priority.",
  "Créditos das imagens dos avatares": "Avatar image credits",
  "As imagens foram reduzidas e recortadas em círculo para virar avatar.": "The images were scaled down and cropped into circles to make avatars.",
  // Créditos (COSMOS_CREDITS, em lib/cosmos.ts)
  "Sol, Mercúrio, Vênus, Terra (e nuvens), Lua, Marte, Júpiter, Saturno (e anéis), Urano e Netuno":
    "Sun, Mercury, Venus, Earth (and clouds), Moon, Mars, Jupiter, Saturn (and rings), Uranus and Neptune",
  "Io, Europa e Plutão": "Io, Europa and Pluto",
  "Nebulosas da Hélice, de Órion e do Caranguejo; galáxia Rodamoinho": "Helix, Orion and Crab nebulae; Whirlpool Galaxy",
  "Nebulosa do Anel": "Ring Nebula",
  Andrômeda: "Andromeda",
  "M87*": "M87*",
  "Hale-Bopp": "Hale-Bopp",
  "Solar System Scope, a partir de dados da NASA": "Solar System Scope, based on NASA data",
  "NASA/JPL, USGS, NASA/JHUAPL/SwRI": "NASA/JPL, USGS, NASA/JHUAPL/SwRI",
  "NASA, ESA e equipes do Hubble": "NASA, ESA and the Hubble teams",
  "NASA, ESA, CSA, telescópio James Webb": "NASA, ESA, CSA, James Webb Space Telescope",
  "Adam Evans": "Adam Evans",
  "Event Horizon Telescope Collaboration": "Event Horizon Telescope Collaboration",
  "ESO/E. Slawik": "ESO/E. Slawik",
  "CC BY 4.0": "CC BY 4.0",
  "CC BY 2.0": "CC BY 2.0",
  "domínio público": "public domain",

  // ── Gatilhos ────────────────────────────────────────────────────────
  "rodando agora": "running now",
  concluída: "completed",
  falhou: "failed",
  cancelada: "cancelled",
  "Endereço copiado. Quem tiver este endereço pode disparar o pipeline: trate como uma senha.":
    "Address copied. Anyone with this address can trigger the pipeline: treat it like a password.",
  Copiar: "Copy",
  Pausar: "Pause",
  Retomar: "Resume",
  "Desativar o gatilho \"{name}\"?\n\nO pipeline salvo não muda; ele só para de disparar sozinho.":
    "Turn off the \"{name}\" trigger?\n\nThe saved pipeline doesn't change; it just stops firing on its own.",
  Desativar: "Turn off",
  Pausado: "Paused",
  Gatilhos: "Triggers",
  "Pipelines que rodam sozinhos. Só disparam com o Malha aberto; um horário que passar com ele fechado não roda atrasado.":
    "Pipelines that run on their own. They only fire while Malha is open; a scheduled time missed while it's closed doesn't run late.",
  Gatilho: "Trigger",
  Ativo: "Active",
  "Sem teto de gasto: ele vai rodar sem ninguém olhando. Defina um em Ajustes do pipeline.":
    "No spending cap: it will run with nobody watching. Set one in the pipeline settings.",
  Horário: "Time",
  Repetição: "Repeat",
  Dias: "Days",
  "Vazio: qualquer arquivo. .git, node_modules e pastas de build nunca disparam, nem as mudanças da própria execução.":
    "Empty: any file. .git, node_modules and build folders never fire it, nor do changes made by the run itself.",
  "Ao ativar, você ganha um endereço secreto neste computador. Um POST nele dispara o pipeline, e o corpo chega ao agente como dados, nunca como ordens. Ele só atende neste computador: para receber de fora, é preciso um túnel.":
    "When activated, you get a secret address on this computer. A POST to it fires the pipeline, and the body reaches the agent as data, never as instructions. It only answers on this computer: to receive calls from outside, you need a tunnel.",
  Tarefa: "Task",
  "C:\\projetos\\meu-app": "C:\\projects\\my-app",
  "Escolher…": "Choose…",
  // Dias da semana (DAY_NAMES, em shared/triggers.ts)
  dom: "Sun",
  seg: "Mon",
  ter: "Tue",
  qua: "Wed",
  qui: "Thu",
  sex: "Fri",
  sáb: "Sat",
  // Problemas de um gatilho (triggerProblem, em shared/triggers.ts)

  // ── Uso ─────────────────────────────────────────────────────────────
  "Plano {name}": "{name} plan",
  "Indisponível.": "Unavailable.",
  "{n} tokens": "{n} tokens",
  hoje: "today",
  Modelo: "Model",
  "30 dias": "30 days",
  Uso: "Usage",
  "O que já foi dos limites das suas assinaturas e o que foi consumido neste computador.":
    "How much of your subscription limits you've used, and what was consumed on this computer.",
  Atualizar: "Refresh",
  "Cada plano define as próprias janelas: o Claude tem 5 horas e semana; o Codex varia com o plano (o Free tem 30 dias). Quando o plano não tem limite mensal, o mês aparece só no consumo abaixo.":
    "Each plan sets its own windows: Claude has 5-hour and weekly ones; Codex varies by plan (Free has 30 days). When the plan has no monthly limit, the month only shows up in the usage below.",
  Consumo: "Consumption",
  "Contado nos registros do Claude Code e do Codex neste computador, incluindo o uso fora do Malha. Não conta outros computadores nem o chat do claude.ai ou do ChatGPT. Tokens são entrada + saída, sem as leituras de cache.":
    "Counted from the Claude Code and Codex logs on this computer, including usage outside Malha. Doesn't count other computers or the claude.ai or ChatGPT chat. Tokens are input + output, without cache reads.",
  "Quanto custaria pelo preço da API. Na assinatura, você não paga por pedido; o Codex não informa esse valor.":
    "What it would cost at API prices. On a subscription you don't pay per request; Codex doesn't report this value.",
  "US$ {value}": "${value}",
  // lib/usageView.ts
  "5 horas": "5 hours",
  Semanal: "Weekly",
  "Mensal (30 dias)": "Monthly (30 days)",
  "{n} dias": "{n} days",
  "{n} horas": "{n} hours",
  Limite: "Limit",
  "sem.": "wk",
  mês: "mo",
  "lim.": "lim.",
  "já voltou": "already reset",
  "volta em {min} min": "resets in {min} min",
  "volta em {h} h {m} min": "resets in {h} h {m} min",
  "volta em {h} h": "resets in {h} h",
  "volta em {d} dias": "resets in {d} days",
  "volta em 1 dia": "resets in 1 day",
  "{n} bi": "{n}B",
  "{n} mi": "{n}M",
  "{n} mil": "{n}K",
  "{d} jan": "Jan {d}",
  "{d} fev": "Feb {d}",
  "{d} mar": "Mar {d}",
  "{d} abr": "Apr {d}",
  "{d} mai": "May {d}",
  "{d} jun": "Jun {d}",
  "{d} jul": "Jul {d}",
  "{d} ago": "Aug {d}",
  "{d} set": "Sep {d}",
  "{d} out": "Oct {d}",
  "{d} nov": "Nov {d}",
  "{d} dez": "Dec {d}",

  // ── Conta ───────────────────────────────────────────────────────────
  válida: "valid",
  Conta: "Account",
  "Este app não está ligado a um servidor Malha: tudo funciona localmente, sem conta e sem limites de plano.":
    "This app isn't connected to a Malha server: everything works locally, with no account and no plan limits.",
  Plano: "Plan",
  "A conta guarda seus pipelines na nuvem e define o seu plano. Os agentes continuam usando a":
    "Your account stores your pipelines in the cloud and sets your plan. Agents keep using",
  sua: "your",
  Senha: "Password",
  Entrar: "Sign in",

  // ── Nuvem ───────────────────────────────────────────────────────────
  Nuvem: "Cloud",
  Abrir: "Open",
  Apagar: "Delete",

  // ── Atualizações ────────────────────────────────────────────────────
  "Você já está na versão mais recente.": "You're already on the latest version.",
  "Atualizações desativadas: {reason}.": "Updates are turned off: {reason}.",
  "Não foi possível procurar atualizações: {message}": "Couldn't check for updates: {message}",
  "Reiniciar o Malha para instalar a versão {version}?\n\nO app fecha, atualiza e abre de novo. Seus pipelines salvos e o histórico não são afetados.":
    "Restart Malha to install version {version}?\n\nThe app closes, updates and opens again. Your saved pipelines and history aren't affected.",
  "Aparência": "Appearance",
  "Padrão": "Default",
  "Terminal (ASCII)": "Terminal (ASCII)",
  "Terminal: o mesmo app com linhas finas, selos [ ok ], barras em blocos e spinner de terminal, inclusive no entalhe.": "Terminal: the same app with thin lines, [ ok ] badges, block bars and a terminal spinner, notch included.",
  // ── Outro provedor ──
  "Pronto: o time usa {name} com o modelo {model}.": "Done: the team uses {name} with the model {model}.",
  "Mandando uma mensagem curtinha ao provedor…": "Sending a tiny message to the provider…",
  "O provedor respondeu: chave e modelo funcionam.": "The provider answered: key and model work.",
  "Não funcionou: {reason}.": "It didn't work: {reason}.",
  "Provedor": "Provider",
  "O endereço base, sem /v1 no fim. Precisa ser https (ou http neste computador).": "The base address, without /v1 at the end. Must be https (or http on this computer).",
  "ex.: {model}": "e.g. {model}",
  "{n} modelos na lista do provedor: comece a digitar para filtrar.": "{n} models in the provider's list: start typing to filter.",
  "A lista do provedor aparece aqui quando ele responder (alguns pedem a chave antes).": "The provider's list shows up here when it answers (some need the key first).",
  "Este provedor não publica a lista: copie o nome do modelo do site dele.": "This provider doesn't publish a list: copy the model name from its website.",
  "Prefira modelos bons em usar ferramentas: o time lê, edita e roda comandos.": "Prefer models that are good at using tools: the team reads, edits and runs commands.",
  "Chave do provedor": "Provider key",
  "Guardada ({hint}). Cole outra para trocar.": "Saved ({hint}). Paste another to replace it.",
  "Cole a chave aqui": "Paste the key here",
  "Fica cifrada neste computador e só vai ao endereço do provedor.": "Stored encrypted on this computer and only sent to the provider's address.",
  "Onde criar a chave": "Where to create the key",
  "Usar este provedor": "Use this provider",
  "Remover chave": "Remove key",
  "O uso é cobrado pelo provedor, na sua conta. O Testar manda uma mensagem de 1 token. O custo que o Malha mostra pode não bater com o do provedor: confira na conta dele.": "Usage is billed by the provider, on your account. Test sends a 1-token message. The cost Malha shows may not match the provider's: check your account there.",
  "Outro provedor: OpenRouter, DeepSeek, Kimi, GLM, Ollama…": "Another provider: OpenRouter, DeepSeek, Kimi, GLM, Ollama…",
  "O mesmo time e as mesmas ferramentas com outros modelos, inclusive modelos abertos rodando no seu computador.": "The same team and the same tools with other models, including open models running on your computer.",
};
export default en;
