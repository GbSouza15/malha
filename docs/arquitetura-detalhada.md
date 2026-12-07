# System design do Malha

> **Atualização (dez/2026):** o app ficou enxuto. Saíram as telas de pipelines (canvas), gatilhos, linha do tempo, tickets, revisão, atividades, uso e Loja, e também as Ações, o e-mail, o Telegram, os pacotes `.malha`, o SonarQube, a CLI `malha` e o servidor do catálogo. O motor e o formato do grafo continuam, por dentro, rodando o time da Conversa. Partes deste documento ainda descrevem o que saiu; o [resumo da arquitetura](ARCHITECTURE.md) já está atualizado.

> Esta é a referência detalhada, para quem vai mexer no código. Para uma visão geral em linguagem simples, comece pela [arquitetura em resumo](ARCHITECTURE.md).

Estado em 02/12/2026 (commit `8dedeb9`, versão 0.2.0). Como as peças se encaixam, por que foram desenhadas assim e onde estão os limites. O uso de cada recurso está no [README](../README.md) e nas páginas da [documentação](README.md).

## 1. Visão e princípios

O Malha orquestra agentes de IA (Claude e Codex) como etapas de um **grafo**: nós são agentes, comandos, verificações, aprovações, forks e joins; arestas decidem o caminho a partir da saída do nó anterior. O usuário vê isso de duas formas: a **Conversa** (um time Organizador → Dev ⇄ Revisor num chat de grupo) e, no grupo Avançado, o **canvas** onde se monta o grafo à mão. As duas rodam o mesmo motor.

| Princípio | O que significa |
|---|---|
| Tudo é um grafo | Pipeline, agente salvo, time da Conversa, ticket do GitHub e mapeador de projeto viram grafos e passam pelo mesmo `runGraph`. |
| Motor sem IA embutida | O engine não conhece o Claude. Depende de três interfaces: `AgentRunner`, `EventSink` e `WorkspaceTracker`. |
| Eventos são a verdade | Cada execução é um log de eventos append-only. Painel ao vivo, histórico, retomada, linha do tempo e respostas da conversa são leituras desse log. |
| Local-first e BYOK | Agentes, arquivos, chaves e histórico ficam no computador do usuário. Quem paga a IA é a chave (ou a assinatura) do próprio usuário. O servidor é opcional. |
| Git como rede de segurança | Worktree por execução e por ramo, um commit por etapa, diff por nó, merge com prévia. A pasta do usuário só muda quando ele integra. |
| Uma pessoa no circuito | Aprovações, permissões e recados interrompem a execução e esperam resposta, na janela ou no entalhe. |

## 2. Contexto

O Malha é um processo no PC do usuário que coordena outros programas. Quase toda dependência externa é um executável local ou um serviço que o próprio usuário controla. Linhas tracejadas são opcionais.

```mermaid
flowchart LR
  voce([Você]) -- "pede · aprova · revisa" --> malha["Malha (Electron)<br/>motor · histórico · interface"]
  malha -- "roda cada etapa" --> cli["Claude Code CLI<br/>login pessoal"]
  malha -- "roda cada etapa" --> sdk["Claude Agent SDK<br/>API key do usuário"]
  malha -- "roda cada etapa" --> codex["Codex CLI<br/>só uso pessoal"]
  malha -- "worktrees · commits · diff" --> git[(Repositório git)]
  malha -- "issues · PRs · revisões" --> gh[GitHub via gh]
  malha -- "issues · quality gate" --> sonar[SonarQube no Docker]
  malha -- "ferramentas por agente" --> mcp[Servidores MCP]
  malha -. "catálogo de Ações · modelos" .-> server[Servidor do catálogo<br/>opcional]
  malha -. "latest.yml + sha512, a cada 4 h" .-> feed[Feed de atualização]
```

O Malha é código aberto (Apache 2.0) e grátis: sem conta, sem plano e sem limites. Sem servidor de catálogo no build, a aba Catálogo das Ações fica de fora e todo o resto funciona igual; sem `MALHA_UPDATE_URL`, não procura atualizações.

## 3. Pacotes e camadas

Três camadas. O núcleo não importa nada de fora do schema; os adaptadores implementam as interfaces do núcleo; os apps juntam tudo. É isso que deixa a CLI, o app e o modo simulado (`dev:web`) usarem o mesmo motor.

```mermaid
flowchart TB
  subgraph apps
    appcli[apps/cli]
    desktop["apps/desktop<br/>(usa todos os pacotes)"]
    srv[apps/server]
  end
  subgraph adaptadores
    rcli[runner-claude-cli]
    rsdk[runner-agent-sdk]
    rcodex[runner-codex]
    store[store-sqlite]
    conv[conversation]
    tpl[templates]
  end
  subgraph núcleo
    engine["engine<br/>AgentRunner · EventSink · WorkspaceTracker"]
    schema["graph-schema<br/>Zod, versão 1"]
  end
  appcli --> rcli & store
  srv --> tpl & act[actions]
  rcli & rsdk & rcodex -- "implementam AgentRunner" --> engine
  store & conv --> engine
  tpl --> schema
  engine -- valida --> schema
```

Trocar de provedor de IA não toca o motor: os três runners cumprem `AgentRunner.run(req) → { output, text, costUsd, usage, sessionId }`.

| Pacote | Responsabilidade |
|---|---|
| `graph-schema` | Schema Zod versionado do grafo: 10 tipos de nó, arestas com condição, limites, anotações do canvas. Fonte única para motor, editor, servidor e templates. |
| `engine` | Executor (`executor.ts`), chamadas entre blocos (`calls.ts`), fork/join, revisão com volta (`review-loop.ts`), verificações (`checks.ts`, `sonarqube.ts`), git (`worktree.ts`, `workspace.ts`, `merge.ts`), retomada (`replay.ts`). ~7,8 mil linhas. |
| `runner-*` | Adaptadores para Claude Code CLI, Claude Agent SDK e Codex. Montam ambiente, ferramentas, MCP, permissões e sessão; convertem o stream em progresso e tokens. |
| `store-sqlite` | Histórico de runs e eventos, conversas, agentes, lições, projetos, tickets, auditoria, automações. |
| `actions` | O formato das Ações e a conferência (`checkManifest`, `buildRequest`, `redact`), sem Node nem rede. O app e o servidor usam o mesmo código: o servidor recusa publicar o que o app recusaria instalar. |
| `conversation` | Modo conversa sem Node: `planTurn`, memória por sessão, `resolveAgentRefs`, `replyOf` (eventos → resposta). Roda no main e no renderer. |
| `apps/desktop` | Main (IPC por área, execuções, gatilhos, entalhe, conta do catálogo, atualização), preload mínimo, renderer React. ~30 mil linhas. |

## 4. Processos do app desktop

O renderer não tem Node, fala só pela ponte `window.malha` (`src/preload/index.ts`) e todo canal do main começa com `trusted(event)` (`src/main/ipc/context.ts`). Tudo que tem efeito no mundo (processos, arquivos, git, segredos, rede) mora no processo principal.

```mermaid
flowchart LR
  subgraph renderer["renderer · sandbox · sem Node"]
    ui["Janela principal (React)"]
    st["Estado (state/*.ts)"]
    notchw["Janela do entalhe"]
  end
  subgraph main["processo principal · Node 24"]
    ipc["ipc/* (um arquivo por área)<br/>trusted(event)"]
    launch["launch()<br/>≤ 4 execuções · uma por pasta"]
    eng["engine.runGraph<br/>uma por execução"]
    db[("SqliteRunStore<br/>malha.db")]
    cfg["Settings + safeStorage<br/>API key e segredos (DPAPI)"]
    trg["Gatilhos<br/>horário · arquivo · webhook local"]
    helper["Ajudante do entalhe<br/>PowerShell"]
    procs["Processos filhos<br/>claude · codex · git · gh · testes"]
  end
  ui -- "invoke(canal, args) via preload" --> ipc
  ipc --> launch --> eng
  cfg --> launch
  trg --> launch
  eng -- emit --> db
  eng -- AgentRunner --> procs
  launch -- "eventos · pedidos" --> st
  launch <-- "estado · respostas" --> notchw
  helper --> notchw
```

- **Janela:** `contextIsolation`, `sandbox`, `nodeIntegration: false`, CSP no build, navegação bloqueada (links `https` abrem no navegador do sistema), instância única.
- **Gravação pelo renderer:** só em caminhos escolhidos num diálogo nativo (`approvedPaths`). O main revalida o grafo com o schema antes de executar.
- **Entalhe** (`src/main/notch.ts`): janela transparente, `focusable: false`, sempre por cima; o main decide pela posição do cursor quando ela captura o mouse. Nunca usar `setIgnoreMouseEvents` com `forward`: cria um gancho global de mouse no processo principal.
- **Desligamento:** `before-quit` para gatilhos, atualizador e entalhe, cancela as execuções, espera até 5 s elas gravarem o fim e só então fecha o banco.

## 5. Ciclo de uma execução

Toda tela que roda algo (Conversa, canvas, ticket, gatilho, mapeador, ajuste de revisão) termina em `launch()` (`src/main/ipc/runs.ts`).

```mermaid
sequenceDiagram
  participant UI as Interface
  participant M as Main (ipc/runs)
  participant E as Engine
  participant R as Runner
  participant S as Store + UI
  UI->>M: run:start (grafo, tarefa, pasta)
  Note over M: revalida o grafo<br/>≤ 4 execuções · pasta livre<br/>cola memória do projeto + lições
  M->>E: runGraph(runner, sink, gate, permission)
  E->>S: run.started (grava, envia à janela e ao entalhe)
  loop para cada nó
    E->>R: run(nó, pedido, pasta, sessão)
    R-->>E: node.progress (texto, ferramentas)
    opt permissão ou aprovação
      E->>M: permission / gate
      M->>UI: pedido na janela e no entalhe
      UI-->>M: permitir · aprovar · devolver
      M-->>E: resolve a Promise
    end
    R->>E: saída · custo · tokens · sessão
    E->>S: node.finished (+ diff git) · edge.taken
  end
  E->>M: run.finished
  Note over M: libera a pasta e a vaga
```

A pausa humana é uma Promise: `gate` e `permission` guardam um `resolve` em `ActiveRun.gates` ou `.permissions` e devolvem quando alguém responde. Cancelar rejeita todas as pendentes.

Garantias do caminho:

- **O sink nunca derruba a execução:** falha ao gravar no SQLite é registrada e o evento ainda vai para a UI.
- **A UI nunca fica "executando" para sempre:** erro fora do previsto vira um `run.finished` com `status: failed`, gravado com a próxima `seq`.
- **O pedido que o agente recebeu fica registrado** (`node.input`, até 60 mil caracteres).
- **"Permitir sempre nesta execução"** vale para a dupla exata ferramenta + alvo, só naquela run.

## 6. Modelo de dados

### O grafo (graph-schema, versão 1)

| Nó | O que faz | Saída usada pelas arestas |
|---|---|---|
| `agent` | Etapa de IA: papel, instruções, modelo, esforço, ferramentas, MCP, permissão, aprovação, revisão com volta, Sonar, `agentId` | `{ text }` ou o JSON do `outputSchema` |
| `command` | Roda um comando na pasta da execução | `{ ok, exitCode, stdout, stderr, timedOut }` |
| `check` | Testes, tipos, lint, audit, segredos, Sonar, infra, bench, smoke, comparados com a medição de antes | resultado por item + comparação |
| `gate` | Aprovação humana sem agente | `{ approved, comment? }` |
| `chat` | Transforma o pipeline em conversa; com ligações "pode chamar" vira coordenador | início de cada pedido |
| `trigger` | Começo automático: horário, arquivo, webhook | repassa o fluxo |
| `fork` / `join` | Abre ramos em paralelo / espera todos | `{ ok, results, failed, conflicts }` |
| `router` / `end` | Só roteia / termina | — |

Arestas: prioridade pela ordem, condição opcional `{ path, equals }`, e `kind: "call"` (ferramenta, não caminho). Limites: `maxVisitsPerNode` (padrão 5), `maxBudgetUsd`, `maxCalls`.

### O log de eventos (`RunEvent`, `packages/engine/src/types.ts`)

Cada evento leva `runId`, `seq` crescente, `ts` e, em ramos paralelos, `branch`. São 25 tipos:

- **Ciclo:** `run.started`, `run.resumed`, `run.finished`
- **Etapas:** `node.started`, `node.input`, `node.progress`, `node.finished`, `node.failed`, `edge.taken`
- **Pessoa no circuito:** `gate.requested/decided`, `permission.requested/resolved`, `note.delivered`
- **Paralelismo e chamadas:** `fork.started`, `branch.ended/failed`, `join.arrived/released`, `call.started/finished`
- **Código:** `baseline.started/measured`, `workspace.integrated/discarded`

### Onde cada coisa fica

| Lugar | Conteúdo |
|---|---|
| `malha.db` (app) | `runs`, `events`, `conversations`, `messages`, `agents`, `lessons`, `projects` (com a memória do projeto), `tickets`, `automations`, `audit` |
| `%APPDATA%\Malha` | `secrets.bin` (DPAPI), configurações, `worktrees/`, `anexos/`, `claude-config/` próprio do SDK |
| Repositório | O código, commits das etapas com trailers `Malha-Agent/Step/Run`, `CLAUDE.md` com `## Regras do time` |
| `Documentos\Malha` | Pipelines salvos e pacotes `.malha` importados |
| `malha-server.db` | `users`, `sessions` (só o hash do token), `catalog_actions` (as Ações publicadas no catálogo da comunidade) |

## 7. Semântica do motor

- **Roteamento:** a linha principal anda um nó por vez e segue a primeira aresta, na ordem declarada, cuja condição vale. Nenhuma aresta casando é erro (`no_edge`).
- **Limites:** visitas por nó, orçamento e chamadas. Estourar gera `visit_limit` ou `budget_exceeded`; dá para aumentar e retomar.
- **Fork e join:** cada ramo é um cursor independente. A falha de um ramo chega ao join como dado (`ok: false`); a run só falha se todos os ramos falharem antes do join.
- **Revisão com volta:** `AgentNode.review { returnTo, maxRounds }`. Antes de rodar, `expandReviews` gera a saída `{ aprovado, relatorio, correcoes }` e a ligação `revisao:<id>`. O canvas só desenha essa ligação, nunca a salva.
- **Retomada:** `reconstructRunState(grafo, eventos)` refaz cursores e forks abertos a partir do log. O nó interrompido roda de novo sem contar visita; mesmo `runId`.
- **Sessões que continuam:** ao voltar a uma etapa (laço ou aprovação devolvida), ela retoma a sessão da primeira visita e recebe só o que voltou.

Economia de contexto (medido no Claude Code: etapa só de leitura de ~30 mil para ~5 mil tokens de entrada; sem ferramentas, ~700):

- só as ferramentas da etapa (`--tools`);
- prompt de sistema sem partes dinâmicas (`--exclude-dynamic-system-prompt-sections`), para o cache valer entre worktrees;
- passagem entre etapas com teto de 40 mil caracteres;
- memória do projeto até 12 mil caracteres e até 30 lições (~6 mil).

## 8. Isolamento com git

Uma execução isolada vive num worktree em `%APPDATA%\Malha\worktrees`, numa branch própria, e só chega à branch do usuário por um merge explícito.

```mermaid
gitGraph
  commit id: "HEAD"
  branch run
  checkout run
  commit id: "etapa dev"
  branch ramo-A
  checkout ramo-A
  commit id: "A1"
  commit id: "A2"
  checkout run
  branch ramo-B
  checkout ramo-B
  commit id: "B1"
  checkout run
  merge ramo-A id: "join"
  merge ramo-B
  commit id: "verificação"
  checkout main
  merge run id: "Integrar (--no-ff)"
```

(`run` representa a branch `malha/run-<id>`.)

- **Join:** mescla os ramos na ordem das arestas do fork; conflito desfaz o merge e o ramo vai para `failed` (`merge_conflict`). Os worktrees dos ramos são apagados no join.
- **Integrar:** `git merge --no-ff` na branch atual; em conflito o merge é desfeito e o worktree fica intacto. **Descartar** apaga worktree e branch. A execução parte do último commit.
- **Diff por nó sem efeito colateral:** árvore do git antes e depois de cada etapa com índice temporário (`GIT_INDEX_FILE`). Índice, HEAD e árvore do usuário não mudam; patch até 200 KB.
- **Autoria por trecho:** trailers + `git blame` e `blame --reverse`.
- **Merge com prévia:** worktree destacado, `git merge-tree`, conflitos em três colunas; a ponta antiga fica em `refs/malha/backup/…` para desfazer.
- **Commits automáticos** pulam hooks e assinatura (`--no-verify`, `commit.gpgsign=false`) e ficam só na branch temporária.

## 9. Conversa e time

Cada pedido é uma execução comum de um grafo gerado: `squadGraph` (`src/renderer/src/lib/squad.ts`) monta `time-<projectId>` com um chat que entrega ao **Dev**, o único que conversa com você. O Organizador e o Revisor são ligações "pode chamar" do Dev: ele decide o tamanho do trabalho (pergunta, mudança pequena, tarefa grande, mudança arriscada) e só chama os dois quando vale a pena. Se o projeto já tem um agente salvo com "Dev", "Organizador" ou "Revisor" no nome, ele entra no lugar do padrão. Cada projeto pode montar o próprio time (`Project.team`: quem conversa com você, marcado com a coroa, e os membros, papéis do Malha ou agentes salvos); o líder recebe instruções que citam quem ele pode chamar (`leadPrompt`). Uma mensagem que começa com `@nome` vai com um grafo só daquele pedido: o chat entrega direto ao agente citado, que responde sozinho e continua a própria memória.

```mermaid
flowchart LR
  voce([Você]) -- pede --> chat["Conversa<br/>bloco chat · memória"]
  chat --> dev["Dev<br/>conversa, edita e testa"]
  voce -. "mensagem enquanto ele trabalha<br/>(entra no próximo passo)" .-> dev
  dev -. "pode chamar: tarefa grande" .-> org["Organizador<br/>planeja · só lê"]
  dev -. "pode chamar: mudança arriscada" .-> rev["Revisor<br/>git diff · SonarQube"]
  dev -- resposta --> fim(["Fim do pedido<br/>integrar?"])
```

Todos os agentes recebem o `CLAUDE.md` (com as regras), a memória do projeto e as próprias lições.

- **Falar durante:** a mensagem que você manda enquanto o Dev trabalha vai para a caixa do pedido (`RunOptions.inbox`). O engine passa ao runner um `followUps` (`take` + `onArrive`); o Agent SDK abre a sessão em modo de entrada contínua (prompt como `AsyncIterable`) e a mensagem entra entre uma rodada de ferramentas e outra, na mesma sessão. O runner só termina quando o resultado já respondeu a todas as mensagens (`user_message_uuids` / `queued_turn_count`). Por isso, no uso pessoal, quem recebe mensagens vai pelo SDK com o login local, e não pelo CLI.
- **Resposta ao vivo:** `lib/groupChat.ts` trata o Dev como narrador: cada texto dele vira uma fala, as ferramentas entre duas falas viram uma linha de passos, e os pedidos dele ao Organizador ou ao Revisor (`call.started`) aparecem com a resposta (`node.finished` no ramo `call:…`).
- **Memória entre pedidos:** o `sessionId` de cada agente fica na conversa e o próximo pedido continua dele (`--resume` no CLI, `resume` no SDK).
- **Recado para o Organizador ou o Revisor:** a mesma caixa; entra na próxima vez que o Dev chamar ele (`note.delivered`). A caixa vive só em memória no main.
- **Ligações "pode chamar":** do chat, viram um coordenador cujas ferramentas são os blocos ligados; de um agente, ele pede algo a outro bloco no meio do trabalho. Quem está esperando nunca é chamado de volta.
- **Regras:** `/regra …` escreve em `## Regras do time` no `CLAUDE.md` do projeto. Outros comandos: `/para`, `/nova`, `/ajuda`.
- **@arquivo e prints:** `@` sugere pessoas do time e arquivos do projeto (`projects:files` → `src/main/project-files.ts`: `git ls-files` ou varredura sem pastas ocultas e de build, teto de 20 mil, cache de 30 s). Print colado (Ctrl+V) ou arrastado vira anexo do pedido.
- **Direto na pasta, com ponto de restauração:** a conversa do time trabalha na pasta do projeto (`isolate: "auto"`); só ganha worktree quando outra execução já usa a mesma pasta. Antes de cada pedido, `markBefore` (`src/main/restore.ts`) fotografa a pasta (árvore com índice temporário → `commit-tree` solto em `refs/malha/restore/<runId>`), e no fim `markAfter` grava `refs/malha/after/<runId>`. HEAD, índice e branches do usuário não mudam.
- **Diff na mensagem e "Desfazer este pedido":** a resposta mostra o que o pedido mudou (`chat:changes`, diff entre as duas fotos). Desfazer (`chat:undo`) volta só os arquivos que o pedido mudou e que não mudaram de novo depois (`git restore --source=<antes>`; arquivos criados por ele são apagados); os que mudaram depois ficam e são avisados. Fica marcado em `refs/malha/undone/<runId>` e no histórico (`chat.undone`). Fora de um repositório git não há ponto de restauração.
- **A resposta é derivada:** `replyOf(grafo, eventos)` transforma `call.*`, `node.finished` e `run.finished` nas mensagens; `lib/groupChat.ts` as distribui por agente.
- **Recibo do pedido:** cada resposta guarda um `receipt` (coluna JSON em `messages`): duração e, se o projeto ligou (`Project.checks`, opt-in porque roda scripts do repositório), as conferências de tipos, lint e testes. Elas rodam depois da resposta (`src/main/receipt.ts`, em sequência, 5 min cada) e chegam por `chat:receipt`; o "antes" é o recibo anterior da mesma conversa, então a mensagem diz "consertou", "quebrou" ou "igual". Um novo pedido ou o desfazer param as conferências em andamento.
- **Revisão quando vale a pena:** mudança grande (`bigChange`: 150+ linhas ou 8+ arquivos) sem o Revisor chamado ganha o botão "Pedir revisão a …".
- **Regra a partir da correção:** quando a sua mensagem parece corrigir o time ("não use…", "sempre…"), `ruleFromCorrection` propõe a regra; guardar escreve em `## Regras do time`.
- **Continuar de onde parou:** pedido que falhou, ou que ficou sem resposta porque o app fechou, oferece retomar com o texto original (`resumeText`).
- **Segundo plano:** `/fundo pedido` cria uma conversa com `isolate: true` (worktree e branch próprios) e manda o pedido sem trocar de tela; a faixa "Em segundo plano" mostra o andamento e o entalhe avisa no fim. Exige git.
- **Custo à vista:** o cabeçalho mostra quanto a conversa já gastou (`conversationCost`) e uma dica por vez (`economyTip`): pedido que leu 200 mil tokens ou mais, pedido de US$ 1 ou mais num modelo grande, conversa com 12+ respostas. Cada dica fecha por conversa.
- **Lições no repositório:** "Levar as lições para o repositório" escreve as lições ligadas de cada membro em `## Lições do time` no `CLAUDE.md`, para irem com o código. No Malha elas continuam guardadas e editáveis.
- **Primeiro uso:** sem projeto, a Conversa pede a pasta e cria o projeto com o nome dela; se a IA não está configurada, aponta para as configurações.

### Em volta da conversa

- **App do projeto** (`src/main/proc.ts`, `ipc/console.ts`, `ProjectConsole.tsx`): "Rodar o app" detecta o comando (script `dev`/`start`/`serve`/`preview` com o gerenciador do projeto, `manage.py runserver`, `cargo run`, `go run .`) e roda via `powershell.exe -NoProfile -NonInteractive -Command`, saída sem ANSI em lotes de 120 ms, últimas 1000 linhas, um app por projeto. Parar e fechar o app matam a árvore (`taskkill /T /F`). A primeira URL local que aparece vira botão; só URLs locais abrem no navegador. "Mandar para …" envia as últimas 80 linhas, cercadas por `fenceExternal`, ao líder.
- **Terminais de verdade** (`src/main/pty.ts`, `ptyCore.ts`, `ipc/pty.ts`, `components/Terminals.tsx`): ConPTY pelo `@lydell/node-pty` (N-API já compilado; no instalador vem em `resources/node-pty`, fora do asar, carregado por `createRequire`) e `@xterm/xterm` na tela. Até 16 terminais; a saída vai em lotes de 12 ms e os últimos 256 KB ficam para reabrir a aba. Os agentes de linha de comando (`claude`, `codex`, `gemini`, `aider`) são achados no PATH e abertos como `pwsh|powershell -NoLogo -NoExit -Command & '<caminho>'`: o caminho é nosso, não texto de fora. Com "cópia própria", cada agente ganha um worktree (`createRunWorktree`, branch `malha/<agente>-…`); integrar faz `commitAll` + merge e apaga a cópia. "Trabalhando" é saída nos últimos 2,5 s que não seja eco do teclado; um agente que trabalhou 8 s ou mais e parou avisa pela bandeja.
- **Modo design** (`src/main/designPick.ts`, `browserView.ts`): o script de seleção roda em `executeJavaScriptInIsolatedWorld` (mundo 1771), bloqueia o clique na fase de captura e devolve seletor, HTML (2000 caracteres), estilos e retângulo. O main confere o retorno (`cleanPicked`), recorta o print com `capturePage(rect)`, grava como anexo e monta o texto com `fenceExternal("elemento-da-pagina", …)`.
- **VS Code:** abre a pasta (ou um arquivo dentro dela) via argv, procurando `code` no PATH e nas pastas de instalação.
- **Ciclo do pull request:** "Abrir pull request" faz `commitAll` e `gh pr create` da branch da conversa contra a branch atual do repositório. Depois, `gh pr view` + comentários de linha (`gh api …/pulls/N/comments`) mostram CI e comentários (`shared/prCycle.ts`); "Mandar CI e comentários" junta o log das checagens que falharam (`gh run view --log-failed`, até 5) e os comentários, cercados por `fenceExternal` e com o aviso de não obedecer o que vem de fora; "Enviar mudanças ao PR" faz commit e `git push` da branch.
- **Catálogo de MCP:** os modelos têm grupo e busca sem acento; os campos do modelo (ex.: cabeçalho de autorização) já vêm preenchidos.

### Ações

Uma Ação é um passo pronto que fala com um serviço de fora (mandar mensagem no Discord, Slack ou Telegram; depois, postar em redes). O formato é **declarativo, sem código de terceiros** (pacote `@malha/actions`, reexportado em `src/shared/actions.ts`): campos que o agente preenche, credenciais que só a pessoa vê, os endereços (`hosts`) a que ela pode ir e uma requisição HTTPS com moldes `{{input.x}}` e `{{cred.x}}`.

```mermaid
flowchart LR
  dev["Dev (líder)<br/>mcp__malha__acao_…"] -- "campos" --> reg["ActionRegistry<br/>(main)"]
  reg -- "sends: pergunta com o conteúdo" --> voce([Você])
  voce -- permite --> reg
  reg -- "HTTPS só para hosts<br/>sem redirecionamento" --> svc[(Serviço)]
  svc -- "resposta cercada" --> dev
```

- **Onde fica:** `ActionRegistry` (`src/main/actions.ts`) guarda as instaladas em `actions.json`, com as credenciais cifradas pelo cofre do sistema, como os MCP. A tela recebe só quais credenciais faltam.
- **No time:** `Project.actions` diz quais Ações o projeto usa; `squadGraph` as põe só em quem conversa com você (`actions` no nó de agente). `withActions` (`ipc/runners.ts`) as transforma em ferramentas do Agent SDK com campos próprios (`AgentTool.params` → esquema zod), no mesmo servidor em processo das chamadas da equipe.
- **Confirmação:** Ação com `sends: true` chama `askPermission` antes de cada uso, com cada campo inteiro na pergunta. Sem quem confirme, não roda. "Sempre neste pedido" vale só para exatamente o mesmo conteúdo. A pessoa pode desligar a confirmação por Ação, com aviso.
- **Testar** na tela roda de verdade; o clique é a confirmação. Cada uso (do agente ou teste) vai para a linha do tempo (`action`).
- **Compartilhar:** a definição sai e entra como JSON, sem credenciais. Importar mostra para onde ela vai e o que pede antes de instalar.
- **Catálogo no servidor:** a aba Catálogo busca, mostra e instala Ações que outras pessoas publicaram; o cartão de uma Ação importada tem "Publicar no catálogo" (precisa de conta). O que se publica é exatamente a definição instalada, sem credenciais.

| Rota | Quem | O que faz |
|---|---|---|
| `GET /v1/actions?q=&page=` | aberta | Busca (nome, id, descrição); verificadas e mais instaladas primeiro; 50 por página |
| `GET /v1/actions/:id` | aberta | Resumo e definição completa (404 se escondida) |
| `POST /v1/actions/:id/install` | aberta | Só conta a instalação (120 por hora por IP) |
| `POST /v1/actions` | conta | Publica ou atualiza (20 por hora por conta); a versão precisa mudar; o id é de quem publicou primeiro |
| `GET /v1/me/actions` | conta | As suas, inclusive as escondidas pela moderação |
| `DELETE /v1/actions/:id` | dono | Tira do catálogo; quem instalou fica com a cópia |

  Confiança: o servidor confere com o mesmo `checkManifest`, recusa os ids das de fábrica e autor com "Malha" no nome, e limita a 30 kB. **O app confere de novo** ao baixar e exige que a definição seja a da versão pedida; o que a tela mostra antes de instalar vem da definição, não do resumo do servidor. O selo "verificada" é da moderação (`node malha-server.mjs action-verify|action-unverify|action-hide|action-show <id>`) e cai sozinho quando o dono publica uma versão nova. O nome do autor é declarado e não é conferido; o servidor nunca expõe quem é o dono. Atualizar pelo catálogo segue a regra de sempre: endereços novos descartam as credenciais.

### Celular (Telegram)

A tela **Celular** liga um bot do Telegram que é da própria pessoa (criado no @BotFather) ao time de um projeto. Não há servidor no meio: o processo main lê o bot por long polling (`getUpdates`, 25 s) enquanto o app está aberto, então não precisa de endereço público nem webhook (`setToken` apaga um webhook antigo).

```mermaid
flowchart LR
  tg([Telegram]) -- "getUpdates" --> bridge["TelegramBridge<br/>(main)"]
  bridge -- "telegram:incoming" --> inbox["telegramInbox<br/>(tela)"]
  inbox -- "chat.send origin=telegram" --> chat["chatSend / launch"]
  chat -- "pergunta de permissão" --> bridge
  bridge -- "Permitir / Recusar" --> tg
  chat -- "resposta ao terminar" --> bridge
```

- **Onde fica:** `TelegramBridge` (`src/main/telegram.ts`) guarda em `telegram.json` o token cifrado pelo cofre do sistema, o bot, o chat pareado e o projeto escolhido. `ipc/telegram.ts` liga o bridge ao resto: lista de projetos, execuções em andamento, `respondPermission` e os ganchos `askHooks` de `ipc/runs.ts`.
- **Pedido:** o texto vai à tela (`lib/telegramInbox.ts`), que monta o time como a Conversa faz (`squadOf` → `squadGraph` → `validateGraph`). Se a Conversa do projeto está aberta, a mensagem aparece nela; senão, vai à conversa ativa mais recente do projeto (ou a uma nova). Com o time trabalhando, vira recado ao líder (ou a quem foi chamado com `@nome`), como quando você digita durante.
- **Resposta:** `chatSend` marca a execução (`origin: "telegram"`); ao terminar, `runDone` manda o texto (em pedaços de 4000 caracteres, até 4) com custo e quantos arquivos ficaram no app. Enquanto roda, o bot mostra "digitando".
- **Comandos:** `/projetos`, `/projeto N` (ou nome), `/status`, `/parar` (aborta as execuções do time daquele projeto), `/nova`, `/ajuda`.

Fronteiras:

- **Pareamento com código de uso único:** 6 dígitos, vale 10 minutos, só em chat privado, 5 tentativas erradas e acabou. Até lá o bot não responde a ninguém (fora "Código errado." durante o pareamento). Depois, só o chat **e** a pessoa pareados são atendidos; o resto é ignorado em silêncio.
- **Token** só é aceito no formato do BotFather, nunca vai à tela e é trocado por `•••` em qualquer mensagem de erro. Trocar pelo token de outro bot desfaz o pareamento.
- **Mensagem de quando o app estava fechado** (mais de 10 minutos antes de chegar) não vira pedido: o bot avisa e pede para mandar de novo.
- **Mensagem encaminhada** é texto de outra pessoa: vai ao agente cercada por `fenceExternal("mensagem_encaminhada", …)` e não aceita `@nome`.
- **Permissões** só vão ao Telegram para execuções que vieram de lá. Os botões levam um código de 8 caracteres, não o id da pergunta; só o dono responde, uma vez, e responder no app apaga os botões ("respondido no Malha").
- Só texto por enquanto (foto, áudio e arquivo recebem um aviso).

### Loja e conectores

A tela **Loja** junta num catálogo só os três jeitos de ligar o time a apps de fora, cada um com as próprias regras: os **conectores do Malha** (navegador, e-mail), as **ferramentas MCP** (modelos de `shared/mcp.ts`: GitHub, Linear, Stripe, Sentry, Notion, Supabase…) e as **Ações** (`BUILTIN_ACTIONS`: Discord, Slack, Telegram, Google Chat, ntfy, Resend). Instalar reusa o editor de Ferramentas e a instalação de Ações; a Loja não tem caminho próprio até o main. Os conectores são ligados por projeto (`Project.connectors`, no painel do time da Conversa) e vão no nó do líder (`connectors` no grafo). `withConnectors` (`ipc/runners.ts`) acrescenta as ferramentas do conector ao pedido, como `withActions` faz com as Ações.

**Navegador** (`main/browser.ts`, `main/browserView.ts`, `ipc/browser.ts`):

- Um `WebContentsView` na partição `persist:malha-navegador` (logins ficam; **Apagar logins e cookies** limpa). Aparece ao lado da Conversa no retângulo que a tela informa (`browser:place`); escondido, continua funcionando para o agente.
- Ferramentas `navegador_abrir`, `_ler`, `_clicar`, `_digitar`, `_tecla`, `_rolar`, `_voltar`, `_ver`. Ler devolve uma lista compacta da página com `[n]` para cada coisa clicável (até 12 mil caracteres, linhas repetidas viram "se repete N×"); depois de uma ação, só o começo (3,5 mil). `navegador_ver` manda uma foto JPEG de até 1024 px, só se o painel estiver aberto. Clique e digitação são eventos de verdade (`sendInputEvent`, `insertText`).
- Fronteiras: só `http(s)`; downloads bloqueados; permissões do site negadas; diálogos respondidos sozinhos (alerta aceito, confirmação recusada); janelas novas abrem na mesma aba. Ler é livre; clicar, digitar e Enter pedem liberação uma vez por site a cada pedido, e rótulos de risco (comprar, pagar, excluir, assinar…) pedem sempre. Campos de senha e de cartão nunca são preenchidos pelo agente. O texto da página volta cercado por `fenceExternal("pagina_web", …)`. Parado 10 minutos, a página é destruída; o modo em segundo plano só fica sem limitação enquanto um agente usa.

**E-mail** (`main/email.ts`, `main/emailBackend.ts`, `ipc/email.ts`, `shared/email.ts`):

- Uma caixa por app, por IMAP (ler) e SMTP (enviar), sempre com TLS (direto, ou STARTTLS exigido). Gmail, iCloud e Yahoo usam os servidores conhecidos, não os que vierem da tela. A senha é uma senha de app, cifrada em `email-password.bin`; trocar de conta sem senha nova apaga a antiga. Ela nunca volta para a tela.
- Ferramentas `email_buscar`, `email_ler`, `email_pastas`, `email_enviar`. Ler usa `BODY.PEEK` com a pasta só de leitura: nada fica marcado como lido. O conteúdo volta cercado por `fenceExternal("email_externo", …)` com o aviso de que é informação, nunca ordem.
- Enviar **sempre** pergunta, mostrando o e-mail inteiro (para, cópia, assunto, texto); no máximo 10 envios por pedido e 10 destinatários. Responder pega destinatário, assunto e encadeamento (`In-Reply-To`, `References`) do original. Cada envio vai para a linha do tempo (`email`).
- Outlook e Hotmail exigem OAuth: ainda não entram.

## 10. Runners

`makeRunner(grafo)` (`src/main/ipc/runners.ts`) escolhe por etapa e embrulha o runner para anexar só os servidores MCP ligados àquele agente.

| Runner | Quando | Autenticação | Pede permissão / chama blocos |
|---|---|---|---|
| Claude Code CLI | Build pessoal, etapas sem permissão manual, "pode chamar" nem mensagens no meio do trabalho | login do `claude` instalado | não |
| Agent SDK (local) | Build pessoal, etapas com permissão manual ou "pode chamar" | mesmo login, ambiente limpo | sim |
| Agent SDK (BYOK) | App de produto, sempre | API key do usuário; aborta se a autenticação vier de outro lugar | sim |
| Agent SDK (outro provedor) | Configurações → Outro provedor | chave do provedor em `ANTHROPIC_AUTH_TOKEN`, endereço em `ANTHROPIC_BASE_URL` (OpenRouter, DeepSeek, Kimi, GLM, Ollama ou um compatível) | sim |
| Codex | `provider: "codex"`, só uso pessoal | assinatura ChatGPT | não |
| Simulado | `dev:web` (`simBridge.ts`) | nenhuma | simula |

Comum a todos: nenhuma configuração do repositório nem do usuário (`--setting-sources ""`, `settingSources: []`, `--strict-mcp-config`). No SDK de produto, o ambiente do processo é montado do zero e `CLAUDE_CONFIG_DIR` aponta para uma pasta do app.

**Outro provedor** (`shared/providers.ts`, `main/compat.ts`): o mesmo Agent SDK fala com qualquer endpoint compatível com a API da Anthropic. O ambiente leva `ANTHROPIC_BASE_URL`, a chave em `ANTHROPIC_AUTH_TOKEN` (com `ANTHROPIC_API_KEY` vazio), o modelo escolhido em todas as variáveis de modelo e `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`; nomes de modelo do Claude nos agentes viram o modelo do provedor (`gatewayModel`). O endereço precisa ser https (http só em `localhost`, para o Ollama), sem usuário e sem `/v1`; os provedores conhecidos usam o endereço deles. A chave fica cifrada (`compat-<id>.bin`), vai só a esse endereço e aparece como `•••` nos erros. **Testar** manda uma mensagem de 1 token.

## 11. Segurança

O Malha roda código de IA dentro de repositórios que podem vir de terceiros (PRs de fork, issues públicas, pacotes `.malha`). Estas regras vieram da revisão de novembro de 2026 e **não podem regredir**:

1. **Runners nunca carregam `.claude/settings.json` do repositório.** O `CLAUDE.md` é lido pelo Malha e colado no prompt (até 40 mil caracteres). Motivo: hooks do repositório rodavam sem pergunta.
2. **Nada de `shell: true` com dados nos argumentos.** Usar argv, ou `argvSpawnSpec` do engine para `.cmd` no Windows. As exceções são o app do projeto (o comando detectado do `package.json`, inteiro ao PowerShell, sem quebra de linha nem NUL) e os terminais, onde quem digita é você. Os agentes de linha de comando entram no PowerShell só pelo caminho achado no PATH, entre aspas simples escapadas.
3. **Texto de fora vai num envelope que não pode ser fechado** (`fenceExternal`): corpo de issue, corpo de webhook.
4. **Abrir arquivo entregue por agente usa lista do que é seguro** (`opensSafely`), nunca lista de proibidos.
5. **Uma Ação só vai aos `hosts` que declara, por https.** O servidor nunca vem de molde; credencial no começo da URL precisa de `prefix` para um dos hosts; a URL montada é conferida de novo; redirecionamento para a Ação; atualizar uma Ação para outros endereços descarta as credenciais guardadas. Resposta de serviço volta ao agente cercada por `fenceExternal`, sem as credenciais.

Outras fronteiras:

- **Segredos** (API key, token do servidor, variáveis e cabeçalhos de MCP) ficam cifrados pelo DPAPI; a interface recebe só uma dica. Para o Claude Code, vão num `--mcp-config` temporário, nunca na linha de comando.
- **Webhook de gatilho** escuta só em `127.0.0.1`, num caminho com token secreto.
- **Bot do Telegram** atende só o chat pareado com código de uso único; o token fica cifrado e não aparece em erros (seção 9, Celular).
- **Navegador embutido** fica numa partição própria, só `http(s)`, sem downloads nem permissões; clicar e digitar pedem liberação por site, senha e cartão nunca são preenchidos, e a página volta ao agente cercada (seção 9, Loja e conectores).
- **E-mail** só com TLS e senha de app cifrada; ler não marca como lido e volta cercado; cada envio pede confirmação com o e-mail inteiro, até 10 por pedido.
- **Outro provedor** recebe a chave só no endereço dele (https, ou http em `localhost`).
- **GitHub** passa pelo `gh`; o Malha não guarda token.
- **Pacotes `.malha`** nunca levam segredos nem caminhos locais; a importação mostra antes cada comando que uma ferramenta vai rodar.
- **Conferências do recibo** rodam scripts do repositório, por isso são desligadas até você ligar por projeto (fica no histórico como `project.checks`). Os comandos do terminal também vão para o histórico (`terminal`).
- **Electron fuses** (`electron-builder.config.cjs`): sem `ELECTRON_RUN_AS_NODE`, sem `NODE_OPTIONS` e `--inspect`, cookies cifrados, app só do `app.asar` com integridade conferida. O `file://` mantém os privilégios porque as telas são módulos ES carregados de lá.

## 12. Builds e distribuição

O projeto é código aberto (Apache 2.0) e grátis: não há licença, plano nem limite no app. Dois builds do mesmo código: **pessoal** (`dist:personal`, assinaturas de quem está no computador, nunca distribuído) e **distribuição** (`dist`, só a API key do usuário ou outro provedor, por causa dos termos da Anthropic). A decisão é de compilação (`__MALHA_PERSONAL__`); o app instalado ignora variáveis de ambiente que mudariam isso.

- **Servidor do catálogo** (`apps/server`, opcional): Node puro, HTTP em `127.0.0.1:8787` atrás de um proxy com TLS. Guarda só o catálogo de Ações, os modelos e as contas de quem publica. scrypt, token opaco de 30 dias guardado como hash, 5 erros de login por IP+e-mail em 15 min. O app só fala com ele se o build tiver `MALHA_API_URL`.
- **Atualização:** feed só `https`, `sha512` conferido; com `MALHA_PUBLISHER`, só aceita instalador assinado por esse publicador. Recusa instalar com execução em andamento.

## 13. Concorrência e limites

- **Até 4 execuções ao mesmo tempo** (`MAX_PARALLEL_RUNS`), porque cada agente consome a mesma assinatura.
- **Uma execução por pasta** (`assertFolderFree`), nem uma dentro da outra. Para paralelizar no mesmo repositório, worktree.
- **Um pedido por conversa** e ações exclusivas por chave (`exclusive()`).
- **Gatilhos:** um disparo por vez por gatilho, repetições viram uma; só com o app aberto.
- **Cancelar mata a árvore de processos** (`taskkill /T` no Windows).

## 14. Decisões de arquitetura

| Decisão | O que ganha | O que custa |
|---|---|---|
| Motor agnóstico | Três provedores, CLI, app e modo simulado no mesmo código; testes do motor sem IA | Menor denominador comum: o Codex não pede permissão nem chama blocos |
| Log de eventos | Painel, histórico, retomada, auditoria e chat vêm de uma fonte | `events` cresce sem retenção; `node.progress` é a maior parte |
| Local-first + BYOK | Sem custo de inferência, sem código de ninguém num servidor, funciona offline | Um computador por vez: nada sincroniza entre máquinas |
| Worktree git | Paralelismo seguro, diff e autoria por etapa, desfazer barato | Exige git; parte do último commit; ocupa disco |
| Tudo é grafo | Time, agente, ticket e mapeador reaproveitam limites, verificações e retomada | O grafo vazava para a UX; por isso a Conversa esconde o canvas |
| Runner sem config do repo | Repositório de terceiro não executa nada sozinho | O Malha reimplementa a leitura do `CLAUDE.md`, com teto |

## 15. Riscos e próximos passos

| Prioridade | Item |
|---|---|
| Alta | **Instalador sem assinatura.** O encanamento existe (`CSC_LINK`, `MALHA_PUBLISHER`); sem certificado, o SmartScreen alerta e o atualizador não tem a proteção que impede trocar `latest.yml` e instalador juntos. Bloqueia distribuir para terceiros. |
| Média | **Banco sem retenção** e gravação síncrona (`node:sqlite`) de cada evento na thread do processo principal. Medir com 4 execuções e muito progresso. |
| Média | **Retomada não valida join/fork** em `replay.ts`. |
| Média | **Erro ignorado no `commitAll` antes do PR** (tickets). |
| Média | **Recados (inbox) só em memória:** fechar o app perde o que não foi entregue. |
| Baixa | Janela escondida na bandeja continua viva (destruí-la exige que `launch` mande eventos para a janela atual e reenvie pedidos pendentes). |
| Baixa | Ajudante do entalhe em PowerShell (~72 MB); regex do benchmark fora de um worker. |
| Baixa | "Subir sozinho" de tickets ainda vale para issues de quem não é colaborador. |
