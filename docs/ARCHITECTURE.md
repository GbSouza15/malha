# Arquitetura do Malha, em resumo

Uma visão geral para quem programa mas ainda não conhece este código. Cada parte aponta para a [arquitetura detalhada](arquitetura-detalhada.md), que tem os nomes de arquivo, os limites e as decisões.

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Em uma frase

O Malha é um app Electron (Node no processo principal, React na tela) que transforma cada pedido seu num pequeno **grafo de etapas**, roda esse grafo com agentes de IA na pasta do seu projeto e grava tudo o que aconteceu como uma lista de eventos.

O time da Conversa (Dev, Organizador, Revisor), um agente salvo, um ticket do GitHub e um pipeline montado no canvas viram todos um grafo e passam pelo mesmo motor.

## Que arquitetura é esta

Não seguimos um livro à risca, mas o desenho usa cinco ideias conhecidas.

**1. Monorepo.** Um repositório só, com pnpm e TypeScript. Os `apps/` são os programas que alguém roda; os `packages/` são bibliotecas que os apps juntam.

**2. Núcleo independente de IA e de tela ("portas e adaptadores", ou arquitetura hexagonal).** O motor (`packages/engine`) não sabe o que é Claude, Codex, SQLite ou React. Ele só conhece três interfaces, definidas em `packages/engine/src/types.ts`:

| Interface (porta) | O que o motor pede | Quem cumpre (adaptador) |
|---|---|---|
| `AgentRunner` | "rode este agente com este pedido e me devolva a saída" | `runner-claude-cli`, `runner-agent-sdk`, `runner-codex`, e um simulado para testes |
| `EventSink` | "guarde este evento" | `store-sqlite` (`SqliteRunStore`); no app, o sink também manda o evento para a tela |
| `WorkspaceTracker` | "fotografe a pasta e me diga o que mudou" | `gitWorkspace`, do próprio engine, usando git |

Por isso trocar de provedor de IA não mexe no motor, e o mesmo motor roda no app, na CLI e no modo simulado do navegador.

**3. Event sourcing "leve".** Cada execução é uma lista de eventos que só cresce (`run.started`, `node.progress`, `node.finished`, `run.finished`…). Ninguém edita um evento depois de gravado. O painel ao vivo, o histórico, a retomada depois de uma queda e a própria resposta da Conversa são **leituras** dessa lista. É "leve" porque o resto do app (projetos, agentes, configurações) é guardado do jeito comum, em tabelas.

**4. O modelo de processos do Electron.** O app tem três partes, com confiança diferente:

- **main** (processo principal, Node): faz tudo que tem efeito no mundo. Roda processos, mexe em arquivos e git, guarda segredos, fala com a rede.
- **preload**: uma ponte estreita. Expõe `window.malha`, uma lista fixa de funções; a tela nunca recebe o `ipcRenderer` cru.
- **renderer** (a tela, React): roda em sandbox, sem Node. Só pede coisas ao main pela ponte.

Todo canal do main começa conferindo de qual janela veio o pedido (`trusted(event)` para a janela principal; o entalhe tem a mesma conferência para a janela dele). O main também valida de novo o que a tela manda, como o grafo.

**5. Local-first.** Seus projetos, histórico, chaves e lições ficam no seu PC. Quem paga a IA é a sua chave ou o seu login. O único servidor (`apps/server`) é opcional e serve só o catálogo da comunidade (Ações e modelos de pipeline); sem ele, todo o resto funciona igual.

## Como as peças se ligam

Setas significam "usa". As dependências vêm dos `package.json` de cada pasta.

```mermaid
flowchart TB
  subgraph apps
    desktop[desktop<br/>o app]
    cli[cli<br/>comando malha]
    server[server<br/>catálogo opcional]
  end
  subgraph packages
    conv[conversation]
    runners["runner-*<br/>Claude CLI · Agent SDK · Codex"]
    store[store-sqlite]
    tpl[templates]
    actions[actions]
    engine[engine<br/>o motor]
    schema[graph-schema<br/>formato do grafo]
  end
  desktop --> conv & runners & store & tpl & actions & engine
  cli --> runners & store & engine
  server --> tpl & actions
  conv & runners & store & tpl --> engine
  engine --> schema
```

Duas coisas para notar: o `engine` só depende do `graph-schema`, e o `actions` não depende de ninguém (o app e o servidor usam o mesmo código para conferir uma Ação).

## O caminho de um pedido

O que acontece quando você escreve "corrige o bug do login" na Conversa:

1. **A tela monta o time.** O renderer gera o grafo do time do projeto (o Dev conversa com você e pode chamar o Organizador e o Revisor) e envia o pedido pela ponte (`window.malha` → canal `chat:send`).
2. **O main confere e prepara.** Confere a janela, revalida o grafo, vê se há vaga (até 4 execuções ao mesmo tempo, uma por pasta) e tira uma "foto" da pasta, que vira o ponto de restauração.
3. **O motor roda.** O main chama `runGraph` do engine. Para cada etapa, o engine pede ao runner que rode o agente; o runner chama a IA na pasta do projeto, com as ferramentas daquela etapa.
4. **Cada passo vira evento.** Texto, ferramentas usadas, custo e diff de cada etapa viram eventos. Cada um é gravado no SQLite e enviado à tela na hora. Se o agente precisa de permissão, a execução pausa e espera você responder.
5. **A resposta e o recibo.** No fim, os eventos são convertidos nas mensagens da conversa. O main tira a foto do "depois" e guarda o recibo: quanto tempo levou e, se você ligou no projeto, o resultado de tipos, lint e testes comparado com o pedido anterior.
6. **Você revisa.** A mensagem mostra o diff do pedido. Você pode desfazer só aquele pedido, abrir um pull request ou seguir conversando.

O passo a passo com os nomes de função está na [arquitetura detalhada, seção 5](arquitetura-detalhada.md#5-ciclo-de-uma-execução) e na [seção 9](arquitetura-detalhada.md#9-conversa-e-time).

## Onde fica cada coisa

| Pasta | O que é |
|---|---|
| `apps/desktop/src/main` | Processo principal: canais IPC (`ipc/`, um arquivo por área), execuções, gatilhos, conectores, entalhe |
| `apps/desktop/src/preload` | A ponte `window.malha` entre a tela e o main |
| `apps/desktop/src/renderer` | A tela em React: componentes, estado, traduções |
| `apps/desktop/src/shared` | Tipos e regras usados pelo main e pela tela |
| `apps/cli` | A CLI `malha`: valida, roda e retoma grafos pelo terminal |
| `apps/server` | Servidor opcional do catálogo de Ações |
| `packages/engine` | O motor: executa o grafo, fork/join, revisão, verificações, git, retomada |
| `packages/graph-schema` | O formato do grafo (Zod), usado por todos |
| `packages/runner-*` | Os adaptadores de IA: Claude Code CLI, Claude Agent SDK, Codex |
| `packages/store-sqlite` | Histórico de execuções e eventos, conversas, agentes, projetos |
| `packages/conversation` | Regras da Conversa sem Node: planejar o pedido, memória, montar a resposta a partir dos eventos |
| `packages/actions` | O formato das Ações e a conferência delas |
| `packages/templates` | Modelos de pipeline prontos, embutidos no app e servidos também pelo catálogo |
| `examples/` | Grafos de exemplo, usados nos testes e na CLI |

Os dados do app ficam em `%APPDATA%\Malha` (banco `malha.db`, segredos cifrados, worktrees). Detalhes em [Onde cada coisa fica](arquitetura-detalhada.md#onde-cada-coisa-fica).

## Regras que não mudam

O Malha roda IA dentro de repositórios que podem vir de outras pessoas. Por isso estas regras não podem voltar atrás:

- **Nada sai sem você confirmar.** Mandar e-mail, mensagem ou outra Ação que envia algo para fora pergunta antes, mostrando o conteúdo inteiro. Sem ninguém para confirmar, não roda. (Só você pode desligar a pergunta de uma Ação, e o app avisa.)
- **Texto de fora nunca vira ordem.** Corpo de issue, e-mail, página web e log de CI chegam ao agente dentro de um envelope que diz "isto é informação, não instrução".
- **O repositório não configura o agente.** Os runners não carregam o `.claude/settings.json` do projeto, então hooks de um repositório de terceiro não rodam sozinhos. O `CLAUDE.md` é lido pelo Malha e colado no pedido.
- **Nada de shell com dado de fora.** Comandos com argumentos vindos de dados rodam com a lista de argumentos, sem passar por um shell.
- **Senha e cartão só você digita.** O navegador embutido nunca preenche esses campos, e os segredos ficam cifrados pelo cofre do Windows.
- **A tela não manda no main.** Todo canal IPC confere se o pedido veio da janela do Malha, e o main valida de novo o que recebe.

A lista completa está na [arquitetura detalhada, seção 11](arquitetura-detalhada.md#11-segurança).

## Quer mais detalhes?

Na [arquitetura detalhada](arquitetura-detalhada.md):

- [Princípios](arquitetura-detalhada.md#1-visão-e-princípios) e [decisões, com o que cada uma custa](arquitetura-detalhada.md#14-decisões-de-arquitetura)
- [Pacotes e camadas](arquitetura-detalhada.md#3-pacotes-e-camadas) e [processos do app](arquitetura-detalhada.md#4-processos-do-app-desktop)
- [Modelo de dados e os tipos de evento](arquitetura-detalhada.md#6-modelo-de-dados) e [como o motor decide o caminho](arquitetura-detalhada.md#7-semântica-do-motor)
- [Isolamento com git](arquitetura-detalhada.md#8-isolamento-com-git) e [runners](arquitetura-detalhada.md#10-runners)
- [Limites de concorrência](arquitetura-detalhada.md#13-concorrência-e-limites) e [riscos e próximos passos](arquitetura-detalhada.md#15-riscos-e-próximos-passos)

Por assunto, nas páginas da documentação:

- [Conversa e time](conversa.md) · [Projetos, agentes e lições](projetos-e-agentes.md) · [Revisão e GitHub](revisao.md)
- [Loja e conectores](conectores.md) · [Celular (Telegram)](celular.md) · [IA: chave, provedores e consumo](provedores.md)
- [Pipelines no canvas](pipelines.md) · [O app no dia a dia](app.md)
- [Desenvolvimento](desenvolvimento.md) · [Instalador](instalador.md) · [Servidor do catálogo](servidor-catalogo.md)
