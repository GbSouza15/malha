# O app no dia a dia

Telas e recursos que valem para o app todo: a tela de início, várias execuções ao mesmo tempo, a linha do tempo, o entalhe no alto da tela, o idioma e a aparência.

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Tela de início

O app abre numa tela calma, como a nova aba do navegador: a foto do dia do Bing de fundo, o relógio, uma busca para abrir pipelines e agentes e uma linha discreta com o gasto estimado do Claude pelo preço da API.

- A foto vem da Microsoft e fica guardada no computador, uma por dia. Sem internet, fica um fundo escuro.
- O botão ao lado do crédito passa para a próxima foto.
- A engrenagem liga ou desliga o movimento lento da foto, escolhe o que aparece e se o app abre nela.
- O logo do menu volta para ela. A janela e o instalador usam a mesma marca como ícone.

## Paleta de comandos

`Ctrl K` (ou **Procurar…** na barra lateral) abre a paleta: vá para qualquer tela, troque de projeto ou abra o navegador, o e-mail e as configurações. A barra lateral pode ser recolhida para mostrar só os ícones.

## Atividades

Até **4 execuções** rodam juntas: pipelines, conversas com agentes, o mapeador de projetos, ajustes da revisão e gatilhos. **Atividades** (barra lateral, com a contagem) mostra cada uma: a etapa trabalhando, a última linha, o tempo, o custo e a pasta, com **Ver** e **Parar**. As que terminaram nesta sessão ficam embaixo, com o relatório.

- **Uma por pasta:** duas execuções nunca mexem na mesma pasta (nem uma dentro da outra) ao mesmo tempo, porque uma estragaria o trabalho da outra. Para rodar duas no mesmo repositório, marque **Isolar em um worktree git**: cada execução ganha a sua cópia. Concluir um merge e integrar um worktree também esperam quem estiver trabalhando ali.
- **A tela mostra uma:** o canvas, o painel e a conversa acompanham uma execução; as outras seguem por trás. **Ver** traz uma para a tela (abre o pipeline dela, ou a conversa do agente). **Executar** continua disponível durante uma execução (vira **Executar outra**).
- **Nenhum pedido se perde:** aprovações e permissões de qualquer execução aparecem na hora, com o nome da execução quando ela não é a da tela. A contagem em Atividades fica laranja quando alguma espera você.

## Linha do tempo

**Linha do tempo** (no grupo Avançado) mostra, dia a dia, tudo o que aconteceu no projeto em uso (ou em todos):

- execuções, com a tarefa, as etapas, os arquivos mudados, a duração, o custo e quem disparou (você, um gatilho ou uma conversa);
- aprovações: aprovou, devolveu ou reprovou, com o comentário;
- código: integrar ou descartar um worktree, merge e desfazer merge, pull request (com o link) e trecho rejeitado na revisão;
- lições guardadas e a memória do projeto mapeada ou editada;
- usos de Ações, e-mails enviados e comandos do terminal.

No alto ficam os totais do período (execuções, falhas, gasto, aprovações, correções, lições e entregas). Dá para filtrar por tipo e período e buscar. **Exportar CSV** grava o que está na tela numa planilha.

As decisões de aprovação viram o evento `gate.decided` da execução. O que acontece fora das execuções fica numa tabela `audit` do banco do app (só no Malha). Execuções antigas, de antes disso, aparecem sem as aprovações.

## Entalhe

O Malha mostra um entalhe no alto da tela, como o recorte do iPhone: uma pílula preta, do tamanho do que mostra, sempre por cima, que não rouba o foco de ninguém. O resto da janela do entalhe é transparente e deixa o clique passar para o que está atrás.

- **Pílula compacta:** a marca do Malha animada e uma linha do que mais importa agora: um pedido esperando você ("Dev quer usar Bash"), o login expirado, a etapa que está rodando com o tempo, ou "Malha". Com música tocando e nada mais acontecendo, ela vira o player: capa, título, pausar e próxima.
- **Fora do caminho:** quando a janela da frente ocupa o alto da tela (o navegador maximizado, com as abas lá em cima, ou o próprio Malha), o entalhe vira uma faixa fina na borda, que abre quando você para o mouse nela. Com um app em tela cheia (jogo, vídeo), some.
- **O personagem é a marca do Malha** (a trama 2×2), em linhas claras, animada pelo humor: parada, os pontos respiram; trabalhando, os pontos giram pela trama; esperando você, fica âmbar e dá pulinhos; terminou bem, dá uma volta; falhou, fica vermelha; com música, as linhas dançam; depois de 3 minutos sem nada, cochila.
- **Passando o mouse**, ele abre com:
  - **Música:** capa, título, artista e o app (Spotify, YouTube no navegador, qualquer player que apareça nos controles de mídia do Windows), com voltar, tocar/pausar e avançar. Não precisa de conta nem de chave: usa os controles de mídia do próprio Windows.
  - **Execuções:** o que está rodando, em qual etapa, há quanto tempo e quantos tokens.
  - **Pedidos esperando você:** aprovações e permissões com **Permitir/Negar** (ou **Aprovar/Reprovar**) ali mesmo. Quando chega um pedido, o entalhe abre sozinho por alguns segundos. Responder no entalhe fecha o pedido na janela também, e vice-versa.
  - **Limites e gasto:** as janelas da assinatura do Claude e do Codex, o gasto de hoje e o aviso de login expirado com **Entrar de novo**.
  - **Atalhos:** abrir o Malha, novo pipeline, agentes, atividades e uso, numa fileira.
- **Bandeja:** com o entalhe ligado, fechar a janela só esconde o Malha (as execuções continuam e o entalhe acompanha). O ícone perto do relógio abre o Malha, liga e desliga o entalhe e tem **Sair**.

Liga e desliga nas **Configurações** ("Entalhe no alto da tela") ou pela bandeja. Por baixo: uma janela própria (`notch.html`), um PowerShell que fica rodando com o app para ler a música e ver a tela cheia (sem instalar nada), e o processo principal decide, pela posição do cursor, quando o desenho pega o mouse.

## Idioma

A interface está em português do Brasil ou em inglês: **Configurações → Idioma · Language** (a janela recarrega).

- Os textos ficam no código em português e as traduções em `apps/desktop/src/renderer/src/locales/en/`.
- O teste `lib/i18n.test.ts` acusa qualquer texto sem tradução.
- Mensagens que vêm do processo principal e do motor (erros, relatórios dos agentes) continuam em português.

## Aparência

Em **Configurações → Aparência**: **Padrão** ou **Terminal (ASCII)**, o mesmo app com linhas finas, selos `[ ok ]`, barras em blocos e spinner de terminal, inclusive no entalhe.
