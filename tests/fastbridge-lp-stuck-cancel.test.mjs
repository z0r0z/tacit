// How the stuck TAC loop cancels a listing: a hard cancel (the listed note spent to its own key, so the pre-signed sale can no longer be completed), the
// book's record deleted after it, a fill that lands before the cancel booked, and a cancel that fails or is interrupted tried again rather than halting.
// Fakes only: no network, no keys, nothing sent.   node --test tests/fastbridge-lp-stuck-cancel.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeStuckLoop } from '../fastbridge-lp/lib/stuck-loop.mjs';
import { T, NOW, DAY_OF_NOW, stuckCfg, memory, note, cleanNote, pubHex, spkHex, chain, live, reads } from './_stuck-fixtures.mjs';

const c2 = stuckCfg({ maxOpen: 2 });
const LISTED = 'b'.repeat(64), CANCEL = 'e'.repeat(64), BUYER = 'f'.repeat(64);
const stale = (extra = {}) => ({ id: 'old-listing', saleId: '1'.repeat(32), note: `${LISTED}:0`, txid: LISTED, vout: 0, amount: String(100n * T), expectedSats: 10000, at: NOW - c2.listingTtlSecs - 1, ...extra });
const held = { txid: LISTED, vout: 0, value: 546, amount: 100n * T, blinding: 7n };
const saleKey = `${'c'.repeat(64)}:0`;
const waitingSale = () => ({ action: 'sell', at: NOW, note: saleKey, amount: String(100n * T), ref: { txid: 'c'.repeat(64), vout: 0, amount: String(100n * T), expectedSats: 10000 } });
const salesOf = (s) => (s.sales || []).map((x) => x.note);

// the live adapters over a fake wallet and chain; `calls` is every wallet call in order
function wallet({ spends = {}, inventory = [held], deleteFails = false } = {}) {
  const calls = [];
  const tacit = {
    buildAndBroadcastCXferMulti: async (x) => { calls.push(['self-spend', x]); spends[`${LISTED}:0`] = { txid: CANCEL, confirmed: false, vout: [{ value: 546, scriptpubkey: spkHex }] }; return { revealTxid: CANCEL, commitTxid: 'd'.repeat(64) }; },
    cancelPreauthSale: async (x) => { calls.push(['delete', x]); if (deleteFails) throw new Error('HTTP 404'); return {}; },
  };
  return { calls, spends, l: live({ tacit, btc: chain(spends), inventory: { notes: async () => inventory } }) };
}

test('a cancel spends the listed note to this wallet\'s own key first, then deletes the book record; a 404 there changes nothing', async () => {
  for (const deleteFails of [false, true]) {
    const w = wallet({ deleteFails });
    const r = await w.l.cancel({ listing: stale() });
    assert.deepEqual(w.calls.map((x) => x[0]), ['self-spend', 'delete'], 'the pre-signed sale is made invalid before its record goes');
    const [, x] = w.calls[0];
    assert.deepEqual(x.recipients, [{ pubHex, amount: 100n * T }], 'to its own key, the whole amount');
    assert.deepEqual(x.forceUtxos.map((u) => [u.utxo.txid, u.utxo.vout, u.amount, u.blinding]), [[LISTED, 0, 100n * T, 7n]], 'spending exactly the listed note');
    assert.equal(r.cancelTxid, CANCEL);
  }
});

test('a cancel of a note that is already spent sends nothing more, and one not yet in the inventory is an error to retry', async () => {
  const w = wallet({ spends: { [`${LISTED}:0`]: { txid: BUYER, vout: [] } } });
  const r = await w.l.cancel({ listing: stale() });
  assert.deepEqual(w.calls.map((x) => x[0]), ['delete']); assert.equal(r.spentBy, BUYER); assert.equal(r.cancelTxid, null);
  await assert.rejects(() => wallet({ inventory: [] }).l.cancel({ listing: stale() }), /tried again/);
});

test('a cancelled listing is watched until its cancel confirms, then dropped with nothing booked', async () => {
  const w = wallet();
  const m = memory({ day: DAY_OF_NOW, daySold: '0', open: [stale()] });
  const mk = () => makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads(), cancel: w.l.cancel, reconcileOpen: w.l.reconcileOpen });
  assert.equal((await mk().step()).did, 'cancel');
  assert.deepEqual(m.read().open, []);
  assert.deepEqual(m.read().closing.map((x) => [x.id, x.cancelTxid]), [['old-listing', CANCEL]]);
  await mk().step();
  assert.equal(m.read().closing.length, 1, 'the cancel is in the mempool: still watched');
  w.spends[`${LISTED}:0`].confirmed = true;
  await mk().step();
  assert.deepEqual(m.read().closing, []); assert.equal(m.read().proceedsSats ?? 0, 0); assert.equal(m.read().halted ?? null, null);
});

test('a buyer who completes the sale before the cancel lands is booked as a sale, not lost', async () => {
  const spends = {};
  const m = memory({ day: DAY_OF_NOW, daySold: '0', closing: [stale({ cancelAt: NOW, cancelTxid: CANCEL })] });
  spends[`${LISTED}:0`] = { txid: BUYER, vout: [{ value: 10000, scriptpubkey: spkHex }] };
  const l = live({ btc: chain(spends) });
  await makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads(), reconcileOpen: l.reconcileOpen }).step();
  assert.deepEqual(m.read().closing, []); assert.equal(m.read().proceedsSats, 10000); assert.equal(m.read().daySold, String(100n * T));
});

test('a cancel whose reply was lost is recognised by its spend back to this wallet, and one that never lands is sent again', async () => {
  const l = live({ btc: chain({ [`${LISTED}:0`]: { txid: CANCEL, vout: [{ value: 546, scriptpubkey: spkHex }, { value: 3000, scriptpubkey: spkHex }] } }) });
  assert.equal((await l.reconcileOpen(stale({ cancelAt: NOW, cancelTxid: null }))).status, 'cancelled');
  assert.equal((await l.reconcileOpen(stale())).status, 'failed', 'the same spend of an open (never cancelled) listing is not booked as a cancel');
  const m = memory({ day: DAY_OF_NOW, daySold: '0', closing: [stale({ cancelAt: NOW - c2.saleTimeoutSecs, cancelTxid: CANCEL })] });
  const w = wallet();
  const r = await makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads(), cancel: w.l.cancel, reconcileOpen: async () => ({ status: 'waiting' }) }).step();
  assert.equal(r.did, 'cancel', 'back in open past its TTL, so cancelled again'); assert.equal(m.read().closing.length, 1);
});

test('a failed cancel (a 404, a node error) is tried again next look, never a halt, and reported once per interval', async () => {
  const alerts = [];
  let fail = true;
  const m = memory({ day: DAY_OF_NOW, daySold: '0', open: [stale()] });
  const mk = () => makeStuckLoop({ cfg: c2, ...m, now: () => NOW, alert: (a) => alerts.push(a), ...reads(), reconcileOpen: async () => ({ status: 'waiting' }),
    cancel: async () => { if (fail) throw new Error('preauth sale answered 404'); return { id: 'old-listing', cancelTxid: CANCEL }; } });
  assert.equal((await mk().step()).did, 'cancel-retry');
  assert.equal((await mk().step()).did, 'cancel-retry');
  assert.equal(m.read().halted ?? null, null); assert.equal(m.read().pending, null);
  assert.equal(m.read().open[0].cancelTries, 2);
  assert.equal(alerts.filter((a) => /cancel failed/.test(a.msg)).length, 1);
  fail = false;
  assert.equal((await mk().step()).did, 'cancel'); assert.equal(m.read().closing.length, 1);
});

test('a crash in the middle of a cancel is resumed on restart, sending no second spend if the first landed', async () => {
  const crashed = () => ({ day: DAY_OF_NOW, daySold: '0', open: [stale()], pending: { action: 'cancel', at: NOW, note: `${LISTED}:0`, listing: 'old-listing', possibleLand: true } });
  const mk = (w, m) => makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads(), cancel: w.l.cancel, reconcileOpen: w.l.reconcileOpen, reconcile: async () => { throw new Error('a cancel is not asked about'); } });
  // it never went out: sent once on restart
  const fresh = wallet(), m1 = memory(crashed());
  assert.equal((await mk(fresh, m1).step()).did, 'cancel');
  assert.deepEqual(fresh.calls.map((x) => x[0]), ['self-spend', 'delete']); assert.equal(m1.read().closing.length, 1);
  // it went out, then the process died before saving: the spend is found, nothing is sent again, and it is read as the cancel once it confirms
  const w = wallet();
  await w.l.cancel({ listing: stale() });
  w.calls.length = 0;
  const m = memory(crashed());
  const r = await mk(w, m).step();
  assert.notEqual(r.did, 'halted'); assert.deepEqual(w.calls, [], 'no second spend of the same note');
  assert.equal(m.read().open.length, 1); assert.equal(m.read().open[0].cancelAt, NOW);
  w.spends[`${LISTED}:0`].confirmed = true;
  await mk(w, m).step();
  assert.deepEqual(m.read().open, []); assert.equal(m.read().halted ?? null, null); assert.equal(m.read().proceedsSats ?? 0, 0);
});

test('a sale waiting for its payment survives a cancel, its failure or its wait, and its receipt is credited after a restart', async () => {
  for (const outcome of ['ok', 'crash', 'wait']) {
    const world = { confirmed: false };
    const m = memory({ day: DAY_OF_NOW, daySold: '0', sales: [waitingSale()], open: [stale()] });
    let during = null;
    const cancel = async () => { during = structuredClone(m.read()); if (outcome === 'crash') throw new Error('process died'); if (outcome === 'wait') throw Object.assign(new Error('try later'), { wait: true }); return {}; };
    const mk = (extra = {}) => makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads(), reconcileOpen: async () => ({ status: 'waiting' }),
      reconcile: async () => (world.confirmed ? { status: 'filled', sats: 10000, fillUnit: 100 } : { status: 'waiting' }), ...extra });
    const first = await mk({ cancel }).step();
    assert.equal(first.did, { ok: 'cancel', crash: 'cancel-retry', wait: 'wait' }[outcome], outcome);
    assert.equal(during.pending.action, 'cancel', 'the journal holds the action in flight');
    assert.deepEqual(salesOf(during), [saleKey], 'the sale is its own record');
    assert.equal(m.read().pending, null, `${outcome}: the journal is cleared`);
    assert.deepEqual(salesOf(m.read()), [saleKey]);
    world.confirmed = true;
    await mk({ cancel: async () => ({}) }).step(); await mk({ cancel: async () => ({}) }).step();
    assert.equal(m.read().proceedsSats, 10000, `${outcome}: credited once`); assert.equal(m.read().daySold, String(100n * T));
  }
});

// Follow-up review of PR #166 (dialethia, 2026-12-09): the lost-reply regression is adapted from their offline patch.
test('a cancel that broadcast but lost its reply is read as the cancel once it confirms, after a restart: no false halt, nothing unbooked, one spend', async () => {
  const spends = {};
  let sends = 0;
  const l = live({ btc: chain(spends), inventory: { notes: async () => [held] },
    tacit: { buildAndBroadcastCXferMulti: async () => { sends++; spends[`${LISTED}:0`] = { txid: CANCEL, confirmed: false, vout: [{ value: 546, scriptpubkey: spkHex }] }; throw new Error('broadcast accepted, reply lost'); } } });
  const m = memory({ day: DAY_OF_NOW, daySold: '0', open: [stale()] });
  const restart = () => makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads(), cancel: l.cancel, reconcileOpen: l.reconcileOpen });
  assert.equal((await restart().step()).did, 'cancel-retry');
  assert.equal(m.read().pending, null); assert.equal(m.read().open[0].cancelAt, NOW, 'the cancel intent is on the listing');
  spends[`${LISTED}:0`].confirmed = true;
  const r = await restart().step();
  assert.notEqual(r.did, 'halted'); assert.equal(m.read().halted ?? null, null);
  assert.deepEqual([m.read().unbooked, m.read().open, m.read().closing], [[], [], []]);
  assert.equal(m.read().proceedsSats ?? 0, 0); assert.equal(sends, 1);
});

test('a cancel that failed before anything went out leaves its intent on the listing, and a buyer who then pays is still booked as a sale', async () => {
  const spends = {};
  const l = live({ btc: chain(spends), inventory: { notes: async () => [held] }, tacit: { buildAndBroadcastCXferMulti: async () => { throw new Error('node unreachable'); } } });
  const m = memory({ day: DAY_OF_NOW, daySold: '0', open: [stale()] });
  const loop = () => makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads(), cancel: l.cancel, reconcileOpen: l.reconcileOpen });
  assert.equal((await loop().step()).did, 'cancel-retry');
  spends[`${LISTED}:0`] = { txid: BUYER, confirmed: true, vout: [{ value: 10000, scriptpubkey: spkHex }] };
  await loop().step();
  assert.equal(m.read().proceedsSats, 10000); assert.equal(m.read().daySold, String(100n * T)); assert.deepEqual(m.read().open, []);
});
