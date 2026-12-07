# Celular (Telegram)

Fale com o time do projeto pelo Telegram, de qualquer lugar, enquanto o Malha está aberto no computador. O bot é seu, e não há servidor do Malha no meio. Por dentro: [arquitetura, Celular](arquitetura-detalhada.md#celular-telegram).

[← Voltar ao README](../README.md) · [Índice da documentação](README.md)

## Ligar

1. No Telegram, mande `/newbot` ao @BotFather e copie o token.
2. Cole o token na tela **Celular**. Ele fica cifrado neste computador e não passa por nenhum servidor do Malha.
3. **Parear:** o app mostra um código de uso único (`/start 123456`, vale 10 minutos) e um link que abre o bot. Mande o código pelo Telegram.

Depois do pareamento, só o chat (e a pessoa) que mandou o código é atendido. O resto é ignorado.

## Usar

- A mensagem vira pedido na Conversa do projeto escolhido. Se a Conversa do projeto está aberta, a mensagem aparece nela; senão, vai à conversa mais recente do projeto (ou a uma nova).
- Com o time trabalhando, a mensagem vira um recado para o líder, como quando você digita durante.
- `@nome` fala com alguém do time.
- A resposta volta ao Telegram quando o time termina, com o custo e quantos arquivos ficaram no app. Enquanto roda, o bot mostra "digitando".
- Quando o agente pede permissão, chegam os botões **Permitir** e **Recusar**. Responder no app apaga os botões ("respondido no Malha").

| Comando | O que faz |
|---|---|
| `/projetos` | Lista os projetos |
| `/projeto 2` (ou o nome) | Escolhe o projeto |
| `/status` | Mostra o que está rodando |
| `/parar` | Para as execuções do time daquele projeto |
| `/nova` | Começa outra conversa |
| `/ajuda` | Mostra os comandos |

## Limites e segurança

- **Só texto por enquanto.** Foto, áudio e arquivo recebem um aviso.
- **Só com o app aberto.** O Malha lê o bot enquanto está aberto, então não precisa de endereço público. Uma mensagem mandada com o app fechado (mais de 10 minutos antes de chegar) não vira pedido: o bot avisa e pede para mandar de novo.
- **Mensagem encaminhada** é texto de outra pessoa: vai ao agente marcada como texto de fora e não aceita `@nome`.
- **Pareamento:** código de 6 dígitos, só em chat privado, 5 tentativas erradas e acabou.
- **Token:** só é aceito no formato do BotFather, nunca vai à tela e é trocado por `•••` em qualquer mensagem de erro. Trocar pelo token de outro bot desfaz o pareamento.
- **Permissões** só vão ao Telegram para execuções que vieram de lá, e só o dono responde, uma vez.
