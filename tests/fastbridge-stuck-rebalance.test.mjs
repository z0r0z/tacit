// Offline tests for the fast-bridge stuck-TAC rebalance loop (fastbridge-lp/lib/stuck-rebalance.mjs).
// Covers config validation, reflection classification (never misclassifying `new` or busy notes), exact BigInt
// discount-floor checks, dry-run, confirmLooks hysteresis, crash-safe state persistence, reverse-side recycling,
// btcswap-desk atomic swap lifecycle + refunds, order-book floor enforcement, daily caps + UTC rollover,
// rate-limited alerts, and deterministic N-bridge provider inventory simulations.
//   node --test tests/fastbridge-stuck-rebalance.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STUCK_REBALANCE_DEFAULTS,
  tacToUnits,
  unitsToTac,
  stuckRebalanceConfig,
  classifyTacNotes,
  haircutBpsOf,
  evaluateDeskQuote,
  evaluateOrderBookBid,
  selectNotesForRebalance,
  planStuckRebalance,
  makeStuckRebalancer,
  simulateProviderBridges,
} from '../fastbridge-lp/lib/stuck-rebalance.mjs';

const U = 10n ** 8n;
const ASSET = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const mkNote = (id, tac, vout = 0, height = 900000) => ({
  txid: String(id).padStart(64, 'a'),
  vout,
  value: 546,
  amount: BigInt(tac) * U,
  blinding: 12345n,
  height,
});
const memKv = () => {
  let saved = null;
  return {
    load: async () => (saved ? JSON.parse(JSON.stringify(saved)) : null),
    save: async (s) => { saved = JSON.parse(JSON.stringify(s)); },
    raw: () => saved,
  };
};
const memSwaps = (list = []) => ({ list: async () => list });

test('config: safe by default (off), env overrides work, invalid values fail closed', () => {
  const def = stuckRebalanceConfig({}, {});
  assert.equal(def.mode, 'off');
  assert.equal(def.maxDiscountBps, STUCK_REBALANCE_DEFAULTS.maxDiscountBps);
  assert.equal(def.minSwapUnits, 10n * U);
  assert.equal(def.maxSwapUnits, 500n * U);
  assert.equal(def.maxPerDayUnits, 2000n * U);

  const on = stuckRebalanceConfig({}, {
    FB_LP_STUCK_REBALANCE: 'dry',
    FB_LP_STUCK_MAX_DISCOUNT_BPS: '125',
    FB_LP_STUCK_MIN_TAC: '25',
    FB_LP_STUCK_MAX_TAC: '400',
    FB_LP_STUCK_MAX_DAY_TAC: '1500',
    FB_LP_STUCK_DESKS: 'https://desk1.example/, https://desk2.example',
    FB_LP_STUCK_PREFER_REVERSE: 'off',
  });
  assert.equal(on.mode, 'dry');
  assert.equal(on.maxDiscountBps, 125);
  assert.equal(on.minSwapUnits, 25n * U);
  assert.equal(on.maxSwapUnits, 400n * U);
  assert.equal(on.maxPerDayUnits, 1500n * U);
  assert.deepEqual(on.desks, ['https://desk1.example', 'https://desk2.example']);
  assert.equal(on.preferReverse, false);

  assert.throws(() => stuckRebalanceConfig({}, { FB_LP_STUCK_REBALANCE: 'auto' }), /must be on, dry or off/);
  assert.throws(() => stuckRebalanceConfig({}, { FB_LP_STUCK_DESKS: 'http://insecure.example' }), /https URLs/);
  assert.throws(() => stuckRebalanceConfig({}, { FB_LP_STUCK_MIN_TAC: '600', FB_LP_STUCK_MAX_TAC: '500' }), /must not exceed/);
  assert.throws(() => stuckRebalanceConfig({}, { FB_LP_STUCK_MAX_TAC: '3000', FB_LP_STUCK_MAX_DAY_TAC: '2000' }), /must not exceed/);
  assert.throws(() => stuckRebalanceConfig({}, { FB_LP_STUCK_MAX_DISCOUNT_BPS: '0' }), /whole number from 1 to 5000/);
  assert.throws(() => stuckRebalanceConfig({}, { FB_LP_STUCK_MAX_DISCOUNT_BPS: '5001' }), /whole number from 1 to 5000/);
});

test('tacToUnits and unitsToTac round-trip exact 8-decimal amounts', () => {
  assert.equal(tacToUnits('100.5'), 10050000000n);
  assert.equal(unitsToTac(10050000000n), '100.5');
  assert.equal(unitsToTac(0n), '0');
  assert.equal(unitsToTac(-25n * U), '-25');
  assert.throws(() => tacToUnits('-5'), /non-negative/);
  assert.throws(() => tacToUnits('1.123456789'), /up to 8 decimals/);
});

test('classifyTacNotes: never misclassifies new/tracked/bound or busy/spending notes as stuck', () => {
  const nTracked = mkNote(1, 100);
  const nBound = mkNote(2, 50);
  const nFresh = mkNote(3, 80);
  const nStuck1 = mkNote(4, 120);
  const nStuckBusy = mkNote(5, 200);
  const nStuckSpending = mkNote(6, 90);
  const tr = new Map([
    [`${nTracked.txid}:0`, 'tracked'],
    [`${nBound.txid}:0`, 'bound'],
    [`${nFresh.txid}:0`, 'new'],
    [`${nStuck1.txid}:0`, 'untracked'],
    [`${nStuckBusy.txid}:0`, 'untracked'],
    [`${nStuckSpending.txid}:0`, 'untracked'],
  ]);
  const res = classifyTacNotes(
    [nTracked, nBound, nFresh, nStuck1, nStuckBusy, nStuckSpending],
    tr,
    { busy: new Set([`${nStuckBusy.txid}:0`]), spending: new Set([`${nStuckSpending.txid}:0`]) },
  );
  assert.equal(res.tracked.length, 1);
  assert.equal(res.bound.length, 1);
  assert.equal(res.fresh.length, 1);
  assert.equal(res.stuck.length, 1);
  assert.equal(res.busySkipped.length, 2);
  assert.equal(res.stuck[0].txid, nStuck1.txid);
  assert.equal(res.totals.stuck, 120n * U);
  assert.equal(res.totals.fresh, 80n * U);
  assert.equal(res.totals.tracked, 100n * U);
});

test('evaluateDeskQuote: enforces exact BigInt floor (rounds haircut UP), asset, expiry, and csvHolder', () => {
  const cfg = stuckRebalanceConfig({ stuckRebalance: { mode: 'on', maxDiscountBps: 150, maxCsvBlocks: 288 } }, {});
  const amount = 100n * U;
  const now = () => 1000;

  // Exactly 150 bps discount -> out = 98.5 TAC -> accepted
  const exactOut = 9850000000n;
  const ok = evaluateDeskQuote({
    quote: { id: 'q1', asset: ASSET, value: String(amount), out: String(exactOut), csvHolder: 288, validUntil: 1600 },
    amount, asset: ASSET, cfg, now,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.haircutBps, 150);

  // 1 base unit worse than 150 bps -> haircut rounds UP to 151 bps -> refused as floorBreached
  const oneWorse = evaluateDeskQuote({
    quote: { id: 'q2', asset: ASSET, value: String(amount), out: String(exactOut - 1n), csvHolder: 288, validUntil: 1600 },
    amount, asset: ASSET, cfg, now,
  });
  assert.equal(oneWorse.ok, false);
  assert.equal(oneWorse.floorBreached, true);
  assert.equal(oneWorse.haircutBps, 151);

  // Wrong asset, expired quote, and excessive csvHolder all refused
  const badAsset = evaluateDeskQuote({
    quote: { id: 'q3', asset: '00'.repeat(32), value: String(amount), out: String(exactOut), csvHolder: 288, validUntil: 1600 },
    amount, asset: ASSET, cfg, now,
  });
  assert.equal(badAsset.ok, false);
  assert.equal(badAsset.floorBreached, false);

  const expired = evaluateDeskQuote({
    quote: { id: 'q4', asset: ASSET, value: String(amount), out: String(exactOut), csvHolder: 288, validUntil: 1030 },
    amount, asset: ASSET, cfg, now,
  });
  assert.equal(expired.ok, false);

  const longCsv = evaluateDeskQuote({
    quote: { id: 'q5', asset: ASSET, value: String(amount), out: String(exactOut), csvHolder: 400, validUntil: 1600 },
    amount, asset: ASSET, cfg, now,
  });
  assert.equal(longCsv.ok, false);
  assert.match(longCsv.why, /csvHolder/);
});

test('evaluateOrderBookBid: refuses any bid below floor and accepts bids at/above floor', () => {
  const cfg = stuckRebalanceConfig({ stuckRebalance: { mode: 'on', maxDiscountBps: 100 } }, {});
  assert.equal(evaluateOrderBookBid({ amount: 100n * U, bidOut: 99n * U, cfg }).ok, true);
  const bad = evaluateOrderBookBid({ amount: 100n * U, bidOut: 99n * U - 1n, cfg });
  assert.equal(bad.ok, false);
  assert.equal(bad.floorBreached, true);
  assert.equal(haircutBpsOf(100n * U, 99n * U - 1n), 101);
});

test('planStuckRebalance: prefers 0-haircut reverse recycle, falls back to cheapest valid desk, flags floor breaches', () => {
  const cfg = stuckRebalanceConfig({ stuckRebalance: { mode: 'on', maxDiscountBps: 150, minSwapTac: '10', maxSwapTac: '500' } }, {});
  const n1 = mkNote(1, 100);
  const classified = classifyTacNotes([n1], new Map([[`${n1.txid}:0`, 'untracked']]));

  const deskGood = {
    url: 'https://desk.example',
    notes: [n1],
    amount: 100n * U,
    evalResult: evaluateDeskQuote({ quote: { id: 'q1', asset: ASSET, value: String(100n * U), out: String(99n * U), csvHolder: 288, validUntil: 5000 }, amount: 100n * U, asset: ASSET, cfg, now: () => 0 }),
  };
  const deskBad = {
    url: 'https://expensive.example',
    notes: [n1],
    amount: 100n * U,
    evalResult: evaluateDeskQuote({ quote: { id: 'q2', asset: ASSET, value: String(100n * U), out: String(95n * U), csvHolder: 288, validUntil: 5000 }, amount: 100n * U, asset: ASSET, cfg, now: () => 0 }),
  };

  // With reverse headroom, picks reverse (0 bps)
  const p1 = planStuckRebalance({ classified, reverseEnabled: true, reverseHeadroom: 500n * U, deskCandidates: [deskGood, deskBad], cfg, quiet: true });
  assert.equal(p1.venue, 'reverse');
  assert.equal(p1.haircutBps, 0);

  // Without reverse headroom, picks cheapest valid desk (100 bps)
  const p2 = planStuckRebalance({ classified, reverseEnabled: false, reverseHeadroom: 0n, deskCandidates: [deskBad, deskGood], cfg, quiet: true });
  assert.equal(p2.venue, 'desk');
  assert.equal(p2.url, 'https://desk.example');
  assert.equal(p2.haircutBps, 100);

  // When only overpriced desk exists, returns floorBreached skip
  const p3 = planStuckRebalance({ classified, reverseEnabled: false, deskCandidates: [deskBad], cfg, quiet: true });
  assert.ok(p3.skip);
  assert.equal(p3.floorBreached, true);
  assert.equal(p3.bestHaircutBps, 500);
});

test('dry-run mode evaluates venues and updates info() but broadcasts zero transactions and starts zero swaps', async () => {
  const cfg = stuckRebalanceConfig({ stuckRebalance: { mode: 'dry', maxDiscountBps: 150, confirmLooks: 1 } }, {});
  const n1 = mkNote(1, 100);
  let sent = 0;
  const kv = memKv();
  const r = makeStuckRebalancer({
    cfg, asset: ASSET,
    readNotes: async () => [n1],
    tracking: async () => new Map([[`${n1.txid}:0`, 'untracked']]),
    fwd: memSwaps(),
    reverseEnabled: true,
    reverseBalance: async () => 0n,
    sendToReverse: async () => { sent++; return { txid: 'ff'.repeat(32) }; },
    load: kv.load, save: kv.save, now: () => 1000,
  });
  const res = await r.step();
  assert.equal(res.did, 'dry');
  assert.equal(res.plan.venue, 'reverse');
  assert.equal(sent, 0);
  assert.equal(kv.raw(), null);
  assert.equal(r.info().mode, 'dry');
  assert.match(r.info().last.plan, /reverse 100 TAC/);
});

test('confirmLooks hysteresis requires consecutive qualifying ticks and respects quiet() guard', async () => {
  const cfg = stuckRebalanceConfig({ stuckRebalance: { mode: 'on', confirmLooks: 2, cooldownSecs: 0 } }, {});
  const n1 = mkNote(1, 100);
  const kv = memKv();
  let isQuiet = false, sends = 0, confirmed = false;
  const r = makeStuckRebalancer({
    cfg, asset: ASSET,
    readNotes: async () => [n1],
    tracking: async () => new Map([[`${n1.txid}:0`, 'untracked']]),
    fwd: memSwaps(),
    quiet: async () => isQuiet,
    reverseEnabled: true,
    reverseBalance: async () => 0n,
    sendToReverse: async () => { sends++; return { txid: '11'.repeat(32) }; },
    checkReverseTx: async () => ({ confirmations: confirmed ? 1 : 0 }),
    load: kv.load, save: kv.save, now: () => 2000,
  });

  // Not quiet -> skipped
  assert.equal((await r.step()).did, 'skip');
  assert.equal(sends, 0);

  // Quiet: look 1 -> confirming (does not send yet)
  isQuiet = true;
  const s1 = await r.step();
  assert.equal(s1.did, 'confirming');
  assert.equal(sends, 0);

  // Look 2 -> persists pending and sends
  const s2 = await r.step();
  assert.equal(s2.did, 'sent');
  assert.equal(sends, 1);

  // While unconfirmed -> waits, does not send a second time
  const s3 = await r.step();
  assert.equal(s3.did, 'waiting');
  assert.equal(sends, 1);

  // Once confirmed -> completes and updates totals
  confirmed = true;
  const s4 = await r.step();
  assert.equal(s4.did, 'done');
  assert.equal(r.info().actions, 1);
  assert.equal(r.info().totalRebalancedUnits, String(100n * U));
  assert.equal(r.info().totalHaircutUnits, '0');
});

test('btcswap-desk lifecycle + crash recovery across restart without double-starting swap', async () => {
  const cfg = stuckRebalanceConfig({ stuckRebalance: { mode: 'on', confirmLooks: 1, maxDiscountBps: 150, cooldownSecs: 0 } }, {});
  const n1 = mkNote(7, 100);
  const kv = memKv();
  const alerts = [];
  let starts = 0, deskPhase = 'offered';
  const desk = {
    url: 'https://desk.example',
    info: async () => ({ available: String(1000n * U), maxAmount: String(500n * U) }),
    quote: async (amount) => ({ id: 'q-desk', asset: ASSET, value: String(amount), out: String(BigInt(amount) - (BigInt(amount) * 30n) / 10000n - U), csvHolder: 288, validUntil: 9999 }),
  };

  const makeInstance = () => makeStuckRebalancer({
    cfg, asset: ASSET,
    readNotes: async () => [n1],
    tracking: async () => new Map([[`${n1.txid}:0`, 'untracked']]),
    fwd: memSwaps(),
    desks: [desk],
    startDeskSwap: async () => { starts++; return { swapId: 'aa'.repeat(36) }; },
    stepDeskSwap: async () => ({ phase: deskPhase, out: String(9870000000n) }),
    load: kv.load, save: kv.save, now: () => 500,
    alert: (a) => alerts.push(a),
  });

  const r1 = makeInstance();
  const res1 = await r1.step();
  assert.equal(res1.did, 'started');
  assert.equal(starts, 1);

  // Simulate daemon restart: brand-new instance loads persisted pending swap and resumes without restarting
  const r2 = makeInstance();
  const res2 = await r2.step();
  assert.equal(res2.did, 'waiting');
  assert.equal(starts, 1, 'must never double-start swap after restart');

  deskPhase = 'done';
  const res3 = await r2.step();
  assert.equal(res3.did, 'done');
  assert.equal(r2.info().actions, 1);
  assert.equal(r2.info().totalRebalancedUnits, String(100n * U));
  assert.equal(r2.info().totalHaircutUnits, String(130000000n)); // 1.3 TAC = 30 bps + 1 TAC flat
  assert.ok(alerts.some((a) => /rebalanced/.test(a.msg)));
});

test('desk refund clears pending safely and emits warn alert without counting as rebalanced', async () => {
  const cfg = stuckRebalanceConfig({ stuckRebalance: { mode: 'on', confirmLooks: 1, cooldownSecs: 0 } }, {});
  const n1 = mkNote(8, 100);
  const kv = memKv();
  const alerts = [];
  const desk = {
    url: 'https://desk.example',
    info: async () => ({ available: String(1000n * U) }),
    quote: async (amount) => ({ id: 'q-r', asset: ASSET, value: String(amount), out: String(BigInt(amount) - U), csvHolder: 288, validUntil: 9999 }),
  };
  const r = makeStuckRebalancer({
    cfg, asset: ASSET,
    readNotes: async () => [n1],
    tracking: async () => new Map([[`${n1.txid}:0`, 'untracked']]),
    fwd: memSwaps(),
    desks: [desk],
    startDeskSwap: async () => ({ swapId: 'bb'.repeat(36) }),
    stepDeskSwap: async () => ({ phase: 'refunded', why: 'desk timed out' }),
    load: kv.load, save: kv.save, now: () => 500,
    alert: (a) => alerts.push(a),
  });
  await r.step();
  const res = await r.step();
  assert.equal(res.did, 'refunded');
  assert.equal(r.info().pending, null);
  assert.equal(r.info().actions, 0);
  assert.equal(r.info().totalRebalancedUnits, '0');
  assert.ok(alerts.some((a) => a.level === 'warn' && /refunded/.test(a.msg)));
});

test('floor breach refuses overpriced desk and emits rate-limited alert', async () => {
  const cfg = stuckRebalanceConfig({ stuckRebalance: { mode: 'on', confirmLooks: 1, maxDiscountBps: 150, alertStuckTac: '50' } }, {});
  const n1 = mkNote(9, 100);
  const kv = memKv();
  const alerts = [];
  let t = 1000;
  const priceyDesk = {
    url: 'https://pricey.example',
    info: async () => ({ available: String(1000n * U) }),
    quote: async (amount) => ({ id: 'q-bad', asset: ASSET, value: String(amount), out: String((BigInt(amount) * 9500n) / 10000n), csvHolder: 288, validUntil: 9999 }),
  };
  let starts = 0;
  const r = makeStuckRebalancer({
    cfg, asset: ASSET,
    readNotes: async () => [n1],
    tracking: async () => new Map([[`${n1.txid}:0`, 'untracked']]),
    fwd: memSwaps(),
    desks: [priceyDesk],
    startDeskSwap: async () => { starts++; return { swapId: 'cc'.repeat(36) }; },
    load: kv.load, save: kv.save, now: () => t,
    alert: (a) => alerts.push(a),
  });

  const s1 = await r.step();
  assert.equal(s1.did, 'skip');
  assert.equal(s1.floorBreached, true);
  assert.equal(starts, 0);
  assert.ok(alerts.some((a) => /below configured floor/.test(a.msg)));
  assert.ok(alerts.some((a) => /above alert threshold/.test(a.msg)));

  // Second tick shortly after does NOT spam duplicate alerts (rate-limited 6h)
  const beforeCount = alerts.length;
  t += 600;
  await r.step();
  assert.equal(alerts.length, beforeCount);
});

test('daily cap blocks further rebalancing until UTC day rollover', async () => {
  const cfg = stuckRebalanceConfig({ stuckRebalance: { mode: 'on', confirmLooks: 1, minSwapTac: '50', maxSwapTac: '100', maxPerDayTac: '100', cooldownSecs: 0 } }, {});
  const n1 = mkNote(10, 100), n2 = mkNote(11, 100);
  const kv = memKv();
  let t = 1000;
  let notes = [n1, n2];
  const r = makeStuckRebalancer({
    cfg, asset: ASSET,
    readNotes: async () => notes,
    tracking: async () => new Map(notes.map((n) => [`${n.txid}:0`, 'untracked'])),
    fwd: memSwaps(),
    reverseEnabled: true,
    reverseBalance: async () => 0n,
    sendToReverse: async ({ notes: used }) => {
      const ids = new Set(used.map((u) => u.txid));
      notes = notes.filter((n) => !ids.has(n.txid));
      return { txid: '22'.repeat(32) };
    },
    checkReverseTx: async () => ({ confirmations: 1 }),
    load: kv.load, save: kv.save, now: () => t,
  });

  // Rebalance first 100 TAC (hits 100/100 daily limit)
  assert.equal((await r.step()).did, 'sent');
  assert.equal((await r.step()).did, 'done');
  assert.equal(r.info().movedTodayUnits, String(100n * U));

  // Same UTC day: second 100 TAC note is blocked by daily limit
  const blocked = await r.step();
  assert.equal(blocked.did, 'skip');
  assert.match(blocked.why, /daily limit/);

  // Next UTC day: daily counter resets and second note rebalances cleanly
  t += 86400;
  assert.equal((await r.step()).did, 'sent');
  assert.equal((await r.step()).did, 'done');
  assert.equal(r.info().actions, 2);
  assert.equal(r.info().totalRebalancedUnits, String(200n * U));
});

test('order-book fallback executes when bid meets floor and refuses below floor', async () => {
  const cfg = stuckRebalanceConfig({ stuckRebalance: { mode: 'on', confirmLooks: 1, maxDiscountBps: 150, cooldownSecs: 0 } }, {});
  const n1 = mkNote(12, 100);
  const kv = memKv();
  let bidOut = 97n * U; // 300 bps -> below floor
  let sold = 0;
  const r = makeStuckRebalancer({
    cfg, asset: ASSET,
    readNotes: async () => [n1],
    tracking: async () => new Map([[`${n1.txid}:0`, 'untracked']]),
    fwd: memSwaps(),
    orderBook: { bid: async () => ({ out: bidOut, meta: { level: 1 } }) },
    sellOrderBook: async ({ expectedOut }) => { sold++; return { id: 'ob-1', out: expectedOut }; },
    load: kv.load, save: kv.save, now: () => 500,
  });

  const s1 = await r.step();
  assert.equal(s1.did, 'skip');
  assert.equal(s1.floorBreached, true);
  assert.equal(sold, 0);

  // Improve bid to 99 TAC (100 bps <= 150 bps floor) -> executes
  bidOut = 99n * U;
  const s2 = await r.step();
  assert.equal(s2.did, 'done');
  assert.equal(s2.venue, 'orderbook');
  assert.equal(sold, 1);
  assert.equal(r.info().totalHaircutUnits, String(1n * U));
});

test('selectNotesForRebalance handles note selection deterministically with largest-first packing', () => {
  const cfg = stuckRebalanceConfig({ stuckRebalance: { mode: 'on', minSwapTac: '50', maxSwapTac: '250', maxPerDayTac: '1000' } }, {});
  const notes = [mkNote(1, 30), mkNote(2, 200), mkNote(3, 100), mkNote(4, 40)];
  const sel = selectNotesForRebalance(notes, { cfg, movedToday: 0n });
  assert.equal(sel.amount, 240n * U); // 200 + 40 (100 skipped as 200+100 > 250, 30 skipped as 240+30 > 250)
  assert.equal(sel.notes.length, 2);
});

test('N-bridge simulation proves baseline drains ETH capacity while rebalance preserves/grows it safely', () => {
  const sim = simulateProviderBridges({ bridges: 250, bridgeAmountTac: 100, startEthTac: 10000, longHistoryShare: 0.0506, poolExitShare: 0.03 });
  assert.ok(Number(sim.baseline.endEthTac) < 10000, 'baseline must drain Ethereum-side capacity');
  assert.ok(Number(sim.baseline.stuckHeldTac) >= 1900, 'baseline must accumulate stranded stuck TAC');

  assert.equal(Number(sim.deskOnly.stuckHeldTac), 0, 'desk-only clears all stuck TAC');
  assert.ok(Number(sim.deskOnly.endEthTac) > 10000, 'desk-only preserves and grows ETH capacity net of fees');

  assert.equal(Number(sim.reversePlusDesk.stuckHeldTac), 0, 'reverse+desk clears all stuck TAC');
  assert.equal(Number(sim.reversePlusDesk.totalHaircutTac), 0, 'reverse-first incurs 0 haircut when reverse absorbs stuck flow');
  assert.ok(
    Number(sim.reversePlusDesk.endEthTac) + Number(sim.reversePlusDesk.reverseHeldTac) > Number(sim.deskOnly.endEthTac),
    'reverse+desk active capacity (ETH + active reverse queue) outperforms desk-only',
  );

  assert.ok(sim.floorBreach.floorRefusals > 0, 'overpriced desk must trigger floor refusals');
  assert.equal(Number(sim.floorBreach.totalRebalancedTac), 0, 'must never rebalance below floor');
});
