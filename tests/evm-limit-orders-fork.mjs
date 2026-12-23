#!/usr/bin/env node
// dapp/evm-limit-orders.js against a mainnet fork: a TAC sell order and an ETH buy order are
// placed through zRouter and the order adapter, read back off the Swapboard with the amounts
// typed, then cancelled and the escrow returns (TAC as TAC, an ETH-side order as ETH).
//   anvil --fork-url <mainnet rpc> --port 8549 &  FORK=http://127.0.0.1:8549 node tests/evm-limit-orders-fork.mjs
import assert from 'node:assert/strict';
import {
  SWAPBOARD, ZROUTER, buildPlaceOrder, buildCancel, readTacOrders, readInitial, filledBps, legsFromPrice,
  buildFill, encQuoteFill, decQuoteFill,
} from '../dapp/evm-limit-orders.js';
import { TAC_ERC20 } from '../dapp/evm-trade-venues.js';

const FORK = process.env.FORK;
if (!FORK) { console.log('FORK not set — skipping'); process.exit(0); }
let id = 0;
const rpc = async (method, params = []) => {
  const r = await (await fetch(FORK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) })).json();
  if (r.error) throw Object.assign(new Error(r.error.message), { data: r.error.data });
  return r.result;
};
const call = (to, data, from) => rpc('eth_call', [{ to, data, from }, 'latest']);
const ethCall = (to, data) => call(to, data);
const receiptOf = async (h) => { for (let i = 0; i < 50; i++) { const r = await rpc('eth_getTransactionReceipt', [h]); if (r) return r; await new Promise((x) => setTimeout(x, 100)); } throw new Error('no receipt for ' + h); };
const hex = (v) => '0x' + BigInt(v).toString(16);
const pad = (a) => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const E18 = 10n ** 18n;

const ME = '0x00000000000000000000000000000000000d0e01';
const tacBal = async (a) => BigInt(await call(TAC_ERC20, '0x70a08231' + pad(a)));
const ethBal = async (a) => BigInt(await rpc('eth_getBalance', [a, 'latest']));
async function send(to, data, value = 0n, from = ME) {
  const hash = await rpc('eth_sendTransaction', [{ from, to, data, value: hex(value), gas: '0x2dc6c0' }]);
  let rcpt = null;
  for (let i = 0; i < 40 && !rcpt; i++) { rcpt = await rpc('eth_getTransactionReceipt', [hash]); if (!rcpt) await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(rcpt.status, '0x1', `tx to ${to} reverted`);
  return rcpt;
}

await rpc('anvil_setBalance', [ME, hex(100n * E18)]);
await rpc('anvil_impersonateAccount', [ME]);
// TAC for the test account: lent by the Precision pool's reserve (the fork's own state, not live)
const TAC_SOURCE = '0x0155358241411dB868BA714aE7c83A27087e3D6E';
await rpc('anvil_impersonateAccount', [TAC_SOURCE]);
await rpc('anvil_setBalance', [TAC_SOURCE, hex(E18)]);
await send(TAC_ERC20, '0xa9059cbb' + pad(ME) + pad(hex(5000n * E18)), 0n, TAC_SOURCE);
const tac0 = await tacBal(ME);
assert.ok(tac0 >= 1000n * E18, 'test account holds TAC');

const before = (await readTacOrders({ ethCall })).rows.length;
const now = Number((BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp)));

// 1. sell 1000 TAC at 0.0004 ETH each (0.4 ETH)
const price = 4n * 10n ** 14n;
const sellLegs = legsFromPrice({ side: 'sell', amount: 1000n * E18, priceE18: price });
assert.equal(sellLegs.want, 4n * 10n ** 17n);
const sellOrder = buildPlaceOrder({ account: ME, side: 'sell', ...sellLegs, partial: true, expirySecs: 86400, now });
assert.deepEqual(sellOrder.approval, { token: TAC_ERC20, spender: ZROUTER, amount: 1000n * E18 });
await send(TAC_ERC20, '0x095ea7b3' + pad(ZROUTER) + pad(hex(sellOrder.approval.amount)));
await send(sellOrder.to, sellOrder.data, sellOrder.value);
assert.equal(await tacBal(ME), tac0 - 1000n * E18, 'TAC escrowed');

// 2. buy: spend 0.05 ETH at 0.0002 ETH per TAC (250 TAC), no expiry, all-or-nothing
const buyLegs = legsFromPrice({ side: 'buy', amount: 5n * 10n ** 16n, priceE18: 2n * 10n ** 14n });
assert.equal(buyLegs.want, 250n * E18);
const buyOrder = buildPlaceOrder({ account: ME, side: 'buy', ...buyLegs, partial: false, expirySecs: 0, now });
assert.equal(buyOrder.value, 5n * 10n ** 16n);
const eth1 = await ethBal(ME);
await send(buyOrder.to, buyOrder.data, buyOrder.value);
assert.ok(eth1 - (await ethBal(ME)) >= 5n * 10n ** 16n, 'ETH escrowed');

// 3. both are on the board with the typed terms
const book = await readTacOrders({ ethCall });
assert.equal(book.rows.length, before + 2);
const mine = book.rows.filter((o) => o.maker.toLowerCase() === ME);
assert.equal(mine.length, 2);
const s = mine.find((o) => o.kind === 'sell'), b = mine.find((o) => o.kind === 'buy');
assert.equal(s.tac, 1000n * E18); assert.equal(s.eth, 4n * 10n ** 17n); assert.equal(s.priceE18, price);
assert.equal(s.partial, true); assert.equal(s.expiry, sellOrder.expiry);
assert.equal(b.tac, 250n * E18); assert.equal(b.eth, 5n * 10n ** 16n); assert.equal(b.priceE18, 2n * 10n ** 14n);
assert.equal(b.partial, false); assert.equal(b.expiry, 0n);
assert.equal(await readInitial({ ethCall, id: s.id }), s.aB);
assert.equal(filledBps(s.aB, s.aB), 0);

// 4. cancel both: TAC comes back as TAC, the ETH-side order as ETH
await send(...(({ to, data }) => [to, data])(buildCancel({ id: s.id, order: s })));
assert.equal(await tacBal(ME), tac0, 'sell escrow returned');
const eth2 = await ethBal(ME);
const cb = buildCancel({ id: b.id, order: b });
assert.equal(cb.unwrap, true);
await send(cb.to, cb.data);
assert.ok((await ethBal(ME)) - eth2 > 4n * 10n ** 16n, 'buy escrow returned as ETH');
assert.equal((await readTacOrders({ ethCall })).rows.filter((o) => o.maker.toLowerCase() === ME).length, 0);

// 5. partial fills: a taker takes a quarter of a partial order straight off the board
const WETH_A = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', TAKER = '0x00000000000000000000000000000000000d0e02';
const wethBal = async (a) => BigInt(await call(WETH_A, '0x70a08231' + pad(a)));
await rpc('anvil_setBalance', [TAKER, hex(10n * E18)]);
await rpc('anvil_impersonateAccount', [TAKER]);
await send(WETH_A, '0xd0e30db0', 2n * E18, TAKER);                                  // wrap 2 ETH
await send(WETH_A, '0x095ea7b3' + pad(SWAPBOARD) + pad(hex(2n * E18)), 0n, TAKER);  // allow the board
const fill = (id, pay, get) => '0x9d136c7f' + pad(hex(id)) + pad(hex(BigInt(now) + 3600n)) + pad(hex(pay)) + pad(hex(get)) + pad('0x0');

const partialOrder = buildPlaceOrder({ account: ME, side: 'sell', sell: 1000n * E18, want: 4n * 10n ** 17n, partial: true, expirySecs: 86400, now });
await send(TAC_ERC20, '0x095ea7b3' + pad(ZROUTER) + pad(hex(1000n * E18)));
await send(partialOrder.to, partialOrder.data, 0n);
const p0 = (await readTacOrders({ ethCall })).rows.find((o) => o.maker.toLowerCase() === ME);
const meWeth0 = await wethBal(ME), takerTac0 = await tacBal(TAKER);
await send(SWAPBOARD, fill(p0.id, 10n ** 17n, 250n * E18), 0n, TAKER);                // 0.1 WETH for 250 TAC
const p1 = (await readTacOrders({ ethCall })).rows.find((o) => o.id === p0.id);
assert.ok(p1, 'a partly filled order stays live');
assert.equal(p1.aA, 750n * E18); assert.equal(p1.aB, 3n * 10n ** 17n);
assert.equal(p1.priceE18, price, 'the price does not move as it fills');
assert.equal(await readInitial({ ethCall, id: p0.id }), 4n * 10n ** 17n, 'initial() keeps the opening amount');
assert.equal(filledBps(await readInitial({ ethCall, id: p0.id }), p1.aB), 2500, 'a quarter filled');
assert.equal(await tacBal(TAKER) - takerTac0, 250n * E18, 'taker received the TAC');
console.log('  maker WETH received per fill:', (await wethBal(ME) - meWeth0) / 10n ** 15n, 'finney (0.1 ETH = 100)');
// a second fill takes more; asking for more than is left reverts
await send(SWAPBOARD, fill(p0.id, 10n ** 17n, 250n * E18), 0n, TAKER);
assert.equal((await readTacOrders({ ethCall })).rows.find((o) => o.id === p0.id).aA, 500n * E18);
const bad = await rpc('eth_sendTransaction', [{ from: TAKER, to: SWAPBOARD, data: fill(p0.id, 3n * 10n ** 17n, 750n * E18), gas: '0x2dc6c0' }]);
assert.equal((await receiptOf(bad)).status, '0x0', 'over-filling reverts');
// cancelling after fills returns only the TAC that is left
const tacBefore = await tacBal(ME);
await send(...(({ to, data }) => [to, data])(buildCancel({ id: p0.id, order: p1 })));
assert.equal(await tacBal(ME) - tacBefore, 500n * E18, 'cancel returns the unfilled remainder');

// 6. an all-or-nothing order refuses a part-fill but accepts the whole
const wholeOrder = buildPlaceOrder({ account: ME, side: 'sell', sell: 400n * E18, want: 16n * 10n ** 16n, partial: false, expirySecs: 0, now });
await send(TAC_ERC20, '0x095ea7b3' + pad(ZROUTER) + pad(hex(400n * E18)));
await send(wholeOrder.to, wholeOrder.data, 0n);
const w0 = (await readTacOrders({ ethCall })).rows.find((o) => o.maker.toLowerCase() === ME);
assert.equal(w0.partial, false);
const part = await rpc('eth_sendTransaction', [{ from: TAKER, to: SWAPBOARD, data: fill(w0.id, 4n * 10n ** 16n, 100n * E18), gas: '0x2dc6c0' }]);
assert.equal((await receiptOf(part)).status, '0x0', 'a whole-only order refuses a part-fill');
await send(SWAPBOARD, fill(w0.id, 16n * 10n ** 16n, 400n * E18), 0n, TAKER);
assert.ok(!(await readTacOrders({ ethCall })).rows.some((o) => o.id === w0.id), 'a fully filled order leaves the board');

// 7. buildFill: buy TAC off a sell order with native ETH (partial, via the board's own quote)
await send(TAC_ERC20, '0x095ea7b3' + pad(ZROUTER) + pad(hex(800n * E18)));
const fo = buildPlaceOrder({ account: ME, side: 'sell', sell: 800n * E18, want: 32n * 10n ** 16n, partial: true, expirySecs: 0, now });
await send(fo.to, fo.data, 0n);
let sellRow = (await readTacOrders({ ethCall })).rows.find((o) => o.maker.toLowerCase() === ME);
const q = decQuoteFill(await call(SWAPBOARD, encQuoteFill(sellRow.id, 5n * 10n ** 16n)));
assert.deepEqual(q, { get: 125n * E18, pay: 5n * 10n ** 16n }, 'the board quotes 0.05 ETH -> 125 TAC');
const f1 = buildFill({ order: sellRow, pay: q.pay, get: q.get, now });
assert.equal(f1.approval, null); assert.equal(f1.value, q.pay);
const tk0 = await tacBal(TAKER), te0 = await ethBal(TAKER), mw0 = await wethBal(ME);
await send(f1.to, f1.data, f1.value, TAKER);
assert.equal(await tacBal(TAKER) - tk0, 125n * E18, 'taker got the TAC');
assert.ok(te0 - await ethBal(TAKER) >= q.pay, 'taker spent native ETH');
assert.equal(await wethBal(ME) - mw0, q.pay, 'maker was paid in WETH');
sellRow = (await readTacOrders({ ethCall })).rows.find((o) => o.id === sellRow.id);
assert.equal(sellRow.aA, 675n * E18);

// 8. sell TAC into a buy order: allowance to the board, WETH payout unwrapped to ETH
const bo = buildPlaceOrder({ account: ME, side: 'buy', sell: 5n * 10n ** 16n, want: 250n * E18, partial: true, expirySecs: 0, now });
await send(bo.to, bo.data, bo.value);
const buyRow = (await readTacOrders({ ethCall })).rows.find((o) => o.maker.toLowerCase() === ME && o.kind === 'buy');
const q2 = decQuoteFill(await call(SWAPBOARD, encQuoteFill(buyRow.id, 100n * E18)));
assert.deepEqual(q2, { get: 2n * 10n ** 16n, pay: 100n * E18 }, '100 TAC -> 0.02 WETH');
const f2 = buildFill({ order: buyRow, pay: q2.pay, get: q2.get, now });
assert.deepEqual(f2.approval, { token: TAC_ERC20, spender: SWAPBOARD, amount: 100n * E18 });
await send(TAC_ERC20, '0x095ea7b3' + pad(SWAPBOARD) + pad(hex(100n * E18)), 0n, TAKER);
const te1 = await ethBal(TAKER), tw1 = await wethBal(TAKER), tk1 = await tacBal(TAKER), mt1 = await tacBal(ME);
await send(f2.to, f2.data, 0n, TAKER);
assert.equal(tk1 - await tacBal(TAKER), 100n * E18, 'taker paid TAC');
assert.equal(await tacBal(ME) - mt1, 100n * E18, 'maker was paid TAC');
assert.ok(await ethBal(TAKER) - te1 > 19n * 10n ** 15n, 'taker received ETH (less gas): ' + (await ethBal(TAKER) - te1));
assert.equal(await wethBal(TAKER), tw1, 'no WETH left over: it was unwrapped');
assert.throws(() => buildFill({ order: buyRow, pay: 10n ** 30n, get: 1n, now }), /more than the order/);
console.log('evm-limit-orders fork: ok');
