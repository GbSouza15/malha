# Pipelines no canvas

No grupo **Avançado**, a área **Pipelines** mostra o grafo que roda por baixo de tudo e deixa você montá-lo à mão: agentes, comandos, verificações, aprovações, ramos em paralelo e gatilhos. A Conversa, os agentes salvos e os tickets usam o mesmo motor. Por dentro: [arquitetura, seções 5 a 8](arquitetura-detalhada.md#5-ciclo-de-uma-execução).

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Editor

- **Montar:** adicione nós pela barra, arraste de uma bolinha à outra para conectar e edite no inspetor à direita.
- **Loops:** arestas de retorno são desenhadas como arcos por baixo dos nós.
- **Prioridade das saídas** (`#1`, `#2`…): é a ordem de avaliação e pode ser trocada no inspetor da aresta.
- **Salvar e abrir:** o arquivo é um JSON do schema `@malha/graph-schema`. Só salva pipeline válido; a lista de problemas fica no botão da barra. Soltar um `.json` sobre a janela abre o pipeline.
- **Modelos prontos:** a galeria traz pipelines validados e testados pelo motor (por exemplo "Pesquisar e analisar" e "Corrigir o que o SonarQube aponta").
- **Anotações:** notas, textos, formas e desenhos à mão no canvas (`annotations` no arquivo). O motor ignora. Junto com elas vêm a busca (`Ctrl F`), o mapa e o zoom em porcentagem.

## Executar

- **Executar** pede tarefa, pasta de trabalho e modelo. Os agentes **editam arquivos na pasta escolhida**: use um repositório git.
- **Ao vivo:** o painel inferior mostra os passos de cada agente (texto e ferramentas chamadas, com caminhos relativos à pasta da execução), custo e saídas. Clique num nó que já executou e use a aba **Execução**: visitas, passos, saída e **arquivos alterados com diff**.
- **Executar etapa** roda só aquele bloco, sem seguir as ligações.
- **Cancelar e retomar:** ■ **Cancelar** para a execução (o nó em andamento fica "interrompido"). **↻ Retomar** continua do ponto em que parou, reaproveitando saídas e custo (mesmo `runId`). Depois de `visit_limit` ou `budget_exceeded`, aumente o limite no pipeline e retome.
- **Histórico:** botão na barra. **Ver** reabre qualquer execução (logs, saídas e diffs). **Retomar** exige que o pipeline aberto no editor tenha o mesmo id da execução.
- **Isolar em worktree:** caixa no diálogo de execução, marcada por padrão. Veja [Paralelismo e isolamento](#paralelismo-e-isolamento).
- **Fork/Join:** botões **+ Fork** e **+ Join** na barra. As saídas do fork aparecem em rosa ("paralelo"); o inspetor do fork tem a opção de isolar cada ramo. Nós de ramos paralelos aparecem rodando ao mesmo tempo. A falha de um ramo fica vermelha sem derrubar a execução. Aprovações de ramos diferentes entram numa fila.

## Tipos de nó

| Nó | O que faz | Saída usada pelas arestas |
|---|---|---|
| `agent` | Etapa de IA | `{ text }`, ou o JSON estruturado se tiver `outputSchema` |
| `command` | Roda um comando na pasta da execução | `{ ok, exitCode, stdout, stderr, timedOut }` |
| `check` | Verificações (testes, tipos, lint e outras) comparadas com a medição de antes | resultado por item + comparação |
| `gate` | Aprovação humana sem agente | `{ approved, comment? }` |
| `chat` | Transforma o pipeline em conversa | início de cada pedido |
| `trigger` | Começo automático | repassa o fluxo |
| `fork` / `join` | Abre ramos em paralelo / espera todos | `{ ok, results, failed, conflicts }` |
| `router` / `end` | Só roteia / termina | — |

A lista completa de campos está na [arquitetura, seção 6](arquitetura-detalhada.md#6-modelo-de-dados).

## Semântica do grafo

- A linha principal anda um nó por vez. Segue a **primeira aresta, na ordem declarada, cuja condição vale**. Aresta sem condição sempre vale: coloque-a por último, como fallback. Um nó `fork` abre ramos em paralelo.
- **Condição:** `{ "path": "approved", "equals": false }` sobre a saída do nó de origem.
- Nenhuma aresta casando é erro (`no_edge`). Por isso o fim normal de um loop deve apontar para um nó `end`.
- **Limites:** `maxVisitsPerNode` (padrão 5), `maxBudgetUsd` e `maxCalls` (chamadas entre agentes por execução).
- `allowedTools` vazio: o agente não tem ferramenta nenhuma.

### Quem decide sozinho e quem passa por você

Por padrão, um agente decide sozinho e o fluxo segue assim que ele termina. Marcando **Precisa da minha aprovação** na etapa (`"approval": true`), o fluxo espera você ver o que ele entregou:

- **Aprovar e seguir**;
- **Devolver com o pedido:** ele refaz recebendo `{ pedido_de_ajuste, sua_entrega_anterior }`. Isso conta como mais uma visita da etapa, então `maxVisitsPerNode` limita as voltas;
- **Reprovar e parar** (`gate_rejected`).

Os dois tipos convivem no mesmo pipeline. Para uma aprovação sem agente, continua existindo o bloco de aprovação (`gate`). Ao devolver ou reprovar, dá para [guardar uma lição](projetos-e-agentes.md#lições-por-agente).

## Chamar um agente salvo

Um bloco de agente pode ser avulso (com papel e instruções próprios) ou chamar um agente da área **Agentes** (`agentId`).

- Na hora de rodar, o propósito, a assinatura, o modelo e o modo vêm do agente como ele está naquele momento. O que foi escrito no bloco diz o que fazer ali.
- A pasta é sempre a da execução.
- O modelo escolhido no bloco tem prioridade sobre o do agente, e o [esforço](provedores.md#esforço) também.
- Se o agente tiver sido apagado, a execução nem começa. Pela CLI ou pelo servidor, onde não há agentes salvos, o pipeline também para com um erro claro.

## Modo conversa (bloco `chat`)

Um pipeline **sem** bloco `chat` funciona como sempre. Com ele, o app troca o **Executar** por um painel de chat, e cada mensagem vira um pedido, que roda como uma execução comum (histórico, verificações, relatório, janelas ao vivo).

- **Chat ligado por uma ligação comum** (direta): cada pedido segue por ela e pelo fluxo desenhado. Voltar ao chat (ou chegar a um bloco sem saída) encerra o pedido.
- **Ligações "pode chamar"** (`"kind": "call"`, pontilhadas): não são caminhos do fluxo, são ferramentas de quem está na origem.
  - Do chat, ele vira um **coordenador**: um agente cujas ferramentas são os blocos ligados e que decide quem chamar.
  - De um agente, ele pode pedir algo a outro bloco (Dev → Revisor, por exemplo) no meio do trabalho. Quem é chamado faz o trabalho, o fluxo segue pelas ligações comuns dele (Dev → Verificação) e o resultado volta para quem chamou.
  - Quem está esperando nunca é chamado de volta: nada de chamadas em círculo.
- **Memória:** os agentes continuam a sessão anterior a cada pedido (`--resume` no CLI, `resume` no SDK). Dá para desligar no chat ou por agente.
- **Limites opcionais** no bloco chat: custo por pedido, custo da conversa e chamadas por pedido. Sem eles nada trava; o custo de cada mensagem aparece sempre.
- **Worktree da conversa** (`malha/chat-…`): um commit por etapa ao longo da conversa; no fim, integrar ou descartar.
- Chamar outros blocos e perguntar permissão exigem o Agent SDK. No build pessoal, esses agentes vão pelo SDK com o login do `claude`.

## Paralelismo e isolamento

- **`fork`** segue **todas** as arestas de saída ao mesmo tempo (sem condição; no mínimo 2, para nós diferentes). Cada ramo é um cursor independente e pode ter loops, aprovações e até outros forks.
- **`join`** espera os ramos do fork e entrega `{ ok, results, failed, conflicts }`. `results` tem a saída de cada ramo pelo id do nó que chegou ao join. As arestas de saída decidem com `ok` (`ok = true` → seguir, `ok = false` → consertar, por exemplo).
- **Falha isolada por ramo:** se um ramo falha (erro, limite de visitas, nó de fim com falha…), os irmãos continuam e a falha chega ao join como dado (`ok: false`). A execução só falha se **todos** os ramos falharem sem nenhum chegar ao join (`branch_failed`), ou se algo falhar na linha principal. Um ramo que termina num nó `end` sem passar pelo join não bloqueia os outros.
- **Worktree por execução** (`--isolate` na CLI, caixa no app): `git worktree add` numa branch `malha/run-<id>` a partir do HEAD; cada nó agente ou comando vira um commit nela. A pasta escolhida **não é alterada** até você:
  - **Integrar:** pede confirmação, faz `git merge --no-ff` na sua branch atual e remove o worktree. Em conflito, o merge é desfeito e o worktree continua intacto (ou resolva pela [Revisão](revisao.md#merge-com-resolução-de-conflitos));
  - **Descartar:** apaga tudo o que não foi integrado.
  - A barra do painel oferece **Abrir pasta / Integrar / Descartar**. A execução parte do **último commit**: alterações não commitadas na sua pasta não entram.
  - Commits automáticos pulam hooks e assinatura (`--no-verify`, `commit.gpgsign=false`) para não travar. Ficam só na branch temporária.
- **Worktree por ramo** (`fork.isolate`, ligado por padrão, só em execuções isoladas): cada ramo ganha um worktree filho do worktree da execução. No join eles são mesclados **na ordem das arestas do fork**. Se dois ramos editam a mesma linha, o segundo conflita: o merge é desfeito (sem marcadores de conflito), o ramo aparece em `conflicts`/`failed` (`merge_conflict`) e o que já foi mesclado permanece. Os worktrees dos ramos são removidos no join. Sem isolamento, os ramos dividem a pasta e **não há diff por nó** (misturaria os dois).
- **Cancelar mata a árvore de processos** (`taskkill /T` no Windows, grupo de processos nos outros sistemas): comandos e o próprio `claude` não deixam filhos órfãos segurando a pasta.

## Diff por nó e retomada

- **Diff por nó:** com a pasta dentro de um repositório git, o motor grava uma árvore do git antes e depois de cada nó agente ou comando e calcula a diferença (`node.finished.changes`: arquivos, +/−, patch de até 200 KB). Usa um índice temporário (`GIT_INDEX_FILE`): **não altera o índice, o HEAD nem a árvore do usuário**; só grava objetos soltos no `.git`, que o `git gc` limpa. Respeita o `.gitignore`. Fora de um repositório, não há diff. Repositórios muito grandes podem deixar cada nó um pouco mais lento (o `git add -A` temporário varre a pasta).
- **Retomar:** `reconstructRunState(grafo, eventos)` descobre onde a execução parou.
  - O nó em andamento (ou que falhou) roda de novo, e **essa visita não conta** para o limite.
  - Se parou por `visit_limit` ou `budget_exceeded`, retoma no nó seguinte (vai falhar de novo se o limite não for aumentado).
  - Uma aprovação reprovada volta a perguntar.
  - Uma execução concluída, ou que terminou em nó `end`, não é retomável.
  - A execução retomada mantém o `runId` e a sequência de eventos (`run.resumed`). Trabalho já feito em arquivos permanece; só o nó interrompido é refeito.
- **Retomar com ramos:** cada cursor e cada fork aberto são reconstruídos. Um ramo interrompido (ou que falhou antes de qualquer join) volta no mesmo worktree; o que já chegou ao join é reaproveitado. Falha **já absorvida por um join** não é refeita. Depois de integrar ou descartar o worktree, a execução não é mais retomável.
- **Progresso:** o `AgentRunner` recebe `onProgress`. O runner do Claude CLI usa `--output-format stream-json --verbose` (mensagens completas, sem tokens parciais) e emite `node.progress`.

## Gatilhos

O bloco **Gatilho** (`"type": "trigger"`) faz o pipeline rodar sozinho. A área **Gatilhos** (no grupo Avançado) mostra os ativos.

- **Quando:** por horário (`scheduleMode`), quando um arquivo muda (`pattern`, `watchPath`) ou por webhook.
- **Cópia ao ativar:** o app guarda uma cópia do pipeline. Editar depois não muda o que está rodando até você atualizar.
- **Webhook:** atende só em `127.0.0.1`, num endereço com segredo. O corpo chega ao agente marcado como dados.
- **Só com o app aberto:** um horário perdido não roda atrasado.
- **Uma execução por vez:** o que dispara durante outra espera, e disparos repetidos do mesmo gatilho viram um.
- Para o motor, é só um começo que repassa o fluxo. Não se mistura com o bloco Chat.

## SonarQube (opcional)

Sem o SonarQube, tudo funciona igual: a verificação "SonarQube" é pulada com o motivo e os agentes seguem sem a lista.

- **Assistente** (Configurações → "Conectar o SonarQube", ou o atalho na verificação e no agente): abre o Docker Desktop, liga ou cria o container `malha-sonarqube` (`sonarqube:community` na porta 9000, dados no volume `malha-sonarqube-data`), espera o servidor ficar pronto, gera o token com o seu login (a senha vai só para o seu servidor e não é guardada) e testa a conexão. Também aceita um servidor que já existe, ou um token colado.
- **Agentes** (`"sonar": "issues"` ou `"analyze"` no nó de agente, ou "Usar o SonarQube" no agente salvo): antes de o agente começar, o motor põe no pedido os problemas em aberto do projeto, do mais grave para o menos, com o quality gate. Com `analyze`, analisa o projeto antes. O agente corrige o que for da tarefa e sugere o resto. O token nunca vai para o agente.
- **Modelo pronto** "Corrigir o que o SonarQube aponta": o agente corrige, a verificação analisa de novo e devolve o que ainda falta.

## Pesquisar na internet

Um bloco de agente avulso pode usar a internet: em **O que ele pode fazer**, marque **Pesquisar na internet** (`WebSearch`) e **Abrir links** (`WebFetch`). O modelo pronto **Pesquisar e analisar** (categoria Pesquisa) já vem montado assim:

1. o **Pesquisador** só busca e lê páginas, e entrega os dados com link e data;
2. o **Analista** compara, calcula e escreve `relatorio-pesquisa.md` na pasta de trabalho;
3. o **Checador** abre as fontes e confere as afirmações principais. Se algo não bate, volta ao pesquisador com o que falta (até 3 voltas).

Nenhum dos três roda comandos. Só o analista pode criar e editar arquivos, e as instruções dele mandam mexer apenas no relatório. Para um projeto com código, rode numa pasta separada ou com "Isolar em um worktree git". As buscas usam as ferramentas do Claude Code, então valem para agentes do Claude. Para um agente salvo que pesquisa, veja [Projetos e agentes](projetos-e-agentes.md#pesquisar-na-internet).

## Pacotes .malha

Um pacote `.malha` é um arquivo JSON para mandar a alguém (ou guardar) com pipelines e tudo o que eles usam: os agentes salvos, as lições de cada um (e das etapas) e as ferramentas externas. **Nunca leva segredos** (das ferramentas vão só os nomes das chaves) nem pastas do seu computador.

- **Exportar:** **Exportar pacote…** na barra lateral (o pipeline aberto), **Exportar** no agente (Agentes → Editar) ou **Exportar o projeto** (Projetos: todos os pipelines e agentes dele).
- **Importar:** **Importar pacote…** ou arraste o arquivo `.malha` para a janela. Antes de importar, uma prévia mostra:
  - os pipelines;
  - os agentes (os de mesmo nome que você já tem são reaproveitados, ganhando as lições que faltam);
  - as ferramentas, com o comando que cada uma roda e as chaves que vão pedir;
  - avisos: ferramentas que rodam programas no seu computador ("só importe de quem você confia") e agentes no modo Automático.
- Os agentes novos trabalham na pasta que você escolher (e entram no projeto em uso). Os pipelines viram arquivos em `Documentos\Malha` e aparecem em **Meus pipelines**. Um pipeline só já abre no editor.
- **Chaves:** uma ferramenta que chega sem os valores fica marcada em Ferramentas ("preencha … antes de usar"), e uma execução que a usa não começa até você preencher.

## Veja também

- [Atividades](app.md#atividades): até 4 execuções ao mesmo tempo.
- [Linha do tempo](app.md#linha-do-tempo): tudo o que aconteceu no projeto.
- [CLI `malha`](desenvolvimento.md#cli-malha): validar e rodar pipelines pelo terminal.
