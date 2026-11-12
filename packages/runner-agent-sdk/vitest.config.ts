import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Os testes de integração sobem o binário real do Claude Code contra uma API falsa local: levam segundos.
    testTimeout: 90_000,
  },
});
