// A token bucket per key, and the key a request is counted under. Standalone (the points service image holds only worker-relay).

// allow(key) → boolean: `burst` requests at once, refilled at `perMin` a minute; at most `maxKeys` keys are tracked, and a full
// table refuses a new key rather than grow.
export function makeTokenBucket({ perMin, burst, maxKeys = 10_000, now = () => Date.now() }) {
  const buckets = new Map();
  const fill = (b, t) => { b.tokens = Math.min(burst, b.tokens + ((t - b.at) * perMin) / 60_000); b.at = t; };
  // `cost`: how many tokens the call takes (default 1): a call that does more work takes more
  return (key, cost = 1) => {
    const t = now();
    let b = buckets.get(key);
    if (!b) {
      if (buckets.size >= maxKeys) for (const [k, v] of buckets) { fill(v, t); if (v.tokens >= burst) buckets.delete(k); }
      if (buckets.size >= maxKeys) return false;
      b = { tokens: burst, at: t };
      buckets.set(key, b);
    }
    fill(b, t);
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  };
}

// An IPv6 client is counted by its /64, which one subscriber holds in full and could otherwise rotate through.
export function ipKey(addr) {
  const a = String(addr).trim().toLowerCase();
  if (!a.includes(':') || /^(::ffff:)?\d+\.\d+\.\d+\.\d+$/.test(a)) return a;
  const [h, t = ''] = a.split('::'), head = h ? h.split(':') : [], tail = t ? t.split(':') : [];
  const full = a.includes('::') ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return `${full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

// Behind Render the service sits behind Cloudflare and Render's own proxy, so the right-most forwarded hop is one of theirs, not
// the caller's, and a limiter keyed on it never fills. Cloudflare sets cf-connecting-ip itself, replacing any a caller sends;
// without it (a direct or internal call) the right-most forwarded hop is the one the fronting proxy appended, and earlier hops
// are client-supplied.
// TACIT_CLIENT_IP_HEADER names the header the edge in front sets itself (default cf-connecting-ip); `none` where no edge sets one.
export function clientKey(req, env = process.env) {
  const name = String(env.TACIT_CLIENT_IP_HEADER || 'cf-connecting-ip').trim().toLowerCase();
  const cf = name === 'none' ? '' : String(req.headers?.[name] ?? '').trim();
  if (cf && cf.length <= 45 && /^[0-9a-f:.]+$/i.test(cf)) return ipKey(cf);
  const f = req.headers?.['x-forwarded-for'];
  if (f) { const k = String(f).split(',').pop().trim(); if (k) return ipKey(k); }
  return ipKey(req.socket?.remoteAddress || 'unknown');
}
