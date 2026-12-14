// The app's 1 ETH deposit cap: which calls count as deposits, and how much ETH each puts in.
import assert from 'node:assert/strict';
import { depositWei, overCap, depositPaused, assertDepositsOpen, DEPOSIT_CAP_WEI, DEPOSITS_PAUSED } from '../dapp/deposit-pause.js';

const ETH = 10n ** 18n;
const w = (v) => BigInt.asUintN(256, BigInt(v)).toString(16).padStart(64, '0');
const words = (n, fill = 0n) => Array.from({ length: n }, () => w(fill)).join('');
const EVM_POOL = '0x000000c2a20657ce25f2ba99737933d031afbee9';
const ROUTER = '0x000000005da3e3b73726af3c774deeb9472d4992';
const TACIT_POOL = '0x000000000ed1eabd231be41d93b719056f7febfc';
const ETH_ROUTER = '0x0000006c96afa6f1cd4df8fe19bc0d8b6a6cd7b5';
const TACIT_CHAIN = '0x00000000000a9147ffd8d41d152d730ca5f84e6c';
const FORWARDER = '0x000000d218b03db5837943b0b05dea2965ae956e';

// transact: 20 static words, then extAmount, then the rest
const transact = (ext) => '0xabca2b04' + words(20, 7n) + w(ext) + words(5);
// zapToken(Tx tuple, address, uint256, bytes): the tuple by offset, after the three head words of the other args
const zap = (sel, ext) => '0x' + sel + w(0x80) + w(0xdead) + w(5n * ETH) + w(0x80 + 32 * 30) + words(20, 9n) + w(ext) + words(9);

assert.equal(DEPOSITS_PAUSED, false);
assert.equal(DEPOSIT_CAP_WEI, ETH);

// pay pool transact: deposits by extAmount, withdrawals (negative) and transfers (0) are not deposits
assert.equal(depositWei({ to: EVM_POOL, data: transact(ETH / 2n) }), ETH / 2n);
assert.equal(overCap({ to: EVM_POOL, data: transact(ETH) }), false);
assert.equal(overCap({ to: EVM_POOL, data: transact(ETH + 1n) }), true);
assert.equal(overCap({ to: EVM_POOL, data: transact(-50n * ETH) }), false);
assert.equal(overCap({ to: EVM_POOL.toUpperCase().replace('0X', '0x'), data: transact(2n * ETH) }), true);

// token zaps on any address: the tuple's extAmount, not the token amount
for (const sel of ['759bb2db', '9186eeb5', '25a090fc']) {
  assert.equal(depositWei({ to: '0x' + '11'.repeat(20), data: zap(sel, 3n * ETH) }), 3n * ETH);
  assert.equal(overCap({ to: '0x' + '11'.repeat(20), data: zap(sel, ETH / 10n) }), false);
}

// ETH by value: Tacit pool wrap, router wrapETH, forwarders, pay-pool router funding
assert.equal(overCap({ to: ROUTER, data: '0x859a9cee' + words(1), value: 2n * ETH }), true);
assert.equal(overCap({ to: ROUTER, data: '0x859a9cee' + words(1), value: '0xde0b6b3a7640000' }), false);
assert.equal(overCap({ to: TACIT_POOL, data: '0x8be3ad21' + words(3), value: ETH + 1n }), true);
assert.equal(overCap({ to: FORWARDER, data: '0x12345678', value: 5n * ETH }), true);
assert.equal(overCap({ to: ETH_ROUTER, data: '0xf062ebe6' + words(4), value: 2n * ETH }), true);

// not capped: token wraps (no ETH), LP shares, Tacit chain deposits, withdrawals, other targets
assert.equal(overCap({ to: TACIT_POOL, data: '0x8be3ad21' + words(3, 10n ** 30n), value: 0n }), false);
assert.equal(overCap({ to: TACIT_POOL, data: '0x482754bd' + words(3, 10n ** 30n) }), false);
assert.equal(overCap({ to: TACIT_CHAIN, data: '0xb21e3b91' + words(3, 10n ** 30n) }), false);
assert.equal(overCap({ to: ROUTER, data: '0xdeadbeef', value: 9n * ETH }), false);
assert.equal(overCap({ to: '0x' + '22'.repeat(20), data: '0x', value: 9n * ETH }), false);
assert.equal(overCap(null), false);
assert.equal(overCap({ to: EVM_POOL, data: '0xabca2b04' }), false);

// a custom cap
assert.equal(overCap({ to: EVM_POOL, data: transact(ETH / 2n) }, ETH / 4n), true);

// under Node the app's guard is off (scripts and tests are not the app)
assert.equal(depositPaused({ to: EVM_POOL, data: transact(9n * ETH) }), false);
assertDepositsOpen(9n * ETH);

console.log('deposit-cap: ok');
