import { detectCheckCommand, runCheck } from "@malha/engine";
import { RECEIPT_CHECK_KINDS, type ProjectCheck, type ReceiptCheck, type ReceiptCheckKind, type RequestReceipt } from "../shared/api";

// O recibo de cada pedido: depois que o time termina, o Malha confere sozinho (tipos, lint, testes) com os scripts do
// próprio projeto e mostra como estava antes. Não é o agente dizendo que passou: é o resultado do comando.

/** Um teto por conferência: o recibo não pode prender a conversa. */
export const RECEIPT_CHECK_TIMEOUT_MS = 5 * 60 * 1000;

const ENGINE_KIND = { types: "types", lint: "lint", tests: "tests" } as const;

/** As conferências que o projeto tem: só as que têm um comando achado nos arquivos dele. */
export function projectChecks(cwd: string): ProjectCheck[] {
  return RECEIPT_CHECK_KINDS.flatMap((kind) => {
    const command = detectCheckCommand(ENGINE_KIND[kind], cwd);
    return command ? [{ kind, command }] : [];
  });
}

/** Como cada conferência estava no recibo mais recente que a tem (os recibos do mais antigo ao mais novo). */
export function lastResults(receipts: Array<RequestReceipt | undefined>): Partial<Record<ReceiptCheckKind, boolean>> {
  const out: Partial<Record<ReceiptCheckKind, boolean>> = {};
  for (const r of receipts) for (const c of r?.checks ?? []) if (c.ok !== null && !c.skipped) out[c.kind] = c.ok;
  return out;
}

const pick = (m: Record<string, number | undefined>) => {
  const out: NonNullable<ReceiptCheck["metrics"]> = {};
  for (const k of ["passed", "failed", "errors", "warnings"] as const) if (typeof m[k] === "number") out[k] = m[k];
  return Object.keys(out).length ? out : undefined;
};

/** Roda as conferências uma depois da outra (rodar juntas disputaria a mesma pasta). */
export async function runReceiptChecks(
  cwd: string,
  kinds: ReceiptCheckKind[],
  before: Partial<Record<ReceiptCheckKind, boolean>>,
  signal: AbortSignal,
): Promise<ReceiptCheck[]> {
  const out: ReceiptCheck[] = [];
  for (const kind of kinds) {
    const prev = before[kind] ?? null;
    if (signal.aborted) {
      out.push({ kind, command: null, ok: null, before: prev, durationMs: 0, skipped: "outro pedido começou" });
      continue;
    }
    try {
      const r = await runCheck({ kind: ENGINE_KIND[kind] }, cwd, { timeoutMs: RECEIPT_CHECK_TIMEOUT_MS, signal });
      const timedOut = !r.ok && r.problems.some((l) => l.startsWith("passou do tempo limite"));
      const unfinished = signal.aborted || timedOut;
      const metrics = pick(r.metrics as Record<string, number | undefined>);
      out.push({
        kind,
        command: r.command,
        ok: r.skipped ? null : unfinished ? null : r.ok,
        before: prev,
        durationMs: r.durationMs,
        ...(metrics ? { metrics } : {}),
        ...(!r.ok && r.problems.length ? { problems: r.problems.slice(0, 15) } : {}),
        ...(r.skipped ? { skipped: r.skipped } : signal.aborted ? { skipped: "outro pedido começou" } : unfinished ? { skipped: "passou do tempo limite" } : {}),
      });
    } catch (err) {
      out.push({ kind, command: null, ok: null, before: prev, durationMs: 0, skipped: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}
