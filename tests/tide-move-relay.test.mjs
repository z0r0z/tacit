// The relay that completes Tide Pool deposit boxes (server/tide-move.mjs, which is server/starfish-move.mjs's relay with the Tide Pool's settings):
// what it serves, what it prices the tip in, what it refuses, and that it sends only to the Tide Pool's boxes contract.
//   node tests/tide-move-relay.test.mjs
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { makeTideMove, readLpWei, planSweep, TIDE_CARRIED, SPX_PAIR, PEPE_PAIR, TAC_POOL, WETH, SCALE, FEE_SLOTS, BOLD, V2_ROUTER, V3_ROUTER, RECLAIMED_TOPIC, COMPLETED_TOPIC } from '../server/tide-move.mjs';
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

function setup({ env = {}, estimate = 900_000n, base = GWEI / 2n, pair = PAIR_READS, reads = {}, logs = [], head = 20_000n } = {}) {
  const sent = [], to = [];
  const rpc = async (method, params) => {
    if (method === 'eth_estimateGas') { to.push(params[0].to); return '0x' + estimate.toString(16); }
    if (method === 'eth_getBlockByNumber') return { baseFeePerGas: '0x' + base.toString(16) };
    if (method === 'eth_maxPriorityFeePerGas') return '0x' + (GWEI / 10n).toString(16);
    if (method === 'eth_getTransactionCount') return '0x0';
    if (method === 'eth_getBalance') return '0x' + E18.toString(16);
    if (method === 'eth_getTransactionReceipt') return null;
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method === 'eth_getLogs') { if (!Array.isArray(logs)) throw new Error('no logs'); return logs.filter((l) => l.address === params[0].address && params[0].topics.every((t, i) => t == null || l.topics[i] === t)); }
    if (method === 'eth_call' && reads[params[0].to]) return reads[params[0].to](params[0].data);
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
  return { h, ask, sent, to, rpc, post: (data) => ask('POST', '/tide-move/complete', { data }) };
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
await check('PEPE/ETH, BOLD and TAC/ETH boxes are quoted in their own token, each priced from its own pool or feed', async () => {
  const PEPE_WETH1 = { '0x0902f1ac': '0x' + w(9n * 10n ** 30n) + w(3_000n * E18) + w(1), '0x18160ddd': '0x' + w(10n ** 25n) };   // PEPE is token0 there, WETH token1
  const reads = {
    [PEPE_PAIR]: (d) => PEPE_WETH1[d],
    '0x5f4ec3df9cbd43714fe2740f5e3616155c5b8419': () => '0x' + w(1) + w(4_000n * 10n ** 8n) + w(SECS) + w(SECS - 60) + w(1),
    [TAC_POOL]: (d) => '0x' + w(d === '0x443cb4bc' ? 10n * E18 : 1_000n * E18),
  };
  const s = setup({ reads }), gasWei = 1_000_000n * (GWEI / 2n * 3n / 2n + GWEI / 10n);
  for (const [id, wei] of [[2, 2n * 3_000n * E18 * E18 / 10n ** 25n], [3, E18 / 4_000n], [4, 2n * 10n * E18 * 10n * E18 / (1_000n * E18)]]) {
    const r = await s.ask('GET', `/tide-move/quote-${id}`); assert.equal(r.status, 200, `quote-${id}`);
    const worth = BigInt(r.body.tip) * wei / E18; assert.ok(worth >= gasWei && worth < gasWei + wei, `${id}: ${worth} for ${gasWei}`);
  }
  assert.equal((await s.ask('GET', '/tide-move/quote-5')).status, 404);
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
  assert.match((await s.post(call({ asset: 5, tip }))).body.error, /BOLD and TAC\/ETH LP boxes only/);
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
// a box this relay was tipped to complete, whose deposit then came back, goes once more with no tip
const POOL = '0x' + 'c0'.repeat(20), BOX = '0x' + 'bb'.repeat(20), PAID = 5n * 10n ** 13n, topic = (x) => '0x' + w(x);
const boxReads = { [BOXES]: (d) => '0x' + w(d.length > 10 ? BOX : POOL) };          // boxOf(asset, owner), and CHAIN()
const completed = (tip, by = () => relay) => ({ address: BOXES, topics: [COMPLETED_TOPIC, topic(BOX), topic(7)], get data() { return '0x' + w(by()) + w(tip); } });
const cameBack = (asset = 1) => ({ address: POOL, topics: [RECLAIMED_TOPIC, topic(asset), topic(BOX)], data: '0x' + w(5) });
await check('a box whose paid completion came back is completed once more with no tip, and only once', async () => {
  const s = setup({ reads: boxReads, logs: [completed(PAID), cameBack()] });
  assert.deepEqual((await s.ask('GET', `/tide-move/owed-1/${BOX}`)).body, { owed: true });
  const r = await s.post(call({ tip: 0 }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state, 'sent');
  assert.deepEqual(s.to, [BOXES]);
  assert.equal(s.sent.length, 1);
  assert.deepEqual((await s.ask('GET', `/tide-move/owed-1/${BOX}`)).body, { owed: false }, 'not again until its event can have been read');
});
await check('nothing is free without a deposit that came back, beyond one for each paid one, for another relay\'s tip, another slot, or when switched off', async () => {
  const owed = async (logs, env) => (await setup({ reads: boxReads, logs, env }).ask('GET', `/tide-move/owed-1/${BOX}`)).body.owed;
  assert.equal(await owed([completed(PAID)]), false, 'nothing came back');
  assert.equal(await owed([cameBack()]), false, 'never paid');
  assert.equal(await owed([completed(PAID), completed(0), cameBack(), cameBack()]), false, 'one free send for one paid');
  assert.equal(await owed([completed(PAID), completed(0), completed(PAID), cameBack(), cameBack()]), true, 'paid again and back again');
  assert.equal(await owed([completed(PAID, () => '0x' + '44'.repeat(20)), cameBack()]), false, 'the tip went to someone else');
  assert.equal(await owed([completed(PAID), cameBack(2)]), false, 'another slot\'s deposit');
  assert.equal(await owed([completed(PAID), cameBack()], { TIDE_MOVE_FREE_PER_DAY: '0' }), false, 'switched off');
  assert.equal(await owed([completed(PAID), cameBack()], { TIDE_MOVE_FREE_PER_DAY: '3' }), true);
  const s = setup({ reads: boxReads, logs: [completed(PAID)] }), r = await s.post(call({ tip: 0 }));
  assert.equal(r.status, 402); assert.equal(s.sent.length, 0);
  assert.equal((await s.ask('GET', `/tide-move/owed-5/${BOX}`)).status, 404);
  assert.equal((await s.ask('GET', '/tide-move/owed-1/0xnope')).status, 404);
});
await check('a relay that cannot read the events gives nothing away, and still sends a paid completion', async () => {
  const s = setup({ reads: boxReads, logs: null });
  const a = await s.ask('GET', `/tide-move/owed-1/${BOX}`);
  assert.equal(a.status, 200); assert.deepEqual(a.body, { owed: false });
  assert.equal((await s.post(call({ tip: 0 }))).status, 402);
  const tip = BigInt((await s.ask('GET', '/tide-move/quote')).body.tip) * 2n;
  assert.equal((await s.post(call({ tip }))).body.state, 'sent');
  assert.equal(s.sent.length, 1);
});
await check('the day\'s free sends are counted across boxes', async () => {
  const s = setup({ reads: boxReads, logs: [completed(PAID), cameBack()], env: { TIDE_MOVE_FREE_PER_DAY: '1' } });
  assert.equal((await s.post(call({ tip: 0 }))).body.state, 'sent');
  const other = '0x' + 'cc'.repeat(20);
  assert.deepEqual((await s.ask('GET', `/tide-move/owed-1/${other}`)).body, { owed: false });
});
await check('the private route carries it, and only these', () => {
  assert.ok(TIDE_CARRIED[0][1].test(`/tide-move/owed-1/${BOX}`) && !TIDE_CARRIED[0][1].test(`/tide-move/owed-1/${BOX}/x`) && !TIDE_CARRIED[0][1].test('/tide-move/owed-1/'));
  for (const [m, re] of TIDE_CARRIED) assert.ok(API_CARRIED.some(([m2, re2]) => m2 === m && String(re2) === String(re)));
  assert.ok(TIDE_CARRIED[0][1].test('/tide-move/quote') && !TIDE_CARRIED[0][1].test('/tide-move/quote-eth'));
});

// the fee policy (z): SPX and TAC tips are kept (taken out of their pool: the token stays, the ETH pays gas), PEPE and BOLD tips are sold for ETH
const at = (sym) => FEE_SLOTS.find((s) => s.sym === sym);
const PEPE_ZAP = at('PEPE').zap, SPXW = at('SPX').wrapper, TACW = at('TAC').wrapper, FEED = '0x5f4ec3df9cbd43714fe2740f5e3616155c5b8419';
const HELD = 4n * E18 + 7n, WHOLE = 4n * E18, WORTH = WHOLE * LP_WEI / E18;                // SPX tips: about 0.021 ETH
const PEPE_HELD = 100n * E18, PEPE_WORTH = PEPE_HELD * (2n * 3_000n * E18 * E18 / 10n ** 25n) / E18, BOLD_HELD = 100n * E18, BOLD_WORTH = BOLD_HELD * (10n ** 26n / (4_000n * 10n ** 8n)) / E18;
function feeSetup({ held = {}, quote = PEPE_WORTH * 995n / 1000n, env = {} } = {}) {
  const bal = (who) => (data) => (data.startsWith('0x70a08231') ? '0x' + w(held[who] || 0n) : data.startsWith('0x3644e515') ? '0x' + 'ab'.repeat(32) : data.startsWith('0x7ecebe00') ? '0x' + w(0) : null);
  const token = (who, more = () => null) => (data) => { const r = bal(who)(data) ?? more(data); if (r) return r; throw new Error(`${who} read ${data}`); };
  const reads = {
    [SPXW]: token('spx'),
    [SPX_PAIR]: token('spxLp', (d) => PAIR_READS[d]),
    [TACW]: token('tac'),
    [TAC_POOL]: token('tacLp', (d) => '0x' + w(d === '0x443cb4bc' ? 10n * E18 : 1_000n * E18)),
    [PEPE_PAIR]: token('pepe', (d) => ({ '0x0902f1ac': '0x' + w(9n * 10n ** 30n) + w(3_000n * E18) + w(1), '0x18160ddd': '0x' + w(10n ** 25n) })[d]),
    [PEPE_ZAP]: (data) => {
      if (data === '0xe1eb13c1' || data === '0xace3a8a7') return '0x' + w(PEPE_PAIR);      // WRAPPER(), PAIR()
      if (data.startsWith('0xc5dbdcf7')) { assert.equal(BigInt('0x' + data.slice(74)), 1n, 'out as ETH'); return '0x' + w(quote); }
      throw new Error('zap read ' + data);
    },
    [BOLD]: token('bold'),
    [FEED]: () => '0x' + w(1) + w(4_000n * 10n ** 8n) + w(SECS) + w(SECS - 60) + w(1),
  };
  return setup({ env: { TIDE_MOVE_ZAP: PEPE_ZAP, TIDE_MOVE_SWEEP_MS: '0', ...env }, estimate: 200_000n, reads });
}
// three reads of a pool before the first step
const step = async (s) => { await s.h.sweep(); await s.h.sweep(); return s.h.sweep(); };
const sentData = (s, r) => s.h.own.job(r.job.id).data;
const wordsOf = (d) => (i) => BigInt('0x' + d.slice(10 + i * 64, 74 + i * 64));

await check('with no zap named the tips stay as they are', () => {
  assert.equal(setup().h.sweep, undefined);
  assert.equal(setup({ env: { TIDE_MOVE_ZAP: 'nope' } }).h.sweep, undefined);
});
await check('SPX tips are never sold: the wrapper is unwrapped in whole units, after three reads of the pair', async () => {
  const s = feeSetup({ held: { spx: HELD } });
  assert.match((await s.h.sweep()).why, /not enough reads/);
  assert.match((await s.h.sweep()).why, /not enough reads/);
  const r = await s.h.sweep();
  assert.equal(r.go, true, r.why); assert.equal(r.step, 'unwrap');
  assert.deepEqual(s.to, [SPXW]);
  const d = sentData(s, r);
  assert.equal(d.slice(0, 10), '0x7647691d', 'unwrap(uint256,address)');
  assert.equal(wordsOf(d)(0), WHOLE); assert.equal(wordsOf(d)(1), BigInt(relay));
});
await check('the unwrapped SPX/WETH LP is taken out of Uniswap: SPX and ETH to the relay, nothing swapped', async () => {
  const lp = WHOLE / SCALE, s = feeSetup({ held: { spxLp: lp } }), r = await step(s);
  assert.equal(r.step, 'withdraw', r.why);
  assert.deepEqual(s.to, [V2_ROUTER]);
  const d = sentData(s, r), a = wordsOf(d);
  assert.equal(d.slice(0, 10), '0xded9382a', 'removeLiquidityETHWithPermit');
  assert.equal(a(0), BigInt('0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c'), 'SPX');
  assert.deepEqual([a(1), a(2), a(3), a(4), a(6)], [lp, 0n, 0n, BigInt(relay), 0n]);
  assert.equal(a(5), BigInt(SECS + 900));
});
await check('TAC tips are kept the same way: unwrap, then the pool gives back both sides', async () => {
  const one = feeSetup({ held: { tac: E18 / 10n } }), r = await step(one);
  assert.equal(r.step, 'unwrap', r.why); assert.deepEqual(one.to, [TACW]);
  assert.equal(wordsOf(sentData(one, r))(0), E18 / 10n);
  const two = feeSetup({ held: { tacLp: E18 } }), x = await step(two);
  assert.equal(x.step, 'withdraw', x.why); assert.deepEqual(two.to, [TAC_POOL]);
  const d = sentData(two, x), a = wordsOf(d);
  assert.equal(d.slice(0, 10), '0xe39b0eb5', 'removeLiquidity(uint256,uint256,uint256,address)');
  assert.deepEqual([a(0), a(1), a(2), a(3)], [E18, 0n, 0n, BigInt(relay)]);
});
await check('PEPE tips are sold for ETH through the PEPE zap, never under what the pair has been worth', async () => {
  const s = feeSetup({ held: { pepe: PEPE_HELD } }), r = await step(s);
  assert.equal(r.step, 'sell', r.why); assert.deepEqual(s.to, [PEPE_ZAP]);
  const d = sentData(s, r), a = wordsOf(d);
  assert.equal(d.slice(0, 10), '0xaf2f487e', 'zapOutWithPermit');
  assert.deepEqual([a(0), a(1), a(2)], [PEPE_HELD, 1n, BigInt(relay)]);
  assert.ok(a(3) >= PEPE_WORTH * 9900n / 10000n && a(3) <= PEPE_WORTH, `${a(3)}`);
  const pushed = feeSetup({ held: { pepe: PEPE_HELD }, quote: PEPE_WORTH * 96n / 100n });
  assert.equal((await step(pushed)).go, false); assert.equal(pushed.sent.length, 0);
});
await check('BOLD tips are sold for ETH through Uniswap, at no less than 98% of Chainlink\'s price', async () => {
  const s = feeSetup({ held: { bold: BOLD_HELD } }), r = await step(s);
  assert.equal(r.step, 'sell', r.why); assert.deepEqual(s.to, [V3_ROUTER]);
  const d = sentData(s, r);
  assert.equal(d.slice(0, 10), '0x5ae401dc', 'multicall(uint256,bytes[])');
  for (const sel of ['f3995c67', 'b858183f', '49404b7c']) assert.ok(d.includes(sel), sel);   // selfPermit, exactInput, unwrapWETH9
  assert.ok(d.includes(BOLD.slice(2) + '0001f4' + 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' + '0001f4' + WETH.slice(2)), 'BOLD, USDC, WETH');
  assert.ok(d.includes(w(BOLD_WORTH * 9800n / 10000n)), 'the least it takes');
});
await check('one step a pass, a half-done pull first, and none while a completion is in flight', async () => {
  const s = feeSetup({ held: { spx: HELD, tacLp: E18, pepe: PEPE_HELD, bold: BOLD_HELD } });
  const r = await step(s);
  assert.equal(`${r.sym} ${r.step}`, 'TAC withdraw');
  assert.equal(s.sent.length, 1);
  assert.match((await s.h.sweep()).why, /in flight/);
  const busy = feeSetup({ held: { spx: HELD } });
  assert.equal((await busy.post(call({ tip: BigInt((await busy.ask('GET', '/tide-move/quote')).body.tip) * 2n }))).body.state, 'sent');
  assert.match((await step(busy)).why, /in flight/);
  assert.equal(busy.sent.length, 1, 'only the completion was sent');
});
await check('nothing moves for tips under the floor, or worth less than twenty times the gas', async () => {
  const low = feeSetup({ held: { spx: HELD, bold: BOLD_HELD }, env: { TIDE_MOVE_SWEEP_MIN_WEI: String(BOLD_WORTH * 2n) } });
  const r = await step(low);
  assert.equal(r.go, false); assert.match(r.why, /SPX: the tips are worth \d+ wei, under/); assert.match(r.why, /BOLD: the tips are worth/);
  assert.equal(low.sent.length, 0);
  const plan = await planSweep({ call: (to, data) => feeSetup({ held: { pepe: PEPE_HELD } }).rpc('eth_call', [{ to, data }]),
    relay: '0x' + '11'.repeat(20), zap: PEPE_ZAP, fair: async () => 6n * 10n ** 14n, gas: async () => ({ base: 20_000n * GWEI, prio: GWEI }) });
  assert.equal(plan.go, false); assert.match(plan.why, /twentieth/);
});
console.log(`\n${n} checks passed`);
