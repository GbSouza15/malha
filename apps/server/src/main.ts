import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { grant, keygen, readPrivateKey } from "./admin.js";
import { createApp } from "./app.js";
import { Db } from "./db.js";
import { DEFAULT_PLANS, loadPlans, Plans } from "./plans.js";

// Servidor da camada de produto do Malha: contas, licenças, pipelines na nuvem e modelos.
//
//   serve                         sobe o servidor (padrão)
//   keygen [--force]              cria o par de chaves das licenças e mostra a chave pública para embutir no app
//   grant <email> <plano> [--days N]   concede um plano a uma conta
//
// Variáveis: MALHA_DATA_DIR (./data) · MALHA_SERVER_PORT (8787) · MALHA_SERVER_HOST (127.0.0.1)
//            MALHA_PLANS_FILE · MALHA_SIGNUP=closed · MALHA_TRUST_PROXY=1

const env = process.env;
const dataDir = resolve(env["MALHA_DATA_DIR"] ?? "data");
const [cmd = "serve", ...args] = process.argv.slice(2);

function flag(name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const plans = () => new Plans(env["MALHA_PLANS_FILE"] ? loadPlans(env["MALHA_PLANS_FILE"]) : DEFAULT_PLANS);

try {
  if (cmd === "keygen") {
    const { publicKey } = keygen(dataDir, args.includes("--force"));
    console.log(`Chave privada gravada em ${join(dataDir, "license-private.pem")} (guarde um backup seguro; nunca a publique).`);
    console.log("\nChave PÚBLICA, para embutir no app (variável MALHA_LICENSE_PUBLIC_KEY ao gerar o instalador):\n");
    console.log(publicKey);
  } else if (cmd === "grant") {
    const [email, planId] = args;
    if (!email || !planId) throw new Error("uso: grant <email> <plano> [--days N]");
    const db = new Db(join(dataDir, "malha-server.db"));
    const days = flag("--days");
    const { expiresAt } = grant(db, plans(), email, planId, days === undefined ? undefined : Number(days));
    db.close();
    console.log(`${email}: plano "${planId}" ${expiresAt ? `até ${expiresAt}` : "sem vencimento"}.`);
  } else if (cmd === "serve") {
    const db = new Db(join(dataDir, "malha-server.db"));
    const app = createApp({
      db,
      plans: plans(),
      licensePrivateKeyPem: readPrivateKey(dataDir),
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
