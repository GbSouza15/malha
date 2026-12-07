// O ícone dos agentes e projetos: as iniciais do nome num quadrado, numa das 8 cores sóbrias do app.
// O campo `icon` guarda "cor" ou "cor:letras" (ex.: "violeta", "violeta:Re"). Ícones antigos (os objetos do universo)
// continuam valendo: viram sempre a mesma cor, e as letras saem do nome.

export const HUES = [
  { id: "ambar", label: "Âmbar", color: "#FFAB60" },
  { id: "violeta", label: "Violeta", color: "#A88BEB" },
  { id: "verde", label: "Verde", color: "#7BC59A" },
  { id: "coral", label: "Coral", color: "#F07C7C" },
  { id: "areia", label: "Areia", color: "#CDBB9A" },
  { id: "azul", label: "Azul", color: "#79A7E0" },
  { id: "rosa", label: "Rosa", color: "#E07AA8" },
  { id: "cinza", label: "Cinza", color: "#A1A1B0" },
] as const;

export type HueId = (typeof HUES)[number]["id"];

const isHue = (id: string): id is HueId => HUES.some((h) => h.id === id);

export function hueColor(id: HueId): string {
  return HUES.find((h) => h.id === id)!.color;
}

/** Sempre a mesma cor para o mesmo texto (ícones antigos, nomes sem ícone). */
function hashHue(text: string): HueId {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return HUES[h % HUES.length]!.id;
}

/** Lê o campo `icon`: a cor e as letras escolhidas (null: saem do nome). */
export function readIcon(icon: string): { hue: HueId; letters: string | null } {
  const sep = icon.indexOf(":");
  const hue = sep < 0 ? icon : icon.slice(0, sep);
  const letters = sep < 0 ? "" : [...icon.slice(sep + 1).trim()].slice(0, 2).join("");
  if (!isHue(hue)) return { hue: hashHue(icon), letters: null };
  return { hue, letters: letters || null };
}

/** Monta o campo `icon`. Letras vazias: saem do nome. */
export function makeIcon(hue: HueId, letters?: string | null): string {
  const l = [...(letters ?? "").replace(/[\s:]/g, "")].slice(0, 2).join("");
  return l ? `${hue}:${l}` : hue;
}

const SKIP = new Set(["de", "da", "do", "das", "dos", "e", "o", "a", "os", "as", "of", "the", "and", "para", "for"]);

/**
 * As iniciais de um nome. O que vem depois de " - " é um complemento ("Revisor - Loja" → "Re"); uma palavra dá as duas
 * primeiras letras ("Revisor" → "Re"); várias dão a primeira de cada uma das duas primeiras ("Organizador de ideias" → "OI").
 */
export function initials(name: string): string {
  const base = name.split(/\s+[-–—|·:]\s+/)[0]!.trim() || name.trim();
  const words = base.split(/[\s_./-]+/).filter((w) => w && !SKIP.has(w.toLowerCase()));
  const first = words[0] ? [...words[0]] : [...base];
  if (!first.length) return "?";
  if (words.length < 2) return first[0]!.toUpperCase() + (first[1] ?? "").toLowerCase();
  return (first[0]! + [...words[1]!][0]!).toUpperCase();
}

/** A primeira cor que ninguém usa ainda (todas usadas: uma qualquer). */
export function nextHue(usedIcons: string[]): HueId {
  const used = new Set(usedIcons.map((i) => readIcon(i).hue));
  return HUES.find((h) => !used.has(h.id))?.id ?? HUES[Math.floor(Math.random() * HUES.length)]!.id;
}
