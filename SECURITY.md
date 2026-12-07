# Segurança

## Como avisar de uma falha

Não abra issue pública. Use **Security → Report a vulnerability** neste repositório (aviso privado do GitHub). Conte:

- o que acontece e o que um atacante consegue com isso;
- como reproduzir (versão do Malha, passos, um exemplo mínimo);
- se você já sabe, onde no código está o problema.

A resposta vem no próprio aviso. Depois da correção publicada, a falha é descrita na release, com o seu crédito se você quiser.

## Versões cobertas

Só a última versão publicada em **Releases** recebe correções de segurança.

## O que já está no desenho

As regras de segurança do app (isolamento do Electron, texto de fora cercado, permissões dos agentes, atualização conferida por hash e assinatura) estão na [arquitetura, seção 11](docs/arquitetura-detalhada.md#11-segurança).
