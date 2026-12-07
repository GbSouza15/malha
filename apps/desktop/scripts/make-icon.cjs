// Copia o ícone do app (o ícone ilustrado do produto, em assets/) para build/ e resources/.
// Uso: pnpm --filter @malha/desktop icon
// O electron-builder converte build/icon.png em .ico na hora de empacotar; a janela usa o de resources/.
// Para mudar o desenho, troque assets/app-icon.svg e gere de novo assets/app-icon-1024.png (kit de marca).
const { copyFileSync, mkdirSync } = require("node:fs");
const { join } = require("node:path");

const src = join(__dirname, "..", "..", "..", "assets", "app-icon-1024.png");
for (const dir of ["build", "resources"]) {
  const to = join(__dirname, "..", dir);
  mkdirSync(to, { recursive: true });
  copyFileSync(src, join(to, "icon.png"));
  console.log(`ícone copiado para ${join(to, "icon.png")}`);
}
