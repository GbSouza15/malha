// Gera build/icon.png (512x512) renderizando um SVG com o próprio Electron — sem dependências de imagem.
// Uso: pnpm --filter @malha/desktop icon
// O electron-builder converte este PNG em .ico (Windows) na hora de empacotar.
const { app, BrowserWindow } = require("electron");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const SIZE = 512;

// Um fork: o nó da esquerda abre em dois ramos que se juntam no nó da direita (a ideia central do produto).
const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#2a2f4a"/>
      <stop offset="1" stop-color="#14161a"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <g fill="none" stroke="#6c8cff" stroke-width="22" stroke-linecap="round">
    <path d="M128 256 C 200 256, 196 160, 256 160 S 312 256, 384 256" stroke="#f27ab8"/>
    <path d="M128 256 C 200 256, 196 352, 256 352 S 312 256, 384 256"/>
  </g>
  <circle cx="128" cy="256" r="46" fill="#9486ff"/>
  <circle cx="256" cy="160" r="38" fill="#3cc4c4"/>
  <circle cx="256" cy="352" r="38" fill="#3cc4c4"/>
  <circle cx="384" cy="256" r="46" fill="#3ac577"/>
</svg>`;

const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent;overflow:hidden}</style>${svg}`;

app.disableHardwareAcceleration();
app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false,
    width: SIZE,
    height: SIZE,
    useContentSize: true,
    transparent: true,
    frame: false,
    webPreferences: { offscreen: true },
  });
  let saved = false;
  let loaded = false;
  win.webContents.on("paint", (_event, _dirty, image) => {
    // Os primeiros quadros saem antes do SVG carregar (em branco): só vale o que vem depois.
    if (!loaded || saved || image.isEmpty()) return;
    saved = true;
    const png = image.resize({ width: SIZE, height: SIZE }).toPNG();
    const dir = join(__dirname, "..", "build");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "icon.png"), png);
    console.log(`ícone gravado em ${join(dir, "icon.png")} (${png.length} bytes)`);
    app.quit();
  });
  win.webContents.once("did-finish-load", () => {
    setTimeout(() => {
      loaded = true;
      win.webContents.invalidate(); // força um quadro novo, já com o desenho
    }, 400);
  });
  void win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  setTimeout(() => {
    if (!saved) {
      console.error("não foi possível renderizar o ícone");
      app.exit(1);
    }
  }, 15000);
});
