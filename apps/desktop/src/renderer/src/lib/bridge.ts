import type { MalhaApi } from "../../../shared/api";

// No Electron, o preload injeta `window.malha`. Fora dele (navegador, `vite` puro), e só em desenvolvimento, cai
// numa ponte de simulação (lib/simBridge.ts), carregada sob demanda para não entrar no build de produção.

declare global {
  interface Window {
    malha?: MalhaApi;
  }
}

export const isSimulated = !window.malha;
export const bridge: MalhaApi =
  window.malha ??
  (import.meta.env.DEV
    ? (await import("./simBridge")).createSimulatedBridge()
    : (() => {
        throw new Error("Malha: a ponte com o processo principal (window.malha) não foi carregada.");
      })());
