// Instalador PESSOAL: para usar neste computador com o login do `claude` já instalado.
// Difere do instalador de produto em dois pontos: não leva o binário do Claude Code (285 MB; só o BYOK usa) e
// o arquivo se chama Malha-Pessoal-Setup. Gere com `pnpm --filter @malha/desktop dist:personal`.
// NÃO distribua a terceiros: o login pessoal do claude não é um caminho de produto.

const base = require("./electron-builder.config.cjs");

/** @type {import("electron-builder").Configuration} */
module.exports = {
  ...base,
  // Sem o binário do Claude Code; o node-pty (terminais) continua.
  extraResources: base.extraResources.filter((r) => !String(r.to).startsWith("claude/")),
  artifactName: "Malha-Pessoal-Setup-${version}.${ext}",
};
