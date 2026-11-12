// Preferências simples do usuário (últimos valores digitados). `localStorage` pode falhar ou vir
// vazio (janela privada, dados limpos): nesse caso só não lembramos da próxima vez.

export function loadPref(key: string, fallback = ""): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function savePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* sem armazenamento */
  }
}
