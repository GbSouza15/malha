import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

// Licença = um documento assinado (Ed25519) que o servidor emite e o app confere OFFLINE com a chave pública
// embutida no build. Quem edita o arquivo em disco invalida a assinatura; quem não tem a chave privada
// (que nunca sai do servidor) não consegue emitir uma licença nova.

export interface PlanLimits {
  /** Pipelines que a conta pode guardar na nuvem. */
  maxCloudGraphs: number;
  /** Ramos que um fork pode abrir ao mesmo tempo. */
  maxParallelBranches: number;
  /** Nós por pipeline. */
  maxNodesPerGraph: number;
}

/** O que vale sem licença válida (sem conta, licença expirada ou adulterada). */
export const FREE_LIMITS: PlanLimits = { maxCloudGraphs: 3, maxParallelBranches: 2, maxNodesPerGraph: 15 };

export interface LicensePayload {
  v: 1;
  /** Id do usuário no servidor. */
  sub: string;
  email: string;
  plan: string;
  planName: string;
  limits: PlanLimits;
  /** Segundos desde a época (UTC). */
  iat: number;
  exp: number;
}

const PREFIX = "malha1";
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export interface KeyPair {
  /** SPKI DER em base64: cabe numa variável de ambiente e é o que o app embute. */
  publicKey: string;
  /** PKCS#8 em PEM: fica só no servidor. */
  privateKeyPem: string;
}

export function generateLicenseKeys(): KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

export function signLicense(payload: LicensePayload, privateKeyPem: string): string {
  const body = `${PREFIX}.${b64u(JSON.stringify(payload))}`;
  const sig = sign(null, Buffer.from(body), createPrivateKey(privateKeyPem));
  return `${body}.${b64u(sig)}`;
}

export type LicenseCheck =
  | { ok: true; payload: LicensePayload }
  /** `payload` só vem em `expired`: a assinatura é boa, o prazo é que passou. */
  | { ok: false; reason: "format" | "signature" | "invalid" | "expired"; payload?: LicensePayload };

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

function parsePayload(raw: unknown): LicensePayload | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const l = p["limits"] as Record<string, unknown> | undefined;
  if (p["v"] !== 1 || typeof p["sub"] !== "string" || typeof p["email"] !== "string") return null;
  if (typeof p["plan"] !== "string" || typeof p["planName"] !== "string" || !isNum(p["iat"]) || !isNum(p["exp"])) return null;
  if (!l || !isNum(l["maxCloudGraphs"]) || !isNum(l["maxParallelBranches"]) || !isNum(l["maxNodesPerGraph"])) return null;
  return {
    v: 1,
    sub: p["sub"],
    email: p["email"],
    plan: p["plan"],
    planName: p["planName"],
    limits: { maxCloudGraphs: l["maxCloudGraphs"], maxParallelBranches: l["maxParallelBranches"], maxNodesPerGraph: l["maxNodesPerGraph"] },
    iat: p["iat"],
    exp: p["exp"],
  };
}

/** Confere a assinatura e o prazo. `nowMs` existe para os testes. */
export function verifyLicense(token: string, publicKeyB64: string, nowMs = Date.now()): LicenseCheck {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX) return { ok: false, reason: "format" };
  const [, body, sigPart] = parts as [string, string, string];

  let valid = false;
  try {
    const key = createPublicKey({ key: Buffer.from(publicKeyB64, "base64"), format: "der", type: "spki" });
    valid = verify(null, Buffer.from(`${PREFIX}.${body}`), key, Buffer.from(sigPart, "base64url"));
  } catch {
    return { ok: false, reason: "signature" };
  }
  if (!valid) return { ok: false, reason: "signature" };

  let payload: LicensePayload | null;
  try {
    payload = parsePayload(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
  } catch {
    payload = null;
  }
  if (!payload) return { ok: false, reason: "invalid" };
  if (payload.exp * 1000 <= nowMs) return { ok: false, reason: "expired", payload };
  return { ok: true, payload };
}

/** Limites efetivos: os da licença válida ou, sem ela, os gratuitos. */
export function effectiveLimits(check: LicenseCheck | null): PlanLimits {
  return check?.ok ? check.payload.limits : FREE_LIMITS;
}
