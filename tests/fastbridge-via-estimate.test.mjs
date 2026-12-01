// What the Bitcoin market pays now for the TAC a refusal names (dapp/fast/via-estimate.js): the bids that fill by themselves are taken best price first, a partial fill is said as one,
// no bid is said as none, a read that fails says nothing, and the dollar figure is left out when the price cannot be read. The network is a stub: the bids are shaped as the API gives them.
//   node tests/fastbridge-via-estimate.test.mjs        (Node 22)
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx);
  return next(spec, ctx);
}`));
import assert from 'node:assert/strict';
const { sellEstimate } = await import('../dapp/fast/via-estimate.js');
const { estimateText } = await import('../dapp/fast/via-sats.js');

let ran = 0, passed = 0;
async function test(name, fn) { ran++; try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; } }
const TAC = 10n ** 8n, NOW = 1_800_000_000, FAR = NOW + 40 * 86400;
// a bid that takes part fills: `tac` TAC for `sats` in all (so sats / tac a TAC), taken from 1 TAC up, filled by the watchtower unless `auto` is false
const bid = (id, tac, sats, { auto = true, min = TAC } = {}) => ({ bid_id: id.repeat(32).slice(0, 32), asset_id: 'ab'.repeat(32), network: 'mainnet', amount: String(BigInt(tac) * TAC), remaining_amount: String(BigInt(tac) * TAC), min_fill_amount: String(min), price_sats: sats, expiry: FAR, created_at: NOW - 100, buyer_pubkey: '02' + 'cd'.repeat(32), watchtower: auto });
const net = ({ bids = [], bidsStatus = 200, price = { USD: 60000 }, priceFails = false, fails = false } = {}) => async (url) => {
  if (String(url).includes('/bid-intents')) { if (fails) throw new Error('offline'); return new Response(JSON.stringify({ count: bids.length, intents: bids }), { status: bidsStatus }); }
  if (priceFails) throw new Error('offline');
  return new Response(JSON.stringify(price), { status: 200 });
};
const est = (units, o) => sellEstimate({ units: BigInt(units) * TAC, fetchImpl: net(o), now: () => NOW });

await test('a bid that takes it all: the sats, that it is all of it, and the dollars at the price of the day', async () => {
  const e = await est(10, { bids: [bid('a', 50, 100_000)] });            // 2,000 sats a TAC
  assert.equal(e.whole, true); assert.equal(e.sats, 20_000); assert.equal(e.filledUnits, 10n * TAC);
  assert.ok(Math.abs(e.usd - 20_000 / 1e8 * 60000) < 1e-9, 'the dollars are the sats at the BTC price');
});

await test('the best price is taken first, and then the next', async () => {
  const e = await est(10, { bids: [bid('a', 4, 4 * 1000), bid('b', 4, 4 * 2000), bid('c', 50, 50 * 500)] });
  assert.equal(e.whole, true); assert.equal(e.sats, 4 * 2000 + 4 * 1000 + 2 * 500, 'the 2,000 bid, then the 1,000 bid, then 500 for what is left');
});

await test('bids that take only part are a partial: how much, and for how many sats', async () => {
  const e = await est(10, { bids: [bid('a', 4, 8000)] });
  assert.equal(e.whole, false); assert.equal(e.filledUnits, 4n * TAC); assert.equal(e.sats, 8000);
});

await test('no bid, or only bids nobody fills by themselves, is none; so is an amount under the smallest a bid takes', async () => {
  assert.deepEqual(await est(10, { bids: [] }), { none: true });
  assert.deepEqual(await est(10, { bids: [bid('a', 50, 100_000, { auto: false })] }), { none: true }, 'a manual bid is not counted, as in the market\'s own sell ticket');
  assert.deepEqual(await sellEstimate({ units: 1000n, fetchImpl: net({ bids: [bid('a', 50, 100_000)] }), now: () => NOW }), { none: true });
});

await test('a read that fails, a bad answer or a bad amount says nothing (null), and a price that cannot be read only leaves out the dollars', async () => {
  assert.equal(await est(10, { fails: true }), null);
  assert.equal(await est(10, { bidsStatus: 502 }), null);
  assert.equal(await sellEstimate({ units: 10n * TAC, fetchImpl: async () => new Response('not json', { status: 200 }), now: () => NOW }), null);
  assert.equal(await sellEstimate({ units: 'x', fetchImpl: net(), now: () => NOW }), null);
  assert.equal(await sellEstimate({ units: 0n, fetchImpl: net(), now: () => NOW }), null);
  const e = await est(10, { bids: [bid('a', 50, 100_000)], priceFails: true });
  assert.equal(e.sats, 20_000); assert.ok(!('usd' in e), 'no dollars when the price is unread');
  const bad = await est(10, { bids: [bid('a', 50, 100_000)], price: { USD: 'lots' } }); assert.ok(!('usd' in bad));
});

await test('the sentence is calm: what the market pays, that it moves, and the way to ask for more; it never speaks of a loss, a percentage or a warning', () => {
  const fmt = (v) => (Number(v) / 1e8).toFixed(2);
  const all = estimateText({ sats: 28740, filledUnits: 3592592774n, whole: true, usd: 17.42 }, { fmtTac: fmt });
  assert.match(all, /would take all of it for about 28,740 sats \(about \$17\.42\), and that moves with the market/);
  assert.match(all, /List it at a price of your own on the Bitcoin market, and it sells when a buyer agrees/);
  const part = estimateText({ sats: 8000, filledUnits: 4n * TAC, whole: false }, { fmtTac: fmt });
  assert.match(part, /would take 4\.00 TAC of it for about 8,000 sats\./); assert.ok(!/\(about \$/.test(part), 'no dollars when there are none');
  const none = estimateText({ none: true }); assert.match(none, /No buyer is waiting for this amount just now/); assert.match(none, /price of your own/);
  assert.equal(estimateText(null), '', 'when the bids cannot be read nothing is said');
  assert.match(estimateText({ sats: 5, filledUnits: 1n, whole: true, usd: 0.0031 }), /about \$0\.003\)/, 'a small dollar figure keeps its places');
  for (const t of [all, part, none]) assert.ok(!/%|loss|lose|only|warning|careful|beware|worse|less than|discount|haircut|risk/i.test(t), `calm: ${t}`);
});

console.log(`\n${passed}/${ran} via-estimate checks passed`);
process.exit(process.exitCode || 0);
