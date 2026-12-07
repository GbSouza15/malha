import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

// Protege a configuração do instalador de mudanças silenciosas: o que entra (ou não) no pacote,
// quando o app procura atualizações e quando ele exige assinatura do publicador.

const require = createRequire(import.meta.url);
const CONFIG = "../../electron-builder.config.cjs";
const VARS = ["MALHA_UPDATE_URL", "MALHA_PUBLISHER"] as const;

function load(env: Partial<Record<(typeof VARS)[number], string>> = {}) {
  for (const v of VARS) delete process.env[v];
  Object.assign(process.env, env);
  delete require.cache[require.resolve(CONFIG)]; // a config lê o ambiente ao ser carregada
  return require(CONFIG) as {
    appId: string;
    files: string[];
    asar: boolean;
    npmRebuild: boolean;
    win: { target: Array<{ target: string; arch: string[] }>; signtoolOptions?: { publisherName: string[]; signingHashAlgorithms: string[] } };
    nsis: Record<string, unknown>;
    publish: Array<{ provider: string; url: string }> | null;
  };
}

afterEach(() => {
  for (const v of VARS) delete process.env[v];
});

describe("electron-builder.config.cjs", () => {
  it("sem variáveis: não procura atualizações e não exige assinatura", () => {
    const c = load();
    expect(c.publish).toBeNull();
    expect(c.win.signtoolOptions).toBeUndefined();
  });

  it("o pacote leva só o que o Vite gerou (sem node_modules) e usa asar", () => {
    const c = load();
    // sem node_modules: nem as optionalDependencies (o binário do Claude entra uma vez só, por extraResources)
    expect(c.files).toEqual(["out/**", "package.json", "resources/**", "!**/node_modules/**"]);
    expect(c.asar).toBe(true);
    expect(c.npmRebuild).toBe(false);
  });

  it("leva o binário do Claude Code, sem modificação, para resources/claude, e o node-pty para resources/node-pty (fora do asar)", () => {
    const c = load() as unknown as { extraResources: Array<{ from: string; to: string; filter?: string[] }> };
    expect(c.extraResources).toEqual([
      { from: "node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe", to: "claude/claude.exe" },
      { from: "node_modules/@lydell/node-pty-win32-x64", to: "node-pty", filter: ["**/*", "!**/*.pdb"] },
    ]);
  });

  it("instala por usuário (sem administrador), com assistente e escolha de pasta, e não apaga dados ao desinstalar", () => {
    const c = load();
    expect(c.win.target).toEqual([{ target: "nsis", arch: ["x64"] }]);
    expect(c.nsis).toMatchObject({
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      deleteAppDataOnUninstall: false,
      createStartMenuShortcut: true,
    });
  });

  it("com MALHA_UPDATE_URL, publica um feed genérico nessa URL", () => {
    const c = load({ MALHA_UPDATE_URL: "https://updates.exemplo.com/malha/" });
    expect(c.publish).toEqual([{ provider: "generic", url: "https://updates.exemplo.com/malha/" }]);
  });

  it("com MALHA_PUBLISHER, exige esse publicador nas atualizações (aceita vários separados por ;)", () => {
    expect(load({ MALHA_PUBLISHER: "Minha Empresa Ltda" }).win.signtoolOptions).toEqual({
      publisherName: ["Minha Empresa Ltda"],
      signingHashAlgorithms: ["sha256"],
    });
    expect(load({ MALHA_PUBLISHER: "Empresa A; Empresa B" }).win.signtoolOptions?.publisherName).toEqual(["Empresa A", "Empresa B"]);
  });

  it("nenhum segredo fica na configuração (certificado e senha só por ambiente)", () => {
    const text = JSON.stringify(load({ MALHA_UPDATE_URL: "https://x.y/", MALHA_PUBLISHER: "X" }));
    expect(text).not.toMatch(/certificatePassword|certificateFile|\.pfx/i);
  });
});

describe("electron-builder.personal.cjs", () => {
  it("é o mesmo pacote, sem o binário do Claude Code e com outro nome de arquivo", () => {
    const base = load();
    const personal = require("../../electron-builder.personal.cjs") as typeof base & { extraResources: Array<{ to: string }>; artifactName: string };
    expect(personal.extraResources.map((r) => r.to)).toEqual(["node-pty"]);
    expect(personal.artifactName).toMatch(/^Malha-Pessoal-Setup-/);
    expect(personal.files).toEqual(base.files);
    expect(personal.appId).toBe(base.appId);
  });
});
