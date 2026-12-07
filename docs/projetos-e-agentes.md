# Projetos, agentes e lições

Um projeto junta a pasta de uma aplicação, os agentes e pipelines dela e uma memória que todo agente recebe. Os agentes salvos podem ser chamados na Conversa, nos pipelines e nos tickets. As lições guardam o que você corrigiu.

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Projetos

Um **projeto** é um espaço de trabalho por aplicação: a pasta dela (normalmente um repositório git), os agentes e pipelines dela e a **memória do projeto**. A área **Projetos** cria e mostra os projetos. O seletor no topo da barra lateral escolhe o projeto em uso, ou **Todos os projetos**, que mostra tudo.

- **O que é de cada projeto:** agentes e pipelines têm a marca do projeto. Um agente novo nasce no projeto em uso, na pasta dele. Um pipeline salvo com um projeto em uso passa a ser dele. Execuções, Revisão e Gatilhos são do projeto pela pasta: o que roda dentro da pasta do projeto é dele. Agentes sem projeto são **gerais** e aparecem em todos.
- **Apagar um projeto** não apaga nada além dele: os agentes viram gerais, e os pipelines e o histórico continuam.
- **Exportar o projeto** gera um pacote `.malha` com todos os pipelines e agentes dele: veja [pacotes .malha](pipelines.md#pacotes-malha).

## Memória do projeto

- **Mapear o projeto** roda um agente que só lê o repositório (Read, Glob, Grep) e escreve um resumo em Markdown: o que é, tecnologias, estrutura, comandos, convenções e cuidados.
- Todo agente que trabalha na pasta do projeto recebe esse resumo no fim das instruções (até 12 mil caracteres).
- Dá para editar à vontade. **Atualizar a memória** manda o mapeador conferir só o que mudou desde o último mapeamento (commits e arquivos).
- A memória fica só no Malha (no banco do app), não no repositório.

## Agentes

A área **Agentes** cria agentes e conversa com eles.

- Cada agente tem nome, avatar, propósito, assinatura (Claude ou Codex), modelo, modo de trabalho e pasta.
- O avatar é um objeto real do universo: planetas, luas, estrelas, o buraco negro M87*, galáxias, nebulosas ou um cometa, feitos com texturas e fotos reais da NASA, ESA, ESO e Solar System Scope, embutidas no app. Ele gira mais rápido quando o agente trabalha. Os créditos ficam nas Configurações.
- Por baixo, um agente é um pipeline de conversa pequeno (chat → agente): usa as mesmas conversas, memória, permissões na conversa, worktree opcional e relatório.
- Um agente do Codex também pode entrar no canvas (`"provider": "codex"`), mas não pede permissão no meio do trabalho nem chama outros blocos.
- Assinaturas (Claude Code e Codex) só funcionam no uso pessoal (`dist:personal` ou `MALHA_ALLOW_CLAUDE_CODE=1`). O app de distribuição usa a API key ou outro provedor. Veja [Provedores](provedores.md).
- **Exportar** (em Agentes → Editar) gera um pacote `.malha` com o agente e as lições dele.
- Ferramentas MCP se ligam a um agente em **Agentes → Editar**: veja [Ferramentas MCP](conectores.md#ferramentas-mcp).

### Pesquisar na internet

Na área Agentes, crie um agente (a sugestão **Pesquisa na internet** já vem pronta) e deixe marcado **Pode pesquisar na internet**.

- Ele faz buscas e lê páginas sozinho, sem perguntar, mesmo em "Só ler" ou "Me perguntar", e continua sem poder mudar nada no computador.
- Agentes novos já nascem com a opção ligada. Nos agentes criados antes dela, marque-a em **Editar**.
- Uma etapa de pipeline que chama esse agente também pesquisa.
- Por enquanto vale só para agentes do Claude.

Para pesquisar num pipeline montado à mão, veja [Pipelines → Pesquisar na internet](pipelines.md#pesquisar-na-internet).

## Lições por agente

O que você corrige vira regra para o agente nas próximas vezes.

| Onde | Como |
|---|---|
| Na aprovação | Ao devolver o trabalho de um agente (ou reprovar com um pedido), marque **Guardar como lição de …**. A escolha fica lembrada. |
| Na revisão | Ao comentar um trecho, marque **Virar lição de …**. |
| À mão | Em **Agentes → Editar** (seção **Lições**) para um agente salvo, ou no painel da etapa para um agente avulso do pipeline. |

- Cada lição é do agente salvo (vale em todo pipeline e conversa que o usa) ou, num agente avulso, daquela etapa do pipeline.
- As lições ligadas vão no fim das instruções do agente, as mais novas primeiro (até 30, cerca de 6 mil caracteres).
- Dá para editar, desligar ou apagar. Apagar um agente apaga as lições dele.
- Ficam só no Malha. Para levá-las ao repositório, use "Levar as lições para o repositório" na [Conversa](conversa.md#recibo-e-desfazer).
