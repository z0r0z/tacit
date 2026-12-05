// Follow-up to the PR #166 review: a sale that waits for its payment must survive other actions (bridge-home, cancel), a crash while they run, and a restart.
// The first two tests are the reviewer's offline regressions (one per action), adapted to this folder; they failed at 99610deb4.
// Fakes only: no network, no keys, nothing sent.   node --test tests/fastbridge-lp-stuck-followup.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeStuckLoop, stuckLoopConfig } from '../fastbridge-lp/lib/stuck-loop.mjs';

const T = 100_000_000n, NOW = 1_000_000;
const cfg = stuckLoopConfig({ stuckLoop: { mode: 'on', floorUnit: 100,
  maxBuyUnit: 110, minRecoverBps: 1, maxOpen: 2, maxPerTickTac: 100,
  maxPerDayTac: 200, bookBase: 'https://unused.invalid' } }, {});
const emptyBook = { decimals: 8, bids: [], asks: [] };
const saleKey = `${'c'.repeat(64)}:0`;
const legacySale = () => ({ action: 'sell', at: NOW, note: saleKey, amount: String(100n * T),
  ref: { txid: 'c'.repeat(64), vout: 0, amount: String(100n * T), expectedSats: 10000 }, possibleLand: true });
const staleListing = () => ({ id: 'old-listing', txid: 'b'.repeat(64), vout: 0, amount: String(100n * T), at: NOW - cfg.listingTtlSecs - 1 });
const cleanNote = () => ({ txid: 'a'.repeat(64), vout: 0, amount: 100n * T, verdict: { cls: 'bridgeable' } });
const salesOf = (s) => (s.sales || []).map((x) => x.note);

// A loop over an in-memory store; `world` is what the fake chain says, and a fresh loop on the same store is a restart.
function rig({ action, sale = legacySale(), extra = {} }) {
  const world = { confirmed: false, reconciled: 0, sent: [] };
  let state = { day: Math.floor(NOW / 86400), daySold: '0', pending: sale, open: action === 'cancel' ? [staleListing()] : [] };
  const mk = (over = {}) => makeStuckLoop({ cfg, now: () => NOW,
    load: async () => structuredClone(state), save: async (s) => { state = structuredClone(s); },
    notes: async () => (!world.confirmed && action === 'bridge-home' ? [cleanNote()] : []),
    verdicts: async () => ({}), book: async () => emptyBook,
    reconcile: async (p) => { assert.equal(p.note, saleKey); world.reconciled++;
      return world.confirmed ? { status: 'filled', sats: 10000, fillUnit: 100 } : { status: 'waiting' }; },
    reconcileOpen: async () => ({ status: 'waiting' }),
    bridgeHome: async () => { world.sent.push('bridge-home'); return { minted: true }; },
    cancel: async () => { world.sent.push('cancel'); return {}; }, ...extra, ...over });
  return { world, mk, read: () => state, write: (s) => { state = structuredClone(s); } };
}

for (const action of ['bridge-home', 'cancel']) {
  test(`a waiting sale survives ${action} and its later receipt is credited after restart`, async () => {
    const r = rig({ action });
    assert.equal((await r.mk().step()).did, action);
    const tracked = salesOf(r.read());
    r.world.confirmed = true;
    await r.mk().step();
    assert.deepEqual({ tracked, reconciled: r.world.reconciled, proceeds: r.read().proceedsSats ?? 0, daySold: r.read().daySold },
      { tracked: [saleKey], reconciled: 2, proceeds: 10000, daySold: String(100n * T) });
  });

  test(`${action}: the waiting sale is on file, apart from the action journal, while the action is in flight`, async () => {
    const r = rig({ action });
    let during = null;
    const spy = async () => { during = structuredClone(r.read()); return action === 'cancel' ? {} : { minted: true }; };
    await r.mk(action === 'cancel' ? { cancel: spy } : { bridgeHome: spy }).step();
    assert.equal(during.pending.action, action, 'the journal holds the action in flight');
    assert.deepEqual(salesOf(during), [saleKey], 'the sale is its own record');
    assert.equal(r.read().pending, null, 'the journal is cleared on completion');
    assert.deepEqual(salesOf(r.read()), [saleKey], 'and the sale is still waiting');
  });

  // a crash or an uncertain reply while the second action is in flight: the loop halts with its journal, the sale record is untouched
  test(`${action}: a crash while it is in flight does not lose the sale, and the receipt is credited after the restart`, async () => {
    const r = rig({ action });
    const crash = async () => { throw new Error('process died'); };
    const first = await r.mk(action === 'cancel' ? { cancel: crash } : { bridgeHome: crash }).step();
    assert.equal(first.did, 'halted');
    assert.equal(r.read().pending.action, action, 'the journal keeps the uncertain action');
    assert.deepEqual(salesOf(r.read()), [saleKey]);
    r.world.confirmed = true;
    assert.equal((await r.mk().step()).did, 'halted', 'still halted on the uncertain send');
    assert.equal(r.read().proceedsSats, 10000, 'but the sale was reconciled and credited');
    assert.equal(r.read().daySold, String(100n * T));
    assert.deepEqual(salesOf(r.read()), []);
    await r.mk().step();
    assert.equal(r.read().proceedsSats, 10000, 'credited once');
  });

  test(`${action}: its wait path (retry later) leaves the waiting sale on file`, async () => {
    const r = rig({ action });
    const wait = async () => { throw Object.assign(new Error('try later'), { wait: true }); };
    assert.equal((await r.mk(action === 'cancel' ? { cancel: wait } : { bridgeHome: wait }).step()).did, 'wait');
    assert.equal(r.read().pending, null);
    assert.deepEqual(salesOf(r.read()), [saleKey]);
    r.world.confirmed = true;
    await r.mk().step();
    assert.equal(r.read().proceedsSats, 10000);
  });

  test(`${action}: its error paths (preflight refusal, held) leave the waiting sale on file`, async () => {
    for (const flag of ['preflight', 'held']) {
      const r = rig({ action });
      const fail = async () => { throw Object.assign(new Error('refused'), { [flag]: true }); };
      assert.equal((await r.mk(action === 'cancel' ? { cancel: fail } : { bridgeHome: fail }).step()).did, 'halted');
      assert.deepEqual(salesOf(r.read()), [saleKey], flag);
      r.world.confirmed = true;
      await r.mk().step();
      assert.equal(r.read().proceedsSats, 10000, flag);
    }
  });
}

test('a sell that is still waiting for its payment goes to the sales record and clears the journal', async () => {
  const note = { txid: 'c'.repeat(64), vout: 0, amount: 100n * T, verdict: { cls: 'too long' } };
  const bid = { id: 'bid', mine: false, auto: true, kind: 'preauth', unit: 100, amount: 100n * T, priceSats: 10000, fullAmount: 100n * T };
  const ask = { id: 'ask', mine: false, instant: true, whole: false, kind: 'preauth', unit: 100, amount: 100n * T, sats: 10000, fullAmount: 100n * T, fullSats: 10000, minTake: T };
  const book = { decimals: 8, bestBid: 100, bestAsk: 100, bids: [bid], asks: [ask] };
  const r = rig({ action: 'sell', sale: null });
  r.write({ day: Math.floor(NOW / 86400), daySold: '0', open: [] });
  let confirmed = false, calls = 0;
  const mk = () => makeStuckLoop({ cfg, now: () => NOW, load: async () => structuredClone(r.read()), save: async (s) => r.write(s),
    notes: async () => (confirmed ? [] : [note]), verdicts: async () => ({}), book: async () => book,
    sell: async () => ({ pending: true, ref: { txid: note.txid, vout: 0, amount: String(note.amount), expectedSats: 10000 } }),
    reconcile: async () => { calls++; return confirmed ? { status: 'filled', sats: 10000, fillUnit: 100 } : { status: 'waiting' }; } });
  assert.equal((await mk().step()).did, 'pending');
  assert.equal(r.read().pending, null);
  assert.deepEqual(salesOf(r.read()), [saleKey]);
  assert.equal((await mk().step()).did, 'pending', 'nothing new is sold while it waits');
  confirmed = true;
  await mk().step();
  assert.equal(r.read().proceedsSats, 10000);
  assert.deepEqual(salesOf(r.read()), []);
  assert.equal(calls, 2, "reconciled on each look that follows the send");
});

test('a state saved before the sales record existed (a sale in the journal) is migrated on load', async () => {
  const r = rig({ action: 'none' });
  r.world.confirmed = true;
  await r.mk().step();
  assert.equal(r.read().pending, null);
  assert.deepEqual(salesOf(r.read()), []);
  assert.equal(r.read().proceedsSats, 10000);
});

test('every waiting sale is reconciled each look and credited exactly once, whatever the order or the restarts', async () => {
  const other = { ...legacySale(), note: `${'d'.repeat(64)}:1`, ref: { txid: 'd'.repeat(64), vout: 1, amount: String(100n * T), expectedSats: 10000 } };
  const paid = new Set();
  const r = rig({ action: 'none', extra: { reconcile: async (p) => (paid.has(p.note) ? { status: 'filled', sats: 10000, fillUnit: 100 } : { status: 'waiting' }) } });
  r.write({ day: Math.floor(NOW / 86400), daySold: '0', open: [], sales: [legacySale(), other] });
  await r.mk().step();
  assert.deepEqual(salesOf(r.read()), [saleKey, other.note]);
  paid.add(other.note);
  await r.mk().step();
  assert.deepEqual(salesOf(r.read()), [saleKey], 'a later sale paid first does not wait behind an earlier one');
  assert.equal(r.read().proceedsSats, 10000);
  paid.add(saleKey);
  const before = structuredClone(r.read());
  await r.mk().step();
  assert.equal(r.read().proceedsSats, 20000);
  assert.equal(r.read().daySold, String(200n * T));
  r.write({ ...before }); // a crash before the last save: the same receipt is seen again
  await r.mk().step();
  assert.equal(r.read().proceedsSats, 20000, 'the receipt key stops a double credit');
  await r.mk().step();
  assert.equal(r.read().proceedsSats, 20000);
});

test('a waiting sale is not listed, sold or bought into again, and an under-floor receipt keeps its record and halts', async () => {
  const r = rig({ action: 'none', extra: { reconcile: async () => ({ status: 'filled', sats: 9000, fillUnit: 90 }) } });
  r.write({ day: Math.floor(NOW / 86400), daySold: '0', open: [], sales: [legacySale()] });
  const out = await r.mk().step();
  assert.equal(out.did, 'halted');
  assert.match(r.read().halted, /below floor/);
  assert.deepEqual(salesOf(r.read()), [saleKey], 'the receipt is not forgotten');
});

test('a sale that cannot be reconciled halts the loop and stays on file', async () => {
  const r = rig({ action: 'none', extra: { reconcile: async () => ({ status: 'failed' }) } });
  r.write({ day: Math.floor(NOW / 86400), daySold: '0', open: [], sales: [legacySale()] });
  assert.equal((await r.mk().step()).did, 'halted');
  assert.deepEqual(salesOf(r.read()), [saleKey]);
});

test('a sale waiting longer than a listing may live is reported, once per interval, from the sales record', async () => {
  const alerts = [];
  let t = NOW;
  const r = rig({ action: 'none', extra: { alert: (a) => alerts.push(a), now: () => t } });
  r.write({ day: Math.floor(NOW / 86400), daySold: '0', open: [], sales: [{ ...legacySale(), at: NOW }] });
  await r.mk().step();
  assert.equal(alerts.length, 0);
  t = NOW + cfg.listingTtlSecs + 1;
  await r.mk().step(); await r.mk().step();
  assert.equal(alerts.filter((a) => /waited over/.test(a.msg)).length, 1);
});

test('a sale whose receipt cannot be read this look stays on file and does not stop bridging', async () => {
  const alerts = [];
  const r = rig({ action: 'bridge-home', extra: { alert: (a) => alerts.push(a), reconcile: async () => { throw new Error('indexer down'); } } });
  assert.equal((await r.mk().step()).did, 'bridge-home');
  assert.deepEqual(salesOf(r.read()), [saleKey]);
  assert.ok(alerts.some((a) => /could not be checked/.test(a.msg) && /indexer down/.test(a.error)));
});
