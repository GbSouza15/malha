import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { Motion } from "../../lib/home";
import { easeInOut, type SceneHandle } from "./kit";

// A tela de início: a marca do Malha (a trama 2×2 com os nós) em vidro preto, montando-se peça por peça quando a
// tela abre. Depois ela flutua devagar, segue o mouse de leve, e os reflexos deslizam pelo vidro. Linhas finas de
// luz atravessam o fundo. Sem movimento ("off"), aparece só a marca montada, num quadro parado.

/** Medidas da marca (as mesmas do SVG de 28×28 do menu), em unidades da cena. */
const U = 0.2;
const at = (v: number) => (v - 14) * U;

interface Piece {
  mesh: THREE.Mesh;
  home: THREE.Vector3;
  homeRot: THREE.Euler;
  from: THREE.Vector3;
  fromRot: THREE.Euler;
  delay: number;
}

const easeOutExpo = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));

/** Um "estúdio" escuro com faixas de luz: é o que o vidro reflete (as faixas viram os brilhos). */
function studio(renderer: THREE.WebGLRenderer): THREE.Texture {
  const env = new THREE.Scene();
  env.background = new THREE.Color(0x000000);
  // Domo: claro em cima, escuro embaixo (dá o degradê suave nas faces do vidro)
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(30, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      vertexShader: "varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: "varying vec3 vDir; void main(){ float k = smoothstep(-0.3, 1.0, vDir.y); gl_FragColor = vec4(vec3(0.20, 0.21, 0.24) * k * k + vec3(0.012), 1.0); }",
    }),
  );
  env.add(dome);
  const strip = (w: number, h: number, color: number, intensity: number, pos: [number, number, number], rot: [number, number, number]) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }));
    m.position.set(...pos);
    m.rotation.set(...rot);
    env.add(m);
  };
  strip(22, 2.2, 0xffffff, 5.5, [0, 8, -2], [Math.PI / 2.3, 0, 0.25]);
  strip(1.6, 16, 0xffffff, 4.0, [-9, 0, 3], [0, Math.PI / 2.2, 0]);
  strip(1.0, 14, 0xdfe6ff, 3.2, [9, 1, 2], [0, -Math.PI / 2.1, 0.1]);
  strip(9, 1.0, 0xff6a2a, 5.0, [4, -7, 4], [-Math.PI / 2.5, 0, -0.3]);
  // Na frente (atrás da câmera): é o brilho largo que atravessa a placa
  strip(14, 3.5, 0xffffff, 1.6, [-2, 3, 14], [0, Math.PI, -0.35]);
  strip(3, 0.6, 0xffffff, 3.0, [5, -2, 12], [0, Math.PI, 0.6]);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const tex = pmrem.fromScene(env, 0.02).texture;
  pmrem.dispose();
  env.traverse((o: THREE.Object3D) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  });
  return tex;
}

/** Linhas finas de luz atravessando o fundo, cada uma com um ponto brilhante que corre por ela. */
function streaks(count: number): { group: THREE.Group; update(t: number): void; dispose(): void } {
  const group = new THREE.Group();
  const items: Array<{ line: THREE.Line; spark: THREE.Mesh; a: THREE.Vector3; b: THREE.Vector3; speed: number; offset: number }> = [];
  const sparkGeo = new THREE.SphereGeometry(0.035, 8, 8);
  for (let i = 0; i < count; i++) {
    const r = (k: number) => Math.abs(Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1;
    const angle = -0.55 + r(1) * 0.5;
    const z = -10 - r(2) * 12;
    const y = -6 + r(3) * 12;
    const len = 28 + r(4) * 16;
    const a = new THREE.Vector3(-len / 2, y, z).applyAxisAngle(new THREE.Vector3(0, 0, 1), angle);
    const b = new THREE.Vector3(len / 2, y, z).applyAxisAngle(new THREE.Vector3(0, 0, 1), angle);
    const geo = new THREE.BufferGeometry().setFromPoints([a, a.clone().lerp(b, 0.5), b]);
    // Some nas pontas e acende no meio
    geo.setAttribute("color", new THREE.Float32BufferAttribute([0, 0, 0, 1, 1, 1, 0, 0, 0].map((c) => c * (0.05 + r(5) * 0.09)), 3));
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    const spark = new THREE.Mesh(sparkGeo, new THREE.MeshBasicMaterial({ color: i % 4 === 0 ? 0xff8a4a : 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    group.add(line, spark);
    items.push({ line, spark, a, b, speed: 0.035 + r(6) * 0.05, offset: r(7) });
  }
  return {
    group,
    update(t) {
      for (const it of items) {
        const p = (it.offset + t * it.speed) % 1;
        it.spark.position.lerpVectors(it.a, it.b, p);
        (it.spark.material as THREE.MeshBasicMaterial).opacity = Math.sin(p * Math.PI) * 0.9;
      }
    },
    dispose() {
      sparkGeo.dispose();
      for (const it of items) {
        it.line.geometry.dispose();
        (it.line.material as THREE.Material).dispose();
        (it.spark.material as THREE.Material).dispose();
      }
    },
  };
}

export interface GlassLogoHandle extends SceneHandle {
  /** Desmonta e monta de novo. */
  replay(): void;
}

export function mountGlassLogo(canvas: HTMLCanvasElement, opts: { motion: Motion }): GlassLogoHandle {
  let motion = opts.motion;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
  renderer.setClearColor(0x050506, 1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.environment = studio(renderer);
  const key = new THREE.DirectionalLight(0xffffff, 1.4);
  key.position.set(-5, 8, 7);
  scene.add(key);
  const warm = new THREE.PointLight(0xff7a3a, 40, 22, 2);
  warm.position.set(4.5, -3.5, 4);
  scene.add(warm);
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
  camera.position.set(0, 0, 21);

  // Vidro preto: escuro, liso, com verniz; reflete o estúdio e deixa passar um pouco do que está atrás
  const glass = (tint: number, transmission: number) =>
    new THREE.MeshPhysicalMaterial({
      color: tint,
      metalness: 0.0,
      roughness: 0.1,
      transmission,
      thickness: 1.2,
      ior: 1.5,
      clearcoat: 1,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.7,
      iridescence: 0.18,
      iridescenceIOR: 1.3,
      specularIntensity: 1,
      transparent: true,
    });
  const plateMat = glass(0x07080a, 0.18);
  const barMat = glass(0x101217, 0.35);
  const nodeMat = glass(0x0d0f13, 0.25);

  const logo = new THREE.Group();
  scene.add(logo);
  const pieces: Piece[] = [];
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, pos: [number, number, number], rot: [number, number, number] = [0, 0, 0]) => {
    const mesh = new THREE.Mesh(geo, mat);
    logo.add(mesh);
    const i = pieces.length;
    const r = (k: number) => Math.abs(Math.sin((i + 1) * 91.3 + k * 17.7) * 43758.5453) % 1;
    const dir = new THREE.Vector3(r(1) - 0.5, r(2) - 0.5, 0.35 + r(3) * 0.4).normalize();
    pieces.push({
      mesh,
      home: new THREE.Vector3(...pos),
      homeRot: new THREE.Euler(...rot),
      from: new THREE.Vector3(...pos).add(dir.multiplyScalar(7 + r(4) * 5)),
      fromRot: new THREE.Euler(rot[0] + (r(5) - 0.5) * 4, rot[1] + (r(6) - 0.5) * 4, rot[2] + (r(7) - 0.5) * 3),
      delay: 0.15 + i * 0.13,
    });
    return mesh;
  };
  // A placa (o quadrado da marca), as quatro barras da trama e os quatro nós
  const side = 28 * U;
  add(new RoundedBoxGeometry(side, side, 0.28, 6, 4 * U), plateMat, [0, 0, -0.32]);
  const len = 15 * U + 1.8 * U;
  const thick = 1.8 * U;
  const bar = new RoundedBoxGeometry(thick, len, thick * 1.15, 5, thick / 2);
  add(bar, barMat, [at(10.5), 0, 0.05]);
  add(bar, barMat, [at(17.5), 0, 0.05]);
  add(bar, barMat, [0, -at(10.5), 0.12], [0, 0, Math.PI / 2]);
  add(bar, barMat, [0, -at(17.5), 0.12], [0, 0, Math.PI / 2]);
  // Nós: discos de vidro com a borda arredondada (como os círculos chapados da marca)
  const puck = (r: number, h: number, b: number) => {
    const pts: THREE.Vector2[] = [new THREE.Vector2(0, -h / 2), new THREE.Vector2(r - b, -h / 2)];
    for (let i = 1; i <= 8; i++) {
      const a = -Math.PI / 2 + (i / 8) * Math.PI;
      pts.push(new THREE.Vector2(r - b + Math.cos(a) * b, Math.sin(a) * (h / 2)));
    }
    pts.push(new THREE.Vector2(r - b, h / 2), new THREE.Vector2(0, h / 2));
    const g = new THREE.LatheGeometry(pts, 64);
    g.rotateX(Math.PI / 2);
    return g;
  };
  const big = puck(2.4 * U, 0.34, 0.15);
  const small = puck(1.5 * U, 0.3, 0.13);
  add(big, nodeMat, [at(10.5), -at(10.5), 0.22]);
  add(big, nodeMat, [at(17.5), -at(17.5), 0.22]);
  add(small, nodeMat, [at(17.5), -at(10.5), 0.2]);
  add(small, nodeMat, [at(10.5), -at(17.5), 0.2]);
  logo.position.set(0, -0.35, 0);

  // Um brilho quente atrás da marca (o "fogo" discreto das referências)
  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(9, 9),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 } },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader:
        "varying vec2 vUv; uniform float uTime; void main(){ vec2 p = vUv - 0.5; float d = length(p - vec2(0.12 * sin(uTime * 0.2), -0.08)); float a = exp(-d * d * 18.0) * 0.16; gl_FragColor = vec4(vec3(1.0, 0.42, 0.16) * a, 1.0); }",
    }),
  );
  glow.position.set(0.6, -0.8, -3.5);
  scene.add(glow);

  const lines = streaks(10);
  scene.add(lines.group);

  // Mouse: a marca acompanha devagar
  const mouse = new THREE.Vector2();
  const target = new THREE.Vector2();
  const onMove = (e: PointerEvent) => target.set((e.clientX / window.innerWidth) * 2 - 1, -((e.clientY / window.innerHeight) * 2 - 1));
  window.addEventListener("pointermove", onMove);

  let start = performance.now();
  let last = start;
  let t = 0;
  let dive: { start: number; done(): void } | null = null;
  const ASSEMBLED = 0.15 + pieces.length * 0.13 + 1.6;

  const pose = (time: number) => {
    for (const p of pieces) {
      const k = motion === "off" ? 1 : easeOutExpo(Math.max(0, Math.min(1, (time - p.delay) / 1.5)));
      p.mesh.position.lerpVectors(p.from, p.home, k);
      p.mesh.rotation.set(
        THREE.MathUtils.lerp(p.fromRot.x, p.homeRot.x, k),
        THREE.MathUtils.lerp(p.fromRot.y, p.homeRot.y, k),
        THREE.MathUtils.lerp(p.fromRot.z, p.homeRot.z, k),
      );
      p.mesh.scale.setScalar(0.55 + 0.45 * k);
      (p.mesh.material as THREE.MeshPhysicalMaterial).opacity = 1;
    }
    // Depois de montada: flutua e gira de leve (e o reflexo desliza junto)
    const settle = motion === "off" ? 1 : Math.min(1, Math.max(0, (time - ASSEMBLED + 1.2) / 1.5));
    const idle = motion === "off" ? 0 : time;
    logo.rotation.set(-0.18 + 0.06 * Math.sin(idle * 0.31) * settle + mouse.y * 0.18, 0.22 + 0.14 * Math.sin(idle * 0.23) * settle + mouse.x * 0.28, 0.02 * Math.sin(idle * 0.17));
    logo.position.y = -0.35 + 0.08 * Math.sin(idle * 0.5) * settle;
    (glow.material as THREE.ShaderMaterial).uniforms.uTime!.value = idle;
    lines.update(motion === "off" ? 4.2 : time);
  };

  const draw = () => renderer.render(scene, camera);
  const resize = () => {
    const w = canvas.clientWidth || 1;
    const h = canvas.clientHeight || 1;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, motion === "light" ? 1.25 : 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Em janela estreita, a câmera recua para a marca caber
    camera.position.z = 21 * Math.max(1, 1.25 / camera.aspect);
    camera.updateProjectionMatrix();
    if (motion === "off" && !dive) {
      pose(ASSEMBLED);
      draw();
    }
  };
  const ro = new ResizeObserver(() => resize());
  ro.observe(canvas);
  resize();

  let skip = false;
  renderer.setAnimationLoop((now) => {
    const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
    last = now;
    if (document.hidden) return;
    if (motion === "off" && !dive) return;
    // Leve sempre a 30 quadros; montada (só flutuando), também: poupa a placa de vídeo
    if (!dive && (motion === "light" || t > ASSEMBLED + 2) && (skip = !skip)) return;
    t += dt;
    mouse.lerp(target, 0.04);
    pose(t);
    if (dive) {
      const p = Math.min(1, (now - dive.start) / 650);
      const e = easeInOut(p);
      camera.position.z = 21 * Math.max(1, 1.25 / camera.aspect) * (1 - 0.55 * e);
      renderer.toneMappingExposure = 1.05 * (1 - 0.85 * e);
      if (p >= 1) {
        const d = dive;
        dive = null;
        d.done();
      }
    }
    draw();
  });
  if (motion === "off") {
    pose(ASSEMBLED);
    draw();
  }

  return {
    setMotion(m) {
      motion = m;
      resize();
      if (m === "off") {
        pose(ASSEMBLED);
        draw();
      }
    },
    replay() {
      t = 0;
      start = performance.now();
      if (motion === "off") {
        pose(ASSEMBLED);
        draw();
      }
    },
    dive() {
      return new Promise<void>((resolve) => {
        dive = { start: performance.now(), done: resolve };
      });
    },
    dispose() {
      renderer.setAnimationLoop(null);
      ro.disconnect();
      window.removeEventListener("pointermove", onMove);
      lines.dispose();
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
      });
      scene.environment?.dispose();
      renderer.dispose();
    },
  };
}
