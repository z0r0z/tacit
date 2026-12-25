// Stuck TAC priced by class, measured against the saved order book (docs/STUCK-TAC-RECOVERY.md): the classes a verdict
// can be, the haircut a sale into the real book takes at each size, the policy that refuses what it does not price, the
// class bound into a sealed quote, the screen that holds a lock to its quote's class, and the recovery trace.
//   node tests/stuck-tac.test.mjs        (Node 22)
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx);
  return next(spec, ctx);
}`));
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classOfVerdict, classOfLock, coversClass, exitQuote, stuckPrice, stuckPolicyOf, recoveryPlan, simulate, lineageScreen as daemonScreen } from '../dapp/stuck-tac.js';
import { feeOf, offersStuck } from '../dapp/fastbridge-price.js';
import { makeQuoter } from '../dapp/fastbridge-provider.js';
import { termsOf } from '../dapp/fastbridge-client.js';
const { lineageScreen, followed, noteId } = await import('../dapp/fast/wire.js');

let ran = 0, passed = 0;
async function test(name, fn) { ran++; try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; } }
const TAC = 10n ** 8n, T0 = 1_800_000_000;
const book = JSON.parse(readFileSync(new URL('./fixtures/btc-book-tac-2026-09-29.json', import.meta.url), 'utf8'));

await test('classes: a verdict names its class, a lock is its worst note, unread wins', () => {
  assert.equal(classOfVerdict({ state: 'tracked' }), 'clean');
  assert.equal(classOfVerdict({ state: 'traced', hops: 12 }), 'clean');
  assert.equal(classOfVerdict({ state: 'long', hops: 300 }), 'long');
  assert.equal(classOfVerdict({ state: 'unprovable', through: 'shielded' }), 'shielded');
  assert.equal(classOfVerdict({ state: 'unprovable', through: 'pool' }), 'pool');
  assert.equal(classOfVerdict({ state: 'unprovable', through: 'arrived' }), 'arrived');
  assert.equal(classOfVerdict({ state: 'unprovable' }), 'other');
  assert.equal(classOfVerdict({ state: 'unread' }), 'unread');
  assert.equal(classOfVerdict(null), 'unread');
  assert.equal(classOfLock([{ state: 'tracked' }, { state: 'long' }]), 'long');
  assert.equal(classOfLock([{ state: 'long' }, { state: 'unprovable', through: 'shielded' }]), 'shielded');
  assert.equal(classOfLock([{ state: 'unprovable', through: 'shielded' }, { state: 'unread' }]), 'unread');
  assert.equal(classOfLock([]), 'unread');
  assert.equal(coversClass('long', 'long'), true);
  assert.equal(coversClass('long', 'shielded'), false, 'a cheap class does not settle a dearer lock');
  assert.equal(coversClass('shielded', 'long'), true, 'a dearer quote settles a cheaper lock: overpaid, not underpaid');
  assert.equal(coversClass('shielded', 'unread'), false, 'unread is covered by nothing');
  assert.equal(coversClass(null, 'clean'), true);
});

await test('the book: junk, closed and repeated listings are not depth; the haircut is measured per size', () => {
  // The saved book: asks at 212.09 sat/TAC; bids 209.99 / 207.90 / 203.74 / 195.01 totalling 762.07730662 TAC above a
  // 100 sat/TAC floor, one closed bid at the ask, and one bid of 10,000 TAC at 0.198 sat/TAC that is not an exit.
  const at = (tac) => exitQuote(book, BigInt(tac) * TAC, { floorSatPerTac: 100 });
  assert.equal(at(10).depthBase, 76207730662n, 'the junk and closed bids are not depth');
  assert.deepEqual([10, 100, 500].map((a) => [at(a).proceedsSats, at(a).haircutBps]),
    [[2099n, 103], [20534n, 318], [101755n, 404]], 'proceeds and measured haircut at 10 / 100 / 500 TAC');
  const big = at(1000);
  assert.equal(big.filledBase, 76207730662n);
  assert.equal(big.unfilledBase, 23792269338n, 'past the depth is unfilled, not priced on invented bids');
  assert.equal(big.proceedsSats, 152863n);
  assert.equal(big.haircutBps, 542);
  // Without a floor the junk bid is reached only after every real bid, and it pays almost nothing: the floor is the
  // provider's own line, and this is what it is for.
  const noFloor = exitQuote(book, 4000n * TAC, {});
  assert.ok(noFloor.fills.at(-1).satPerTac < 1, 'the last fill without a floor is the 0.198 sat/TAC bid');
});

await test('the policy: a class with no price, an unread note, past the depth and past the cap are all refused', () => {
  const policy = { classes: { long: { bps: 450 }, shielded: { marginBps: 100 } }, floorSatPerTac: 100, maxShareBps: 1000 };
  assert.deepEqual(stuckPrice(policy, 'clean', 100n * TAC, book), { ok: true, cls: 'clean', addBps: 0, haircutBps: 0 });
  assert.equal(stuckPrice(policy, 'long', 100n * TAC, book).addBps, 450);
  const margin = stuckPrice(policy, 'shielded', 100n * TAC, book);
  assert.equal(margin.haircutBps, 318, 'measured on the book in hand');
  assert.equal(margin.addBps, 418, 'the measured haircut plus the margin; the ordinary fee is not counted toward it');
  assert.equal(stuckPrice(policy, 'pool', 100n * TAC, book).ok, false, 'a class with no price is refused');
  assert.equal(stuckPrice(policy, 'unread', 100n * TAC, book).ok, false, 'an unread history is never priced');
  assert.equal(stuckPrice(policy, 'long', 1000n * TAC, book).ok, false, 'past the book depth above the floor');
  assert.equal(stuckPrice(policy, 'shielded', 100n * TAC, null).ok, false, 'a margin price with no book read');
  const capped = stuckPrice(policy, 'long', 200n * TAC, null, { holdingsBase: 900n * TAC, inventoryBase: 10000n * TAC });
  assert.equal(capped.ok, false, 'holdings past the policy share of inventory');
  assert.match(capped.why, /already holds/);
  assert.equal(stuckPolicyOf({ classes: { long: { bps: '450' } } }), null, 'a price that cannot be read is no policy');
  assert.equal(stuckPolicyOf({ classes: { unread: { bps: 450 } } }), null, 'unread is never priced, so naming it is no policy');
  assert.equal(stuckPolicyOf({ classes: { clean: { bps: 450 }, long: { bps: 450 } } }), null, 'clean needs no add-on');
  assert.equal(stuckPolicyOf(null), null);
});

await test('terms and the price: stuckBps is read per class, and the add-on is over the ordinary fee', () => {
  const base = { feeBps: 30, flatFee: TAC, minAmount: 1, maxAmount: 10n ** 15n, available: null, anyTac: false };
  const terms = termsOf({ ...base, stuckBps: { long: 450, shielded: 600, bogus: 1, pool: -5 } });
  assert.deepEqual(terms.stuckBps, { long: 450, shielded: 600 });
  assert.equal(termsOf({ ...base, anyTac: true, stuckBps: { long: 450 } }).stuckBps, null, 'one that takes any TAC prices no class');
  assert.equal(termsOf(base).stuckBps, null);
  assert.equal(offersStuck(terms, 'long'), true);
  assert.equal(offersStuck(terms, 'pool'), false);
  const a = 1000n * TAC;
  assert.equal(feeOf(terms, a), 4n * TAC, 'the ordinary fee alone, as it was');
  assert.equal(feeOf(terms, a, { lineageClass: 'long' }), 49n * TAC, '3 + 1 + 45: the add-on is on top, not instead');
});

const params = { minAmount: 1, maxAmount: 10n ** 15n, feeBps: 30, flatFee: TAC, claimPub: '02' + 'ab'.repeat(32), btcAsset: 'ab'.repeat(32), evmAsset: 'ab'.repeat(32), csvBlocks: 144, evmWindowSecs: 14400, minConfsFor: () => 1, validSecs: 600 };
const quoterOf = (extra = {}) => makeQuoter({ store: { put: async () => {}, get: async () => null }, now: () => T0, macKey: new Uint8Array(32).fill(7), params: { ...params, ...extra } });

await test('the quoter: a class quote is sealed as version 03 with its class under the MAC; v01 and v02 read as they did', async () => {
  const q = quoterOf({ lineageBps: 200, stuckBps: { long: 450, shielded: 600 } }), a = 1000n * TAC;
  const plain = await q.quote(a), legacy = await q.quote(a, { lineage: true }), priced = await q.quote(a, { lineageClass: 'long' });
  assert.ok(plain.id.startsWith('01') && !plain.lineage);
  assert.ok(legacy.id.startsWith('02') && legacy.lineage === true && !legacy.lineageClass, 'the single-rate quote is unchanged');
  assert.equal(BigInt(legacy.btcValue) - BigInt(legacy.evmAmount), 24n * TAC);
  assert.ok(priced.id.startsWith('03') && priced.lineageClass === 'long');
  assert.equal(BigInt(priced.btcValue) - BigInt(priced.evmAmount), 49n * TAC, 'priced at the long add-on');
  const back = await q.get(priced.id);
  assert.equal(back.lineageClass, 'long', 'the class reads back from the id alone');
  assert.equal(back.lineage, true);
  // The class digit is under the MAC: editing it to another class, or the version to 02, unseals nothing.
  const edited = priced.id.slice(0, 74) + '5' + priced.id.slice(75);
  assert.equal(q.sealed(edited), false);
  assert.equal(q.sealed('02' + priced.id.slice(2)), false);
  await assert.rejects(() => q.quote(a, { lineageClass: 'pool' }), /does not take TAC of this history \(pool\)/);
  assert.deepEqual(q.stuckBps, { long: 450, shielded: 600 });
  assert.equal(quoterOf().stuckBps, null, 'no policy configured is today exactly');
});

await test('the screen: with a class policy a lock settles only under its own class; without one, today exactly', async () => {
  const verdicts = { long: { state: 'long' }, shielded: { state: 'unprovable', through: 'shielded' }, clean: { state: 'tracked' }, unread: { state: 'unread' } };
  const vet = async (inputs) => new Map(inputs.map((n) => [noteId(n), verdicts[n.txid]]));
  const lock = (txid) => [{ txid, vout: 0 }];
  const policy = { classes: { long: { bps: 450 }, shielded: { bps: 600 } } };
  assert.equal(daemonScreen, lineageScreen, 'the daemon takes the same screen from stuck-tac.js the page provider re-exports');
  const screen = lineageScreen(vet, policy);
  assert.equal(await screen(lock('clean'), {}), null);
  assert.equal(await screen(lock('long'), { lineage: true, lineageClass: 'long' }), null);
  assert.match((await screen(lock('shielded'), { lineage: true, lineageClass: 'long' })).why, /shielded TAC/,
    'a quote priced for long does not settle a shielded lock');
  assert.match((await screen(lock('long'), {})).why, /long TAC/, 'a long lock no longer slips through at the ordinary fee');
  assert.match((await screen(lock('long'), { lineage: true })).why, /long TAC/, 'an old single-rate quote names no class');
  assert.equal((await screen(lock('unread'), { lineage: true, lineageClass: 'shielded' })).retry, true);
  const legacy = lineageScreen(vet);
  assert.equal(await legacy(lock('long'), {}), null, 'without a policy a long lock passes, as it does today');
  assert.match((await legacy(lock('shielded'), {})).why, /does not follow/);
  assert.equal(await legacy(lock('shielded'), { lineage: true }), null, 'and a version-02 quote lets it through, as today');
});

await test('followed: a priced class is left out of a plain lock only when the caller names it', async () => {
  const notes = [{ txid: 'long', vout: 0, amount: 100n * TAC }, { txid: 'clean', vout: 0, amount: 100n * TAC }];
  const pick = async (set) => set.length ? [set[0]] : null;
  const vet = async (ns) => new Map(ns.map((n) => [noteId(n), n.txid === 'long' ? { state: 'long' } : { state: 'tracked' }]));
  assert.deepEqual((await followed([notes], pick, vet)).map((n) => n.txid), ['long', 'clean'],
    'by default the long note goes first, as today');
  assert.deepEqual((await followed([notes], pick, vet, { refuseClasses: ['long'] })).map((n) => n.txid), ['clean'],
    'named, it is left out and the clean note is picked');
  await assert.rejects(() => followed([[notes[0]]], pick, vet, { refuseClasses: ['long'] }),
    (e) => e.code === 'lineage' && e.refused[0].state === 'long', 'and the refusal names the verdict, so the page can ask for its class');
  assert.deepEqual((await followed([notes], pick, vet, { allowClass: 'long' })).map((n) => n.txid), ['long', 'clean'],
    'a quote priced for long may spend it');
});

await test('recovery: sell, buy tracked, bridge home — the trace at the saved book, fees named', () => {
  const r = recoveryPlan(book, 500n * TAC, { floorSatPerTac: 100 });
  assert.equal(r.soldBase, 500n * TAC);
  assert.equal(r.proceedsSats, 101755n);
  assert.equal(r.feesSats, 3000n, 'two Bitcoin legs and the bridge home, 1,000 sats each');
  assert.equal(r.trackedBase, 46563489330n, '465.63489330 tracked TAC bought back and bridged home');
  assert.equal(r.lendableRestoredBase, r.trackedBase);
  assert.equal(r.realisedBps, 687, 'the realised loss on the sold face, fees included');
  assert.equal(r.recoveredBps, 9313);
  const big = recoveryPlan(book, 1000n * TAC, { floorSatPerTac: 100 });
  assert.equal(big.unfilledBase, 23792269338n, 'what the book cannot take stays stuck, and is said so');
  assert.equal(big.recoveredBps, 7066);
  const small = recoveryPlan(book, 100n * TAC, { floorSatPerTac: 100 });
  assert.ok(small.realisedBps > 1500, 'at 100 TAC the fixed Bitcoin fees, not the haircut, are the loss: recovery batches');
});

await test('the numbers after N bridges, with and without the rule', () => {
  const shares = { clean: 0.93, long: 0.05, shielded: 0.02 };
  const haircutsBps = { long: 542, shielded: 542 };       // the measured haircut at the book's whole depth, both classes
  const addBps = { long: 650, shielded: 650 };
  const at1000 = simulate({ shares, haircutsBps, addBps });
  assert.deepEqual(at1000.without, { poolSide: 93000, stuckHeld: 7000, expectedLoss: 379.4, addOns: 0, refused: 0, netLoss: 379.4 });
  assert.deepEqual(at1000.with, { poolSide: 93455, stuckHeld: 7000, expectedLoss: 379.4, addOns: 455, refused: 0, netLoss: -75.6 });
  const at100 = simulate({ n: 100, shares, haircutsBps, addBps });
  assert.equal(at100.without.poolSide, 99300);
  assert.equal(at100.with.poolSide, 99345.5);
  const refusing = simulate({ shares, haircutsBps, addBps: { long: 650 } });
  assert.equal(refusing.with.refused, 2000, 'a class with no price is refused and moves nothing');
  assert.equal(refusing.with.stuckHeld, 5000);
});

console.log(`\nstuck-tac: ${passed}/${ran} passed`);
