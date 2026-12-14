#!/usr/bin/env node
// dapp/evm-dutch-orders.js (and the counterparty on dapp/evm-limit-orders.js) against a mainnet fork, with the real Dutchboard, Swapboard, order
// adapter and zRouter: a descending TAC sell placed and read back, its price falling with the chain's clock, bought in two parts; a climbing ETH
// bid placed and sold into; both cancelled with the escrow returning; a private order that only its named address can fill; and the best-price plan
// across both boards, run leg by leg against what it said.
//   anvil --fork-url <mainnet rpc> --port 8549 &  FORK=http://127.0.0.1:8549 node --import ./tests/register-site-loader.mjs tests/evm-dutch-orders-fork.mjs
import assert from 'node:assert/strict';
import { buildPlaceOrder, readTacOrders, SWAPBOARD, ZROUTER } from '../dapp/evm-limit-orders.js';
import {
  DUTCHBOARD, TAC_ERC20, WETH, E18, curveLegs, buildPlaceCurve, buildDutchCancel, buildDutchFill, encTakeFor, decTakeFor, readDutchListings, dutchRow, swapRow,
  priceAt, bestPlan, canTake, visibleTo, topOfBook, buildSwapFill,
} from '../dapp/evm-dutch-orders.js';
import { encQuoteFill, decQuoteFill } from '../dapp/evm-limit-orders.js';

const FORK = process.env.FORK;
if (!FORK) { console.log('FORK not set — skipping'); process.exit(0); }
let rid = 0;
const rpc = async (method, params = []) => {
  const r = await (await fetch(FORK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method, params }) })).json();
  if (r.error) throw Object.assign(new Error(r.error.message), { data: r.error.data });
  return r.result;
};
const ethCall = (to, data, from) => rpc('eth_call', [{ to, data, from }, 'latest']);
const hex = (v) => '0x' + BigInt(v).toString(16);
const pad = (a) => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const ZERO = '0x0000000000000000000000000000000000000000';
// fresh accounts every run, so a fork that already holds an earlier run's orders gives the same answers
const run = Math.floor(Math.random() * 0xfffff).toString(16).padStart(5, '0');
const acct = (n) => `0x${'0'.repeat(34)}${run}${n}`;
const MAKER = acct(1), TAKER = acct(2), OTHER = acct(3);
const tacBal = async (a) => BigInt(await ethCall(TAC_ERC20, '0x70a08231' + pad(a)));
const wethBal = async (a) => BigInt(await ethCall(WETH, '0x70a08231' + pad(a)));
const ethBal = async (a) => BigInt(await rpc('eth_getBalance', [a, 'latest']));
const chainNow = async () => Number(BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp));
async function send(to, data, value = 0n, from = MAKER, { expectRevert = null } = {}) {
  if (expectRevert) {
    let err = null;
    try { await rpc('eth_estimateGas', [{ from, to, data, value: hex(value) }]); } catch (e) { err = e; }
    assert.ok(err, `a call to ${to} should revert`);
    assert.ok(String(err.data || '').startsWith(expectRevert), `it reverts with ${expectRevert}, not ${err.data || err.message}`);
    return null;
  }
  const hash = await rpc('eth_sendTransaction', [{ from, to, data, value: hex(value), gas: '0x3d0900' }]);
  let rcpt = null;
  for (let i = 0; i < 60 && !rcpt; i++) { rcpt = await rpc('eth_getTransactionReceipt', [hash]); if (!rcpt) await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(rcpt.status, '0x1', `tx to ${to} reverted`);
  return rcpt;
}
const approve = (token, spender, amount, from) => send(token, '0x095ea7b3' + pad(spender) + pad(hex(amount)), 0n, from);
const placeTx = async (b, from) => { if (b.approval) await approve(b.approval.token, b.approval.spender, b.approval.amount, from); return send(b.to, b.data, b.value, from); };
const advance = async (secs) => { await rpc('evm_increaseTime', [secs]); await rpc('evm_mine', []); };

for (const a of [MAKER, TAKER, OTHER]) { await rpc('anvil_setBalance', [a, hex(100n * E18)]); await rpc('anvil_impersonateAccount', [a]); }
const TAC_SOURCE = '0x0155358241411dB868BA714aE7c83A27087e3D6E';
await rpc('anvil_impersonateAccount', [TAC_SOURCE]); await rpc('anvil_setBalance', [TAC_SOURCE, hex(E18)]);
// what the steps below use, lent from the pool's reserve (the fork's own state): the maker sells up to 2,300 TAC, the taker sells 500 into a bid
for (const [a, n] of [[MAKER, 2500n], [TAKER, 800n]]) await send(TAC_ERC20, '0xa9059cbb' + pad(a) + pad(hex(n * E18)), 0n, TAC_SOURCE);

const readAll = async () => {
  const [d, s] = await Promise.all([readDutchListings({ ethCall }), readTacOrders({ ethCall })]);
  const t = await chainNow();
  return { t, dutch: d.rows.map((l) => dutchRow(l, l.kind, t)), swap: s.rows.map((o) => swapRow(o, t)).filter(Boolean) };
};
const mine = (rows, who) => rows.filter((r) => r.maker.toLowerCase() === who.toLowerCase());

// ── 1. a descending sell: 1000 TAC from 0.0010 down to 0.0004 ETH each over a day ───────────────────────────
{
  const legs = curveLegs({ side: 'sell', amount: 1000n * E18, fromE18: 10n ** 15n, toE18: 4n * 10n ** 14n });
  assert.equal(legs.startPrice, 1n * E18, 'start total is 1 ETH');
  assert.equal(legs.endPrice, 4n * 10n ** 17n, 'end total is 0.4 ETH');
  assert.throws(() => curveLegs({ side: 'sell', amount: 1000n * E18, fromE18: 4n * 10n ** 14n, toE18: 10n ** 15n }), /falls/);
  const t0 = await chainNow();
  const built = buildPlaceCurve({ account: MAKER, side: 'sell', sell: legs.sell, startPrice: legs.startPrice, endPrice: legs.endPrice, durationSecs: 86400, expirySecs: 7 * 86400, now: t0 });
  assert.deepEqual(built.approval, { token: TAC_ERC20, spender: ZROUTER, amount: 1000n * E18 });
  const tac0 = await tacBal(MAKER);
  await placeTx(built, MAKER);
  assert.equal(await tacBal(MAKER), tac0 - 1000n * E18, 'the TAC is escrowed');

  let { t, dutch } = await readAll();
  let row = mine(dutch, MAKER)[0];
  assert.ok(row, 'the order is on the board');
  assert.equal(row.kind, 'sell'); assert.equal(row.remaining, 1000n * E18); assert.equal(row.raw.duration, 86400n);
  assert.equal(row.raw.startPrice, legs.startPrice); assert.equal(row.raw.endPrice, legs.endPrice);
  assert.equal(row.curve.from, 10n ** 15n); assert.equal(row.curve.to, 4n * 10n ** 14n);
  assert.ok(row.priceNow <= 10n ** 15n && row.priceNow > 9n * 10n ** 14n, 'it opens at the start price');
  assert.ok(row.raw.expiry > 0n, 'the hard stop is set');
  // the board's own price agrees with ours at the chain's clock
  const onchain = BigInt(await ethCall(DUTCHBOARD, '0xb9186d7d' + pad(row.id)));
  assert.equal(onchain, priceAt(row.raw, t), 'priceAt is the board price');

  // time passes: half a day and the price is the midpoint
  await advance(43200);
  ({ t, dutch } = await readAll()); row = mine(dutch, MAKER)[0];
  const mid = BigInt(await ethCall(DUTCHBOARD, '0xb9186d7d' + pad(row.id)));
  assert.equal(priceAt(row.raw, await chainNow()), mid, 'the curve matches the chain after time moves');
  assert.ok(mid < legs.startPrice && mid > legs.endPrice, 'and it is between the two ends');

  // a buyer takes part of it: spend 0.2 ETH
  const tk = decTakeFor(await ethCall(DUTCHBOARD, encTakeFor(row.id, 2n * 10n ** 17n)));
  assert.ok(tk && tk.cost <= 2n * 10n ** 17n && tk.take > 0n);
  const fill = buildDutchFill({ row, take: tk.take, maxCost: tk.cost, to: TAKER });
  assert.equal(fill.value, tk.cost);
  const [takerTac0, makerEth0, takerEth0] = [await tacBal(TAKER), await ethBal(MAKER), await ethBal(TAKER)];
  await send(fill.to, fill.data, fill.value, TAKER);
  assert.equal(await tacBal(TAKER), takerTac0 + tk.take, 'the buyer got the TAC');
  assert.ok((await ethBal(MAKER)) - makerEth0 === tk.cost, 'exactly the cost, in raw ETH');
  assert.ok(takerEth0 - (await ethBal(TAKER)) < tk.cost + 5n * 10n ** 15n, 'the buyer paid no more than the cost and gas');
  // the rest, then the leftover is read as partly filled
  ({ dutch } = await readAll()); row = mine(dutch, MAKER)[0];
  assert.equal(row.remaining, 1000n * E18 - tk.take); assert.ok(row.filledBps > 0);

  // cancel returns the unsold TAC
  const tacBefore = await tacBal(MAKER);
  const c = buildDutchCancel({ id: row.id, row });
  assert.equal(c.unwrap, false);
  await send(c.to, c.data, 0n, MAKER);
  assert.equal(await tacBal(MAKER), tacBefore + row.remaining, 'the unsold TAC came back');
  ({ dutch } = await readAll()); assert.equal(mine(dutch, MAKER).length, 0, 'and the order left the board');
  console.log('ok 1 descending sell: placed, read, priced by the clock, part-filled, cancelled');
}

// ── 2. a climbing bid: 2 ETH offered for TAC, asking 2000 TAC at first and 1000 by the end (0.001 → 0.002 ETH each) ──
{
  const legs = curveLegs({ side: 'buy', amount: 2n * E18, fromE18: 10n ** 15n, toE18: 2n * 10n ** 15n });
  assert.equal(legs.startPrice, 2000n * E18); assert.equal(legs.endPrice, 1000n * E18);
  assert.throws(() => curveLegs({ side: 'buy', amount: E18, fromE18: 2n * 10n ** 15n, toE18: 10n ** 15n }), /climbs/);
  const t0 = await chainNow();
  const built = buildPlaceCurve({ account: MAKER, side: 'buy', sell: legs.sell, startPrice: legs.startPrice, endPrice: legs.endPrice, durationSecs: 86400, now: t0 });
  assert.equal(built.approval, null); assert.equal(built.value, 2n * E18);
  const eth0 = await ethBal(MAKER);
  await placeTx(built, MAKER);
  assert.ok(eth0 - (await ethBal(MAKER)) >= 2n * E18, 'the ETH is escrowed');
  let { dutch } = await readAll();
  let row = mine(dutch, MAKER)[0];
  assert.ok(row && row.kind === 'buy', 'it reads as a bid');
  assert.equal(row.curve.from, 10n ** 15n); assert.equal(row.curve.to, 2n * 10n ** 15n);
  assert.ok(row.priceNow >= 10n ** 15n && row.priceNow < 11n * 10n ** 14n, 'the bid opens near its low price');
  await advance(43200);
  ({ dutch } = await readAll()); row = mine(dutch, MAKER)[0];
  // the TAC asked falls in a straight line (2000 → 1000), so at the half-way point it is 1500 TAC for 2 ETH: 0.001333 ETH each, not the midpoint of the two prices
  assert.ok(row.priceNow > 13n * 10n ** 14n && row.priceNow < 137n * 10n ** 13n, 'half a day later the bid has climbed to 2/1500 ETH per TAC');
  // a seller of TAC takes 0.5 ETH of it, paying TAC
  const pay = decTakeFor(await ethCall(DUTCHBOARD, encTakeFor(row.id, 500n * E18)));       // the most ETH of the lot that 500 TAC buys
  assert.ok(pay && pay.cost <= 500n * E18);
  const fill = buildDutchFill({ row, take: pay.take, maxCost: pay.cost, to: TAKER });
  assert.equal(fill.value, 0n); assert.deepEqual(fill.approval, { token: TAC_ERC20, spender: DUTCHBOARD, amount: pay.cost });
  await approve(fill.approval.token, fill.approval.spender, fill.approval.amount, TAKER);
  const [tac1, weth1, makerTac1] = [await tacBal(TAKER), await wethBal(TAKER), await tacBal(MAKER)];
  await send(fill.to, fill.data, 0n, TAKER);
  // the bid's price keeps sliding while the transaction waits for its block, so what is paid is the quote or a little less, never more
  const paid = tac1 - (await tacBal(TAKER));
  assert.ok(paid <= pay.cost && paid >= (pay.cost * 999n) / 1000n, `the seller paid the TAC (${paid} of at most ${pay.cost})`);
  assert.equal((await wethBal(TAKER)) - weth1, pay.take, 'and received the ETH as WETH');
  assert.equal((await tacBal(MAKER)) - makerTac1, paid, 'the bidder received exactly what the seller paid');
  // cancel unwraps the unfilled ETH
  ({ dutch } = await readAll()); row = mine(dutch, MAKER)[0];
  const c = buildDutchCancel({ id: row.id, row }); assert.equal(c.unwrap, true);
  const eth1 = await ethBal(MAKER);
  await send(c.to, c.data, 0n, MAKER);
  assert.ok((await ethBal(MAKER)) - eth1 > row.remaining - 5n * 10n ** 15n, 'the unfilled ETH came back as ETH');
  console.log('ok 2 climbing bid: placed, climbed, sold into for WETH, cancelled to ETH');
}

// ── 3. a private order: only the named address can take it ──────────────────────────────────────────────
{
  assert.throws(() => buildPlaceOrder({ account: MAKER, side: 'sell', sell: E18, want: E18, counterparty: MAKER }), /yourself/);
  assert.throws(() => buildPlaceOrder({ account: MAKER, side: 'sell', sell: E18, want: E18, counterparty: '0x12' }), /address/);
  const now = await chainNow();
  const b = buildPlaceOrder({ account: MAKER, side: 'sell', sell: 500n * E18, want: 3n * 10n ** 17n, partial: false, expirySecs: 86400, now, counterparty: TAKER });
  await placeTx(b, MAKER);
  const { swap } = await readAll();
  const row = mine(swap, MAKER)[0];
  assert.ok(row && row.private && row.counterparty.toLowerCase() === TAKER.toLowerCase(), 'it reads back private to the taker');
  assert.equal(visibleTo(row, OTHER), false); assert.equal(visibleTo(row, TAKER), true); assert.equal(visibleTo(row, MAKER), true);
  assert.equal(canTake(row, OTHER), false); assert.equal(canTake(row, TAKER), true); assert.equal(canTake(row, MAKER), false);
  assert.equal(topOfBook([row], OTHER).ask, null, 'a stranger sees no price from it');
  const fill = buildSwapFill({ order: row.raw, pay: row.eth, get: row.tac, now: await chainNow() });
  await send(fill.to, fill.data, fill.value, OTHER, { expectRevert: '0x29771497' });       // NotCounterparty
  const tac1 = await tacBal(TAKER);
  await send(fill.to, fill.data, fill.value, TAKER);
  assert.equal((await tacBal(TAKER)) - tac1, 500n * E18, 'the named address filled it');
  console.log('ok 3 private order: a stranger is refused, the named address fills it');
}

// ── 4. the best price across both boards ────────────────────────────────────────────────────────────────
{
  const t0 = await chainNow();
  // a fixed sell at 0.0006 ETH, a Dutch sell now at about 0.0005, and a dearer Dutch sell at 0.0009
  await placeTx(buildPlaceOrder({ account: MAKER, side: 'sell', sell: 400n * E18, want: 24n * 10n ** 16n, partial: true, expirySecs: 86400, now: t0 }), MAKER);
  const lo = curveLegs({ side: 'sell', amount: 600n * E18, fromE18: 5n * 10n ** 14n, toE18: 4n * 10n ** 14n });
  await placeTx(buildPlaceCurve({ account: MAKER, side: 'sell', sell: lo.sell, startPrice: lo.startPrice, endPrice: lo.endPrice, durationSecs: 3600, now: t0 }), MAKER);
  const hi = curveLegs({ side: 'sell', amount: 300n * E18, fromE18: 9n * 10n ** 14n, toE18: 8n * 10n ** 14n });
  await placeTx(buildPlaceCurve({ account: MAKER, side: 'sell', sell: hi.sell, startPrice: hi.startPrice, endPrice: hi.endPrice, durationSecs: 3600, now: t0 }), MAKER);

  const { dutch, swap } = await readAll();
  const rows = [...dutch, ...swap].filter((r) => r.maker.toLowerCase() === MAKER.toLowerCase());
  assert.equal(rows.length, 3);
  const plan = bestPlan({ rows, side: 'buy', budget: 45n * 10n ** 16n, me: TAKER });   // 0.45 ETH
  assert.equal(plan.legs[0].row.board, 'dutch', 'the cheapest ask is the Dutch one');
  assert.ok(plan.legs[0].row.priceNow <= plan.legs[1].row.priceNow, 'legs go cheapest first');
  assert.equal(plan.legs[1].row.board, 'swap', 'then the fixed order');
  assert.ok(plan.spent <= 45n * 10n ** 16n);
  // run the plan: ask each board for the leg's exact amounts, then fill
  const tac0 = await tacBal(TAKER);
  let got = 0n;
  for (const leg of plan.legs) {
    const r = leg.row;
    if (r.board === 'dutch') {
      const q = decTakeFor(await ethCall(DUTCHBOARD, encTakeFor(r.id, leg.pay)));
      assert.ok(q, 'the board prices the leg');
      const f = buildDutchFill({ row: r, take: q.take, maxCost: q.cost, to: TAKER });
      await send(f.to, f.data, f.value, TAKER); got += q.take;
    } else {
      const q = decQuoteFill(await ethCall(SWAPBOARD, encQuoteFill(r.id, leg.pay)));
      assert.ok(q, 'the board prices the leg');
      const f = buildSwapFill({ order: r.raw, pay: q.pay, get: q.get, now: await chainNow() });
      await send(f.to, f.data, f.value, TAKER); got += q.get;
    }
  }
  assert.equal((await tacBal(TAKER)) - tac0, got, 'the TAC the legs said they would get is the TAC that arrived');
  assert.ok(got >= plan.got * 99n / 100n, 'and it is within a percent of the plan (the Dutch price only fell)');
  console.log(`ok 4 best price: ${plan.legs.length} legs across both boards, ${got / E18} TAC for the plan's ${plan.got / E18}`);
}
console.log('all fork checks passed');
