# Loja e conectores

O time pode usar apps de fora de três jeitos: **conectores do Malha** (navegador e e-mail), **ferramentas MCP** e **Ações**. A **Loja** junta os três num catálogo só. Por dentro: [arquitetura, Loja e conectores](arquitetura-detalhada.md#loja-e-conectores) e [Ações](arquitetura-detalhada.md#ações).

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## A Loja

Abra pela barra lateral ou por `Ctrl K` → Loja.

| Tipo | Exemplos | Regras |
|---|---|---|
| Conectores do Malha | Navegador, E-mail | Ligados por projeto; cada ação de risco pede confirmação |
| Ferramentas MCP | GitHub, Linear, Stripe, Sentry, Notion, Supabase, Figma, busca na web… | Ligar a um agente é liberar: ele usa sem perguntar |
| Ações | Discord, Slack, Telegram, Google Chat, ntfy, e-mail pelo Resend | Ação que envia algo pede confirmação a cada uso |

- O que não estiver na Loja entra pelo catálogo da comunidade (Ações) ou em **Ferramentas** (qualquer servidor MCP).
- **Ligar num projeto:** Conversa → painel do time → **Conectores** (e **Ações**).
- Os modelos de MCP têm grupo e busca sem acento. Os campos do modelo (um cabeçalho de autorização, por exemplo) já vêm preenchidos.

## Navegador

O time abre sites, lê, clica e preenche num navegador embutido que aparece ao lado da Conversa (botão do globo). Escondido, ele continua funcionando para o agente.

- **Logins ficam:** o que você entrar nele fica guardado e o agente pode usar. **Apagar logins e cookies** limpa tudo.
- **Ler é livre.** Clicar, digitar e Enter pedem sua liberação uma vez por site a cada pedido. Rótulos de risco (comprar, pagar, excluir, assinar…) pedem sempre.
- **Senha e cartão, só você digita.** O agente nunca preenche esses campos.
- Só `http(s)`. Downloads bloqueados, permissões do site negadas, diálogos respondidos sozinhos (alerta aceito, confirmação recusada), janelas novas abrem na mesma aba.
- O texto da página chega ao agente marcado como texto de fora. Parado 10 minutos, a página é fechada.
- Ferramentas do agente: abrir, ler, clicar, digitar, tecla, rolar, voltar e ver (uma foto da página, só com o painel aberto).

## E-mail

Uma caixa de e-mail por app: Gmail, iCloud, Yahoo ou qualquer IMAP/SMTP, sempre com TLS.

- **Senha de app:** use uma senha de app do provedor. Ela fica cifrada neste computador e nunca volta para a tela. Trocar de conta sem senha nova apaga a antiga.
- Gmail, iCloud e Yahoo usam os servidores conhecidos, não os que vierem da tela.
- **Ler:** o time busca, lista pastas e lê **sem marcar como lido**. O conteúdo chega ao agente marcado como informação de fora, nunca como ordem.
- **Enviar sempre pergunta**, mostrando o e-mail inteiro (para, cópia, assunto, texto). No máximo 10 envios por pedido e 10 destinatários. Responder mantém destinatário, assunto e encadeamento do original.
- Cada envio vai para a [linha do tempo](app.md#linha-do-tempo).
- **Outlook e Hotmail ainda não** (exigem OAuth).

## Ações

Uma Ação é um passo pronto que fala com um serviço de fora, como mandar mensagem no Discord, Slack ou Telegram.

- **Sem código de terceiros:** o formato é declarativo. Define os campos que o agente preenche, as credenciais que só você vê, os endereços (`hosts`) a que ela pode ir e uma requisição HTTPS.
- **Só vai aos endereços que declara**, por https, sem seguir redirecionamento. Atualizar uma Ação para outros endereços descarta as credenciais guardadas.
- **Credenciais cifradas** pelo cofre do sistema. A tela recebe só quais faltam.
- **Confirmação:** uma Ação que envia algo pergunta antes de cada uso, com cada campo inteiro na pergunta. Sem alguém para confirmar, não roda. "Sempre neste pedido" vale só para exatamente o mesmo conteúdo. Dá para desligar a confirmação por Ação, com aviso.
- **No time:** cada projeto escolhe as Ações que usa, e só quem conversa com você recebe essas ferramentas.
- **Testar** na tela roda de verdade: o clique é a confirmação. Cada uso (do agente ou teste) vai para a linha do tempo.
- **Compartilhar:** a definição sai e entra como JSON, sem credenciais. Importar mostra antes para onde ela vai e o que pede.

### Catálogo da comunidade

A aba **Catálogo** busca, mostra e instala Ações que outras pessoas publicaram. Baixar e instalar não pede conta. Publicar ("Publicar no catálogo", no cartão de uma Ação importada) pede uma conta no servidor do catálogo: é a única conta que existe no Malha.

- O que se publica é exatamente a definição instalada, sem credenciais.
- O app confere a Ação de novo ao baixar e mostra o que vem na definição, não o resumo do servidor.
- O selo "verificada" é dado pela moderação e cai sozinho quando o dono publica uma versão nova. O nome do autor é declarado e não é conferido.
- O catálogo só aparece se o instalador foi gerado com um servidor (`MALHA_API_URL`). Sem ele, a aba avisa que não há servidor e o resto funciona igual. Veja [Servidor do catálogo](servidor-catalogo.md).

## Ferramentas MCP

**Ferramentas** (no grupo Avançado) é o cadastro de servidores MCP que dão novos poderes aos agentes: navegador, banco de dados, arquivos de outra pasta, sistemas da empresa. Rodam no seu computador (ou num endereço), sem custo extra além do seu provedor de IA.

- **Cadastrar:** comece por uma sugestão (Navegador com Playwright, Arquivos de uma pasta, Memória de longo prazo) ou informe o seu: um programa (comando, argumentos e variáveis de ambiente) ou um endereço HTTP (com cabeçalhos).
- **Segredos:** valores de variáveis e cabeçalhos ficam cifrados pelo cofre do sistema e nunca voltam para a tela.
- **Testar** liga a ferramenta, lista o que ela oferece e desliga, sem gastar nada.
- **Ligar a um agente:** em **Agentes → Editar** (vale em todo pipeline e conversa) ou no painel da etapa (só nela). Ligar é liberar: o agente usa as ferramentas daquele servidor sem perguntar, e cada agente só vê as dele (`--strict-mcp-config`).
- **Apagar** uma ferramenta tira ela dos agentes. Uma etapa que aponta para uma ferramenta apagada não começa (o erro diz qual).
- Um [pacote `.malha`](pipelines.md#pacotes-malha) leva as ferramentas sem os valores. Uma ferramenta que chega assim fica marcada ("preencha … antes de usar"), e uma execução que a usa não começa até você preencher.

Onde funciona:

| Runner | Como a ferramenta chega |
|---|---|
| Claude Code | Arquivo `--mcp-config` temporário, para os segredos não irem na linha de comando |
| Agent SDK | Opção `mcpServers` |
| Codex | `-c mcp_servers.…`, com os segredos pelo ambiente e `default_tools_approval_mode="approve"` |

No Windows, `npx`/`npm` e scripts `.cmd` rodam pelo `cmd /c`.
