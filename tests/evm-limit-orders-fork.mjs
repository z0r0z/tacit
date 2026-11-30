#!/usr/bin/env node
// dapp/evm-limit-orders.js against a mainnet fork: a TAC sell order and an ETH buy order are
// placed through zRouter and the order adapter, read back off the Swapboard with the amounts
// typed, then cancelled and the escrow returns (TAC as TAC, an ETH-side order as ETH).
//   anvil --fork-url <mainnet rpc> --port 8549 &  FORK=http://127.0.0.1:8549 node tests/evm-limit-orders-fork.mjs
import assert from 'node:assert/strict';
import {
  SWAPBOARD, ZROUTER, buildPlaceOrder, buildCancel, readTacOrders, readInitial, filledBps, legsFromPrice,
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
console.log('evm-limit-orders fork: ok');
