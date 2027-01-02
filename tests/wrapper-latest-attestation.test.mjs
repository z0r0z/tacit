// GET /wrappers/{asset_id} answers `latest_attestation`: the newest attestation its issuer posted for the asset.
// The attestations are kept one key each, wattest:<network>:<asset>:<issuer>:<as_of_height, 10 digits>, and never expire; the KV list is in key order, oldest first, at most 1000 keys a call.
// The newest is the LAST key of the issuer's keys, so a read that stops at the first page of the asset's keys answers with an old attestation once there are many, or none at all.
//   node tests/wrapper-latest-attestation.test.mjs
import assert from 'node:assert';
import worker from '../worker/src/index.js';

let n = 0;
const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };
const ctx = { waitUntil() {}, passThroughOnException() {} };

const KV_PAGE = 1000;
const store = new Map();
let lists = 0;
const kv = {
  get: async (k, type) => { const v = store.get(k); return v == null ? null : (type === 'json' ? JSON.parse(v) : v); },
  put: async (k, v) => { store.set(k, v); },
  delete: async (k) => { store.delete(k); },
  list: async ({ prefix = '', limit = KV_PAGE, cursor } = {}) => {
    lists++;
    const all = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
    const from = cursor ? Number(cursor) : 0;
    const take = Math.min(Math.max(limit, 1), KV_PAGE);
    const page = all.slice(from, from + take);
    const done = from + take >= all.length;
    return { keys: page.map((name) => ({ name })), list_complete: done, cursor: done ? undefined : String(from + take) };
  },
};
const env = { REGISTRY_KV: kv };
const call = (path, ip = '198.51.100.7') => worker.fetch(new Request(`https://api.test${path}`, { headers: { 'CF-Connecting-IP': ip } }), env, ctx);

const AID = 'ab'.repeat(32);
const ISSUER = '03' + 'c1'.repeat(32);            // the issuer the wrapper's metadata names
const OTHER = '02' + '00'.repeat(32);             // another key: its keys come BEFORE the issuer's in the list
const attKey = (issuer, h) => `wattest:mainnet:${AID}:${issuer}:${String(h).padStart(10, '0')}`;
const att = (issuer, h) => JSON.stringify({ asset_id: AID, issuer_pubkey: issuer, as_of_height: h, reserves: '1', supply: '1', timestamp: 1_700_000_000 + h });
store.set(`wmeta:mainnet:${AID}`, JSON.stringify({
  asset_id: AID, ticker: 'WRAP', network: 'mainnet',
  tacit_wrapper: { attestation: { issuer_pubkey: ISSUER, schedule_blocks: 144 }, custody: { kind: 'x', reserve_address: 'x' }, peg: {}, redemption: {}, underlying: { chain: 'btc', asset: 'btc' } },
}));
const latest = async (ip) => { const r = await call(`/wrappers/${AID}?network=mainnet`, ip); const b = await r.json(); return { status: r.status, h: b.latest_attestation?.as_of_height ?? null }; };

// ---- one attestation a day for four months ----
const FIRST = 900_000;
for (let i = 0; i < 120; i++) store.set(attKey(ISSUER, FIRST + i * 144), att(ISSUER, FIRST + i * 144));
let r = await latest('198.51.100.1');
ok(r.status === 200, 'the wrapper answers 200');
ok(r.h === FIRST + 119 * 144, `120 attestations: the latest is the 120th, as_of_height ${FIRST + 119 * 144} (${r.h})`);

// ---- more than a KV page of them ----
for (let i = 120; i < 1500; i++) store.set(attKey(ISSUER, FIRST + i * 144), att(ISSUER, FIRST + i * 144));
lists = 0;
r = await latest('198.51.100.2');
ok(r.h === FIRST + 1499 * 144, `1500 attestations: still the newest (${r.h})`);
ok(lists === 2, `read in 2 KV list calls (${lists})`);

// ---- another key's attestations of the same asset do not push the issuer's out of the read ----
for (let i = 0; i < 150; i++) store.set(attKey(OTHER, 800_000 + i), att(OTHER, 800_000 + i));
r = await latest('198.51.100.3');
ok(r.h === FIRST + 1499 * 144, `150 attestations by another key: the issuer's newest is still found (${r.h})`);

// ---- an issuer with only a few, and one with none ----
for (const k of [...store.keys()]) if (k.startsWith('wattest:')) store.delete(k);
for (let i = 0; i < 3; i++) store.set(attKey(ISSUER, FIRST + i), att(ISSUER, FIRST + i));
r = await latest('198.51.100.4');
ok(r.h === FIRST + 2, `3 attestations: the latest is the third (${r.h})`);
for (let i = 0; i < 150; i++) store.set(attKey(OTHER, 800_000 + i), att(OTHER, 800_000 + i));
for (let i = 0; i < 3; i++) store.delete(attKey(ISSUER, FIRST + i));
r = await latest('198.51.100.5');
ok(r.status === 200 && r.h === null, `only another key's attestations: none is the issuer's (${r.h})`);

console.log(`${n} ok`);
process.exit(0);
