<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg">
    <img src="assets/logo.svg" alt="Malha" width="420">
  </picture>
</p>

<p align="center">Um time de agentes de IA que programa com você no Windows.</p>

<p align="center">
  <a href="LICENSE"><img alt="Licença Apache-2.0" src="https://img.shields.io/badge/licen%C3%A7a-Apache--2.0-blue"></a>
  <img alt="Plataforma Windows" src="https://img.shields.io/badge/plataforma-Windows-0078D6">
  <img alt="Feito com Electron" src="https://img.shields.io/badge/Electron-47848F?logo=electron&logoColor=white">
  <img alt="Feito com TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white">
</p>

<p align="center">
  <a href="https://github.com/GbSouza15/malha/releases"><b>Baixar</b></a> ·
  <a href="docs/README.md"><b>Documentação</b></a> ·
  <a href="docs/ARCHITECTURE.md"><b>Arquitetura</b></a>
</p>

---

## O que é

Você conversa com o time, e ele trabalha na pasta do seu projeto. Ele mostra o que mudou, roda os testes e pede sua confirmação antes de mandar algo para fora do computador.

Por baixo, cada pedido é um pipeline de agentes em grafo: os nós são agentes, comandos e aprovações, as arestas decidem o caminho e o estado é compartilhado. Quem quiser pode montar esses pipelines à mão num canvas.

O Malha é código aberto ([Apache 2.0](LICENSE)) e grátis. Não tem conta, plano nem limite. A IA é a sua: a sua API key da Anthropic, outro provedor ou modelos rodando no seu computador.

## Por que o Malha

- **Pede antes de agir fora do computador.** Enviar um e-mail, mandar uma mensagem ou clicar num site passa por você. Senha e cartão, só você digita.
- **Mostra o que fez.** Cada resposta traz o recibo do pedido: o diff, quanto tempo levou e, se você ligar, o resultado de tipos, lint e testes comparado com o pedido anterior.
- **Dá para desfazer.** Antes de cada pedido o Malha guarda um ponto de restauração. "Desfazer este pedido" volta os arquivos que ele mudou.
- **Feito para Windows e em português.** Instalador por usuário, sem administrador. A interface também está em inglês.
- **A IA é sua, e o app é grátis.** Nada passa por um servidor do Malha. Você paga só o seu provedor de IA, ou nada, com modelos locais pelo Ollama.

## Começar em 2 minutos

1. **Instale.** Baixe o `Malha-Setup-<versão>.exe` em [Releases](https://github.com/GbSouza15/malha/releases) e rode. O instalador não pede administrador. Sem certificado de assinatura, o Windows SmartScreen pode avisar "editor desconhecido" (veja [Instalador](docs/instalador.md)).
2. **Escolha a IA.** Em **Configurações → Fonte de IA**:
   - **Minha API key da Anthropic**: cole a chave e clique em **Testar** (não gasta créditos);
   - **Outro provedor**: OpenRouter, DeepSeek, Kimi, GLM ou qualquer endereço compatível com a API da Anthropic;
   - **Outro provedor → Ollama**: modelos abertos no seu computador, sem custo por uso (Ollama 0.14 ou mais novo).
3. **Escolha a pasta do projeto.** Na primeira vez, a **Conversa** pede a pasta e cria o projeto com o nome dela. Use um repositório git: é ele que permite o diff e o desfazer.
4. **Peça.** Escreva como pediria a uma pessoa: "Explique como este projeto está organizado", "Crie testes para o módulo de pagamento".

Detalhes de cada fonte de IA: [docs/provedores.md](docs/provedores.md).

## O que dá para fazer

### Sessões, abas e tela dividida
Cada conversa ativa é uma **sessão**. A barra da esquerda lista as sessões de todos os projetos com o estado de cada uma: trabalhando, **precisa de você** (uma permissão ou aprovação esperando) ou pronta. Cada sessão tem as abas Conversa, Terminal, App, Navegador, Mudanças e Time, e o botão **Dividir** põe a conversa ao lado de qualquer uma delas. → [Sessões](docs/conversa.md#sessões-abas-e-tela-dividida)

### Conversa e time
O **Dev** conversa com você, edita e testa. Ele chama o **Organizador** (planeja, só lê) numa tarefa grande e o **Revisor** numa mudança arriscada. Você pode mandar mensagem enquanto ele trabalha, citar `@arquivo`, colar um print e anotar regras com `/regra`. → [Conversa e time](docs/conversa.md)

### Recibo e desfazer
Cada resposta mostra o diff do pedido e a duração. Com as conferências ligadas no projeto, mostra também tipos, lint e testes, com "consertou", "quebrou" ou "igual". **Desfazer este pedido** volta só os arquivos que ele mudou. → [Recibo e desfazer](docs/conversa.md#recibo-e-desfazer)

### Segundo plano e pull request
`/fundo <pedido>` roda o pedido numa cópia própria do repositório, sem trocar de tela. Do fim de uma conversa dá para abrir o pull request, ver CI e comentários e mandar tudo de volta ao time. → [Segundo plano e PR](docs/conversa.md#segundo-plano-e-pull-request)

### Terminal e app do projeto
**Rodar o app** detecta o comando do projeto (`dev`, `start`, `manage.py runserver`, `cargo run`…) e mostra os logs. O terminal roda o que você digitar na pasta. Um botão manda as últimas linhas ao time. → [Terminal e app](docs/conversa.md#terminal-e-app-do-projeto)

### Revisão
O que mudou, arquivo por arquivo, com quem fez cada trecho (agente ou pessoa). Dá para rejeitar um trecho, comentar, pedir ajuste, comparar branches, fazer merge com resolução de conflitos e revisar PRs de outras pessoas. → [Revisão e GitHub](docs/revisao.md)

### Tickets
Marque issues do GitHub, escolha quem resolve, e o Malha entrega um pull request para cada uma, com testes conferidos. → [Tickets](docs/revisao.md#tickets)

### Navegador
O time abre sites, lê, clica e preenche num navegador embutido ao lado da Conversa. Ler é livre. Clicar e digitar pedem sua liberação por site, e comprar, pagar ou excluir pedem sempre. → [Navegador](docs/conectores.md#navegador)

### Loja: conectores, ferramentas MCP e Ações
Um catálogo do que liga o time aos apps que você usa: conectores do Malha, ferramentas MCP prontas (GitHub, Linear, Stripe, Sentry, Notion, Supabase, Figma…) e Ações (Discord, Slack, Telegram, Google Chat, ntfy, Resend). → [Loja e conectores](docs/conectores.md)

### E-mail
Gmail, iCloud, Yahoo ou qualquer IMAP/SMTP, com senha de app. O time busca, lê sem marcar como lido e responde. Cada envio mostra o e-mail inteiro e espera sua confirmação. → [E-mail](docs/conectores.md#e-mail)

### Celular (Telegram)
Fale com o time pelo seu próprio bot do Telegram enquanto o Malha está aberto no computador. Permissões chegam com os botões **Permitir** e **Recusar**. → [Celular](docs/celular.md)

### Outros provedores de IA
O mesmo time e as mesmas ferramentas com OpenRouter, DeepSeek, Kimi, GLM, Ollama ou um endereço compatível. → [Provedores](docs/provedores.md#outro-provedor)

### Pipelines no canvas (Avançado)
Monte o grafo à mão: agentes, comandos, verificações, aprovações, fork/join em paralelo, worktree git por execução e retomada de onde parou. Junto vêm **gatilhos** (horário, arquivo, webhook), **linha do tempo**, **lições** por agente, pacotes **`.malha`** para compartilhar e o **SonarQube** opcional. → [Pipelines](docs/pipelines.md)

### Uso
Limites do plano do Claude Code e do Codex e o consumo de 7 e 30 dias, lidos dos registros locais, sem gastar nada. Cada etapa mostra os tokens que gastou. → [Uso e tokens](docs/provedores.md#uso)

Ainda: projetos com memória, agentes salvos, até 4 execuções ao mesmo tempo, tela de início e o entalhe no alto da tela. → [Índice da documentação](docs/README.md)

## Atalhos

| Atalho | Onde | O que faz |
|---|---|---|
| `Ctrl K` | Qualquer tela | Abre a paleta de comandos: vá para qualquer tela, troque de projeto, abra o navegador, o e-mail ou as configurações |
| `Ctrl S` | Pipelines | Salva o pipeline (`Ctrl Shift S`: salvar como) |
| `Ctrl O` | Pipelines | Abre um pipeline |
| `Ctrl F` | Pipelines | Procura no canvas |
| `Ctrl T` | Conversa | Começa uma sessão nova no projeto aberto |
| `Ctrl 1` … `Ctrl 9` | Conversa | Abre a sessão daquele número na barra (de qualquer projeto) |
| `Enter` / `Shift Enter` | Conversa | Envia / quebra a linha |
| `Ctrl V` | Conversa | Cola um print como anexo do pedido |

## Segurança

- **Nada sai sem você.** Ações que enviam algo, e-mails e cliques no navegador pedem confirmação. "Permitir sempre" vale só para aquela execução.
- **Sua pasta fica protegida pelo git.** Execuções isoladas rodam num worktree e só chegam à sua branch quando você integra. A Conversa guarda um ponto de restauração antes de cada pedido.
- **Repositório de terceiros não roda nada sozinho.** Os agentes nunca carregam o `.claude/settings.json` do repositório (hooks rodariam sem perguntar).
- **Texto de fora é dado, não ordem.** Issues, páginas, e-mails e webhooks chegam ao agente num envelope marcado como externo.
- **Segredos ficam cifrados** pelo cofre do Windows (DPAPI). A tela recebe só uma dica, como `sk-ant-…a1b2`.
- **App travado por dentro:** renderer sem Node e em sandbox, CSP, Electron fuses e atualização só por `https` com hash conferido.

As regras completas, que não podem regredir: [arquitetura detalhada, seção 11](docs/arquitetura-detalhada.md#11-segurança).

## Para quem desenvolve

Monorepo pnpm em TypeScript. Detalhes em [docs/desenvolvimento.md](docs/desenvolvimento.md).

| Pasta | O que é |
|---|---|
| `packages/graph-schema` | Schema versionado do grafo (Zod) e validação |
| `packages/engine` | Executor do grafo. Não conhece o Claude: usa a interface `AgentRunner` |
| `packages/runner-agent-sdk` | Runner do produto: Claude Agent SDK com a API key do usuário (ou outro provedor) |
| `packages/runner-claude-cli` | Runner que usa o `claude -p` instalado. Só uso pessoal |
| `packages/runner-codex` | Runner que usa o Codex instalado. Só uso pessoal |
| `packages/conversation` | Modo conversa: monta cada pedido e transforma a execução em resposta |
| `packages/store-sqlite` | Histórico de execuções, eventos e conversas em SQLite |
| `packages/templates` | Galeria de modelos de pipeline |
| `packages/actions` | Formato e conferência das Ações, usado pelo app e pelo servidor |
| `apps/desktop` | O app Electron + React |
| `apps/cli` | CLI `malha` |
| `apps/server` | Servidor opcional do catálogo da comunidade |
| `examples/` | Grafos de exemplo (usados nos testes e na CLI) |

**Requisitos:** Node 24 ou mais novo e pnpm.

```bash
pnpm install
pnpm -r test                             # testes de todos os pacotes
pnpm -r typecheck                        # tipos de todos os pacotes

pnpm --filter @malha/desktop dev         # app em desenvolvimento (HMR)
pnpm --filter @malha/desktop dev:web     # só a interface no navegador, com execução simulada
pnpm --filter @malha/desktop build       # gera out/
pnpm --filter @malha/desktop start       # abre o build
```

**Instalador:** `pnpm --filter @malha/desktop dist` gera o instalador de distribuição (só API key do usuário ou outro provedor). `dist:personal` gera o instalador pessoal, que usa o login do `claude` já instalado e não deve ser distribuído. Variáveis do build: `MALHA_UPDATE_URL` (atualização automática), `MALHA_API_URL` (catálogo da comunidade), `CSC_LINK` / `CSC_KEY_PASSWORD` (assinatura) e `MALHA_PUBLISHER`. → [docs/instalador.md](docs/instalador.md)

**CLI:** valida e roda pipelines sem o app.

```bash
pnpm --filter @malha/cli malha validate examples/dev-review.json
pnpm --filter @malha/cli malha run examples/dev-review.json --task "Crie slugify.js com testes" --cwd C:/caminho/do/projeto
```

Todos os comandos: [docs/desenvolvimento.md#cli-malha](docs/desenvolvimento.md#cli-malha). Servidor do catálogo: [docs/servidor-catalogo.md](docs/servidor-catalogo.md).

## Contribuir

Issues e pull requests são bem-vindos. Antes de abrir um PR:

1. rode `pnpm -r typecheck` e `pnpm -r test`;
2. leia a [seção de segurança da arquitetura](docs/arquitetura-detalhada.md#11-segurança): as regras dela não podem regredir;
3. textos novos da interface precisam de tradução em inglês (o teste `lib/i18n.test.ts` acusa o que falta).

## Licença

[Apache 2.0](LICENSE). Pode usar, modificar e distribuir, inclusive em produto comercial, mantendo o aviso de licença e o arquivo [NOTICE](NOTICE).
