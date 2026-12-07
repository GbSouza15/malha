# Instalador, assinatura e atualização

Como gerar o instalador do Malha para Windows, a diferença entre o build pessoal e o de distribuição, a assinatura de código e a atualização automática. Resumo das decisões: [arquitetura, seção 12](arquitetura-detalhada.md#12-builds-e-distribuição).

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Dois builds do mesmo código

| | Distribuição (`dist`) | Pessoal (`dist:personal`) |
|---|---|---|
| Arquivo | `release/Malha-Setup-<versão>.exe` | `release/Malha-Pessoal-Setup-<versão>.exe` |
| Fonte de IA | API key do usuário ou outro provedor | Também o login do `claude` já instalado (abre direto nesse modo) |
| Binário do Claude Code (285 MB) | Vai junto | Não vai |
| Tamanho do instalador | ~215 MB | ~116 MB |
| Pode distribuir? | Sim | **Não** |

A diferença é decidida na compilação (`--mode personal`). O login pessoal não é um caminho de produto, por causa dos [termos da Anthropic](provedores.md#claude-code-instalado-uso-pessoal).

## Gerar o instalador

```bash
pnpm --filter @malha/desktop dist        # release/Malha-Setup-<versão>.exe (NSIS) + latest.yml + .blockmap
pnpm --filter @malha/desktop pack:dir    # só a pasta descompactada (release/win-unpacked), para testar rápido
pnpm --filter @malha/desktop icon        # regenera build/icon.png (o electron-builder converte para .ico)
```

- A versão vem do `version` em `apps/desktop/package.json`.
- O instalador é **por usuário** (sem administrador, sem UAC), com assistente em português, escolha da pasta e atalhos no Desktop e no Menu Iniciar. Só Windows x64.
- Desinstalar **não** apaga os dados do usuário (`%APPDATA%\Malha`: histórico e worktrees).
- Pelo `productName`, o app usa `%APPDATA%\Malha`. O histórico de quem rodou em desenvolvimento antes disso (`%APPDATA%\@malha\desktop`) não é migrado.
- O pacote leva só `out/**`: o Vite já embute React, os pacotes do workspace e o `electron-updater`. O `app.asar` tem ~3 MB. A pasta instalada tem ~650 MB: Electron/Chromium (~360 MB) e o binário do Claude Code (285 MB), em `resources/claude/claude.exe`, fora do asar para poder ser executado e **sem modificação**.
- **Electron fuses** gravados no executável: sem `ELECTRON_RUN_AS_NODE`, sem `NODE_OPTIONS` e `--inspect`, cookies cifrados, app carregado só do `app.asar` com integridade conferida.

### Variáveis de ambiente do build

Nada disso fica no repositório.

| Variável | Para quê |
|---|---|
| `MALHA_UPDATE_URL` | URL **https** de uma pasta que serve `latest.yml` + `Malha-Setup-X.Y.Z.exe` (+ `.blockmap`). Sem ela, o app **não procura atualizações**. |
| `CSC_LINK` / `CSC_KEY_PASSWORD` | Caminho do certificado de assinatura `.pfx` e a senha. Sem eles, o instalador sai **sem assinatura**. |
| `MALHA_PUBLISHER` | Nome do publicador exatamente como no certificado (vários separados por `;`). Com ele, o app só aceita atualizações **assinadas por esse publicador**. |

## Build pessoal

```bash
pnpm --filter @malha/desktop dist:personal   # release/Malha-Pessoal-Setup-<versão>.exe (~116 MB)
```

O instalador pessoal usa o **login do `claude` já instalado** (sem API key, sem servidor, sem conta, sem limites) e abre direto nesse modo. Não leva o binário de 285 MB do Claude Code. **Não distribua**: o login pessoal não é um caminho de produto (o instalador de distribuição só oferece a API key do usuário ou outro provedor). Os dados ficam em `%APPDATA%\Malha`.

Se o ícone falhar com `process failed 3221225477`, é instabilidade do conversor de ícones do electron-builder: rode de novo.

## Assinatura de código

O encanamento está montado e foi verificado com um certificado autoassinado de teste: o `Malha.exe`, o desinstalador e o instalador saem assinados (SHA-256 com carimbo de tempo), e o publicador entra na configuração do atualizador.

**Não há certificado real neste repositório.** Os instaladores gerados sem `CSC_LINK` saem **sem assinatura**, e o Windows SmartScreen alerta ("editor desconhecido"). Opções:

- Certificado de assinatura de código de uma autoridade certificadora, com `CSC_LINK` / `CSC_KEY_PASSWORD`. OV: a reputação no SmartScreen se constrói com o tempo. EV: reputação imediata, exige token de hardware.
- Azure Trusted Signing (o electron-builder aceita `win.azureSignOptions`): **não está configurado nem testado aqui**.

## Atualização automática

- O app instalado procura uma versão nova 15 s depois de abrir e a cada 4 h, baixa em segundo plano e mostra **"↻ Atualizar para vX"** na barra. Clicar na versão (ex.: **v0.3.0**) procura na hora.
- Instalar fecha o app, atualiza em silêncio e reabre. **Recusa se há uma execução em andamento.** Se você não clicar, a atualização é instalada ao fechar o app.

### Publicar uma versão (GitHub Releases)

O jeito padrão é pelo GitHub: o workflow [`.github/workflows/release.yml`](../.github/workflows/release.yml) gera o instalador de distribuição (nunca o pessoal) numa máquina Windows do GitHub e cria uma **release em rascunho**.

1. Na `develop`, rode `pnpm release 0.3.3`: ele confere o repositório, roda os testes, troca a versão, faz o commit, avança a `main` e cria a tag (detalhes em [Manutenção](manutencao.md#lançar-uma-versão)).
2. Envie tudo de uma vez: `git push --atomic origin develop main v0.3.3`.
3. Acompanhe em **Actions → Release**. Ele confere se a tag bate com a versão, roda typecheck e testes, gera o `.exe` e anexa `Malha-Setup-X.Y.Z.exe`, `.blockmap` e `latest.yml` a um rascunho.
4. Em **Releases**, confira o rascunho e clique em **Publish release**.

O app instalado procura atualizações em `https://github.com/<dono>/<repo>/releases/latest/download/`, ou seja, na última release **publicada** (rascunhos e pré-lançamentos ficam de fora). Para isso, e para qualquer pessoa baixar, o repositório precisa ser **público**.

### Publicar em outro servidor

1. Aumente o `version` em `apps/desktop/package.json`.
2. Rode `dist` com `MALHA_UPDATE_URL` (e a assinatura).
3. Envie `latest.yml`, o `.exe` e o `.blockmap` para essa pasta.

Hospede em qualquer servidor estático com **https** (S3, Cloudflare R2, GitHub Pages ou o seu servidor). Um repositório **privado** do GitHub não serve direto como feed: o app instalado precisaria carregar um token de acesso.

### O que protege o usuário

Testado de ponta a ponta com um servidor local:

- O feed precisa ser `https`. O app recusa `http`, exceto `127.0.0.1`/`localhost` para teste.
- O hash `sha512` do `latest.yml` é conferido depois do download: um instalador adulterado é **recusado** e apagado do cache.
- Com `MALHA_PUBLISHER`, uma atualização **sem assinatura (ou de outro publicador) é recusada**, mesmo com hash correto.
- **Limite:** sem assinatura, quem controla o servidor (ou intercepta um `http`) troca `latest.yml` e instalador juntos, e o hash não ajuda. A assinatura com `MALHA_PUBLISHER` fecha essa porta: só distribua para terceiros com ela. O caminho "atualização assinada **válida** é aceita" depende de um certificado confiável e **não foi exercitado** (o autoassinado de teste não é confiável para o Windows).
