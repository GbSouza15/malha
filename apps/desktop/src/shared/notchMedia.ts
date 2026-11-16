// Puro: vale para o processo principal e para a tela do entalhe.

/** Nome amigável do app que toca: "Spotify.exe" → "Spotify", "MSEdge" → "Edge". */
export function appLabel(id: string | undefined): string {
  if (!id) return "";
  const base = id.split("!").pop()!.replace(/\.exe$/i, "").replace(/^.*[\\/]/, "");
  const known: Record<string, string> = { msedge: "Edge", chrome: "Chrome", firefox: "Firefox", brave: "Brave", spotify: "Spotify", spotifyab: "Spotify" };
  const k = base.toLowerCase().replace(/[^a-z]/g, "");
  for (const [needle, label] of Object.entries(known)) if (k.includes(needle)) return label;
  return base;
}
