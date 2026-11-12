import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Só a interface, no navegador, com a ponte simulada (sem Electron): `pnpm dev:web`.
// Serve para iterar no editor; a execução real só existe no app Electron.
export default defineConfig({
  root: "src/renderer",
  plugins: [react()],
  server: { port: 5273, strictPort: true },
});
