/**
 * A mensagem de um erro para mostrar na tela. Erros que vêm do processo principal chegam com o prefixo do Electron
 * ("Error invoking remote method 'canal': Error: …"), que não diz nada a quem usa o app: ele sai.
 */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err);
}
