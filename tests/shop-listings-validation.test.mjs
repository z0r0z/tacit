// /shop/listings parameter validation (worker/src/index.js handleShopListings):
// each optional query param, when provided, must match its regex — c and seller as
// 0x-prefixed 40-hex chars, id as 1–78 digits, limit as 1–3 digits, cursor as 1–6 digits.
//   node tests/shop-listings-validation.test.mjs
import assert from 'node:assert';
import worker from '../worker/src/index.js';

const store = new Map();
const env = {
  REGISTRY_KV: { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); }, delete: async (k) => { store.delete(k); }, list: async () => ({ keys: [], list_complete: true }) },
  CONFIDENTIAL_KV: { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); }, delete: async (k) => { store.delete(k); }, list: async () => ({ keys: [], list_complete: true }) },
  SHOP_ADDR: '0x' + '11'.repeat(20),
};
const ctx = { waitUntil() {}, passThroughOnException() {} };
let n = 0;
const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };

const get = async (path) => {
  const r = await worker.fetch(new Request(`https://api.test${path}`, { headers: { 'CF-Connecting-IP': 'anon' } }), env, ctx);
  return { status: r.status, body: await r.json() };
};

// Valid params: all null or matching their regexes — should NOT return 400
const validCases = [
  { path: '/shop/listings', desc: 'no params' },
  { path: '/shop/listings?c=0x' + 'ab'.repeat(20), desc: 'valid c' },
  { path: '/shop/listings?seller=0x' + 'cd'.repeat(20), desc: 'valid seller' },
  { path: '/shop/listings?id=123', desc: 'valid id' },
  { path: '/shop/listings?limit=50', desc: 'valid limit' },
  { path: '/shop/listings?cursor=42', desc: 'valid cursor' },
  { path: '/shop/listings?c=0x' + 'ab'.repeat(20) + '&seller=0x' + 'cd'.repeat(20) + '&id=99&limit=100&cursor=999', desc: 'all valid params' },
];

for (const { path, desc } of validCases) {
  const r = await get(path);
  ok(r.status !== 400, `valid params (${desc}): not rejected with 400, got ${r.status}`);
}

// Invalid params: each one provided with a value that does NOT match its regex — should return 400
const invalidCases = [
  { path: '/shop/listings?c=not-an-address', desc: 'invalid c' },
  { path: '/shop/listings?c=0x' + 'ab'.repeat(19), desc: 'c too short' },
  { path: '/shop/listings?c=0x' + 'ab'.repeat(21), desc: 'c too long' },
  { path: '/shop/listings?c=0xGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG', desc: 'c bad hex' },
  { path: '/shop/listings?seller=not-an-address', desc: 'invalid seller' },
  { path: '/shop/listings?seller=0x' + 'ab'.repeat(19), desc: 'seller too short' },
  { path: '/shop/listings?id=abc', desc: 'invalid id' },
  { path: '/shop/listings?id=-1', desc: 'negative id' },
  { path: '/shop/listings?limit=1000', desc: 'limit too long (4 digits)' },
  { path: '/shop/listings?limit=abc', desc: 'invalid limit' },
  { path: '/shop/listings?cursor=1234567', desc: 'cursor too long (7 digits)' },
  { path: '/shop/listings?cursor=abc', desc: 'invalid cursor' },
];

for (const { path, desc } of invalidCases) {
  const r = await get(path);
  ok(r.status === 400, `invalid params (${desc}): rejected with 400, got ${r.status}`);
  ok(r.body.ok === false, `invalid params (${desc}): body.ok is false, got ${r.body.ok}`);
}

console.log(`${n} ok`);
process.exit(0);
