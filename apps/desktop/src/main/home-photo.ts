import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Foto do dia para a tela de início: a imagem do dia do Bing (grátis, sem chave), a mesma que o Windows e o Edge usam.
// Só é buscada quando a pessoa escolhe esse fundo. Fica guardada no computador, uma por dia, e as antigas são apagadas.

const API = "https://www.bing.com/HPImageArchive.aspx?format=js&n=8&mkt=pt-BR&idx=0";
const HOST = "https://www.bing.com";

export interface HomePhoto {
  /** A imagem como data URL, pronta para mostrar. */
  image: string;
  title: string;
  /** Crédito da foto, como o Bing informa ("Lugar, País (© Autor/Agência)"). */
  credit: string;
  /** Qual das fotos recentes (0 = a de hoje). */
  index: number;
  total: number;
}

interface BingImage {
  urlbase?: string;
  url?: string;
  title?: string;
  copyright?: string;
  startdate?: string;
}

/** Os dados das fotos recentes; só aceita endereços do próprio Bing. */
export function parseBing(json: unknown): Array<{ url: string; title: string; credit: string; date: string }> {
  const images = (json as { images?: BingImage[] })?.images;
  if (!Array.isArray(images)) return [];
  return images.flatMap((i) => {
    const path = i.urlbase ? `${i.urlbase}_1920x1080.jpg` : i.url;
    if (typeof path !== "string" || !path.startsWith("/th?")) return [];
    const credit = i.copyright ?? "";
    const title = i.title?.trim() || credit.replace(/\s*\(©.*$/, "");
    return [{ url: HOST + path, title, credit, date: i.startdate ?? "" }];
  });
}

export async function homePhoto(dir: string, index = 0): Promise<HomePhoto> {
  await mkdir(dir, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  const listFile = join(dir, `lista-${today}.json`);
  let list: ReturnType<typeof parseBing>;
  try {
    list = JSON.parse(await readFile(listFile, "utf8"));
  } catch {
    const res = await fetch(API, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`o Bing respondeu ${res.status}`);
    list = parseBing(await res.json());
    if (list.length === 0) throw new Error("o Bing não mandou nenhuma foto");
    await writeFile(listFile, JSON.stringify(list));
  }
  const i = ((index % list.length) + list.length) % list.length;
  const item = list[i]!;
  const file = join(dir, `foto-${today}-${i}.jpg`);
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    const res = await fetch(item.url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`a foto não veio (${res.status})`);
    bytes = Buffer.from(await res.arrayBuffer());
    await writeFile(file, bytes);
  }
  // Limpa o que for de outros dias
  for (const name of await readdir(dir)) if (!name.includes(today)) await rm(join(dir, name), { force: true });
  return { image: `data:image/jpeg;base64,${bytes.toString("base64")}`, title: item.title, credit: item.credit, index: i, total: list.length };
}
