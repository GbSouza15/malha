// O humor do personagem do entalhe, a partir do que está acontecendo. Puro, para testar sem a tela.

export type Mood = "idle" | "working" | "waiting" | "happy" | "sad" | "music" | "sleep";

export interface MoodInput {
  /** Aprovações e permissões esperando você. */
  asks: number;
  /** Execuções em andamento. */
  running: number;
  /** A última execução que terminou e quando (ms). */
  lastFinish?: { ok: boolean; at: number };
  /** Música tocando agora. */
  playing: boolean;
  /** A última vez que algo aconteceu (ms): execução, música, mouse no entalhe. */
  lastActivity: number;
  now: number;
}

/** Por quanto tempo ele comemora (ou fica triste) depois que uma execução termina. */
export const REACTION_MS = 5_000;
/** Sem nada acontecendo por tanto tempo, ele cochila. */
export const SLEEP_AFTER_MS = 3 * 60_000;

export function moodOf(i: MoodInput): Mood {
  // O que precisa de você vem antes de tudo
  if (i.asks > 0) return "waiting";
  if (i.lastFinish && i.now - i.lastFinish.at < REACTION_MS) return i.lastFinish.ok ? "happy" : "sad";
  if (i.running > 0) return "working";
  if (i.playing) return "music";
  if (i.now - i.lastActivity > SLEEP_AFTER_MS) return "sleep";
  return "idle";
}
