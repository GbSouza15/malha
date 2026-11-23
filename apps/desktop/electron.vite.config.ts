import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import type { PluginOption } from "vite";

// Pacotes do workspace são TypeScript puro (main: ./src/index.ts), então precisam
// entrar no bundle do processo principal em vez de serem tratados como dependências externas.
const workspacePackages = [
  "@malha/engine",
  "@malha/graph-schema",
  "@malha/license",
  "@malha/runner-agent-sdk",
  "@malha/runner-claude-cli",
  "@malha/store-sqlite",
];

// CSP só no build: em desenvolvimento o HMR do React injeta script inline.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // React Flow posiciona nós com style inline
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
].join("; ");

const csp: PluginOption = {
  name: "malha-csp",
  apply: "build",
  transformIndexHtml: (html) =>
    html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
};

// Servidor Malha e chave pública das licenças: gravados no build (MALHA_API_URL e MALHA_LICENSE_PUBLIC_KEY).
// Vazios = app 100% local, sem contas nem limites de plano. O app instalado só obedece ao que foi gravado aqui.
const buildEnv = {
  __MALHA_API_URL__: JSON.stringify(process.env.MALHA_API_URL ?? ""),
  __MALHA_LICENSE_PUBLIC_KEY__: JSON.stringify(process.env.MALHA_LICENSE_PUBLIC_KEY ?? ""),
};

// `--mode personal`: build para uso próprio neste computador (login do claude, sem o binário de 285 MB). Nunca distribuir.
export default defineConfig(({ mode }) => ({
  main: {
    define: { ...buildEnv, __MALHA_PERSONAL__: JSON.stringify(mode === "personal") },
    build: { externalizeDeps: { exclude: workspacePackages } },
  },
  // Sem "type": "module" neste pacote, o preload sai em CJS, o que o sandbox do Electron exige.
  preload: {},
  renderer: {
    plugins: [react(), csp],
    // Duas páginas: a janela do Malha e o entalhe (leve, sem o editor nem o canvas)
    build: {
      // Minificado: o React sozinho cai de ~520 KB para ~180 KB, menos para ler e compilar a cada janela aberta
      minify: true,
      rollupOptions: {
        input: { index: resolve(__dirname, "src/renderer/index.html"), notch: resolve(__dirname, "src/renderer/notch.html") },
      },
    },
  },
}));
