// Time do projeto (distribuir, Automático, conferir sozinho), cores no diff e Segurança › Como funciona
const en: Record<string, string> = {
  // Cores no diff
  "palavra-chave": "keyword",
  tipo: "type",
  função: "function",
  comentário: "comment",

  // Time do projeto
  "Quando chamar": "When to call",
  "Quando chamar {name}": "When to call {name}",
  "Como o time trabalha": "How the team works",
  "Como o {name} trabalha": "How {name} works",
  "Distribui para o time": "Hands work to the team",
  "Faz sozinho": "Works alone",
  "Pergunta ou explicação: responde direto, sem chamar ninguém.": "Question or explanation: answers directly, without calling anyone.",
  "Mudança: chama quem combina com cada parte, pelo “quando chamar” de cada um, e mostra cada chamada na conversa.":
    "Change: calls whoever fits each part, following each one's “when to call”, and shows every call in the conversation.",
  "Se alguém apontar um problema, quem fez corrige.": "If someone points out a problem, whoever made it fixes it.",
  "Faz o trabalho ele mesmo. O time fica a um @nome de distância.": "Does the work itself. The team is one @name away.",
  "Ainda não há ninguém para chamar: adicione agentes ao time.": "There's no one to call yet: add agents to the team.",
  "Permissões do {name}": "{name}'s permissions",
  "Vale para ele e para quem ele chamar. Quem só lê continua só lendo.": "Applies to it and to whoever it calls. Read-only agents stay read-only.",
  "Pergunta antes de comandos": "Asks before commands",
  "Edita, roda comandos e testes e instala pacotes sem perguntar.": "Edits, runs commands and tests, and installs packages without asking.",
  "Em projeto com git, cada pedido tem um ponto de volta para desfazer.": "In a git project, every request has a restore point to undo it.",
  "Continua pedindo: git push, abrir PR, publicar pacotes e editar arquivo fora da pasta do projeto. Ataques do ZAP só pelo botão, com confirmação.":
    "Still asks for: git push, opening a PR, publishing packages and editing files outside the project folder. ZAP attacks only from the button, with confirmation.",
  "Edita arquivos sozinho e pergunta antes de rodar cada comando.": "Edits files on its own and asks before running each command.",
  "No Codex vale o jeito dele: edita dentro da pasta sem perguntar.": "Codex works its own way: it edits inside the folder without asking.",
  "Conferir sozinho depois de mudar": "Check on its own after changing",
  "Quando o {name} termina uma mudança, antes de te responder.": "When {name} finishes a change, before answering you.",
  "SonarQube no que mudou": "SonarQube on what changed",
  "Bugs, código frágil e falhas novas voltam para quem fez corrigir.": "New bugs, fragile code and flaws go back to whoever made them to fix.",
  "ZAP, conferência rápida": "ZAP, quick check",
  "Sem ataques. Só quando o app está rodando neste computador.": "No attacks. Only when the app is running on this computer.",
  "O Codex ainda não recebe estas conferências: elas valem com o Claude.": "Codex doesn't get these checks yet: they work with Claude.",
  "No máximo 2 voltas de correção por pedido. Depois disso ele conta o que sobrou. O resultado também aparece na aba Segurança.":
    "At most 2 rounds of fixes per request. After that it tells you what's left. The result also shows up in the Security tab.",

  // Instruções de quem conversa com você
  "rode conferir_codigo (SonarQube)": "run conferir_codigo (SonarQube)",
  "rode conferir_app (ZAP, sem ataques), com o endereço do app se ele estiver rodando": "run conferir_app (ZAP, no attacks), with the app's address if it's running",
  "- Depois de mudar o código e antes de responder: {steps}. Se aparecer algo novo por causa da mudança, peça a correção a quem fez (ou corrija) e confira de novo. No máximo 2 voltas; depois conte à pessoa o que sobrou.":
    "- After changing the code and before answering: {steps}. If something new shows up because of the change, ask whoever made it to fix it (or fix it) and check again. At most 2 rounds; then tell the person what's left.",
  " e ": " and ",
  "Você conversa direto com a pessoa e coordena o time. Divida o trabalho e chame quem combina com cada parte. Faça você mesmo só o que ninguém do time cobre ou o que é pequeno demais para valer uma chamada (uma linha, um nome).":
    "You talk directly with the person and coordinate the team. Split the work and call whoever fits each part. Do yourself only what nobody on the team covers or what's too small to be worth a call (one line, a name).",
  "O time, e quando chamar cada um:": "The team, and when to call each one:",
  "- Pergunta ou explicação: responda direto, lendo o projeto. Não chame ninguém.": "- Question or explanation: answer directly, reading the project. Don't call anyone.",
  "- Mudança: chame quem combina, com o que fazer, onde e como verificar. O “quando chamar” de cada um vale sempre, mesmo quando você mesmo faz a mudança: quem deve ser chamado no fim de cada mudança é chamado no fim, por menor que ela seja.":
    "- Change: call whoever fits, with what to do, where and how to verify. Each one's “when to call” always applies, even when you make the change yourself: whoever should be called at the end of each change is called at the end, however small it is.",
  "- Confira o que cada um devolveu antes de seguir. Se alguém apontar um problema, mande para quem fez corrigir.":
    "- Check what each one returned before moving on. If someone points out a problem, send it to whoever made it to fix.",
  "No fim, diga o que mudou, quem fez o quê, como verificou e o que não conseguiu verificar. Não invente o que não fez.":
    "At the end, say what changed, who did what, how you verified it and what you couldn't verify. Don't make up what you didn't do.",
  "Conferiu o código no SonarQube": "Checked the code in SonarQube",
  "Conferiu o app no ZAP, sem ataques": "Checked the app with ZAP, no attacks",

  // Segurança › Como funciona
  "conferido sozinho depois da mudança": "checked on its own after the change",
  Precisa: "Needs",
  Acha: "Finds",
  "Não acha": "Doesn't find",
  "Você pede": "You ask",
  "Claude muda": "Claude changes",
  "SonarQube + ZAP rápida": "SonarQube + quick ZAP",
  "Você pede, o Claude muda, o SonarQube e o ZAP conferem, o Revisor confere e vem a resposta. Se a conferência achar algo novo, quem fez corrige, até 2 voltas.":
    "You ask, Claude changes, SonarQube and ZAP check, the Reviewer checks and the answer comes. If the check finds something new, whoever made it fixes it, up to 2 rounds.",
  "achou algo novo: quem fez corrige (até 2 voltas)": "found something new: whoever made it fixes it (up to 2 rounds)",
  "Só quando “Conferir sozinho depois de mudar” está ligado no Time do projeto. Sem isso, nada roda sozinho: você clica em Conferir na aba Segurança da sessão.":
    "Only when “Check on its own after changing” is on in the project's Team. Otherwise nothing runs on its own: you click Check in the session's Security tab.",
  "Conectar o SonarQube e baixar o ZAP": "Connect SonarQube and download ZAP",
  "aqui, em Ferramentas (uma vez só)": "here, under Tools (just once)",
  "Endereço do app, login de teste, “Nunca atacar”": "App address, test login, “Never attack”",
  "aqui, em Por projeto": "here, under By project",
  "Conferir agora e ver os achados": "Check now and see the findings",
  "na sessão › aba Segurança": "in the session › Security tab",
  "na janela do projeto › Time": "in the project window › Team",
  "Gravar, reenviar e fuzz": "Record, resend and fuzz",
  "na sessão › aba Tráfego": "in the session › Traffic tab",
  "Como funciona": "How it works",
  "o que cada um faz e quando roda": "what each one does and when it runs",
  "Três jeitos de achar falhas, que se completam. Tudo roda neste computador.": "Three ways to find flaws that complement each other. Everything runs on this computer.",
  "lê o código, sem rodar o app": "reads the code, without running the app",
  "Um servidor SonarQube neste computador (o Malha sobe um no Docker) ou o da sua empresa.": "A SonarQube server on this computer (Malha starts one in Docker) or your company's.",
  "Bugs, código frágil, senhas esquecidas no código e pontos de segurança para revisar.": "Bugs, fragile code, passwords left in the code and security spots to review.",
  "O que só aparece com o app rodando: cabeçalhos, cookies, login, regras de negócio.": "What only shows up with the app running: headers, cookies, login, business rules.",
  "ataca o app rodando, como um invasor": "attacks the running app, like an intruder",
  "O Docker e o app rodando neste computador (localhost). O Malha cria o container a cada conferência e apaga no fim.":
    "Docker and the app running on this computer (localhost). Malha creates the container for each check and deletes it at the end.",
  "Cabeçalhos e cookies inseguros, dados vazando, injeção de SQL e XSS (na varredura ativa, que sempre pede confirmação).":
    "Insecure headers and cookies, leaking data, SQL injection and XSS (in the active scan, which always asks for confirmation).",
  "Bibliotecas com falhas conhecidas e erros de regra de negócio, como ver o pedido de outra pessoa.": "Libraries with known flaws and business-rule bugs, like seeing someone else's order.",
  "você navega e a IA sugere ataques": "you browse and the AI suggests attacks",
  "Usar o app pelo Navegador da sessão: o Malha grava cada pedido, com os segredos escondidos.": "Using the app through the session's Browser: Malha records each request, with secrets hidden.",
  "Falhas de regra de negócio e de permissão: trocar um id, tirar o token, repetir uma compra.": "Business-rule and permission flaws: swapping an id, removing the token, repeating a purchase.",
  "O que você não abriu: ele só testa os pedidos que passaram pelo Navegador.": "What you didn't open: it only tests requests that went through the Browser.",
  "Quando roda": "When it runs",
  "Onde fica cada coisa": "Where each thing lives",
};
export default en;
