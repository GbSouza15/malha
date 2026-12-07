// Instalador ENXUTO, para quem só usa o Claude Code ou o Codex instalados no computador.
// Difere do instalador normal em dois pontos: não leva o binário do Claude Code (285 MB; só a API key usa) e
// o arquivo se chama Malha-Pessoal-Setup. Gere com `pnpm --filter @malha/desktop dist:personal`.

const base = require("./electron-builder.config.cjs");

/** @type {import("electron-builder").Configuration} */
module.exports = {
  ...base,
  // Sem o binário do Claude Code; o node-pty (terminais) continua.
  extraResources: base.extraResources.filter((r) => !String(r.to).startsWith("claude/")),
  artifactName: "Malha-Pessoal-Setup-${version}.${ext}",
};
