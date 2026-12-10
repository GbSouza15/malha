/**
 * Busca no cache ou cria, guardando só os `max` usados por último. Um Map lembra a ordem de inserção: cada uso
 * move a chave para o fim, e o que passa do limite sai pelo começo (o usado há mais tempo).
 */
export function lruGet<K, V>(cache: Map<K, V>, key: K, max: number, make: () => V): V {
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const v = make();
  cache.set(key, v);
  while (cache.size > max) cache.delete(cache.keys().next().value as K);
  return v;
}
