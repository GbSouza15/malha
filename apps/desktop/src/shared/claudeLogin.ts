/**
 * Erros que querem dizer "entre de novo no Claude Code": login expirado, saiu da conta ou nunca entrou. Vale para a
 * mensagem do CLI, do SDK e do resultado de uma etapa (o app mostra o botão de entrar de novo).
 */
export function isLoginError(message: string | null | undefined): boolean {
  if (!message) return false;
  return /OAuth (session|token) (has )?expired|could not be refreshed|Not logged in|Please run \/login|Invalid bearer token|Failed to authenticate|authentication_error|login do Claude Code expirou/i.test(
    message,
  );
}
