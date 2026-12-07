# Agentes, projetos e lições

Um projeto é a pasta de uma aplicação, o time dela e uma memória que todo agente recebe. Os agentes você configura em **Agentes**. As lições guardam o que você corrigiu.

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Agentes

A área **Agentes** (embaixo, na barra da esquerda) cria e configura agentes.

- Cada agente tem nome, avatar, propósito (as instruções), assinatura (Claude ou Codex), modelo, modo de trabalho e projeto.
- **Ferramentas MCP** se ligam na configuração do agente. O cadastro delas fica em **Agentes → Ferramentas**: veja [Ferramentas MCP](conectores.md#ferramentas-mcp).
- **No time:** na engrenagem do projeto, escolha quem conversa com você (a coroa) e quem entra no time. Um agente salvo com "Dev", "Organizador" ou "Revisor" no nome entra no lugar do papel padrão.
- O avatar é um objeto real do universo: planetas, luas, estrelas, o buraco negro M87*, galáxias, nebulosas ou um cometa, feitos com texturas e fotos reais da NASA, ESA, ESO e Solar System Scope, embutidas no app. Ele gira mais rápido quando o agente trabalha. Os créditos ficam nas Configurações.
- Assinaturas (Claude Code e Codex) só funcionam no uso pessoal (`dist:personal` ou `MALHA_ALLOW_CLAUDE_CODE=1`). O app de distribuição usa a API key ou outro provedor. Veja [Provedores](provedores.md).

### Pesquisar na internet

Crie um agente (a sugestão **Pesquisa na internet** já vem pronta) e deixe marcado **Pode pesquisar na internet**.

- Ele faz buscas e lê páginas sozinho, sem perguntar, mesmo em "Só ler" ou "Me perguntar", e continua sem poder mudar nada no computador.
- Agentes novos já nascem com a opção ligada.
- Por enquanto vale só para agentes do Claude.

## Projetos

Um **projeto** é a pasta de uma aplicação (normalmente um repositório git), o time dela e a **memória do projeto**. O **+** em **Sessões** adiciona um projeto; a engrenagem ao lado dele abre o time, as regras, o navegador, as conferências e a memória do projeto.

- **O que é de cada projeto:** agentes têm a marca do projeto. Agentes sem projeto são **gerais** e aparecem em todos. As sessões são do projeto pela pasta.
- **Tirar um projeto** não apaga nada além dele: os agentes viram gerais e o histórico continua.

## Memória do projeto

- Na engrenagem do projeto, **Mapear o projeto** roda um agente que só lê o repositório (Read, Glob, Grep) e escreve um resumo em Markdown: o que é, tecnologias, estrutura, comandos, convenções e cuidados.
- Todo agente que trabalha na pasta do projeto recebe esse resumo no fim das instruções (até 12 mil caracteres).
- Dá para editar à vontade. **Atualizar a memória** manda o mapeador conferir só o que mudou desde o último mapeamento (commits e arquivos).
- A memória fica só no Malha (no banco do app), não no repositório.

## Lições por agente

O que você corrige vira regra para o agente nas próximas vezes. Escreva as lições em **Agentes → (o agente) → Lições**.

- As lições ligadas vão no fim das instruções do agente, as mais novas primeiro (até 30, cerca de 6 mil caracteres).
- Dá para editar, desligar ou apagar. Apagar um agente apaga as lições dele.
- Ficam só no Malha. Para levá-las ao repositório, use "Levar as lições para o repositório" na [Conversa](conversa.md#recibo-e-desfazer).
- Para regras do time inteiro, use `/regra` na conversa: ela vai para o `CLAUDE.md` do projeto.
