// The two role machines of a fast bridge swap (dapp/fastbridge-bl.js, dapp/fastbridge-el.js) against a simulated
// Bitcoin and pool on one virtual clock: the whole swap, and what happens when a party is slow, absent, restarted or
// dishonest. Real transactions and the real note validator on the Bitcoin side; the pool's checks mirrored in JS
// (the real guest runs in fast-lane-e2e.test.mjs). Every record goes through JSON, as it does in storage.
//   node tests/fastbridge-sim.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import * as X from '../dapp/adaptor-xswap.js';
import { G, bigintToBytes32 } from '../dapp/bulletproofs.js';
import { bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
import { fetched } from './lib/btc-sim.mjs';
import { pool, ASSET } from './lib/chain-sim.mjs';
import { world, memStore, VALUE } from './lib/fastbridge-world.mjs';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const strip = (h) => String(h).replace(/^0x/, '').toLowerCase();

test('Bitcoin -> Ethereum: the LP ends with the Bitcoin note and the user with the pool note, and each lock is spent once', async () => {
  const w = world();
  const rec = await w.start();
  await w.run(async () => (await w.user())?.phase === 'done' && (await w.lp())?.phase === 'done');
  const lp = await w.lp(), user = await w.user();
  assert.ok(lp.take, 'the LP took the Bitcoin lock');
  assert.ok(await w.noteOf(lp.take.txid, 0), 'the LP\'s Bitcoin note is valid');
  assert.equal(user.takenBy, lp.take.txid);
  const sec = X.deriveSwapSecrets({ seed: w.uKeys.seed, swapId: hexToBytes(rec.id) });
  const O = pool.commitXY(VALUE, '0x' + bytesToHex(bigintToBytes32(sec.rOut)));
  assert.ok(w.poolHolds(pool.leaf(ASSET, O.cx, O.cy, pool.nkToOwner(w.uKeys.nkOut))), 'the user\'s note is in the pool');
  assert.equal(w.evm.locks.leaves.length, 1, 'one lock for one swap');
  assert.equal(w.evm.lockSpent.size, 1);
  assert.deepEqual(w.evm.submitted.map((j) => j.type), ['adaptorlock', 'adaptorclaim']);
});

test('a Bitcoin lock whose refund leaves too little margin only for the moment is waited for, not ended: the Ethereum lock follows once it has room', async () => {
  // the margin is measured from now and from the blocks the refund is still away, so it grows as time passes: a lock of 70 blocks is short of the two hours the deadline needs at the first
  // look and has them half an hour on. A swap ended by that first look (the page's reverse swap was, 11-23: short by under six minutes, and nothing could be done but start again) is a swap lost for nothing.
  const w = world({ lp: { minCsv: 60 }, user: { csvBlocks: 70 } });
  await w.start();
  const first = [];
  await w.run(async () => { const r = await w.lp(); if (r && !first.length) first.push(r.phase); return (await w.user())?.phase === 'done' && r?.phase === 'done'; }, 3000);
  const lp = await w.lp(), user = await w.user();
  assert.equal(lp.phase, 'done', 'the LP locked once the margin was there and the swap ran to its end (it was: ' + lp.phase + (lp.why ? ' - ' + lp.why : '') + ')');
  assert.equal(user.phase, 'done');
  assert.equal(w.evm.locks.leaves.length, 1, 'one lock for one swap');
});

test('a Bitcoin lock whose refund is near for good is never answered: it is waited on while the deadline leaves time, and the swap ends with no Ethereum lock made', async () => {
  const w = world({ lp: { minCsv: 10 }, user: { csvBlocks: 12 } });
  await w.start();
  await w.run(async () => ['aborted', 'refund-wait', 'done'].includes((await w.lp())?.phase), 3000);
  const lp = await w.lp();
  assert.equal(lp.phase, 'aborted', 'a lock that can be refunded within the window is never answered, however long it waits');
  // it ends by the deadline leaving too little time, or by the locker's own refund spending the lock while it waited (a 12-block lock opens its refund in about two hours)
  assert.match(lp.why, /refunded too soon|too little time|spent before it could be answered/);
  assert.equal(w.evm.locks.leaves.length, 0, 'no Ethereum lock was made');
});

test('the LP is unreachable: the user takes its Bitcoin note back once the timelock runs', async () => {
  const w = world();
  w.lpUp = false; w.lpOnline = false;
  await w.start();
  await w.run(async () => (await w.user())?.phase === 'refund-wait');
  assert.match((await w.user()).why, /could not be reached/);
  w.btc.mine(143);
  await w.run(async () => (await w.user())?.phase === 'refunded');
  const user = await w.user();
  assert.ok(await w.noteOf(user.refund.txid, 0), 'the refund is a valid note');
  assert.equal(w.evm.locks.leaves.length, 0, 'nothing was ever locked on Ethereum');
});

test('the user goes silent after the LP has locked: the LP refunds after the deadline, and the user cannot claim late', async () => {
  const w = world();
  await w.start();
  await w.run(async () => (await w.lp())?.phase === 'offered');
  w.userOnline = false;
  const lp0 = await w.lp();
  w.clock.advance(lp0.deadline - w.clock.now() + 5);
  await w.run(async () => (await w.lp())?.phase === 'refunded');
  assert.equal(w.evm.lockSpent.size, 1);
  assert.deepEqual([...w.evm.claims.values()], [[]], 'spent by a refund: no kernel s was ever published');
  // the user returns before its Bitcoin timelock: the offer it finds is too close to, or past, its deadline
  w.userOnline = true;
  await w.run(async () => (await w.user())?.phase === 'refund-wait');
  assert.ok(!w.evm.submitted.some((j) => j.type === 'adaptorclaim'), 'no claim was built');
  w.btc.mine(144);
  await w.run(async () => (await w.user())?.phase === 'refunded');
});

test('the user wakes up with too little time left on the Ethereum deadline: it builds no claim, so no t is published', async () => {
  const w = world();
  await w.start();
  await w.run(async () => (await w.lp())?.phase === 'offered');
  w.userOnline = false;
  w.clock.advance((await w.lp()).deadline - w.clock.now() - 1800);
  w.userOnline = true;
  await w.step();
  await w.step();
  assert.equal((await w.user()).phase, 'refund-wait');
  assert.ok(!w.evm.submitted.some((j) => j.type === 'adaptorclaim'));
  assert.equal(w.evm.claims.size, 0);
});

test('an LP restarted around its lock never locks the swap twice, with its record kept or lost', async () => {
  // (a) the lock is stored, the process dies before it is sent, the new process sends it from the stored bytes
  let w = world({ funds: 2 });
  await w.start();
  w.evm.dieOnce = 'adaptorlock';
  await w.run(async () => (await w.lp())?.lock?.op !== undefined && !!(await w.lp())?.lastError);
  w.restartLp();
  await w.run(async () => (await w.lp())?.phase === 'offered');
  assert.equal(w.evm.locks.leaves.length, 1);
  // (b) the lock landed and the record is gone: the swap's own lock leaf is found in the pool and adopted, no second lock
  w = world({ funds: 2 });
  const rec = await w.start();
  await w.run(async () => (await w.lp())?.phase === 'offered');
  const first = await w.lp();
  w.lpStore.m.clear(); w.lpOffers.clear();
  await w.lp_.receive({ quoteId: 'q1', offer: await sentOffer(w, rec) });
  await w.run(async () => (await w.lp())?.phase === 'offered');
  assert.equal(w.evm.locks.leaves.length, 1, 'adopted, not repeated');
  assert.equal((await w.lp()).lock.lockLeaf, first.lock.lockLeaf);
});

// the Bitcoin lock offer the user sent, rebuilt from its record
async function sentOffer(w, rec) {
  const u = await w.userStore.get(rec.id);
  const sec = X.deriveSwapSecrets({ seed: w.uKeys.seed, swapId: hexToBytes(u.id) });
  return X.makeBtcLockOffer({
    swapId: hexToBytes(u.id), asset: u.asset, value: BigInt(u.amount), rLock: sec.rLock, txid: u.lock.txid, vout: 0, csvBlocks: u.csvBlocks,
    lockerXonly: w.uW.wallet.pub.slice(1), T: sec.T, claimerPub: u.counterClaimPub,
    evm: { asset: u.evmAsset, amount: BigInt(u.evmAmount), recipient: bytesToHex(G.multiply(w.uKeys.dAuth).toRawBytes(true).slice(1)), rOut: sec.rOut },
  });
}

// A world where the user's lock is confirmed and the LP has not been told yet.
async function confirmedLock(over) {
  const w = world(over);
  w.lpUp = false; w.lpOnline = false;
  const rec = await w.start();
  await w.step();
  w.btc.mine(1);
  return { w, rec, offer: async () => JSON.parse(JSON.stringify(await sentOffer(w, rec))) };
}

test('the LP refuses an offer it cannot check against the chain and its quote, and answers none of them with a lock', async () => {
  const cases = [
    ['a swap id that is not the outpoint the lock spends', (o) => ({ ...o, swapId: bytesToHex(X.swapIdOf('d0'.repeat(32), 0)) }), /swap id is not the outpoint/],
    ['a lock to someone else\'s claim key', (o) => ({ ...o, claimerPub: bytesToHex(G.multiply(12345n).toRawBytes(true)) }), /not keyed to my claim key/],
    ['a value the quote does not name', (o) => ({ ...o, btc: { ...o.btc, value: '4000' } }), /differs from the quote|amounts differ/],
    ['an output that does not exist', (o) => ({ ...o, btc: { ...o.btc, vout: 7 } }), /no spendable amount|does not pay the lock|not a valid note/],
  ];
  for (const [name, tamper, why] of cases) {
    const { w, offer } = await confirmedLock();
    const got = await w.lp_.receive({ quoteId: 'q1', offer: tamper(await offer()) });
    assert.equal(got.ok, false, name);
    assert.match(got.why, why, name);
    assert.equal((await w.lpStore.list()).length, 0, name + ': a refusal stores nothing');
    assert.equal(w.evm.locks.leaves.length, 0, name);
  }
  const { w, offer } = await confirmedLock();
  assert.equal((await w.lp_.receive({ quoteId: 'nope', offer: await offer() })).why, 'unknown quote');
  assert.equal((await w.lp_.receive({ quoteId: 'q1', offer: await offer() })).ok, true, 'a refusal is not remembered: the same swap with the right quote is taken');
  const x = await confirmedLock();
  x.w.clock.advance(7200);
  assert.equal((await x.w.lp_.receive({ quoteId: 'q1', offer: await x.offer() })).why, 'quote expired');
});

test('a note already consumed on Ethereum is not answered with a lock', async () => {
  const { w, offer } = await confirmedLock();
  w.btc.consumed.add(`${w.note.txid}:${w.note.vout}`);
  const got = await w.lp_.receive({ quoteId: 'q1', offer: await offer() });
  assert.equal(got.ok, false);
  assert.match(got.why, /consumed on Ethereum/);
});

test('the same offer twice is one swap', async () => {
  const { w, offer } = await confirmedLock();
  const a = await w.lp_.receive({ quoteId: 'q1', offer: await offer() });
  const b = await w.lp_.receive({ quoteId: 'q1', offer: await offer() });
  assert.equal(a.rec.phase, 'accepted');
  assert.equal(b.rec.id, a.rec.id);
  assert.equal((await w.lpStore.list()).length, 1);
});

test('the LP waits for the confirmations its policy asks for before it locks', async () => {
  const w = world({ lpConfs: 3 });
  await w.start();
  await w.run(async () => (await w.lp())?.phase === 'accepted', 200);
  const lockTxid = (await w.user()).lock.txid;
  assert.equal((await w.btc.status(lockTxid)).confirmations >= 1, true);
  while ((await w.btc.status(lockTxid)).confirmations < 3) { await w.step(); assert.equal((await w.lp()).phase, 'accepted', 'not locked at fewer than 3'); w.btc.mine(1); }
  await w.run(async () => (await w.lp())?.phase === 'offered', 200);
  assert.equal(w.evm.locks.leaves.length, 1);
});

test('the user refuses a lock the pool does not show, a changed offer and a deadline that is too close', async () => {
  // a lock that never lands: the user waits out its patience and goes to the refund path
  let w = world();
  w.evm.paused = true;
  await w.start();
  await w.run(async () => (await w.user())?.phase === 'refund-wait', 3000);
  assert.match((await w.user()).why, /never showed|no Ethereum lock/);
  // an offer changed on the way: the leaf no longer matches its terms
  w = world();
  await w.start();
  await w.run(async () => (await w.lp())?.phase === 'offered');
  w.userOnline = false;
  const id = (await w.user()).id;
  w.lpOffers.set(id, { ...w.lpOffers.get(id), amount: '4000' });
  w.userOnline = true;
  await w.run(async () => (await w.user())?.phase === 'refund-wait');
  assert.match((await w.user()).why, /differs from the quote|lock leaf|pre-signature/);
  assert.equal(w.evm.claims.size, 0);
});


// ── stuck states and clock skew: each of these held a swap or its funds with no step to move it ──
const claimSubmitted = async (w) => w.run(async () => !!(await w.user())?.claim?.jobId);

test('the LP takes the Bitcoin when a claim lands in the gap its clock leaves, even after it has decided to refund', async () => {
  const w = world({ lpNowSkew: 900 });
  await w.start();
  await w.run(async () => (await w.lp())?.phase === 'offered');
  w.evm.paused = true;
  await claimSubmitted(w);
  const deadline = (await w.lp()).deadline;
  w.clock.advance(deadline - 200 - w.clock.now());
  await w.step();
  assert.equal((await w.lp()).phase, 'refunding', 'the LP\'s clock is ahead of the chain, so it has decided to refund');
  w.evm.paused = false;
  w.evm.process();
  await w.run(async () => (await w.lp())?.phase === 'done' && (await w.user())?.phase === 'done');
  assert.ok((await w.lp()).take, 'it found the claim and took the lock');
  assert.equal(w.evm.claims.size, 1);
});

test('a claim the relay never answers does not hold the user: after the deadline the note comes back on the timelock', async () => {
  const w = world();
  await w.start();
  await w.run(async () => (await w.lp())?.phase === 'offered');
  w.evm.paused = true;
  await claimSubmitted(w);
  w.clock.advance((await w.lp()).deadline - w.clock.now() + 700);
  await w.step();
  assert.equal((await w.user()).phase, 'refund-wait');
  assert.match((await w.user()).why, /did not land/);
  w.btc.mine(144);
  await w.run(async () => (await w.user())?.phase === 'refunded');
});

test('the timelock refunds the note from any waiting phase, whatever step is stuck', async () => {
  const w = world();
  await w.start();
  await w.run(async () => (await w.lp())?.phase === 'offered');
  w.lpOffers.set((await w.user()).id, { ...w.lpOffers.get((await w.user()).id), lockLeaf: 'zz' }); // an offer nothing can read
  w.btc.mine(150);
  w.userOnline = true;
  await w.run(async () => (await w.user())?.phase === 'refunded');
});

test('a lock sent just before the process died, found too late to answer, is still watched and refunded', async () => {
  const w = world({ funds: 2 });
  await w.start();
  w.evm.dieAfter = 'adaptorlock';
  await w.run(async () => (await w.lp())?.lock?.op !== undefined && !!(await w.lp())?.lastError);
  assert.equal(w.evm.locks.leaves.length, 1, 'the job went through before the process died');
  w.restartLp();
  const lp = await w.lp();
  w.clock.advance(lp.deadline - 3000 - w.clock.now());
  await w.run(async () => (await w.lp())?.phase === 'refunded', 400);
  assert.equal(w.evm.lockSpent.size, 1);
  assert.equal(w.evm.submitted.filter((j) => j.type === 'adaptorlock').length, 1, 'no second lock');
});

test('two overlapping steps of one swap build one lock', async () => {
  const w = world({ funds: 2 });
  w.evm.paused = true;
  await w.start();
  await w.run(async () => (await w.lp())?.phase === 'locking');
  const rec = await w.lp();
  await Promise.all([w.lp_.step(rec), w.lp_.step(rec), w.lp_.step(rec)]);
  assert.equal(w.lEvm.holdings.filter((h) => h.used).length, 1, 'one note was taken for the lock');
  assert.ok(w.evm.submitted.filter((j) => j.type === 'adaptorlock').length <= 1);
});

test('an offer with a field the later steps cannot read is refused before anything is locked', async () => {
  for (const [name, tamper] of [
    ['an output blinding that is not hex', (o) => ({ ...o, evm: { ...o.evm, rOut: 'not-hex' } })],
    ['an output blinding of zero', (o) => ({ ...o, evm: { ...o.evm, rOut: '00'.repeat(32) } })],
    ['a value that is not a number', (o) => ({ ...o, btc: { ...o.btc, value: 'abc' } })],
    ['a refund key that is not a point', (o) => ({ ...o, btc: { ...o.btc, lockerXonly: '00'.repeat(32) } })],
  ]) {
    const { w, offer } = await confirmedLock();
    const got = await w.lp_.receive({ quoteId: 'q1', offer: tamper(await offer()) });
    assert.equal(got.ok, false, name);
    assert.equal(w.evm.locks.leaves.length, 0, name);
  }
});

test('a published Ethereum offer with a field that is not a number is refused and the user goes to its refund', async () => {
  const w = world();
  await w.start();
  await w.run(async () => (await w.lp())?.phase === 'offered');
  const id = (await w.user()).id;
  w.lpOffers.set(id, { ...w.lpOffers.get(id), amount: 'abc' });
  await w.run(async () => (await w.user())?.phase === 'refund-wait');
  assert.match((await w.user()).why, /malformed offer/);
  assert.equal(w.evm.claims.size, 0);
});

test('the take is signed over the lock output\'s real sats value, whatever the locker chose', async () => {
  const { w, rec, offer } = await confirmedLock();
  w.btc.txs.get(rec.lock.txid).esplora.vout[0].value = 1000;
  const seen = [];
  const claimTransfer = w.lBtc.tx.claimTransfer;
  w.lBtc.tx.claimTransfer = (a) => { seen.push(a.lockOut.value); return claimTransfer(a); };
  w.lpUp = true; w.lpOnline = true;
  assert.equal((await w.lp_.receive({ quoteId: 'q1', offer: await offer() })).ok, true);
  await w.run(async () => (await w.lp())?.phase === 'done' || !!(await w.lp())?.take, 600);
  assert.deepEqual(seen, [1000]);
});

test('an offer that reaches the LP long after the lock confirmed is not answered', async () => {
  const { w, offer } = await confirmedLock();
  w.quote.validUntil += 100_000;
  w.clock.advance(4000);
  const got = await w.lp_.receive({ quoteId: 'q1', offer: await offer() });
  assert.equal(got.ok, false);
  assert.match(got.why, /too late/);
});

test('an LP that answers offers for two hours answers one that came after an hour, and still not one that comes after two: slow blocks leave a lock waiting for its third confirmation', async () => {
  const late = await confirmedLock({ lp: { maxOfferAgeSecs: 7200 } });
  late.w.quote.validUntil += 100_000;
  late.w.clock.advance(4000);
  const got = await late.w.lp_.receive({ quoteId: 'q1', offer: await late.offer() });
  assert.equal(got.ok, true, got.why);
  const later = await confirmedLock({ lp: { maxOfferAgeSecs: 7200 } });
  later.w.quote.validUntil += 100_000;
  later.w.clock.advance(7300);
  const no = await later.w.lp_.receive({ quoteId: 'q1', offer: await later.offer() });
  assert.equal(no.ok, false);
  assert.match(no.why, /too late/);
});

test('an LP with no note of the exact size has one made, once, and does not look for it on every tick', async () => {
  const w = world({ funds: 0 });
  w.lEvm.fund(VALUE * 2n, 'big');                                   // one note, twice the size
  let made = 0, tries = 0;
  const lockOp = w.lEvmCtx.lockOp;
  w.lEvmCtx.lockOp = async (a) => { tries++; return lockOp(a); };
  w.lEvmCtx.prepare = async ({ rec }) => { made++; w.lEvm.fund(BigInt(rec.offer.evm.amount), 'cut'); };
  await w.start();
  await w.run(async () => (await w.user())?.phase === 'done' && (await w.lp())?.phase === 'done');
  assert.equal(made, 1);
  assert.equal(tries, 2, 'once without the note, once with it');
  assert.equal(w.evm.locks.leaves.length, 1);
});

test('an LP that cannot make a note of the exact size tries again within a minute and gives up when it is too late to lock', async () => {
  const w = world({ funds: 0 });
  let prepares = 0, tries = 0;
  const at = [];
  w.lEvmCtx.prepare = async () => { prepares++; throw new Error('no single note covers the amount'); };
  const lockOp = w.lEvmCtx.lockOp;
  w.lEvmCtx.lockOp = async (a) => { tries++; at.push(w.clock.now()); return lockOp(a); };
  await w.start();
  await w.run(async () => (await w.lp())?.phase === 'aborted');
  const lp = await w.lp();
  assert.match(lp.why, /too late to lock/);
  assert.equal(w.evm.locks.leaves.length, 0, 'nothing was locked');
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  assert.ok(Math.min(...gaps) >= 30, `two tries ${Math.min(...gaps)} s apart`);   // never faster than the first retry (buildRetrySecs); the wait grows to buildRetryMaxSecs
  assert.ok(prepares >= 5 && prepares === tries, `${prepares} prepares, ${tries} tries`);
  assert.match(lp.lastError || '', /no single note covers/);
});

test('a take whose commit never spreads (its funding coin was spent elsewhere) is built again once it has had time, and then goes', async () => {
  const w = world();
  let failing = true, attempts = 0;
  const real = w.lBtc.broadcast;
  w.lBtc.broadcast = async (...a) => { if (failing) { attempts++; throw new Error('broadcast refused: txn-mempool-conflict'); } return real(...a); };
  const rec = await w.start();
  await w.run(async () => ((await w.lp())?.takeRebuilds || 0) >= 1);
  const stalled = await w.lp();
  assert.ok(attempts >= 2 && stalled.takeRebuilds >= 1, `rebuilt (${attempts} tries, ${stalled.takeRebuilds} rebuilds)`);
  failing = false;
  await w.run(async () => (await w.user())?.phase === 'done' && (await w.lp())?.phase === 'done');
  assert.equal((await w.lp()).phase, 'done');
  void rec;
});

test('a take whose commit cannot be read (every explorer limits the LP) is not built again: a read that failed is not a transaction that is not there', async () => {
  const w = world();
  let failing = true, attempts = 0;
  const real = w.lBtc.broadcast, realFetch = w.lBtc.fetchTx;
  w.lBtc.broadcast = async (...a) => { if (failing) { attempts++; throw new Error('broadcast refused: every explorer is rate limited'); } return real(...a); };
  w.lBtc.fetchTx = async (id) => { if (failing && attempts >= 1) throw new Error('/tx -> 429 slow down'); return realFetch(id); };   // (from the first refused broadcast on)
  await w.start();
  await w.run(async () => attempts >= 2);
  w.clock.advance(1200);                                   // well past the ten minutes a pair has to spread
  const before = attempts;
  await w.run(async () => attempts >= before + 3);
  assert.equal(((await w.lp()).takeRebuilds || 0), 0, 'not built again on a read that failed');
  failing = false;
  await w.run(async () => (await w.user())?.phase === 'done' && (await w.lp())?.phase === 'done');
  assert.equal((await w.lp()).phase, 'done');
});

// The simulated chain sends a pair again with no complaint; a node does not. Once a take has confirmed, its commit's output is spent by its reveal, and a node refuses the commit
// as having no inputs (bad-txns-inputs-missingorspent). A live provider's swaps all sat in `taking` for hours for this: the take had landed, the step sent it again every tick,
// threw at the refusal, and never reached the check that ends the swap (two ended only when a block came between the send and the check).
const refusesConfirmed = (w) => {
  const real = w.lBtc.broadcast, log = { sentUnconfirmed: 0, afterConfirm: 0 };
  w.lBtc.broadcast = async (pair, ...rest) => {
    if ((await w.lBtc.status(pair.txid)).confirmations) { log.afterConfirm++; throw new Error('broadcast refused: sendrawtransaction RPC error: {"code":-25,"message":"bad-txns-inputs-missingorspent"}'); }
    log.sentUnconfirmed++;
    return real(pair, ...rest);
  };
  return log;
};

test('a take that has confirmed is not sent again, and the swap ends: a node refuses it as missing its inputs, which is no failure, while one not yet confirmed is still sent each step', async () => {
  const w = world();
  const sends = refusesConfirmed(w);
  await w.start();
  await w.run(async () => (await w.user())?.phase === 'done' && (await w.lp())?.phase === 'done');
  const lp = await w.lp();
  assert.equal(lp.phase, 'done'); assert.ok(lp.take && !lp.lastError, 'the LP took the Bitcoin and ended without an error standing');
  assert.ok(await w.noteOf(lp.take.txid, 0), 'its Bitcoin note is valid');
  assert.ok(sends.sentUnconfirmed >= 2, `the take was sent again while it waited for a block (${sends.sentUnconfirmed} sends), so a dropped one is not lost`);
  assert.equal(sends.afterConfirm, 0, 'and not once after it had confirmed');
});

test('a take whose status cannot be read just now is still sent, and the swap ends once it can be read', async () => {
  const w = world();
  const sends = refusesConfirmed(w);
  const realStatus = w.lBtc.status;
  let unreadable = 0;
  w.lBtc.status = async (txid) => { const t = (await w.lp())?.take?.txid; if (t && txid === t && unreadable < 6) { unreadable++; throw new Error('the explorer did not answer'); } return realStatus(txid); };
  await w.start();
  await w.run(async () => (await w.user())?.phase === 'done' && (await w.lp())?.phase === 'done');
  assert.equal((await w.lp()).phase, 'done'); assert.equal(unreadable, 6, 'the status failed as often as it was made to');
  assert.ok(sends.sentUnconfirmed >= 1);
});

let passed = 0, ran = 0;
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
for (const [name, fn] of tests) {
  if (ONLY && !ONLY.test(name)) continue;
  ran++;
  const t0 = Date.now();
  try { await fn(); passed++; console.log(`  ok - ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; }
}
if (fetched.length) { console.log('network reads attempted:', [...new Set(fetched)]); process.exitCode = 1; }
console.log(`\n${passed}/${ran} fastbridge simulation checks passed`);
process.exit(process.exitCode || 0);
