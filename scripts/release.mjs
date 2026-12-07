#!/usr/bin/env node
// Prepara uma versão do Malha (só o mantenedor): `pnpm release 0.3.3`
//
// 1. confere que você está na develop, sem mudanças pendentes e em dia com o GitHub;
// 2. roda tipos e testes (pule com --skip-checks);
// 3. troca a versão em apps/desktop/package.json (e no nome que o Malha usa com os servidores MCP);
// 4. faz o commit "chore: versão X" na develop, leva para a main (só avanço rápido) e cria a tag vX;
// 5. mostra o comando que envia tudo. O envio da tag dispara o workflow Release, que gera o instalador e a
//    release em RASCUNHO. Você confere e clica em "Publish release" no GitHub.
//
// Nada é enviado sozinho: se algo der errado antes do push, `git reset` desfaz tudo localmente.

import { execFileSync, execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const version = args.find((a) => !a.startsWith("--"));
const skipChecks = args.includes("--skip-checks");

const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
const fail = (msg) => {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
};
const step = (msg) => console.log(`\n→ ${msg}`);

if (!version || !/^\d+\.\d+\.\d+$/.test(version)) fail("use: pnpm release 0.3.3 (três números, sem o v)");

const pkgPath = join(root, "apps", "desktop", "package.json");
const pkgText = readFileSync(pkgPath, "utf8");
const current = JSON.parse(pkgText).version;
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};
if (!newer(version, current)) fail(`a versão nova (${version}) precisa ser maior que a atual (${current})`);

step("conferindo o repositório");
if (git("branch", "--show-current") !== "develop") fail("rode na branch develop");
if (git("status", "--porcelain")) fail("há mudanças sem commit: faça o commit ou guarde antes");
git("fetch", "--quiet", "origin", "develop", "main", "--tags");
if (git("rev-parse", "HEAD") !== git("rev-parse", "origin/develop")) fail("a develop local não é igual à do GitHub: faça pull (ou push) antes");
if (git("tag", "--list", `v${version}`)) fail(`a tag v${version} já existe`);
try {
  git("merge-base", "--is-ancestor", "origin/main", "HEAD");
} catch {
  fail("a main tem commits que a develop não tem: junte a main na develop antes");
}

if (!skipChecks) {
  step("tipos e testes (pode levar alguns minutos)");
  // texto fixo, sem nada vindo de fora: pode passar pelo shell (necessário para o pnpm.cmd no Windows)
  for (const task of ["typecheck", "test"]) execSync(`pnpm ${task}`, { cwd: root, stdio: "inherit" });
}

step(`versão ${current} → ${version}`);
writeFileSync(pkgPath, pkgText.replace(`"version": "${current}"`, `"version": "${version}"`));
const mcpPath = join(root, "apps", "desktop", "src", "main", "mcp.ts");
const mcpText = readFileSync(mcpPath, "utf8");
writeFileSync(mcpPath, mcpText.replace(/(clientInfo: \{ name: "malha", version: ")[^"]+(")/, `$1${version}$2`));

git("add", pkgPath, mcpPath);
git("commit", "-q", "-m", `chore: versão ${version}`);
git("checkout", "-q", "main");
git("merge", "--ff-only", "-q", "develop");
git("tag", `v${version}`);
git("checkout", "-q", "develop");

console.log(`
✓ v${version} pronta (commit na develop, main avançada e tag criada).

Para publicar, envie tudo de uma vez:

  git push --atomic origin develop main v${version}

Depois: Actions → Release gera o instalador (uns 8 minutos) e cria a release em rascunho.
Em Releases, confira as notas e clique em "Publish release". A partir daí o app instalado já se atualiza.
`);
