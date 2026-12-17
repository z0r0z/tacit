// The stuck TAC pricing rule: clean notes go on as before, stuck ones only at a fee that covers their class's haircut and under the cap,
// an unread history is refused with retry, and a screen called without the offer refuses anything not clean. The provider-settings wiring
// (wire.js `openProvider`) is exercised through `stuckScreenForSettings`, the exact call wire.js makes, since wire.js itself only loads in
// a page (absolute imports).
//   node tests/fastbridge-stuck-price.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import { classOf, worstClass, makeRule, requiredFee, stuckPriceScreen, stuckScreenForSettings, stuckLineageBps, model, sensitivity } from '../dapp/fast/stuck-price.js';
import { makeQuoter } from '../dapp/fastbridge-provider.js';   // the real quoter, for the sealed-quote test below

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const A = { txid: 'aa'.repeat(32), vout: 0 }, B = { txid: 'bb'.repeat(32), vout: 1 };
const vetOf = (m) => async (ns) => new Map(ns.map((n) => [`${n.txid}:${n.vout}`, m[`${n.txid}:${n.vout}`]]));
const id = (n) => `${n.txid}:${n.vout}`;
const rule = { baseFeeBps: 30, haircutBps: { long: 200, poolExit: 500 }, maxStuck: 1_000_000n };

test('classes from verdicts', () => {
  assert.equal(classOf({ state: 'tracked' }), 'clean');
  assert.equal(classOf({ state: 'traced', hops: 9 }), 'clean');
  assert.equal(classOf({ state: 'long', hops: 300 }), 'long');
  assert.equal(classOf({ state: 'unprovable' }), 'poolExit');
  assert.equal(classOf({ state: 'unread' }), 'unread');
  assert.equal(classOf(undefined), 'unread');
  assert.equal(classOf({ state: 'something-new' }), 'unread');
});

test('a lock is priced by its worst input', () => {
  const v = new Map([[id(A), { state: 'traced' }], [id(B), { state: 'unprovable' }]]);
  assert.equal(worstClass([A, B], v), 'poolExit');
  assert.equal(worstClass([A], v), 'clean');
});

test('config is checked', () => {
  assert.throws(() => makeRule({ baseFeeBps: -1 }));
  assert.throws(() => makeRule({ haircutBps: { long: 1.5 } }));
  assert.throws(() => makeRule({ maxStuck: -5n }));
  assert.equal(requiredFee(makeRule(rule), 'long', 10_000n), 230n);
  assert.equal(requiredFee(makeRule(rule), 'poolExit', 1n), 1n);     // rounded up
  assert.equal(requiredFee(makeRule({ baseFeeBps: 30 }), 'long', 10_000n), null);
});

test('clean notes go on whatever the fee', async () => {
  const s = stuckPriceScreen(vetOf({ [id(A)]: { state: 'tracked' } }), rule);
  assert.equal(await s([A], { value: 1000n, amount: 1000n }), null);
  assert.equal(await s([A]), null);
});

test('unread is refused with retry', async () => {
  const s = stuckPriceScreen(vetOf({ [id(A)]: { state: 'unread' } }), rule);
  assert.deepEqual(await s([A], { value: 1000n, amount: 900n }), { why: 'the history of a note could not be read just now', retry: true });
});

test('a stuck note at too low a fee is refused, at enough it goes on', async () => {
  const s = stuckPriceScreen(vetOf({ [id(A)]: { state: 'long', hops: 400 } }), rule);
  const r = await s([A], { value: 100_000n, amount: 98_000n });            // 200 bps < 230
  assert.ok(r && !r.retry && /230 bps/.test(r.why));
  assert.equal(await s([A], { value: 100_000n, amount: 97_700n }), null);  // 230 bps
});

test('a class with no haircut set is not taken', async () => {
  const s = stuckPriceScreen(vetOf({ [id(A)]: { state: 'unprovable' } }), { baseFeeBps: 30, haircutBps: { long: 200 }, maxStuck: 10n ** 12n });
  const r = await s([A], { value: 100_000n, amount: 1n });
  assert.ok(r && /left the shielded pool/.test(r.why));
});

test('without the offer anything not clean is refused (never looser than lineageScreen)', async () => {
  const s = stuckPriceScreen(vetOf({ [id(A)]: { state: 'long' } }), rule);
  assert.ok(await s([A]));
});

test('the cap counts what was let through, or the holding the provider reports', async () => {
  const vet = vetOf({ [id(A)]: { state: 'unprovable' }, [id(B)]: { state: 'unprovable' } });
  const s = stuckPriceScreen(vet, { ...rule, maxStuck: 150_000n });
  assert.equal(await s([A], { value: 100_000n, amount: 94_000n }), null);
  const r = await s([B], { value: 100_000n, amount: 94_000n });
  assert.ok(r && r.retry);
  const s2 = stuckPriceScreen(vet, { ...rule, maxStuck: 150_000n }, { stuckHeld: async () => 140_000n });
  assert.ok((await s2([A], { value: 20_000n, amount: 18_000n }))?.retry);
  assert.equal(await (stuckPriceScreen(vet, { ...rule, maxStuck: 150_000n }, { stuckHeld: async () => 0n }))([A], { value: 20_000n, amount: 18_000n }), null);
});

test('provider settings: stuck pricing is opt-in, priced off the settings feeBps (the wire.js call)', async () => {
  const vet = vetOf({ [id(A)]: { state: 'unprovable' }, [id(B)]: { state: 'traced' } });
  const stuck = { haircutBps: { long: 200, poolExit: 500 }, maxStuck: 1_000_000n };
  // off by default: no `stuck`, or `anyTac` not false, keeps the plain lineage screen (null here)
  assert.equal(stuckScreenForSettings(vet, { feeBps: 30, anyTac: false }), null);
  assert.equal(stuckScreenForSettings(vet, { feeBps: 30, stuck }), null);
  assert.equal(stuckScreenForSettings(vet, {}), null);
  // an opted-in but incomplete `stuck` is a config error, not a silent refusal of everything
  assert.throws(() => stuckScreenForSettings(vet, { feeBps: 30, anyTac: false, stuck: { maxStuck: 1n } }), /haircutBps/);
  assert.throws(() => stuckScreenForSettings(vet, { feeBps: 30, anyTac: false, stuck: { haircutBps: { long: 200 } } }), /maxStuck/);
  const s = stuckScreenForSettings(vet, { feeBps: 30, anyTac: false, stuck });
  assert.ok(s);
  const low = await s([A], { value: 100_000n, amount: 98_000n });       // 200 bps < 30 + 500
  assert.ok(low && !low.retry && /530 bps/.test(low.why));
  assert.equal(await s([A], { value: 100_000n, amount: 94_700n }), null); // exactly 530 bps
  assert.equal(await s([B], { value: 100_000n, amount: 99_700n }), null); // clean at the ordinary 30 bps fee, unchanged
});

test('concurrent locks cannot both pass a cap that fits one (reservation)', async () => {
  const C = { txid: 'cc'.repeat(32), vout: 0 };
  const vet = vetOf({ [id(A)]: { state: 'unprovable' }, [id(B)]: { state: 'unprovable' }, [id(C)]: { state: 'unprovable' } });
  const slowHeld = async () => { await new Promise((r) => setTimeout(r, 10)); return 0n; };   // the holding read lags the locks
  const s = stuckPriceScreen(vet, { ...rule, maxStuck: 150_000n }, { stuckHeld: slowHeld });
  const [r1, r2] = await Promise.all([s([A], { value: 100_000n, amount: 94_000n }), s([B], { value: 100_000n, amount: 94_000n })]);
  assert.equal(r1, null);
  assert.ok(r2 && r2.retry);   // one let through, the other refused: the cap was reserved, not just checked
  const r3 = await s([C], { value: 100_000n, amount: 94_000n });
  assert.ok(r3 && r3.retry);   // the reservation stands even though the holding still reads 0
});

test('a failed holding read reserves nothing, and the same lock retried reserves once', async () => {
  const vet = vetOf({ [id(A)]: { state: 'unprovable' }, [id(B)]: { state: 'unprovable' } });
  let fail = true;
  const s = stuckPriceScreen(vet, { ...rule, maxStuck: 150_000n }, { stuckHeld: async () => { if (fail) throw new Error('holding unread'); return 0n; } });
  await assert.rejects(s([A], { value: 100_000n, amount: 94_000n }), /holding unread/);
  fail = false;
  assert.equal(await s([A], { value: 100_000n, amount: 94_000n }), null);   // the failed attempt left no reservation behind
  assert.equal(await s([A], { value: 100_000n, amount: 94_000n }), null);   // same lock again: counted once, still under the cap
  const r = await s([B], { value: 100_000n, amount: 94_000n });
  assert.ok(r && r.retry);   // a different lock of the same size no longer fits
});

test('a mistyped or impossible config is an error at start, not a silent refusal of everything', () => {
  assert.throws(() => makeRule({ haircutBps: { pool_exit: 500 } }), /no class 'pool_exit'/);
  assert.throws(() => makeRule({ haircutBps: 500 }), /haircutBps must be/);
  assert.throws(() => makeRule({ baseFeeBps: 9_800, haircutBps: { long: 300 } }), /over the whole lock/);
  assert.throws(() => makeRule({ maxStuck: 1.5 }), /whole base units/);
  assert.throws(() => makeRule({ baseFeeBps: '30' }), /whole basis points/);
  const vet = vetOf({ [id(A)]: { state: 'unprovable' } });
  assert.throws(() => stuckScreenForSettings(vet, { feeBps: 30, anyTac: false, stuck: { haircutBps: {}, maxStuck: 1n } }), /haircutBps/);
});

test('amounts that do not add up are refused, and a low fee names the payout that would pass', async () => {
  const vet = vetOf({ [id(A)]: { state: 'long' } });
  const free = stuckPriceScreen(vet, { baseFeeBps: 0, haircutBps: { long: 0 }, maxStuck: 1_000_000n });
  assert.ok(await free([A], { value: 1000n, amount: 1001n }));   // a payout over the locked value never passes, even at a zero fee
  assert.ok(await free([A], { value: 0n, amount: 0n }));
  assert.ok(await free([A], { value: 1000n, amount: -1n }));
  assert.ok(await free([A], { value: 1000.5, amount: 900n }));
  const s = stuckPriceScreen(vet, rule);
  const r = await s([A], { value: 100_000n, amount: 98_000n });
  assert.ok(r && /at most 97700 of 100000/.test(r.why), r?.why);   // the holder can ask for a quote at exactly that payout
});

test('a lock that can never fit the cap is refused without retry; a negative holding read reserves nothing', async () => {
  const vet = vetOf({ [id(A)]: { state: 'unprovable' }, [id(B)]: { state: 'unprovable' } });
  const s = stuckPriceScreen(vet, { ...rule, maxStuck: 50_000n });
  const r = await s([A], { value: 100_000n, amount: 94_000n });
  assert.ok(r && !r.retry && /in all/.test(r.why));
  let neg = true;
  const s2 = stuckPriceScreen(vet, { ...rule, maxStuck: 150_000n }, { stuckHeld: async () => (neg ? -1n : 0n) });
  await assert.rejects(s2([B], { value: 100_000n, amount: 94_000n }), /negative holding/);
  neg = false;
  assert.equal(await s2([B], { value: 100_000n, amount: 94_000n }), null);   // nothing was reserved by the bad read
});

test('a per-class cap binds inside the total cap, and the other class still passes', async () => {
  const C = { txid: 'cc'.repeat(32), vout: 0 }, D = { txid: 'dd'.repeat(32), vout: 0 };
  const vet = vetOf({ [id(A)]: { state: 'unprovable' }, [id(B)]: { state: 'unprovable' }, [id(C)]: { state: 'long' }, [id(D)]: { state: 'long' } });
  const s = stuckPriceScreen(vet, { ...rule, maxStuck: 300_000n, maxStuckByClass: { long: 250_000n, poolExit: 150_000n } });
  assert.equal(await s([A], { value: 100_000n, amount: 94_700n }), null);          // poolExit 100k of its 150k class cap
  const r = await s([B], { value: 100_000n, amount: 94_700n });                    // total would fit (200k of 300k), the class cap does not
  assert.ok(r && r.retry && /poolExit TAC/.test(r.why), r?.why);
  assert.equal(await s([C], { value: 100_000n, amount: 97_700n }), null);          // long has its own room
  assert.equal(await s([D], { value: 100_000n, amount: 97_700n }), null);          // total now exactly at its 300k cap
  assert.deepEqual(makeRule(rule).maxStuckByClass, {});                            // no per-class cap set: only the total, as before
});

test('concurrent locks cannot both pass a per-class cap that fits one; a lock over its class cap never fits', async () => {
  const vet = vetOf({ [id(A)]: { state: 'unprovable' }, [id(B)]: { state: 'unprovable' } });
  const slowHeld = async () => { await new Promise((r) => setTimeout(r, 10)); return 0n; };
  const s = stuckPriceScreen(vet, { ...rule, maxStuckByClass: { poolExit: 150_000n } }, { stuckHeld: slowHeld });
  const [r1, r2] = await Promise.all([s([A], { value: 100_000n, amount: 94_700n }), s([B], { value: 100_000n, amount: 94_700n })]);
  assert.equal(r1, null);
  assert.ok(r2 && r2.retry && /poolExit/.test(r2.why));   // the class cap was reserved, not just checked
  const never = await s([B], { value: 200_000n, amount: 189_400n });   // over the class cap alone, under the total
  assert.ok(never && !never.retry && /of that kind in all/.test(never.why), never?.why);
});

test('per-class config is checked, settings carry it, and a holding breakdown avoids false refusals', async () => {
  assert.throws(() => makeRule({ ...rule, maxStuckByClass: { pool_exit: 1n } }), /no class 'pool_exit'/);
  assert.throws(() => makeRule({ ...rule, maxStuckByClass: { long: 1.5 } }), /whole base units/);
  assert.throws(() => makeRule({ ...rule, maxStuckByClass: { long: -1n } }), /must not be negative/);
  assert.throws(() => makeRule({ ...rule, maxStuck: 100n, maxStuckByClass: { long: 101n } }), /could never bind/);
  assert.throws(() => makeRule({ baseFeeBps: 30, haircutBps: { long: 200 }, maxStuck: 1000n, maxStuckByClass: { poolExit: 10n } }), /never taken/);
  assert.throws(() => makeRule({ ...rule, maxStuckByClass: 150_000n }), /maxStuckByClass must be/);
  const vet = vetOf({ [id(A)]: { state: 'unprovable' }, [id(B)]: { state: 'long' } });
  const settings = { feeBps: 30, anyTac: false, stuck: { haircutBps: { long: 200, poolExit: 500 }, maxStuck: 300_000n, maxStuckByClass: { poolExit: 50_000n } } };
  const s = stuckScreenForSettings(vet, settings);   // the wire.js call, per-class cap included
  assert.ok((await s([A], { value: 100_000n, amount: 94_700n }))?.why.includes('of that kind in all'));
  assert.equal(await s([B], { value: 100_000n, amount: 97_700n }), null);   // long is bounded only by the total
  assert.throws(() => stuckScreenForSettings(vet, { ...settings, stuck: { ...settings.stuck, maxStuckByClass: { pool_exit: 1n } } }), /no class/);
  const capped = { ...rule, maxStuck: 300_000n, maxStuckByClass: { long: 250_000n, poolExit: 150_000n } };
  // a breakdown: 200k held is all long, so a 100k poolExit lock still fits its class cap and the total exactly
  const s2 = stuckPriceScreen(vet, capped, { stuckHeld: async () => ({ long: 200_000n, poolExit: 0n }) });
  assert.equal(await s2([A], { value: 100_000n, amount: 94_700n }), null);
  // a bare total might all be poolExit, so the same lock is refused on the safe side
  const s3 = stuckPriceScreen(vet, capped, { stuckHeld: async () => 200_000n });
  assert.ok((await s3([A], { value: 100_000n, amount: 94_700n }))?.retry);
  // a breakdown that does not add up reserves nothing
  let bad = true;
  const s4 = stuckPriceScreen(vet, capped, { stuckHeld: async () => (bad ? { long: 10n, poolExit: 10n, total: 5n } : 0n) });
  await assert.rejects(s4([A], { value: 100_000n, amount: 94_700n }), /total under/);
  bad = false;
  assert.equal(await s4([A], { value: 100_000n, amount: 94_700n }), null);
});

test('model sensitivity: the rule holds until the real haircut passes the surcharge by far', () => {
  const rows = sensitivity({ n: 1000, size: 1000, share: 0.05, baseFeeBps: 30, surchargeBps: 500, maxStuck: 30_000 }, [200, 400, 800, 1500]);
  assert.deepEqual(rows.map((r) => [r.haircutBps, r.without.pnl, r.with.pnl, r.with.stuck, r.with.refused]), [
    [200, 2000, 3840, 30_000, 20_000],
    [400, 1000, 3240, 30_000, 20_000],
    [800, -1000, 2040, 30_000, 20_000],
    [1500, -4500, -60, 30_000, 20_000],
  ]);
  console.log('  sensitivity haircut 200/400/800/1500bps:', JSON.stringify(rows.map((r) => [r.haircutBps, r.without.pnl, r.with.pnl])));
});

test('model: with the rule a provider no longer loses on stuck TAC', () => {
  const m = model({ n: 1000, size: 1000, share: 0.05, baseFeeBps: 30, haircutBps: 400, surchargeBps: 500, maxStuck: 30_000 });
  assert.equal(m.without.stuck, 50_000);
  assert.equal(m.with.stuck, 30_000);
  assert.equal(m.with.refused, 20_000);
  assert.ok(m.with.pnl > m.without.pnl && m.with.pnl > 0);
  console.log('  model n=1000 size=1000 5% stuck, fee 30bps, haircut 400bps, surcharge 500bps, cap 30k:', JSON.stringify(m));
});

test('quoted up front: the dearest haircut is advertised as lineageBps and a sealed lineage quote passes the screen', async () => {
  const settings = { feeBps: 30, flatFee: 0, anyTac: false, stuck: { haircutBps: { long: 200, poolExit: 500 }, maxStuck: 10n ** 15n } };
  assert.equal(stuckLineageBps(settings), 500);                                    // the dearest class is the one rate the ad carries
  assert.equal(stuckLineageBps({ ...settings, stuck: { haircutBps: { long: 200 }, maxStuck: 1n } }), 200);
  assert.equal(stuckLineageBps({ feeBps: 30, anyTac: true, stuck: settings.stuck }), null);
  assert.equal(stuckLineageBps({ feeBps: 30, anyTac: false }), null);
  assert.equal(stuckLineageBps({ ...settings, stuck: { haircutBps: { long: 0 }, maxStuck: 1n } }), null);
  assert.throws(() => stuckLineageBps({ ...settings, stuck: { haircutBps: { long: 5, pool_exit: 5 }, maxStuck: 1n } }), /no class/);
  // the real quoter, priced as wire.js configOf prices it: base fee + the advertised rate, sealed version 02
  const quoter = makeQuoter({ store: { put: async () => {}, get: async () => null }, now: () => 1_800_000_000, macKey: new Uint8Array(32).fill(7),
    params: { minAmount: 1, maxAmount: 10n ** 15n, feeBps: settings.feeBps, flatFee: 0, lineageBps: stuckLineageBps(settings),
      claimPub: '02' + 'ab'.repeat(32), btcAsset: 'ab'.repeat(32), evmAsset: 'ab'.repeat(32), csvBlocks: 144, evmWindowSecs: 14400, minConfsFor: () => 1, validSecs: 600 } });
  for (const state of ['long', 'unprovable']) {
    const screen = stuckScreenForSettings(vetOf({ [id(A)]: { state } }), settings);
    for (const a of [10n ** 11n, 999_983n, 12_345n]) {                            // awkward sizes: the quoter's two floorings vs the screen's rounding up
      const q = await quoter.quote(a, { lineage: true });
      assert.ok(q.id.startsWith('02') && q.lineage === true, 'sealed as a lineage quote');
      const ctx = { lineage: q.lineage === true, value: BigInt(q.btcValue), amount: BigInt(q.evmAmount) };   // as fastbridge-el.js passes it
      assert.equal(await screen([A], ctx), null, `${state} at ${a} passes at the quoted price`);
    }
    const plain = await quoter.quote(10n ** 11n);                                  // a plain quote does not pass for a stuck lock
    assert.ok(await screen([A], { lineage: false, value: BigInt(plain.btcValue), amount: BigInt(plain.evmAmount) }));
  }
  // a class with no haircut set is refused even on a sealed lineage quote priced for the other class
  const longOnly = { ...settings, stuck: { haircutBps: { long: 200 }, maxStuck: 10n ** 15n } };
  const s2 = stuckScreenForSettings(vetOf({ [id(A)]: { state: 'unprovable' } }), longOnly);
  assert.ok(await s2([A], { lineage: true, value: 100_000n, amount: 90_000n }));
});


let failed = 0;
for (const [name, fn] of tests) { try { await fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e); } }
if (failed) { console.log(`${failed} failed`); process.exit(1); } else console.log(`all ${tests.length} passed`);
