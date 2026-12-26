// ============================================================================
// Project Zombi supporter signals (tacit.finance/zombi/)
// ----------------------------------------------------------------------------
// A wallet signs a fixed statement of support; the worker checks the signature
// and keeps one record per chain + address: { chain, address, handle, at }.
// Nothing else is stored about the signer.
//
// Ethereum signs with EIP-191 personal_sign, recovered the same way as the
// governance module's public path (worker/src/governance.js). Governance has no
// Bitcoin message-signature verifier (its Bitcoin path is a BIP-340 threshold
// attestation), so chain "btc" is refused for now.
//
// KV (REGISTRY_KV):
//   zombi:s:<chain>:<address>          the record (Ethereum address lowercased in the key, checksummed in the value)
//   zombi:t:<inverted ms>:<chain>:<address>  newest-first index, value '1'; an entry whose time no longer
//                                       matches its record is stale (the record was re-signed) and is skipped
//   zombi:count                        number of records, kept for a KV without count()
// UPLOAD_KV: zombi:rl:<day>:<ip bucket>  per-IP daily POST count (keyed hash, expires), as governance's pin cap
// ============================================================================

import { ipBucket } from './ip-bucket.js';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import { reserve, credit } from './kv-counter.js';

const enc = (s) => new TextEncoder().encode(s);

export const ZOMBI_ORIGINS = ['https://tacit.finance', 'https://www.tacit.finance', 'https://tacit-ioq0.onrender.com'];
export const ZOMBI_ISSUED_SKEW_MS = 15 * 60 * 1000;

// The statement, byte for byte what the page asks the wallet to sign.
export function zombiStatement(address, issued) {
  return 'Tacit Zombi Chain: statement of support\n\n'
    + 'I support Project Zombi: a united recovery and migration path for Bitcoin and Ethereum, with post-quantum signatures, '
    + 'recovery for owners who prepared or can prove their seed, and, if keys break, locking exposed coins and accounts until their owners can prove them.\n\n'
    + `Address: ${address}\nIssued: ${issued}\nDomain: tacit.finance/zombi`;
}
// The same statement without an Issued line, the one the Zombi NFT contract checks: one signature does the roll call and the
// mint. The address is lowercase hex. It has no time, so it can be sent again, which only rewrites the same one record.
export function zombiMintStatement(address) {
  return 'Tacit Zombi Chain: statement of support\n\n'
    + 'I support Project Zombi: a united recovery and migration path for Bitcoin and Ethereum, with post-quantum signatures, '
    + 'recovery for owners who prepared or can prove their seed, and, if keys break, locking exposed coins and accounts until their owners can prove them.\n\n'
    + `Address: ${address}\nDomain: tacit.finance/zombi`;
}

const ISSUED_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const ETH_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
const INV_BASE = 9_999_999_999_999;   // ms timestamps up to the year 2286 fit in 13 digits

export function buildZombiSupport(deps) {
  const { jsonResponse, safeInt, secp, keccak256 } = deps;

  const sKey = (chain, a) => `zombi:s:${chain}:${a}`;
  const S_PREFIX = 'zombi:s:';
  const T_PREFIX = 'zombi:t:';
  const tKey = (rec) => `${T_PREFIX}${String(INV_BASE - Date.parse(rec.at)).padStart(13, '0')}:${rec.chain}:${rec.chain === 'eth' ? rec.address.toLowerCase() : rec.address}`;
  const COUNT_KEY = 'zombi:count';

  // CORS as governance does it (corsHeaders in index.js): a known origin is echoed, any other gets the first.
  function cors(req) {
    const o = req.headers.get('Origin') || '';
    return {
      'Access-Control-Allow-Origin': ZOMBI_ORIGINS.includes(o) ? o : ZOMBI_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Expose-Headers': 'Retry-After',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    };
  }

  function eip191Hash(msg) {
    const m = enc(msg);
    return keccak256(concatBytes(enc(`\x19Ethereum Signed Message:\n${m.length}`), m));
  }
  // Same recovery as governance.js recoverEthAddr.
  function recoverEthAddr(msg, sigHex) {
    const sig = sigHex.replace(/^0x/, '').toLowerCase();
    if (!/^[0-9a-f]{130}$/.test(sig)) throw new Error('signature must be 65 bytes of hex');
    const r = sig.slice(0, 64), s = sig.slice(64, 128);
    let v = parseInt(sig.slice(128, 130), 16);
    if (v >= 27) v -= 27;
    if (v !== 0 && v !== 1) throw new Error('bad recovery id');
    const pub = secp.Signature.fromCompact(r + s).addRecoveryBit(v).recoverPublicKey(eip191Hash(msg));
    return '0x' + bytesToHex(keccak256(pub.toRawBytes(false).slice(1)).slice(12));
  }
  // EIP-55
  function checksum(addr) {
    const a = addr.toLowerCase().replace(/^0x/, '');
    const h = bytesToHex(keccak256(enc(a)));
    let out = '0x';
    for (let i = 0; i < 40; i++) out += parseInt(h[i], 16) >= 8 ? a[i].toUpperCase() : a[i];
    return out;
  }

  async function count(env) {
    const kv = env.REGISTRY_KV;
    if (typeof kv.count === 'function') { try { return await kv.count({ prefix: S_PREFIX }); } catch {} }
    return safeInt(await kv.get(COUNT_KEY), 0, { min: 0 });
  }

  const view = (r) => ({ chain: r.chain, address: r.address, handle: r.handle ?? null, at: r.at });

  async function postSupport(req, env, c) {
    // per-IP daily cap, the shape of governance's proposal cap
    const ip = req.headers.get('CF-Connecting-IP') || 'anon';
    const day = new Date().toISOString().slice(0, 10);
    const rlKey = `zombi:rl:${day}:${ipBucket(env, ip)}`;
    const dailyLimit = safeInt(env.ZOMBI_DAILY_LIMIT, 30, { min: 0 });
    // and one cap for everyone, so throwaway keys behind many connections cannot grow the list without end. It counts the signatures that VERIFY (below), so
    // junk from a few connections cannot use up the day's places; here it is only looked at, so a full roll call turns a request away before any work.
    const allKey = `zombi:rl:${day}:all`;
    const globalLimit = safeInt(env.ZOMBI_GLOBAL_DAILY_LIMIT, 5000, { min: 0 });
    const full = { error: 'the roll call is full for today, try again tomorrow' };
    // the connection's own count is taken here, as one step with the look at the day's (kv-counter.js): a burst from one connection cannot all read the same count
    const slot = await reserve(env.UPLOAD_KV, [{ key: rlKey, limit: dailyLimit, reason: 'ip' }, { key: allKey, limit: globalLimit, reason: 'all' }], { peek: true });
    if (!slot.ok) return slot.reason === 'all' ? jsonResponse(full, 429, { ...c, 'Retry-After': '3600' }) : jsonResponse({ error: 'too many signatures from this connection today, try again tomorrow' }, 429, { ...c, 'Retry-After': '3600' });
    const mine = await reserve(env.UPLOAD_KV, [{ key: rlKey, limit: dailyLimit, reason: 'ip' }]);
    if (!mine.ok) return jsonResponse({ error: 'too many signatures from this connection today, try again tomorrow' }, 429, { ...c, 'Retry-After': '3600' });

    let body;
    try { body = await req.json(); } catch { return jsonResponse({ error: 'expected a JSON body' }, 400, c); }
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'expected a JSON body' }, 400, c);
    const chain = body.chain;
    if (chain === 'btc') return jsonResponse({ error: 'Bitcoin signatures are not accepted yet, sign with an Ethereum wallet' }, 400, c);
    if (chain !== 'eth') return jsonResponse({ error: 'chain must be "eth" or "btc"' }, 400, c);
    const address = typeof body.address === 'string' ? body.address : '';
    if (!ETH_ADDR_RE.test(address)) return jsonResponse({ error: 'address must be an Ethereum address' }, 400, c);
    const message = typeof body.message === 'string' ? body.message : '';
    const signature = typeof body.signature === 'string' ? body.signature : '';

    let handle = null;
    if (body.handle !== undefined && body.handle !== null && body.handle !== '') {
      const h = typeof body.handle === 'string' ? body.handle.replace(/^@/, '') : '';
      if (!HANDLE_RE.test(h)) return jsonResponse({ error: 'handle must be an X handle: 1 to 15 letters, digits or underscores' }, 400, c);
      handle = h;
    }

    const mint = message.match(/\nAddress: ([^\n]*)\nDomain: tacit\.finance\/zombi$/);
    if (mint) {
      // the mint form: byte for byte, with the address in lowercase
      if (mint[1].toLowerCase() !== address.toLowerCase()) return jsonResponse({ error: 'the address in the message is not the address given' }, 400, c);
      if (message !== zombiMintStatement(address.toLowerCase())) return jsonResponse({ error: 'the message is not the statement of support (the address must be lowercase)' }, 400, c);
    } else {
      const m = message.match(/\nAddress: ([^\n]*)\nIssued: ([^\n]*)\nDomain: tacit\.finance\/zombi$/);
      if (!m) return jsonResponse({ error: 'the message is not the statement of support' }, 400, c);
      const [, msgAddr, issued] = m;
      if (msgAddr.toLowerCase() !== address.toLowerCase()) return jsonResponse({ error: 'the address in the message is not the address given' }, 400, c);
      if (message !== zombiStatement(msgAddr, issued)) return jsonResponse({ error: 'the message is not the statement of support' }, 400, c);
      const issuedMs = ISSUED_RE.test(issued) ? Date.parse(issued) : NaN;
      if (!Number.isFinite(issuedMs)) return jsonResponse({ error: 'the Issued time must be an ISO-8601 UTC time' }, 400, c);
      if (Math.abs(Date.now() - issuedMs) > ZOMBI_ISSUED_SKEW_MS) return jsonResponse({ error: 'the Issued time is more than 15 minutes from now, sign again' }, 400, c);
    }

    let signer;
    try { signer = recoverEthAddr(message, signature); }
    catch (e) { return jsonResponse({ error: 'the signature could not be read: ' + (e.message || 'unknown') }, 400, c); }
    if (signer !== address.toLowerCase()) return jsonResponse({ error: 'the signature is not from this address' }, 400, c);
    // a signature that verifies takes one of the day's places, as one step with the check that there is one
    const place = await reserve(env.UPLOAD_KV, [{ key: allKey, limit: globalLimit, reason: 'all' }]);
    if (!place.ok) return jsonResponse(full, 429, { ...c, 'Retry-After': '3600' });

    const kv = env.REGISTRY_KV;
    const key = sKey('eth', signer);
    const old = await kv.get(key, 'json');
    // The mint form carries no time, and its signature is public once the wallet mints (it is the mint's calldata), so anyone can
    // replay it. It may add a supporter once; it never rewrites one (a new handle or a fresh place at the top needs the timed form).
    const sigId = bytesToHex(keccak256(enc(signature.replace(/^0x/, '').toLowerCase())));
    // each timed statement is taken once
    const seenKey = `zombi:seen:${sigId}`;
    if (old && (mint || await kv.get(seenKey))) return jsonResponse({ ok: true, supporter: view(old), count: await count(env) }, 200, c);
    const rec = { chain: 'eth', address: checksum(signer), handle, at: new Date().toISOString() };
    await kv.put(seenKey, '1', { expirationTtl: 24 * 3600 });
    await kv.put(key, JSON.stringify(rec));
    await kv.put(tKey(rec), '1', { metadata: view(rec) });
    firstPage = null;
    if (old) { const ok = tKey(old); if (ok !== tKey(rec)) await kv.delete(ok); }
    else await credit(kv, COUNT_KEY, 0);
    return jsonResponse({ ok: true, supporter: view(rec), count: await count(env) }, 200, c);
  }

  let firstPage = null; // { at, limit, body } for ten seconds: the page polls the first page, and every visitor asks for it
  async function listSupporters(env, url, c) {
    const rawLimit = url.searchParams.get('limit');
    const limit = rawLimit === null ? 100 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) return jsonResponse({ error: 'limit must be 1 to 200' }, 400, c);
    const kv = env.REGISTRY_KV;
    let cursor = url.searchParams.get('cursor') || undefined;
    if (!cursor && firstPage && firstPage.kv === kv && firstPage.limit === limit && Date.now() - firstPage.at < 10_000) return jsonResponse(firstPage.body, 200, { ...c, 'Cache-Control': 'no-store' });
    const supporters = [];
    // stale index entries are skipped, so a page may need more than one list call
    for (let guard = 0; guard < 5 && supporters.length < limit; guard++) {
      const page = await kv.list({ prefix: T_PREFIX, limit: limit - supporters.length, cursor });
      for (let i = 0; i < page.keys.length; i += 8) {
        const batch = page.keys.slice(i, i + 8).map(async (k) => {
          const [, , inv, chain, a] = k.name.split(':');
          // the index entry carries the row (written with it); older entries without it are read from the record
          const r = k.metadata && k.metadata.address && k.metadata.at ? k.metadata : await kv.get(sKey(chain, a), 'json');
          return r && String(INV_BASE - Date.parse(r.at)).padStart(13, '0') === inv ? r : null;
        });
        for (const r of await Promise.all(batch)) if (r) supporters.push(view(r));
      }
      cursor = page.list_complete ? null : page.cursor;
      if (!cursor) break;
    }
    const body = { count: await count(env), supporters, cursor: cursor || null };
    if (!url.searchParams.get('cursor')) firstPage = { kv, at: Date.now(), limit, body };
    return jsonResponse(body, 200, { ...c, 'Cache-Control': 'no-store' });
  }

  async function getSupporter(env, addr, c) {
    if (!ETH_ADDR_RE.test(addr)) return jsonResponse({ error: 'not an address' }, 400, c);
    const r = await env.REGISTRY_KV.get(sKey('eth', addr.toLowerCase()), 'json');
    if (!r) return jsonResponse({ error: 'not a supporter' }, 404, c);
    return jsonResponse(view(r), 200, c);
  }

  // → a Response for a /zombi/ path, or null when the path is not one of these
  async function handle(req, env, url) {
    const c = cors(req);
    const path = url.pathname;
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: c });
    if (path === '/zombi/support' && req.method === 'POST') return postSupport(req, env, c);
    if (path === '/zombi/supporters' && req.method === 'GET') return listSupporters(env, url, c);
    const m = path.match(/^\/zombi\/supporters\/([^/]+)$/);
    if (m && req.method === 'GET') {
      let addr; try { addr = decodeURIComponent(m[1]); } catch { addr = ''; }
      return getSupporter(env, addr, c);
    }
    return null;
  }

  return { handle, recoverEthAddr, checksum };
}
