// Limitador de tentativas em memória (janela deslizante simples). Suficiente para um servidor de uma instância;
// com várias réplicas, troque por um contador compartilhado.

export class RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private max: number,
    private windowMs: number,
    private now: () => number = Date.now,
  ) {}

  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const kept = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (kept.length) this.hits.set(key, kept);
    else this.hits.delete(key);
    return kept;
  }

  /** Segundos até poder tentar de novo, ou 0 se ainda há folga. */
  retryAfter(key: string): number {
    const kept = this.recent(key);
    if (kept.length < this.max) return 0;
    return Math.max(1, Math.ceil((kept[0]! + this.windowMs - this.now()) / 1000));
  }

  record(key: string): void {
    this.hits.set(key, [...this.recent(key), this.now()]);
  }

  reset(key: string): void {
    this.hits.delete(key);
  }
}
