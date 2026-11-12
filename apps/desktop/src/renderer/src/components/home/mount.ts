import * as THREE from "three";
import type { Motion } from "../../lib/home";
import { easeInOut, type SceneHandle, type ShaderScene } from "./kit";

// Monta o fundo num canvas: um retângulo que cobre a tela, pintado pelo shader da cena. O host cuida do tempo,
// do mouse (a cena acompanha devagar), do "mergulho" na transição e de parar quando a janela some.

export function mountScene(canvas: HTMLCanvasElement, def: ShaderScene, opts: { motion: Motion }): SceneHandle {
  let motion = opts.motion;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
  // Parado é um quadro só: vale a resolução cheia. Em movimento leve, um pouco menos para poupar a máquina
  const scale = () => Math.min(window.devicePixelRatio || 1, 2) * def.resolution * (motion === "light" ? 0.75 : 1);
  renderer.setPixelRatio(scale());

  const uniforms: Record<string, THREE.IUniform> = {
    ...def.uniforms,
    uTime: { value: 0 },
    uRes: { value: new THREE.Vector2(1, 1) },
    uMouse: { value: new THREE.Vector2() },
    uDive: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: def.fragment,
    depthTest: false,
    depthWrite: false,
  });
  const scene = new THREE.Scene();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  scene.add(quad);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const mouse = new THREE.Vector2();
  const target = new THREE.Vector2();
  const onMove = (e: PointerEvent) => target.set((e.clientX / window.innerWidth) * 2 - 1, -((e.clientY / window.innerHeight) * 2 - 1));
  window.addEventListener("pointermove", onMove);

  let raf = 0;
  let last = performance.now();
  let t = motion === "off" ? 37 : 0;
  let skip = false;
  let dive: { start: number; done(): void } | null = null;
  const draw = () => {
    uniforms.uTime!.value = t;
    renderer.render(scene, camera);
  };

  const resize = () => {
    const w = canvas.clientWidth || 1;
    const h = canvas.clientHeight || 1;
    renderer.setPixelRatio(scale());
    renderer.setSize(w, h, false);
    const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
    (uniforms.uRes!.value as THREE.Vector2).copy(buf);
    // Parado: redesenha no novo tamanho (senão a tela ficaria vazia)
    if (motion === "off" && !dive) draw();
  };
  const ro = new ResizeObserver(() => resize());
  ro.observe(canvas);
  resize();
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    // O horário do quadro pode vir antes do instante da montagem: o tempo nunca anda para trás.
    const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
    last = now;
    if (document.hidden) return;
    if (motion === "off" && !dive) return;
    if (motion === "light" && !dive && (skip = !skip)) return;
    t += motion === "light" ? dt * 2 : dt;
    mouse.lerp(target, 0.03);
    (uniforms.uMouse!.value as THREE.Vector2).copy(mouse);
    if (dive) {
      const p = Math.min(1, (now - dive.start) / 650);
      uniforms.uDive!.value = easeInOut(p);
      if (p >= 1) {
        const d = dive;
        dive = null;
        d.done();
      }
    }
    draw();
  };
  // Parado: um quadro só, num momento bonito.
  if (motion === "off") draw();
  raf = requestAnimationFrame(frame);

  return {
    setMotion(m) {
      motion = m;
      resize();
      if (m === "off") draw();
    },
    dive() {
      return new Promise<void>((resolve) => {
        dive = { start: performance.now(), done: resolve };
      });
    },
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("pointermove", onMove);
      quad.geometry.dispose();
      material.dispose();
      renderer.dispose();
    },
  };
}
