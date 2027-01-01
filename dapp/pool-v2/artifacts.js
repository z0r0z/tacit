// The circuit and proving key a pool v2 spend is proven with, fetched by their sha256 (dapp/pool-v2/deployments.js pins both).
//
// From this device's cache when it holds them (the Cache API, keyed by the sha256), else from each source in turn: the pinned URL, then the
// same CID on the other IPFS gateways the page may reach (its CSP's connect-src). A source that sends nothing for `stallMs` is given up for
// the next, and so is one whose bytes are not the pinned file. Bytes are checked against the sha256 before they are kept or used, and a
// cached copy that fails the check is dropped and fetched again. The card asks for both files when it mounts, so a first spend does not wait
// for 33 MB (the fetch names nothing of the wallet's: every pool v2 page fetches the same two files).
export const GATEWAYS = Object.freeze(['https://ipfs.filebase.io/ipfs/', 'https://ipfs.orbitor.dev/ipfs/', 'https://gateway.pinata.cloud/ipfs/']);
export const CACHE_NAME = 'tacit-pool-v2-artifacts-v1';

/** The URL, then the same IPFS CID on each other gateway. */
export function sourcesOf(url) {
  const m = /\/ipfs\/([A-Za-z0-9]{46,64})$/.exec(String(url));
  return [...new Set([String(url), ...(m ? GATEWAYS.map((g) => g + m[1]) : [])])];
}

/** The most one pinned file may be: the proving key is about 33 MB, so this leaves room and still stops a source that never ends. */
const MAX_BYTES = 512 * 1024 * 1024;
const hostOf = (u) => { try { return new URL(u, globalThis.location?.href).host || u; } catch { return String(u); } };
const hexOf = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
const sha256Hex = async (b) => hexOf(await crypto.subtle.digest('SHA-256', b));

/** One source's bytes, given up when nothing arrives for `stallMs` or more than `maxBytes` arrive (a source cannot fill the page's memory before the hash check). */
async function download(url, { fetchImpl, stallMs, maxBytes, onProgress }) {
  const ac = new AbortController();
  let stall = null;
  const arm = () => { clearTimeout(stall); stall = setTimeout(() => ac.abort(), stallMs); };
  try {
    arm();
    const r = await fetchImpl(url, { signal: ac.signal, cache: 'force-cache' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const total = Number(r.headers.get('content-length')) || 0, reader = r.body.getReader(), parts = [];
    if (total > maxBytes) { ac.abort(); throw new Error('larger than the allowed size'); }
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (got > maxBytes) { ac.abort(); throw new Error('larger than the allowed size'); }
      arm(); parts.push(value); onProgress?.(got, total);
    }
    const bytes = new Uint8Array(got);
    let o = 0;
    for (const c of parts) { bytes.set(c, o); o += c.length; }
    return bytes;
  } catch (e) {
    if (e?.message === 'larger than the allowed size') throw e;
    throw ac.signal.aborted ? new Error(`stopped sending for ${Math.round(stallMs / 1e3)} s`) : e;
  } finally { clearTimeout(stall); }
}

/** The file at `url` whose sha256 is `sha` (hex), from the cache or the first source that sends it whole. */
export async function fetchPinned(url, sha, { fetchImpl = (...a) => fetch(...a), caches = globalThis.caches, stallMs = 30e3, maxBytes = MAX_BYTES, onProgress } = {}) {
  const want = String(sha).toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(want)) throw new Error('pool-v2: a pinned file needs its sha256');
  const key = `/pool-v2/artifact/${want}`;
  let cache = null;
  try { cache = await caches?.open(CACHE_NAME); } catch { /* no cache here: fetched each visit */ }
  const hit = cache ? await cache.match(key).catch(() => null) : null;
  if (hit) {
    const b = new Uint8Array(await hit.arrayBuffer());
    if ((await sha256Hex(b)) === want) return b;
    await cache.delete(key).catch(() => {});
  }
  const why = [];
  for (const src of sourcesOf(url)) {
    try {
      const b = await download(src, { fetchImpl, stallMs, maxBytes, onProgress });
      if ((await sha256Hex(b)) !== want) { why.push(`${hostOf(src)}: not the pinned file`); continue; }
      if (cache) await cache.put(key, new Response(b)).catch(() => {});
      return b;
    } catch (e) { why.push(`${hostOf(src)}: ${String(e?.message || e).slice(0, 80)}`); }
  }
  throw new Error(`The proving files could not be fetched (${why.join('; ')}). Check your connection and try again.`);
}

/** A loader that fetches once (and again after a failure), for `prove` to await and the card to start at mount. */
export function pinnedLoader(url, sha, opts) {
  let got = null;
  return () => (got ||= fetchPinned(url, sha, opts).catch((e) => { got = null; throw e; }));
}
