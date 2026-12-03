export function asBig(id) {
  try { return BigInt(id); }
  catch { return null; }
}

export function maxSnowflake(ids) {
  let best = null;
  let bestN = null;
  for (const id of ids) {
    if (id == null || id === '') continue;
    const value = asBig(id);
    if (value == null) continue;
    if (bestN == null || value > bestN) { best = String(id); bestN = value; }
  }
  return best;
}

export function minSnowflake(ids) {
  let best = null;
  let bestN = null;
  for (const id of ids) {
    if (id == null || id === '') continue;
    const value = asBig(id);
    if (value == null) continue;
    if (bestN == null || value < bestN) { best = String(id); bestN = value; }
  }
  return best;
}
