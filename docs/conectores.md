# Navegador e ferramentas MCP

O time usa coisas de fora do código de dois jeitos: o **navegador embutido** do Malha e as **ferramentas MCP** que você liga a cada agente.

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Navegador

O time abre sites, lê, clica e preenche num navegador embutido: a aba **Navegador** da sessão. Ela abre sozinha, ao lado da conversa, quando um agente começa a usá-lo. Escondido, ele continua funcionando para o agente.

- **Ligar no projeto:** engrenagem do projeto → **Navegador** → "Dev pode usar o navegador".
- **Logins ficam:** o que você entrar nele fica guardado e o agente pode usar. **Apagar logins e cookies** limpa tudo.
- **Ler é livre.** Clicar, digitar e Enter pedem sua liberação uma vez por site a cada pedido. Rótulos de risco (comprar, pagar, excluir, assinar…) pedem sempre.
- **Senha e cartão, só você digita.** O agente nunca preenche esses campos.
- Só `http(s)`. Downloads bloqueados, permissões do site negadas, diálogos respondidos sozinhos (alerta aceito, confirmação recusada), janelas novas abrem na mesma aba.
- O texto da página chega ao agente marcado como texto de fora. Parado 10 minutos, a página é fechada.
- Ferramentas do agente: abrir, ler, clicar, digitar, tecla, rolar, voltar e ver (uma foto da página, só com o painel aberto).
- **Modo design:** o botão de seta na barra do navegador deixa você clicar num elemento da página (Esc cancela). O clique não chega ao site. O seletor, o trecho do HTML, os estilos calculados e um print só do elemento entram no campo da Conversa, para você completar o pedido ("deixe este botão igual ao do topo"). O script de seleção roda num mundo isolado: a página não o vê nem o altera.

## Ferramentas MCP

Em **Agentes → Ferramentas** fica o cadastro de servidores MCP que dão novos poderes aos agentes: banco de dados, arquivos de outra pasta, GitHub, sistemas da empresa. Rodam no seu computador (ou num endereço), sem custo extra além do seu provedor de IA.

- **Cadastrar:** comece por uma sugestão (Navegador com Playwright, Arquivos de uma pasta, Memória de longo prazo) ou informe o seu: um programa (comando, argumentos e variáveis de ambiente) ou um endereço HTTP (com cabeçalhos).
- **Segredos:** valores de variáveis e cabeçalhos ficam cifrados pelo cofre do sistema e nunca voltam para a tela.
- **Testar** liga a ferramenta, lista o que ela oferece e desliga, sem gastar nada.
- **Ligar a um agente:** na configuração do agente. Ligar é liberar: o agente usa as ferramentas daquele servidor sem perguntar, e cada agente só vê as dele (`--strict-mcp-config`).
- **Apagar** uma ferramenta tira ela dos agentes. Um agente que aponta para uma ferramenta apagada não começa (o erro diz qual).

Onde funciona:

| Runner | Como a ferramenta chega |
|---|---|
| Claude Code | Arquivo `--mcp-config` temporário, para os segredos não irem na linha de comando |
| Agent SDK | Opção `mcpServers` |
| Codex | `-c mcp_servers.…`, com os segredos pelo ambiente e `default_tools_approval_mode="approve"` |

No Windows, `npx`/`npm` e scripts `.cmd` rodam pelo `cmd /c`.
