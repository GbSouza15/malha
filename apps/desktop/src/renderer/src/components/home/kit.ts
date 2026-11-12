import type * as THREE from "three";
import type { Motion } from "../../lib/home";

// O que as cenas da tela de início compartilham.

export interface SceneHandle {
  setMotion(m: Motion): void;
  /** A câmera "entra" na cena (para a transição até os pipelines). */
  dive(): Promise<void>;
  dispose(): void;
}

/** Uma cena pintada inteira por um shader, num retângulo que cobre a tela. */
export interface ShaderScene {
  fragment: string;
  /** Uniforms próprios da cena (cores, sol…). Os comuns (tempo, tamanho, mouse, mergulho) o host põe. */
  uniforms: Record<string, THREE.IUniform>;
  /** Escala da resolução: cenas pesadas desenham com menos pixels e o navegador amplia (fica macio, não serrilhado). */
  resolution: number;
}

export const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/** Funções de ruído usadas pelos shaders (valor + fbm). */
export const GLSL_NOISE = `
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1,0)), u.x), mix(hash12(i + vec2(0,1)), hash12(i + vec2(1,1)), u.x), u.y);
}
float fbm(vec2 p){
  float s = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 6; i++) { s += a * vnoise(p); p = m * p; a *= 0.5; }
  return s;
}
`;
