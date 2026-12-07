# Manutenção: aceitar contribuições e lançar versões

Esta página é para o mantenedor. Quem quer contribuir lê o [CONTRIBUTING.md](../CONTRIBUTING.md).

[← Voltar à documentação](README.md)

A regra é simples: **qualquer pessoa pode propor, só o mantenedor aceita e lança.** Ninguém além de você escreve na `develop` ou na `main`, ninguém cria tag de versão e nada vira instalador sem você clicar em **Publish release**.

```
fork da pessoa ──PR──▶ develop ──(pnpm release)──▶ main + tag vX ──▶ Actions: Release ──▶ rascunho ──(você publica)──▶ app se atualiza
                 ▲                    ▲                                                        ▲
           CI "checks" +        só você roda                                            só você clica
          sua aprovação
```

## Configurar o GitHub (uma vez)

Os arquivos já estão no repositório; falta ligar no GitHub. Tudo em **Settings** do repositório.

| Onde | O que fazer | Por quê |
|---|---|---|
| **Rules → Rulesets → New ruleset → Import a ruleset** | Importe [`.github/rulesets/branches.json`](../.github/rulesets/branches.json) e depois [`.github/rulesets/tags.json`](../.github/rulesets/tags.json) | `main` e `develop` só mudam por PR aprovado com o CI verde; só você cria, move ou apaga tags `v*`. Você (Admin) fica na lista de exceção para conseguir rodar `pnpm release` e enviar |
| **Actions → General → Fork pull request workflows** | Marque **Require approval for all outside collaborators** | O CI de um PR de fora só roda depois que você olhar o código e aprovar |
| **Actions → General → Workflow permissions** | **Read repository contents** | Workflows sem permissão de escrita por padrão (o Release pede a dele) |
| **Security → Private vulnerability reporting** | **Enable** | Falhas de segurança chegam em particular, como diz o [SECURITY.md](../SECURITY.md) |
| **General → Pull Requests** | Deixe só **Allow squash merging** e marque **Automatically delete head branches** | Cada PR vira um commit limpo na `develop` |
| **Collaborators** | Não adicione ninguém com escrita | Quem contribui usa fork; escrita no repositório pula as regras de quem não é Admin |

> Rulesets em repositório **privado** exigem plano pago. No plano grátis eles funcionam quando o repositório é **público**, que também é o que permite baixar o instalador e a atualização automática.

O [CODEOWNERS](../.github/CODEOWNERS) põe você como revisor obrigatório de tudo, com atenção extra a `.github/`, `scripts/`, `apps/desktop/package.json` e à configuração do instalador. O CI avisa no PR quando um desses arquivos muda.

## No dia a dia: revisar um PR

1. Chega um PR para a `develop`. Se for de alguém de fora, o GitHub pede sua aprovação para rodar o CI: **leia o diff antes de aprovar**, principalmente se mexe em `package.json`, `pnpm-lock.yaml`, scripts ou workflows.
2. Espere o check **checks** ficar verde (tipos e testes no Windows).
3. Revise com as regras do [CONTRIBUTING.md](../CONTRIBUTING.md) e da [seção de segurança](arquitetura-detalhada.md#11-segurança). Peça mudanças pelo próprio PR.
4. Aprove e clique em **Squash and merge**. Ajuste o título do commit se precisar (`feat:`, `fix:`, `docs:`…), porque ele aparece nas notas da versão.

PR que muda versão, workflows ou o instalador sem você ter pedido: feche com um agradecimento e explique que essas partes ficam com o mantenedor.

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
- [CONTRIBUTING.md](../CONTRIBUTING.md): o caminho de quem contribui
