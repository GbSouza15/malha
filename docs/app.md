# O app no dia a dia

O que vale para o app todo: a paleta de comandos, vários pedidos ao mesmo tempo, o entalhe no alto da tela, o idioma e a aparência.

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Paleta de comandos

`Ctrl K` abre a paleta: troque de aba (Conversa, Código, Terminal, Navegador), de projeto ou de sessão, comece uma sessão nova, adicione um projeto, divida a tela ou abra Agentes e Configurações.

## Vários pedidos ao mesmo tempo

Até **4 pedidos** rodam juntos, cada um na sua sessão. A barra da esquerda mostra o estado de cada sessão: trabalhando, **precisa de você** ou pronta.

- **Uma por pasta:** dois pedidos nunca mexem na mesma pasta ao mesmo tempo, porque um estragaria o trabalho do outro. A segunda sessão no mesmo repositório ganha uma cópia própria (worktree). `/fundo` faz isso de propósito.
- **Nenhum pedido se perde:** permissões de qualquer sessão aparecem na hora, e a sessão fica marcada com **precisa de você** até você responder.

## Entalhe

O Malha mostra um entalhe no alto da tela, como o recorte do iPhone: uma pílula preta, do tamanho do que mostra, sempre por cima, que não rouba o foco de ninguém. O resto da janela do entalhe é transparente e deixa o clique passar para o que está atrás.

- **Pílula compacta:** a marca do Malha animada e uma linha do que mais importa agora: um pedido esperando você ("Dev quer usar Bash"), o login expirado, a etapa que está rodando com o tempo, ou "Malha". Com música tocando e nada mais acontecendo, ela vira o player: capa, título, pausar e próxima.
- **Fora do caminho:** quando a janela da frente ocupa o alto da tela (o navegador maximizado, ou o próprio Malha), o entalhe vira uma faixa fina na borda, que abre quando você para o mouse nela. Com um app em tela cheia (jogo, vídeo), some.
- **O personagem é a marca do Malha**, animada pelo humor: parada, respira; trabalhando, gira; esperando você, fica âmbar e dá pulinhos; terminou bem, dá uma volta; falhou, fica vermelha; com música, dança; depois de 3 minutos sem nada, cochila.
- **Passando o mouse**, ele abre com:
  - **Música:** capa, título, artista e o app (Spotify, YouTube no navegador, qualquer player que apareça nos controles de mídia do Windows), com voltar, tocar/pausar e avançar.
  - **Pedidos em andamento:** o que está rodando, em qual etapa, há quanto tempo e quantos tokens.
  - **Pedidos esperando você:** permissões com **Permitir/Negar** ali mesmo. Quando chega um pedido, o entalhe abre sozinho por alguns segundos. Responder no entalhe fecha o pedido na janela também, e vice-versa.
  - **Limites e gasto:** as janelas da assinatura do Claude e do Codex, o gasto de hoje e o aviso de login expirado com **Entrar de novo**.
  - **Atalhos:** abrir o Malha, nova sessão, agentes e configurações.
- **Bandeja:** com o entalhe ligado, ou com **Continuar com a janela fechada** (ligado por padrão, nas Configurações ou na bandeja), fechar a janela só esconde o Malha: os pedidos e os terminais continuam. O ícone perto do relógio mostra quantos estão trabalhando e quantos precisam de você, abre o Malha, liga e desliga o entalhe e tem **Sair**. Com a janela fechada ou fora de foco, uma notificação avisa quando uma sessão precisa de você, termina ou para com erro, e quando um agente do terminal para depois de trabalhar. Clicar na notificação abre a sessão.

Liga e desliga nas **Configurações** ("Entalhe no alto da tela") ou pela bandeja. Por baixo: uma janela própria (`notch.html`), um PowerShell que fica rodando com o app para ler a música e ver a tela cheia (sem instalar nada), e o processo principal decide, pela posição do cursor, quando o desenho pega o mouse.

## Idioma

A interface está em português do Brasil ou em inglês: **Configurações → Idioma · Language** (a janela recarrega).

- Os textos ficam no código em português e as traduções em `apps/desktop/src/renderer/src/locales/en/`.
- O teste `lib/i18n.test.ts` acusa qualquer texto sem tradução.
- Mensagens que vêm do processo principal e do motor (erros, relatórios dos agentes) continuam em português.

## Aparência

Em **Configurações → Aparência**: **Padrão** ou **Terminal (ASCII)**, o mesmo app com linhas finas, selos `[ ok ]`, barras em blocos e spinner de terminal, inclusive no entalhe.
