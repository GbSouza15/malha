// Configuração do empacotamento (electron-builder). Nada sensível mora aqui: certificado, senha e URL do
// servidor de atualização entram por variáveis de ambiente na hora do build.
//
//   MALHA_UPDATE_URL   URL (https) de uma pasta que serve latest.yml + o instalador. Sem ela o app não procura atualizações.
//   CSC_LINK           caminho (ou URL) do certificado de assinatura .pfx
//   CSC_KEY_PASSWORD   senha do .pfx
//   MALHA_PUBLISHER    nome do publicador exatamente como no certificado (CN). Com ele, o app só aceita
//                      atualizações assinadas por esse publicador.
//
// Sem CSC_LINK o instalador sai SEM assinatura (o Windows SmartScreen vai alertar na instalação).

const updateUrl = process.env.MALHA_UPDATE_URL;
const publisher = process.env.MALHA_PUBLISHER;

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: "com.malha.app",
  productName: "Malha",
  copyright: "Copyright © Malha",
  directories: { output: "release", buildResources: "build" },

  // O Vite já embute tudo (React, workspace, electron-updater) em out/: o pacote não leva node_modules.
  // `!**/node_modules/**`: o pacote da plataforma do SDK é uma optionalDependency e o electron-builder a recolheria
  // sozinho (285 MB em duplicidade); o binário entra uma única vez, por `extraResources` abaixo.
  files: ["out/**", "package.json", "resources/**", "!**/node_modules/**"],
  asar: true,
  npmRebuild: false, // não há módulo nativo (o SQLite é o do próprio Node/Electron)
  forceCodeSigning: false,

  // O binário do Claude Code que o SDK executa (runner BYOK). Fica FORA do asar para poder ser executado,
  // e sem modificação (os termos da Anthropic exigem o binário como publicado). Só Windows x64 por enquanto.
  extraResources: [{ from: "node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe", to: "claude/claude.exe" }],

  artifactName: "Malha-Setup-${version}.${ext}",

  win: {
    target: [{ target: "nsis", arch: ["x64"] }],
    // Com o nome do publicador, o updater confere a assinatura de cada atualização antes de instalar.
    ...(publisher ? { signtoolOptions: { publisherName: publisher.split(";").map((s) => s.trim()), signingHashAlgorithms: ["sha256"] } } : {}),
  },

  nsis: {
    oneClick: false,
    perMachine: false, // instala por usuário: não pede administrador e a atualização automática funciona sem UAC
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: "Malha",
    deleteAppDataOnUninstall: false, // histórico e worktrees do usuário sobrevivem a uma reinstalação
    language: "1046", // português do Brasil
    runAfterFinish: true,
  },

  // Sem URL, não gera o app-update.yml e o app simplesmente não procura atualizações.
  publish: updateUrl ? [{ provider: "generic", url: updateUrl }] : null,
};
