import { randomBytes, scrypt, timingSafeEqual, createHash } from "node:crypto";

// scrypt com os parâmetros gravados no próprio hash: dá para endurecer o custo depois sem invalidar senhas antigas.

const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 32;

export const PASSWORD_MIN = 10;
/** Teto: scrypt é caro de propósito, então uma senha gigante seria um jeito barato de gastar a CPU do servidor. */
export const PASSWORD_MAX = 200;

function derive(password: string, salt: Buffer, n: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, keylen, { N: n, r, p, maxmem: 128 * n * r * 2 + 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, N, R, P, KEYLEN);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, saltB64, keyB64] = stored.split("$");
  if (alg !== "scrypt" || !n || !r || !p || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, "base64");
  try {
    const key = await derive(password, Buffer.from(saltB64, "base64"), Number(n), Number(r), Number(p), expected.length);
    return key.length === expected.length && timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

/** Hash para usar quando o e-mail não existe: gasta o mesmo tempo, para o login não revelar quais e-mails têm conta. */
export const DUMMY_HASH = (async () => hashPassword("senha-que-ninguem-tem-" + randomBytes(8).toString("hex")))();

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
