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

Você abre a pasta do seu projeto, conversa com o time e vê ele trabalhando: quem está fazendo o quê, o código que mudou, o terminal e o navegador. O Malha faz poucas coisas e tenta fazer bem:

- **Sessões:** cada conversa é uma sessão, com o estado dela na barra (trabalhando, precisa de você, pronta).
- **Agentes:** você configura quem trabalha: nome, modelo, instruções e ferramentas.
- **Código:** o que cada pedido mudou, com o diff e o desfazer.

O Malha é código aberto ([Apache 2.0](LICENSE)) e grátis. Não tem conta, plano nem limite. A IA é a sua: o Claude Code ou o Codex que você já tem instalados, ou a sua API key da Anthropic.

## Começar em 2 minutos

1. **Instale.** Baixe o `Malha-Setup-<versão>.exe` em [Releases](https://github.com/GbSouza15/malha/releases) e rode. O instalador não pede administrador. Sem certificado de assinatura, o Windows SmartScreen pode avisar "editor desconhecido" (veja [Instalador](docs/instalador.md)).
2. **Escolha a IA.** Em **Configurações → Fonte de IA**:
   - **Claude Code instalado** (o padrão): usa o `claude` que você já tem, com o seu login;
   - **Codex instalado**: usa o `codex` que você já tem, com o seu login do ChatGPT;
   - **Minha API key da Anthropic**: cole a chave e clique em **Testar** (não gasta créditos).
3. **Escolha a pasta do projeto.** O **+** em **Sessões** pede a pasta e cria o projeto com o nome dela. Use um repositório git: é ele que permite o diff e o desfazer.
4. **Peça.** Escreva como pediria a uma pessoa: "Explique como este projeto está organizado", "Crie testes para o módulo de pagamento".

Detalhes de cada fonte de IA: [docs/provedores.md](docs/provedores.md).

## A tela

```
┌────────────────┬─────────────────────────────────────────────┐
│ Sessões      + │ Conversa · Código · Terminal · Navegador  ▥ │
│ ▾ meu-app  ⚙ + │                                             │
│   ● login      │                                             │
│   ▲ testes     │                                             │
│   ✓ readme     │                                             │
│                │                                             │
│ Agentes        │                                             │
│ Configurações  │                                             │
└────────────────┴─────────────────────────────────────────────┘
```

- **Barra da esquerda:** os projetos e as sessões de cada um, com o estado (● trabalhando, ▲ precisa de você, ✓ pronta). A engrenagem abre o time e as regras do projeto; o **+** começa uma sessão nova.
- **Conversa:** o chat com o time. Ao lado, quem está trabalhando agora.
- **Código:** o que cada pedido da sessão mudou, com o diff e **Desfazer este pedido**.
- **Terminal:** roda comandos e o app do projeto na pasta dele.
- **Navegador:** o navegador embutido que o time usa para abrir e testar páginas.
- **Dividir** (no fim das abas) põe a conversa ao lado de qualquer outra aba.

## O que dá para fazer

### Conversa e time
Você conversa com a sua IA (Claude ou Codex), que lê, edita e testa. O Malha não traz agentes prontos: quando quiser um time, crie os seus em **Agentes** e ponha no projeto. Conversas longas se compactam sozinhas perto de 150 mil tokens. Você pode mandar mensagem enquanto ele trabalha, citar `@arquivo`, colar um print e anotar regras com `/regra`. → [Conversa e time](docs/conversa.md)

### Recibo e desfazer
Cada resposta mostra o diff do pedido e a duração. Com as conferências ligadas no projeto, mostra também tipos, lint e testes, com "consertou", "quebrou" ou "igual". **Desfazer este pedido** volta só os arquivos que ele mudou. → [Recibo e desfazer](docs/conversa.md#recibo-e-desfazer)

### Segundo plano e pull request
`/fundo <pedido>` roda o pedido numa cópia própria do repositório, sem trocar de tela. Do fim de uma conversa dá para abrir o pull request, ver CI e comentários e mandar tudo de volta ao time. → [Segundo plano e PR](docs/conversa.md#segundo-plano-e-pull-request)

### Agentes
Crie agentes com nome, modelo, instruções e ferramentas MCP (GitHub, banco de dados, arquivos de outra pasta…). Um agente de projeto recebe a memória do projeto. → [Agentes e ferramentas](docs/projetos-e-agentes.md)

### Navegador
O time abre sites, lê, clica e preenche num navegador embutido. Ler é livre. Clicar e digitar pedem sua liberação por site, e comprar, pagar ou excluir pedem sempre. → [Navegador](docs/conectores.md#navegador)

### A IA que você já tem
O Claude Code ou o Codex instalados no seu computador, com o seu login, ou a sua API key da Anthropic. → [Fontes de IA](docs/provedores.md#fontes-de-ia)

Ainda: até 4 pedidos ao mesmo tempo, o entalhe no alto da tela, tema Terminal (ASCII) e a interface em inglês. → [Índice da documentação](docs/README.md)

## Atalhos

| Atalho | O que faz |
|---|---|
| `Ctrl K` | Paleta de comandos: troque de aba, de projeto ou de sessão, abra Agentes ou Configurações |
| `Ctrl T` | Começa uma sessão nova no projeto aberto |
| `Ctrl 1` … `Ctrl 9` | Abre a sessão daquele número na barra (de qualquer projeto) |
| `Enter` / `Shift Enter` | Envia / quebra a linha |
| `Ctrl V` | Cola um print como anexo do pedido |

## Segurança

- **Nada sai sem você.** Cliques e digitação no navegador e comandos pedem confirmação. "Permitir sempre" vale só para aquele pedido.
- **Sua pasta fica protegida pelo git.** A Conversa guarda um ponto de restauração antes de cada pedido. `/fundo` roda numa cópia própria (worktree) e só chega à sua branch quando você junta.
- **Repositório de terceiros não roda nada sozinho.** Os agentes nunca carregam o `.claude/settings.json` do repositório (hooks rodariam sem perguntar).
- **Texto de fora é dado, não ordem.** Páginas, saída de terminal e comentários de PR chegam ao agente num envelope marcado como externo.
- **Segredos ficam cifrados** pelo cofre do Windows (DPAPI). A tela recebe só uma dica, como `sk-ant-…a1b2`.
- **App travado por dentro:** renderer sem Node e em sandbox, CSP, Electron fuses e atualização só por `https` com hash conferido.

As regras completas, que não podem regredir: [arquitetura detalhada, seção 11](docs/arquitetura-detalhada.md#11-segurança).

## Para quem desenvolve

Monorepo pnpm em TypeScript. Detalhes em [docs/desenvolvimento.md](docs/desenvolvimento.md).

| Pasta | O que é |
|---|---|
| `apps/desktop` | O app Electron + React |
| `packages/conversation` | Monta cada pedido da conversa e transforma a execução em resposta |
| `packages/engine` | O motor que roda o time por dentro. Não conhece o Claude: usa a interface `AgentRunner` |
| `packages/graph-schema` | Schema do grafo que o motor roda (Zod) e validação |
| `packages/runner-agent-sdk` | Runner da API key: Claude Agent SDK com a chave do usuário |
| `packages/runner-claude-cli` | Runner que usa o `claude -p` instalado, com o login de quem usa |
| `packages/runner-codex` | Runner que usa o Codex instalado, com o login de quem usa |
| `packages/store-sqlite` | Histórico de execuções, eventos e conversas em SQLite |
| `examples/` | Grafos de exemplo usados nos testes do motor |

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

**Instalador:** `pnpm --filter @malha/desktop dist` gera o instalador normal. `dist:personal` gera um instalador enxuto, sem o binário de 285 MB do Claude Code (que só a API key usa). Variáveis do build: `MALHA_UPDATE_URL` (atualização automática), `CSC_LINK` / `CSC_KEY_PASSWORD` (assinatura) e `MALHA_PUBLISHER`. → [docs/instalador.md](docs/instalador.md)

## Contribuir

O Malha é código aberto com contribuição fechada: qualquer pessoa pode ler e usar o código, mas pull requests de fora não são aceitos. Erros e ideias chegam pelos formulários de issue, e dúvidas pelas [Discussions](https://github.com/GbSouza15/malha/discussions). O porquê e os caminhos estão no [CONTRIBUTING.md](CONTRIBUTING.md). Falhas de segurança vão em particular: veja o [SECURITY.md](SECURITY.md).

O passo a passo do mantenedor (issues e versões) está em [Manutenção](docs/manutencao.md).

## Licença

[Apache 2.0](LICENSE). Pode usar, modificar e distribuir, inclusive em produto comercial, mantendo o aviso de licença e o arquivo [NOTICE](NOTICE).
