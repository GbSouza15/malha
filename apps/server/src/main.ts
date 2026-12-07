import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { backup } from "./admin.js";
import { createApp } from "./app.js";
import { Db } from "./db.js";

// Servidor da comunidade do Malha (opcional): o catálogo de Ações, os modelos e as contas para publicar Ações.
// O app funciona sem ele.
//
//   serve                         sobe o servidor (padrão)
//   action-verify <id> | action-unverify <id>   põe ou tira o selo "verificada" de uma Ação do catálogo
//   action-hide <id> | action-show <id>         esconde ou volta a mostrar uma Ação no catálogo
//   backup [--keep N]             copia o banco para <dados>/backups (pode rodar com o servidor no ar; guarda as N mais novas, 14)
//
// Variáveis: MALHA_DATA_DIR (./data) · MALHA_SERVER_PORT (8787) · MALHA_SERVER_HOST (127.0.0.1)
//            MALHA_SIGNUP=closed · MALHA_TRUST_PROXY=1

const env = process.env;
const dataDir = resolve(env["MALHA_DATA_DIR"] ?? "data");
const [cmd = "serve", ...args] = process.argv.slice(2);

function flag(name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

try {
  if (/^action-(verify|unverify|hide|show)$/.test(cmd)) {
    const [id] = args;
    if (!id) throw new Error(`uso: ${cmd} <id>`);
    const db = new Db(join(dataDir, "malha-server.db"));
    const flag = cmd === "action-verify" || cmd === "action-unverify" ? "verified" : "hidden";
    const on = cmd === "action-verify" || cmd === "action-hide";
    const ok = db.setCatalogFlag(id, flag, on);
    db.close();
    if (!ok) throw new Error(`Não há Ação "${id}" no catálogo`);
    console.log(`${id}: ${{ "action-verify": "verificada", "action-unverify": "sem selo", "action-hide": "escondida", "action-show": "visível" }[cmd]}.`);
  } else if (cmd === "backup") {
    const db = new Db(join(dataDir, "malha-server.db"));
    const keep = flag("--keep");
    try {
      const { file, removed } = backup(db, join(dataDir, "backups"), keep === undefined ? undefined : Number(keep));
      console.log(`Cópia em ${file}${removed.length ? ` (apagadas ${removed.length} mais velhas)` : ""}.`);
    } finally {
      db.close();
    }
  } else if (cmd === "serve") {
    const db = new Db(join(dataDir, "malha-server.db"));
    const app = createApp({
      db,
      signupOpen: env["MALHA_SIGNUP"] !== "closed",
      trustProxy: env["MALHA_TRUST_PROXY"] === "1",
    });
    const server = createServer(app.handler);
    const sweeper = setInterval(app.sweep, 3_600_000);
    sweeper.unref();
    const port = Number(env["MALHA_SERVER_PORT"] ?? 8787);
    const host = env["MALHA_SERVER_HOST"] ?? "127.0.0.1";
    server.listen(port, host, () => console.log(`Malha server em http://${host}:${port} (dados em ${dataDir})`));
    const stop = () => server.close(() => (db.close(), process.exit(0)));
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  } else {
    throw new Error(`comando desconhecido: ${cmd}`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
