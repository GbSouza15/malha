# Hospedar o servidor da comunidade do Malha numa VPS com Docker

O servidor é opcional. O app funciona inteiro sem ele. Ele só serve o **catálogo de Ações** da comunidade, os **modelos** e as **contas** de quem publica Ações (a conta existe só para publicar e despublicar as suas). Baixar e instalar Ações não pede conta.

O que roda na VPS: o **servidor** e o **Caddy** (HTTPS automático e os arquivos de atualização do app). O app continua no computador de cada pessoa: a VPS não passa nenhuma chamada de IA nem guarda pipelines, por isso é leve (meio GB de RAM sobra).

```
internet ──443──▶ Caddy ──┬── /updates/*  ▶ pasta ./updates (latest.yml + instalador)
                          └── o resto     ▶ server:8787 ──▶ ./data (banco + backups)
```

Um domínio só: `https://malha.seudominio.com` é a API e `https://malha.seudominio.com/updates/` é o feed de atualização.

## 1. Antes

- Docker com o plugin `compose` na VPS.
- Um registro DNS tipo **A** do domínio apontando para o IP da VPS.
- Portas 80 e 443 abertas (o Caddy precisa da 80 para tirar o certificado).
- O código na VPS: `git clone` do repositório (depois de mandar os commits para o GitHub) ou copie a pasta do projeto.

## 2. Primeira vez

```bash
cd malha/deploy
cp env.example .env          # ajuste MALHA_DOMAIN e o resto
mkdir -p data updates
sudo chown 1000:1000 data    # o servidor roda como o usuário "node" (1000) dentro do contêiner

docker compose build
docker compose --profile caddy up -d
curl https://malha.seudominio.com/healthz      # {"ok":true}
```

### Já tem um proxy na VPS?

Se você já usa Traefik, nginx ou Nginx Proxy Manager nas portas 80/443, suba **sem** o perfil `caddy`:

```bash
docker compose up -d
```

O servidor fica em `127.0.0.1:8787` (só na própria VPS). No seu proxy:

- `https://malha.seudominio.com` → `http://127.0.0.1:8787`. Se o proxy roda em contêiner, ligue-o à rede `malha_malha` e use `http://server:8787`.
- `https://malha.seudominio.com/updates/` → os arquivos de `deploy/updates/`, com `Cache-Control: no-cache` no `latest.yml`.
- O proxy precisa mandar o IP de quem chamou no `X-Forwarded-For` (o servidor usa o último da lista para os limites de tentativa). No nginx: `proxy_set_header X-Forwarded-For $remote_addr;`.

Se houver Cloudflare (com a nuvem laranja) na frente, o proxy precisa confiar nos IPs da Cloudflare para o último IP ser o da pessoa, e não o da Cloudflare.

## 3. O instalador do app apontando para o servidor

No Windows, na pasta `apps/desktop` (PowerShell):

```powershell
$env:MALHA_API_URL = "https://malha.seudominio.com"
$env:MALHA_UPDATE_URL = "https://malha.seudominio.com/updates/"
pnpm dist
```

Isso gera em `apps/desktop/release/` o `Malha-Setup-<versão>.exe`, o `.blockmap` e o `latest.yml`. Para publicar uma versão, mande os três para `deploy/updates/` na VPS (por exemplo com `scp`). Os apps instalados acham a versão nova sozinhos. Sem certificado de assinatura (`CSC_LINK`), o Windows mostra o alerta do SmartScreen ao instalar.

## 4. No dia a dia

| O quê | Comando (de dentro de `deploy/`) |
|---|---|
| Selo "verificada" numa Ação do catálogo | `docker compose run --rm server action-verify <id>` (também `action-unverify`, `action-hide`, `action-show`) |
| Cópia do banco agora | `docker compose exec server node malha-server.mjs backup` |
| Ver o log | `docker compose logs -f server` |
| Atualizar o servidor | `git pull && docker compose build && docker compose up -d` (com `--profile caddy` se usar o Caddy daqui) |

**Backup automático:** a cópia vai para `data/backups/` e ficam as 14 mais novas (`--keep N` muda). Ela pode rodar com o servidor no ar. Um cron diário na VPS:

```
0 3 * * * cd /caminho/malha/deploy && docker compose exec -T server node malha-server.mjs backup >> backup.log 2>&1
```

Leve `data/backups/` para fora da VPS também (rsync, rclone para um bucket…). Uma cópia que só existe no mesmo disco não protege contra perder a VPS.

**Cadastro fechado:** `MALHA_SIGNUP=closed` no `.env` e `docker compose up -d`. Só entra quem já tem conta. O catálogo continua aberto para ler e instalar.

**Vindo de uma versão antiga do servidor:** o banco continua valendo como está (contas e Ações publicadas seguem lá). As colunas de plano e os pipelines guardados ficam no arquivo, sem uso. O `data/license-private.pem`, o `plans.json` e a linha `MALHA_PLANS_FILE` do `.env` não servem mais: pode apagar.

## Limites que valem saber

- **Uma instância só:** o banco é SQLite num arquivo e os limites de tentativa ficam na memória. Não rode duas cópias do servidor apontando para o mesmo `data/`. Para começar, aguenta bastante.
- **Sem e-mail:** ainda não existe "esqueci a senha" nem confirmação de e-mail.
