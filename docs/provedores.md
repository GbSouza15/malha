# IA: chave, provedores e consumo

O Malha não cobra nada e não passa por servidor nenhum para usar a IA. Você escolhe de onde ela vem em **Configurações → Fonte de IA**. Esta página explica cada opção, como escolher o esforço do modelo e como acompanhar tokens e limites. Por dentro: [arquitetura, seção 10](arquitetura-detalhada.md#10-runners).

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Fontes de IA

| Opção | Para quem | Como paga |
|---|---|---|
| **Minha API key da Anthropic** | Todos | Pela sua conta na Anthropic |
| **Outro provedor** | Todos | Pelo provedor (ou nada, com Ollama) |
| **Claude Code instalado (uso pessoal)** | Só no build pessoal, em desenvolvimento ou com `MALHA_ALLOW_CLAUDE_CODE=1` | Pela sua assinatura do Claude |

Pipelines só com comandos, aprovações e forks rodam **sem chave**.

### Minha API key da Anthropic

- A chave fica cifrada neste computador pelo cofre do sistema (DPAPI, via `safeStorage`) em `%APPDATA%\Malha\secrets.bin`.
- A interface nunca a recebe de volta: mostra só uma dica, como `sk-ant-…a1b2`.
- **Testar** confere a chave com `GET /v1/models`, sem gastar créditos.
- Cada agente roda pelo Claude Agent SDK num processo cujo ambiente é montado do zero:
  - variáveis `ANTHROPIC_*` e `CLAUDE*` do computador são descartadas;
  - `CLAUDE_CONFIG_DIR` é uma pasta própria do app (nada do login, `settings.json` ou `CLAUDE.md` de quem usa);
  - `settingSources: []`;
  - o runner **aborta se a autenticação não vier da chave informada**.

### Outro provedor

O mesmo time e as mesmas ferramentas rodam com outros modelos.

| Provedor | Observação |
|---|---|
| OpenRouter | Vários modelos por uma chave |
| DeepSeek | |
| Kimi | |
| GLM | Os modelos GLM (Z.ai) |
| Ollama | Modelos abertos no seu computador, sem custo por uso e sem mandar o código para fora. Precisa do Ollama 0.14 ou mais novo |
| Outro compatível | Qualquer servidor que fale o formato da API da Anthropic (LiteLLM, vLLM, llama.cpp, um gateway da empresa…) |

- Escolha o provedor, o modelo (a lista vem do provedor quando ele publica) e cole a chave.
- **Testar** manda uma mensagem de 1 token.
- O endereço precisa ser https (http só em `localhost`, para o Ollama). A chave fica cifrada, vai só a esse endereço e aparece como `•••` nos erros.
- O uso é cobrado pelo provedor, e o custo que o Malha mostra pode não bater com o dele.

### Claude Code instalado (uso pessoal)

Só no build pessoal (`dist:personal`), em desenvolvimento ou com `MALHA_ALLOW_CLAUDE_CODE=1`. As etapas usam o login do `claude` já instalado. O Codex instalado também pode ser usado assim, com a assinatura ChatGPT de quem está logado. Veja [Instalador → build pessoal](instalador.md#build-pessoal).

> **Termos da Anthropic (para quem for distribuir um build):** um app de terceiros precisa usar a API key (ou credenciais de nuvem) do **usuário final**. Não pode oferecer login claude.ai nem rotear por assinaturas. Por isso o instalador de distribuição (`dist`) não mostra o login pessoal. "Claude" e "Anthropic" não devem estar no nome ou no logo. Isto é um resumo, não aconselhamento jurídico: leia os termos vigentes.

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

A área **Uso** mostra:

- **Limites do plano**, lidos dos próprios Claude Code (`/usage`, API experimental do SDK) e Codex (`account/rateLimits/read` do app server), sem gastar nada. Cada plano define as próprias janelas: o Claude tem 5 horas e semana; o Codex Free tem 30 dias. Quando o plano não tem limite mensal, o mês aparece só no consumo.
- **Consumo de 7 e 30 dias**, contado nos registros locais (`~/.claude/projects`, `~/.codex/sessions`), incluindo o uso fora do Malha. Não conta outros computadores.

A [tela de início](app.md#tela-de-início) e o [entalhe](app.md#entalhe) também mostram o gasto do dia.
