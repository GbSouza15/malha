# Desenvolvimento

Como o repositório está organizado, como rodar o app e os testes, o modo simulado e a CLI `malha`. Para gerar o instalador, veja [Instalador](instalador.md). Para o desenho das camadas, veja a [arquitetura, seção 3](ARCHITECTURE.md#3-pacotes-e-camadas).

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Requisitos

- Windows (o app e o instalador são só Windows x64).
- Node 24 ou mais novo (`engines.node` no `package.json` da raiz).
- pnpm (o repositório fixa a versão em `packageManager`).
- git. O GitHub CLI e o Docker (para o SonarQube) são opcionais.

## Monorepo

| Pasta | O que é |
|---|---|
| `packages/graph-schema` | Schema versionado do grafo (Zod) e validação. Fonte única para o motor, o editor, o servidor e os modelos. |
| `packages/engine` | Executor: roteia pelas arestas, aplica limites de visitas e orçamento, emite eventos. Não conhece o Claude: usa a interface `AgentRunner`. |
| `packages/runner-agent-sdk` | `AgentRunner` de **produto**: usa o Claude Agent SDK com a **API key do próprio usuário** (BYOK) ou outro provedor. O ambiente do processo é montado do zero, sem o login ou a configuração de ninguém. |
| `packages/runner-claude-cli` | `AgentRunner` que usa o `claude -p` instalado (login local). **Só para uso pessoal e desenvolvimento**: o produto usa a API key do usuário. |
| `packages/runner-codex` | `AgentRunner` que usa o Codex instalado (a versão mais nova encontrada, inclusive a do app Codex) com a assinatura ChatGPT de quem está logado. **Uso pessoal**, como o `runner-claude-cli`. |
| `packages/conversation` | Modo conversa: monta cada pedido (tarefa, limites, memória) e transforma a execução numa resposta. Sem Node: a interface também usa. |
| `packages/store-sqlite` | Histórico de execuções e eventos em SQLite (`node:sqlite`), e as conversas. |
| `packages/templates` | Galeria de modelos de pipeline, validados e executados em teste pelo motor. Embutidos no app e servidos pelo servidor. |
| `packages/actions` | Formato das Ações e a conferência delas, sem Node nem rede. O app e o servidor usam o mesmo código. |
| `apps/desktop` | App Electron + React: Conversa, editor visual (React Flow), execução com painel ao vivo, aprovações e cancelar. |
| `apps/cli` | CLI `malha`: `validate`, `run`, `resume`, `integrate`, `discard`, `runs`, `events`. |
| `apps/server` | Servidor opcional do catálogo da comunidade: Ações, modelos e contas para publicar (HTTP + SQLite, sem dependências externas). Veja [Servidor do catálogo](servidor-catalogo.md). |
| `examples/` | Grafos de exemplo (`dev-review.json`, `parallel-demo.json`). |
| `spikes/` | Experimentos descartáveis. |
| `deploy/` | Docker Compose e Caddy para hospedar o servidor do catálogo. |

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

- Os dados ficam na pasta de dados do app, `%APPDATA%\Malha`: o histórico em `malha.db`, os segredos em `secrets.bin`, os worktrees em `worktrees/`. Os pipelines salvos ficam em `Documentos\Malha`. Veja a [arquitetura, "Onde cada coisa fica"](ARCHITECTURE.md#onde-cada-coisa-fica).
- Em desenvolvimento, a fonte de IA "Claude Code instalado" fica disponível (ou com `MALHA_ALLOW_CLAUDE_CODE=1`).
- Em desenvolvimento, `MALHA_API_URL` no ambiente aponta o app para um servidor de catálogo local. O app instalado ignora variáveis de ambiente.

### Modo simulado (`dev:web`)

Sem o Electron, a interface roda no navegador com o selo "modo simulado": a execução não chama a IA. Um `[falhar:<idDoNó>]` na tarefa faz esse nó falhar na primeira vez, para exercitar "retomar".

### Segurança do Electron

`contextIsolation` + `sandbox`, sem Node no renderer, ponte `window.malha` mínima, CSP no build. O processo principal revalida o grafo e só grava em caminhos escolhidos por diálogo. As regras completas estão na [arquitetura, seção 11](ARCHITECTURE.md#11-segurança).

### Traduções

Textos da interface ficam em português no código, e as traduções em `apps/desktop/src/renderer/src/locales/en/`. O teste `lib/i18n.test.ts` acusa qualquer texto sem tradução. Veja [Idioma](app.md#idioma).

## CLI `malha`

A CLI valida e roda pipelines sem o app, com o runner do `claude` instalado. Caminhos relativos valem a partir de onde você digitou o comando, mesmo via `pnpm --filter`.

```bash
pnpm --filter @malha/cli malha validate examples/dev-review.json
pnpm --filter @malha/cli malha run examples/dev-review.json \
  --task "Crie slugify.js com testes" --cwd C:/caminho/do/projeto --model sonnet
pnpm --filter @malha/cli malha runs
pnpm --filter @malha/cli malha events <runId>
pnpm --filter @malha/cli malha resume <runId> examples/dev-review.json   # continua uma execução que falhou ou foi cancelada

# Isolada num worktree git: sua pasta não é tocada até você integrar
pnpm --filter @malha/cli malha run examples/parallel-demo.json --task demo --cwd C:/caminho/do/repo --isolate
pnpm --filter @malha/cli malha integrate <runId>    # mescla a branch malha/run-… na sua branch e remove o worktree
pnpm --filter @malha/cli malha discard <runId>      # ou joga tudo fora
```

Pela CLI não há agentes salvos: um pipeline que chama um agente da área Agentes (`agentId`) para com um erro claro. A semântica do grafo está em [Pipelines](pipelines.md#semântica-do-grafo).

## Contribuir

Issues e pull requests são bem-vindos. Antes de abrir um PR:

1. rode `pnpm -r typecheck` e `pnpm -r test`;
2. leia a [seção de segurança da arquitetura](ARCHITECTURE.md#11-segurança): as regras dela não podem regredir;
3. textos novos da interface precisam de tradução em inglês.
