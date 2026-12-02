// Entry C: pricing by class for TAC that cannot bridge home, plus the exposure cap.
// Offline: node tests/fastbridge-stuck-policy.test.mjs (Node 22). No chain, no network, no funds.
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx);
  return next(spec, ctx);
}`));
import assert from 'node:assert/strict';
import { STUCK_MODEL, classify, modelFloorBps, requiredBps, stuckFeeOf, withinCap } from '../dapp/fastbridge-stuck.js';
import { feeOf } from '../dapp/fastbridge-price.js';
import { makeQuoter } from '../dapp/fastbridge-provider.js';
const { lineageScreen } = await import('../dapp/fast/wire.js');

let ran = 0, passed = 0;
async function test(name, fn) { ran++; try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; } }
const TAC = 10n ** 8n, T0 = 1_800_000_000;
const note = (c) => ({ txid: c.repeat(64), vout: 0 });
const mac = new Uint8Array(32).fill(11);
const params = { minAmount: 1, maxAmount: 10n ** 15n, feeBps: 30, flatFee: TAC, claimPub: '02' + 'ab'.repeat(32), btcAsset: 'ab'.repeat(32), evmAsset: 'ab'.repeat(32), csvBlocks: 144, evmWindowSecs: 14400, minConfsFor: () => 1, validSecs: 600 };
const quoterOf = (extra = {}) => makeQuoter({ store: { put: async () => {}, get: async () => null }, now: () => T0, macKey: mac, params: { ...params, ...extra } });

await test('the floor is the expected haircut plus a margin, rounded up, and a provider may only raise it', () => {
  assert.equal(modelFloorBps('long'), 750);       // 50% * 12% * 1.25
  assert.equal(modelFloorBps('exit'), 2500);      // 80% * 25% * 1.25
  assert.equal(modelFloorBps('clean'), 0);
  assert.equal(modelFloorBps('long', { long: { pBps: 1, lossBps: 1, marginBps: 0 } }), 1, 'a fraction of a basis point still rounds up');
  assert.equal(requiredBps('long', { lineageBps: 2500 }), 750, 'the long class gets its own price, not the exit price');
  assert.equal(requiredBps('exit', { lineageBps: 2500 }), 2500);
  assert.equal(requiredBps('long', { lineageBps: 2500, longBps: 1200 }), 1200, 'a provider can ask for more');
  assert.equal(requiredBps('long', { lineageBps: 2500, longBps: 100 }), null, 'but not less than the haircut');
  assert.equal(requiredBps('exit', { lineageBps: 200 }), null, 'a 2% price does not cover a 25% haircut');
  assert.equal(requiredBps('exit', {}), null, 'no price means no take');
  assert.equal(requiredBps('clean', {}), 0);
  assert.equal(stuckFeeOf(1000n * TAC, 'exit', { lineageBps: 2500 }), 250n * TAC);
  assert.equal(feeOf({ feeBps: 30, flatFee: TAC, lineageBps: 2500 }, 1000n * TAC, { stuckClass: 'long' }), 79n * TAC, '3 + 1 + 7.5');
  assert.equal(feeOf({ feeBps: 30, flatFee: TAC, lineageBps: 2500 }, 1000n * TAC, { stuckClass: 'exit' }), 254n * TAC, '3 + 1 + 25');
  assert.equal(feeOf({ feeBps: 30, flatFee: TAC, lineageBps: 2500 }, 1n, { stuckClass: 'exit' }), TAC + 1n, 'the rate rounds up, never into the provider\'s loss');
  assert.equal(STUCK_MODEL.exit.lossBps, 2500);
});

await test('a lock is priced by its worst note; an unread history is never guessed at', () => {
  const wire = (table) => (ns) => new Map(ns.map((n) => [`${n.txid}:${n.vout}`, table[n.txid[0]]]));
  assert.equal(classify(wire({ 1: { state: 'tracked' }, 2: { state: 'traced', hops: 9 } })([note('1'), note('2')]), [note('1'), note('2')]), 'clean');
  assert.equal(classify(wire({ 1: { state: 'long', hops: 300, max: 255 } })([note('1')]), [note('1')]), 'long');
  assert.equal(classify(wire({ 1: { state: 'unprovable', through: 'opcode 0x6d' } })([note('1')]), [note('1')]), 'exit');
  assert.equal(classify(wire({ 1: { state: 'tracked' }, 2: { state: 'long', hops: 300, max: 255 }, 3: { state: 'unprovable', through: 'shielded' } })([note('1'), note('2'), note('3')]), [note('1'), note('2'), note('3')]), 'exit');
  assert.equal(classify(wire({ 1: { state: 'unread' } })([note('1')]), [note('1')]), 'unread');
  assert.equal(classify(new Map(), [note('1')]), 'unread');
});

await test('the exposure cap is read from the provider\'s own inventory and is strict', () => {
  assert.equal(withinCap({}).ok, true, 'no cap configured: the old behaviour');
  assert.equal(withinCap({ held: 900n, amount: 200n, available: 10000n, capBps: 1000 }).ok, false, '1100 > 1000');
  assert.equal(withinCap({ held: 900n, amount: 100n, available: 10000n, capBps: 1000 }).ok, true);
  assert.equal(withinCap({ held: 0n, amount: 1n, available: null, capBps: 1000 }).retry, true, 'no inventory read: retry, do not guess');
  assert.equal(withinCap({ held: 0n, amount: 1n, available: 10000n, capBps: 10001 }).ok, false);
});

await test('quotes carry the class in a sealed version byte, and the extra fee is in the payout', async () => {
  const q = quoterOf({ lineageBps: 2500 }), a = 1000n * TAC;
  const long = await q.quote(a, { lineage: true, stuckClass: 'long' });
  const exit = await q.quote(a, { lineage: true, stuckClass: 'exit' });
  const plain = await q.quote(a);
  assert.ok(long.id.startsWith('03') && long.stuckClass === 'long');
  assert.ok(exit.id.startsWith('04') && exit.stuckClass === 'exit');
  assert.ok(plain.id.startsWith('01') && !plain.stuckClass);
  const kept = (q) => BigInt(q.btcValue) - BigInt(q.evmAmount);
  assert.equal(kept(plain), 4n * TAC);
  assert.equal(kept(long), 79n * TAC);
  assert.equal(kept(exit), 254n * TAC);
  assert.equal((await q.get(long.id)).stuckClass, 'long', 'the class reads back from the id alone');
  assert.equal((await q.get(exit.id)).stuckClass, 'exit');
  assert.equal(q.sealed('04' + long.id.slice(2)), false, 'the class is under the MAC');
  assert.equal(q.sealed('01' + long.id.slice(2)), false);
  await assert.rejects(() => quoterOf({ lineageBps: 200 }).quote(a, { lineage: true, stuckClass: 'exit' }), /no price covering the haircut/);
  await assert.rejects(() => q.quote(a, { stuckClass: 'clean' }), /unknown class/);
});

await test('the screen takes a class only at its price, never an unread history, and never past the cap', async () => {
  const screenOf = (table, opts = {}) => {
    const vet = async (ns) => new Map(ns.map((n) => [`${n.txid}:${n.vout}`, table[n.txid[0]]]));
    return lineageScreen(vet, opts);
  };
  const clean = { 1: { state: 'tracked' } }, long = { 1: { state: 'long', hops: 300, max: 255 } }, exit = { 1: { state: 'unprovable', through: 'shielded' } };
  assert.match((await screenOf(long)([note('1')])).why, /extra fee/, 'a screening provider no longer takes a long history for free');
  assert.match((await screenOf(exit)([note('1')])).why, /does not follow/);
  assert.equal(await screenOf(clean)([note('1')]), null);
  assert.equal(await screenOf(long)([note('1')], { lineage: true }), null, 'a legacy exit-priced quote still covers a long history');
  assert.equal(await screenOf(long)([note('1')], { lineage: true, stuckClass: 'long' }), null);
  assert.equal(await screenOf(long)([note('1')], { lineage: true, stuckClass: 'exit' }), null, 'the dearer price covers it');
  assert.equal(await screenOf(exit)([note('1')], { lineage: true, stuckClass: 'exit' }), null);
  assert.match((await screenOf(exit)([note('1')], { lineage: true, stuckClass: 'long' })).why, /pool exit/, 'a long price does not pay for an exit');
  assert.equal((await screenOf({ 1: { state: 'unread' } })([note('1')], { lineage: true, stuckClass: 'exit' })).retry, true);
  const capped = screenOf(exit, { capBps: 1000, held: async () => 900n, available: async () => 10000n });
  assert.match((await capped([note('1')], { lineage: true, stuckClass: 'exit', amount: 200n })).why, /cap/);
  assert.equal(await capped([note('1')], { lineage: true, stuckClass: 'exit', amount: 100n }), null);
  assert.equal((await screenOf(exit, { capBps: 1000, held: async () => 0n, available: async () => null })([note('1')], { lineage: true, stuckClass: 'exit', amount: 100n })).retry, true);
  assert.equal((await screenOf(exit, { capBps: 1000, held: async () => 0n, available: async () => 10000n })([note('1')], { lineage: true, stuckClass: 'exit' })).retry, true, 'no amount: no unchecked take');
});

await test('ten bridges: what the provider keeps, with and without the rule', async () => {
  const inventory = 10000n * TAC, each = 200n * TAC, n = 10;
  // Without it: a provider that takes any TAC holds every exit note and can lend the rest again.
  const without = { stuckHeld: each * BigInt(n), lendable: inventory - each * BigInt(n), fee: 0n };
  // With it: the cap is 10% of inventory, so five of the ten pass, each paying the 25% exit floor.
  const extraEach = stuckFeeOf(each, 'exit', { lineageBps: 2500 });
  const accepted = Number((inventory * 1000n / 10000n) / each);
  const withRule = { stuckHeld: each * BigInt(accepted), lendable: inventory - each * BigInt(accepted), fee: extraEach * BigInt(accepted) };
  assert.equal(accepted, 5);
  assert.equal(without.stuckHeld, 2000n * TAC);
  assert.equal(withRule.stuckHeld, 1000n * TAC);
  assert.equal(withRule.lendable - without.lendable, 1000n * TAC, 'a thousand TAC stays lendable after ten bridges');
  assert.equal(withRule.fee, 250n * TAC, 'and the five that pass pay their expected haircut');
  // the expected haircut on what it did take is 20%; the fee covers it with the margin left over
  assert.ok(withRule.fee >= (withRule.stuckHeld * 2000n) / 10000n);
  console.log(`     without: stuck ${without.stuckHeld / TAC} TAC, lendable ${without.lendable / TAC} TAC`);
  console.log(`     with:    stuck ${withRule.stuckHeld / TAC} TAC, lendable ${withRule.lendable / TAC} TAC, extra fee ${withRule.fee / TAC} TAC`);
});

console.log(`\n${passed}/${ran} stuck-policy checks passed`);
process.exit(process.exitCode || 0);
