import * as THREE from "three";
import type { GradientLook } from "../../lib/home";
import { GLSL_NOISE, type ShaderScene } from "./kit";

// O fundo da marca: um gradiente gerado (cores e formas novas a cada vez) com uma malha de linhas finas por cima,
// que se deforma junto com as cores. Uniforms comuns (o host preenche): uTime, uRes, uMouse, uDive.

export const COMMON = `
uniform float uTime; uniform vec2 uRes; uniform vec2 uMouse; uniform float uDive;
${GLSL_NOISE}
float grain(vec2 p, float t){ return hash12(p + fract(t) * 91.7) - 0.5; }
`;

export function gradientScene(look: GradientLook, options: { mesh?: number; dim?: number; grain?: number; resolution?: number } = {}): ShaderScene {
  return {
    // Parado (sem animação), dá para desenhar em resolução cheia: nada de imagem esticada e borrada
    resolution: options.resolution ?? 0.5,
    uniforms: {
      ...Object.fromEntries(look.colors.map((c, i) => [`uC${i}`, { value: new THREE.Color(c) }])),
      uSeed: { value: look.seed },
      uSharp: { value: look.sharpness },
      uWarp: { value: look.warp },
      uMesh: { value: (options.mesh ?? 1) * look.mesh },
      uDim: { value: options.dim ?? 0 },
      uGrain: { value: options.grain ?? 0.035 },
    },
    fragment: `${COMMON}
uniform vec3 uC0, uC1, uC2, uC3, uC4; uniform float uSeed, uSharp, uWarp, uMesh, uDim, uGrain;
vec2 orbit(float i, float t){
  return vec2(sin(t * (0.19 + i * 0.041) + i * 2.1 + uSeed), cos(t * (0.15 + i * 0.033) + i * 1.3 + uSeed * 0.7)) * vec2(0.66, 0.44);
}
void main(){
  float aspect = uRes.x / uRes.y;
  vec2 p = (gl_FragCoord.xy / uRes - 0.5) * vec2(aspect, 1.0);
  p *= 1.0 - uDive * 0.45;
  p += uMouse * 0.035;
  float t = uTime * 0.32;
  // O fluxo: um campo de ruído que empurra as cores e a malha juntos
  vec2 flow = vec2(fbm(p * 1.2 + t * 0.18 + uSeed), fbm(p * 1.2 - t * 0.18 + uSeed + 4.0)) - 0.5;
  vec2 w = p + flow * uWarp * 2.0;
  vec3 col = uC4 * 0.6; float sum = 0.6;
  vec3 cs[4]; cs[0] = uC0; cs[1] = uC1; cs[2] = uC2; cs[3] = uC3;
  for (int i = 0; i < 4; i++) {
    float d = length(w - orbit(float(i), t));
    float k = exp(-d * d * uSharp);
    col += cs[i] * k; sum += k;
  }
  col /= sum;
  // A malha: linhas finas num espaço que o fluxo deforma (a "malha" do nome)
  vec2 m = (p + flow * uWarp * 3.2) * vec2(9.0, 9.0);
  vec2 g = abs(fract(m) - 0.5);
  float fw = fwidth(m.x) + fwidth(m.y);
  float line = max(1.0 - smoothstep(0.0, fw * 1.2, 0.5 - g.x), 1.0 - smoothstep(0.0, fw * 1.2, 0.5 - g.y));
  float node = 1.0 - smoothstep(0.0, fw * 2.5, length(0.5 - g));
  float near = smoothstep(1.1, 0.2, length(p - uMouse * vec2(aspect, 1.0) * 0.5));
  col += vec3(1.0) * (line * 0.05 + node * 0.12) * uMesh * (0.5 + 0.5 * near);
  vec2 uv = gl_FragCoord.xy / uRes;
  col *= 0.8 + 0.2 * pow(16.0 * uv.x * uv.y * (1.0 - uv.x) * (1.0 - uv.y), 0.25);
  col *= 1.0 - uDim;
  // Grão (opcional) e, sempre, um pontilhado de 1/255 que não se vê mas evita degraus nas transições de cor
  col += (grain(gl_FragCoord.xy, uTime) + 0.6 * (vnoise(gl_FragCoord.xy * 0.35) - 0.5)) * uGrain;
  col += (hash12(gl_FragCoord.xy * 1.37) - 0.5) / 255.0;
  gl_FragColor = vec4(max(col, 0.0) * (1.0 - uDive * 0.85), 1.0);
}`,
  };
}
