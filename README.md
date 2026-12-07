# Malha

Um time de agentes de IA que programa com você no Windows: você conversa, ele trabalha na pasta do projeto, mostra o que mudou, roda os testes e pede sua confirmação antes de mandar algo para fora. Por baixo, pipelines de agentes orquestrados em grafo (nós = agentes/comandos/gates, arestas = roteamento, estado compartilhado).

**Código aberto e grátis**, sob a [licença Apache 2.0](LICENSE). Sem conta, sem plano e sem limites: a IA é a sua (sua API key da Anthropic ou de outro provedor; no build pessoal, o login do Claude Code instalado).

Como as peças se encaixam (camadas, processos do app, ciclo de uma execução, segurança, decisões e riscos): [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Estrutura

| Pacote | Função |
|---|---|
| `packages/graph-schema` | Schema versionado do grafo (Zod) e validação. Fonte única para o engine e o futuro editor visual. |
| `packages/engine` | Executor: roteia pelas arestas, aplica limites de visitas e orçamento, emite eventos. Não conhece o Claude (usa `AgentRunner`). |
| `packages/runner-claude-cli` | `AgentRunner` que usa o `claude -p` instalado (login local). **Só para desenvolvimento pessoal**: o produto precisa de API key do cliente. |
| `packages/runner-agent-sdk` | `AgentRunner` de **produto**: usa o Claude Agent SDK com a **API key do próprio usuário** (BYOK). Ambiente do processo montado do zero, sem o login/configuração de ninguém. |
| `packages/runner-codex` | `AgentRunner` que usa o Codex instalado (a versão mais nova encontrada, inclusive a do app Codex) com a assinatura ChatGPT de quem está logado. **Uso pessoal**, como o `runner-claude-cli`. |
| `packages/templates` | Galeria de modelos de pipeline, validados e executados em teste pelo engine. Embutidos no app e servidos pelo servidor. |
| `packages/store-sqlite` | Histórico de runs e eventos em SQLite (`node:sqlite`), e as conversas do modo chat. |
| `packages/conversation` | Modo conversa (bloco chat): monta cada pedido (tarefa, limites, memória) e transforma a run numa resposta. Sem Node: a interface usa também. |
| `apps/cli` | CLI `malha` (validate, run, resume, integrate, discard, runs, events). Caminhos relativos valem a partir de onde você digitou o comando, mesmo via `pnpm --filter`. |
| `apps/server` | Servidor opcional do catálogo da comunidade: Ações, modelos e contas para publicar (HTTP + SQLite, sem dependências externas). |
| `apps/desktop` | App Electron: editor visual (React Flow) + execução com painel ao vivo, gate e cancelar. |
| `examples/` | Grafos de exemplo. |
| `spikes/` | Experimentos descartáveis. |

## Como usar (Node ≥ 24, pnpm)

```bash
pnpm install
pnpm test && pnpm typecheck

pnpm --filter @malha/cli malha validate examples/dev-review.json
pnpm --filter @malha/cli malha run examples/dev-review.json \
  --task "Crie slugify.js com testes" --cwd C:/caminho/do/projeto --model sonnet
pnpm --filter @malha/cli malha runs
pnpm --filter @malha/cli malha events <runId>
pnpm --filter @malha/cli malha resume <runId> examples/dev-review.json   # continua uma run falha/cancelada

# Isolada num worktree git: sua pasta não é tocada até você integrar
pnpm --filter @malha/cli malha run examples/parallel-demo.json --task demo --cwd C:/caminho/do/repo --isolate
pnpm --filter @malha/cli malha integrate <runId>    # mescla a branch malha/run-… na sua branch e remove o worktree
pnpm --filter @malha/cli malha discard <runId>      # ou joga tudo fora
```

## App desktop

```bash
pnpm --filter @malha/desktop dev       # Electron em modo desenvolvimento (HMR)
pnpm --filter @malha/desktop build     # gera out/ (main, preload, renderer)
pnpm --filter @malha/desktop start     # abre o build
pnpm --filter @malha/desktop dev:web   # só a interface no navegador, com execução SIMULADA
```

- **Editor:** adicione nós pela barra, arraste de uma bolinha à outra para conectar, edite no inspetor à direita. Arestas de retorno (loops) são desenhadas como arcos por baixo dos nós. A prioridade das saídas (`#1`, `#2`…) é a ordem de avaliação e pode ser trocada no inspetor da aresta.
- **Salvar/abrir:** JSON do schema `@malha/graph-schema`. Só salva pipeline válido; a lista de problemas fica no botão da barra.
- **Executar:** pede tarefa, pasta de trabalho e modelo. Os agentes **editam arquivos na pasta escolhida**; use um repositório git. Histórico em SQLite (`%APPDATA%/@malha/desktop/malha.db`).
- **Segurança do Electron:** `contextIsolation` + `sandbox`, sem Node no renderer, ponte `window.malha` mínima, CSP no build, e o processo principal revalida o grafo e só grava em caminhos escolhidos por diálogo.
- **Ao vivo:** o painel inferior mostra os passos de cada agente (texto e ferramentas chamadas, com caminhos relativos à pasta da run), custo e saídas. Clique num nó que já executou e use a aba **Execução**: visitas, passos, saída e **arquivos alterados com diff**.
- **Cancelar e retomar:** ■ Cancelar para a run (o nó em andamento fica "interrompido"). **↻ Retomar** continua do ponto em que parou, reaproveitando saídas e custo (mesmo `runId`). Depois de `visit_limit` ou `budget_exceeded`, aumente o limite no pipeline e retome.
- **Histórico:** botão na barra. **Ver** reabre qualquer run (logs, saídas e diffs); **Retomar** exige que o pipeline aberto no editor tenha o mesmo id da run.
- **Isolar em worktree:** caixa no diálogo de execução (marcada por padrão). A pasta escolhida **não é alterada**: a run acontece numa branch `malha/run-…` e a barra do painel oferece **Abrir pasta / Integrar / Descartar**. Integrar pede confirmação, mescla na branch atual do repositório e remove o worktree; Descartar apaga tudo o que não foi integrado. Parte do **último commit**: alterações não commitadas na sua pasta não entram.
- **Fork/Join:** botões **+ Fork** e **+ Join** na barra. As saídas do fork aparecem em rosa ("paralelo"); o inspetor do fork tem a opção de isolar cada ramo. Nós de ramos paralelos aparecem rodando ao mesmo tempo; falha de um ramo fica vermelha sem derrubar a run. Gates de ramos diferentes entram numa fila.
- **Abrir arrastando:** soltar um `.json` sobre a janela abre o pipeline.
- Sem o Electron (`dev:web`) aparece o selo "modo simulado": a execução não chama o Claude. Um `[falhar:<idDoNó>]` na tarefa faz esse nó falhar na primeira vez, para exercitar "retomar".

## Semântica do grafo

- A linha principal anda um nó por vez; segue a **primeira aresta, na ordem declarada, cuja condição vale** (aresta sem condição sempre vale — coloque-a por último como fallback). Um nó `fork` abre ramos em paralelo (veja abaixo).
- Condição: `{ "path": "approved", "equals": false }` sobre a saída do nó de origem. Saídas: agente com `outputSchema` → o JSON estruturado; agente sem schema → `{ text }`; `command` → `{ ok, exitCode, stdout, stderr, timedOut }`; `gate` → `{ approved, comment? }`.
- Condicionais sem nenhuma aresta casando é erro (`no_edge`), então o fim normal de um loop deve apontar para um nó `end`.
- Limites: `maxVisitsPerNode` (padrão 5), `maxBudgetUsd` e `maxCalls` (chamadas entre agentes por execução).
- `allowedTools` vazio = o agente não tem ferramenta nenhuma.
- **Quem decide sozinho e quem passa por você:** por padrão, um agente decide sozinho e o fluxo segue assim que ele termina. Marcando **Precisa da minha aprovação** na etapa (`"approval": true`), o fluxo espera você ver o que ele entregou: **Aprovar e seguir**; **Devolver com o pedido** (ele refaz recebendo `{ pedido_de_ajuste, sua_entrega_anterior }`, e isso conta como mais uma visita da etapa, então `maxVisitsPerNode` limita as voltas); ou **Reprovar e parar** (`gate_rejected`). Os dois tipos convivem no mesmo pipeline; para uma aprovação sem agente, continua existindo o bloco de aprovação (`gate`).

## Modo conversa (bloco chat)

Um módulo a mais: pipeline **sem** bloco `chat` funciona exatamente como antes. Com ele, o app troca o "Executar" por um painel de chat e cada mensagem vira um pedido, que roda como uma run comum (histórico, verificações, relatório, janelas ao vivo).

- **Chat ligado por uma ligação comum** (direto): cada pedido segue por ela e pelo fluxo desenhado; voltar ao chat (ou chegar a um bloco sem saída) encerra o pedido.
- **Ligações "pode chamar"** (`"kind": "call"`, pontilhadas): não são caminhos do fluxo, são ferramentas de quem está na origem. Do chat, ele vira um **coordenador** (um agente cujas ferramentas são os blocos ligados) que decide quem chamar. De um agente, ele pode pedir algo a outro bloco (ex.: Dev → Revisor) no meio do trabalho. Quem é chamado faz o trabalho, o fluxo segue pelas ligações comuns dele (as regras: Dev → Verificação) e o resultado volta para quem chamou. Quem está esperando nunca é chamado de volta (nada de chamadas em círculo).
- **Memória**: os agentes continuam a sessão anterior a cada pedido (`--resume` no CLI, `resume` no SDK); dá para desligar no chat ou por agente.
- **Limites opcionais** no bloco chat: custo por pedido, custo da conversa e chamadas por pedido. Sem eles nada trava; o custo de cada mensagem aparece sempre.
- **Worktree da conversa** (`malha/chat-…`): um commit por etapa ao longo da conversa; no fim, integrar ou descartar.
- Chamar outros blocos e perguntar permissão exigem o Agent SDK; no build pessoal, esses agentes vão pelo SDK com o login do `claude`.

## Agentes e Uso

Duas áreas a mais na barra lateral; a área de Pipelines continua igual.

- **Agentes**: cada agente tem nome, um avatar (um objeto real do universo: planetas, luas, estrelas, o buraco negro M87*, galáxias, nebulosas ou um cometa, feitos com texturas e fotos reais da NASA, ESA, ESO e Solar System Scope, embutidas no app; gira mais rápido quando ele trabalha; créditos nas Configurações), propósito, assinatura (Claude ou Codex), modelo, modo de trabalho e pasta. Por baixo, é um pipeline de conversa pequeno (chat → agente): usa as mesmas conversas, memória, permissões na conversa, worktree opcional e relatório. Um agente do Codex também pode entrar no canvas (`"provider": "codex"`), mas não pede permissão no meio do trabalho nem chama outros blocos.
- **Uso**: limites do plano, lidos dos próprios Claude Code (`/usage`, API experimental do SDK) e Codex (`account/rateLimits/read` do app server), sem gastar nada; e consumo de 7 e 30 dias contado nos registros locais (`~/.claude/projects`, `~/.codex/sessions`). Cada plano define as próprias janelas: Claude tem 5 horas e semana; o Codex Free tem 30 dias. Quando o plano não tem limite mensal, o mês aparece só no consumo.
- Assinaturas só funcionam no uso pessoal (`dist:personal` ou `MALHA_ALLOW_CLAUDE_CODE=1`); o app de produto continua na API key.

## Projetos

Um **projeto** é um espaço de trabalho por aplicação: a pasta dela (normalmente um repositório git), os agentes e pipelines dela e a **memória do projeto**. A área **Projetos** cria e mostra os projetos; o seletor no topo da barra lateral escolhe o projeto em uso (ou **Todos os projetos**, que mostra tudo).

- **O que é de cada projeto:** agentes e pipelines têm a marca do projeto (um agente novo nasce no projeto em uso, na pasta dele; um pipeline salvo com um projeto em uso passa a ser dele). Execuções, Revisão e Gatilhos são do projeto pela pasta: o que roda dentro da pasta do projeto é dele. Agentes sem projeto são **gerais** e aparecem em todos.
- **Memória do projeto:** **Mapear o projeto** roda um agente que só lê o repositório (Read, Glob, Grep) e escreve um resumo em Markdown: o que é, tecnologias, estrutura, comandos, convenções e cuidados. Todo agente que trabalha na pasta do projeto recebe esse resumo no fim das instruções (até 12 mil caracteres). Dá para editar à vontade; **Atualizar a memória** manda o mapeador conferir só o que mudou desde o último mapeamento (commits e arquivos). A memória fica só no Malha (no banco do app), não no repositório.
- Apagar um projeto não apaga nada além dele: os agentes viram gerais e os pipelines e o histórico continuam.

## Pacotes .malha (exportar e importar)

Um pacote `.malha` é um arquivo JSON para mandar a alguém (ou guardar) com pipelines e tudo o que eles usam: os agentes salvos, as lições de cada um (e das etapas) e as ferramentas externas. Nunca leva segredos (das ferramentas vão só os nomes das chaves) nem pastas do seu computador.

- **Exportar:** **Exportar pacote…** na barra lateral (o pipeline aberto), **Exportar** no agente (Agentes → Editar) ou **Exportar o projeto** (Projetos: todos os pipelines e agentes dele).
- **Importar:** **Importar pacote…** ou arraste o arquivo `.malha` para a janela. Antes de importar, uma prévia mostra os pipelines, os agentes (os de mesmo nome que você já tem são reaproveitados, ganhando as lições que faltam), as ferramentas com o comando que cada uma roda e as chaves que vão pedir, e avisos: ferramentas que rodam programas no seu computador ("só importe de quem você confia") e agentes no modo Automático. Os agentes novos trabalham na pasta que você escolher (e entram no projeto em uso). Os pipelines viram arquivos em `Documentos\Malha` e aparecem em Meus pipelines; um pipeline só já abre no editor.
- **Chaves:** uma ferramenta que chega sem os valores fica marcada em Ferramentas ("preencha … antes de usar"), e uma execução que a usa não começa até você preencher.

## Ferramentas externas (MCP)

**Ferramentas** (barra lateral) é o cadastro de servidores MCP que dão novos poderes aos agentes: navegador, banco de dados, arquivos de outra pasta, sistemas da empresa. Rodam no seu computador (ou num endereço), sem custo extra além da sua assinatura.

- **Cadastrar:** comece por uma sugestão (Navegador com Playwright, Arquivos de uma pasta, Memória de longo prazo) ou informe o seu: um programa (comando, argumentos e variáveis de ambiente) ou um endereço HTTP (com cabeçalhos). Valores de variáveis e cabeçalhos ficam cifrados pelo cofre do sistema e nunca voltam para a tela. **Testar** liga a ferramenta, lista o que ela oferece e desliga (sem gastar nada).
- **Ligar a um agente:** em **Agentes → Editar** (vale em todo pipeline e conversa) ou no painel da etapa (só nela). Ligar é liberar: o agente usa as ferramentas daquele servidor sem perguntar, e cada agente só vê as dele (`--strict-mcp-config`).
- **Onde funciona:** Claude Code (por um arquivo `--mcp-config` temporário, para os segredos não irem na linha de comando), Agent SDK (`mcpServers`) e Codex (`-c mcp_servers.…`, com os segredos pelo ambiente e `default_tools_approval_mode="approve"`). No Windows, `npx`/`npm` e scripts `.cmd` rodam pelo `cmd /c`.
- Apagar uma ferramenta tira ela dos agentes. Uma etapa que aponta para uma ferramenta apagada não começa (o erro diz qual).

## Celular (Telegram)

Fale com o time do projeto pelo Telegram, de qualquer lugar, enquanto o Malha está aberto no computador.

- **Ligar:** no Telegram, mande `/newbot` ao @BotFather e cole o token em **Celular**. O token fica cifrado neste computador; não passa por nenhum servidor do Malha.
- **Parear:** o app mostra um código de uso único (`/start 123456`, vale 10 minutos) e um link que abre o bot. Só o chat que mandou o código é atendido; o resto é ignorado.
- **Usar:** a mensagem vira pedido na Conversa do projeto escolhido e a resposta volta ao Telegram quando o time termina. Quando o agente pede permissão, chegam os botões **Permitir** e **Recusar**. Comandos: `/projetos`, `/projeto 2`, `/status`, `/parar`, `/nova`, `/ajuda`; `@nome` fala com alguém do time.
- **Limites:** só texto por enquanto; mensagem mandada com o app fechado não vira pedido (o bot avisa); mensagem encaminhada vai ao agente como texto de fora. Detalhes em `docs/ARCHITECTURE.md` (Celular).

## Loja e conectores

A **Loja** (barra lateral, ou `Ctrl K` → Loja) reúne o que liga o time aos apps que você usa: os conectores do Malha, ferramentas MCP prontas (GitHub, Linear, Stripe, Sentry, Notion, Supabase, Figma, busca na web…) e Ações (Discord, Slack, Telegram, Google Chat, ntfy, e-mail pelo Resend). O que não estiver lá entra pelo catálogo da comunidade (Ações) ou em **Ferramentas** (qualquer servidor MCP).

- **Navegador:** o time abre sites, lê, clica e preenche num navegador embutido que aparece ao lado da Conversa (botão do globo). Os logins que você fizer nele ficam e o agente pode usar. Ler é livre; clicar e digitar pedem sua liberação uma vez por site a cada pedido; comprar, pagar e excluir pedem sempre. Senha e cartão, só você digita.
- **E-mail:** Gmail, iCloud, Yahoo ou qualquer IMAP/SMTP, com uma senha de app (cifrada neste computador). O time busca, lê (sem marcar como lido) e responde; cada envio mostra o e-mail inteiro e espera sua confirmação. Outlook ainda não (exige OAuth).
- **Ligar num projeto:** Conversa → painel do time → **Conectores** (e **Ações**).

## Outros provedores de IA

Em **Configurações → Outro provedor**, o mesmo time e as mesmas ferramentas rodam com outros modelos: OpenRouter, DeepSeek, Kimi, GLM, Ollama (modelos abertos no seu computador, v0.14 ou mais nova) ou qualquer endereço compatível com a API da Anthropic. Escolha o provedor, o modelo (a lista vem do provedor quando ele publica) e cole a chave; **Testar** manda uma mensagem de 1 token. O uso é cobrado pelo provedor, e o custo que o Malha mostra pode não bater com o dele.

## Atalhos

`Ctrl K` abre a paleta de comandos: vá para qualquer tela, troque de projeto ou abra o navegador, o e-mail, as configurações. `Ctrl S` salva e `Ctrl O` abre um pipeline; `Ctrl F` procura no canvas.

## Revisar PRs dos outros

Em **Revisão → Pull requests** aparecem os PRs abertos do repositório (pelo GitHub CLI). **Revisar** baixa o PR (inclusive de fork, pela ref `pull/N/head`) e mostra o diff como qualquer revisão do Malha: verde entrou, vermelho saiu, e cada trecho diz quem do time fez.

- **Primeira revisão por um agente:** o Revisor do Malha ou um agente seu lê o PR numa cópia só de leitura, na versão do PR. A sua pasta não muda, e a cópia é apagada no fim. Ele devolve um resumo, uma sugestão (aprovar, pedir mudanças ou só comentar) e comentários por linha, com gravidade. Os comentários aparecem nos trechos, e os importantes e de atenção já vêm marcados para ir.
- **A sua revisão:** comente os trechos você mesmo, escreva o texto geral (o resumo do agente entra como começo) e escolha **Só comentar**, **Aprovar** ou **Pedir mudanças**. **Enviar ao GitHub** manda tudo numa revisão, com os comentários presos às linhas. O que o agente apontou fora do diff vai no texto. A revisão entra na **Linha do tempo**.

## Tickets (issue do GitHub → pull request)

**Tickets** (barra lateral) mostra as issues abertas do repositório do projeto em uso, pelo GitHub CLI (o assistente do GitHub nas Configurações instala e conecta). Você marca as issues, escolhe **quem resolve** (um agente seu que edita arquivos, ou o Dev do Malha) e **quando terminar**:

- **Abrir um PR para eu revisar:** o PR fica aberto; dá para revisar no GitHub ou em **Revisão** no Malha (a cópia continua lá).
- **Subir sozinho se os testes passarem:** se os testes do projeto rodaram e passaram (e nenhuma verificação falhou), o PR é mesclado (squash) e a branch remota apagada. Sem testes que o Malha consiga rodar, ou com algo falhando, o PR fica aberto e o ticket diz por quê.

Cada ticket roda numa cópia isolada (worktree), então vários rodam juntos (até o limite de Atividades). O pipeline do ticket é: o agente resolve; a verificação roda testes, tipos e lint e compara com antes; se piorar, ele corrige (até 3 vezes). No fim o Malha faz o commit, envia a branch e abre o PR com `Closes #N`, o resumo do agente e o resultado da verificação. O andamento de cada issue fica guardado, e PRs e merges entram na **Linha do tempo**. Depois de um merge sozinho, rode `git pull` na sua pasta para trazer a mudança.

## Linha do tempo (auditoria)

**Linha do tempo** (barra lateral) mostra, dia a dia, tudo o que aconteceu no projeto em uso (ou em todos):

- execuções, com a tarefa, as etapas, os arquivos mudados, a duração, o custo e quem disparou (você, um gatilho ou uma conversa);
- aprovações: aprovou, devolveu ou reprovou, com o comentário;
- código: integrar ou descartar um worktree, merge e desfazer merge, pull request (com o link) e trecho rejeitado na revisão;
- lições guardadas e a memória do projeto mapeada ou editada.

No alto ficam os totais do período (execuções, falhas, gasto, aprovações, correções, lições e entregas). Dá para filtrar por tipo e período e buscar. **Exportar CSV** grava o que está na tela numa planilha. As decisões de aprovação viram o evento `gate.decided` da run; o que acontece fora das runs fica numa tabela `audit` do banco do app (só no Malha). Execuções antigas, de antes disso, aparecem sem as aprovações.

## Lições por agente

O que você corrige vira regra para o agente nas próximas vezes:

- **Na aprovação:** ao devolver o trabalho de um agente (ou reprovar com um pedido), marque **Guardar como lição de …**. A escolha fica lembrada.
- **Na revisão:** ao comentar um trecho, marque **Virar lição de …**.
- **À mão:** em **Agentes → Editar** (seção **Lições**) para um agente salvo, ou no painel da etapa para um agente avulso do pipeline.

Cada lição é do agente salvo (vale em todo pipeline e conversa que o usa) ou, num agente avulso, daquela etapa do pipeline. As ligadas vão no fim das instruções do agente, as mais novas primeiro (até 30, cerca de 6 mil caracteres). Dá para editar, desligar ou apagar. Apagar um agente apaga as lições dele. Ficam só no Malha.

## Várias execuções ao mesmo tempo (Atividades)

Até **4 execuções** rodam juntas: pipelines, conversas com agentes, o mapeador de projetos, ajustes da revisão e gatilhos. **Atividades** (barra lateral, com a contagem) mostra cada uma: a etapa trabalhando, a última linha, o tempo, o custo e a pasta, com **Ver** e **Parar**; as que terminaram nesta sessão ficam embaixo, com o relatório.

- **Uma por pasta:** duas execuções nunca mexem na mesma pasta (nem uma dentro da outra) ao mesmo tempo, porque uma estragaria o trabalho da outra. Para rodar duas no mesmo repositório, marque **Isolar em um worktree git**: cada execução ganha a sua cópia. Concluir um merge e integrar um worktree também esperam quem estiver trabalhando ali.
- **A tela mostra uma:** o canvas, o painel e a conversa acompanham uma execução; as outras seguem por trás. **Ver** traz uma para a tela (abre o pipeline dela, ou a conversa do agente). **Executar** continua disponível durante uma execução (vira **Executar outra**).
- **Nenhum pedido se perde:** aprovações e permissões de qualquer execução aparecem na hora, com o nome da execução quando ela não é a da tela. A contagem em Atividades fica laranja quando alguma espera você.

## Chamar um agente no pipeline

Um bloco de agente pode ser avulso (com papel e instruções próprios) ou chamar um agente da área **Agentes** (`agentId`). Na hora de rodar, o propósito, a assinatura, o modelo e o modo vêm do agente como ele está naquele momento, e o que foi escrito no bloco diz o que fazer ali. A pasta é sempre a da execução. O modelo escolhido no bloco tem prioridade sobre o do agente, e o esforço também. Se o agente tiver sido apagado, a execução nem começa. Pela CLI ou pelo servidor, onde não há agentes salvos, o pipeline também para com um erro claro. **Executar etapa** roda só aquele bloco, sem seguir as ligações.

**Esforço:** ao lado do modelo (no bloco, no painel, no agente salvo e no coordenador da conversa) dá para escolher quanto o modelo pensa antes de agir: Baixo, Médio, Alto, Muito alto ou Máximo (`"effort": "low" | "medium" | "high" | "xhigh" | "max"`). Mais alto acerta mais em tarefas difíceis, mas gasta mais tokens e demora mais. Vazio é o padrão do modelo. A lista mostra só os níveis que o modelo escolhido aceita (a lista vem do Claude Code e da conta do Codex), e some quando o modelo não tem esforço. No Claude, vai como `--effort` (ou a opção `effort` do SDK). No Codex, vai como `model_reasoning_effort`, e "Máximo" vira "xhigh", o mais alto que ele tem.

**Tokens:** cada etapa de agente guarda quantos tokens gastou: entrada nova, lida do cache (bem mais barata), gravada no cache e saída, e os modelos que trabalharam. Vêm do próprio Claude Code (`modelUsage`, que soma os subagentes), do SDK e do Codex (`turn.completed`). Aparecem na linha da etapa e no total da execução ("15 mil tokens · 73% do cache"), no detalhe da etapa, no relatório, na conversa enquanto ela trabalha e em cada resposta do histórico da conversa; o detalhe de cada parte fica no título (passar o mouse). No Codex não há custo em dólar (conta nos limites do plano), mas os tokens aparecem igual.

**Economia de tokens:** o Malha corta o que cada etapa manda ao modelo sem mudar o que ela consegue fazer. Medido no Claude Code, numa etapa que só responde "ok": de **~30 mil para ~5 mil tokens de entrada** (só leitura) e **~700** numa etapa sem ferramentas.

- **Só as ferramentas da etapa** (`--tools`): antes ia a definição de todas as ferramentas do Claude Code, mesmo as que a etapa nunca usa (`--allowed-tools` só libera, não tira). Era quase todo o desperdício.
- **Nenhuma configuração em cada etapa** (`--setting-sources ""`, `settingSources: []` no SDK): nem as de quem usa o Malha (plugins, hooks) nem as do repositório. Um `.claude/settings.json` do repositório pode ter hooks, que rodariam comandos sem perguntar (um PR de fora viraria código executando no seu computador). As instruções do repositório continuam valendo: o Malha lê o `CLAUDE.md` e o `.claude/CLAUDE.md` da pasta e cola no pedido da etapa (até 40 mil caracteres).
- **Cache entre etapas e execuções** (`--exclude-dynamic-system-prompt-sections`, `excludeDynamicSections`): pasta, git e ambiente saem do prompt de sistema, que fica igual entre worktrees.
- **Etapa sem ferramentas** (só escreve): um prompt mínimo no lugar do prompt inteiro do Claude Code (a saída estruturada continua funcionando).
- **Passagem enxuta entre etapas**: o texto da etapa anterior vai como texto (não JSON escapado); a saída de comandos leva o código de saída, o começo (2 mil caracteres) e o fim (6 mil, onde ficam os erros); juntar mostra cada ramo com um título; o resto vai em JSON compacto; a passagem inteira tem teto de 40 mil caracteres, sempre com aviso do que foi cortado.
- **Voltar a uma etapa continua a sessão dela**: num laço (verificar → corrigir, dev ⇄ revisor) ou com aprovação devolvida, a etapa guarda a sessão na primeira visita e, nas seguintes, continua dela recebendo só o que voltou, sem a tarefa e os anexos de novo e sem reler o repositório. Se a sessão não abrir, roda do zero, como antes.

**Login do Claude Code:** na assinatura, as etapas do Claude usam o login do próprio `claude` (que é outro login, separado do app Claude). O Malha confere esse login ao abrir e quando a janela volta ao foco (`claude auth status`, no máximo a cada 5 minutos, sem gastar tokens). Se expirou, aparece um aviso no alto com **Entrar de novo**; o mesmo botão aparece junto da etapa ou da mensagem da conversa que falhou por isso. Ele roda `claude auth login`: o navegador abre na página da Anthropic, você entra e autoriza, e cola no Malha o código que a página mostra. A senha fica só com a Anthropic; o Malha só abre links da própria Anthropic. Quem preferir o terminal pode rodar `claude auth login` e clicar em **Já entrei**.

## Pesquisar na internet

**Com um agente:** na área Agentes, crie um agente (a sugestão **Pesquisa na internet** já vem pronta) e deixe marcado **Pode pesquisar na internet**. Ele faz buscas e lê páginas sozinho, sem perguntar, mesmo em "Só ler" ou "Me perguntar", e continua sem poder mudar nada no computador. Agentes novos já nascem com a opção ligada; nos agentes criados antes dela, marque-a em **Editar**. Uma etapa de pipeline que chama esse agente também pesquisa. Por enquanto vale só para agentes do Claude.

**Num pipeline:** um bloco de agente avulso pode usar a internet: em **O que ele pode fazer**, marque **Pesquisar na internet** (`WebSearch`) e **Abrir links** (`WebFetch`). O modelo pronto **Pesquisar e analisar** (categoria Pesquisa) já vem montado assim:

1. o **Pesquisador** só busca e lê páginas, e entrega os dados com link e data;
2. o **Analista** compara, calcula e escreve `relatorio-pesquisa.md` na pasta de trabalho;
3. o **Checador** abre as fontes e confere as afirmações principais. Se algo não bate, volta ao pesquisador com o que falta (até 3 voltas).

Nenhum dos três roda comandos. Só o analista pode criar e editar arquivos, e as instruções dele mandam mexer apenas no relatório; para um projeto com código, rode numa pasta separada ou com "Isolar em um worktree git". As buscas usam as ferramentas do Claude Code, então valem para agentes do Claude.

## Idiomas

A interface está em português do Brasil ou em inglês: **Configurações → Idioma · Language** (a janela recarrega). Os textos ficam no código em português e as traduções em `apps/desktop/src/renderer/src/locales/en/`; o teste `lib/i18n.test.ts` acusa qualquer texto sem tradução. Mensagens que vêm do processo principal e do engine (erros, relatórios dos agentes) continuam em português.

## Tela de início

O app abre numa tela calma, como a nova aba do navegador: a foto do dia do Bing de fundo, o relógio, uma busca para abrir pipelines e agentes e uma linha discreta com o gasto estimado do Claude pelo preço da API. A foto vem da Microsoft e fica guardada no computador, uma por dia; sem internet, fica um fundo escuro.

O botão ao lado do crédito passa para a próxima foto. A engrenagem liga ou desliga o movimento lento da foto, escolhe o que aparece e se o app abre nela. O logo do menu volta para ela. A janela e o instalador usam a mesma marca como ícone.

## Entalhe

No Windows, o Malha mostra um entalhe no alto da tela, como o recorte do iPhone: uma pílula preta, do tamanho do que mostra, sempre por cima, que não rouba o foco de ninguém. O resto da janela do entalhe é transparente e deixa o clique passar para o que está atrás.

- **Pílula compacta**: a marca do Malha animada e uma linha do que mais importa agora: um pedido esperando você ("Dev quer usar Bash"), o login expirado, a etapa que está rodando com o tempo, ou "Malha". Com música tocando e nada mais acontecendo, ela vira o player: capa, título, pausar e próxima.
- **Fora do caminho**: quando a janela da frente ocupa o alto da tela (o navegador maximizado, com as abas lá em cima, ou o próprio Malha), o entalhe vira uma faixa fina na borda, que abre quando você para o mouse nela; com um app em tela cheia (jogo, vídeo), some.

- **O personagem é a marca do Malha** (a trama 2×2), em linhas claras, animada pelo humor: parada, os pontos respiram; trabalhando, os pontos giram pela trama; esperando você, fica âmbar e dá pulinhos; terminou bem, dá uma volta; falhou, fica vermelha; com música, as linhas dançam; depois de 3 minutos sem nada, cochila.
- **Passando o mouse**, ele abre com:
  - **Música**: capa, título, artista e o app (Spotify, YouTube no navegador, qualquer player que apareça nos controles de mídia do Windows), com voltar, tocar/pausar e avançar. Não precisa de conta nem de chave: usa os controles de mídia do próprio Windows.
  - **Execuções**: o que está rodando, em qual etapa, há quanto tempo e quantos tokens.
  - **Pedidos esperando você**: aprovações e permissões com **Permitir/Negar** (ou **Aprovar/Reprovar**) ali mesmo. Quando chega um pedido, o entalhe abre sozinho por alguns segundos. Responder no entalhe fecha o pedido na janela também, e vice-versa.
  - **Limites e gasto**: as janelas da assinatura do Claude e do Codex e o gasto de hoje, e o aviso de login expirado com **Entrar de novo**.
  - **Atalhos**: abrir o Malha, novo pipeline, agentes, atividades e uso, numa fileira.
- **Bandeja**: com o entalhe ligado, fechar a janela só esconde o Malha (as execuções continuam e o entalhe acompanha). O ícone perto do relógio abre o Malha, liga e desliga o entalhe e tem **Sair**.

Liga e desliga nas **Configurações** ("Entalhe no alto da tela") ou pela bandeja. Por baixo: uma janela própria (`notch.html`), um PowerShell que fica rodando com o app para ler a música e ver a tela cheia (sem instalar nada), e o processo principal decide, pela posição do cursor, quando o desenho pega o mouse.

## SonarQube (opcional)

Sem o SonarQube, tudo funciona igual: a verificação "SonarQube" é pulada com o motivo e os agentes seguem sem a lista.

- **Assistente** (Configurações → "Conectar o SonarQube", ou o atalho na verificação e no agente): abre o Docker Desktop, liga ou cria o container `malha-sonarqube` (`sonarqube:community` na porta 9000, dados no volume `malha-sonarqube-data`), espera o servidor ficar pronto, gera o token com o login da pessoa (a senha vai só para o servidor dela e não é guardada) e testa a conexão. Também aceita um servidor que já existe, ou um token colado.
- **Agentes** (`"sonar": "issues"` ou `"analyze"` no nó de agente, ou "Usar o SonarQube" no agente salvo): antes de o agente começar, o engine põe no pedido os problemas em aberto do projeto, do mais grave para o menos, com o quality gate. Com `analyze`, analisa o projeto antes. O agente corrige o que for da tarefa e sugere o resto. O token nunca vai para o agente.
- **Modelo pronto** "Corrigir o que o SonarQube aponta": o agente corrige, a verificação analisa de novo e devolve o que ainda falta.

## Gatilhos e anotações

- **Gatilho** (`"type": "trigger"`): bloco que faz o pipeline rodar sozinho, por horário (`scheduleMode`), quando um arquivo muda (`pattern`, `watchPath`) ou por webhook. Ao ativar, o app guarda uma cópia do pipeline (editar depois não muda o que está rodando até você atualizar). O webhook atende só em `127.0.0.1`, num endereço com segredo, e o corpo chega ao agente marcado como dados. Só dispara com o app aberto: um horário perdido não roda atrasado. Uma execução por vez: o que dispara durante outra espera, e disparos repetidos do mesmo gatilho viram um. Para o engine, é só um começo que repassa o fluxo; não se mistura com o bloco Chat.
- **Anotações** (`annotations` no arquivo do pipeline): notas, textos, formas e desenhos à mão no canvas. O engine ignora. Junto com elas, a busca (Ctrl+F), o mapa e o zoom em porcentagem.

## Instalador, assinatura e atualização (Windows)

```bash
pnpm --filter @malha/desktop dist        # release/Malha-Setup-<versão>.exe (NSIS) + latest.yml + .blockmap
pnpm --filter @malha/desktop pack:dir    # só a pasta descompactada (release/win-unpacked), para testar rápido
pnpm --filter @malha/desktop icon        # regenera build/icon.png (o electron-builder converte para .ico)
```

A versão vem do `version` em `apps/desktop/package.json`. O instalador é **por usuário** (sem administrador, sem UAC), com assistente em português, escolha da pasta, atalhos no Desktop e no Menu Iniciar. Desinstalar **não** apaga os dados do usuário (`%APPDATA%\Malha`: histórico e worktrees). Pelo `productName`, o app usa `%APPDATA%\Malha`; o histórico de quem rodou em desenvolvimento antes (`%APPDATA%\@malha\desktop`) não é migrado.

O pacote leva só `out/**` (o Vite já embute React, os pacotes do workspace e o `electron-updater`): o `app.asar` tem ~3 MB; a pasta instalada tem ~650 MB (Electron/Chromium ~360 MB + o binário do Claude Code, 285 MB, em `resources/claude/claude.exe`, fora do asar para poder ser executado e **sem modificação**). O instalador tem ~215 MB.

**Variáveis de ambiente do build** (nada disso fica no repositório):

| Variável | Para quê |
|---|---|
| `MALHA_UPDATE_URL` | URL **https** de uma pasta que serve `latest.yml` + `Malha-Setup-X.Y.Z.exe` (+ `.blockmap`). Sem ela o app **não procura atualizações**. |
| `CSC_LINK` / `CSC_KEY_PASSWORD` | Caminho do certificado de assinatura `.pfx` e a senha. Sem eles o instalador sai **sem assinatura**. |
| `MALHA_PUBLISHER` | Nome do publicador exatamente como no certificado (vários separados por `;`). Com ele, o app só aceita atualizações **assinadas por esse publicador**. |

### Assinatura de código — o que falta é um certificado (decisão sua)

O encanamento está montado e foi verificado com um certificado autoassinado de teste: o `Malha.exe`, o desinstalador e o instalador saem assinados (SHA-256 com carimbo de tempo) e o publicador entra na configuração do atualizador. **Não há certificado real neste repositório**, então os instaladores que você gerar sem `CSC_LINK` são **não assinados** e o Windows SmartScreen vai alertar ("editor desconhecido"). Opções para resolver:

- Certificado de assinatura de código de uma autoridade certificadora (OV: a reputação no SmartScreen se constrói com o tempo; EV: reputação imediata, exige token de hardware) — use `CSC_LINK`/`CSC_KEY_PASSWORD`.
- Azure Trusted Signing (o electron-builder aceita `win.azureSignOptions`): **não está configurado nem testado aqui**.

### Atualização automática

O app instalado procura uma versão nova 15 s depois de abrir e a cada 4 h, baixa em segundo plano e mostra **"↻ Atualizar para vX"** na barra; clicar na versão (ex.: **v0.2.0**) procura na hora. Instalar fecha o app, atualiza em silêncio e reabre; **recusa se há uma execução em andamento**. Se o usuário não clicar, a atualização é instalada ao fechar o app.

Publicar uma versão: aumente o `version`, rode `dist` com `MALHA_UPDATE_URL` (e a assinatura) e envie `latest.yml`, o `.exe` e o `.blockmap` para essa pasta. Hospede em qualquer servidor estático com **https** (S3, Cloudflare R2, GitHub Pages, o seu servidor). Um repositório **privado** do GitHub não serve direto como feed: o app instalado precisaria carregar um token de acesso.

**O que protege o usuário** (testado de ponta a ponta com um servidor local):

- O feed precisa ser `https` (o app recusa `http`, exceto `127.0.0.1`/`localhost` para teste).
- O hash `sha512` do `latest.yml` é conferido depois do download: um instalador adulterado é **recusado** e apagado do cache.
- Com `MALHA_PUBLISHER`, uma atualização **sem assinatura (ou de outro publicador) é recusada** mesmo com hash correto.
- **Limite:** sem assinatura, quem controla o servidor (ou intercepta um `http`) troca `latest.yml` e instalador juntos, e o hash não ajuda. A assinatura com `MALHA_PUBLISHER` é o que fecha essa porta; por isso só distribua para terceiros com ela. O caminho "atualização assinada **válida** é aceita" depende de um certificado confiável e **não foi exercitado** (o autoassinado de teste não é confiável para o Windows).

## Uso pessoal (neste computador)

```bash
pnpm --filter @malha/desktop dist:personal   # release/Malha-Pessoal-Setup-<versão>.exe (~116 MB)
```

O instalador pessoal usa o **login do `claude` já instalado** (sem API key, sem servidor, sem conta, sem limites) e abre direto nesse modo. Não leva o binário de 285 MB do Claude Code. **Não distribua**: o login pessoal não é um caminho de produto (o instalador de produto, `dist`, só oferece a API key do usuário). Os dados ficam em `%APPDATA%Malha`. Se o ícone falhar com `process failed 3221225477`, é instabilidade do conversor de ícones do electron-builder: rode de novo.

## Quem paga a IA e o catálogo da comunidade

### A IA é sua

O Malha não cobra nada e não passa por servidor nenhum para usar a IA. Em **Configurações** você escolhe:

- **Minha API key da Anthropic:** a chave fica cifrada neste computador pelo cofre do sistema (DPAPI, via `safeStorage`) em `%APPDATA%\Malha\secrets.bin`. A interface nunca a recebe de volta (só `sk-ant-…a1b2`). **Testar** confere a chave com `GET /v1/models` (não gasta créditos).
- **Outro provedor:** OpenRouter, DeepSeek, Kimi, GLM, Ollama ou um endereço compatível (veja "Outros provedores de IA").
- **Claude Code instalado (login pessoal):** só no build pessoal, em desenvolvimento ou com `MALHA_ALLOW_CLAUDE_CODE=1`.

Pipelines só com comandos, gates e forks rodam **sem chave**. Com API key, cada agente roda pelo Claude Agent SDK num processo cujo ambiente é montado do zero: variáveis `ANTHROPIC_*`/`CLAUDE*` do computador são descartadas, `CLAUDE_CONFIG_DIR` é uma pasta própria do app (nada do login, `settings.json` ou `CLAUDE.md` de quem usa), `settingSources: []`, e o runner **aborta se a autenticação não vier da chave informada**.

> **Termos da Anthropic (para quem for distribuir um build):** um app de terceiros precisa usar a API key (ou credenciais de nuvem) do **usuário final**; não pode oferecer login claude.ai nem rotear por assinaturas. Por isso o instalador de distribuição (`dist`) não mostra o login pessoal. "Claude"/"Anthropic" não devem estar no nome ou no logo. Isto é um resumo, não aconselhamento jurídico: leia os termos vigentes.

### Servidor do catálogo (`apps/server`, opcional)

O app funciona inteiro sem servidor. O servidor só existe para o **catálogo da comunidade**: Ações publicadas por outras pessoas e modelos de pipeline. A conta serve só para publicar e tirar as suas Ações.

```bash
pnpm --filter @malha/server server serve           # sobe em http://127.0.0.1:8787
pnpm --filter @malha/server server action-verify github-issue      # selo "verificada" no catálogo (action-unverify, action-hide, action-show)
pnpm --filter @malha/server server backup --keep 7 # cópia do banco com o servidor no ar
pnpm --filter @malha/server build                  # dist/malha-server.mjs, um arquivo só (node >= 24)
```

Variáveis: `MALHA_DATA_DIR` (padrão `./data`: banco `malha-server.db`), `MALHA_SERVER_PORT` (8787), `MALHA_SERVER_HOST` (127.0.0.1), `MALHA_SIGNUP=closed` (só quem já tem conta entra), `MALHA_TRUST_PROXY=1` (atrás de proxy reverso: usa o IP do `X-Forwarded-For`).

**O servidor fala HTTP puro e escuta só em `127.0.0.1`: para a internet, ponha-o atrás de um proxy com TLS (Caddy, nginx, Cloudflare…).** O app instalado só aceita servidor `https` (exceto loopback). Numa VPS com Docker: [`deploy/README.md`](deploy/README.md).

| Rota | |
|---|---|
| `POST /v1/auth/signup` · `login` · `logout`, `GET /v1/me` | contas (só para publicar). Senha: mínimo 10, scrypt com parâmetros no hash. Token de sessão opaco (30 dias), guardado só como hash. Login: 5 erros por IP+e-mail em 15 min → 429; e-mail inexistente e senha errada dão a mesma resposta e o mesmo custo de tempo. |
| `GET /v1/templates` | os mesmos modelos que o app embute (o servidor pode ampliar a lista sem nova versão do app). |
| `GET /v1/actions`, `GET /v1/actions/:id`, `POST /v1/actions/:id/install` · `POST /v1/actions`, `GET /v1/me/actions`, `DELETE /v1/actions/:id` | catálogo de Ações: buscar, baixar e contar instalação são abertos; publicar e despublicar exigem conta. O servidor confere com o mesmo código do app (`@malha/actions`) e o app confere de novo ao baixar. Detalhes em `docs/ARCHITECTURE.md` (Ações). |

Para o app usar um servidor de catálogo, gere o instalador com `MALHA_API_URL` (endereço `https`). Ele é gravado no build e **o app instalado ignora variáveis de ambiente** (só em desenvolvimento elas valem, para testar contra um servidor local). Sem ele, a aba Catálogo das Ações avisa que não há servidor; todo o resto funciona igual.

## Paralelismo e isolamento

- **`fork`** segue **todas** as arestas de saída ao mesmo tempo (sem condição; no mínimo 2, para nós diferentes). Cada ramo é um cursor independente e pode ter loops, gates e até outros forks. **`join`** espera os ramos do fork e entrega `{ ok, results, failed, conflicts }`: `results` tem a saída de cada ramo pelo id do nó que chegou ao join, e as arestas de saída decidem com `ok` (ex.: `ok = true` → seguir, `ok = false` → consertar).
- **Falha isolada por ramo:** se um ramo falha (erro, limite de visitas, nó de fim com falha…), os irmãos continuam e a falha chega ao join como dado (`ok: false`). Só falha a run se **todos** os ramos falharem sem nenhum chegar ao join (`branch_failed`), ou se algo falhar na linha principal. Um ramo que termina num nó `end` sem passar pelo join não bloqueia os outros.
- **Worktree por run** (`--isolate` / caixa do app): `git worktree add` numa branch `malha/run-<id>` a partir do HEAD; cada nó agente/comando vira um commit nela. Nada toca a sua pasta até **integrar** (`git merge --no-ff` na sua branch atual; em conflito o merge é desfeito e o worktree continua intacto) ou **descartar**. Commits automáticos pulam hooks e assinatura (`--no-verify`, `commit.gpgsign=false`) para não travar; ficam só na branch temporária.
- **Worktree por ramo** (`fork.isolate`, padrão ligado, só em runs isoladas): cada ramo ganha um worktree filho do worktree da run; no join eles são mesclados **na ordem das arestas do fork**. Dois ramos que editam a mesma linha: o segundo conflita, o merge é desfeito (sem marcadores de conflito), o ramo aparece em `conflicts`/`failed` (`merge_conflict`) e o que já foi mesclado permanece. Os worktrees dos ramos são removidos no join. Sem isolamento, os ramos dividem a pasta e **não há diff por nó** (misturaria os dois).
- **Retomar com ramos:** `reconstructRunState` reconstrói cada cursor e cada fork aberto. Um ramo interrompido (ou que falhou antes de qualquer join) volta no mesmo worktree; o que já chegou ao join é reaproveitado. Falha **já absorvida por um join** não é refeita. Depois de integrar ou descartar o worktree, a run não é mais retomável.
- **Cancelar mata a árvore de processos** (`taskkill /T` no Windows, grupo de processos no resto): comandos e o próprio `claude` não deixam filhos órfãos segurando a pasta.

## Revisão de código

A área **Revisão** mostra o que mudou no código, arquivo por arquivo e trecho por trecho: verde é o que entrou, vermelho o que saiu, com a palavra exata que mudou destacada dentro da linha, em visão unificada ou lado a lado.

- **Quem fez cada trecho:** os commits que o Malha faz para uma etapa levam *trailers* (`Malha-Agent`, `Malha-Step`, `Malha-Run`), então o trecho aparece com o agente e a etapa ("Dev · etapa dev"), mesmo com a sua identidade no git. Qualquer outro commit é de uma pessoa, pelo autor do git: **Você**, se o e-mail for o seu, ou o nome da pessoa do time. A autoria vem do `git blame` (linhas adicionadas) e do `git blame --reverse` (quem tirou cada linha removida).
- **Trabalho dos agentes:** as execuções isoladas (worktree) que ainda não foram integradas nem descartadas; o painel da execução tem **Revisar mudanças**. Dá para **marcar revisado**, **rejeitar** um trecho (desfaz só ele na branch da run, como um commit seu) e **comentar** para o agente. **Pedir ajuste** roda a etapa de novo no mesmo worktree com os comentários como tarefa; o trecho novo sai assinado pelo agente e a revisão atualiza sozinha. **Integrar** faz o merge na sua branch.
- **Comparar branches:** escolha um repositório e duas branches (a de um colega contra a `main`, por exemplo). Mostra o que a branch tem desde que se separou do destino, como num pull request, com quem fez cada trecho.
- **Cores do código:** o diff usa o Shiki (o motor de cores do VS Code), carregado sob demanda; cada linguagem só é carregada na primeira vez que aparece.
- **Merge com resolução de conflitos:** em **Comparar branches**, **Fazer merge** (ou **Integrar** uma run que deu conflito) abre o merge. Ele acontece numa cópia temporária (worktree destacado na branch de destino, com `git merge-tree` para a prévia): a sua pasta e a sua branch só mudam ao **concluir**. Cada conflito aparece em três colunas (a sua versão, a base, a da outra branch); escolha uma, as duas, ou escreva o resultado, bloco a bloco ou no arquivo inteiro. **Resolver com agente** deixa um agente juntar as duas versões; você confere e aprova. Ao concluir, a branch avança por fast-forward (se estiver aberta numa pasta; o git recusa se houver mudanças locais no caminho) ou só a referência; a ponta antiga fica em `refs/malha/backup/…` e **Desfazer o merge** volta para ela.
- **Pull request:** com o [GitHub CLI](https://cli.github.com) instalado e conectado, **Pull request** envia a branch para o `origin` e abre o PR com a descrição montada pela revisão (resumo, quem fez cada arquivo, lista de arquivos). O Malha não guarda token do GitHub. Para configurar, **Configurações → GitHub (opcional) → Conectar o GitHub (passo a passo)** (ou o próprio botão de pull request, se ainda não estiver pronto): o assistente instala o GitHub CLI pelo winget (ou leva ao site), faz o login pelo navegador com o código de uso único (`gh auth login --web`) e configura o git para essa conta (`gh auth setup-git`).

## Mudanças por nó e retomada

- **Diff por nó:** com a pasta de trabalho dentro de um repositório git, o engine grava uma árvore do git antes e depois de cada nó agente/comando e calcula a diferença (`node.finished.changes`: arquivos, +/−, patch de até 200 KB). Usa um índice temporário (`GIT_INDEX_FILE`): **não altera o índice, o HEAD nem a árvore do usuário**; só grava objetos soltos no `.git`, que o `git gc` limpa. Respeita o `.gitignore`. Fora de um repositório, simplesmente não há diff. Repositórios muito grandes podem deixar cada nó um pouco mais lento (o `git add -A` temporário varre a pasta).
- **Retomar:** `reconstructRunState(grafo, eventos)` descobre onde a run parou: o nó em andamento (ou que falhou) roda de novo e **essa visita não conta** para o limite; se parou por `visit_limit`/`budget_exceeded`, retoma no nó seguinte (vai falhar de novo se o limite não for aumentado); um gate reprovado volta a perguntar; uma run concluída ou que terminou em nó `end` não é retomável. A run retomada mantém o `runId` e a sequência de eventos (`run.resumed`). Trabalho já feito em arquivos permanece; só o nó interrompido é refeito.
- **Progresso:** `AgentRunner` recebe `onProgress`; o runner do Claude CLI usa `--output-format stream-json --verbose` (mensagens completas, sem tokens parciais) e emite `node.progress`.

## Contribuir

Issues e pull requests são bem-vindos. Antes de abrir um PR, rode `pnpm -r typecheck` e `pnpm -r test`, e leia a seção de segurança de [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): as regras dela não podem regredir.

## Licença

[Apache 2.0](LICENSE). Pode usar, modificar e distribuir, inclusive em produto comercial, mantendo o aviso de licença e o arquivo [NOTICE](NOTICE).
