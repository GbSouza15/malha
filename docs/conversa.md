# Conversa e time

A **Conversa** é a tela principal do Malha: um chat de grupo com o time do projeto. Você pede, o time trabalha na pasta do projeto e a resposta mostra o que mudou. Como isso funciona por dentro está na [arquitetura, seção 9](arquitetura-detalhada.md#9-conversa-e-time).

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Sessões, abas e tela dividida

Cada conversa ativa de um projeto é uma **sessão**. A barra da esquerda mostra os projetos e, em cada um, as sessões mais recentes (até 8), com:

| Marca | Estado |
|---|---|
| ponto pulsando | **trabalhando**: um pedido está rodando |
| triângulo | **precisa de você**: uma permissão ou aprovação está esperando a sua resposta |
| ✓ | **pronta** para o próximo pedido |

Cada linha mostra também quem conversa com você, há quanto tempo a sessão mudou e a branch, quando ela trabalha numa cópia própria (worktree). Clicar numa sessão de outro projeto troca de projeto e abre aquela sessão.

**Abas da sessão:**

- **Conversa:** o chat com o time. Sozinha, mostra ao lado quem está trabalhando agora.
- **Código:** primeiro **Tudo nesta sessão**, o diff da sessão inteira para [revisar como num PR](#revisão-no-diff-e-git-da-sessão). Depois, o que cada pedido mudou, do mais novo ao mais antigo, com o **Desfazer este pedido** de cada um.
- **Terminal:** o [terminal e o app do projeto](#terminal-e-app-do-projeto).
- **Navegador:** o [navegador embutido](conectores.md#navegador). Abre sozinho, ao lado da conversa, quando um agente começa a usá-lo.

O botão **Dividir** (no fim da barra de abas) põe a conversa à esquerda e a aba escolhida à direita. Os botões de Terminal e Navegador no topo da conversa abrem a aba já dividida. A escolha fica guardada.

A **engrenagem** ao lado do projeto, na barra, abre o time, as regras, o navegador, as conferências e a [memória do projeto](projetos-e-agentes.md#memória-do-projeto).

**Atalhos:** `Ctrl T` começa uma sessão nova no projeto aberto. `Ctrl 1` a `Ctrl 9` abrem a sessão daquele número, na ordem da barra (o número aparece ao passar o mouse). A paleta (`Ctrl K`) também tem **Nova sessão** e **Dividir a tela**.

## O time

O Malha não traz agentes prontos: cada pessoa cria os seus.

- **Sem time montado:** quem conversa com você é a própria IA (Claude ou Codex, a fonte escolhida em Configurações). Ela edita, testa e decide o tamanho do trabalho (pergunta, mudança pequena, tarefa grande).
- **Agentes do projeto:** os [agentes salvos](projetos-e-agentes.md#agentes) ligados a este projeto entram no time e a IA os chama quando vale a pena.
- Cada projeto pode montar o próprio time: quem conversa com você (marcado com a coroa) e os membros, a IA ou agentes salvos. Times antigos com o Organizador ou o Revisor prontos ficam só com o resto.
- A revisão de PR usa um revisor interno do Malha, só de leitura; ele não entra no time.
- Uma mensagem que começa com `@nome` vai direto ao agente citado, que responde sozinho e continua a própria memória.
- Todos recebem o `CLAUDE.md` do projeto (com as regras), a [memória do projeto](projetos-e-agentes.md#memória-do-projeto) e as próprias [lições](projetos-e-agentes.md#lições-por-agente).

## Escrever para o time

- **Falar durante:** mande mensagem enquanto quem conversa com você trabalha. Ela entra no próximo passo dele, na mesma sessão. Um recado para outro agente do time entra na próxima vez que ele for chamado.
- **`@` arquivos e pessoas:** `@` sugere pessoas do time e arquivos do projeto.
- **Prints:** cole (`Ctrl V`) ou arraste uma imagem; ela vira anexo do pedido.
- **Memória entre pedidos:** cada agente continua a sessão do pedido anterior.
- **Conversa compactada:** como em qualquer IA, quando a sessão passa de perto de 150 mil tokens, o começo vira um resumo e a conversa segue na mesma sessão. A resposta mostra a linha "Compactou a conversa · 133 mil → 45 mil tokens". O limite é o mesmo no Claude Code (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`) e no Codex (`model_auto_compact_token_limit`). Se um arquivo ou saída enorme enche a conversa de novo logo depois de cada compactação, o pedido para com essa explicação.
- **Continuar de onde parou:** um pedido que falhou, ou que ficou sem resposta porque o app fechou, oferece retomar com o texto original.

### Comandos

| Comando | O que faz |
|---|---|
| `/regra <texto>` | Anota uma regra que o time segue, em `## Regras do time` no `CLAUDE.md` do projeto |
| `/para` | Para o que o time está fazendo |
| `/nova` | Começa outra conversa |
| `/fundo <pedido>` | Manda o pedido para o segundo plano, numa cópia própria |
| `/ajuda` | Mostra o que dá para escrever |

Quando a sua mensagem parece corrigir o time ("não use…", "sempre…"), o Malha propõe guardar a correção como regra.

## Recibo e desfazer

A Conversa trabalha **direto na pasta do projeto**. Ela só ganha um worktree próprio quando outra execução já usa a mesma pasta.

- **Ponto de restauração:** antes de cada pedido, o Malha fotografa a pasta numa referência git própria (`refs/malha/restore/<runId>`). HEAD, índice e branches não mudam. Fora de um repositório git não há ponto de restauração.
- **Diff na mensagem:** a resposta mostra o que aquele pedido mudou.
- **Desfazer este pedido:** volta só os arquivos que o pedido mudou e que não mudaram de novo depois. Arquivos criados por ele são apagados. Os que mudaram depois ficam, com aviso.
- **Recibo:** cada resposta guarda a duração. Se você ligar as **conferências** no projeto, o Malha roda tipos, lint e testes depois da resposta (em sequência, até 5 minutos cada) e compara com o recibo anterior: "consertou", "quebrou" ou "igual". Elas vêm desligadas porque rodam scripts do repositório. Um novo pedido ou o desfazer param as conferências em andamento.
- **Revisão quando vale a pena:** com um agente revisor no time, uma mudança grande (150+ linhas ou 8+ arquivos) ganha o botão **Pedir revisão a …**.
- **Custo à vista:** o cabeçalho mostra quanto a conversa já gastou e uma dica de economia por vez (pedido que leu 200 mil tokens ou mais, pedido de US$ 1 ou mais num modelo grande, conversa com 12+ respostas).
- **Lições no repositório:** "Levar as lições para o repositório" escreve as lições ligadas de cada membro em `## Lições do time` no `CLAUDE.md`, para irem com o código.

## Segundo plano e pull request

- **`/fundo <pedido>`** cria uma conversa com worktree e branch próprios e manda o pedido sem trocar de tela. A faixa **Em segundo plano** mostra o andamento e o entalhe avisa no fim. Exige git.
- **Abrir pull request** faz o commit e `gh pr create` da branch da conversa contra a branch atual do repositório.
- Depois, a conversa mostra o CI e os comentários de linha do PR. **Mandar CI e comentários** junta o log das checagens que falharam (até 5) e os comentários e manda ao time, marcados como texto de fora. **Enviar mudanças ao PR** faz commit e `git push`.
- Para usar o GitHub, conecte o GitHub CLI: veja [Conectar o GitHub](#conectar-o-github).

## Revisão no diff e git da sessão

Na aba **Código**, **Tudo nesta sessão** mostra o diff de tudo o que a sessão mudou: com worktree, desde a base da branch; direto na pasta, desde o ponto de restauração do primeiro pedido.

- **Comentar uma linha:** passe o mouse na linha e clique no balão. O comentário fica embaixo dela. Linhas removidas também aceitam comentário.
- **Mandar para …** junta todos os comentários num pedido só ao líder, com arquivo, linha e trecho de cada um. Se o time estiver trabalhando, o pedido vai para o campo da Conversa e você envia como recado.
- **Commit**, **Enviar (push)** e **Abrir PR**, quando a sessão tem branch própria. A linha de estado diz quantos arquivos estão sem commit, quantos commits a branch tem e se já foi enviada. O PR aberto mostra o CI e os comentários logo abaixo.

## Terminal e app do projeto

- **Rodar o app** detecta o comando: o script `dev`, `start`, `serve` ou `preview` com o gerenciador do projeto, `manage.py runserver`, `cargo run` ou `go run .`. Guarda as últimas 1000 linhas. A primeira URL local que aparece vira botão (só URLs locais abrem no navegador).
- **Terminal:** um terminal de verdade (ConPTY + xterm), com o PowerShell (o `pwsh`, se instalado) na pasta do projeto. Abra quantos quiser (até 16), em abas.
- **Agente:** abre o Claude Code, o Codex, o Gemini CLI ou o Aider no seu próprio terminal. O menu mostra só os que estão no PATH. Com **Cada agente na própria cópia (worktree)**, o agente trabalha numa branch `malha/<agente>-…` e não esbarra no seu trabalho nem no de outro agente. No fim, **Integrar ao projeto** faz o merge na branch atual e apaga a cópia; **Descartar a cópia** joga fora.
- **Estado:** o ponto da aba pulsa enquanto o agente produz saída e para quando ele fica quieto ("talvez esperando você"). Com a janela fechada ou em segundo plano, um agente que trabalhou e parou gera uma notificação.
- **Mandar para …** envia as últimas 80 linhas do terminal (ou do app) ao líder do time, marcadas como texto de fora.
- Fechar o Malha encerra os terminais. As cópias dos agentes que você não integrou ficam no disco, com a branch.
- **VS Code:** um botão abre a pasta do projeto no VS Code.

## Primeiro uso

Sem projeto, a Conversa pede a pasta e cria o projeto com o nome dela. Se a IA ainda não está configurada, ela aponta para as [configurações](provedores.md).

## Conectar o GitHub

O Malha não guarda token do GitHub: tudo passa pelo `gh`. Em **Configurações → GitHub (opcional) → Conectar o GitHub (passo a passo)** (ou pelo próprio botão de pull request, se ainda não estiver pronto), o assistente:

1. instala o GitHub CLI pelo winget (ou leva ao site);
2. faz o login pelo navegador com o código de uso único (`gh auth login --web`);
3. configura o git para essa conta (`gh auth setup-git`).
