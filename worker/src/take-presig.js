// The pre-signed takes of ETH-for-Bitcoin swaps (dapp/take-presig.js), kept where a watcher can read them whatever the swap's provider does.
//
// A user who sells ETH for Bitcoin signs the take of the provider's Bitcoin lock ahead, except for the one number only the provider's claim on the pool reveals
// (t), and posts that here. Posting is open; reading is for the watcher (worker-relay/src/take-watcher.js) when TAKE_PRESIG_READ_KEY is set. The watcher reads these, follows the pool for
// the claim, and finishes the take to the USER's own address (the signature commits that output; nobody can change it). The API is a mailbox for them and cannot
// change what is valid: every record is checked against the key that made it (the pre-signature must verify for exactly the take it names), and the watcher checks
// again before it broadcasts anything.
//
//   POST /take-presig               { presig }        verified, then kept until it expires; { ok: true } (the page says its BTC is watched only on this)
//   GET  /take-presig?lock=txid:vout                  the pre-signatures for that Bitcoin lock output
//   GET  /take-presig[?cursor=...]                    the unexpired ones, a page at a time in key order; `cursor` in the answer is the next page (null at the end)
//
// A pre-signature names a lock output, and nothing here can say whether the chain has that output with that script: the watcher checks that before it acts.
// Posts are open, rate limited per client, size capped, and at most MAX_PER_LOCK for one lock output and script. Off with TAKE_PRESIG_ENABLED=false (reads stay).
// Reads need the `x-take-presig-key` header to equal TAKE_PRESIG_READ_KEY when it is set: a record ties a user's Bitcoin key and address to their pool lock, so
// only the watcher reads them. Unset, reads are open as before.
import { verifyPresig } from '../../dapp/take-presig.js';

const MAX_BODY = 4096, MAX_PER_LOCK = 4, LIST_CAP = 500, HOURLY = 20, MAX_TTL = 9 * 86400;
export const takePresigEnabled = (env) => String(env?.TAKE_PRESIG_ENABLED ?? 'true') !== 'false';
// The same length and every character compared, so the time taken says nothing about how much of a key was right.
const sameKey = (a, b) => { a = String(a); b = String(b); let d = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0); return d === 0; };
export const takePresigReadOk = (req, env) => { const k = String(env?.TAKE_PRESIG_READ_KEY ?? ''); return !k || sameKey(req?.headers?.get?.('x-take-presig-key') ?? '', k); };
// A key is the lock output AND the output script its terms make (the Taproot key the pre-signature is for), so a pre-signature made up by someone else for an output
// that is not theirs fills a slot of its own and never the real user's.
const lockPrefix = (network, txid, vout, spk) => `takepresig:${network}:${txid}:${vout}:${spk}:`;

// deps: { jsonResponse(body, status, cors), ipBucket(env, ip), now? }
export function makeTakePresigs({ jsonResponse, ipBucket, now = () => Math.floor(Date.now() / 1000) }) {
  async function post(req, env, network, cors) {
    if (!takePresigEnabled(env)) return jsonResponse({ error: 'pre-signed takes are not currently accepted' }, 410, cors);
    const text = await req.text();
    if (text.length > MAX_BODY) return jsonResponse({ error: 'the body is too large' }, 413, cors);
    let body;
    try { body = JSON.parse(text); } catch { return jsonResponse({ error: 'invalid JSON body' }, 400, cors); }
    const p = body && body.presig, t = now();
    // (the shape and the key's own signature first, before anything is counted or stored: garbage costs one verification and nothing else)
    const v = verifyPresig(p, { nowSecs: t });
    if (!v.ok) return jsonResponse({ error: v.reasons[0] || 'the pre-signature does not verify' }, 400, cors);
    const ip = req.headers.get('CF-Connecting-IP') || 'anon';
    // The client's posts of this hour, one key each (a count kept in one key is read by requests that arrive together before any of them writes it)
    const rl = `takepresig:rl:${new Date().toISOString().slice(0, 13)}:${ipBucket(env, ip)}:`;
    const usedNow = async () => ((await env.UPLOAD_KV.list({ prefix: rl, limit: HOURLY + 1 })).keys || []).length;
    const limited = () => jsonResponse({ error: 'too many pre-signatures from this client this hour' }, 429, { ...cors, 'Retry-After': '3600' });
    if (await usedNow() >= HOURLY) return limited();
    const prefix = lockPrefix(network, p.lock.txid, p.lock.vout, v.spk.slice(4)), key = prefix + p.R;
    if (await env.REGISTRY_KV.get(key)) return jsonResponse({ ok: true, known: true }, 200, cors);   // (the same one again: kept, and said so)
    const have = await env.REGISTRY_KV.list({ prefix });
    if ((have.keys || []).length >= MAX_PER_LOCK) return jsonResponse({ error: 'this lock output already has its pre-signatures' }, 409, cors);
    const mine = rl + crypto.randomUUID();
    await env.UPLOAD_KV.put(mine, '1', { expirationTtl: 3700 });
    if (await usedNow() > HOURLY) { await env.UPLOAD_KV.delete(mine); return limited(); }   // (of requests that arrive together, no more than the limit are kept)
    const rec = { presig: p, at: t };
    await env.REGISTRY_KV.put(key, JSON.stringify(rec), { expirationTtl: Math.min(MAX_TTL, Math.max(60, p.expiresAt - t + 86400)) });
    return jsonResponse({ ok: true }, 200, cors);
  }

  async function list(url, env, network, cors, req = null) {
    if (!takePresigReadOk(req, env)) return jsonResponse({ error: 'reading pre-signed takes needs the watcher\'s key' }, 401, { ...cors, 'Cache-Control': 'no-store' });
    const lock = String(url.searchParams.get('lock') ?? '').toLowerCase();
    let prefix = `takepresig:${network}:`;
    if (lock) {
      const m = lock.match(/^([0-9a-f]{64}):(\d{1,6})$/);
      if (!m) return jsonResponse({ error: 'lock must be txid:vout' }, 400, cors);
      prefix = `takepresig:${network}:${m[1]}:${Number(m[2])}:`;
    }
    // One page at a time, in key order, with the cursor of the next: a reader that wants all of them follows it to the end.
    const cur = String(url.searchParams.get('cursor') ?? '');
    if (cur.length > 512) return jsonResponse({ error: 'cursor is too long' }, 400, cors);
    const t = now(), out = [];
    const page = await env.REGISTRY_KV.list({ prefix, limit: LIST_CAP, cursor: cur || undefined });
    for (const k of page.keys || []) {
      if (!/^takepresig:[a-z0-9]+:[0-9a-f]{64}:\d+:[0-9a-f]{64}:[0-9a-f]{64}$/.test(k.name)) continue;   // (not the rate-limit counters)
      const v = await env.REGISTRY_KV.get(k.name, 'json');
      if (v && v.presig && Number(v.presig.expiresAt) > t) out.push(v);
    }
    const next = page.list_complete === false && page.cursor ? page.cursor : null;
    out.sort((a, b) => (a.at || 0) - (b.at || 0));
    return jsonResponse({ count: out.length, presigs: out.map((r) => r.presig), cursor: next }, 200, { ...cors, 'Cache-Control': 'no-store' });
  }
  return { post, list };
}
