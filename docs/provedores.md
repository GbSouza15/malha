# IA: chave, provedores e consumo

O Malha não cobra nada e não passa por servidor nenhum para usar a IA. Você escolhe de onde ela vem em **Configurações → Fonte de IA**. Esta página explica cada opção, como escolher o esforço do modelo e como acompanhar tokens e limites. Por dentro: [arquitetura, seção 10](arquitetura-detalhada.md#10-runners).

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Fontes de IA

Como o [herdr](https://herdr.dev) e outras ferramentas de agentes, o Malha usa os programas que **você já tem instalados**, com o login que você já fez neles. Ele não vê nem guarda esse login.

| Opção | O que precisa | Como paga |
|---|---|---|
| **Claude Code instalado neste computador** (o padrão) | O `claude` instalado e logado | Pela sua assinatura do Claude ou conta da Anthropic, como no próprio Claude Code |
| **Codex instalado neste computador** | O `codex` (ou o app Codex) instalado e logado | Pela sua assinatura do ChatGPT ou chave da OpenAI, como no próprio Codex |
| **Minha API key da Anthropic** | Uma chave do console da Anthropic | Por uso, na sua conta da Anthropic |

Em **Configurações → Fonte de IA**, cada opção mostra se o programa foi encontrado e onde. No terminal do Malha (aba Terminal), o Claude Code, o Codex, o Gemini e o Aider também abrem direto, como num terminal comum.

### Claude Code instalado

- Instale pelo PowerShell com `irm https://claude.ai/install.ps1 | iex` e entre uma vez rodando `claude`.
- O Malha procura o `claude` no PATH. As etapas rodam pelo `claude -p` e, quando precisam perguntar algo no meio, pelo Agent SDK apontando para o mesmo `claude`.
- Nenhuma configuração do repositório é carregada (`--setting-sources ""`): só o `CLAUDE.md`, que o Malha lê e cola no pedido.

> **Sobre a assinatura:** a Anthropic diz que a assinatura Pro/Max é para os apps dela (Claude Code, claude.ai, app de desktop), e já bloqueou ferramentas de terceiros que usavam o login por conta própria. O Malha não usa o login: ele abre o Claude Code instalado. Mesmo assim, comandar o Claude Code por dentro de outro app é uma zona cinzenta nos termos. Se quiser ficar 100% dentro das regras, use a API key. Isto é um resumo, não aconselhamento jurídico: leia os termos vigentes.

### Codex instalado

- Instale o app Codex ou rode `npm install -g @openai/codex`, e entre com `codex login`.
- O Malha acha a versão mais nova instalada (PATH e `%LOCALAPPDATA%\OpenAI\Codex\bin`) e roda `codex exec`, sem a sua configuração pessoal (`--ignore-user-config`).
- Com o Codex como fonte, **cada agente trabalha sozinho**: o Codex ainda não chama outros agentes, então quem conversa com você faz o trabalho e os outros do time continuam a um `@nome` de distância.
- O modelo é o padrão da sua conta do Codex.

### Minha API key da Anthropic

- A chave fica cifrada neste computador pelo cofre do sistema (DPAPI, via `safeStorage`) em `%APPDATA%\Malha\secrets.bin`.
- A interface nunca a recebe de volta: mostra só uma dica, como `sk-ant-…a1b2`.
- **Testar** confere a chave com `GET /v1/models`, sem gastar créditos.
- Cada agente roda pelo Claude Agent SDK num processo cujo ambiente é montado do zero:
  - variáveis `ANTHROPIC_*` e `CLAUDE*` do computador são descartadas;
  - `CLAUDE_CONFIG_DIR` é uma pasta própria do app (nada do login, `settings.json` ou `CLAUDE.md` de quem usa);
  - `settingSources: []`;
  - o runner **aborta se a autenticação não vier da chave informada**.
- O instalador normal leva o binário do Claude Code que o SDK usa; o instalador enxuto (`dist:personal`) não leva, então nele use o Claude Code ou o Codex instalados.

### Login do Claude Code

Na assinatura, as etapas do Claude usam o login do próprio `claude`, que é separado do app Claude.

- O Malha confere esse login ao abrir e quando a janela volta ao foco (`claude auth status`, no máximo a cada 5 minutos, sem gastar tokens).
- Se expirou, aparece um aviso no alto com **Entrar de novo**. O mesmo botão aparece junto da etapa ou da mensagem da conversa que falhou por isso.
- **Entrar de novo** roda `claude auth login`: o navegador abre na página da Anthropic, você entra e autoriza, e cola no Malha o código que a página mostra.
- A senha fica só com a Anthropic. O Malha só abre links da própria Anthropic.
- Quem preferir o terminal pode rodar `claude auth login` e clicar em **Já entrei**.

## Esforço

Ao lado do modelo (no bloco, no painel, no agente salvo e no coordenador da conversa) dá para escolher quanto o modelo pensa antes de agir.

| Na tela | No arquivo |
|---|---|
| Baixo | `"effort": "low"` |
| Médio | `"medium"` |
| Alto | `"high"` |
| Muito alto | `"xhigh"` |
| Máximo | `"max"` |

- Mais alto acerta mais em tarefas difíceis, mas gasta mais tokens e demora mais. Vazio é o padrão do modelo.
- A lista mostra só os níveis que o modelo escolhido aceita (vem do Claude Code e da conta do Codex) e some quando o modelo não tem esforço.
- No Claude, vai como `--effort` (ou a opção `effort` do SDK). No Codex, vai como `model_reasoning_effort`, e "Máximo" vira "xhigh", o mais alto que ele tem.

## Tokens

Cada etapa de agente guarda quantos tokens gastou: entrada nova, lida do cache (bem mais barata), gravada no cache e saída, e os modelos que trabalharam.

- Os números vêm do próprio Claude Code (`modelUsage`, que soma os subagentes), do SDK e do Codex (`turn.completed`).
- Aparecem na linha da etapa e no total da execução ("15 mil tokens · 73% do cache"), no detalhe da etapa, no relatório, na conversa enquanto ela trabalha e em cada resposta do histórico. O detalhe de cada parte aparece ao passar o mouse.
- No Codex não há custo em dólar (conta nos limites do plano), mas os tokens aparecem igual.

### Economia de tokens

O Malha corta o que cada etapa manda ao modelo sem mudar o que ela consegue fazer. Medido no Claude Code, numa etapa que só responde "ok": de **~30 mil para ~5 mil tokens de entrada** (só leitura) e **~700** numa etapa sem ferramentas.

- **Só as ferramentas da etapa** (`--tools`): antes ia a definição de todas as ferramentas do Claude Code, mesmo as que a etapa nunca usa (`--allowed-tools` só libera, não tira). Era quase todo o desperdício.
- **Nenhuma configuração em cada etapa** (`--setting-sources ""`, `settingSources: []` no SDK): nem as de quem usa o Malha (plugins, hooks) nem as do repositório. Um `.claude/settings.json` do repositório pode ter hooks, que rodariam comandos sem perguntar (um PR de fora viraria código executando no seu computador). As instruções do repositório continuam valendo: o Malha lê o `CLAUDE.md` e o `.claude/CLAUDE.md` da pasta e cola no pedido da etapa (até 40 mil caracteres).
- **Cache entre etapas e execuções** (`--exclude-dynamic-system-prompt-sections`, `excludeDynamicSections`): pasta, git e ambiente saem do prompt de sistema, que fica igual entre worktrees.
- **Etapa sem ferramentas** (só escreve): um prompt mínimo no lugar do prompt inteiro do Claude Code. A saída estruturada continua funcionando.
- **Passagem enxuta entre etapas:** o texto da etapa anterior vai como texto (não JSON escapado); a saída de comandos leva o código de saída, o começo (2 mil caracteres) e o fim (6 mil, onde ficam os erros); juntar mostra cada ramo com um título; o resto vai em JSON compacto. A passagem inteira tem teto de 40 mil caracteres, sempre com aviso do que foi cortado.
- **Voltar a uma etapa continua a sessão dela:** num laço (verificar → corrigir, dev ⇄ revisor) ou com aprovação devolvida, a etapa guarda a sessão na primeira visita e, nas seguintes, continua dela recebendo só o que voltou, sem a tarefa e os anexos de novo e sem reler o repositório. Se a sessão não abrir, roda do zero.

## Uso

O [entalhe](app.md#entalhe) mostra os limites do plano e o gasto do dia:

- **Limites do plano**, lidos dos próprios Claude Code (`/usage`, API experimental do SDK) e Codex (`account/rateLimits/read` do app server), sem gastar nada. Cada plano define as próprias janelas: o Claude tem 5 horas e semana; o Codex Free tem 30 dias.
- **Gasto de hoje**, contado nos registros locais (`~/.claude/projects`, `~/.codex/sessions`), incluindo o uso fora do Malha. Não conta outros computadores.

Na conversa, cada resposta mostra quanto custou e o cabeçalho mostra o total da conversa.
