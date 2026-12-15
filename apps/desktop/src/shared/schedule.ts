import type { ScheduledInput, ScheduleWhen } from "./api";

// Tarefas agendadas: a conta do horário (a última vez que devia ter rodado e a próxima) e a conferência do que a
// tela manda gravar. Sem Electron: serve ao main e à tela.

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const KEY = /^(dev|org|rev|agent:[A-Za-z0-9_-]{1,80})$/;
export const SCHEDULE_MAX_STEPS = 6;
/** Quanto tempo uma execução agendada pode trabalhar (fora a espera pela aprovação). */
export const SCHEDULE_MAX_MINUTES = 20;
/** Quanto a aprovação espera antes de a execução ser descartada. */
export const SCHEDULE_APPROVAL_DAYS = 3;

const at = (base: Date, time: string): Date => {
  const [h, m] = time.split(":").map(Number);
  const d = new Date(base);
  d.setHours(h!, m!, 0, 0);
  return d;
};

const fits = (when: Extract<ScheduleWhen, { kind: "time" }>, d: Date) => {
  const wd = d.getDay();
  if (when.repeat === "weekdays") return wd >= 1 && wd <= 5;
  if (when.repeat === "weekly") return wd === (when.weekday ?? 1);
  return true;
};

/** A última vez (até agora) em que a tarefa devia ter rodado, olhando até 8 dias para trás. Só para "horário". */
export function lastDue(when: ScheduleWhen, now = new Date()): Date | null {
  if (when.kind !== "time") return null;
  for (let back = 0; back <= 8; back++) {
    const day = new Date(now);
    day.setDate(day.getDate() - back);
    const d = at(day, when.time);
    if (d.getTime() <= now.getTime() && fits(when, d)) return d;
  }
  return null;
}

/** A próxima vez em que vai rodar. Só para "horário". */
export function nextDue(when: ScheduleWhen, now = new Date()): Date | null {
  if (when.kind !== "time") return null;
  for (let ahead = 0; ahead <= 8; ahead++) {
    const day = new Date(now);
    day.setDate(day.getDate() + ahead);
    const d = at(day, when.time);
    if (d.getTime() > now.getTime() && fits(when, d)) return d;
  }
  return null;
}

/**
 * Deve rodar agora? Roda uma vez por horário que passou depois de a tarefa ser criada e da última execução: se o
 * computador estava desligado na hora, roda uma vez quando o Malha abrir (e não uma vez por dia perdido).
 */
export function isDue(when: ScheduleWhen, createdAt: string, lastRunAt: string | null, now = new Date()): boolean {
  const due = lastDue(when, now);
  if (!due) return false;
  const since = Math.max(Date.parse(createdAt) || 0, lastRunAt ? Date.parse(lastRunAt) || 0 : 0);
  return due.getTime() > since;
}

/** O que a tela manda gravar, conferido e com tamanho limitado. */
export function checkScheduled(input: unknown): ScheduledInput {
  const o = input as Partial<Record<keyof ScheduledInput, unknown>> | null;
  if (!o || typeof o !== "object") throw new Error("tarefa inválida");
  const name = typeof o.name === "string" ? o.name.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  if (!name) throw new Error("dê um nome à tarefa");
  if (typeof o.projectId !== "string" || !o.projectId) throw new Error("escolha o projeto");
  const w = o.when as Partial<Record<string, unknown>> | null;
  let when: ScheduleWhen;
  if (w?.kind === "pr") when = { kind: "pr" };
  else if (w?.kind === "main") when = { kind: "main" };
  else if (w?.kind === "time") {
    if (typeof w.time !== "string" || !TIME.test(w.time)) throw new Error("hora inválida (use HH:MM)");
    const repeat = w.repeat === "weekdays" || w.repeat === "weekly" ? w.repeat : "daily";
    const weekday = typeof w.weekday === "number" && Number.isInteger(w.weekday) && w.weekday >= 0 && w.weekday <= 6 ? w.weekday : 1;
    when = { kind: "time", repeat, time: w.time, ...(repeat === "weekly" ? { weekday } : {}) };
  } else throw new Error("escolha quando a tarefa roda");
  const steps = (Array.isArray(o.steps) ? o.steps : [])
    .map((s) => (s && typeof s === "object" ? (s as Record<string, unknown>) : {}))
    .map((s) => ({ member: typeof s.member === "string" && KEY.test(s.member) ? s.member : "", text: typeof s.text === "string" ? s.text.trim().slice(0, 1500) : "" }))
    .filter((s) => s.member && s.text);
  if (!steps.length) throw new Error("adicione pelo menos uma etapa com o que fazer");
  if (steps.length > SCHEDULE_MAX_STEPS) throw new Error(`no máximo ${SCHEDULE_MAX_STEPS} etapas`);
  const approval = typeof o.approval === "string" ? o.approval.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  return {
    ...(typeof o.id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(o.id) ? { id: o.id } : {}),
    name,
    projectId: o.projectId,
    enabled: o.enabled !== false,
    when,
    steps,
    approval,
    graph: o.graph,
  };
}
