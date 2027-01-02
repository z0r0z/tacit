// GET /slot-rotates, /slot-mints, /slot-splits and /slot-merges answer "the records at or after since_height" (the wallet's inbound-note scan calls them with the height it last saw).
// The KV list is in chain order, oldest first, and holds at most 1000 keys a call; the records must be filtered by height BEFORE the page is cut, or a log longer than one page never shows its newer records.
//   node tests/slot-log-since-height.test.mjs
import assert from 'node:assert';
import worker from '../worker/src/index.js';

let n = 0;
const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };
const ctx = { waitUntil() {}, passThroughOnException() {} };

// Cloudflare's KV.list: keys in ascending order, at most 1000 a call, a cursor for the rest.
const KV_PAGE = 1000;
const store = new Map();
let lists = 0, asked = [];
const kv = {
  get: async (k, type) => { const v = store.get(k); return v == null ? null : (type === 'json' ? JSON.parse(v) : v); },
  put: async (k, v) => { store.set(k, v); },
  delete: async (k) => { store.delete(k); },
  list: async ({ prefix = '', limit = KV_PAGE, cursor } = {}) => {
    lists++; asked.push(limit);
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

// The log as the worker writes it on mainnet: slotmint:mainnet:<height, 10 digits>:<tx index, 6 digits>:<txid>.
const FIRST = 900_000, TOTAL = 1500;                    // more than one KV page, and more than the default limit
const txid = (i) => i.toString(16).padStart(64, '0');
for (let i = 0; i < TOTAL; i++) {
  const h = FIRST + i;
  store.set(`slotmint:mainnet:${String(h).padStart(10, '0')}:${String(0).padStart(6, '0')}:${txid(i)}`, JSON.stringify({ network: 'mainnet', mint_txid: txid(i), height: h }));
}
const heights = (b) => (b.mints || []).map((r) => r.height);

// ---- with no since_height the first records come back, oldest first (unchanged) ----
let res = await call('/slot-mints?network=mainnet');
let body = await res.json();
ok(res.status === 200 && heights(body)[0] === FIRST, 'no since_height: the oldest record is first');
ok(heights(body).length === 500, `no since_height: a page is the default 500 records (${heights(body).length})`);
ok(body.truncated === false, 'a log read to the page asked for is not truncated');

// ---- a height past the first page of the log still finds its records ----
const SINCE = FIRST + 1200;
res = await call(`/slot-mints?network=mainnet&since_height=${SINCE}`);
body = await res.json();
ok(res.status === 200, 'since_height past the first page answers 200');
ok(heights(body).length === TOTAL - 1200, `since_height ${SINCE}: all ${TOTAL - 1200} newer records come back (${heights(body).length})`);
ok(heights(body)[0] === SINCE && heights(body).at(-1) === FIRST + TOTAL - 1, 'they run from since_height to the newest, in order');

// ---- the records before since_height are not returned, a page is full of records that match ----
res = await call(`/slot-mints?network=mainnet&since_height=${FIRST + 600}&limit=100`);
body = await res.json();
ok(heights(body).length === 100 && heights(body)[0] === FIRST + 600 && heights(body).at(-1) === FIRST + 699, 'limit=100 from a height in the middle: the next 100 records at or after it');

// ---- a client that walks the log by the highest height it saw reads every record once ----
let since = 0, seen = [], rounds = 0;
while (rounds++ < 50) {
  const b = await (await call(`/slot-mints?network=mainnet&since_height=${since}&limit=400`, `198.51.100.${rounds}`)).json();
  const hs = heights(b).filter((h) => !seen.includes(h));
  if (!hs.length) break;
  seen.push(...hs); since = Math.max(...hs);
}
ok(seen.length === TOTAL, `walking by the highest height seen reads all ${TOTAL} records (${seen.length})`);

// ---- a limit that is not a positive count is a page, never a list call KV refuses ----
asked = [];
for (const q of ['limit=-1', 'limit=0', 'limit=abc', 'limit=99999']) {
  res = await call(`/slot-mints?network=mainnet&${q}`, '198.51.100.99');
  ok(res.status === 200, `?${q}: answers 200 (${res.status})`);
}
ok(asked.every((l) => Number.isInteger(l) && l >= 1 && l <= KV_PAGE), `every KV list call asks for between 1 and ${KV_PAGE} keys (${[...new Set(asked)].join(', ')})`);
body = await (await call('/slot-mints?network=mainnet&limit=99999', '198.51.100.97')).json();
ok(heights(body).length === 800, `limit=99999 is the most a request reads: 800 records (${heights(body).length})`);

// ---- the other three logs share the route ----
for (const [path, prefix, field] of [['/slot-rotates', 'slotrot', 'rotates'], ['/slot-splits', 'slotsplit', 'splits'], ['/slot-merges', 'slotmerge', 'merges']]) {
  for (const k of [...store.keys()]) if (!k.startsWith('slotmint:')) store.delete(k);
  for (let i = 0; i < 1200; i++) store.set(`${prefix}:mainnet:${String(FIRST + i).padStart(10, '0')}:${String(0).padStart(6, '0')}:${txid(i)}${prefix === 'slotsplit' ? ':' + '000' : ''}`, JSON.stringify({ height: FIRST + i }));
  const b = await (await call(`${path}?network=mainnet&since_height=${FIRST + 1100}`, '198.51.100.98')).json();
  ok((b[field] || []).length === 100, `${path}: since_height past the first page finds the last 100 records (${(b[field] || []).length})`);
}

// ---- a log too long to reach the end of in the calls one request may make says so ----
for (const k of [...store.keys()]) store.delete(k);
for (let i = 0; i < 21_000; i++) store.set(`slotmint:mainnet:${String(FIRST + i).padStart(10, '0')}:${String(0).padStart(6, '0')}:${txid(i)}`, JSON.stringify({ height: FIRST + i }));
lists = 0;
body = await (await call(`/slot-mints?network=mainnet&since_height=${FIRST + 25_000}`, '198.51.100.96')).json();
ok(heights(body).length === 0 && body.truncated === true, 'a since_height beyond a log of 21 000 records: no records, and the answer says it did not reach the end');
ok(lists === 20, `it stopped after 20 KV list calls (${lists})`);
lists = 0;
body = await (await call(`/slot-mints?network=mainnet&since_height=${FIRST + 20_500}&limit=10`, '198.51.100.95')).json();
ok(heights(body).length === 0 && body.truncated === true, 'records past the 20 calls are not reached, and it says so');
body = await (await call(`/slot-mints?network=mainnet&since_height=${FIRST + 19_000}&limit=10`, '198.51.100.94')).json();
ok(heights(body).length === 10 && body.truncated === false && heights(body)[0] === FIRST + 19_000, 'records inside the 20 calls are found, not truncated');

// ---- signet's keys have no network segment, so mainnet's start with signet's prefix: a signet read must not return mainnet records ----
for (const k of [...store.keys()]) store.delete(k);
for (let i = 0; i < 5; i++) store.set(`slotmint:${String(304_900 + i).padStart(10, '0')}:${String(0).padStart(6, '0')}:${txid(i)}`, JSON.stringify({ network: 'signet', mint_txid: txid(i), height: 304_900 + i }));
for (let i = 0; i < 7; i++) store.set(`slotmint:mainnet:${String(FIRST + i).padStart(10, '0')}:${String(0).padStart(6, '0')}:${txid(100 + i)}`, JSON.stringify({ network: 'mainnet', mint_txid: txid(100 + i), height: FIRST + i }));
const nets = (b) => [...new Set((b.mints || []).map((r) => r.network))].join(',');
body = await (await call('/slot-mints?network=signet', '198.51.100.93')).json();
ok(heights(body).length === 5 && nets(body) === 'signet', `signet, no since_height: its 5 records and no mainnet one (${heights(body).length} ${nets(body)})`);
body = await (await call('/slot-mints?network=signet&since_height=304902', '198.51.100.92')).json();
ok(heights(body).length === 3 && nets(body) === 'signet', `signet, since_height 304902: the 3 signet records at or after it, no mainnet one (${heights(body).length} ${nets(body)})`);
body = await (await call(`/slot-mints?network=signet&since_height=${FIRST}`, '198.51.100.91')).json();
ok(heights(body).length === 0, `signet, since_height above its newest: nothing (${heights(body).length})`);
body = await (await call('/slot-mints?network=mainnet', '198.51.100.90')).json();
ok(heights(body).length === 7 && nets(body) === 'mainnet', `mainnet: its 7 records only (${heights(body).length} ${nets(body)})`);

console.log(`${n} ok`);
process.exit(0);
