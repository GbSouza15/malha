/// <reference types="electron-vite/node" />
// Substituídos pelo Vite no build (veja `buildEnv` em electron.vite.config.ts). Em testes não existem: use `typeof`.
declare const __MALHA_API_URL__: string;
declare const __MALHA_LICENSE_PUBLIC_KEY__: string;
declare const __MALHA_PERSONAL__: boolean;
