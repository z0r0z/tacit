// Keeps the API up under a flood of polling. One Node process answers everything, so a crowd of provers (or anything pretending to be one) that asks for
// the same board over and over can fill the event loop until the platform's five-second health check times out and the instance is restarted; the
// clients then retry at once, and the next instance meets the same crowd. Two things stop that here, ahead of the worker:
//
//   1. A short cache with one fetch in flight per route (`micro`): a hundred asks for /prover/board in a second are one read. Only the public, read-only
//      summaries in MICRO are kept, for MICRO_MS (3 s) each, by method, address and Origin (the CORS headers follow the asker).
//   2. Load shedding (`admit`): while the event loop is late (its p99 delay over the last two seconds above SHED_LAG_MS, 400) or too many polls are
//      already running, the polling routes in SHED are answered 503 with a Retry-After (jittered, 10 to 40 s) instead of joining the queue. A route that
//      carries a result, a payment or a wallet's own request is never in SHED. The health check and a CORS preflight are never shed.
//
// API_GUARD=off turns both off; SHED_LAG_MS, SHED_MAX_POLLS and MICRO_MS tune them. No dependencies on the worker.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createHash } from 'node:crypto';

// the public read-only summaries that are safe to share between askers
export const MICRO = new Set(['/prover/board', '/prover/blocks', '/prover/salt', '/prover/pool']);
// the polls of the prover fleet and the pages that watch it: dropping one costs the asker a retry and nothing else
const SHED_GET = new Set(['/prover/board', '/prover/blocks', '/prover/salt', '/prover/pool']);
const SHED_POST = new Set(['/prover/pool/lease', '/prover/community/claim', '/prover/community/beat', '/prover/salt/share']);

const pathOf = (url) => { const i = String(url).indexOf('?'); return i < 0 ? String(url) : String(url).slice(0, i); };
export const isShed = (method, url) => { const p = pathOf(url); return method === 'GET' ? SHED_GET.has(p) : method === 'POST' ? SHED_POST.has(p) : false; };
export const isMicro = (method, url) => method === 'GET' && MICRO.has(pathOf(url));

export function makeGuard({ env = {}, now = () => Date.now(), lag = null, random = Math.random } = {}) {
  const off = String(env.API_GUARD || '').toLowerCase() === 'off';
  const num = (k, d) => { const v = Number(env[k]); return Number.isFinite(v) && v >= 0 ? v : d; };
  const lagOn = num('SHED_LAG_MS', 400), lagOff = Math.min(lagOn, num('SHED_LAG_OFF_MS', 150)), maxPolls = num('SHED_MAX_POLLS', 64), microMs = num('MICRO_MS', 3000);
  // the event loop's lateness: a histogram read and reset every two seconds (a test passes its own reading)
  let p99 = 0, timer = null, h = null;
  if (!lag && !off) {
    h = monitorEventLoopDelay({ resolution: 20 }); h.enable();
    timer = setInterval(() => { p99 = h.percentile(99) / 1e6; h.reset(); }, 2000); timer.unref?.();
  }
  const lateMs = () => (lag ? lag() : p99);
  let shedding = false, polls = 0, shedCount = 0;
  const state = { get shedding() { return shedding; }, get lagMs() { return Math.round(lateMs()); }, get polls() { return polls; }, get shed() { return shedCount; } };

  // null: go on; else { status, retryAfter } to answer with. `done()` must be called when a sheddable request ends.
  // A page watching the board is not turned away for the fleet's polling: a read that is kept, or already in flight, costs nothing, and while overloaded one read per address is still let
  // through (up to `leaders` of them at once) so the answer is made and then shared. Only a read that is not shared, or a poll that is not a read (the fleet's own POSTs), is shed.
  const leaders = num('SHED_MICRO_LEADERS', 8);
  const shared = (key) => { const hit = kept.get(key); return (hit && hit.until > now()) || flying.has(key) || flying.size < leaders; };
  function admit(method, url, key = null) {
    if (off || !isShed(method, url)) return { ok: true, done() {} };
    if (key && isMicro(method, url) && shared(key)) return { ok: true, done() {} };
    const l = lateMs();
    if (shedding ? l < lagOff : l > lagOn) shedding = !shedding;
    if (shedding || polls >= maxPolls) { shedCount++; return { ok: false, status: 503, retryAfter: 10 + Math.floor(random() * 30) }; }
    polls++;
    let ended = false;
    return { ok: true, done() { if (!ended) { ended = true; polls--; } } };
  }

  // one read in flight per key, kept for `microMs`; a failed or non-200 read is shared while in flight and then forgotten
  const kept = new Map(), flying = new Map();
  async function micro(key, read) {
    if (off || microMs <= 0) return read();
    const t = now(), hit = kept.get(key);
    if (hit && hit.until > t) return hit.snap;
    if (flying.has(key)) return flying.get(key);
    const p = (async () => {
      try {
        const snap = await read();
        if (snap && snap.status === 200 && snap.body.byteLength <= 1_000_000) kept.set(key, { snap, until: now() + microMs });
        return snap;
      } finally { flying.delete(key); }
    })();
    flying.set(key, p);
    // a bounded table: askers choose the address and the origin, so the keys are theirs
    if (kept.size > 256) { const t2 = now(); for (const [k, v] of kept) if (v.until <= t2 || kept.size > 256) kept.delete(k); }
    return p;
  }
  return { admit, micro, state, stop() { if (timer) clearInterval(timer); if (h) h.disable(); } };
}

// a Response as bytes, to be given to every asker of one read
export async function snapshot(resp) {
  return { status: resp.status, headers: [...resp.headers.entries()], body: new Uint8Array(await resp.arrayBuffer()) };
}
export const replay = (s) => new Response(s.body, { status: s.status, headers: s.headers });

// A kept summary for one asker, with a validator: a weak ETag of its bytes, made once per kept read. A browser that has the answer and asks again with If-None-Match is told 304 with no body
// (the headers a cache needs, and the CORS ones, stay), so a page that polls the same summary every few seconds is sent the bytes only when they changed.
const etagOf = (s) => s.etag || (s.etag = `W/"${createHash('sha1').update(s.body).digest('base64url').slice(0, 16)}"`);
const BODY_HEADERS = /^(content-length|content-encoding|content-type|transfer-encoding|etag)$/i;
export function replayConditional(s, ifNoneMatch) {
  const tag = etagOf(s);
  const asked = String(ifNoneMatch || '').split(',').map((x) => x.trim().replace(/^W\//, ''));
  if (s.status === 200 && ifNoneMatch && (asked.includes('*') || asked.includes(tag.replace(/^W\//, '')))) {
    return new Response(null, { status: 304, headers: [...s.headers.filter(([k]) => !BODY_HEADERS.test(k)), ['etag', tag]] });
  }
  return new Response(s.body, { status: s.status, headers: s.status === 200 ? [...s.headers.filter(([k]) => k.toLowerCase() !== 'etag'), ['etag', tag]] : s.headers });
}
