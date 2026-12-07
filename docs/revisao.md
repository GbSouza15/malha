# Revisão e GitHub

A área **Revisão** (no grupo Avançado) mostra o que mudou no código e quem fez cada trecho. Dela saem o merge, o pull request e a revisão de PRs de outras pessoas. A área **Tickets** transforma issues do GitHub em pull requests. Os detalhes de git estão na [arquitetura, seção 8](arquitetura-detalhada.md#8-isolamento-com-git).

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Ver o que mudou

O diff vem arquivo por arquivo e trecho por trecho: verde é o que entrou, vermelho o que saiu, com a palavra exata que mudou destacada dentro da linha. Dá para ver em visão unificada ou lado a lado.

- **Cores do código:** o diff usa o Shiki (o motor de cores do VS Code), carregado sob demanda. Cada linguagem só é carregada na primeira vez que aparece.
- **Quem fez cada trecho:** os commits que o Malha faz para uma etapa levam *trailers* (`Malha-Agent`, `Malha-Step`, `Malha-Run`). Por isso o trecho aparece com o agente e a etapa ("Dev · etapa dev"), mesmo com a sua identidade no git. Qualquer outro commit é de uma pessoa, pelo autor do git: **Você**, se o e-mail for o seu, ou o nome da pessoa do time. A autoria vem do `git blame` (linhas adicionadas) e do `git blame --reverse` (quem tirou cada linha removida).

## Trabalho dos agentes

Aqui aparecem as execuções isoladas (worktree) que ainda não foram integradas nem descartadas. O painel da execução tem **Revisar mudanças**.

- **Marcar revisado** um trecho.
- **Rejeitar** um trecho: desfaz só ele na branch da execução, como um commit seu.
- **Comentar** para o agente. **Pedir ajuste** roda a etapa de novo no mesmo worktree com os comentários como tarefa. O trecho novo sai assinado pelo agente e a revisão atualiza sozinha.
- **Integrar** faz o merge na sua branch.

## Comparar branches

Escolha um repositório e duas branches (a de um colega contra a `main`, por exemplo). A Revisão mostra o que a branch tem desde que se separou do destino, como num pull request, com quem fez cada trecho.

## Merge com resolução de conflitos

Em **Comparar branches**, **Fazer merge** (ou **Integrar** uma execução que deu conflito) abre o merge.

- O merge acontece numa cópia temporária: um worktree destacado na branch de destino, com `git merge-tree` para a prévia. A sua pasta e a sua branch só mudam ao **concluir**.
- Cada conflito aparece em três colunas: a sua versão, a base e a da outra branch. Escolha uma, as duas, ou escreva o resultado, bloco a bloco ou no arquivo inteiro.
- **Resolver com agente** deixa um agente juntar as duas versões. Você confere e aprova.
- Ao concluir, a branch avança por fast-forward (se estiver aberta numa pasta; o git recusa se houver mudanças locais no caminho) ou só a referência muda.
- A ponta antiga fica em `refs/malha/backup/…`, e **Desfazer o merge** volta para ela.

## Pull request

Com o [GitHub CLI](https://cli.github.com) instalado e conectado, **Pull request** envia a branch para o `origin` e abre o PR com a descrição montada pela revisão: resumo, quem fez cada arquivo e a lista de arquivos.

## Revisar PRs de outras pessoas

Em **Revisão → Pull requests** aparecem os PRs abertos do repositório, pelo GitHub CLI. **Revisar** baixa o PR (inclusive de fork, pela ref `pull/N/head`) e mostra o diff como qualquer revisão do Malha, com quem do time fez cada trecho.

- **Primeira revisão por um agente:** o Revisor do Malha ou um agente seu lê o PR numa cópia só de leitura, na versão do PR. A sua pasta não muda, e a cópia é apagada no fim. Ele devolve um resumo, uma sugestão (aprovar, pedir mudanças ou só comentar) e comentários por linha, com gravidade. Os comentários aparecem nos trechos, e os importantes e de atenção já vêm marcados para ir.
- **A sua revisão:** comente os trechos você mesmo, escreva o texto geral (o resumo do agente entra como começo) e escolha **Só comentar**, **Aprovar** ou **Pedir mudanças**.
- **Enviar ao GitHub** manda tudo numa revisão, com os comentários presos às linhas. O que o agente apontou fora do diff vai no texto.
- A revisão entra na [linha do tempo](app.md#linha-do-tempo).

## Tickets

**Tickets** (no grupo Avançado) mostra as issues abertas do repositório do projeto em uso, pelo GitHub CLI. Você marca as issues e escolhe:

- **quem resolve:** um agente seu que edita arquivos, ou o Dev do Malha;
- **quando terminar:**
  - **Abrir um PR para eu revisar:** o PR fica aberto. Dá para revisar no GitHub ou em **Revisão** no Malha (a cópia continua lá).
  - **Subir sozinho se os testes passarem:** se os testes do projeto rodaram e passaram (e nenhuma verificação falhou), o PR é mesclado (squash) e a branch remota é apagada. Sem testes que o Malha consiga rodar, ou com algo falhando, o PR fica aberto e o ticket diz por quê.

Como cada ticket roda:

1. numa cópia isolada (worktree), então vários rodam juntos, até o limite de [Atividades](app.md#atividades);
2. o agente resolve;
3. a verificação roda testes, tipos e lint e compara com antes; se piorar, o agente corrige (até 3 vezes);
4. o Malha faz o commit, envia a branch e abre o PR com `Closes #N`, o resumo do agente e o resultado da verificação.

O andamento de cada issue fica guardado, e PRs e merges entram na linha do tempo. Depois de um merge sozinho, rode `git pull` na sua pasta para trazer a mudança.

## Conectar o GitHub

O Malha não guarda token do GitHub: tudo passa pelo `gh`. Em **Configurações → GitHub (opcional) → Conectar o GitHub (passo a passo)** (ou pelo próprio botão de pull request, se ainda não estiver pronto), o assistente:

1. instala o GitHub CLI pelo winget (ou leva ao site);
2. faz o login pelo navegador com o código de uso único (`gh auth login --web`);
3. configura o git para essa conta (`gh auth setup-git`).
