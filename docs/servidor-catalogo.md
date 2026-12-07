# Servidor do catálogo (opcional)

O app funciona inteiro sem servidor. O servidor (`apps/server`) só existe para o **catálogo da comunidade**: Ações publicadas por outras pessoas e modelos de pipeline. A conta serve só para publicar e tirar as suas Ações. Baixar e instalar Ações não pede conta. O servidor não passa nenhuma chamada de IA nem guarda pipelines.

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Rodar

```bash
pnpm --filter @malha/server server serve                       # sobe em http://127.0.0.1:8787
pnpm --filter @malha/server server action-verify github-issue  # selo "verificada" no catálogo
pnpm --filter @malha/server server backup --keep 7             # cópia do banco com o servidor no ar
pnpm --filter @malha/server build                              # dist/malha-server.mjs, um arquivo só (Node 24 ou mais novo)
```

| Comando | O que faz |
|---|---|
| `serve` | Sobe o servidor (padrão) |
| `action-verify <id>` / `action-unverify <id>` | Põe ou tira o selo "verificada" de uma Ação |
| `action-hide <id>` / `action-show <id>` | Esconde ou volta a mostrar uma Ação no catálogo |
| `backup [--keep N]` | Copia o banco para `<dados>/backups`, com o servidor no ar; guarda as N mais novas (padrão 14) |

Com o arquivo único: `node malha-server.mjs action-verify <id>`.

## Variáveis

| Variável | Padrão | Para quê |
|---|---|---|
| `MALHA_DATA_DIR` | `./data` | Pasta do banco `malha-server.db` |
| `MALHA_SERVER_PORT` | `8787` | Porta |
| `MALHA_SERVER_HOST` | `127.0.0.1` | Endereço em que escuta |
| `MALHA_SIGNUP` | aberto | `closed`: só quem já tem conta entra |
| `MALHA_TRUST_PROXY` | desligado | `1`: atrás de proxy reverso, usa o IP do `X-Forwarded-For` |

**O servidor fala HTTP puro e escuta só em `127.0.0.1`.** Para a internet, ponha-o atrás de um proxy com TLS (Caddy, nginx, Cloudflare…). O app instalado só aceita servidor `https` (exceto loopback).

Numa VPS com Docker: [deploy/README.md](../deploy/README.md).

## Ligar o app a um servidor

Gere o instalador com `MALHA_API_URL` (endereço `https`). Ele é gravado no build, e **o app instalado ignora variáveis de ambiente**. Só em desenvolvimento elas valem, para testar contra um servidor local. Sem ele, a aba Catálogo das Ações avisa que não há servidor, e todo o resto funciona igual. Veja [Instalador](instalador.md#variáveis-de-ambiente-do-build).

## Rotas

| Rota | Quem | O que faz |
|---|---|---|
| `GET /healthz` | aberta | Responde `{"ok":true}` |
| `POST /v1/auth/signup` · `login` · `logout`, `GET /v1/me` | — | Contas (só para publicar) |
| `GET /v1/templates` | aberta | Os mesmos modelos que o app embute. O servidor pode ampliar a lista sem nova versão do app |
| `GET /v1/actions?q=&page=` | aberta | Busca (nome, id, descrição); verificadas e mais instaladas primeiro; 50 por página |
| `GET /v1/actions/:id` | aberta | Resumo e definição completa (404 se escondida) |
| `POST /v1/actions/:id/install` | aberta | Só conta a instalação (120 por hora por IP) |
| `POST /v1/actions` | conta | Publica ou atualiza (20 por hora por conta); a versão precisa mudar; o id é de quem publicou primeiro |
| `GET /v1/me/actions` | conta | As suas, inclusive as escondidas pela moderação |
| `DELETE /v1/actions/:id` | dono | Tira do catálogo; quem instalou fica com a cópia |

## Contas

- Senha com no mínimo 10 caracteres, guardada com scrypt (parâmetros no hash).
- Token de sessão opaco, válido por 30 dias, guardado só como hash.
- Login: 5 erros por IP + e-mail em 15 minutos → 429. E-mail inexistente e senha errada dão a mesma resposta e o mesmo custo de tempo.

## Confiança no catálogo

- O servidor confere cada Ação com o mesmo código do app (`@malha/actions`): recusa os ids das Ações de fábrica, autor com "Malha" no nome e definições acima de 30 kB.
- **O app confere de novo** ao baixar e exige que a definição seja a da versão pedida.
- O selo "verificada" cai sozinho quando o dono publica uma versão nova.
- O nome do autor é declarado e não é conferido. O servidor nunca expõe quem é o dono.

Mais detalhes: [arquitetura, Ações](arquitetura-detalhada.md#ações).
