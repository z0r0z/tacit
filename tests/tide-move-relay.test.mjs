// The relay that completes Tide Pool deposit boxes (server/tide-move.mjs, which is server/starfish-move.mjs's relay with the Tide Pool's settings):
// what it serves, what it prices the tip in, what it refuses, and that it sends only to the Tide Pool's boxes contract.
//   node tests/tide-move-relay.test.mjs
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { makeTideMove, readLpWei, TIDE_CARRIED, SPX_PAIR, WETH, SCALE } from '../server/tide-move.mjs';
import { SEL_COMPLETE, idOf } from '../server/starfish-move.mjs';
import { API_CARRIED } from '../server/sealed-api.mjs';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const KEY = '12'.repeat(32);
const BOXES = '0x' + 'b0'.repeat(20);
const w = (x) => BigInt(x).toString(16).padStart(64, '0');
const NOW = 1_800_000_000_000, SECS = NOW / 1000, GWEI = 10n ** 9n, E18 = 10n ** 18n;
// the pair: 4,000 WETH (token0) and 8e9 SPX against 150 LP, so one LP is worth 2 * 4000 / 150 ETH and 1e18 of the slot's token that over SCALE
const PAIR_READS = { '0x0902f1ac': '0x' + w(4_000n * E18) + w(8_000_000_000n * 10n ** 8n) + w(1), '0x18160ddd': '0x' + w(150n * E18) };
const LP_WEI = 2n * 4_000n * E18 * E18 / (150n * E18 * SCALE);
let relay;
const call = ({ asset = 1, tip, tipTo = relay, validUntil = SECS + 1800 } = {}) =>
  `0x${SEL_COMPLETE}${w(asset)}${w('0x' + '22'.repeat(20))}${w(5)}${w(5)}${w(7)}${w('0x' + '33'.repeat(20))}${w(tip)}${w(tipTo)}${w(validUntil)}${w(320)}${w(65)}${'ab'.repeat(65)}${'00'.repeat(31)}`;

function setup({ env = {}, estimate = 900_000n, base = GWEI / 2n, pair = PAIR_READS } = {}) {
  const sent = [], to = [];
  const rpc = async (method, params) => {
    if (method === 'eth_estimateGas') { to.push(params[0].to); return '0x' + estimate.toString(16); }
    if (method === 'eth_getBlockByNumber') return { baseFeePerGas: '0x' + base.toString(16) };
    if (method === 'eth_maxPriorityFeePerGas') return '0x' + (GWEI / 10n).toString(16);
    if (method === 'eth_getTransactionCount') return '0x0';
    if (method === 'eth_getBalance') return '0x' + E18.toString(16);
    if (method === 'eth_getTransactionReceipt') return null;
    if (method === 'eth_call') { assert.equal(params[0].to, SPX_PAIR); const r = pair[params[0].data]; if (r) return r; throw new Error('no read'); }
    throw new Error(method);
  };
  const h = makeTideMove({ env: { TIDE_MOVE_RELAY_KEY: KEY, TIDE_MOVE_BOXES: BOXES, ...env }, rpc, now: () => NOW, pollMs: 3600e3, log: () => {}, send: async (raw) => { sent.push(raw); } });
  relay = h?.relay;
  const ask = async (method, url, body) => {
    const req = Readable.from(body == null ? [] : [Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { method, url, headers: {}, socket: { remoteAddress: '10.0.0.9' } });
    let status = 0, text = '';
    await h(req, { writeHead: (s) => { status = s; }, end: (x) => { text = x || ''; } });
    return { status, body: text ? JSON.parse(text) : null };
  };
  return { h, ask, sent, to, post: (data) => ask('POST', '/tide-move/complete', { data }) };
}

await check('off unless both its key and the boxes contract are named; its key is not the Starfish relay\'s', () => {
  assert.equal(makeTideMove({ env: {} }), null);
  assert.equal(makeTideMove({ env: { TIDE_MOVE_RELAY_KEY: KEY } , log: () => {} }), null);
  assert.equal(makeTideMove({ env: { TIDE_MOVE_RELAY_KEY: KEY, TIDE_MOVE_BOXES: 'nope' }, log: () => {} }), null);
  assert.equal(makeTideMove({ env: { STARFISH_MOVE_RELAY_KEY: KEY, TIDE_MOVE_BOXES: BOXES }, log: () => {} }), null);
  assert.equal(setup().h.boxes, BOXES);
});
await check('the LP is priced at twice the pair\'s WETH per LP, read from the pair with WETH as token0', async () => {
  assert.equal(await readLpWei(async (to, data) => PAIR_READS[data]), LP_WEI);
  assert.ok(BigInt(WETH) < BigInt('0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c'));
});
await check('a quote names the relay and a tip in the slot\'s token worth the completion\'s gas', async () => {
  const s = setup(), r = await s.ask('GET', '/tide-move/quote');
  assert.equal(r.status, 200);
  assert.equal(r.body.relay, relay);
  assert.equal(r.body.ready, true);
  const tip = BigInt(r.body.tip), gasWei = 1_000_000n * (GWEI / 2n * 3n / 2n + GWEI / 10n);
  assert.equal(tip % 10n ** 10n, 0n, 'whole value units');
  const worth = tip * LP_WEI / E18;
  assert.ok(worth >= gasWei && worth < gasWei + LP_WEI, `${worth} for ${gasWei}`);
  for (const p of ['/tide-move/quote-eth', '/tide-move/quote-dai', '/starfish-move/quote']) assert.equal((await s.ask('GET', p)).status, 404, p);
});
await check('a completion paying this relay enough is simulated against the Tide Pool\'s boxes contract and sent once', async () => {
  const s = setup(), tip = BigInt((await s.ask('GET', '/tide-move/quote')).body.tip) * 2n, data = call({ tip });
  const r = await s.post(data);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state, 'sent');
  assert.equal(r.body.id, idOf(data));
  assert.deepEqual(s.to, [BOXES]);
  assert.equal(s.sent.length, 1);
  assert.equal((await s.ask('GET', `/tide-move/status/${r.body.id}`)).body.state, 'sent');
});
await check('it refuses another slot, a tip to someone else, and a tip that no longer covers the gas', async () => {
  const s = setup(), tip = BigInt((await s.ask('GET', '/tide-move/quote')).body.tip);
  assert.match((await s.post(call({ asset: 2, tip }))).body.error, /SPX\/ETH LP boxes only/);
  assert.match((await s.post(call({ tip, tipTo: '0x' + '44'.repeat(20) }))).body.error, /does not pay this relay/);
  const r = await s.post(call({ tip: 10n ** 10n }));
  assert.equal(r.status, 402);
  assert.ok(BigInt(r.body.needTip) > 10n ** 10n);
  assert.equal(s.sent.length, 0);
});
await check('a pair it cannot read prices nothing: no quote and no send', async () => {
  const s = setup({ pair: {} });
  const q = await s.ask('GET', '/tide-move/quote');
  assert.equal(q.status, 503); assert.match(q.body.error, /cannot price the LP/);
  assert.equal(s.sent.length, 0);
});
await check('a ceiling caps what the LP is valued at, so a pushed pair cannot shrink the tip below the gas', async () => {
  const s = setup({ env: { TIDE_MOVE_MAX_WEI_PER_LP: String(LP_WEI / 2n) } });
  const capped = BigInt((await s.ask('GET', '/tide-move/quote')).body.tip), free = BigInt((await setup().ask('GET', '/tide-move/quote')).body.tip);
  assert.ok(capped > free * 19n / 10n, `${capped} vs ${free}`);
});
await check('the private route carries it, and only these', () => {
  for (const [m, re] of TIDE_CARRIED) assert.ok(API_CARRIED.some(([m2, re2]) => m2 === m && String(re2) === String(re)));
  assert.ok(TIDE_CARRIED[0][1].test('/tide-move/quote') && !TIDE_CARRIED[0][1].test('/tide-move/quote-eth'));
});
console.log(`\n${n} checks passed`);
