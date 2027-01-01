// Service worker for the tacit dapp.
//
// Goals:
//   1. Cross-tab cache sharing for IMMUTABLE responses (IPFS content,
//      confirmed-tx bodies, confirmed outspends). The dapp already has
//      per-tab IndexedDB + memory caches; this adds a shared layer that
//      every tab on the same origin sees.
//   2. Static-asset cache so repeat visits paint from disk before any
//      network call. The tacit.js bundle is ~1.8 MB; serving it from the
//      SW cache on revisit cuts cold-load by 1-3s on slow networks.
//   3. Safe defaults: anything we don't recognise as cacheable goes
//      through to the network unmodified. If the SW errors, fall back
//      to network. The SW should never be load-bearing for correctness.
//
// Versioning: CACHE_VERSION is bumped on every shipping change to the SW
// itself. The activate handler purges old cache versions so a stale SW
// can't keep serving outdated bundles. The dapp's tacit.js is fingerprinted
// via the `?cb=<sha>` query so a new bundle's URL is distinct from an old
// cached one — the SW won't serve a stale bundle if the index.html changed.
//
// Lifecycle:
//   install → precache nothing (runtime caching handles everything)
//   activate → delete old cache versions
//   fetch → route by URL pattern, fall back to network on any error

const CACHE_VERSION = 'v3-confirmed-tx-1h-ipfs-verified-37b8649a';
const STATIC_CACHE  = `tacit-static-${CACHE_VERSION}`;
const IMMUTABLE_CACHE = `tacit-immutable-${CACHE_VERSION}`;
// Versioned files (see _tokenOf). Its own name, not tied to CACHE_VERSION: an entry is right for as long as its URL exists. A new label here
// empties it for everyone on the worker's next activation (the purge below keeps only this name).
const TOKENED_CACHE = 'tacit-tokened-v2';
const TOKENED_KEEP = 900;
const KEEP_LOADED = 'tacit-keep-loaded';

self.addEventListener('install', (event) => {
  // Activate immediately on update — don't wait for all tabs to close.
  // Combined with the activate-handler's claim() call, this means a
  // hotfix SW takes effect on the next page load without a manual
  // reload-twice dance for the user.
  self.skipWaiting();
  // A page itself is never answered from here, so where the browser can be told so it asks the network at once, and does not start this worker first.
  try { Promise.resolve(event.addRoutes?.({ condition: { requestMode: 'navigate' }, source: 'network' })).catch(() => {}); } catch { /* as it was */ }
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Purge old cache versions so a bumped CACHE_VERSION doesn't leave
    // stale caches taking up quota. Only this worker's own caches: the pages keep
    // their proving-key caches (tacit-*-pool-artifacts-v1) in the same origin
    // storage, and those are large and pinned by hash, not by this version.
    const names = await caches.keys();
    await Promise.all(
      names
        .filter(n => ((n.startsWith('tacit-static-') || n.startsWith('tacit-immutable-')) && !n.endsWith(CACHE_VERSION))
          || (n.startsWith('tacit-tokened-') && n !== TOKENED_CACHE))
        .map(n => caches.delete(n))
    );
    // Take control of any pages that were loaded before this SW activated.
    await self.clients.claim();
    // Keeping what that page loaded is asked for by a message to this worker itself: work held open here would hold back the page's own requests until it was done.
    try { self.registration.active?.postMessage(KEEP_LOADED); } catch { /* the next visit keeps them */ }
  })());
});
self.addEventListener('message', (event) => { if (event.data === KEEP_LOADED) event.waitUntil(_keepLoaded().catch(() => {})); });

// The first page a browser opens here loads before this worker runs, so none of its files were kept, and the next visit asked for every one again. What that page
// loaded is still in the browser's own cache: it is copied from there, and only from there ('only-if-cached' makes no request), each file checked against its token
// like any other. The files are found by their versioned URLs, in the open pages and then in each file found.
const TOKENED_URL = /\/[\w./-]+\.(?:js|css)\?cb=[0-9a-f]{8}/g;
async function _keepLoaded() {
  const cache = await caches.open(TOKENED_CACHE), had = (url) => fetch(new Request(url, { cache: 'only-if-cached', mode: 'same-origin' }));
  const seen = new Set(), todo = [], find = (text) => { for (const [u] of text.matchAll(TOKENED_URL)) if (!seen.has(u)) { seen.add(u); todo.push(u); } };
  for (const c of await self.clients.matchAll({ type: 'window' })) {
    if (new URL(c.url).origin !== self.location.origin) continue;
    try { const r = await had(c.url.split('#')[0]); if (r.ok) find(await r.text()); } catch { /* not in the browser's cache */ }
  }
  const one = async () => {
    while (todo.length) {
      const url = new URL(todo.shift(), self.location.origin), token = _tokenOf(url);
      if (!token) continue;
      try {
        const kept = await cache.match(url.href), r = kept || await had(url.href);
        if (!r.ok || r.type !== 'basic' && !kept) continue;
        if (!kept && await _tokenHex(r.clone()) !== token) continue;
        if (!kept) await _keepTokened(cache, new Request(url.href), r.clone());
        if (url.pathname.endsWith('.js')) find(await r.text());
      } catch { /* this one is fetched when a page asks for it */ }
    }
  };
  await Promise.all([one(), one(), one(), one()]);
}

// Cacheable request matchers. Each predicate returns the cache name to
// use, or null if the request should pass through unchanged.
function _cacheForRequest(url) {
  // Only cache same-origin requests. Cross-origin fetches (to mempool.space,
  // CEX price oracles, etc.) go straight to the network — we don't want
  // to fight with their own CORS/cache semantics.
  if (url.origin !== self.location.origin) return null;

  const path = url.pathname;

  // Static assets: the dapp bundle, vendor deps, prf-wallet helper.
  // index.html is intentionally NOT cached (always network-first) so a
  // new build is picked up immediately without waiting for a SW update.
  if (path === '/tacit.js') {
    return { cache: STATIC_CACHE, mode: 'cache-first' };
  }

  // The code files with no token in their URL: the network answers when it can, and the kept copy answers when it cannot. A copy that
  // answered first could be older than the modules loaded beside it (a deploy that adds an export to the bundle), and these are asked for by
  // every page under the header, not only the classic app.
  if (path === '/vendor/tacit-deps.min.js'
      || path === '/prf-wallet.js'
      || path === '/preboot.js') {
    return { cache: STATIC_CACHE, mode: 'network-first' };
  }

  // Static CSS / images / fonts at fixed paths
  if (path.startsWith('/circuits/')
      || path.startsWith('/fonts/')
      || path === '/tacit.svg'
      || path === '/tacit.png'
      || path === '/tacit-dark.png') {
    return { cache: STATIC_CACHE, mode: 'cache-first' };
  }

  return null;
}

// Content-addressed (immutable) data. We detect by URL pattern rather than
// origin since WORKER_BASE is a configurable host — which is exactly why a
// URL pattern alone is not enough to earn a permanent cache entry. An
// /ipfs/<cid> URL is a *claim* that the bytes hash to <cid>; storing the
// gateway's answer forever under that name without checking makes a lying
// or coerced gateway's answer permanent, and content addressing is the one
// case where the client can check for itself. So we check.
//
// /chain/tx/<txid> stays pattern-matched: a confirmed tx body is immutable,
// and the response is the worker's JSON rendering of the tx rather than the
// preimage of the txid, so there is nothing to hash-check here. Nothing
// executable is fetched this way. An answer is stored only once it says the
// tx is confirmed; one for a tx still in the mempool goes through as it came
// and is asked again, so the dapp's polling sees confirmation land.
function _isImmutableTxPath(url) {
  return /^\/chain\/tx\/[0-9a-f]{64}$/i.test(url.pathname);
}

// Exact /ipfs/<cid> only. A trailing sub-path (/ipfs/<cid>/thumb.png)
// addresses a file *inside* a DAG: the returned bytes are not the preimage
// of the CID in the URL, so they can never be verified from the response
// alone and must not be cached immutably.
function _ipfsCid(url) {
  const m = /^\/ipfs\/([A-Za-z0-9]+)$/.exec(url.pathname);
  return m ? m[1] : null;
}

// Multibase base32 (RFC 4648 lowercase, no padding). Returns bytes, or
// null on any character outside the alphabet.
const _B32_ALPHA = 'abcdefghijklmnopqrstuvwxyz234567';
function _b32Decode(str) {
  const out = [];
  let bits = 0, value = 0;
  for (let i = 0; i < str.length; i++) {
    const idx = _B32_ALPHA.indexOf(str[i]);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) { bits -= 8; out.push((value >>> bits) & 0xff); }
  }
  return new Uint8Array(out);
}

// The expected sha2-256 digest for a CIDv1 whose codec is raw, or null for
// every other CID shape. Specifically null for:
//   - CIDv0 (`Qm…`, base58btc, always dag-pb) — the bytes on the wire are
//     the unixfs *file*, while the CID commits to a dag-pb node wrapping
//     it, so sha256(response) does not equal the digest in the CID;
//   - CIDv1 dag-pb (0x70) — same reason;
//   - any multihash other than sha2-256/32, and any multibase other than
//     base32-lower.
// A null is not a verdict that the content is bad, only that this worker
// cannot check it — callers fall through to an ordinary uncached network
// fetch rather than minting a permanent cache entry on trust.
function _rawSha256Digest(cid) {
  if (!/^b[a-z2-7]{20,}$/.test(cid)) return null;      // multibase prefix 'b' = base32 lower
  const bytes = _b32Decode(cid.slice(1));
  if (!bytes || bytes.length !== 36) return null;      // 1+1+2+32
  if (bytes[0] !== 0x01) return null;                  // CID version 1
  if (bytes[1] !== 0x55) return null;                  // multicodec: raw
  if (bytes[2] !== 0x12 || bytes[3] !== 0x20) return null; // multihash: sha2-256, 32 bytes
  return bytes.subarray(4);
}

function _bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// The worker is never load-bearing. CacheStorage can refuse to open (a full disk, a damaged profile: Chromium's "internal error opening backing store") and then refuses on every
// request until the site's data is cleared, and a handler that rejects fails every file it was asked for. A handler that fails goes to the network, as with no worker.
const _orNetwork = (req, answer) => answer.catch(() => fetch(req));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // Only handle GET. POSTs (batch endpoints) and other methods pass through.
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch { return; }

  // A versioned file: kept once its bytes match its token, then answered from disk with no request. This is asked before the fixed-path
  // rules below, which answer only for the same files with no token in the URL.
  const token = _tokenOf(url);
  if (token) {
    event.respondWith(_orNetwork(req, _tokenedFirst(req, token, (p) => event.waitUntil(p))));
    return;
  }

  // Same-origin static handling.
  const staticHandling = _cacheForRequest(url);
  if (staticHandling) {
    event.respondWith(_orNetwork(req, staticHandling.mode === 'network-first' ? _networkFirst(req, staticHandling.cache) : _cacheFirst(req, staticHandling.cache)));
    return;
  }

  // Confirmed-tx bodies: pattern-matched, immutable once confirmed, nothing to verify.
  if (_isImmutableTxPath(url)) {
    event.respondWith(_orNetwork(req, _cacheConfirmedTx(req)));
    return;
  }

  // /ipfs/<cid>: only the shapes we can actually verify get the immutable
  // cache. Everything else (CIDv0, dag-pb, sub-paths, exotic multihashes)
  // is left entirely alone — no respondWith, so the browser fetches it
  // normally and the SW mints no permanent entry it cannot vouch for.
  const cid = _ipfsCid(url);
  if (cid) {
    const expected = _rawSha256Digest(cid);
    if (expected) {
      event.respondWith(_orNetwork(req, _cacheFirstVerifiedIpfs(req, expected)));
      return;
    }
  }

  // Everything else: do nothing (let the browser handle it normally).
});

// A first-party script or stylesheet whose URL ends in ?cb=<token> names its content: the build makes the token the first eight hex
// digits of the file's sha-256, so the file at that URL does not change. Anything else (another query, another kind of file, another
// origin) is not one, and is left to the network.
function _tokenOf(url) {
  if (url.origin !== self.location.origin || !/\.(?:js|css)$/.test(url.pathname)) return null;
  const m = /^\?cb=([0-9a-f]{8})$/.exec(url.search);
  return m ? m[1] : null;
}

// Cache-first for a versioned file, with the token checked against the bytes before anything is kept. A token that does not match (a
// deploy whose build was not run, an edge still holding the last deploy's file, a token made another way) is passed through unchanged and
// not stored, so the worker cannot hold the wrong bytes under a token. On a network failure with nothing kept the request fails as it would
// with no worker.
// A kept copy is checked the same way each time it answers: one whose bytes do not match its token is dropped and the network is asked.
// The answer goes out as soon as its bytes are checked; `later` holds the worker open while the copy is written.
async function _tokenedFirst(req, token, later = (p) => p) {
  const cache = await caches.open(TOKENED_CACHE);
  const hit = await cache.match(req);
  if (hit) {
    try {
      if (await _tokenHex(hit.clone()) === token) return hit;
    } catch { /* unreadable: treated as not matching */ }
    try { await cache.delete(req); } catch { /* fine */ }
  }
  let resp;
  try { resp = await fetch(req); }
  catch { return Response.error(); }
  if (resp.status === 200 && resp.type === 'basic') {
    try {
      let right = await _tokenHex(resp.clone()) === token;
      if (!right) {
        // The browser's own cache can hold another deploy's bytes under this URL (the host marks these files immutable, so a copy fetched while an edge still served the last deploy is
        // kept for a year, and a reload does not ask again). One more request that goes past that cache, and replaces what it holds; the answer is used only if it matches the token.
        let again = null;
        try { again = await fetch(new Request(req, { cache: 'reload' })); } catch { /* the first answer stands */ }
        if (again && again.status === 200 && again.type === 'basic' && await _tokenHex(again.clone()) === token) { resp = again; right = true; }
      }
      if (right) later(_keepTokened(cache, req, resp.clone()).catch(() => { /* quota: the response still goes out */ }));
    } catch { /* quota, or a body that cannot be read twice: the response still goes out */ }
  }
  return resp;
}

// A deploy gives a changed file a new URL and the earlier one is never asked for again: one version of a path is kept (these can be megabytes), and past
// TOKENED_KEEP files the oldest go.
async function _keepTokened(cache, req, resp) {
  await cache.put(req, resp);
  const mine = new URL(req.url).search;
  await Promise.all((await cache.keys(req, { ignoreSearch: true })).filter((k) => new URL(k.url).search !== mine).map((k) => cache.delete(k)));
  if (++_kept % 50) return;
  const keys = await cache.keys();
  if (keys.length > TOKENED_KEEP * 1.25) await Promise.all(keys.slice(0, keys.length - TOKENED_KEEP).map((k) => cache.delete(k)));
}
let _kept = 0;

// The first eight hex digits of the sha-256 of a response's body: the form the build gives a token.
async function _tokenHex(resp) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await resp.arrayBuffer()));
  return Array.from(digest.subarray(0, 4), (b) => b.toString(16).padStart(2, '0')).join('');
}

// Network-first: the network's answer, kept for when it cannot be had. A 404 is returned as it came; the kept copy answers when the request itself
// fails and when the host answers with a server error.
async function _networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const resp = await fetch(req);
    if (resp && resp.ok) { try { _putReplacingBuilds(cache, req, resp.clone()).catch(() => {}); } catch { /* quota */ } }
    // a server error (a host in an outage) is no answer: the kept copy is better than it. A 404 is the host's answer and is returned.
    else if (resp && resp.status >= 500) { const kept = await cache.match(req); if (kept) return kept; }
    return resp;
  } catch {
    return (await cache.match(req)) || Response.error();
  }
}

// Cache-first strategy: serve from cache when present; otherwise fetch from
// network, store, and return. On network failure with no cache entry the
// page's fetch fails with a network error — the same outcome as an
// unhandled worker, without an uncaught rejection logged by the worker.
async function _cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req);
  if (cached) {
    // Refresh the cache opportunistically in the background so the next
    // visit gets the latest version. SWR-style; doesn't block the response.
    // Skipped for immutable cache (the content never changes by definition).
    // Detached promise — the SW may be killed before revalidate completes;
    // worst case the next visit re-revalidates.
    // Fonts are not revalidated: they never change at their paths (a new font needs a CACHE_VERSION label bump).
    if (cacheName === STATIC_CACHE && !new URL(req.url).pathname.startsWith('/fonts/')) {
      _revalidate(req, cache).catch(() => {});
    }
    return cached;
  }
  // No cache entry → fetch, store on success, return.
  let resp;
  try { resp = await fetch(req); }
  catch {
    // Network down (or the host refuses CORS) + cache miss → a network error.
    // The dapp's own fetch-error handling (toasts, retry, etc.) takes over.
    return Response.error();
  }
  if (resp && resp.ok) {
    // Clone before storing because Response bodies are single-use.
    try { _putReplacingBuilds(cache, req, resp.clone()).catch(() => {}); } catch { /* quota / opaque — fine */ }
  }
  return resp;
}

// Cache-first for a tx body that says it is confirmed. Anything else (unconfirmed, not JSON, an error status) is returned unstored.
// A stored body carries the time it was stored and is trusted for TX_FRESH_MS: by then the transaction is many blocks deep, and one that a
// reorganisation took out of its block is asked about again rather than remembered as confirmed for good.
const TX_FRESH_MS = 60 * 60 * 1000;
const TX_STORED_AT = 'x-tacit-stored-at';
async function _cacheConfirmedTx(req) {
  const cache = await caches.open(IMMUTABLE_CACHE);
  const cached = await cache.match(req);
  if (cached) {
    const at = Number(cached.headers.get(TX_STORED_AT));
    if (at > 0 && Date.now() - at < TX_FRESH_MS) return cached;
  }
  let resp;
  try { resp = await fetch(req); }
  catch { return Response.error(); }
  if (resp && resp.ok) {
    try {
      const text = await resp.clone().text();
      const body = JSON.parse(text);
      if (body && body.status && body.status.confirmed === true) {
        const headers = new Headers(resp.headers);
        headers.set(TX_STORED_AT, String(Date.now()));
        cache.put(req, new Response(text, { status: resp.status, statusText: resp.statusText, headers })).catch(() => {});
      }
    } catch { /* not JSON: nothing is stored */ }
  }
  return resp;
}

// The static cache is keyed by full URL, and each deploy gives a bundle a new ?cb= token, so storing a build also
// drops the copies cached under that path's earlier tokens. Entries without a token are left alone: one page can load
// a file both ways (amm-farm-ui.js imports './tacit.js' bare beside the page's ?cb= copy).
async function _putReplacingBuilds(cache, req, resp) {
  await cache.put(req, resp);
  const url = new URL(req.url);
  const cb = url.searchParams.get('cb');
  if (cb) {
    for (const key of await cache.keys()) {
      const k = new URL(key.url);
      const kcb = k.searchParams.get('cb');
      if (k.pathname === url.pathname && kcb && kcb !== cb) await cache.delete(key);
    }
  }
}

async function _revalidate(req, cache) {
  try {
    const resp = await fetch(req);
    if (resp && resp.ok) await cache.put(req, resp.clone());
  } catch { /* network blip — keep existing cache entry */ }
}

// Cache-first for /ipfs/<cid> where <cid> is a CIDv1 raw/sha2-256 CID: the
// bytes are hashed and compared against the digest in the CID before they
// are allowed into the immutable cache. Three outcomes:
//   digest matches  → served and cached forever (the cache name now means
//                     what it says: these bytes ARE that content);
//   digest differs  → nothing is cached and the request fails with 502.
//                     A raw CID whose body does not hash to it is not a
//                     stale answer, it is a wrong one, so fail closed
//                     rather than hand the page substituted content;
//   unreadable body → served through untouched and NOT cached. Opaque
//                     responses (an <img src> is a no-cors request) have
//                     no readable body, so there is nothing to check;
//                     serving them is the status quo, caching them is not.
async function _cacheFirstVerifiedIpfs(req, expected) {
  const cache = await caches.open(IMMUTABLE_CACHE);
  const cached = await cache.match(req);
  if (cached) return cached;              // only verified bytes are ever in here

  // A gateway that is down or refuses CORS makes fetch() reject. Answer with a
  // network error rather than rethrowing: the page's own fetch fails the same
  // way (and fails over to the next gateway), but the worker no longer logs an
  // uncaught rejection for every dead gateway a page tries.
  let resp;
  try { resp = await fetch(req); }
  catch { return Response.error(); }
  if (!resp || !resp.ok) return resp;
  if (resp.type !== 'basic' && resp.type !== 'cors' && resp.type !== 'default') return resp;

  let buf;
  try { buf = await resp.clone().arrayBuffer(); }
  catch { return resp; }

  let digest;
  try { digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf)); }
  catch { return resp; }

  if (!_bytesEqual(digest, expected)) {
    return new Response('ipfs: response does not hash to the requested CID', {
      status: 502,
      statusText: 'CID mismatch',
      headers: { 'content-type': 'text/plain' }
    });
  }

  try { await cache.put(req, resp.clone()); } catch { /* quota — fine */ }
  return resp;
}
