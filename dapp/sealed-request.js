// The private route: a wallet's request to a keeper, sealed so that what carries it can read none of it.
//
// A request is sealed to the keeper's gateway key and sent through a forwarder, which sees the caller's address and the
// size of the envelope, not what is in it. The keeper's gateway opens it, runs it through the handler a direct request
// would reach, and seals the answer to the same one-time key. The keeper sees the forwarder's address, not the caller's.
//
//   gateway key g (32 bytes, in the keeper's env), G = g·G0 (33 bytes), kid = keccak256("tacit-sealed-kid-v1" ‖ G)[0..4)
//   request   0x02 ‖ kid (4) ‖ E (33) ‖ nonce (16) ‖ ct ‖ tag (16)              E = e·G0, a one-time key of the caller
//   s         = compress(e·G) for the caller, compress(g·E) for the gateway
//   key(l)    = keccak256("tacit-sealed-v2" ‖ l ‖ s ‖ E ‖ nonce [‖ reply nonce]), l = 1 request key, 2 request iv,
//               3 reply key, 4 reply iv (the first 12 bytes of each iv)
//   ct ‖ tag  AES-256-GCM (WebCrypto) of the plaintext under that key and iv, the bytes before ct as additional data
//   plaintext be32(n) ‖ JSON { t, m, p, b } (time, method, path, body), or { t, r: [{ m, p, b }, …] } for up to 24 requests
//             ‖ zeros, up to the next of 4, 8, 16, 32, 64 KiB
//   reply     0x02 ‖ reply nonce (16) ‖ ct ‖ tag (16); plaintext be32(n) ‖ JSON { s, h, z, l } (status, headers, gzip,
//             body length), or { r: [{ s, h, z, l }, …] } one for each request ‖ the bodies in order ‖ zeros, up to the next
//             of 1, 4, 16, 64 KiB and then each 64 KiB
//
// One envelope can carry a burst: a wallet's polls (a quote and a feed read for each of a dozen pools) go out together, so the
// forwarder and the keeper see one envelope, and the cost of the route is paid once for the burst, not once for each request.
//
// Every message has a key of its own (a request's from its one-time key and nonce, a reply's from its own nonce as well), so
// its iv can be derived with it and is never used twice under a key. Only the gateway's key opens a request or makes a reply
// that passes its tag, so a forwarder can drop or delay a request but cannot read it, change it, or answer it. Requests are
// single use: the gateway refuses a one-time key and nonce it has seen and a request more than a few minutes off its clock.
// A reply carries its own nonce, so a request replayed to a gateway that forgot it still gets a fresh key. The cipher is the
// platform's, which runs off the event loop and at memory speed: a page of a million bytes seals in under a millisecond.

import { secp, keccak_256, concatBytes, bytesToHex, hexToBytes } from './vendor/tacit-deps.min.js';

export class SealedError extends Error {}

const te = new TextEncoder();
const td = new TextDecoder();
const G0 = secp.ProjectivePoint.BASE;
const N = secp.CURVE.n;
const VERSION = 2;
const TAG = te.encode('tacit-sealed-v2');
const KID_TAG = te.encode('tacit-sealed-kid-v1');
const REQUEST_SIZES = [4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576, 2097152];   // the last ones are for a Starfish spend, whose proof is some 250 KB (the v2 node takes a body of 1 MiB)
const REPLY_SIZES = [1024, 4096, 16384, 65536];
const REPLY_STEP = 65536;
export const MAX_REPLY = 8 << 20;
export const MAX_BATCH = 24;
export const REQUEST_OVERHEAD = 1 + 4 + 33 + 16 + 16;
export const MAX_REQUEST = REQUEST_SIZES[REQUEST_SIZES.length - 1] + REQUEST_OVERHEAD;
export const CLOCK_WINDOW = 300;
// the most a compressed body of a reply may come to when it is opened
export const MAX_INFLATE = 32 * MAX_REPLY;

const fail = (why) => { throw new SealedError(why); };
const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const be32 = (n) => Uint8Array.of(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const rd32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const toBig = (b) => { let x = 0n; for (const c of b) x = (x << 8n) | BigInt(c); return x; };
const randomScalar = () => { for (;;) { const s = toBig(random(32)) % N; if (s) return s; } };
const same = (a, b) => { let d = a.length ^ b.length; for (let i = 0; i < a.length && i < b.length; i++) d |= a[i] ^ b[i]; return d === 0; };
const keyOf = (label, s, E, nonce, extra = new Uint8Array(0)) => keccak_256(concatBytes(TAG, Uint8Array.of(label), s, E, nonce, extra));
const ivOf = (label, s, E, nonce, extra) => keyOf(label, s, E, nonce, extra).subarray(0, 12);
const subtle = () => globalThis.crypto?.subtle || fail('the private route needs WebCrypto, which a page has when it is served over https');
async function encrypt(key, iv, aad, pt) {
  const k = await subtle().importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  return new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, k, pt));
}
// null when the tag does not pass, whatever the reason.
async function decrypt(key, iv, aad, ct) {
  const k = await subtle().importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  try { return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, k, ct)); } catch { return null; }
}
function sized(n, sizes, step) {
  for (const s of sizes) if (n <= s) return s;
  if (!step) fail('the request is too large for the private route');
  return Math.ceil(n / step) * step;
}
const kidOf = (pub) => keccak_256(concatBytes(KID_TAG, pub)).subarray(0, 4);
const pointOf = (bytes, why = 'not a key') => { try { return secp.ProjectivePoint.fromHex(bytes); } catch { return fail(why); } };

// { g, pub, kid } for the 32-byte hex secret in the keeper's env.
export function gatewayKeys(secretHex) {
  const h = String(secretHex ?? '').replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(h)) fail('the gateway key is 32 bytes of hex');
  const g = BigInt('0x' + h);
  if (g <= 0n || g >= N) fail('the gateway key is out of range');
  const pub = G0.multiply(g).toRawBytes(true);
  return { g, pub, kid: kidOf(pub) };
}

// A new gateway key as hex.
export function newGatewayKey() {
  for (;;) { const b = random(32); const v = toBig(b); if (v > 0n && v < N) return bytesToHex(b); }
}

const wire = ({ method, path, body = null }) => ({ m: method, p: path, b: body });

// { bytes, open } for a request of this caller, or for a list of up to MAX_BATCH of them: bytes go to a forwarder,
// open(replyBytes) → { status, headers, body }, or one of those for each request of a list.
export async function sealRequest(gatewayPubHex, req, { now = () => Math.floor(Date.now() / 1000) } = {}) {
  const many = Array.isArray(req);
  if (many && (!req.length || req.length > MAX_BATCH)) fail(`an envelope carries 1 to ${MAX_BATCH} requests`);
  const pub = hexToBytes(String(gatewayPubHex).replace(/^0x/, ''));
  const P = pointOf(pub);
  const e = randomScalar();
  const E = G0.multiply(e).toRawBytes(true);
  const s = P.multiply(e).toRawBytes(true);
  const nonce = random(16);
  const json = te.encode(JSON.stringify(many ? { t: now(), r: req.map(wire) } : { t: now(), ...wire(req) }));
  const size = sized(4 + json.length, REQUEST_SIZES);
  const pt = new Uint8Array(size);
  pt.set(be32(json.length));
  pt.set(json, 4);
  const head = concatBytes(Uint8Array.of(VERSION), kidOf(pub), E, nonce);
  const bytes = concatBytes(head, await encrypt(keyOf(1, s, E, nonce), ivOf(2, s, E, nonce), head, pt));
  // open(reply, { inflate }): `inflate` is the most a compressed body may come to (MAX_INFLATE), or false for an answer that is never compressed
  return { bytes, open: (reply, { inflate = MAX_INFLATE } = {}) => openReply(s, E, nonce, reply, many ? req.length : 0, inflate === false ? 0 : inflate) };
}

async function gunzip(bytes, max) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { reader.cancel().catch(() => {}); fail('the reply is too large'); }
    parts.push(value);
  }
  return concatBytes(...parts);
}

async function openReply(s, E, nonce, bytes, count, inflate = MAX_INFLATE) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 1 + 16 + REPLY_SIZES[0] + 16 || bytes[0] !== VERSION) fail('not a reply');
  const rn = bytes.subarray(1, 17);
  const pt = await decrypt(keyOf(3, s, E, nonce, rn), ivOf(4, s, E, nonce, rn), bytes.subarray(0, 17), bytes.subarray(17));
  if (!pt) fail('the reply did not pass its tag');
  const metaLen = rd32(pt, 0);
  if (4 + metaLen > pt.length) fail('not a reply');
  let meta;
  try { meta = JSON.parse(td.decode(pt.subarray(4, 4 + metaLen))); } catch { fail('not a reply'); }
  const parts = count ? meta?.r : [meta];
  if (!Array.isArray(parts) || (count && parts.length !== count)) fail('not a reply');
  const out = [];
  let at = 4 + metaLen;
  for (const m of parts) {
    if (!m || !Number.isInteger(m.s) || !Number.isInteger(m.l) || m.l < 0 || at + m.l > pt.length) fail('not a reply');
    let body = pt.subarray(at, at + m.l);
    at += m.l;
    if (m.z) { if (!inflate) fail('not a reply'); body = await gunzip(body, inflate); }
    out.push({ status: m.s, headers: m.h && typeof m.h === 'object' ? m.h : {}, body });
  }
  return count ? out : out[0];
}

// The gateway's side. `seen(id, until)` answers whether a request is new and remembers it; a request is refused when
// its time is more than `window` seconds from `now`. Throws SealedError for anything that is not a fresh, whole request
// for this gateway, and says no more than that. → { requests: [{ method, path, body }], batch, reply(status, headers, body, { gzip }),
// replyMany([{ status, headers, body, gzip }]) }: a request alone is answered by reply, a list by replyMany, one answer for each.
export async function openRequest(keys, bytes, { now = () => Math.floor(Date.now() / 1000), window = CLOCK_WINDOW, seen = () => true } = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.length < REQUEST_OVERHEAD + REQUEST_SIZES[0] || bytes.length > MAX_REQUEST || bytes[0] !== VERSION) fail('not a request');
  if (!same(bytes.subarray(1, 5), keys.kid)) fail('not a request');
  const E = bytes.subarray(5, 38), nonce = bytes.subarray(38, 54), sealed = bytes.subarray(54);
  if (!REQUEST_SIZES.includes(sealed.length - 16)) fail('not a request');
  const s = pointOf(E, 'not a request').multiply(keys.g).toRawBytes(true);
  const pt = await decrypt(keyOf(1, s, E, nonce), ivOf(2, s, E, nonce), bytes.subarray(0, 54), sealed);
  if (!pt) fail('not a request');
  const n = rd32(pt, 0);
  if (4 + n > pt.length) fail('not a request');
  let req;
  try { req = JSON.parse(td.decode(pt.subarray(4, 4 + n))); } catch { fail('not a request'); }
  if (!req || !Number.isFinite(req.t)) fail('not a request');
  const batch = Array.isArray(req.r);
  const list = batch ? req.r : [req];
  if (batch && (!list.length || list.length > MAX_BATCH)) fail('not a request');
  for (const x of list) if (!x || typeof x.m !== 'string' || typeof x.p !== 'string') fail('not a request');
  const t = now();
  if (Math.abs(t - req.t) > window) fail('the request is off the clock');
  if (!seen(bytesToHex(concatBytes(E, nonce)), t + 2 * window)) fail('the request was seen');
  const requests = list.map((x) => ({ method: x.m, path: x.p, body: x.b ?? null }));
  const seal = async (parts, many) => {
    const rn = random(16);
    const metas = parts.map((x) => ({ s: x.status, h: x.headers, z: x.gzip ? 1 : 0, l: x.body.length }));
    const meta = te.encode(JSON.stringify(many ? { r: metas } : metas[0]));
    const size = sized(4 + meta.length + parts.reduce((a, x) => a + x.body.length, 0), REPLY_SIZES, REPLY_STEP);
    if (size > MAX_REPLY) fail('the reply is too large');
    const out = new Uint8Array(size);
    out.set(be32(meta.length));
    out.set(meta, 4);
    let at = 4 + meta.length;
    for (const x of parts) { out.set(x.body, at); at += x.body.length; }
    const head = concatBytes(Uint8Array.of(VERSION), rn);
    return concatBytes(head, await encrypt(keyOf(3, s, E, nonce, rn), ivOf(4, s, E, nonce, rn), head, out));
  };
  return {
    requests, batch, method: requests[0].method, path: requests[0].path, body: requests[0].body,
    reply: (status, headers, body, { gzip = false } = {}) => seal([{ status, headers, body, gzip }], false),
    replyMany: async (parts) => (parts.length === requests.length ? seal(parts, true) : fail('one answer for each request')),
  };
}

const shuffled = (xs) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = random(4).reduce((x, b) => x * 256 + b, 0) % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

// A fetch for the wallet's `fetchImpl` that carries its requests to `keeper` through the forwarders: each envelope is sealed to
// the gateway key `gateway` (33 bytes of hex, pinned by the page) and sent to a forwarder chosen at random, the next one if that
// fails. It answers like fetch, and never falls back to a direct request, which would show the caller's address.
// A burst of reads goes out together. With none in flight, a read leaves as soon as the turn it is asked in is over, with everything
// else asked in that turn (up to `maxBatch`): a page that asks for six things at once has them in one round trip. With one in flight it
// waits for that one to come back, or `batchMs`, whichever is first, and goes with the others waiting, so a poll of a dozen pools costs a
// few envelopes and not a few dozen, while a read that follows another one (a page after a page) waits for nothing. A write
// always goes alone and at once: a /relay can wait minutes for its turn, and must not hold the reads up. `batchMs: 0` sends
// every request alone.
// `fetch.sealed` is true: the wallet then sends without a reservation, which the private route does not carry.
// pathOf(forwarder) is where an envelope is posted: the forwarder's /f/<chainId> unless a caller says otherwise (a relay the registry lists is reached at
// /r/<chainId>/<relayer>, dapp/route-community.js).
export function makeSealedFetch({ keeper, chainId, gateway, forwarders = [], nostr = null, fetchImpl = globalThis.fetch?.bind(globalThis), now, batchMs = 200, maxBatch = 16, pathOf = null }) {
  const base = String(keeper).replace(/\/+$/, '');
  if (!forwarders?.length && !nostr) fail('the private route needs a forwarder');
  pointOf(hexToBytes(String(gateway).replace(/^0x/, '')));
  const cap = Math.max(1, Math.min(maxBatch, MAX_BATCH));
  // The gateway refuses a request more than CLOCK_WINDOW from its own clock. When a forwarder refuses an envelope and its answer's Date is that far from this
  // clock, the difference is kept and every later request is sealed with it.
  const local = () => (now ? now() : Math.floor(Date.now() / 1000));
  let skew = 0;
  const clock = () => local() + skew;
  const offClock = (r) => {
    const d = Date.parse(r.headers?.get?.('date') || '');
    if (!Number.isFinite(d)) return false;
    const off = Math.round(d / 1000) - local();
    if (Math.abs(off - skew) <= CLOCK_WINDOW / 2) return false;
    skew = off;
    return true;
  };

  // One envelope, to a forwarder chosen at random and then to the next if that one fails → the answer to each request.
  async function carry(reqs, signal) {
    let last = new SealedError('the private route did not answer');
    const order = shuffled(forwarders);
    let resealed = false;
    for (let i = 0; i < order.length; i++) {
      const fw = order[i];
      const sealed = await sealRequest(gateway, reqs.length === 1 ? reqs[0] : reqs, { now: clock });
      let r;
      try {
        r = await fetchImpl(pathOf ? pathOf(String(fw).replace(/\/+$/, '')) : `${String(fw).replace(/\/+$/, '')}/f/${chainId}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: sealed.bytes, signal });
      } catch (e) { last = e; continue; }
      if (r.status !== 200) {
        last = new SealedError(`a forwarder answered ${r.status}`);
        // a refusal is tried at the next forwarder and then over Nostr (the gateway ran nothing, so a write is not doubled); one that shows this clock is off
        // is sealed again once at the same forwarder, with the forwarder's time
        if (r.status >= 400 && r.status < 500 && r.status !== 429 && !resealed && offClock(r)) { resealed = true; i--; }
        continue;
      }
      try {
        const out = await sealed.open(new Uint8Array(await r.arrayBuffer()));
        return reqs.length === 1 ? [out] : out;
      } catch (e) { last = e; }
    }
    // Every forwarder failed: the same request, sealed afresh, through public Nostr relays (dapp/route-nostr.js), which see the caller's address and
    // a blob, not what is in it. Still never a direct request.
    if (nostr) {
      try {
        const sealed = await sealRequest(gateway, reqs.length === 1 ? reqs[0] : reqs, { now: clock });
        const out = await sealed.open(await nostr.carry(sealed.bytes, { signal, check: (b) => sealed.open(b) }));
        return reqs.length === 1 ? [out] : out;
      } catch (e) { last = e; }
    }
    throw last;
  }

  const respond = (o) => new Response([101, 204, 205, 304].includes(o.status) ? null : o.body, { status: o.status, headers: o.headers });   // these carry no body
  const aborted = (signal) => signal?.reason ?? new DOMException('This operation was aborted', 'AbortError');
  const settle = (x, value, error) => {
    if (x.settled) return false;
    x.settled = true;
    x.off?.();
    if (error) x.reject(error); else x.resolve(value);
    return true;
  };

  // Sends the requests of `items` in one envelope and settles each. A caller that gives up has stopped waiting already (see below)
  // and its request is not sent if it has not gone yet; the envelope is dropped when every caller in it has given up.
  async function send(items) {
    const live = items.filter((x) => !x.settled);
    if (!live.length) return;
    const ctl = new AbortController();
    let waiting = live.length;
    for (const x of live) x.gone = () => { if (--waiting === 0) ctl.abort(); };
    let outs;
    try { outs = await carry(live.map((x) => x.req), live.length === 1 ? live[0].signal : ctl.signal); } catch (e) { for (const x of live) settle(x, null, e); return; }
    live.forEach((x, i) => {
      const o = outs[i];
      if (live.length > 1 && o.status === 502 && o.headers?.['x-sealed'] === 'alone') {
        // its answer did not fit beside the others: asked again by itself
        if (!x.settled) carry([x.req], x.signal).then(([a]) => settle(x, respond(a)), (e) => settle(x, null, e));
        return;
      }
      settle(x, respond(o));
    });
  }

  let queue = [], timer = null, reading = 0;
  const read = (items) => { reading++; send(items).finally(() => { reading--; if (!reading && queue.length) flush(); }); };
  function flush() {
    clearTimeout(timer);
    timer = null;
    const items = queue;
    queue = [];
    if (items.length) read(items);
  }
  const f = async (url, init = {}) => {
    const u = String(url);
    if (!u.startsWith(base + '/')) fail('the private route carries requests to its own keeper only');
    const method = String(init.method || 'GET').toUpperCase();
    const body = init.body == null ? null : JSON.parse(init.body);
    const req = { method, path: u.slice(base.length), body };
    return new Promise((resolve, reject) => {
      const item = { req, signal: init.signal, resolve, reject, settled: false, gone: null, off: null };
      if (init.signal) {
        const quit = () => { if (settle(item, null, aborted(init.signal))) item.gone?.(); };
        if (init.signal.aborted) { quit(); return; }
        init.signal.addEventListener('abort', quit, { once: true });
        item.off = () => init.signal.removeEventListener('abort', quit);
      }
      // a read goes in a shared envelope; so does a chain read (POST …/rpc), which is a read made with a body; any other POST goes alone
      const readLike = method === 'GET' || /\/evm-pool\/keeper\/rpc$/.test(req.path.split('?')[0]);
      if (!readLike || batchMs <= 0) { send([item]); return; }
      queue.push(item);
      if (queue.length >= cap) flush();
      else if (!timer) timer = setTimeout(flush, reading ? batchMs : 0);
    });
  };
  f.sealed = true;
  return f;
}
