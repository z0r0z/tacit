// The relayer and its fee. The fee and the relayer's address are public fields of the spend, bound by the proof, and the wallet refuses a
// quote above its own ceiling or from a relayer the page does not pin: a relayer cannot take more than was shown, or send the funds elsewhere
// (the controls below). What it can do: a proven spend has no expiry (ShieldedPoolV2.Transaction carries no deadline and every published
// root stays known), so one the relayer answered "refused" or "failed" for is good until one of its notes is spent, and whoever holds its
// bytes (the relay service, by design) can still land it. The wallet frees those notes for the retry, and the retry takes one of them
// whatever its fee (wallet.js `tied`): the two spends name one nullifier, and the pool takes one of them.
//   node tests/wallet-audit/relayer.test.mjs
import assert from 'node:assert/strict';
import { REORG_DEPTH } from '../../dapp/pool-v2/scan.js';
import { poolKeys } from '../../dapp/pool-v2/keys.js';
import { createPoolV2Wallet, HELD_MS } from '../../dapp/pool-v2/wallet.js';
import { decodeTxCall } from '../../dapp/pool-v2/abi.js';
import { extHashOf } from '../../dapp/pool-v2/model.js';
import { fakeChain, stubProve, RELAYER, ETH, t, done } from './harness.mjs';
import { makeRelay } from '../../dapp/pool-v2/relay.js';

const CHAIN = 11155111n, POOL = '0x' + '79'.repeat(20), ROOT = new Uint8Array(32).fill(5);
const keys = poolKeys(ROOT, { chainId: CHAIN, pool: POOL });
const payeeRoot = new Uint8Array(32).fill(8), payee = poolKeys(payeeRoot, { chainId: CHAIN, pool: POOL });
const other = poolKeys(new Uint8Array(32).fill(9), { chainId: CHAIN, pool: POOL }); // a second payee
const open = (root, chain, relay, more = {}) => createPoolV2Wallet({ root, chainId: CHAIN, pool: POOL, deployBlock: 3n, rpc: chain.rpc, relay, prove: stubProve, relayers: [RELAYER], layout: 'bls', ...more });

const memStore = (snapshot) => { const m = new Map(snapshot); return { m, get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); } }; };
/** A relayer that quotes `fee()` and answers each job as `fate(n)` says (n counts from 1). */
const relayOf = (fee, fate) => {
  const sent = [];
  return {
    sent,
    quote: async () => ({ relayer: RELAYER, fee: String(fee()), fees: [String(fee()), String(fee()), String(fee())], until: Date.now() + 60e3 }),
    submit: async (x) => { sent.push(x); return { id: '0x0' + sent.length, state: 'queued' }; },
    wait: async (id) => ({ id, ...fate(Number(id)) }),
  };
};
const txs = (relay) => relay.sent.map((s) => decodeTxCall(s.data).tx);

await t('a payment seen then reorganised away still binds the retry after reload', async () => {
  for (const withdraw of [false, true]) {
    const chain = fakeChain(), scanStore = memStore();
    chain.shield(5n, 100n, keys.depositInner(0));
    chain.shield(6n, 500n, keys.depositInner(1));
    chain.head = 8n;
    let fee = 10n;
    const relay = relayOf(() => fee, () => ({ state: 'queued' }));
    const wallet = () => open(ROOT, chain, relay, { scanStore });
    const pay = w => withdraw ? w.withdraw({ recipient: '0x' + '31'.repeat(20), asset: ETH, units: 90n })
      : w.send({ to: payee.address, asset: ETH, units: 90n });
    const w = wallet();
    await pay(w);
    const first = txs(relay)[0], event = chain.transact(9n, first);
    assert.equal(event.pair === null, withdraw);
    chain.head = 10n;
    await w.sync();
    assert.equal(w.balance(ETH), 500n);
    chain.logs = chain.logs.filter(l => l !== event);
    chain.next = 4n;
    chain.head = 9n + REORG_DEPTH;
    const back = wallet();
    await back.sync();
    chain.head++;
    await back.sync();
    assert.equal(back.balance(ETH), 600n);
    fee = 12n;
    await pay(back);
    assert.ok(txs(relay)[1].nf.includes(first.nf[0]), 'retry must reuse the original input');
  }
});

await t('a spend the relayer refused stays good, so the retry at a new fee takes its note: the payee cannot be paid twice', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(6n, 500n, keys.depositInner(1)); chain.head = 8n;
  // the relayer: 10 units the first time, then "refused: quote again and prove again", then 12
  let fee = 10n;
  const relay = relayOf(() => fee, (n) => (n === 1 ? { state: 'refused', error: 'cancelled: the gas price rose past what its fee pays: quote again and prove again' } : { state: 'landed' }));
  const w = open(ROOT, chain, relay);
  const first = await w.send({ to: payee.address, asset: ETH, units: 90n });
  assert.equal((await first.settled()).state, 'refused');
  assert.equal(w.balance(ETH), 600n, 'its notes are free again');
  fee = 12n;
  const second = await w.send({ to: payee.address, asset: ETH, units: 90n }); // the person tries again, as the card tells them to
  assert.equal((await second.settled()).state, 'landed');
  const [a, b] = txs(relay);
  assert.equal(a.nf[1], 0n, 'the first spent the 100 alone (90 + 10 exactly)');
  assert.ok(b.nf.includes(a.nf[0]) && b.nf[1] !== 0n, 'the second needs 102: it takes the 100 again, and the 500 with it');
  // the first is still a valid spend by its own fields (no deadline, any sender), and the second names its nullifier: the pool takes one
  assert.ok(!('deadline' in a) && !('expiry' in a));
  assert.equal(a.caller, '0x' + '00'.repeat(20));
  chain.transact(9n, b); chain.head = 10n;
  await w.sync();
  assert.equal(w.balance(ETH), 498n, 'what the person expects: 90 paid, 12 fee');
  const p = open(payeeRoot, chain, {});
  await p.sync();
  assert.equal(p.balance(ETH), 90n, 'the payee holds the payment once');
  // A second payment must wait until the observed spend settles.
  chain.head = 9n + REORG_DEPTH - 1n;
  await assert.rejects(w.send({ to: payee.address, asset: ETH, units: 5n }), {
    paymentSettling: true, message: /Nothing was sent this time.*64 blocks.*about 13 minutes.*Check the earlier payment/,
  });
  assert.equal(relay.sent.length, 2);
  chain.head++;
  const third = await w.send({ to: payee.address, asset: ETH, units: 5n });
  assert.equal(decodeTxCall(relay.sent[2].data).tx.nf[1], 0n);
  void third;
});

await t('the refused spend lands first (whoever kept it sent it): the retry names its nullifier and cannot land', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(6n, 500n, keys.depositInner(1)); chain.head = 8n;
  let fee = 10n;
  const relay = relayOf(() => fee, (n) => ({ state: n === 1 ? 'refused' : 'queued' }));
  const w = open(ROOT, chain, relay);
  await (await w.send({ to: payee.address, asset: ETH, units: 90n })).settled();
  fee = 12n;
  await w.send({ to: payee.address, asset: ETH, units: 90n });
  const [a, b] = txs(relay);
  chain.transact(9n, a); chain.head = 10n; // the pool would now refuse b: it names a's nullifier
  assert.ok(b.nf.includes(a.nf[0]));
  await w.sync();
  assert.equal(w.balance(ETH), 500n, '90 paid and 10 fee, once');
});

await t('a retry that cannot take the refused spend\'s note proves nothing and says why; a smaller spend with it clears the way', async () => {
  const chain = fakeChain();
  for (const [b, v, k] of [[5n, 100n, 0], [6n, 500n, 1], [7n, 500n, 2]]) chain.shield(b, v, keys.depositInner(k));
  chain.head = 8n;
  let proofs = 0;
  const relay = relayOf(() => 10n, (n) => ({ state: n === 1 ? 'refused' : 'landed' }));
  const w = open(ROOT, chain, relay, { prove: async (i) => { proofs++; return stubProve(i); } });
  await (await w.send({ to: payee.address, asset: ETH, units: 90n })).settled(); // the 100, refused
  // 900 fits the two 500s, but not any two notes that include the 100
  await assert.rejects(w.send({ to: payee.address, asset: ETH, units: 900n }), (e) => e.held === true && /has to use one of its notes/.test(e.message));
  assert.equal(proofs, 1); assert.equal(relay.sent.length, 1);
  const small = await w.send({ to: payee.address, asset: ETH, units: 50n });
  assert.ok(txs(relay)[1].nf.includes(txs(relay)[0].nf[0]));
  chain.transact(9n, small.tx); chain.head = 9n + REORG_DEPTH;
  await w.send({ to: payee.address, asset: ETH, units: 900n });
  assert.equal(relay.sent.length, 3);
});

await t('a reload does not forget a spend on its way: the next spend takes its note', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(6n, 500n, keys.depositInner(1)); chain.head = 8n;
  const scanStore = memStore();
  let fee = 10n;
  const relay = relayOf(() => fee, () => ({ state: 'queued' }));
  const w = open(ROOT, chain, relay, { scanStore });
  await w.send({ to: payee.address, asset: ETH, units: 90n }); // sent, not landed; the tab is closed
  assert.equal(w.balance(ETH), 500n, 'held while it is on its way');
  // what is kept names no note in the clear
  const kept = [...scanStore.m.values()].map((b) => new TextDecoder('latin1').decode(b)).join('');
  assert.ok(!kept.includes(String(txs(relay)[0].nf[0])));
  const again = open(ROOT, chain, relay, { scanStore });
  await again.sync();
  assert.equal(again.balance(ETH), 600n, 'the new tab offers the note again');
  fee = 12n;
  await again.send({ to: payee.address, asset: ETH, units: 90n }); // the person thinks the first one failed
  assert.ok(txs(relay)[1].nf.includes(txs(relay)[0].nf[0]), 'and its spend names the first one\'s nullifier');
  // another wallet in the same store reads none of it
  const other = open(payeeRoot, chain, relayOf(() => 10n, () => ({ state: 'landed' })), { scanStore });
  await other.sync();
  assert.equal(other.balance(ETH), 0n);
});

await t('a short rescan cannot forget an earlier payment even if a different note covers the retry', async () => {
  for (const reload of [false, true]) {
    const chain = fakeChain(), scanStore = memStore();
    chain.shield(5n, 500n, keys.depositInner(0));
    chain.shield(6n, 100n, keys.depositInner(1));
    chain.head = 8n;
    let fee = 10n;
    const relay = relayOf(() => fee, () => ({ state: 'queued' }));
    const wallet = () => open(ROOT, chain, relay, { scanStore });
    const send = w => w.send({ to: payee.address, asset: ETH, units: 90n });
    const w = wallet();
    await send(w);
    const first = txs(relay)[0].nf[0];
    assert.ok(first !== 0n && w.notes(ETH).find(n => n.v === 100n).pending);
    chain.head = 5n;
    await w.rescan();
    assert.equal(w.balance(ETH), 500n);
    fee = 12n;
    const retry = reload ? wallet() : w;
    await assert.rejects(send(retry), { missingPaymentInputs: true });
    await assert.rejects(retry.send({ to: payee.address, asset: ETH, units: 90n, self: { from: '0x' + '41'.repeat(20) } }), { missingPaymentInputs: true });
    // An independent copy of this same short scan can still pay someone else.
    const alternate = relayOf(() => fee, () => ({ state: 'queued' }));
    const copy = open(ROOT, chain, alternate, { scanStore: memStore(scanStore.m) });
    await copy.send({ to: other.address, asset: ETH, units: 90n });
    assert.equal(alternate.sent.length, 1);
    assert.equal(relay.sent.length, 1);
    chain.head = 8n;
    await send(retry);
    assert.ok(txs(relay)[1].nf.includes(first));
    chain.transact(9n, txs(relay)[0]);
    chain.head = 10n;
    await retry.sync();
    await assert.rejects(send(retry), { paymentSettling: true });
    chain.head = 9n + REORG_DEPTH;
    await send(retry);
    assert.ok(!txs(relay)[2].nf.includes(first), 'settled spend releases the earlier constraint');
  }
});

await t('a spend the chain reverted: its notes stay out for as long as the relayer holds them, across a reload, and other notes spend', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(6n, 500n, keys.depositInner(1)); chain.head = 8n;
  const scanStore = memStore();
  const relay = relayOf(() => 10n, (n) => (n === 1 ? { state: 'failed', error: 'reverted on chain' } : { state: 'landed' }));
  const w = open(ROOT, chain, relay, { scanStore });
  await (await w.send({ to: payee.address, asset: ETH, units: 90n })).settled();
  assert.equal(w.balance(ETH), 500n, 'the 100 is held');
  const again = open(ROOT, chain, relay, { scanStore });
  await again.sync();
  assert.equal(again.balance(ETH), 500n, 'and still held in a new tab');
  await again.rescan();
  assert.equal(again.balance(ETH), 500n, 'and after a scan from the first block');
  await again.send({ to: other.address, asset: ETH, units: 50n });
  assert.ok(!txs(relay)[1].nf.includes(txs(relay)[0].nf[0]), 'a payment to someone else from the other note is free to go');
  // once the relayer's hold is over the note is offered again, and the next spend takes it (the reverted spend's bytes are public)
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + HELD_MS + 1000;
    const relay2 = relayOf(() => 10n, () => ({ state: 'landed' }));
    const later = open(ROOT, chain, relay2, { scanStore });
    await later.sync();
    assert.equal(later.balance(ETH), 600n, 'the 100 is back (and the 500, whose spend from the other tab this chain has not shown)');
    await later.send({ to: payee.address, asset: ETH, units: 5n });
    const nf = txs(relay2)[0].nf;
    assert.ok(nf.includes(txs(relay)[0].nf[0]) && nf.includes(txs(relay)[1].nf[0]), 'the next spend takes a note of each spend still out');
  } finally { Date.now = realNow; }
});

await t('a note held after a reverted spend can still leave from the person\'s own account; given up, it stays held', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(6n, 500n, keys.depositInner(1)); chain.head = 8n;
  const relay = relayOf(() => 10n, (n) => (n === 1 ? { state: 'failed', error: 'reverted on chain' } : { state: 'landed' }));
  const w = open(ROOT, chain, relay);
  await (await w.send({ to: payee.address, asset: ETH, units: 90n })).settled();
  assert.equal(w.balance(ETH), 500n, 'the 100 is held');
  const heldNf = txs(relay)[0].nf[0];
  const FROM = '0x' + '41'.repeat(20);
  // a relayed spend still leaves the held note alone
  await w.send({ to: other.address, asset: ETH, units: 50n });
  assert.ok(!txs(relay)[1].nf.includes(heldNf));
  chain.transact(9n, txs(relay)[1]); chain.head = 10n;
  await w.sync();
  // the person's own account takes it (the reverted spend's bytes are public, so the next spend names its note), with no relayer and no fee
  const own = await w.send({ to: payee.address, asset: ETH, units: 60n, self: { from: FROM } });
  assert.equal(own.self, true); assert.equal(own.fee, 0n); assert.equal(own.tx.relayer, FROM);
  assert.ok(own.tx.nf.includes(heldNf), 'the own-account spend takes the held note');
  assert.equal(relay.sent.length, 2, 'and nothing went to the relayer');
  // given up (the person refused it in their wallet): the note is held as before, not offered to the relayer
  own.release();
  chain.head = 9n + REORG_DEPTH;
  await w.send({ to: other.address, asset: ETH, units: 20n });
  assert.ok(!txs(relay)[2].nf.includes(heldNf), 'a relayed spend after the release still does not take it');
  // sent and landed: the hold is over with the note
  const again = await w.send({ to: payee.address, asset: ETH, units: 60n, self: { from: FROM } });
  assert.ok(again.tx.nf.includes(heldNf));
  chain.transact(chain.head + 1n, again.tx); chain.head += 2n;
  await w.sync();
  assert.ok(!w.notes(ETH).some((n) => n.pending && n.v === 100n), 'the 100 is spent, not held');
});

await t('control: the fee and relayer shown are the ones proven; a dearer quote or an unknown relayer proves nothing', async () => {
  const chain = fakeChain();
  chain.shield(5n, 5_000_000n, keys.depositInner(0)); chain.shield(6n, 1_000_000n, keys.depositInner(1)); chain.head = 8n;
  let quote = { relayer: RELAYER, fee: '400000', fees: ['400000', '400000', '400000'], until: Date.now() + 60e3 };
  const sent = [], shown = [];
  let proofs = 0;
  const relay = { quote: async () => quote, submit: async (x) => { sent.push(x); return { id: '0x01', state: 'queued' }; }, wait: async () => ({ state: 'landed' }) };
  const w = open(ROOT, chain, relay, { confirm: async (c) => { shown.push(c); return true; }, prove: async (i) => { proofs++; return stubProve(i); } });
  const TO = '0x' + '31'.repeat(20);
  await w.withdraw({ recipient: TO, asset: ETH, units: 1_000_000n });
  const { tx } = decodeTxCall(sent[0].data);
  assert.equal(tx.fee, shown[0].fee); assert.equal(tx.relayer, shown[0].relayer.toLowerCase()); assert.equal(tx.exit, shown[0].amount); assert.equal(tx.recipient, TO);
  // every public field is under the proof: the hash the circuit binds is over this chain, this pool, the recipient, the exit, the relayer and the fee
  const pub7 = extHashOf({ chainId: CHAIN, pool: POOL, asset: tx.asset, recipient: tx.recipient, exit: tx.exit, relayer: tx.relayer, fee: tx.fee, caller: tx.caller, memo0: tx.memo0, memo1: tx.memo1, exitData: tx.exitData });
  for (const change of [{ recipient: '0x' + '66'.repeat(20) }, { fee: tx.fee + 1n }, { relayer: '0x' + '67'.repeat(20) }, { exit: tx.exit + 1n }]) {
    assert.notEqual(extHashOf({ chainId: CHAIN, pool: POOL, asset: tx.asset, recipient: tx.recipient, exit: tx.exit, relayer: tx.relayer, fee: tx.fee, caller: tx.caller, memo0: tx.memo0, memo1: tx.memo1, exitData: tx.exitData, ...change }), pub7);
  }
  // what the person is shown names the fee, the relayer and where the money goes: the address the proof binds
  assert.deepEqual(Object.keys(shown[0]).sort(), ['amount', 'asset', 'fee', 'fn', 'payee', 'recipient', 'relayer']);
  assert.equal(shown[0].recipient, TO); assert.equal(shown[0].payee, null);
  await w.send({ to: payee.address, asset: ETH, units: 1_000n });
  assert.equal(shown[1].payee, payee.address); assert.equal(shown[1].recipient, null);
  // at a 1 gwei base fee the wallet's own ceiling for a pool spend is 1,125,000 units; a quote above it, or one naming another relayer, is refused before any proof
  const before = proofs;
  quote = { ...quote, fee: '1125001', fees: ['1125001', '1125001', '1125001'] };
  await assert.rejects(w.withdraw({ recipient: TO, asset: ETH, units: 1_000_000n }), /more than this wallet will pay/);
  quote = { relayer: '0x' + '22'.repeat(20), fee: '10', fees: ['10', '10', '10'], until: Date.now() + 60e3 };
  await assert.rejects(w.withdraw({ recipient: TO, asset: ETH, units: 1_000_000n }), /not a relayer this page knows/);
  assert.equal(proofs, before); assert.equal(sent.length, 2);
});

await t('a payment the chain reverted is not paid twice: a relayed retry to the same payee is refused, and one from the own account takes its note', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(6n, 500n, keys.depositInner(1)); chain.head = 8n;
  const scanStore = memStore();
  const relay = relayOf(() => 10n, (n) => (n === 1 ? { state: 'failed', error: 'reverted on chain' } : { state: 'landed' }));
  const w = open(ROOT, chain, relay, { scanStore });
  const TO = '0x' + 'aB'.repeat(20).toLowerCase(), FROM = '0x' + '41'.repeat(20);
  await (await w.withdraw({ recipient: TO, asset: ETH, units: 90n })).settled();
  assert.equal(w.balance(ETH), 500n, 'the other note is free, and used to take the retry (paying the person twice if both landed)');
  await assert.rejects(w.withdraw({ recipient: TO, asset: ETH, units: 90n }), (e) => e.heldUntil > Date.now() && /could pay twice/.test(e.message));
  await assert.rejects(w.withdraw({ recipient: '0x' + 'AB'.repeat(20), asset: ETH, units: 60n }), /could pay twice/, 'the same address in other capitals');
  assert.equal(relay.sent.length, 1, 'nothing more went to the relayer');
  const again = open(ROOT, chain, relay, { scanStore }); // a reload does not forget whom it was to
  await assert.rejects(again.withdraw({ recipient: TO, asset: ETH, units: 90n }), /could pay twice/);
  const kept = [...scanStore.m.values()].map((b) => new TextDecoder('latin1').decode(b)).join('');
  assert.ok(!kept.includes(TO.slice(2)), 'what is kept names no payee in the clear');
  const own = await w.withdraw({ recipient: TO, asset: ETH, units: 90n, self: { from: FROM } });
  assert.ok(own.tx.nf.includes(txs(relay)[0].nf[0]), 'the own-account retry names the reverted spend\'s nullifier: only one of the two can land');
  chain.transact(9n, own.tx); chain.head = 9n + REORG_DEPTH;
  await w.withdraw({ recipient: TO, asset: ETH, units: 5n }); // the reverted spend is dead now, so the payee is open again
  assert.equal(relay.sent.length, 2);
});

await t('a submission of unknown fate: the payment tried again takes its note, a payment to someone else does not', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(6n, 500n, keys.depositInner(1)); chain.head = 8n;
  const relay = relayOf(() => 10n, () => ({ state: 'queued' }));
  const take = relay.submit;
  relay.submit = async (x) => { const r = await take(x); if (relay.sent.length === 1) throw new TypeError('Failed to fetch'); return r; }; // it may have arrived
  const w = open(ROOT, chain, relay);
  await assert.rejects(w.send({ to: payee.address, asset: ETH, units: 90n }), /Failed to fetch/);
  assert.equal(w.balance(ETH), 500n, 'its note is held from other payments');
  await w.send({ to: other.address, asset: ETH, units: 50n });
  assert.ok(!txs(relay)[1].nf.includes(txs(relay)[0].nf[0]));
  await w.send({ to: payee.address, asset: ETH, units: 90n }); // the person tries again
  assert.ok(txs(relay)[2].nf.includes(txs(relay)[0].nf[0]), 'the retry names the first one\'s nullifier');
});

await t('a second payment while the first is on its way is said to the person, and the funds are checked before anyone is asked', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(6n, 500n, keys.depositInner(1)); chain.head = 8n;
  const shown = [];
  const relay = relayOf(() => 10n, () => ({ state: 'queued' }));
  const w = open(ROOT, chain, relay, { confirm: async (c) => { shown.push(c); return true; } });
  await assert.rejects(w.send({ to: payee.address, asset: ETH, units: 595n }), /Not enough in this pool/);
  assert.equal(shown.length, 0, 'nothing was put to the person that could not be proven');
  await w.send({ to: payee.address, asset: ETH, units: 90n });
  await w.send({ to: other.address, asset: ETH, units: 5n });
  assert.ok(!('inFlight' in shown[0]) && !('inFlight' in shown[1]));
  chain.shield(9n, 300n, keys.depositInner(2)); chain.head = 10n;
  await w.send({ to: payee.address, asset: ETH, units: 90n });
  assert.equal(shown[2].inFlight, true);
});

await t('a spend from the person\'s own account is put to them too, with where it goes, and a "no" proves nothing', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.head = 8n;
  const shown = [], FROM = '0x' + '41'.repeat(20), TO = '0x' + '31'.repeat(20);
  let proofs = 0, yes = false;
  const w = open(ROOT, chain, {}, { confirm: async (c) => { shown.push(c); return yes; }, prove: async (i) => { proofs++; return stubProve(i); } });
  await assert.rejects(w.withdraw({ recipient: TO, asset: ETH, units: 90n, self: { from: FROM } }), (e) => e.cancelled === true);
  assert.equal(proofs, 0);
  assert.equal(shown[0].self, true); assert.equal(shown[0].fee, 0n); assert.equal(shown[0].relayer, FROM);
  assert.equal(shown[0].recipient, TO); assert.equal(shown[0].amount, 90n);
  yes = true;
  await w.withdraw({ recipient: TO, asset: ETH, units: 90n, self: { from: FROM } });
  assert.equal(proofs, 1);
});


/** Notes 100, 500 and 400: a spend of 850 needs the 500 and the 400, so one tied to the 100 alone blocks it. */
const threeNotes = () => {
  const chain = fakeChain();
  [100n, 500n, 400n].forEach((v, i) => chain.shield(5n + BigInt(i), v, keys.depositInner(i)));
  chain.head = 9n;
  return chain;
};
const big = (w) => w.withdraw({ recipient: '0x' + '32'.repeat(20), asset: ETH, units: 850n });
const BLOCKED = /earlier spend from this wallet was proven and has not landed/;

await t('a spend from the own account that the wallet surely did not send is forgotten, across a reload; one that may have been sent is not', async () => {
  const FROM = '0x' + '41'.repeat(20), TO = '0x' + '31'.repeat(20);
  const withdraw90 = (w) => w.withdraw({ recipient: TO, asset: ETH, units: 90n, self: { from: FROM } });
  for (const unsent of [true, false]) {
    const chain = threeNotes(), scanStore = memStore(), relay = relayOf(() => 10n, () => ({ state: 'landed' }));
    const w = open(ROOT, chain, relay, { scanStore });
    const r = await withdraw90(w); // takes the 100
    assert.equal(w.balance(ETH), 900n, 'held while the wallet holds it');
    await r.release(unsent ? { unsent } : undefined);
    assert.equal(w.balance(ETH), 1000n);
    // Compare the two paths from the same snapshot. A second live writer
    // sharing the first writer's store must now stop (covered separately).
    const reload = open(ROOT, chain, relay, { scanStore: memStore(scanStore.m) });
    await reload.sync();
    for (const x of [w, reload]) {
      if (unsent) await big(x); else await assert.rejects(big(x), BLOCKED);
    }
  }
});

await t('an unreadable journal or silently discarded write blocks handoff but leaves balances readable', async () => {
  for (const damaged of [true, false]) {
    const chain = threeNotes(), store = memStore(), relay = relayOf(() => 10n, () => ({ state: 'landed' }));
    let sent = false;
    relay.submit = async () => { sent = true; };
    const scanStore = {
      get: k => damaged && k.startsWith('pool-v2-tied:') ? new Uint8Array(48) : store.get(k),
      set: (k, v) => k.startsWith('pool-v2-tied:') ? undefined : store.set(k, v),
    };
    const w = open(ROOT, chain, relay, { scanStore });
    await assert.rejects(big(w), { journalBlocked: true });
    assert.equal(sent, false);
    assert.equal(w.balance(ETH), 1000n);
  }
});

await t('a damaged payment history can be started again, and only a damaged one', async () => {
  for (const bad of [new Uint8Array(48), 'not bytes']) {
    const chain = threeNotes(), scanStore = memStore(), relay = relayOf(() => 10n, () => ({ state: 'landed' }));
    const first = open(ROOT, chain, relay, { scanStore });
    await first.sync();
    await big(first);
    const name = [...scanStore.m.keys()].find((k) => k.startsWith('pool-v2-tied:'));
    scanStore.m.set(name, bad);
    const w = open(ROOT, chain, relay, { scanStore });
    await assert.rejects(big(w), { journalBlocked: true });
    assert.equal(w.paymentHistoryDamaged(), true);
    await w.resetPaymentHistory();
    assert.equal(w.paymentHistoryDamaged(), false);
    await big(w);
    await assert.rejects(w.resetPaymentHistory(), /not damaged/);
  }
});

await t('a late unsent release cannot erase a peer payment, and a stale self-send returns no call', async () => {
  const chain = threeNotes(), scanStore = memStore(), relay = relayOf(() => 10n, () => ({ state: 'landed' }));
  const wallet = () => open(ROOT, chain, relay, { scanStore });
  const own = w => w.withdraw({ recipient: '0x' + '31'.repeat(20), asset: ETH, units: 90n, self: { from: '0x' + '41'.repeat(20) } });
  const stale = wallet(), a = wallet();
  await stale.sync();
  const first = await own(a);
  await assert.rejects(own(stale), { journalBlocked: true });
  await own(wallet());
  const journal = () => [...scanStore.m].find(([k]) => k.startsWith('pool-v2-tied:'))[1];
  const before = journal().slice();
  await first.release({ unsent: true });
  assert.deepEqual(journal(), before);
  await assert.rejects(big(wallet()), BLOCKED);
});

await t('forgetting a spend that never left does not forget a later one that took the same notes', async () => {
  const chain = threeNotes(), relay = relayOf(() => 10n, () => ({ state: 'landed' }));
  const w = open(ROOT, chain, relay);
  const own = await w.withdraw({ recipient: '0x' + '31'.repeat(20), asset: ETH, units: 90n, self: { from: '0x' + '41'.repeat(20) } });
  await own.release(); // given up, but it may be out there: still tied
  await w.withdraw({ recipient: '0x' + '33'.repeat(20), asset: ETH, units: 90n }); // takes the 100 again, and is sent
  await own.release({ unsent: true }); // too late to forget the first: the second is tied to the same note
  await assert.rejects(big(w), BLOCKED);
});

await t('a relayed spend that never left this device (no private route, or a relay the route does not carry) is forgotten; any other failure is not', async () => {
  const cases = [
    [Object.assign(new Error('The private route is not loaded, so nothing was sent.'), { unsent: true }), false],
    [Object.assign(new Error('This relay is not reached through the private route, so nothing was sent.'), { rejected: true, offRoute: true }), false],
    [Object.assign(new Error('a 402: the fee moved'), { status: 402, rejected: true }), true], // the relayer saw the spend
    [new Error('fetch failed'), true], // it may have reached it
  ];
  for (const [err, stays] of cases) {
    const chain = threeNotes(), scanStore = memStore();
    let fail = true;
    const relay = relayOf(() => 10n, () => ({ state: 'landed' }));
    const submit = relay.submit;
    relay.submit = async (x) => { if (fail) throw err; return submit(x); };
    const w = open(ROOT, chain, relay, { scanStore });
    await assert.rejects(w.withdraw({ recipient: '0x' + '31'.repeat(20), asset: ETH, units: 90n }), (e) => e === err);
    fail = false;
    // the tie is what a reload keeps: a spend that left still has to be taken from by a later one
    const reload = open(ROOT, chain, relay, { scanStore: memStore(scanStore.m) });
    if (stays) await assert.rejects(big(reload), BLOCKED);
    else { await big(reload); assert.equal(w.balance(ETH), 1000n); await big(w); }
  }
});

await t('the relay client says a spend it could not send for want of a private route never left', async () => {
  const had = globalThis.__tacitRelayFetch;
  delete globalThis.__tacitRelayFetch;
  try {
    const relay = makeRelay({ api: 'https://api.invalid', chainId: CHAIN });
    await assert.rejects(async () => relay.submit({ to: POOL, data: '0x' }), (e) => e.unsent === true && /private route is not loaded/.test(e.message));
  } finally { if (had) globalThis.__tacitRelayFetch = had; }
});

await t('three refused payments to one payee: two notes cannot replace all three, so the retry is not proven until only two can still land', async () => {
  const chain = fakeChain();
  for (let k = 0; k < 6; k++) chain.shield(5n + BigInt(k), 100n, keys.depositInner(k));
  chain.head = 20n;
  let proofs = 0;
  const relay = relayOf(() => 10n, (n) => (n <= 3 ? { state: 'refused' } : { state: 'landed' }));
  const w = open(ROOT, chain, relay, { prove: async (i) => { proofs++; return stubProve(i); } });
  const sent = [];
  for (let k = 0; k < 3; k++) sent.push(await w.send({ to: payee.address, asset: ETH, units: 150n })); // each while the last is on its way
  for (const s of sent) assert.equal((await s.settled()).state, 'refused');
  assert.equal(w.balance(ETH), 600n);
  await assert.rejects(w.send({ to: payee.address, asset: ETH, units: 150n }), (e) => e.held === true && /cannot replace them all/.test(e.message));
  assert.equal(proofs, 3, 'nothing was proven for the refused retry');
  assert.equal(relay.sent.length, 3);
  // a payment to someone else takes a note of one of them, which leaves two: now one retry names a note of each
  const away = await w.send({ to: other.address, asset: ETH, units: 50n });
  chain.transact(30n, away.tx); chain.head = 30n + REORG_DEPTH;
  await w.send({ to: payee.address, asset: ETH, units: 150n });
  const all = txs(relay), retry = all[all.length - 1], gone = new Set(all[3].nf);
  for (const old of all.slice(0, 3)) assert.ok(old.nf.some((nf) => gone.has(nf) || retry.nf.includes(nf)), 'every earlier payment is dead or shares a note with the retry');
});

await t('a refused payment whose notes another payment then holds is still replaced, not taken for one on its way', async () => {
  const chain = fakeChain();
  for (let k = 0; k < 4; k++) chain.shield(5n + BigInt(k), 100n, keys.depositInner(k));
  chain.head = 20n;
  let proofs = 0;
  const relay = relayOf(() => 10n, (n) => (n === 1 ? { state: 'refused' } : { state: 'queued' }));
  const w = open(ROOT, chain, relay, { prove: async (i) => { proofs++; return stubProve(i); } });
  const first = await w.send({ to: payee.address, asset: ETH, units: 150n });
  assert.equal((await first.settled()).state, 'refused');
  await w.send({ to: other.address, asset: ETH, units: 150n }); // takes both notes of the refused one, and is on its way
  assert.deepEqual([...txs(relay)[1].nf].sort(), [...txs(relay)[0].nf].sort());
  await assert.rejects(w.send({ to: payee.address, asset: ETH, units: 150n }), (e) => e.held === true && /another payment that is still on its way/.test(e.message));
  assert.equal(proofs, 2, 'nothing was proven for the retry');
});

await t('two payments the chain reverted are both to be replaced: a spend from the own account that cannot touch both is not proven', async () => {
  const chain = fakeChain();
  [100n, 100n, 100n, 100n, 155n].forEach((v, k) => chain.shield(5n + BigInt(k), v, keys.depositInner(k)));
  chain.head = 20n;
  const relay = relayOf(() => 10n, () => ({ state: 'failed', error: 'reverted on chain' }));
  const w = open(ROOT, chain, relay);
  const sent = [];
  for (let k = 0; k < 2; k++) sent.push(await w.send({ to: payee.address, asset: ETH, units: 150n }));
  for (const s of sent) await s.settled();
  const self = { from: '0x' + '41'.repeat(20) };
  // a note of each reverted one makes 200 at most: 250 would need the 155, and leave one of the two able to land as well
  await assert.rejects(w.send({ to: payee.address, asset: ETH, units: 250n, self }), (e) => e.held === true);
  const again = await w.send({ to: payee.address, asset: ETH, units: 150n, self });
  for (const old of txs(relay)) assert.ok(old.nf.some((nf) => again.tx.nf.includes(nf)), 'each reverted payment shares a note with the retry');
});

done('relayer');
