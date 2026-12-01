// The routes that call someone else's service for an anonymous caller (the explorer proxy, the IPFS gateways) and the governance writes (a vote verifies proofs, a
// delegation reads a balance) take the caller's allowance before they do the work, and all callers together have a bucket for the outside services: one loop of
// fresh txids or CIDs is slowed, another client is not, a read already cached costs nothing, and the box token is not metered.
//   node tests/api-proxy-meter.test.mjs
import assert from 'node:assert';
import worker from '../worker/src/index.js';

const TOKEN = 'box-token-box-token-box-token';
let n = 0, upstream = 0;
const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };
globalThis.fetch = async () => { upstream++; return new Response('{"confirmed":false}', { status: 200, headers: { 'content-type': 'application/json' } }); };
const ctx = { waitUntil() {}, passThroughOnException() {} };
const mkEnv = () => { const store = new Map(); return { CONFIDENTIAL_BOX_TOKEN: TOKEN, REGISTRY_KV: { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); }, delete: async (k) => { store.delete(k); }, list: async () => ({ keys: [], list_complete: true }) } }; };
const call = (env, method, path, ip, extra = {}, body) => worker.fetch(new Request(`https://api.test${path}`, { method, headers: { 'content-type': 'application/json', 'CF-Connecting-IP': ip, ...extra }, ...(body ? { body } : {}) }), env, ctx).then((r) => r.status);
const txid = (i) => i.toString(16).padStart(64, '0');

{ // the explorer proxy: a fresh read each time is paid for, after a burst a wallet's scan fits in
  const env = mkEnv(), codes = [];
  for (let i = 0; i < 340; i++) codes.push(await call(env, 'GET', `/chain/tx/${txid(i)}`, '198.51.100.7'));
  const first = codes.indexOf(429);
  ok(first >= 290 && first <= 330 && codes.slice(0, first).every((c) => c !== 429), `explorer proxy: a loop of fresh txids is slowed after its burst (first 429 at ${first + 1})`);
  ok(await call(env, 'GET', `/chain/tx/${txid(9999)}`, '198.51.100.8') !== 429, 'explorer proxy: another client is not slowed');
  ok(await call(env, 'GET', `/chain/tx/${txid(9998)}`, '198.51.100.7', { Authorization: `Bearer ${TOKEN}` }) !== 429, 'explorer proxy: the box token is not metered');
  const before = upstream; const again = await call(env, 'GET', `/chain/tx/${txid(1)}`, '198.51.100.7');
  ok(again !== 429 || upstream === before, 'explorer proxy: a read already held is not charged to a slowed client (cache hit)');
}
{ // all askers together: many clients each under their own allowance still meet one limit for the outside service
  const env = mkEnv(), codes = [];
  for (let i = 0; i < 700; i++) codes.push(await call(env, 'GET', `/chain/tx/${txid(100000 + i)}`, `203.0.113.${i % 250}`));
  const first = codes.indexOf(429);
  ok(first >= 550 && first <= 680, `explorer proxy: a crowd of clients meets the shared limit (first 429 at ${first + 1})`);
}
{ // IPFS: one read, and a batch
  const env = mkEnv(), cid = (i) => `bafy${String(i).padStart(50, 'a')}`;
  const codes = []; for (let i = 0; i < 160; i++) codes.push(await call(env, 'GET', `/ipfs/${cid(i)}`, '198.51.100.9'));
  const first = codes.indexOf(429);
  ok(first >= 100 && first <= 150, `ipfs read: a flood of fresh CIDs is slowed (first 429 at ${first + 1})`);
  ok(await call(env, 'GET', `/ipfs/${cid(1)}`, '198.51.100.10') !== 429, 'ipfs read: another client is not slowed');
  const env2 = mkEnv(), b = []; for (let i = 0; i < 30; i++) b.push(await call(env2, 'POST', '/ipfs/batch', '198.51.100.11', {}, JSON.stringify({ cids: [cid(1)] })));
  const fb = b.indexOf(429);
  ok(fb >= 15 && fb <= 25, `ipfs batch: slowed after its burst (first 429 at ${fb + 1})`);
  ok(await call(env2, 'POST', '/ipfs/batch', '198.51.100.12', {}, JSON.stringify({ cids: [] })) !== 429, 'ipfs batch: another client is not slowed');
}
{ // governance: the writes are metered, a read is not
  const env = mkEnv(), codes = [];
  for (let i = 0; i < 60; i++) codes.push(await call(env, 'POST', '/governance/vote', '198.51.100.13', {}, '{}'));
  const first = codes.indexOf(429);
  ok(first >= 20 && first <= 45, `governance vote: a flood is slowed (first 429 at ${first + 1})`);
  ok(await call(env, 'POST', '/governance/delegate', '198.51.100.13', {}, '{}') === 429, 'governance delegate: shares the writer\'s allowance');
  ok(await call(env, 'POST', '/governance/vote', '198.51.100.14', {}, '{}') !== 429, 'governance vote: another client is not slowed');
  const reads = []; for (let i = 0; i < 60; i++) reads.push(await call(env, 'GET', '/governance/proposals', '198.51.100.13'));
  ok(reads.every((c) => c !== 429), 'governance reads are not metered by this');
}
{ // the crossout relay: an ask reads the chain for a claim the asker names, so askers are metered (the info read is public and is not)
  const env = { ...mkEnv(), CROSSOUT_RELAY_ENABLED: 'true' }, codes = [];
  for (let i = 0; i < 16; i++) codes.push(await call(env, 'POST', '/crossout/relay?network=mainnet', '198.51.100.31', {}, '{}'));
  const first = codes.indexOf(429);
  ok(first === 10 && codes.slice(0, 10).every((c) => c === 400), `crossout relay: ten asks are read, then it is slowed (first 429 at ${first + 1})`);
  ok(await call(env, 'POST', '/crossout/relay?network=mainnet', '198.51.100.32', {}, '{}') === 400, 'crossout relay: another client is not slowed');
  ok(await call(env, 'POST', '/crossout/relay?network=mainnet', '198.51.100.31', { Authorization: `Bearer ${TOKEN}` }, '{}') === 400, 'crossout relay: the service\'s own token is not metered');
  ok(await call(env, 'GET', '/crossout/relay/info?network=mainnet', '198.51.100.31') === 200, 'crossout relay: the public info read is not metered');
}
{ // the watchtower registration: every attempt is counted, before any signature or explorer read
  const env = { ...mkEnv(), WATCHTOWER_REGISTER_ENABLED: 'true' }, codes = [];
  for (let i = 0; i < 36; i++) codes.push(await call(env, 'POST', '/watchtower/bids?network=mainnet', '198.51.100.41', {}, '{}'));
  const first = codes.indexOf(429);
  ok(first === 30 && codes.slice(0, 30).every((c) => c === 400), `watchtower register: thirty attempts (the page's own pre-check among them), then it is slowed (first 429 at ${first + 1})`);
  ok(await call(env, 'POST', '/watchtower/bids?network=mainnet', '198.51.100.42', {}, '{}') === 400, 'watchtower register: another client is not slowed');
  ok(await call(env, 'POST', '/watchtower/bids?network=mainnet', '198.51.100.41', { Authorization: `Bearer ${TOKEN}` }, '{}') === 400, 'watchtower register: the service\'s own token is not metered');
}
{ // the watchtower registration's expiry: as long as the page offers (30 days) is taken, far beyond it is not
  const env = { ...mkEnv(), WATCHTOWER_REGISTER_ENABLED: 'true' };
  const now = Math.floor(Date.now() / 1000), body = (expiry) => JSON.stringify({ asset_id: 'ab'.repeat(32), bid_id: 'cd'.repeat(16), owner_pubkey: '02' + 'ee'.repeat(32), bid_pubkey: '03' + 'ff'.repeat(32), enc_bid_privkey: '11'.repeat(32), bid_price_sats: 100000, bid_amount_base: '1000', decimals: 8, expiry, funding_outpoint: { txid: '22'.repeat(32), vout: 0 }, auth_sig: '00'.repeat(64) });
  const reply = async (expiry) => { const r = await worker.fetch(new Request('https://api.test/watchtower/bids?network=mainnet', { method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '198.51.100.51' }, body: body(expiry) }), env, ctx); return { status: r.status, error: (await r.json()).error }; };
  const far = await reply(now + 100 * 86400);
  ok(far.status === 400 && /within 40 days/.test(far.error), `watchtower register: an expiry 100 days out is refused (${far.error})`);
  const ok30 = await reply(now + 30 * 86400);
  ok(!/within 40 days/.test(ok30.error || '') && ok30.status === 403, `watchtower register: a 30-day expiry gets past that check, to the signature (${ok30.status} ${ok30.error})`);
  const edge = await reply(now + 40 * 86400 - 5);
  ok(edge.status === 403, 'watchtower register: just under 40 days is taken');
}
console.log(`${n} ok`);
process.exit(0);
