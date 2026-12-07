# Desenvolvimento

Como o repositório está organizado, como rodar o app e os testes, o modo simulado e a CLI `malha`. Para gerar o instalador, veja [Instalador](instalador.md). Para o desenho das camadas, veja a [arquitetura, seção 3](arquitetura-detalhada.md#3-pacotes-e-camadas).

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Requisitos

- Windows (o app e o instalador são só Windows x64).
- Node 24 ou mais novo (`engines.node` no `package.json` da raiz).
- pnpm (o repositório fixa a versão em `packageManager`).
- git. O GitHub CLI é opcional (para pull requests).

## Monorepo

| Pasta | O que é |
|---|---|
| `packages/graph-schema` | Schema versionado do grafo (Zod) e validação. Fonte única para o motor e para o time da conversa. |
| `packages/engine` | Executor: roteia pelas arestas, aplica limites de visitas e orçamento, emite eventos. Não conhece o Claude: usa a interface `AgentRunner`. |
| `packages/runner-agent-sdk` | `AgentRunner` de **produto**: usa o Claude Agent SDK com a **API key do próprio usuário** (BYOK) ou outro provedor. O ambiente do processo é montado do zero, sem o login ou a configuração de ninguém. |
| `packages/runner-claude-cli` | `AgentRunner` que usa o `claude -p` instalado (login local). **Só para uso pessoal e desenvolvimento**: o produto usa a API key do usuário. |
| `packages/runner-codex` | `AgentRunner` que usa o Codex instalado (a versão mais nova encontrada, inclusive a do app Codex) com a assinatura ChatGPT de quem está logado. **Uso pessoal**, como o `runner-claude-cli`. |
| `packages/conversation` | Modo conversa: monta cada pedido (tarefa, limites, memória) e transforma a execução numa resposta. Sem Node: a interface também usa. |
| `packages/store-sqlite` | Histórico de execuções e eventos em SQLite (`node:sqlite`), e as conversas. |
| `apps/desktop` | App Electron + React: sessões, Conversa, Código, Terminal, Navegador, Agentes e Configurações. |
| `examples/` | Grafos de exemplo (`dev-review.json`, `parallel-demo.json`), usados nos testes do motor. |

## Comandos

```bash
pnpm install
pnpm -r test          # testes de todos os pacotes (o mesmo que pnpm test na raiz)
pnpm -r typecheck     # tipos de todos os pacotes (o mesmo que pnpm typecheck)
```

Os testes usam Vitest. Para rodar só um pacote: `pnpm --filter @malha/engine test`.

### App desktop

```bash
pnpm --filter @malha/desktop dev       # Electron em modo desenvolvimento (HMR)
pnpm --filter @malha/desktop dev:web   # só a interface no navegador, com execução SIMULADA
pnpm --filter @malha/desktop build     # gera out/ (main, preload, renderer)
pnpm --filter @malha/desktop start     # abre o build
pnpm --filter @malha/desktop icon      # regenera build/icon.png
```

- Os dados ficam na pasta de dados do app, `%APPDATA%\Malha`: o histórico em `malha.db`, os segredos em `secrets.bin`, os worktrees em `worktrees/`. Os pipelines salvos ficam em `Documentos\Malha`. Veja a [arquitetura, "Onde cada coisa fica"](arquitetura-detalhada.md#onde-cada-coisa-fica).
- Em desenvolvimento, a fonte de IA "Claude Code instalado" fica disponível (ou com `MALHA_ALLOW_CLAUDE_CODE=1`).

### Modo simulado (`dev:web`)

Sem o Electron, a interface roda no navegador com o selo "modo simulado": a execução não chama a IA. Um `[falhar:<idDoNó>]` na tarefa faz esse nó falhar na primeira vez, para exercitar "retomar".

### Segurança do Electron

`contextIsolation` + `sandbox`, sem Node no renderer, ponte `window.malha` mínima, CSP no build. O processo principal revalida o grafo e só grava em caminhos escolhidos por diálogo. As regras completas estão na [arquitetura, seção 11](arquitetura-detalhada.md#11-segurança).

### Traduções

Textos da interface ficam em português no código, e as traduções em `apps/desktop/src/renderer/src/locales/en/`. O teste `lib/i18n.test.ts` acusa qualquer texto sem tradução. Veja [Idioma](app.md#idioma).

## Contribuir

Issues e pull requests são bem-vindos. Antes de abrir um PR:

1. rode `pnpm -r typecheck` e `pnpm -r test`;
2. leia a [seção de segurança da arquitetura](arquitetura-detalhada.md#11-segurança): as regras dela não podem regredir;
3. textos novos da interface precisam de tradução em inglês.
