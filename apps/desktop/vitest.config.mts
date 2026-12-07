import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    setupFiles: ["./vitest.setup.ts"],
    // O cache de módulos em disco guardaria a lista antiga do import.meta.glob (dicionários de idioma novos não entrariam)
    fsModuleCache: false,
  },
});
