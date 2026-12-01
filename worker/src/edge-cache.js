// Edge caching of public read-only GETs (the shop's open endpoints): a hit is answered from the platform cache before the rate limit and the handler run, so it costs no KV read or
// write. Only a 200 that says `Cache-Control: public, max-age=N` is stored (the platform drops it after N seconds); anything else, and every non-GET, goes straight through. The
// key is the path and the query in a fixed order, never a header, so these must be endpoints whose answer does not depend on who asks (they allow every origin).
//   cache: the platform's `caches.default` (get(Request) / put(Request, Response)) or null (no caching).
export function edgeKey(url) {
  const q = [...url.searchParams.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return new Request(`${url.origin}${url.pathname}?${new URLSearchParams(q)}`, { method: 'GET' });
}
export async function edgeServe(cache, req, url, cors, produce) {
  if (!cache || req.method !== 'GET') return produce();
  const key = edgeKey(url);
  try {
    const hit = await cache.match(key);
    if (hit) return new Response(hit.body, { status: hit.status, headers: { ...Object.fromEntries(hit.headers), ...cors, 'X-Edge-Cache': 'hit' } });
  } catch { /* no cache this time */ }
  const res = await produce();
  if (res.status === 200 && /\bpublic\b.*\bmax-age=([1-9]\d*)/.test(res.headers.get('Cache-Control') || '')) {
    try { await cache.put(key, res.clone()); } catch { /* not stored */ }
  }
  return res;
}
