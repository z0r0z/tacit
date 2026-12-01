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

// A flood backstop in front of a whole node:http handler: one token bucket per client (token-bucket.js clientKey), 429 + Retry-After
// when it is empty. Paths in `exempt` (health checks) are never counted. Set generously: it is there for floods, not for pacing.
export function withRateLimit(handler, { allow, key, exempt = ['/health'] }) {
  return (req, res) => {
    const path = String(req.url || '').split('?')[0];
    if (req.method !== 'OPTIONS' && !exempt.includes(path) && !allow(key(req))) {
      req.resume?.();
      res.writeHead(429, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Retry-After': '30' });
      return res.end('{"error":"rate limited"}');
    }
    return handler(req, res);
  };
}
