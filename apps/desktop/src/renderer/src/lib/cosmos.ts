// Os avatares dos agentes: objetos reais do universo, com texturas e fotos de verdade (em assets/cosmos/).
// Só dados aqui; o desenho fica em components/cosmos/.

export const COSMOS_KINDS = ["Planetas", "Luas", "Estrelas", "Buraco negro", "Galáxias", "Nebulosas", "Cometas"] as const;
export type CosmosKind = (typeof COSMOS_KINDS)[number];

export interface CosmosInfo {
  name: string;
  kind: CosmosKind;
  /** Uma linha sobre o que é. */
  about: string;
  /** A cor que lembra o objeto: vira a cor do agente na interface. */
  color: string;
}

export const COSMOS = {
  terra: { name: "Terra", kind: "Planetas", about: "nosso planeta", color: "#3f7fd8" },
  jupiter: { name: "Júpiter", kind: "Planetas", about: "o maior do Sistema Solar", color: "#d0a77c" },
  saturno: { name: "Saturno", kind: "Planetas", about: "com os anéis", color: "#dcc08a" },
  marte: { name: "Marte", kind: "Planetas", about: "o planeta vermelho", color: "#c8643a" },
  netuno: { name: "Netuno", kind: "Planetas", about: "o mais distante", color: "#3d6fe0" },
  urano: { name: "Urano", kind: "Planetas", about: "gira deitado", color: "#8fd3dc" },
  venus: { name: "Vênus", kind: "Planetas", about: "coberto de nuvens", color: "#e0b674" },
  mercurio: { name: "Mercúrio", kind: "Planetas", about: "o mais perto do Sol", color: "#9a928a" },
  plutao: { name: "Plutão", kind: "Planetas", about: "com o “coração”", color: "#c9a684" },
  lua: { name: "Lua", kind: "Luas", about: "a nossa", color: "#a8a6a2" },
  io: { name: "Io", kind: "Luas", about: "lua vulcânica de Júpiter", color: "#d9c25c" },
  europa: { name: "Europa", kind: "Luas", about: "gelo sobre um oceano", color: "#c9b79a" },
  sol: { name: "Sol", kind: "Estrelas", about: "nossa estrela", color: "#f5a524" },
  betelgeuse: { name: "Betelgeuse", kind: "Estrelas", about: "supergigante vermelha", color: "#e0552a" },
  m87: { name: "M87*", kind: "Buraco negro", about: "a primeira foto de um buraco negro", color: "#f2762e" },
  andromeda: { name: "Andrômeda", kind: "Galáxias", about: "nossa vizinha", color: "#9aa8ff" },
  rodamoinho: { name: "Rodamoinho", kind: "Galáxias", about: "a galáxia M51", color: "#7d9cff" },
  anel: { name: "Nebulosa do Anel", kind: "Nebulosas", about: "M57, vista pelo James Webb", color: "#e0a070" },
  helice: { name: "Nebulosa da Hélice", kind: "Nebulosas", about: "o “Olho de Deus”", color: "#5fc7e0" },
  orion: { name: "Nebulosa de Órion", kind: "Nebulosas", about: "berçário de estrelas", color: "#e06aa8" },
  caranguejo: { name: "Nebulosa do Caranguejo", kind: "Nebulosas", about: "com um pulsar no centro", color: "#7fd0c0" },
  halebopp: { name: "Hale-Bopp", kind: "Cometas", about: "o grande cometa de 1997", color: "#9fd0ff" },
} satisfies Record<string, CosmosInfo>;

export type CosmosKey = keyof typeof COSMOS;
export const COSMOS_KEYS = Object.keys(COSMOS) as CosmosKey[];

/** Ícones de versões anteriores (bichinhos e objetos que saíram) viram sempre o mesmo objeto: ninguém perde a identidade. */
const LEGACY: Record<string, CosmosKey> = {
  bolota: "lua",
  gato: "netuno",
  coelho: "europa",
  urso: "marte",
  fantasma: "plutao",
  polvo: "andromeda",
  antena: "terra",
  chifrinho: "io",
  gota: "urano",
  nuvem: "venus",
  sapo: "mercurio",
  pintinho: "sol",
  gargantua: "m87",
  pulsar: "caranguejo",
  cancri: "io",
  hd189733b: "netuno",
  trappist1e: "terra",
};

/** O objeto de um agente. Ícones desconhecidos caem sempre no mesmo objeto. */
export function cosmosOf(icon: string): CosmosKey {
  if (icon in COSMOS) return icon as CosmosKey;
  const legacy = LEGACY[icon];
  if (legacy) return legacy;
  let hash = 0;
  for (const ch of icon) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return COSMOS_KEYS[hash % COSMOS_KEYS.length]!;
}

/** De onde vem cada imagem (as licenças pedem o crédito). Todas foram reduzidas e as fotos, recortadas em círculo. */
export const COSMOS_CREDITS: Array<{ what: string; who: string; license: string; url: string }> = [
  {
    what: "Sol, Mercúrio, Vênus, Terra (e nuvens), Lua, Marte, Júpiter, Saturno (e anéis), Urano e Netuno",
    who: "Solar System Scope, a partir de dados da NASA",
    license: "CC BY 4.0",
    url: "https://www.solarsystemscope.com/textures/",
  },
  { what: "Io, Europa e Plutão", who: "NASA/JPL, USGS, NASA/JHUAPL/SwRI", license: "domínio público", url: "https://commons.wikimedia.org" },
  { what: "Nebulosas da Hélice, de Órion e do Caranguejo; galáxia Rodamoinho", who: "NASA, ESA e equipes do Hubble", license: "domínio público", url: "https://commons.wikimedia.org" },
  { what: "Nebulosa do Anel", who: "NASA, ESA, CSA, telescópio James Webb", license: "domínio público", url: "https://commons.wikimedia.org" },
  { what: "Andrômeda", who: "Adam Evans", license: "CC BY 2.0", url: "https://commons.wikimedia.org/wiki/File:Andromeda_Galaxy_(with_h-alpha).jpg" },
  { what: "M87*", who: "Event Horizon Telescope Collaboration", license: "CC BY 4.0", url: "https://commons.wikimedia.org/wiki/File:Black_hole_-_Messier_87_crop_max_res.jpg" },
  { what: "Hale-Bopp", who: "ESO/E. Slawik", license: "CC BY 4.0", url: "https://commons.wikimedia.org/wiki/File:Comet_Hale-Bopp_Phot-mar14-hbs-1-hires.jpg" },
];
