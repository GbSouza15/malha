import { defineConfig } from "vitest/config";

// Cada cadastro/login roda scrypt de verdade (de propósito caro), então os testes de HTTP levam alguns segundos.
export default defineConfig({ test: { testTimeout: 30_000 } });
