// Texto de fora (página, comentário de PR, saída de terminal) chega ao agente dentro de um envelope.

/** Texto de fora dentro de um envelope: quem escreveu não consegue fechar o envelope e falar "por fora" dele. */
export function fenceExternal(tag: string, text: string): string {
  const clean = text.replace(new RegExp(`</?\\s*${tag}\\s*>`, "gi"), "");
  return `<${tag}>\n${clean}\n</${tag}>`;
}
