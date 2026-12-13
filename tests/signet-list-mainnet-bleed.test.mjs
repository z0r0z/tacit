// Signet's KV keys have no network segment (`ammpool:<id>`), and mainnet's do (`ammpool:mainnet:<id>`), so a prefix list on signet also matches every mainnet key.
// The list routes that scan such a prefix must leave the mainnet records out of a signet answer (the asset and drop lists already do).
//   node tests/signet-list-mainnet-bleed.test.mjs
import assert from 'node:assert';
import worker from '../worker/src/index.js';

let n = 0;
const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };
const ctx = { waitUntil() {}, passThroughOnException() {} };

const store = new Map();
const kv = {
  get: async (k, type) => { const v = store.get(k); return v == null ? null : (type === 'json' ? JSON.parse(v) : v); },
  put: async (k, v) => { store.set(k, v); },
  delete: async (k) => { store.delete(k); },
  list: async ({ prefix = '', limit = 1000, cursor } = {}) => {
    const all = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
    const from = cursor ? Number(cursor) : 0;
    const take = Math.min(Math.max(limit, 1), 1000);
    const done = from + take >= all.length;
    return { keys: all.slice(from, from + take).map((name) => ({ name })), list_complete: done, cursor: done ? undefined : String(from + take) };
  },
};
const env = { REGISTRY_KV: kv };
const call = (path, ip) => worker.fetch(new Request(`https://api.test${path}`, { headers: { 'CF-Connecting-IP': ip } }), env, ctx);
const hex = (c) => c.repeat(64);

const pool = (id, network) => JSON.stringify({ pool_id: id, network, asset_a: hex('a'), asset_b: hex('b'), lp_asset_id: hex('c'), reserve_a: '100', reserve_b: '100', lp_total_shares: '100', k_last: '10000', protocol_fee_bps: 0, protocol_fee_address: '00' });
const farm = (id, network) => JSON.stringify({ farm_id: id, network, pool_id: hex('d') });
// two signet pools and farms, one mainnet of each (the live API has 24 signet pools and one mainnet pool)
for (const c of ['1', '2']) { store.set(`ammpool:${hex(c)}`, pool(hex(c), 'signet')); store.set(`ammfarm:${hex(c)}`, farm(hex(c), 'signet')); }
store.set(`ammpool:mainnet:${hex('9')}`, pool(hex('9'), 'mainnet')); store.set(`ammfarm:mainnet:${hex('9')}`, farm(hex('9'), 'mainnet'));

const idsOf = (b, f) => (b[f] || []).map((r) => r[f === 'pools' ? 'pool_id' : 'farm_id'].slice(0, 1) + '/' + r.network).sort().join(' ');

let b = await (await call('/amm/pools?network=signet', '198.51.100.1')).json();
ok(idsOf(b, 'pools') === '1/signet 2/signet', `/amm/pools on signet: its 2 pools and no mainnet one (${idsOf(b, 'pools')})`);
b = await (await call('/amm/pools?network=mainnet', '198.51.100.2')).json();
ok(idsOf(b, 'pools') === '9/mainnet', `/amm/pools on mainnet: its pool only (${idsOf(b, 'pools')})`);
b = await (await call('/amm/pools?network=signet&limit=2', '198.51.100.3')).json();
ok(idsOf(b, 'pools') === '1/signet 2/signet', `/amm/pools on signet, limit=2: the 2 signet pools (${idsOf(b, 'pools')})`);
let page2 = b.cursor ? await (await call(`/amm/pools?network=signet&limit=2&cursor=${encodeURIComponent(b.cursor)}`, '198.51.100.4')).json() : { pools: [] };
ok((page2.pools || []).length === 0, `the page after it holds no mainnet pool (${(page2.pools || []).length})`);

b = await (await call('/farms?network=signet', '198.51.100.5')).json();
ok(idsOf(b, 'farms') === '1/signet 2/signet', `/farms on signet: its 2 farms and no mainnet one (${idsOf(b, 'farms')})`);
b = await (await call('/farms?network=mainnet', '198.51.100.6')).json();
ok(idsOf(b, 'farms') === '9/mainnet', `/farms on mainnet: its farm only (${idsOf(b, 'farms')})`);

// the coverage list (live: signet's answer held 10 mainnet records among its 28)
const cov = (id, network) => JSON.stringify({ asset_id: hex('e'), denom_sats: id, network, live_count: 0 });
store.set(`coverage:${hex('e')}:100000`, cov('100000', 'signet')); store.set(`coverage:${hex('e')}:200000`, cov('200000', 'signet'));
store.set(`coverage:mainnet:${hex('e')}:100000`, cov('100000', 'mainnet'));
const covNets = async (net, ip) => ((await (await call(`/coverage?network=${net}`, ip)).json()).coverage || []).map((r) => r.network).sort().join(',');
let cn = await covNets('signet', '198.51.100.7');
ok(cn === 'signet,signet', `/coverage on signet: its 2 records and no mainnet one (${cn})`);
cn = await covNets('mainnet', '198.51.100.8');
ok(cn === 'mainnet', `/coverage on mainnet: its record only (${cn})`);

console.log(`${n} ok`);
process.exit(0);
