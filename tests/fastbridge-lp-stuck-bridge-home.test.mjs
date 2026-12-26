// How the stuck TAC loop drives clean TAC home: bridges serviced from its own record across restarts, a held or refused bridge halting under its own name,
// a stall reported, and fees above maxFee making bridge-home wait without holding up buying, selling and listing.
// Fakes only: no network, no keys, nothing sent.   node --test tests/fastbridge-lp-stuck-bridge-home.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeStuckLoop } from '../fastbridge-lp/lib/stuck-loop.mjs';
import { T, NOW, DAY_OF_NOW, stuckCfg, cfg, memory, bidBook, note, cleanNote, keyOf, live, reads } from './_stuck-fixtures.mjs';

const N = cleanNote(), NK = keyOf(N);
const c2 = stuckCfg({ maxOpen: 2 });
const saleKey = `${'c'.repeat(64)}:0`;
const waitingSale = () => ({ action: 'sell', at: NOW, note: saleKey, amount: String(100n * T), ref: { txid: 'c'.repeat(64), vout: 0, amount: String(100n * T), expectedSats: 10000 } });
const ux = (stage, next) => { const s = { rec: { id: NK, stage, path: 'deposit' }, advances: 0 }; s.ux = { list: () => [s.rec], mintRetryDue: () => true, advance: async () => { s.advances++; s.rec = { ...s.rec, stage: next(s.rec.stage) }; return s.rec; } }; return s; };
const feeWait = () => Object.assign(new Error(`bridge-home waits: 40 sat/vB is over ${cfg.maxFee}`), { wait: true });

test('an in-flight bridge is serviced from the loop\'s own record after its note leaves the inventory, and after a restart', async () => {
  let visible = true;
  const b = ux('burn-submitted', (s) => { visible = false; return s === 'burn-submitted' ? 'folded' : 'minted'; });
  const l = live({ tacit: { bridgeUx: () => b.ux } });
  const m = memory();
  const mk = () => makeStuckLoop({ cfg, ...m, now: () => NOW, ...reads({ notes: async () => (visible ? [N] : []) }), bridgeHome: l.bridgeHome });
  assert.equal((await mk().step()).did, 'bridge-home');
  assert.equal(b.rec.stage, 'folded'); assert.deepEqual(m.read().bridging.map((x) => x.key), [NK]);
  assert.doesNotThrow(() => JSON.stringify(m.read()), 'the record is plain JSON, as the file store keeps it');
  await mk().step();
  assert.equal(b.rec.stage, 'minted'); assert.deepEqual(m.read().bridging, []); assert.deepEqual(m.read().bridged, [NK]);
});

test('a bridge begun before a crash (in the journal, not yet recorded as bridging) is serviced after the restart, not reconciled as a sale', async () => {
  const b = ux('folded', () => 'minted');
  const l = live({ tacit: { bridgeUx: () => b.ux } });
  const m = memory({ pending: { action: 'bridge-home', note: NK, amount: String(100n * T), possibleLand: true, ref: { txid: N.txid, vout: 0, amount: String(100n * T) } } });
  await makeStuckLoop({ cfg, ...m, now: () => NOW, ...reads(), bridgeHome: l.bridgeHome, reconcile: async () => { throw new Error('not a sale'); } }).step();
  assert.equal(b.advances, 1); assert.equal(m.read().pending, null); assert.equal(m.read().halted, undefined); assert.deepEqual(m.read().bridged, [NK]);
});

test('a resumed bridge with no record is dropped for a fresh look; a held record and a preflight refusal halt under their own names', async () => {
  assert.equal((await live({ tacit: { bridgeUx: () => ({ list: () => [] }) } }).bridgeHome({ note: N, resume: true })).missing, true);
  const held = live({ tacit: { bridgeUx: () => ({ list: () => [{ id: NK, stage: 'stopped' }] }) } });
  const r = await makeStuckLoop({ cfg, ...memory(), now: () => NOW, ...reads({ notes: async () => [N] }), bridgeHome: held.bridgeHome }).step();
  assert.equal(r.did, 'halted'); assert.match(r.why, /bridge-home halted: bridge-home halted at stopped/); assert.doesNotMatch(r.why, /lost/);
  const m = memory();
  const p = await makeStuckLoop({ cfg, ...m, ...reads({ notes: async () => [N] }), bridgeHome: async () => { throw Object.assign(new Error('note is not accepted'), { preflight: true }); } }).step();
  assert.equal(p.did, 'halted'); assert.match(p.why, /bridge-home preflight refused: note is not accepted/); assert.equal(m.read().pending, null);
});

test('a bridge that makes no progress for days is reported', async () => {
  const alerts = [];
  const m = memory({ bridging: [{ key: NK, txid: N.txid, vout: 0, amount: String(100n * T), at: NOW }] });
  let t = NOW;
  const loop = makeStuckLoop({ cfg, ...m, now: () => t, ...reads(), bridgeHome: async () => ({ minted: false, stage: 'folded' }), alert: (a) => alerts.push(a) });
  for (let i = 0; i < 10; i++) { await loop.step(); t += 86400; }
  assert.ok(alerts.some((a) => /no progress for a day/.test(a.msg)));
});

test('fees above maxFee: bridge-home waits feeRetrySecs, the same look sells instead, and the wait is reported once per interval', async () => {
  const m = memory({ day: DAY_OF_NOW, daySold: '0' }), alerts = [], calls = [];
  let t = NOW, high = true;
  const mk = () => makeStuckLoop({ cfg, ...m, now: () => t, alert: (a) => alerts.push(a), ...reads({ notes: async () => [N, note('c')], book: async () => bidBook }),
    bridgeHome: async () => { calls.push('bridge-home'); if (high) throw feeWait(); return { minted: false, stage: 'burn-submitted' }; },
    sell: async () => { calls.push('sell'); return { sats: 10000, fillUnit: 100 }; }, buy: async () => { calls.push('buy'); return { sats: 10000 }; } });
  assert.equal((await mk().step()).did, 'sell', 'the fee wait does not hold the sale');
  assert.deepEqual(calls, ['bridge-home', 'sell']);
  assert.equal(m.read().halted, undefined); assert.equal(m.read().pending, null);
  t += 60;
  assert.equal((await mk().step()).did, 'buy', 'nor the buyback');
  assert.deepEqual(calls, ['bridge-home', 'sell', 'buy'], 'bridge-home is not retried inside feeRetrySecs');
  t += cfg.feeRetrySecs;
  await mk().step();
  assert.equal(calls.filter((x) => x === 'bridge-home').length, 2, 'retried after feeRetrySecs');
  assert.equal(alerts.filter((a) => /waits for lower fees/.test(a.msg)).length, 1, 'reported once, not every look');
  t += 6 * 3600;
  await mk().step();
  assert.equal(alerts.filter((a) => /waits for lower fees/.test(a.msg)).length, 2, 'and again after the alert interval');
  high = false; t += cfg.feeRetrySecs;
  assert.equal((await mk().step()).did, 'bridge-home');
  assert.equal(m.read().feeWait, null, 'cleared once bridge-home goes');
});

test('fees above maxFee with nothing else to do is a quiet wait, not a halt', async () => {
  const m = memory();
  const loop = makeStuckLoop({ cfg, ...m, ...reads({ notes: async () => [N] }), bridgeHome: async () => { throw feeWait(); } });
  const r = await loop.step();
  assert.equal(r.did, 'wait'); assert.equal(m.read().halted, undefined); assert.equal(m.read().pending, null);
});

test('a waiting sale survives a bridge-home, its crash, wait or refusal, and its receipt is credited after a restart', async () => {
  for (const outcome of ['ok', 'crash', 'wait', 'preflight', 'held']) {
    const world = { confirmed: false };
    const m = memory({ day: DAY_OF_NOW, daySold: '0', sales: [waitingSale()] });
    let during = null;
    const bridgeHome = async () => {
      during = structuredClone(m.read());
      if (outcome === 'crash') throw new Error('process died');
      if (outcome !== 'ok') throw Object.assign(new Error('refused'), { [outcome]: true });
      return { minted: true };
    };
    const mk = (bh) => makeStuckLoop({ cfg: c2, ...m, now: () => NOW, ...reads({ notes: async () => (world.confirmed ? [] : [N]) }), bridgeHome: bh,
      reconcile: async () => (world.confirmed ? { status: 'filled', sats: 10000, fillUnit: 100 } : { status: 'waiting' }) });
    const first = await mk(bridgeHome).step();
    assert.equal(first.did, { ok: 'bridge-home', crash: 'halted', wait: 'wait', preflight: 'halted', held: 'halted' }[outcome], outcome);
    assert.equal(during.pending.action, 'bridge-home'); assert.deepEqual(during.sales.map((x) => x.note), [saleKey], 'the sale is its own record');
    assert.deepEqual(m.read().sales.map((x) => x.note), [saleKey], `${outcome}: the sale is still on file`);
    world.confirmed = true;
    await mk(async () => ({ minted: true })).step(); await mk(async () => ({ minted: true })).step();
    assert.equal(m.read().proceedsSats, 10000, `${outcome}: credited once`); assert.equal(m.read().daySold, String(100n * T));
    assert.deepEqual(m.read().sales, []);
  }
});

test('a sale that never lands does not stop the in-flight bridges being serviced', async () => {
  let serviced = 0;
  const m = memory({ day: DAY_OF_NOW, daySold: '0', pending: { ...waitingSale(), possibleLand: true }, bridging: [{ key: NK, txid: N.txid, vout: 0, amount: String(100n * T) }] });
  await makeStuckLoop({ cfg, ...m, now: () => NOW, ...reads(), reconcile: async () => ({ status: 'waiting' }), bridgeHome: async () => { serviced++; return { minted: false, stage: 'folded' }; } }).step();
  assert.equal(serviced, 1);
});
