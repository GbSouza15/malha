# Como contribuir com o Malha

Obrigado por querer ajudar. Este guia diz como uma mudança chega ao Malha, do primeiro passo até a versão publicada.

## Quem decide o quê

- **Qualquer pessoa** pode abrir issues e pull requests.
- **O mantenedor** ([GbSouza15](https://github.com/GbSouza15)) revisa, aprova e junta os pull requests. Ninguém mais tem permissão de escrita nas branches `main` e `develop`.
- **Versões** (tags `vX.Y.Z`, instaladores e releases) são geradas e publicadas só pelo mantenedor.

## O caminho de uma mudança

1. **Comece por uma issue** quando a mudança for grande (recurso novo, mudança de comportamento, dependência nova). Assim a ideia é combinada antes de você gastar tempo. Correções pequenas e de texto podem ir direto para o PR.
2. **Faça um fork** e crie uma branch a partir da `develop`: `fix/terminal-redimensionar`, `feat/agente-opencode`, `docs/instalador`.
3. **Abra o pull request contra a `develop`**, nunca contra a `main`. Preencha o modelo do PR.
4. **A checagem automática** (tipos e testes no Windows) roda no PR. Ela precisa passar. Na primeira contribuição de alguém, o mantenedor libera a checagem antes.
5. **Revisão:** o mantenedor comenta, pede ajustes ou aprova. Responda os comentários no próprio PR.
6. **Merge:** o mantenedor junta com *squash* (um commit por PR na `develop`).
7. **Versão:** de tempos em tempos, o mantenedor leva a `develop` para a `main`, gera a versão e publica a release.

## Antes de abrir o PR

```powershell
pnpm install
pnpm typecheck
pnpm test
```

- **Segurança:** leia a [seção de segurança da arquitetura](docs/arquitetura-detalhada.md#11-segurança). As regras dela não podem regredir. Exemplos: nada de `shell: true` com dados de fora, texto de fora sempre por `fenceExternal`, todo handler IPC novo começa com `trusted(event)`.
- **Traduções:** a interface é escrita em português no código. Todo texto novo precisa da tradução em `apps/desktop/src/renderer/src/locales/en/` (o teste `lib/i18n.test.ts` acusa o que falta).
- **Testes:** mudança de comportamento vem com teste. Regra pura (sem Electron) vai numa função testável, como em `main/ptyCore.ts` ou `main/background.ts`.
- **Um assunto por PR.** Dois assuntos, dois PRs.
- **Não mude** a versão em `package.json`, os workflows em `.github/` nem a configuração do instalador, a não ser que a issue peça. Isso é do mantenedor.
- **Só Windows**, por enquanto. Suporte a Mac e Linux é uma decisão do projeto: abra uma issue antes.

## Mensagens de commit

Em português, no formato `tipo: o que mudou`:

| Tipo | Quando |
|---|---|
| `feat` | recurso novo |
| `fix` | correção |
| `docs` | só documentação |
| `test` | só testes |
| `refactor` | muda o código sem mudar o comportamento |
| `chore` | build, dependências, versão |

Exemplo: `fix: terminal não redimensiona ao dividir a tela`.

## Falhas de segurança

Não abra issue pública. Veja [SECURITY.md](SECURITY.md).

## Licença

O Malha é [Apache 2.0](LICENSE). Ao enviar uma contribuição, você concorda que ela é distribuída sob a mesma licença (seção 5 da Apache 2.0) e que tem o direito de enviá-la.
