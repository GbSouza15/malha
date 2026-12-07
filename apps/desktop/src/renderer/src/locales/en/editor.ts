// Editor do pipeline: painel de edição (Inspector), campos de verificação, perguntas, ferramentas, blocos e ligações.
const en: Record<string, string> = {
  // Inspector — campos gerais
  "Faz sozinho só o que estiver marcado abaixo. Para o resto (fazer commit, instalar algo, rodar um comando…) a execução pausa e você permite ou nega.":
    "Does on its own only what is checked below. For everything else (committing, installing something, running a command…) the run pauses and you allow or deny it.",
  "Faz tudo sem perguntar: edita e apaga arquivos, roda qualquer comando (instalar, commit…) e acessa a internet. Ao executar, deixe “Isolar em um worktree git” marcado para poder descartar o que ele fez.":
    "Does everything without asking: edits and deletes files, runs any command (install, commit…) and accesses the internet. When running, keep “Isolate in a git worktree” checked so you can discard what it did.",

  // Inspector — etapa
  "Nome": "Name",
  "Chame um agente da área de Agentes (o propósito, a assinatura e o modo vêm dele e acompanham o que você mudar lá), ou monte um só para esta etapa.":
    "Call an agent from the Agents area (its purpose, subscription and mode come from it and follow whatever you change there), or set one up just for this step.",
  "agente": "agent",
  "O Codex usa a sua assinatura do ChatGPT. Ele não pede permissão no meio do trabalho nem chama outros blocos.":
    "Codex uses your ChatGPT subscription. It doesn't ask for permission mid-task and doesn't call other blocks.",
  "Modelo": "Model",
  "Padrão da assinatura": "Subscription default",
  "Como ele trabalha": "How it works",
  "Me perguntar": "Ask me",
  "Automático": "Automatic",
  "Este agente está em “{mode}” (de um modelo pronto): o que não estiver marcado abaixo é negado. Escolha um dos dois modos para trocar.":
    "This agent is set to “{mode}” (from a template): anything not checked below is denied. Pick one of the two modes to change it.",
  "Continua de onde parou a cada pedido, sabendo o que já fez. Desligado, cada pedido começa do zero (bom para um revisor que deve olhar sempre com olhos novos). Só vale se a memória do chat estiver ligada.":
    "Picks up where it left off on each request, knowing what it already did. When off, each request starts from scratch (good for a reviewer that should always look with fresh eyes). Only applies if chat memory is on.",
  "Servem para o pipeline escolher o caminho sozinho. Você escreve a pergunta; a resposta é ele quem dá, a cada execução. Ex.: o revisor responde “O código está bom?” com sim ou não, e nas ligações você diz para onde ir em cada caso (não → volta para o dev corrigir). Se ele só faz um trabalho e segue em frente, deixe vazio.":
    "They let the pipeline pick its path on its own. You write the question; the agent gives the answer on every run. E.g. the reviewer answers “Is the code good?” with yes or no, and on the edges you say where to go in each case (no → back to the dev to fix it). If it just does a job and moves on, leave this empty.",
  "Comando": "Command",
  "O pipeline pausa até você aprovar ou reprovar. Nas ligações de saída, use o campo approved.":
    "The pipeline pauses until you approve or reject. On the outgoing edges, use the approved field.",
  "Esta etapa não executa nada: repassa a saída da etapa anterior para as condições das ligações decidirem o caminho.":
    "This step doesn't run anything: it passes the previous step's output on so the edge conditions can decide the path.",
  "Evita que ramos em paralelo se atropelem nos arquivos: cada um trabalha numa cópia e o Juntar mescla de volta. Se dois ramos mexerem na mesma linha, o conflito é reportado em vez de sobrescrever. Só vale em runs isoladas num repositório git; senão os ramos dividem a pasta.":
    "Keeps parallel branches from stepping on each other's files: each one works on a copy and Join merges it back. If two branches change the same line, the conflict is reported instead of overwritten. Only applies to isolated runs in a git repository; otherwise the branches share the folder.",
  "e": "and",
  "Cada passo é uma coisa que ele faz: ler um arquivo, editar, rodar um comando. Se passar do limite, a etapa para com erro. É um freio para um agente que se perdeu e fica tentando sem parar. Na dúvida, deixe sem limite: o pipeline já tem um teto de gasto.":
    "Each step is one thing it does: read a file, edit, run a command. If it goes over the limit, the step stops with an error. It's a brake for an agent that got lost and keeps trying forever. When in doubt, leave it unlimited: the pipeline already has a spending cap.",

  // Inspector — chat
  "Ligue o chat a quem vai atender os pedidos. Uma ligação comum manda cada pedido direto; ligado a dois ou mais, o chat vira um coordenador e escolhe quem chamar.":
    "Connect the chat to whoever will handle the requests. A regular edge sends each request straight through; connected to two or more, the chat becomes a coordinator and picks who to call.",
  "Coordenador: para cada pedido, decide quem chamar ({team}). Os pedidos e as respostas aparecem no painel de chat.":
    "Coordinator: for each request, decides who to call ({team}). Requests and replies appear in the chat panel.",
  "Direto: cada pedido vai para {first} e segue as ligações a partir dele. Ligue o chat a mais blocos para ele escolher quem chamar.":
    "Direct: each request goes to {first} and follows the edges from there. Connect the chat to more blocks so it picks who to call.",
  "Como o coordenador deve agir. Ex.: confirme comigo antes de mudanças grandes; sempre peça revisão depois de mudar código.":
    "How the coordinator should act. E.g. check with me before big changes; always ask for a review after changing code.",
  "Para responder perguntas sobre o código sem chamar ninguém. Ele nunca edita: quem edita é a equipe.":
    "To answer questions about the code without calling anyone. It never edits: the team does the editing.",

  // Inspector — ligação
  "\"{source}\" decide se e quando chamar \"{target}\", com um pedido, e recebe a resposta de volta. Não é um caminho do fluxo.":
    "\"{source}\" decides whether and when to call \"{target}\" with a request, and gets the reply back. It's not a flow path.",
  "Quem é chamado recebe o pedido e a tarefa, faz o trabalho e, se tiver ligações comuns saindo dele, o fluxo segue por elas antes de a resposta voltar (ex.: Dev → Verificação). Quem está esperando a resposta nunca é chamado de volta.":
    "The one being called gets the request and the task, does the work and, if it has regular edges going out, the flow follows them before the reply comes back (e.g. Dev → Check). Whoever is waiting for the reply is never called back.",
  "\"{source}\" não tem perguntas para responder: adicione em \"Avançado: perguntas para escolher caminhos\", no painel dele.":
    "\"{source}\" has no questions to answer: add them under \"Advanced: questions to choose paths\", in its panel.",
  "texto": "text",
  "#{index} de {total} saídas de \"{source}\". A primeira cuja condição vale é a escolhida.":
    "#{index} of {total} outputs of \"{source}\". The first one whose condition holds is chosen.",
  "Esta ligação sempre vale, então as {n} seguinte(s) nunca serão avaliadas. Desça-a para o fim.":
    "This edge always applies, so the {n} after it will never be checked. Move it to the end.",

  // Inspector — pipeline
  "Editar": "Edit",
  "Pronto": "Done",

  // ChecksField
  "Código": "Code",
  "Testes": "Tests",
  "Tipos": "Types",
  "Lint": "Lint",
  "Segurança": "Security",
  "SonarQube": "SonarQube",
  "Analisa o projeto no seu servidor SonarQube (ex.: o Community, grátis, no Docker) e mostra os problemas que as mudanças trouxeram. Sem o servidor ligado, é pulada.":
    "Analyzes the project on your SonarQube server (e.g. the free Community edition, in Docker) and shows the issues the changes introduced. Skipped when the server isn't running.",
  "Usa o Trivy ou o Checkov se estiverem instalados; senão, regras embutidas (imagem sem versão, container como root, bucket público…).":
    "Uses Trivy or Checkov if installed; otherwise, built-in rules (unpinned image, container running as root, public bucket…).",
  "Problemas que o projeto já tinha antes não travam o pipeline: só reprova se as mudanças deixarem algo pior.":
    "Issues the project already had don't block the pipeline: it only fails if the changes make something worse.",
  "Remover": "Remove",
  "Roda um comando algumas vezes e compara com antes. Mede o tempo do comando ou um número que ele imprime (ex.: requisições por segundo).":
    "Runs a command a few times and compares with before. Measures the command's time or a number it prints (e.g. requests per second).",
  "Abre um endereço e confere se responde, se mostra um texto e quanto demora. Útil num pipeline que publica em staging antes de verificar.":
    "Opens an address and checks whether it responds, shows some text and how long it takes. Useful in a pipeline that deploys to staging before checking.",
  "Endereço": "Address",
  "No começo da execução, antes de qualquer agente mexer, o Malha roda estas verificações uma vez para saber como o projeto estava. Depois mostra o que melhorou e o que piorou.":
    "At the start of the run, before any agent touches anything, Malha runs these checks once to see how the project was. Then it shows what got better and what got worse.",
  "(a lista do que quebrou). Ligue “passou = não” de volta ao agente que programa: ele recebe a lista e corrige.":
    "(the list of what broke). Connect “passou = no” back to the coding agent: it gets the list and fixes it.",

  // OutputFieldsField
  "Esta resposta tem um formato mais complexo do que a lista de perguntas permite, então aparece em JSON.":
    "This answer has a more complex format than the question list supports, so it's shown as JSON.",

  // ToolsField / tools
  "Só ler": "Read only",

  // outputFields

  // NodeFan / MalhaEdge
  "Fechar": "Close",
  "Conversa": "Conversation",
  "Fazer o pipeline começar por esta etapa: ao executar, ela roda primeiro (no lugar da etapa marcada como início hoje)":
    "Make the pipeline start at this step: when it runs, this one goes first (instead of the step currently marked as the start)",
  "Apagar": "Delete",

  // MalhaNode
  "Modelo padrão": "Default model",
  "Começando…": "Starting…",
  // Esforço do modelo
  Esforço: "Effort",
  Baixo: "Low",
  Médio: "Medium",
  Alto: "High",
  "Muito alto": "Very high",
  Máximo: "Max",
  "Padrão do modelo": "Model default",
  "Este modelo não tem nível de esforço.": "This model has no effort level.",
  "Este modelo não tem esse nível: ele usa o mais perto que tiver.": "This model doesn't have that level: it uses the closest one it has.",
  "(não serve para este modelo)": "(not for this model)",
  "Esforço {level}": "{level} effort",
  // Entalhe
  "Entalhe no alto da tela": "Notch at the top of the screen",
  "Uma pílula no topo, com o personagem do Malha: passando o mouse, mostra a música, as execuções, as aprovações, os limites e atalhos. Com ele, fechar a janela deixa o Malha na bandeja, perto do relógio.":
    "A pill at the top with Malha's character: hover it to see your music, runs, approvals, limits and shortcuts. With it on, closing the window keeps Malha in the tray, by the clock.",
  "Entre de novo no Claude": "Sign in to Claude again",
  "{n} rodando": "{n} running",
  Cochilando: "Napping",
  Tocando: "Playing",
  "Sem título": "Untitled",
  Anterior: "Previous",
  Tocar: "Play",
  Próxima: "Next",
  "quer usar {tool}": "wants to use {tool}",
  "{who} quer usar {tool}": "{who} wants to use {tool}",
  "Aprovar {who}?": "Approve {who}?",
  "O login do Claude Code expirou.": "Your Claude Code sign-in expired.",
  "hoje {cost}": "today {cost}",
  "Abrir o Malha": "Open Malha",
  "Esconder o entalhe": "Hide the notch",
  "Esconder o entalhe. Para ele voltar: Configurações, ou o ícone do Malha perto do relógio.": "Hide the notch. To bring it back: Settings, or the Malha icon by the clock.",
  // Login do Claude Code
  "O login do Claude Code expirou. As etapas do Claude não rodam até você entrar de novo.": "Your Claude Code sign-in expired. Claude steps won't run until you sign in again.",
  "Entrar de novo": "Sign in again",
  "O login do Claude Code expirou: entre de novo pelo navegador": "Your Claude Code sign-in expired: sign in again in the browser",
  "Entrar no Claude de novo": "Sign in to Claude again",
  "O login terminou, mas o Claude Code ainda diz que não entrou. Tente de novo.": "The sign-in finished, but Claude Code still says you're signed out. Try again.",
  "Entrar no Claude Code": "Sign in to Claude Code",
  "É o login que as etapas do Claude usam na sua assinatura. Você entra pelo navegador, na página da Anthropic; o Malha não vê a sua senha.":
    "It's the sign-in Claude steps use on your subscription. You sign in in the browser, on Anthropic's page; Malha never sees your password.",
  "Pronto: você entrou de novo. As etapas do Claude já podem rodar.": "Done: you're signed in again. Claude steps can run now.",
  "1. O navegador abre na página da Anthropic: entre e autorize.": "1. The browser opens on Anthropic's page: sign in and authorize.",
  "2. A página mostra um código: copie e cole aqui.": "2. The page shows a code: copy it and paste it here.",
  "Abrir o navegador": "Open the browser",
  "Depois de autorizar, a página mostra um código. Cole aqui:": "After you authorize, the page shows a code. Paste it here:",
  "Cole o código da página": "Paste the code from the page",
  "Código da página de login": "Code from the sign-in page",
  "Entrando…": "Signing in…",
  "O navegador não abriu? Abrir a página de novo": "Browser didn't open? Open the page again",
  // Tokens por etapa
  "{p}% do cache": "{p}% from cache",
  "Entrada nova: {n}": "New input: {n}",
  "Lida do cache: {n} (bem mais barata)": "Read from cache: {n} (much cheaper)",
  "Gravada no cache: {n}": "Written to cache: {n}",
  "Saída: {n}": "Output: {n}",
  "Modelos: {list}": "Models: {list}",
  "Quanto o modelo pensa antes de agir. Mais alto acerta mais em tarefas difíceis, mas gasta mais tokens e demora mais.":
    "How much the model thinks before acting. Higher gets hard tasks right more often, but uses more tokens and takes longer.",
  // ── Revisão com volta ──
  "O que voltou para corrigir": "What was sent back to fix",
  "aprovou": "approved",
  "reprovou; voltou para corrigir:": "rejected; sent back to fix:",
  "de primeira": "first time",
  "1 volta para correção": "1 round of fixes",
  "{n} voltas para correção": "{n} rounds of fixes",
  "Revisão aprovada ({label}) · {rounds}": "Review approved ({label}) · {rounds}",
  "Revisão reprovada ({label})": "Review rejected ({label})",
  "Revisão reprovada ({label}) · depois de {rounds}": "Review rejected ({label}) · after {rounds}",
  "A do projeto {name}: muda junto se você mudar a pasta do projeto. Nos pipelines, ele trabalha onde o pipeline roda.": "The {name} project’s folder: it follows if you change the project folder. In pipelines, it works where the pipeline runs.",
  "Pasta da conversa direta": "Folder for direct conversation",
  "Só vale quando você conversa com ele aqui, na área Agentes. Quando ele trabalha num projeto (na Conversa ou num pipeline), ele usa a pasta do projeto.": "Only used when you talk to it here, in the Agents area. When it works in a project (in the Conversation or a pipeline), it uses the project folder.",
};
export default en;
