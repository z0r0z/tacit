// dapp/praxis/signet/mint.js: the lock's address, the one step an account's mint is at, picking a lock out of the
// listed ones, and the calls that finish a mint. The chain, the explorer and the pool are stand-ins.
//   node tests/praxis-mint.test.mjs
import { register } from 'node:module';
// mint.js imports gate.js by site path ("/praxis/signet/gate.js?cb=..."), which this maps to dapp/
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx);
  return next(spec, ctx);
}`));
import assert from 'node:assert/strict';
import { SELECTOR, reverseHex, taprootAddress } from '../dapp/praxis/signet/gate.js';
// after register, so the site path in mint.js resolves through the hook
const { poolView, paymentTo, mintState, pickLock, mintCalls, bookCall } = await import('../dapp/praxis/signet/mint.js');

const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const POOL = '0x' + '11'.repeat(20), GATE = '0x' + '22'.repeat(20), RELAY = '0x' + '33'.repeat(20), TOKEN = '0x' + '44'.repeat(20);
const ME = '0x' + 'aa'.repeat(20), OTHER = '0x' + 'bb'.repeat(20), NONE = '0x' + '00'.repeat(20);
// the lock of the first live mint, so the address below is one signet itself accepted
const KEY = '08c337dabb1a2411cb50d54b03dd594f2f10963dbcc636c81fb6a4f72ef2339c';
const ADDRESS = 'tb1pprpn0k4mrgjprj6s649s8h2efuh3p93ahnrrdjqlk6j0wthjxwwq7jurxt';
const SIZE = 10000n;
const lock = ({ holder = NONE, sats = 0, reserver = POOL, deposit = 0, redeem = 0 } = {}) =>
  '0x' + word(holder) + word(sats) + word(reserver) + word(deposit) + word(redeem);

/** an eth_call whose answers depend on the block tag, as bookedBy's do */
const caller = ({ booked = NONE, final = booked, locks = lock(), supply = 0n, balance = 0n } = {}) =>
  async (to, data, tag = 'latest') => {
    const selector = data.slice(2, 10);
    const answers = {
      [SELECTOR.size]: word(SIZE), [SELECTOR.token]: word(TOKEN), [SELECTOR.poolLocks]: word(GATE),
      [SELECTOR.relay]: word(RELAY),
      [SELECTOR.bookedBy]: word(tag === 'finalized' ? final : booked),
      [SELECTOR.locks]: locks.replace(/^0x/, ''), [SELECTOR.totalSupply]: word(supply), [SELECTOR.balanceOf]: word(balance),
    };
    assert.ok(selector in answers, 'unexpected call ' + selector);
    return '0x' + answers[selector];
  };

// signet, with one block already built on the payment's
const TIP = 333747;
const utxoChain = (utxos, tip = TIP) => ({ utxos: async (a) => (assert.equal(a, ADDRESS), utxos), tipHeight: async () => tip });
const paid = (value, confirmed, height = 333746) => ({ txid: 'f0'.repeat(32), value, status: { confirmed, block_height: confirmed ? height : undefined } });
const state = (over = {}, chain = utxoChain([]), account = ME) =>
  mintState({ view: poolView(caller(over), POOL), locks: GATE, chain, outputKey: KEY, account, size: SIZE });

let passed = 0;
const test = async (name, run) => { await run(); passed++; console.log('  ok  ', name); };

await test("the lock's address comes from its output key", () => {
  assert.equal(taprootAddress('tb', KEY), ADDRESS);
  assert.equal(taprootAddress('tb', '0x' + KEY), ADDRESS);
  assert.throws(() => taprootAddress('tb', 'ab'), /32 bytes/);
});

await test('a lock nobody booked is open', async () => {
  assert.deepEqual(await state(), { outputKey: KEY, address: ADDRESS, step: 'open' });
});

await test("a lock somebody else booked is taken, whoever is looking", async () => {
  assert.equal((await state({ booked: OTHER })).step, 'taken');
  assert.equal((await state({ booked: OTHER })).booker, OTHER);
  // an account that has not connected a wallet sees the same
  assert.equal((await state({ booked: OTHER }, utxoChain([]), null)).step, 'taken');
});

await test('a booking that is not final yet says do not pay', async () => {
  assert.equal((await state({ booked: ME, final: NONE })).step, 'booking');
  assert.equal((await state({ booked: ME, final: OTHER })).step, 'booking');
});

await test('a final booking asks for the payment, and sees it arrive', async () => {
  assert.equal((await state({ booked: ME })).step, 'pay');
  // under the pool's size it is not the payment that mints
  assert.equal((await state({ booked: ME }, utxoChain([paid(9999, true)]))).step, 'pay');
  assert.equal((await state({ booked: ME }, utxoChain([paid(10000, false)]))).step, 'seen');
  const ready = await state({ booked: ME }, utxoChain([paid(10000, true)]));
  assert.equal(ready.step, 'ready');
  assert.deepEqual(ready.paid, { txid: 'f0'.repeat(32), sats: 10000, confirmed: true, height: 333746, needs: 0 });
});

await test('a payment with no block on top of it is not ready to mint', async () => {
  // the live page offered to mint the moment the payment confirmed, and claimPlan then wanted another block
  const flat = await state({ booked: ME }, utxoChain([paid(10000, true, 333746)], 333746));
  assert.equal(flat.step, 'seen');
  assert.equal(flat.paid.needs, 1);
  assert.equal(flat.paid.confirmed, true);
  const deep = await state({ booked: ME }, utxoChain([paid(10000, true, 333740)], 333747));
  assert.equal(deep.step, 'ready');
  assert.equal(deep.paid.needs, 0);
});

await test('a confirmed payment wins over one still in the mempool', async () => {
  const both = utxoChain([paid(10000, false), paid(20000, true)]);
  assert.equal((await paymentTo({ chain: both, address: ADDRESS, size: SIZE })).sats, 20000);
});

await test('a claimed lock is minted, and stays so whoever booked it', async () => {
  const done = await state({ booked: ME, locks: lock({ holder: POOL, sats: 10000, deposit: 1 }) });
  assert.equal(done.step, 'minted');
  assert.equal(done.sats, 10000n);
});

// three listed locks: the first already minted, the second booked by somebody else, the third open
const THREE = ['01'.repeat(32), '02'.repeat(32), '03'.repeat(32)];
const anyAddress = (utxos) => ({ utxos: async () => utxos, tipHeight: async () => TIP });
const shelf = (over) => ({
  ...poolView(caller(), POOL),
  lock: async (_locks, key) => ({ claimed: key === THREE[0], sats: 10000n, holder: POOL, ...(over?.lock?.(key) || {}) }),
  bookedBy: async (key) => (key === THREE[1] ? OTHER : NONE),
});

await test('picking a lock skips the minted and the taken ones', async () => {
  const { state: open, states } = await pickLock({ view: shelf(), locks: GATE, chain: anyAddress([]), keys: THREE, account: ME, size: SIZE });
  assert.equal(open.step, 'open');
  assert.equal(open.outputKey, THREE[2]);
  assert.deepEqual(states.map((s) => s.step), ['minted', 'taken', 'open']);
});

await test('an account that has minted sees its own lock, not an empty shelf', async () => {
  const mineMinted = {
    ...shelf(),
    lock: async () => ({ claimed: true, sats: 10000n, holder: POOL }),
    bookedBy: async (key) => (key === THREE[1] ? ME : OTHER),
  };
  const { state: shown } = await pickLock({ view: mineMinted, locks: GATE, chain: anyAddress([]), keys: THREE, account: ME, size: SIZE });
  assert.equal(shown.step, 'minted');
  assert.equal(shown.outputKey, THREE[1]);
});

await test('every lock gone leaves nothing to book', async () => {
  const gone = { ...shelf(), lock: async () => ({ claimed: true, sats: 10000n, holder: POOL }) };
  const { state: open, states } = await pickLock({ view: gone, locks: GATE, chain: anyAddress([]), keys: THREE, account: ME, size: SIZE });
  assert.equal(open, null);
  assert.deepEqual(states.map((s) => s.step), ['minted', 'minted', 'minted']);
});

await test("a lock this account already has going is resumed before an open one", async () => {
  const mine = { ...shelf(), bookedBy: async (key) => (key === THREE[1] ? ME : NONE) };
  const { state: open } = await pickLock({ view: mine, locks: GATE, chain: anyAddress([paid(10000, true)]), keys: THREE, account: ME, size: SIZE });
  assert.equal(open.outputKey, THREE[1]);
  assert.equal(open.step, 'ready');
});

// the relay holds signet up to `real` and the explorer's chain goes to `tip`
const spv = (tip) => ({
  tipHeight: async () => tip,
  hashAt: async (height) => height.toString(16).padStart(64, '0'),
  headers: async (from, to) => '00'.repeat(80 * Math.max(0, to - from + 1)),
  tx: async () => ({ status: { confirmed: true, block_height: 100 }, vout: [{ scriptpubkey: '5120' + KEY, value: 10000 }] }),
  coinbaseTxid: async () => 'cb',
  merkleProof: async () => ({ block_height: 100, merkle: [], pos: 0 }),
  rawTx: async () => '02000000' + '00'.repeat(60),
});
const relayCall = (real, tip) => async (to, data) => {
  assert.equal(to, RELAY);
  if (data.slice(2, 10) === SELECTOR.tipHeight) return '0x' + word(tip);
  return '0x' + word(Number(BigInt('0x' + reverseHex(data.slice(10)))) <= real ? 1 : 0);
};

await test('with the relay at the tip a mint is one transaction', async () => {
  const { calls, wait } = await mintCalls({ call: relayCall(101, 101), chain: spv(101), pool: POOL, relay: RELAY, outputKey: KEY, txid: 'x' });
  assert.equal(wait, undefined);
  assert.deepEqual(calls.map((c) => [c.what, c.to]), [['mint', POOL]]);
  assert.ok(calls[0].data.startsWith('0x' + SELECTOR.deposit));
});

await test('a relay left behind sends its headers first, then the mint', async () => {
  const { calls } = await mintCalls({ call: relayCall(50, 50), chain: spv(101), pool: POOL, relay: RELAY, outputKey: KEY, txid: 'x' });
  assert.deepEqual(calls.map((c) => c.what), ['headers', 'headers', 'mint']);
  assert.ok(calls.slice(0, 2).every((c) => c.to === RELAY && c.data.startsWith('0x' + SELECTOR.advanceTip)));
  assert.equal(calls.at(-1).to, POOL);
});

await test('a payment without its block is waited for, not minted', async () => {
  const chain = { ...spv(100), tx: async () => ({ status: { confirmed: false }, vout: [{ scriptpubkey: '5120' + KEY, value: 10000 }] }) };
  assert.deepEqual(await mintCalls({ call: relayCall(100, 100), chain, pool: POOL, relay: RELAY, outputKey: KEY, txid: 'x' }), { wait: 2 });
});

await test('booking is one call to the pool', () => {
  const call = bookCall(POOL, KEY);
  assert.equal(call.to, POOL);
  assert.equal(call.data, '0x' + SELECTOR.book + KEY);
});

console.log(`\n${passed} passed`);
