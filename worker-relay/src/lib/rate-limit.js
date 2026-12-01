// Per-key token bucket (perMin tokens, refilled continuously) and a tiny TTL cache, for public read APIs.
export function rateLimiter(perMin, now = () => Date.now()) {
  const buckets = new Map();
  return (key) => {
    const t = now();
    let b = buckets.get(key);
    if (!b) { b = { tokens: perMin, at: t }; buckets.set(key, b); }
    b.tokens = Math.min(perMin, b.tokens + ((t - b.at) / 60_000) * perMin);
    b.at = t;
    if (buckets.size > 50_000) for (const [k, v] of buckets) if (t - v.at > 600_000) buckets.delete(k);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  };
}

export function ttlCache(ttlMs, max = 5000, now = () => Date.now()) {
  const m = new Map();
  return async (key, load) => {
    const hit = m.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.v;
    const v = await load();
    if (m.size >= max) m.clear();
    m.set(key, { v, at: now() });
    return v;
  };
}
