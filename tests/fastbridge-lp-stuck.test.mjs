// A price and a limit for stuck TAC (fastbridge-lp/lib/stuck.mjs): the settings, the kinds told apart, the room, and whole swaps through the provider's service on the
// simulated Bitcoin and pool. The verdicts on a note's history are given by each test; the bridge's own trace is not asked here.
//   node tests/fastbridge-lp-stuck.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeCounter } from '../dapp/fastbridge-http.js';
import { termsOf } from '../dapp/fastbridge-client.js';
import { stuckConfig, kindOf, makeStuck, takeToReverse, shelfOf, MAX_LOCK_HOPS, MAX_NOTE_HOPS } from '../fastbridge-lp/lib/stuck.mjs';
import { applyEnv } from '../fastbridge-lp/lib/env-config.mjs';
import { makeFileStore } from '../fastbridge-lp/lib/store.mjs';
import { makeLpService } from '../fastbridge-lp/lib/service.mjs';
import { reverseKeyOf } from '../fastbridge-lp/lib/reverse.mjs';
import { makeAdaptorBtcTx, tacitKit } from '../dapp/adaptor-btc-tx.js';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import { makeReverseService } from '../dapp/fastbridge-reverse-provider.js';
import { makeReverseClient, makeReverseCounter } from '../dapp/fastbridge-reverse-client.js';
import { bigintToBytes32 } from '../dapp/bulletproofs.js';
import { bytesToHex, hexToBytes, sha256 } from '../dapp/vendor/tacit-deps.min.js';
import { tacit, te, scalar } from './lib/btc-sim.mjs';
import { makeEvmParty, pool, ASSET } from './lib/chain-sim.mjs';
import { VALUE, world, memStore } from './lib/fastbridge-world.mjs';
import { configFor, startSwap, bothDone } from './lib/lp-harness.mjs';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const dirs = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'fb-stuck-')); dirs.push(d); return d; };
const store = () => { const s = memStore(); return { ...s, del: async (id) => { s.m.delete(id); } }; };
const idOf = (n) => `${n.txid}:${n.vout}`;
const n = (c, vout = 0) => ({ txid: c.repeat(64), vout });
const vetOf = (table, asked = []) => async (ns) => { asked.push(...ns.map(idOf)); return new Map(ns.map((x) => [idOf(x), table[x.txid[0]]]).filter(([, v]) => v)); };
const TRACKED = { state: 'tracked' }, EXIT = { state: 'unprovable', through: 'shielded' }, hops = (h) => ({ state: 'traced', hops: h });

test('settings: off unless asked for, both values needed, and one that is not valid stops the process', () => {
  assert.equal(stuckConfig({}), null);
  assert.deepEqual(stuckConfig({ stuck: { feeBps: 400, maxTac: '1000.5' } }), { feeBps: 400, max: 100_050_000_000n, long: 'take' });
  for (const bad of [true, {}, { feeBps: 400 }, { maxTac: 10 }, { feeBps: 0, maxTac: 10 }, { feeBps: 5001, maxTac: 10 }, { feeBps: 1.5, maxTac: 10 }, { feeBps: 1, maxTac: 0 }, { feeBps: 1, maxTac: '-1' }, { feeBps: 1, maxTac: '1e3' }, { feeBps: 1, maxTac: 1, long: 'maybe' }]) {
    assert.throws(() => stuckConfig({ stuck: bad }), /^Error: stuck/, JSON.stringify(bad));
  }
  const env = (e, C = {}) => stuckConfig(applyEnv(C, e));
  assert.equal(env({}), null, 'nothing set, nothing changed');
  assert.equal(applyEnv({}, {}).stuck, undefined);
  assert.deepEqual(env({ FB_LP_STUCK_FEE_BPS: '300', FB_LP_STUCK_MAX_TAC: '50', FB_LP_STUCK_LONG: 'refuse' }), { feeBps: 300, max: 5_000_000_000n, long: 'refuse' });
  assert.equal(env({ FB_LP_STUCK_FEE_BPS: '300' }, { stuck: { feeBps: 1, maxTac: 5 } }).feeBps, 300, 'the environment wins');
  assert.throws(() => env({ FB_LP_STUCK_FEE_BPS: '300' }), /maxTac/, 'a price with no limit does not start');
  assert.throws(() => env({ FB_LP_STUCK_MAX_TAC: '50' }), /feeBps/);
});

test('the kinds: read from the notes, and from the lock itself when the notes alone do not say', async () => {
  const kind = (table, inputs = ['1'], asked = []) => kindOf({ inputs: inputs.map((c) => n(c)), lock: n('9'), vet: vetOf(table, asked) });
  let asked = [];
  assert.deepEqual(await kind({ 1: TRACKED }, ['1'], asked), { kind: 'clean', seen: true });
  assert.equal(asked.length, 1, 'a tracked note needs no look at the lock');
  assert.deepEqual(await kind({ 1: TRACKED, 2: EXIT }, ['1', '2']), { kind: 'exit', seen: true }, 'one such note makes the whole lock so');
  assert.deepEqual(await kind({ 1: { state: 'long', hops: 256 } }), { kind: 'long', seen: true });
  // the limits, each counting the transfers still to come: 253 + the lock + the take = 255, which the proof folds
  assert.equal(MAX_NOTE_HOPS + 2, 255); assert.equal(MAX_LOCK_HOPS + 1, 255);
  assert.equal((await kind({ 1: hops(253), 9: hops(254) })).kind, 'clean');
  assert.deepEqual(await kind({ 1: hops(254), 9: hops(255) }), { kind: 'long', seen: true });
  assert.deepEqual(await kind({ 1: hops(200), 2: hops(200), 9: { state: 'long', hops: 256 } }, ['1', '2']), { kind: 'long', seen: false }, 'two notes that were fine, merged into one that is not');
  assert.equal((await kind({ 1: hops(200), 2: hops(200), 9: hops(230) }, ['1', '2'])).kind, 'clean', 'a history two notes share is counted once');
  assert.deepEqual(await kind({ 1: TRACKED, 2: hops(5), 9: { state: 'unprovable', through: 'arrived' } }, ['1', '2']), { kind: 'exit', seen: false });
  for (const t of [{}, { 1: { state: 'unread' } }, { 1: hops(5) }, { 1: hops(5), 9: { state: 'unread' } }]) assert.equal(await kind(t), null, 'not read is not a guess');
});

// a policy on its own, over a service that is only its holds
const alone = ({ max = 1000n, long = 'take', table = { 1: EXIT, 2: { state: 'long' }, 3: TRACKED }, spent = {} } = {}) => {
  const clock = { t: 1_800_000_000 }, swaps = memStore(), kept = store(), alerts = [], quotes = new Map(), reservations = new Map();
  const s = makeStuck({ cfg: { feeBps: 400, max, long }, vet: vetOf(table), store: kept, swaps, btc: { outspend: async (id) => { if (spent.down) throw new Error('down'); return spent[id] || null; } }, now: () => clock.t, alert: (a) => alerts.push(a) });
  s.bind({ reservations, quoter: { get: async (id) => quotes.get(id) || null } });
  const priced = (k, btcValue, until = clock.t + 300) => { const id = '02' + k.repeat(120); quotes.set(id, { id, btcValue: String(btcValue), lineage: true }); if (until) reservations.set(id, { amount: 1n, until }); return id; };
  const lock = (c, note, value, o = {}) => s.screen([n(note)], { tx: { txid: c.repeat(64) }, vout: 0, value: BigInt(value), ...o });
  const rec = (c, phase, more = {}) => swaps.put({ id: 'swap' + c, lockTxid: c.repeat(64), lockVout: 0, phase, ...more });
  return { s, clock, swaps, kept, alerts, quotes, reservations, priced, lock, rec, spent };
};

test('the screen: an exit only at its price, a long history at the plain price as long as there is room, clean TAC always', async () => {
  const a = alone();
  assert.equal(await a.lock('a', '3', 10_000), null, 'clean TAC is not counted, whatever its size');
  assert.equal((await a.s.holds()).total, 0n);
  assert.match((await a.lock('b', '1', 100)).why, /only at its price/);
  assert.equal(await a.lock('b', '1', 100, { lineage: true }), null);
  assert.equal(await a.lock('c', '2', 200), null, 'an older page, which cannot know, is still answered');
  const { quotes, shelf, ...held } = await a.s.holds();
  assert.deepEqual(held, { long: 200n, exit: 100n, total: 300n }); assert.equal(shelf, 0n);
  assert.equal(await a.lock('c', '2', 200), null, 'the same lock again is counted once');
  assert.equal((await a.s.holds()).total, 300n);
  assert.match((await a.lock('d', '2', 701)).why, /as much TAC/);
  assert.equal(a.alerts.length, 1); assert.match(a.alerts[0].msg, /no room for more stuck TAC/);
  assert.match((await a.lock('e', '1', 701, { lineage: true })).why, /as much TAC/, 'a price does not buy past the limit');
  assert.equal(a.alerts.length, 1, 'said once an hour');
  assert.equal(await a.lock('d', '2', 700), null, 'to the last unit');
  assert.equal((await alone({ table: {} }).lock('a', '1', 1, { lineage: true })).retry, true, 'a history that could not be read is asked for again');
});

test('long: refuse turns away a long note at the plain price, but not a merge no page could have known of', async () => {
  const a = alone({ long: 'refuse', table: { 1: { state: 'long' }, 2: hops(200), 9: { state: 'long' } } });
  assert.match((await a.lock('9', '1', 10)).why, /only at its price/);
  assert.equal(await a.lock('9', '1', 10, { lineage: true }), null);
  assert.equal(await a.lock('9', '2', 10), null, 'the note was fine, the lock is not');
  assert.equal((await a.s.holds()).long, 10n);
});

test('two locks at the same moment cannot share the last of the room', async () => {
  const a = alone({ max: 1000n });
  const r = await Promise.all(['a', 'b', 'c'].map((c) => a.lock(c, '1', 600, { lineage: true })));
  assert.equal(r.filter((x) => x === null).length, 1);
  assert.equal((await a.s.holds()).total, 600n);
});

test('a hold sets its room aside: what comes after cannot take it, and its own lock is never refused for it', async () => {
  const a = alone({ max: 1000n }), id = a.priced('a', 800);
  assert.equal(await a.s.room(), 200n);
  assert.match((await a.lock('b', '2', 300)).why, /as much TAC/, 'not from under a hold');
  assert.equal(await a.lock('c', '1', 800, { lineage: true, quoteId: id }), null);
  assert.equal(await a.s.room(), 200n, 'counted once while both the lock and its hold are there');
  a.reservations.delete(id);
  assert.equal(await a.s.room(), 200n);
  const late = a.priced('b', 150, a.clock.t - 1);
  assert.equal(await a.s.promised(), 0n, 'a hold that ran out holds nothing');
  a.priced('c', 100);
  assert.match((await a.lock('d', '1', 150, { lineage: true, quoteId: late })).why, /as much TAC/, 'and its lock takes what room there is, not another\'s');
});

test('the room comes back when a swap ends without the TAC, and when the TAC taken leaves the address; not when nobody can say', async () => {
  const a = alone({ max: 1000n });
  for (const c of ['a', 'b', 'c', 'd']) await a.lock(c, '1', 100, { lineage: true });
  await a.rec('a', 'refunded'); await a.rec('b', 'offered'); await a.rec('c', 'done', { take: { txid: 'take-c' }, takes: ['take-old', 'take-c'] });
  assert.equal((await a.s.holds()).total, 300n, 'the refunded one is not held; one with no record yet is');
  a.clock.t += 901;
  assert.equal((await a.s.holds()).total, 200n, 'an offer that came to nothing is let go');
  a.spent.down = true; a.spent['take-c'] = 'x';
  assert.equal((await a.s.holds()).total, 200n, 'an explorer that is down does not free room');
  a.spent.down = false; a.clock.t += 601;
  assert.equal((await a.s.holds()).total, 100n);
  assert.deepEqual((await a.kept.list()).map((e) => e.id[0]), ['b'], 'and it is not kept');
});

test('a restart forgets nothing', async () => {
  const dir = tmp(), clock = 1_800_000_000, swaps = memStore();
  const make = () => makeStuck({ cfg: { feeBps: 1, max: 1000n, long: 'take' }, vet: vetOf({ 1: EXIT }), store: makeFileStore(dir), swaps, btc: { outspend: async () => null }, now: () => clock });
  assert.equal(await make().screen([n('1')], { lineage: true, tx: { txid: 'a'.repeat(64) }, vout: 0, value: 900n }), null);
  assert.equal(await make().room(), 100n);
});

// ── through the provider's service, as server.mjs puts it together ──
async function provider({ max, verdict, long = 'take', on = true, feeBps = 1000, shelved = false }) {
  let svc = null, handle = null;
  const w = world({ funds: 0, userCounter: () => makeCounter(async (method, path, body) => handle({ method, path, body })) });
  w.lEvm.fund(VALUE, 'plain'); w.lEvm.fund(VALUE - (VALUE * BigInt(feeBps)) / 10000n, 'priced');
  const config = configFor(w, { reserve: { maxUnbackedShare: 1 } }), kept = store();
  let stuck = null;
  if (on) {
    stuck = makeStuck({ cfg: { feeBps, max, long }, vet: async (ns) => new Map(ns.map((x) => [idOf(x), verdict])), store: kept, swaps: w.lpStore, btc: w.lBtc, now: w.clock.now, shelved, shelfSecs: 0 });
    if (shelved) {
      const kit = tacitKit(tacit), builder = makeAdaptorBtcTx({ prims: w.lW.prims, kit }), reverseKey = reverseKeyOf(bigintToBytes32(scalar('lp/btc-wallet')));
      w.rW = makeBtcWallet({ priv: reverseKey, hrp: 'tb', fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('offline'); }, fetchFeeRate: async () => 3 });
      w.lBtc.tx = w.btc.adapter({ prims: w.lW.prims, sats: null, builder: { ...builder, claimTransfer: takeToReverse({ builder, kit, reverseKey, isStuck: stuck.isStuck, script: w.rW.prims.p2wpkhScript(w.rW.wallet.pub), make: (o) => makeAdaptorBtcTx({ prims: w.lW.prims, ...o }) }) } }).tx;      // (the sim sends only what an adapter of its own built)
    }
    config.anyTac = false; config.quote.lineageBps = feeBps; config.policy.screen = stuck.screen;
  }
  svc = makeLpService({ seed: w.lKeys.seed, btc: w.lBtc, evm: w.lEvmCtx, swaps: w.lpStore, quoteStore: store(), config, now: w.clock.now });
  if (stuck) stuck.bind(svc);
  await svc.start();
  handle = stuck ? stuck.wrap(svc.handle) : svc.handle;
  w.lpTick = () => svc.tick();
  const ask = async (method, path, body = null) => { const r = await handle({ method, path, body }); return { status: r.status, body: r.body }; };
  return { w, svc, stuck, ask };
}

test('without the setting the daemon is as it was: any TAC, no price, nothing new in its answers', async () => {
  const { ask } = await provider({ on: false });
  const i = (await ask('GET', '/info')).body, q = (await ask('POST', '/quote', { amount: '5000' })).body;
  assert.equal(i.anyTac, true); assert.equal('lineageBps' in i, false); assert.equal('longPriced' in q, false);
  assert.equal((await ask('POST', '/quote', { amount: '5000', lineage: true })).status, 400);
});

test('a whole swap of TAC from the shielded pool: priced, held, locked, claimed and taken; it counts until it leaves, and the next is turned away with nothing locked', async () => {
  const { w, ask, stuck } = await provider({ max: 7000n, verdict: EXIT });
  const i = (await ask('GET', '/info')).body;
  assert.equal(i.anyTac, false); assert.equal(termsOf(i).lineageBps, 1000, 'a page reads the price from the terms');
  const q = (await ask('POST', '/quote', { amount: String(VALUE), lineage: true })).body;
  assert.equal(q.evmAmount, '4500', '5,000 less 10%');
  assert.equal((await ask('POST', '/reserve', { quoteId: q.id })).body.ok, true);
  assert.equal(await stuck.room(), 2000n);
  await startSwap(w, q);
  await w.run(bothDone(w));
  assert.equal((await stuck.holds()).exit, VALUE, 'the TAC taken is here, and is stuck');
  const more = await ask('POST', '/quote', { amount: '5000', lineage: true });
  assert.equal(more.status, 400); assert.match(more.body.error, /as much TAC/);
  assert.equal('lineageBps' in (await ask('GET', '/info')).body, true, 'there is still room for a small one');
  assert.equal((await ask('POST', '/quote', { amount: '2000' })).status, 200, 'and clean TAC is quoted as ever');
  // the note taken is where the policy looks for it: output 0 of the take
  const rec = await w.lp();
  assert.ok(await w.noteOf(rec.take.txid, 0), 'a note is there');
  assert.equal(await w.lBtc.outspend(rec.take.txid, 0), null);
});

test('the terms name no price once there is no room for the least amount', async () => {
  const { ask, stuck } = await provider({ max: 5500n, verdict: EXIT });
  const q = (await ask('POST', '/quote', { amount: '5000', lineage: true })).body;
  assert.equal((await ask('POST', '/reserve', { quoteId: q.id })).body.ok, true);
  assert.equal(await stuck.room(), 500n);
  assert.equal('lineageBps' in (await ask('GET', '/info')).body, false);
  assert.equal((await ask('POST', '/quote', { amount: '1000', lineage: true })).status, 400);
});

test('two quotes for the same room: one is held, the other is told before anything is locked', async () => {
  const { ask } = await provider({ max: 1500n, verdict: EXIT });
  const [a, b] = [(await ask('POST', '/quote', { amount: '1000', lineage: true })).body, (await ask('POST', '/quote', { amount: '1000', lineage: true })).body];
  const r = await Promise.all([a, b].map((q) => ask('POST', '/reserve', { quoteId: q.id })));
  assert.deepEqual(r.map((x) => x.body.ok).sort(), [false, true]);
  const won = r[0].body.ok ? a : b;
  assert.equal((await ask('POST', '/reserve', { quoteId: won.id })).body.ok, true, 'asked again, the hold stands');
});

test('a whole swap of a long history from a page that knows nothing of the price: done as before, and counted', async () => {
  const { w, ask, stuck } = await provider({ max: 7000n, verdict: { state: 'long', hops: 256 } });
  const q = (await ask('POST', '/quote', { amount: String(VALUE) })).body;
  assert.equal(q.longPriced, true); assert.equal(q.evmAmount, String(VALUE));
  await startSwap(w, q);
  await w.run(bothDone(w));
  assert.equal((await stuck.holds()).long, VALUE);
});

test('a whole swap of clean TAC: as before, and not counted', async () => {
  const { w, ask, stuck } = await provider({ max: 1n, verdict: TRACKED });
  await startSwap(w, (await ask('POST', '/quote', { amount: String(VALUE) })).body);
  await w.run(bothDone(w));
  assert.equal((await stuck.holds()).total, 0n);
});

// the notes a key can open among a transaction's outputs, read as the wallet's own scan reads them
async function openedBy(w, wal, txid) {
  const tx = await w.lBtc.fetchTx(txid), dec = tacit.decodeCXferBppPayload(tacit.txOutputEnvelope(tx).payload), f = tx.vin[1], spk = bytesToHex(wal.prims.p2wpkhScript(wal.wallet.pub));
  const anchorBytes = new Uint8Array(36); anchorBytes.set(hexToBytes(f.txid).reverse()); new DataView(anchorBytes.buffer).setUint32(32, f.vout, true);
  return dec.outputs.flatMap((o, vout) => {
    if (tx.vout[vout].scriptpubkey !== spk) return [];
    const r = tacit.openTransferOutput({ priv: wal.wallet.priv, pub: wal.wallet.pub, senderPubHex: null, anchorBytes, vout, ct: o.encryptedAmount, commitment: o.commitment });
    return r && r.amount > 0n ? [{ txid, vout, value: tx.vout[vout].value, amount: r.amount, blinding: r.blinding }] : [];
  });
}

test('the whole circle: stuck TAC is taken straight to the reverse address, sold there to a user going to Bitcoin, and the provider has TAC in the pool again', async () => {
  const { w, ask, stuck } = await provider({ max: 7000n, verdict: EXIT, shelved: true });
  const shelf = { notes: [] }, rswaps = memStore();
  stuck.shelf(() => shelfOf({ inventory: { notes: async () => shelf.notes }, swaps: rswaps }));
  const q = (await ask('POST', '/quote', { amount: String(VALUE), lineage: true })).body;
  assert.equal((await ask('POST', '/reserve', { quoteId: q.id })).body.ok, true);
  await startSwap(w, q);
  await w.run(bothDone(w));
  const take = (await w.lp()).take.txid;
  assert.deepEqual(await openedBy(w, w.lW, take), [], 'nothing of it is at the main address');
  assert.equal((await stuck.holds()).exit, VALUE, 'taken and not yet seen on the shelf: still counted');
  shelf.notes = await openedBy(w, w.rW, take);
  assert.deepEqual(shelf.notes.map((n) => [n.vout, n.amount]), [[0, VALUE]], 'the reverse key opens it from the chain alone');
  assert.ok(await w.noteOf(take, 0), 'and it is a valid note');
  let h = await stuck.holds();
  assert.deepEqual([h.exit, h.shelf, h.total], [0n, VALUE, VALUE], 'counted once, now as what is on the shelf');

  // the reverse service sells from that address, with the note as the lock takes it; a user sends 3,000 of private TAC and gets Bitcoin TAC
  const { rW } = w, buyerKeys = { ...w.uKeys }, SEND = 3000n;
  const uEvm = makeEvmParty({ evm: w.evm, keys: buyerKeys, clock: w.clock }), lEvm = makeEvmParty({ evm: w.evm, keys: w.lKeys, clock: w.clock });
  uEvm.fund(SEND, 'buyer');
  let coin = 0;
  const sats = () => [{ txid: bytesToHex(sha256(te('shelf-coin/' + coin++))), vout: 0, value: 200_000 }], kit = tacitKit(tacit), e = w.evm;
  const rBtc = w.btc.adapter({ prims: rW.prims, builder: makeAdaptorBtcTx({ prims: rW.prims, kit }), sats }), uBtc = w.btc.adapter({ prims: w.uW.prims, builder: makeAdaptorBtcTx({ prims: w.uW.prims, kit }), sats });
  const pick = (p, op) => ({ now: e.now, lockPosition: e.lockPosition, submit: e.submit, findClaim: e.findClaim, lockNullifier: pool.nullifier, ...op });
  const rs = makeReverseService({
    seed: w.lKeys.seed, btc: rBtc, evm: pick(lEvm, { recipient: lEvm.recipient, claimOp: lEvm.claimOp, claimStatus: e.jobStatus }), swaps: rswaps, quotes: memStore(), offers: memStore(), evmOffers: memStore(),
    inventory: { notes: async () => shelf.notes }, now: w.clock.now,
    config: { quote: { btcAsset: bytesToHex(w.etch.asset), evmAsset: ASSET, minAmount: 1000n, maxAmount: 1_000_000n, feeBps: 0, flatFee: 0n, validSecs: 600 }, csvBlocks: 144, evmWindowSecs: 4 * 3600, maxOpen: 2, minConfsFor: () => 1, refreshSecs: 0 },
  });
  const client = makeReverseClient({
    lp: makeReverseCounter(async (method, path, body) => { const r = await rs.handle({ method, path, body }); return { status: r.status, body: r.body }; }), btc: uBtc, store: memStore(), quoteStore: memStore(), seed: w.uKeys.seed, now: w.clock.now, policy: { startGraceSecs: 6 * 3600 },
    evm: pick(uEvm, { jobStatus: e.jobStatus, lockSpent: e.lockSpentFn, lockOp: uEvm.lockOp, refundOp: uEvm.refundOp, refundKey: uEvm.refundKey, available: uEvm.available }),
  });
  await client.start({ quote: await client.quote(SEND) });
  const sale = async () => (await rswaps.list())[0];
  for (let i = 0; i < 600 && !((await sale())?.phase === 'done' && (await client.records())[0]?.phase === 'done'); i++) { await rs.tick(); await client.pump(); e.process(); w.clock.advance(60); if (i % 10 === 9) w.btc.mine(1, { advance: false }); }
  const sold = await sale(), bought = (await client.records())[0];
  assert.deepEqual([sold.phase, bought.phase], ['done', 'done']);
  assert.ok(await w.noteOf(bought.takeTxid, 0), 'the buyer has a valid note on Bitcoin');
  assert.equal(sold.evmAmount, String(SEND), 'and the provider the same in the pool: face value');
  shelf.notes = await openedBy(w, rW, sold.lock.txid);
  assert.deepEqual(shelf.notes.map((n) => n.amount), [VALUE - SEND], 'what was not sold came back to the shelf');
  h = await stuck.holds();
  assert.equal(h.total, VALUE - SEND, 'and is still counted');
  assert.equal(await stuck.room(), 7000n - (VALUE - SEND));
});

test('clean TAC is taken to the main address as ever, with the reverse side on', async () => {
  const { w, ask, stuck } = await provider({ max: 7000n, verdict: TRACKED, shelved: true });
  stuck.shelf(async () => ({ ids: new Set(), total: 0n }));
  await startSwap(w, (await ask('POST', '/quote', { amount: String(VALUE) })).body);
  await w.run(bothDone(w));
  const take = (await w.lp()).take.txid;
  assert.deepEqual((await openedBy(w, w.lW, take)).map((x) => x.amount), [VALUE]);
  assert.deepEqual(await openedBy(w, w.rW, take), []);
});

test('the shelf: what an open send has locked still counts, one that cannot be read is asked for again, and the last good read stands', async () => {
  const swaps = memStore(), notes = [{ ...n('5'), amount: 100n }];
  await swaps.put({ id: 'a', phase: 'locking', amount: '40', noteInputs: [n('6')] }); await swaps.put({ id: 'b', phase: 'locking', amount: '70', noteInputs: [n('5')] }); await swaps.put({ id: 'c', phase: 'done', amount: '9', noteInputs: [n('7')] });
  assert.equal((await shelfOf({ inventory: { notes: async () => notes }, swaps })).total, 140n, 'a lock whose note is still listed is not counted twice');
  const { ask, stuck } = await provider({ max: 5000n, verdict: EXIT, shelved: true });
  assert.equal('lineageBps' in (await ask('GET', '/info')).body, false, 'not read yet: no price is offered');
  assert.equal((await ask('POST', '/quote', { amount: '1000', lineage: true })).status, 503);
  assert.equal((await ask('POST', '/quote', { amount: '1000' })).status, 200, 'clean TAC does not wait for it');
  assert.equal((await stuck.screen([n('1')], { lineage: true, tx: { txid: 'a'.repeat(64) }, vout: 0, value: 1n })).retry, true);
  let up = true; stuck.shelf(async () => { if (!up) throw new Error('down'); return { ids: new Set(), total: 1000n }; });
  assert.equal(await stuck.room(), 4000n);
  up = false; assert.equal(await stuck.room(), 4000n);
});

test('a restart: a take is built for the same address as before', async () => {
  const kept = store(); await kept.put({ id: `${'a'.repeat(64)}-0`, kind: 'exit', value: '1', at: 0 });
  const s = makeStuck({ cfg: { feeBps: 1, max: 1n, long: 'take' }, vet: vetOf({}), store: kept, swaps: memStore(), btc: {} });
  assert.equal(s.isStuck(n('a')), false); await s.load(); assert.equal(s.isStuck(n('a')), true); assert.equal(s.isStuck(n('b')), false);
});

let passed = 0;
for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; }
}
for (const d of dirs) rmSync(d, { recursive: true, force: true });
console.log(`\n${passed}/${tests.length} stuck TAC checks passed`);
process.exit(process.exitCode || 0);
