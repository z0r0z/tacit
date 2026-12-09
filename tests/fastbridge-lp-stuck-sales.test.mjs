// How the stuck TAC loop books what it sells: a sale waiting for its payment, an open listing that fills, receipts credited exactly once, a listing or
// a sale spent without a payment it can book, and a sale that never gets paid. Fakes only: no network, no keys, nothing sent.
//   node --test tests/fastbridge-lp-stuck-sales.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeStuckLoop, planTick } from '../fastbridge-lp/lib/stuck-loop.mjs';
import { T, NOW, DAY_OF_NOW, stuckCfg, cfg, memory, emptyBook, bidBook, askBook, note, cleanNote, spkHex, chain, live, reads } from './_stuck-fixtures.mjs';

const c2 = stuckCfg({ maxOpen: 2 });
const saleKey = `${'c'.repeat(64)}:0`;
const journalSale = () => ({ action: 'sell', at: NOW, note: saleKey, amount: String(100n * T), ref: { txid: 'c'.repeat(64), vout: 0, amount: String(100n * T), expectedSats: 10000 }, possibleLand: true });
const salesOf = (s) => (s.sales || []).map((x) => x.note);
const listing = (id, extra = {}) => ({ id, txid: id.repeat(64), vout: 0, amount: String(100n * T), expectedSats: 10000, at: NOW, ...extra });
const base = (extra = {}) => ({ day: DAY_OF_NOW, daySold: '0', open: [], ...extra });
const filled = async () => ({ status: 'filled', sats: 10000, fillUnit: 100 });

test('a sell still waiting for its payment goes to the sales record, nothing new is sold meanwhile, and it is credited once paid', async () => {
  const m = memory(base()), n = note('c');
  let confirmed = false, calls = 0;
  const mk = () => makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads({ notes: async () => (confirmed ? [] : [n]), book: async () => bidBook }),
    sell: async () => ({ pending: true, ref: { txid: n.txid, vout: 0, amount: String(n.amount), expectedSats: 10000 } }),
    reconcile: async () => { calls++; return confirmed ? filled() : { status: 'waiting' }; } });
  assert.equal((await mk().step()).did, 'pending');
  assert.equal(m.read().pending, null); assert.deepEqual(salesOf(m.read()), [saleKey]);
  assert.equal((await mk().step()).did, 'pending', 'nothing new is sold while it waits');
  confirmed = true;
  await mk().step();
  assert.equal(m.read().proceedsSats, 10000); assert.deepEqual(salesOf(m.read()), []);
  assert.equal(calls, 2, 'reconciled on each look that follows the send');
});

test('a state saved before the sales record existed (a sale in the journal) is migrated on load and credited', async () => {
  const m = memory(base({ proceedsSats: 5000, pending: journalSale() }));
  await makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads(), reconcile: filled }).step();
  assert.equal(m.read().pending, null); assert.deepEqual(salesOf(m.read()), []);
  assert.equal(m.read().proceedsSats, 15000, 'added to the budget it found, not replacing it');
});

test('every waiting sale is reconciled each look and credited exactly once, whatever the order or the restarts', async () => {
  const other = { ...journalSale(), note: `${'d'.repeat(64)}:1`, ref: { txid: 'd'.repeat(64), vout: 1, amount: String(100n * T), expectedSats: 10000 } };
  const paid = new Set();
  const m = memory(base({ sales: [journalSale(), other] }));
  const mk = () => makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads(), reconcile: async (p) => (paid.has(p.note) ? filled() : { status: 'waiting' }) });
  await mk().step();
  assert.deepEqual(salesOf(m.read()), [saleKey, other.note]);
  paid.add(other.note); await mk().step();
  assert.deepEqual(salesOf(m.read()), [saleKey], 'a later sale paid first does not wait behind an earlier one');
  paid.add(saleKey);
  const before = structuredClone(m.read());
  await mk().step();
  assert.equal(m.read().proceedsSats, 20000); assert.equal(m.read().daySold, String(200n * T));
  m.write(before); // a crash before the last save: the same receipt is seen again
  await mk().step(); await mk().step();
  assert.equal(m.read().proceedsSats, 20000, 'the receipt key stops a double credit');
});

test('open listings that fill are booked: both receipts kept, a replayed one not added twice', async () => {
  const m = memory(base({ day: 1, open: [listing('a'), listing('b')] }));
  await makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads(), reconcileOpen: filled }).step();
  assert.equal(m.read().open.length, 0); assert.equal(m.read().daySold, String(200n * T)); assert.equal(m.read().proceedsSats, 20000);
  const again = memory({ ...m.read(), open: [listing('a')] });
  await makeStuckLoop({ cfg: c2, ...again, now: () => NOW, ...reads(), reconcileOpen: filled }).step();
  assert.equal(again.read().proceedsSats, 20000, 'the same receipt after a restart adds nothing'); assert.equal(again.read().open.length, 0);
});

test('a listing that sells at exactly its listed price is booked, not halted as under the floor', async () => {
  const ODD = 3712345678n, n = note('a', ODD);
  const plan = planTick({ cfg, notes: [n], book: askBook, now: NOW });
  const l = live({ btc: chain({ [`${n.txid}:0`]: { txid: 'b'.repeat(64), vout: [{ value: plan.sats, scriptpubkey: spkHex }] } }) });
  const m = memory(base({ open: [{ id: 's', note: `${n.txid}:0`, txid: n.txid, vout: 0, amount: String(ODD), expectedSats: plan.sats, at: NOW }] }));
  const r = await makeStuckLoop({ cfg, ...m, now: () => NOW, ...reads(), reconcileOpen: l.reconcileOpen }).step();
  assert.notEqual(r.did, 'halted', r.why); assert.equal(m.read().proceedsSats, plan.sats);
});

test('a listing whose buyer payment is still unconfirmed is not cancelled and forgotten at its TTL', async () => {
  const n = note('a');
  const l = live({ btc: chain({ [`${n.txid}:0`]: { txid: 'b'.repeat(64), confirmed: false, vout: [{ value: 10000, scriptpubkey: spkHex }] } }) });
  const m = memory(base({ open: [{ ...listing('a'), note: `${n.txid}:0`, at: NOW - cfg.listingTtlSecs - 1 }] }));
  let cancelled = 0;
  await makeStuckLoop({ cfg, ...m, now: () => NOW, ...reads({ notes: async () => [n] }), reconcileOpen: l.reconcileOpen, cancel: async () => { cancelled++; return {}; } }).step();
  assert.equal(cancelled, 0, 'the payment is in the mempool: the record must stay until it confirms'); assert.equal(m.read().open.length, 1);
});

test('an under-floor fill, of a sale or a listing, halts with its record kept', async () => {
  const s = memory(base({ sales: [journalSale()] }));
  assert.equal((await makeStuckLoop({ cfg: c2, ...s, now: () => NOW, ...reads(), reconcile: async () => ({ status: 'filled', sats: 9000, fillUnit: 90 }) }).step()).did, 'halted');
  assert.match(s.read().halted, /below floor/); assert.deepEqual(salesOf(s.read()), [saleKey]);
  const o = memory(base({ open: [listing('a')] }));
  assert.equal((await makeStuckLoop({ cfg: c2, ...o, now: () => NOW, ...reads(), reconcileOpen: async () => ({ status: 'filled', sats: 10000, fillUnit: 50 }) }).step()).did, 'halted');
  assert.equal(o.read().open.length, 1);
});

test('a listing spent without a payment the loop can book halts and alerts, its record moved to unbooked, never dropped', async () => {
  const alerts = [];
  const m = memory(base({ open: [listing('a')] }));
  const r = await makeStuckLoop({ cfg, ...m, now: () => NOW, alert: (a) => alerts.push(a), ...reads(), reconcileOpen: async () => ({ status: 'failed', txid: 'f'.repeat(64) }) }).step();
  assert.equal(r.did, 'halted'); assert.match(m.read().halted, /spent without a payment/);
  assert.deepEqual(m.read().open, []);
  assert.equal(m.read().unbooked.length, 1); assert.equal(m.read().unbooked[0].id, 'a'); assert.equal(m.read().unbooked[0].spentBy, 'f'.repeat(64));
  assert.ok(alerts.some((a) => a.level === 'alert' && /could not be booked/.test(a.msg)));
  // the live reconcile: spent and confirmed, but no output of the planned sats to this wallet
  const l = live({ btc: chain({ [`${'a'.repeat(64)}:0`]: { txid: 'f'.repeat(64), vout: [{ value: 9999, scriptpubkey: spkHex }] } }) });
  assert.equal((await l.reconcileOpen(listing('a'))).status, 'failed');
});

test('a sale that cannot be reconciled halts and alerts, kept in unbooked so a reset does not meet the same halt', async () => {
  const alerts = [];
  const m = memory(base({ sales: [journalSale()] }));
  assert.equal((await makeStuckLoop({ cfg: c2, ...m, now: () => NOW, alert: (a) => alerts.push(a), ...reads(), reconcile: async () => ({ status: 'failed' }) }).step()).did, 'halted');
  assert.deepEqual(salesOf(m.read()), []); assert.deepEqual(m.read().unbooked.map((x) => x.note), [saleKey]);
  assert.ok(alerts.some((a) => a.level === 'alert'));
});

test('a waiting sale is reported once per interval, and after saleTimeoutSecs it stops holding the loop but is still booked when paid', async () => {
  const alerts = [];
  let t = NOW, paid = false;
  const c = stuckCfg({ maxOpen: 2, saleTimeoutSecs: 2 * 86400 });
  const m = memory(base({ sales: [{ ...journalSale(), at: NOW }] }));
  const mk = () => makeStuckLoop({ cfg: c, ...m, now: () => t, alert: (a) => alerts.push(a), ...reads({ notes: async () => [note('e')], book: async () => bidBook }),
    reconcile: async () => (paid ? filled() : { status: 'waiting' }), sell: async () => ({ sats: 10000, fillUnit: 100 }) });
  assert.equal((await mk().step()).did, 'pending'); assert.equal(alerts.length, 0);
  t = NOW + c.listingTtlSecs + 1;
  await mk().step(); await mk().step();
  assert.equal(alerts.filter((a) => /waited over/.test(a.msg)).length, 1);
  t = NOW + c.saleTimeoutSecs;
  const r = await mk().step();
  assert.deepEqual(salesOf(m.read()), []); assert.deepEqual(m.read().lateSales.map((x) => x.note), [saleKey]);
  assert.ok(alerts.some((a) => /no longer holds other actions/.test(a.msg)));
  assert.equal(r.did, 'sell', 'the other note is sold: the late sale no longer blocks');
  assert.equal(planTick({ cfg: c, notes: [note('c')], book: bidBook, state: { ...m.read(), proceedsSats: 0 }, now: t }).action, 'nothing', 'the late sale\'s own note is still not offered again');
  paid = true; await mk().step();
  assert.deepEqual(m.read().lateSales, []); assert.equal(m.read().proceedsSats, 20000, 'the late payment is booked');
});

test('a sale whose payment is already in the mempool does not time out', async () => {
  const m = memory(base({ sales: [{ ...journalSale(), at: NOW - 10 * 86400 }] }));
  await makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads(), reconcile: async () => ({ status: 'waiting', spent: true }) }).step();
  assert.deepEqual(salesOf(m.read()), [saleKey]); assert.deepEqual(m.read().lateSales, []);
});

test('a sale whose receipt cannot be read this look stays on file and does not stop bridging', async () => {
  const alerts = [];
  const m = memory(base({ sales: [journalSale()] }));
  const r = await makeStuckLoop({ cfg: c2, ...m, now: () => NOW, alert: (a) => alerts.push(a), ...reads({ notes: async () => [cleanNote()] }),
    reconcile: async () => { throw new Error('indexer down'); }, bridgeHome: async () => ({ minted: true }) }).step();
  assert.equal(r.did, 'bridge-home'); assert.deepEqual(salesOf(m.read()), [saleKey]);
  assert.ok(alerts.some((a) => /could not be checked/.test(a.msg) && /indexer down/.test(a.error)));
});
