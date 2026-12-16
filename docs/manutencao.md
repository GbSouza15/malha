# Manutenção: cuidar das issues e lançar versões

Esta página é para o mantenedor. Quem quer ajudar lê o [CONTRIBUTING.md](../CONTRIBUTING.md).

[← Voltar à documentação](README.md)

A regra é simples: **código aberto, contribuição fechada.** Qualquer pessoa lê e usa o código; só você escreve nele. Pull requests de fora são fechados sozinhos pelo workflow [Contribuição fechada](../.github/workflows/contribuicao-fechada.yml). Ninguém além de você escreve na `develop` ou na `main`, ninguém cria tag de versão e nada vira instalador sem você clicar em **Publish release**.

```
seu trabalho ──▶ develop ──(pnpm release)──▶ main + tag vX ──▶ Actions: Release ──▶ rascunho ──(você publica)──▶ app se atualiza
                                 ▲                                                        ▲
                           só você roda                                            só você clica
```

## Configurar o GitHub (uma vez)

Os arquivos já estão no repositório; falta ligar no GitHub. Tudo em **Settings** do repositório.

| Onde | O que fazer | Por quê |
|---|---|---|
| **Rules → Rulesets → New ruleset → Import a ruleset** | Importe [`.github/rulesets/branches.json`](../.github/rulesets/branches.json) e depois [`.github/rulesets/tags.json`](../.github/rulesets/tags.json) | `main` e `develop` só mudam por PR aprovado com o CI verde; só você cria, move ou apaga tags `v*`. Você (Admin) fica na lista de exceção para conseguir rodar `pnpm release` e enviar |
| **Actions → General → Fork pull request workflows** | Marque **Require approval for all outside collaborators** | Segunda proteção: mesmo que um PR de fora escape do fechamento automático, o CI dele não roda sem você |
| **Actions → General → Workflow permissions** | **Read repository contents** | Workflows sem permissão de escrita por padrão (o Release pede a dele) |
| **Security → Private vulnerability reporting** | **Enable** | Falhas de segurança chegam em particular, como diz o [SECURITY.md](../SECURITY.md) |
| **General → Pull Requests** | Deixe só **Allow squash merging** e marque **Automatically delete head branches** | Cada PR vira um commit limpo na `develop` |
| **Collaborators** | Não adicione ninguém com escrita | Escrita no repositório pula o fechamento automático de PRs e as regras de quem não é Admin |
| **General → Features** | Marque **Discussions** | Dúvidas e conversas vão para lá, e as issues ficam só para erros e ideias. O formulário de issue já aponta para as Discussions |

> Rulesets em repositório **privado** exigem plano pago. No plano grátis eles funcionam quando o repositório é **público**, que também é o que permite baixar o instalador e a atualização automática.

O [CODEOWNERS](../.github/CODEOWNERS) põe você como revisor obrigatório de tudo, com atenção extra a `.github/`, `scripts/`, `apps/desktop/package.json` e à configuração do instalador.

## No dia a dia: issues

- Issues só chegam pelos formulários ([erro](../.github/ISSUE_TEMPLATE/bug.yml) e [ideia](../.github/ISSUE_TEMPLATE/ideia.yml)); a opção de issue em branco está desligada.
- Faltou informação? Peça na issue e ponha a etiqueta **`aguardando-resposta`**. O workflow [Issues paradas](../.github/workflows/issues-paradas.yml) cria a etiqueta na primeira vez que roda, tira ela sozinho quando quem abriu responde e fecha a issue depois de 30 dias sem resposta. Issues sem essa etiqueta nunca são fechadas sozinhas.
- Dúvida que chegou como issue: responda com o link das Discussions e feche.
- Um PR de fora que você queira mesmo aproveitar: ele é fechado sozinho. Leia o diff, e se a ideia for boa, refaça você mesmo na `develop`. Não junte o código de outra pessoa: é isso que mantém a licença simples.

## Regras para o código

- **Segurança:** as regras da [seção de segurança da arquitetura](arquitetura-detalhada.md#11-segurança) não podem regredir. Exemplos: nada de `shell: true` com dados de fora, texto de fora sempre por `fenceExternal`, todo handler IPC novo começa com `trusted(event)`.
- **Traduções:** a interface é escrita em português no código. Todo texto novo precisa da tradução em `apps/desktop/src/renderer/src/locales/en/` (o teste `lib/i18n.test.ts` acusa o que falta).
- **Testes:** mudança de comportamento vem com teste. Regra pura (sem Electron) vai numa função testável, como em `main/ptyCore.ts` ou `main/background.ts`.
- **Antes de enviar:** `pnpm typecheck` e `pnpm test`.
- **Mensagens de commit** em português, no formato `tipo: o que mudou` (`feat`, `fix`, `docs`, `test`, `refactor`, `chore`). Elas aparecem nas notas da versão. Exemplo: `fix: terminal não redimensiona ao dividir a tela`.

## Lançar uma versão

Quando a `develop` tiver o que você quer entregar:

```powershell
git checkout develop
git pull
pnpm release 0.3.3
```

O comando ([`scripts/release.mjs`](../scripts/release.mjs)):

1. confere que você está na `develop`, sem mudanças pendentes, igual ao GitHub, e que a tag ainda não existe;
2. roda tipos e testes (`--skip-checks` pula, se você acabou de rodar);
3. troca a versão em `apps/desktop/package.json` e no nome que o app usa com os servidores MCP;
4. faz o commit `chore: versão 0.3.3`, avança a `main` até a `develop` e cria a tag `v0.3.3`;
5. mostra o comando de envio. **Nada sai do seu computador até você rodar:**

```powershell
git push --atomic origin develop main v0.3.3
```

Depois:

1. **Actions → Release** gera o instalador (uns 8 minutos) e cria a release em **rascunho**.
2. Em **Releases**, abra o rascunho, revise as notas (o GitHub monta a partir dos commits) e clique em **Publish release**.
3. A partir daí o botão de download e a atualização automática do app já pegam a versão nova.

Se algo der errado antes do push, desfaça localmente (nada foi enviado ainda):

```powershell
git tag -d v0.3.3; git checkout main; git reset --hard origin/main; git checkout develop; git reset --hard origin/develop
```

Se o workflow falhar depois do push, corrija na `develop` e lance a próxima versão (`0.3.4`). Não mova nem apague a tag que já foi enviada: quem baixou precisa achar a mesma coisa.

### Número da versão

- `0.3.2 → 0.3.3`: só correções.
- `0.3.3 → 0.4.0`: recurso novo.
- `0.x → 1.0.0`: quando o app estiver estável para qualquer pessoa.

## Ver também

- [Instalador, assinatura e atualização](instalador.md): o que o workflow Release gera e como a atualização automática acha a versão nova
- [CONTRIBUTING.md](../CONTRIBUTING.md): como quem usa pode ajudar (issues, ideias, Discussions)
