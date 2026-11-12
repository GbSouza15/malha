// Gera build/icon.png (512x512) renderizando um SVG com o próprio Electron — sem dependências de imagem.
// Uso: pnpm --filter @malha/desktop icon
// O electron-builder converte este PNG em .ico (Windows) na hora de empacotar.
const { app, BrowserWindow } = require("electron");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const SIZE = 512;

// A marca do Malha, igual à do menu (tema escuro): uma trama 2×2 com os pontos de cruzamento.
// Mesmo desenho de components/icons.tsx (Logo), em 512 px.
const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 28 28">
  <rect width="28" height="28" rx="4" fill="#f2f2f3"/>
  <g stroke="#09090a" stroke-width="1.8" stroke-linecap="round" opacity="0.9">
    <path d="M10.5 6.5v15M17.5 6.5v15M6.5 10.5h15M6.5 17.5h15"/>
  </g>
  <g fill="#09090a">
    <circle cx="10.5" cy="10.5" r="2.4"/>
    <circle cx="17.5" cy="17.5" r="2.4"/>
    <circle cx="17.5" cy="10.5" r="1.5"/>
    <circle cx="10.5" cy="17.5" r="1.5"/>
  </g>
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
    // A janela também usa (o instalador põe o de build/ no .exe)
    const res = join(__dirname, "..", "resources");
    mkdirSync(res, { recursive: true });
    writeFileSync(join(res, "icon.png"), png);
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
