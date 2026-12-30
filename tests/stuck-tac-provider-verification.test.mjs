import assert from 'node:assert/strict';
import { makeQuoter, isQuoteId } from '../dapp/fastbridge-provider.js';
import { makeEthereumLocker } from '../dapp/fastbridge-el.js';
import { verifyProtectedLock } from '../dapp/stuck-tac-verify.js';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import { bigintToBytes32 } from '../dapp/bulletproofs.js';
import { bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { world, VALUE } from './lib/fastbridge-world.mjs';
import { ASSET } from './lib/chain-sim.mjs';

let now = 1800000000;
const records = new Map(), store = { put: async q => records.set(q.id, structuredClone(q)), get: async id => structuredClone(records.get(id) || null), list: async () => [...records.values()].map(q => structuredClone(q)), del: async id => records.delete(id) };
const policy = { classes: Object.fromEntries(['clean', 'long', 'poolExit'].map(k => [k, { haircutBps: 0, riskBps: 0, cost: '0' }])) };
const params = { minAmount: 1, maxAmount: 10000, feeBps: 0, flatFee: '0', claimPub: '02' + 'ab'.repeat(32), btcAsset: 'ab'.repeat(32), evmAsset: 'cd'.repeat(32), csvBlocks: 144, evmWindowSecs: 14400, minConfsFor: () => 1 };
const key = new Uint8Array(32).fill(7), make = (p = params) => makeQuoter({ params: p, store, macKey: key, previewPricing: policy, now: () => now });
const quoter = make(), a = { txid: 'aa'.repeat(32), vout: 2 }, b = { txid: 'bb'.repeat(32), vout: 1 };
const q = await quoter.quoteProtected(1000n, { classification: 'clean', outpoints: [a, b] });
const offer = { swapId: 'cd'.repeat(36), btc: { txid: 'ef'.repeat(32), vout: 0, value: '1000', asset: params.btcAsset, csvBlocks: 144 }, evm: { amount: '1000', asset: params.evmAsset } };
const tx = { vin: [{ txid: 'ff'.repeat(32), vout: 0 }, b, a], vout: [{ value: 546, scriptpubkey: '5120' + '00'.repeat(32) }] };
let asked = 0;
const vet = async (ns, opts) => { asked++; assert.equal(opts.forceTrace, true); return new Map(ns.map(i => [`${i.txid}:${i.vout}`, { state: 'traced', hops: 2 }])); };
const verify = (over = {}) => verifyProtectedLock({ quoteId: q.id, offer, tx, getProtected: quoter.getProtected, vet, ...over });
assert.equal(await verify(), null);
assert.match((await verify({ tx: { ...tx, vin: [tx.vin[0], a] } })).why, /inputs differ/);
for (const verdict of [{ state: 'unread' }, { state: 'unprovable', through: 'shielded', opcode: 0x6d }, { state: 'long', hops: 256 }]) {
  const result = await verify({ vet: async ns => new Map(ns.map(i => [`${i.txid}:${i.vout}`, verdict])) });
  assert.match(result.why, /unknown|class differs/);
}
assert.match((await verify({ vet: async () => { throw new Error('offline'); } })).why, /failed/);
assert.match((await verify({ vet: null })).why, /unavailable/);
assert.match((await verify({ offer: { ...offer, evm: { ...offer.evm, amount: '999' } } })).why, /terms differ/);
assert.equal(isQuoteId(q.id), false);
const held = { ...records.get(q.id), reservedUntil: now + 30, reservedTxid: 'a', seenTxid: 'a', seenAt: now };
records.set(q.id, held);
assert.equal((await quoter.getProtected(q.id)).id, q.id);
assert.equal(await make({ ...params, csvBlocks: 145 }).getProtected(q.id), null);
assert.equal(await make({ ...params, btcAsset: 'ee'.repeat(32) }).getProtected(q.id), null);
assert.equal(await make({ ...params, minConfsFor: () => 2 }).getProtected(q.id), null);
records.set(q.id, { ...held, btcValue: '999' });
assert.equal(await quoter.getProtected(q.id), null);
records.set(q.id, held);

// Exercise the real receiveOnce path with a deliberately invalid lock script:
// valid provenance must reach the existing lock verifier, while bad provenance
// must be refused first. No EVM call is permitted in either case.
const prims = makeBtcWallet({ priv: bigintToBytes32(12345n) }).prims;
let evmCalls = 0;
const swaps = { get: async () => null, list: async () => [], put: async () => { throw new Error('unexpected accepted record'); } };
const btc = { prims, wallet: { pub: prims.wallet.pub }, fetchTx: async () => tx, status: async () => ({ confirmations: 1, height: 1 }), blockTime: async () => now - 1, resolveNote: async () => ({ assetIdHex: params.btcAsset, commitment: new Uint8Array(33) }), crossLaneBlocked: async () => null };
const mk = (v) => makeEthereumLocker({ seed: key, now: () => now, store: swaps, quotes: { get: async () => null }, btc, evm: { lockOp: async () => { evmCalls++; } }, counter: {}, policy: { minAmount: 1, maxAmount: 10000, minCsv: 72 }, protectedPreview: { quoter, vet: v } });
const before = asked;
const failed = await mk(async ns => new Map(ns.map(i => [`${i.txid}:${i.vout}`, { state: 'unread' }]))).receive({ quoteId: q.id, offer });
assert.match(failed.why, /lineage unknown/);
const checked = await mk(vet).receive({ quoteId: q.id, offer });
assert.ok(asked > before, 'receive independently traced the actual inputs');
assert.equal(checked.ok, false, 'existing lock verification still rejects the invalid lock');
assert.doesNotMatch(checked.why, /lineage|protected quote/);
assert.equal(evmCalls, 0);
const noVerifier = makeEthereumLocker({ seed: key, now: () => now, store: swaps, quotes: { get: async () => null }, btc, evm: {}, counter: {}, policy: { minAmount: 1, maxAmount: 10000, minCsv: 72 } });
assert.equal((await noVerifier.receive({ quoteId: q.id, offer })).ok, false);
now += 601;
assert.equal(await quoter.getProtected(q.id), null);
assert.match((await verify()).why, /invalid or expired/);
assert.equal((await mk(vet).receive({ quoteId: q.id, offer })).ok, false, 'expired quote is refused in receiveOnce');
records.clear();
const results = await Promise.allSettled(Array.from({ length: 129 }, () => quoter.quoteProtected(1000n, { classification: 'clean', outpoints: [a] })));
assert.equal(results.filter(r => r.status === 'fulfilled').length, 128);
assert.equal(results.filter(r => r.status === 'rejected').length, 1);
now += 601;
await quoter.quoteProtected(1000n, { classification: 'clean', outpoints: [a] });
assert.equal(records.size, 1, 'expired previews are pruned before issuing a new one');

// Real simulated lock construction and receiveOnce, with mocked lineage only.
for (const kind of ['clean', 'long', 'poolExit']) {
const w = world();
const qp = { ...params, minAmount: 1, maxAmount: 1000000, btcAsset: bytesToHex(w.etch.asset), evmAsset: ASSET, claimPub: bytesToHex(w.lW.wallet.pub), minConfsFor: () => 1 };
const scenarioPolicy = { classes: { ...policy.classes, long: { haircutBps: 100, riskBps: 0, cost: '0' }, poolExit: { haircutBps: 200, riskBps: 0, cost: '0' } } };
const simQuoter = makeQuoter({ params: qp, store, macKey: key, previewPricing: scenarioPolicy, now: w.clock.now });
const sq = await simQuoter.quoteProtected(VALUE, { classification: kind, outpoints: [{ txid: w.note.txid, vout: w.note.vout }] });
if (kind !== 'clean') w.lEvm.fund(BigInt(sq.evmAmount), 'exact-class-payout');
w.quote.id = sq.id;
let traced = 0;
w.lp_ = makeEthereumLocker({ seed: w.lKeys.seed, now: w.clock.now, store: w.lpStore, quotes: { get: async () => null }, btc: w.lBtc, evm: w.lEvmCtx,
  counter: { publishEvmOffer: async (id, o) => w.lpOffers.set(id, o) },
  policy: { minCsv: 72, minConfsFor: () => 1, evmWindowSecs: 14400, minClaimSecs: 3600, claimSlackSecs: 7200, minAmount: 1000, maxAmount: 1000000, roundSecs: 600, screen: async (_ns, opt) => kind === 'poolExit' && !opt.lineage ? { why: 'legacy screen refuses' } : null },
  protectedPreview: { quoter: simQuoter, vet: async (ns, opt) => { traced++; assert.equal(w.evm.locks.leaves.length, 0, 'verification precedes EVM lock'); assert.equal(opt.forceTrace, true); const v = kind === 'clean' ? { state: 'traced', hops: 0 } : kind === 'long' ? { state: 'long', hops: 256 } : { state: 'unprovable', through: 'shielded', opcode: 0x6d }; return new Map(ns.map(i => [`${i.txid}:${i.vout}`, v])); } } });
await w.userBl.start({ asset: w.etch.asset, amount: VALUE, notes: [w.note], counterClaimPub: w.lW.wallet.pub, evmAsset: ASSET, evmAmount: BigInt(sq.evmAmount), quoteId: sq.id });
try { await w.run(async () => (await w.lp())?.phase === 'done' && (await w.user())?.phase === 'done', 300); } catch (e) { throw new Error(`${kind}: ${(await w.lp())?.why} / ${(await w.lp())?.lastError}: ${e.message}`); }
assert.ok(traced > 0);
assert.equal((await w.lp()).offer.evm.amount, sq.evmAmount);
assert.equal(BigInt(sq.evmAmount), kind === 'clean' ? VALUE : kind === 'long' ? VALUE - VALUE / 100n : VALUE - VALUE / 50n);
}
console.log('protected provider verification checks passed');
process.exit(0);
