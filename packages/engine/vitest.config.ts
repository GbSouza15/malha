import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Vários testes usam git de verdade (worktrees, merges) e processos reais; num disco ou antivírus
    // lento passam dos 5 s padrão sem estar errados.
    testTimeout: 60_000,
  },
});
