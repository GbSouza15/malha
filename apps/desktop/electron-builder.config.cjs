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
  npmRebuild: false, // o único módulo nativo (node-pty) já vem compilado (N-API) e entra por extraResources
  forceCodeSigning: false,

  // O binário do Claude Code que o SDK executa (runner BYOK). Fica FORA do asar para poder ser executado,
  // e sem modificação (os termos da Anthropic exigem o binário como publicado). Só Windows x64 por enquanto.
  //
  // O node-pty (os terminais de verdade) também fica fora do asar: tem módulos nativos (.node), o conpty e um worker
  // que o Windows executa a partir de arquivos de verdade. O main o carrega de resources/node-pty.
  extraResources: [
    { from: "node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe", to: "claude/claude.exe" },
    { from: "node_modules/@lydell/node-pty-win32-x64", to: "node-pty", filter: ["**/*", "!**/*.pdb"] },
  ],

  artifactName: "Malha-Setup-${version}.${ext}",

  // Fusíveis do Electron, gravados no executável na hora do build: fecham portas que o app não usa e que um programa
  // malicioso usaria para rodar código com a identidade (e a assinatura) do Malha.
  //   runAsNode: o Malha.exe não vira um Node com ELECTRON_RUN_AS_NODE (o app não usa: o Claude Code é um .exe e o
  //              Codex roda pelo node do sistema).
  //   NODE_OPTIONS e --inspect: ninguém injeta código nem abre o depurador no processo principal.
  //   asar: o app só carrega do app.asar, conferido por um hash embutido no executável.
  // O file:// continua com os privilégios de sempre: as telas são módulos ES carregados de file://.
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },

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
