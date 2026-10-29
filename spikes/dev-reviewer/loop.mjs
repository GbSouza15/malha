// Spike (fase 0): loop dev ⇄ revisor usando o Claude Code headless.
// Valida: (1) spawn do CLI no Windows, (2) saída estruturada via --json-schema,
// (3) roteamento do loop pelo JSON do revisor, (4) formato dos eventos/custo.
//
// Uso: node spikes/dev-reviewer/loop.mjs
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const workdir = join(here, "workdir");
const MAX_ROUNDS = 3;
const MODEL = process.env.SPIKE_MODEL ?? "sonnet";

const TASK = `Crie slugify.js (ESM, export nomeado \`slugify(texto)\`) que converte texto em slug:
minúsculas, remove acentos, troca qualquer sequência de caracteres não alfanuméricos por um único "-",
sem "-" no início/fim. Crie também slugify.test.js usando node:test e rode com \`node --test\`.`;

const DEV_PROMPT = `Você é o DEV. Implemente a tarefa no diretório atual. Seja conciso; ao final rode os testes.`;
const REVIEWER_PROMPT = `Você é o REVISOR, rigoroso e somente-leitura. Leia os arquivos, rode \`node --test\`
e verifique casos de borda (acentos, símbolos, string vazia, só símbolos, espaços nas pontas).
Responda SOMENTE no schema pedido. approved=true apenas se tudo estiver correto e testado.`;

const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    approved: { type: "boolean" },
    issues: {
      type: "array",
      items: {
        type: "object",
        properties: {
          severity: { enum: ["blocker", "major", "minor"] },
          description: { type: "string" },
        },
        required: ["severity", "description"],
      },
    },
  },
  required: ["approved", "issues"],
};

// Executa um "nó agente". O prompt vai por stdin para evitar problemas de quoting no Windows.
function runClaude({ prompt, args, cwd }) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "claude",
      ["-p", "--output-format", "json", "--model", MODEL, "--no-session-persistence", ...args],
      { cwd, stdio: ["pipe", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`claude saiu com ${code}\n${err}\n${out}`));
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error(`saída não é JSON:\n${out}`));
      }
    });
    child.stdin.end(prompt);
  });
}

function extractStructured(res) {
  if (res.structured_output && typeof res.structured_output === "object") return res.structured_output;
  if (typeof res.result === "string") {
    try {
      return JSON.parse(res.result);
    } catch {
      /* cai no erro abaixo */
    }
  }
  throw new Error(`sem saída estruturada. Resposta crua:\n${JSON.stringify(res, null, 2)}`);
}

function log(...a) {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
}

async function main() {
  if (existsSync(workdir)) rmSync(workdir, { recursive: true, force: true });
  mkdirSync(workdir, { recursive: true });
  writeFileSync(join(workdir, "package.json"), JSON.stringify({ type: "module" }, null, 2));
  execFileSync("git", ["init", "-q"], { cwd: workdir });

  let totalCost = 0;
  let feedback = "";

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    log(`── rodada ${round}: DEV`);
    const dev = await runClaude({
      cwd: workdir,
      prompt: feedback
        ? `${TASK}\n\nO revisor reprovou a versão anterior. Corrija estes problemas:\n${feedback}`
        : TASK,
      args: [
        "--append-system-prompt", DEV_PROMPT,
        "--permission-mode", "acceptEdits",
        "--allowed-tools", "Read", "Write", "Edit", "Glob", "Grep", "Bash(node *)",
        "--max-budget-usd", "1",
      ],
    });
    totalCost += dev.total_cost_usd ?? 0;
    log(`   dev ok · turns=${dev.num_turns} · custo=$${(dev.total_cost_usd ?? 0).toFixed(4)}`);

    log(`── rodada ${round}: REVISOR`);
    const rev = await runClaude({
      cwd: workdir,
      prompt: `Revise a implementação da tarefa abaixo.\n\n${TASK}`,
      args: [
        "--append-system-prompt", REVIEWER_PROMPT,
        "--permission-mode", "dontAsk",
        "--allowed-tools", "Read", "Glob", "Grep", "Bash(node *)",
        "--json-schema", JSON.stringify(REVIEW_SCHEMA),
        "--max-budget-usd", "1",
      ],
    });
    totalCost += rev.total_cost_usd ?? 0;
    const verdict = extractStructured(rev);
    log(`   revisor ok · approved=${verdict.approved} · issues=${verdict.issues.length} · custo=$${(rev.total_cost_usd ?? 0).toFixed(4)}`);
    for (const i of verdict.issues) log(`     - [${i.severity}] ${i.description}`);

    if (verdict.approved) {
      log(`✔ aprovado na rodada ${round} · custo total=$${totalCost.toFixed(4)}`);
      return;
    }
    feedback = verdict.issues.map((i) => `- [${i.severity}] ${i.description}`).join("\n");
  }
  log(`✘ limite de ${MAX_ROUNDS} rodadas atingido sem aprovação · custo total=$${totalCost.toFixed(4)}`);
  process.exitCode = 2;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
