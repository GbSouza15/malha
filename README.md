# Malha

Pipelines de desenvolvimento com agentes de IA orquestrados em grafo (nós = agentes/comandos/gates, arestas = roteamento, estado compartilhado). Nome provisório.

## Estrutura

| Pacote | Função |
|---|---|
| `packages/graph-schema` | Schema versionado do grafo (Zod) e validação. Fonte única para o engine e o futuro editor visual. |
| `packages/engine` | Executor: roteia pelas arestas, aplica limites de visitas e orçamento, emite eventos. Não conhece o Claude (usa `AgentRunner`). |
| `packages/runner-claude-cli` | `AgentRunner` que usa o `claude -p` instalado (login local). **Só para desenvolvimento pessoal**: o produto precisa de API key do cliente. |
| `packages/store-sqlite` | Histórico de runs e eventos em SQLite (`node:sqlite`). |
| `apps/cli` | CLI `malha` (validate, run, runs, events). |
| `examples/` | Grafos de exemplo. |
| `spikes/` | Experimentos descartáveis. |

## Como usar (Node ≥ 24, pnpm)

```bash
pnpm install
pnpm test && pnpm typecheck

pnpm --filter @malha/cli malha validate examples/dev-review.json
pnpm --filter @malha/cli malha run examples/dev-review.json \
  --task "Crie slugify.js com testes" --cwd C:/caminho/do/projeto --model sonnet
pnpm --filter @malha/cli malha runs
pnpm --filter @malha/cli malha events <runId>
```

## Semântica do grafo

- Um nó por vez; segue a **primeira aresta, na ordem declarada, cuja condição vale** (aresta sem condição sempre vale — coloque-a por último como fallback).
- Condição: `{ "path": "approved", "equals": false }` sobre a saída do nó de origem. Saídas: agente com `outputSchema` → o JSON estruturado; agente sem schema → `{ text }`; `command` → `{ ok, exitCode, stdout, stderr, timedOut }`; `gate` → `{ approved, comment? }`.
- Condicionais sem nenhuma aresta casando é erro (`no_edge`), então o fim normal de um loop deve apontar para um nó `end`.
- Limites: `maxVisitsPerNode` (padrão 5) e `maxBudgetUsd`.
- `allowedTools` vazio = o agente não tem ferramenta nenhuma.
