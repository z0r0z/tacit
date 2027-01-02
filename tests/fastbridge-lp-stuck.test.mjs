import test from 'node:test'; import assert from 'node:assert/strict';
import { stuckConfig, makeStuckLoop, planOffers, planBuys, nextPrice, newState, saleSats, saleOf, worstBps, heldSats, offerSats, keyOf } from '../fastbridge-lp/lib/stuck.mjs';
import { world, TAC, ME } from './lib/stuck-world.mjs';
const cfg = (o = {}) => stuckConfig({ mode: 'on', floor: 1400, ceiling: 1900, ...o });
const LOT = 66667n * TAC / 100n, lot = (o = {}) => ({ amount: LOT, sats: saleSats(LOT, 1799), ...o });   // the live book's cheapest lots, 2026-12-18
const hundred = (n, cls) => Array.from({ length: n }, () => ({ amount: 100n * TAC, cls }));
async function run(w, c, looks, { each = () => {} } = {}) {
  const alerts = []; let crashes = 0;
  const boot = () => makeStuckLoop({ cfg: c, io: w.io, script: ME, load: w.load, save: w.save, now: () => w.t, alert: (a) => alerts.push(a) });
  let loop = boot();
  for (let i = 0; i < looks; i++) { try { await loop.step(); } catch (e) { if (!e.crash) throw e; crashes++; loop = boot(); } w.mine(); w.t += 600; each(w); }
  return { st: JSON.parse(w.disk || 'null'), alerts, crashes, loop };
}
// what must hold in any run, at any time
function check(w, c, st) {
  for (const s of w.signed) assert.ok(s.sats >= saleSats(s.amount, c.floor), 'signed under the floor');
  const last = new Map(); for (const s of w.signed) { assert.ok(s.sats <= (last.get(s.k) ?? Infinity), 'a price went up'); last.set(s.k, s.sats); }
  const paid = w.takes.reduce((s, a) => s + a.sats, 0) + w.swaps.reduce((s, x) => s + (x.end === 'home' || x.looks < 4 ? x.sats : 0), 0), got = [...w.spends.values()].filter((s) => s.who === 'other' && s.confirmed).reduce((s, x) => s + x.vout[1].sats, 0);
  assert.ok(paid <= got, `paid ${paid} over sales of ${got}`);
  for (const a of w.takes) { assert.equal(w.cls.get(keyOf(a)).cls, 'clean'); assert.ok(w.traced.has(keyOf(a)), 'bought without a trace'); assert.ok(a.sats <= saleSats(a.amount, c.ceiling)); }
  assert.equal(new Set(w.takes.map(keyOf)).size, w.takes.length, 'bought twice');
  for (const x of w.swaps) assert.ok(BigInt(x.cost) * TAC <= x.tac * BigInt(c.ceiling) + TAC, 'ETH way over the ceiling');
  if (st) assert.ok(heldSats(st) + offerSats(st) + (st.buy?.sats || 0) + (st.eth?.sats || 0) <= c.maxHeldSats, 'over maxHeldSats');
}
test('settings: off unless set, both prices needed, an unknown or bad one stops the start', () => {
  assert.equal(stuckConfig().mode, 'off'); assert.throws(() => stuckConfig({ mode: 'on', ceiling: 5 }), /floor/); assert.throws(() => stuckConfig({ mode: 'on', floor: 5 }), /ceiling/);
  assert.throws(() => cfg({ flor: 1 }), /not a setting/); assert.throws(() => cfg({ floor: 1.5 }), /whole/); assert.throws(() => cfg({ start: 1000 }), /start/); assert.throws(() => stuckConfig({}, { FB_LP_STUCK: 'yes' }), /mode/);
  assert.equal(worstBps(cfg()), 7368);
});
test('the whole way: ten 100 TAC notes pool their proceeds for a 667 TAC lot, which comes home', async () => {
  const w = world({ stuck: hundred(10), asks: [lot(), lot()] }), c = cfg(); const { st } = await run(w, c, 200, { each: () => check(w, c, JSON.parse(w.disk)) });
  assert.equal(w.takes.length, 1); assert.equal(w.lent, LOT); assert.equal(st.totals.soldTac, String(1000n * TAC)); assert.equal(st.totals.homeTac, String(LOT)); assert.deepEqual(st.home, {}); assert.ok(heldSats(st) > 0);
});
test('a crash before or after any outside call: the run ends where an unbroken one does', async () => {
  const mk = () => world({ stuck: hundred(8), asks: [lot(), lot({ sats: saleSats(LOT, 1850) })] }), c = cfg();
  const w0 = mk(), r0 = await run(w0, c, 150); assert.equal(w0.lent, LOT); let hit = 0, cut = 0;
  const N = Math.min(w0.calls, 900);
  for (let n = 1; n <= N; n++) for (const at of [n - 0.5, n]) {
    const w = mk(); w.crash = at; const r = await run(w, c, 190); hit += r.crashes; check(w, c, r.st);
    assert.equal(w.lent, w0.lent, `crash at ${at}`); assert.equal(r.st.totals.soldTac, r0.st.totals.soldTac, `crash at ${at}`); const off = heldSats(r0.st) - heldSats(r.st); assert.ok(off === 0 || off === c.feeReserveSats, `crash at ${at}: ${off} sats apart`); cut += off ? 1 : 0;
  }
  assert.equal(hit, 2 * N, 'every crash happened'); assert.ok(cut <= 2, `a fee reserve is lost only where a purchase was cut short before it was sent (${cut})`);
});
test('random books, buyers and crashes keep every rule', async () => {
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff), pick = (a) => a[Math.floor(rnd() * a.length)]; let sold = 0, bought = 0, crashes = 0, ethway = 0;
  for (let i = 0; i < 400; i++) {
    const asks = Array.from({ length: Math.floor(rnd() * 6) }, () => { const amount = BigInt(Math.ceil(rnd() * 700)) * TAC; return { amount, sats: saleSats(amount, Math.ceil(800 + rnd() * 2500)), cls: pick(['clean', 'clean', 'long', 'pool', 'other']), hops: Math.floor(rnd() * 256) }; });
    const w = world({ stuck: Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => ({ amount: BigInt(Math.ceil(rnd() * 400)) * TAC, cls: pick(['long', 'pool', 'clean', 'other']) })), asks, buyers: () => rnd() < 0.3, ethUnit: rnd() < 0.5 ? () => 1500 + Math.floor(rnd() * 800) : null, ethEnd: () => pick(['home', 'home', 'back', 'unsent']) }), c = cfg({ floor: Math.ceil(900 + rnd() * 900), ceiling: 1900, maxHeldSats: 1_200_000 });
    const r = await run(w, c, 80, { each: () => { check(w, c, w.disk && JSON.parse(w.disk)); if (rnd() < 0.2) w.crash = w.calls + Math.ceil(rnd() * 30) / 2; if (rnd() < 0.05) { const a = BigInt(Math.ceil(rnd() * 300)) * TAC; w.ask({ amount: a, sats: saleSats(a, Math.ceil(900 + rnd() * 1500)) }); } } });
    ethway += w.swaps.length; sold += w.signed.length; bought += w.takes.length; crashes += r.crashes;
  }
  assert.ok(sold > 500 && bought > 50 && crashes > 500 && ethway > 100, `not vacuous: ${sold} ${bought} ${crashes}`);
});
test('no clean ask: a stuck lot is never bought, and selling stops at maxHeldSats', async () => {
  const w = world({ stuck: hundred(40), asks: [lot({ cls: 'pool' }), lot({ cls: 'long' }), lot({ hops: 250 })] }), c = cfg({ maxHeldSats: 1_500_000, maxListedTac: 4000, maxOfferedPerDayTac: 4000 });
  const { st } = await run(w, c, 400); assert.equal(w.takes.length, 0); assert.ok(heldSats(st) <= 1_500_000 && heldSats(st) > 1_200_000); assert.ok(w.held.size > 25);
});
test('only stuck lots on the book: the proceeds go home as ETH, under the ceiling, and nothing is left but change', async () => {
  const w = world({ stuck: hundred(10), asks: [lot({ cls: 'pool' })], ethUnit: 1880 }), c = cfg(), { st } = await run(w, c, 250, { each: () => check(w, c, JSON.parse(w.disk)) });
  assert.equal(w.takes.length, 0); assert.ok(w.swaps.length >= 1); assert.ok(w.lent > 900n * TAC, String(w.lent)); assert.equal(st.totals.homeTac, String(w.lent)); assert.equal(st.eth, null); assert.ok(heldSats(st) < c.minEthSats + c.feeReserveSats);
});
test('the cheaper way is taken: a lot under the ETH price is bought, one over it is not, and over the ceiling nothing is', async () => {
  const go = async (ethUnit, o = {}) => { const w = world({ stuck: hundred(10), asks: [lot(o)], ethUnit }), c = cfg(); const r = await run(w, c, 100); check(w, c, r.st); return w; };
  const a = await go(1850); assert.equal(a.takes.length, 0, 'too little cheaper to wait for'); assert.ok(a.swaps.length);
  const b = await go(1700); assert.equal(b.takes.length, 0); assert.ok(b.swaps.length);
  const d = await go(1901); assert.equal(d.swaps.length, 0); assert.equal(d.takes.length, 1);
  const w = world({ asks: [lot(), lot({ cls: 'pool', sats: lot().sats - 9 })], ethUnit: 1850 }), st = { ...newState(), proceeds: 1_400_000 }; w.disk = JSON.stringify(st);
  await run(w, cfg({ tracesPerLook: 3 }), 1); assert.equal(w.takes.length, 1, 'with the cash for both, the cheaper lot'); assert.equal(w.swaps.length, 0);
});
test('a lot well under the ETH price is saved for, not for ever, and not one a little under it or one that is stuck or spent', async () => {
  const T0 = 1_797_000_000, go = async (ethUnit, o = {}, more = {}) => { const w = world({ stuck: hundred(10), asks: [lot(o)], ethUnit, ...more }), c = cfg({ ceiling: 3100, saveSecs: 86400 }), { st } = await run(w, c, 260); check(w, c, st); return w; };
  const a = await go(2945); assert.equal(a.takes.length, 1, 'saved for'); assert.ok(!a.swaps.length || a.swaps[0].at > a.takeAt, 'the lot first');
  let sold = 0; const b = await go(2945, {}, { buyers: () => sold++ < 3 }); assert.equal(b.takes.length, 0); assert.ok(b.swaps.length && b.swaps[0].at - T0 >= 86400 && b.swaps[0].at - T0 < 100000, 'the sales stopped, so the proceeds went by ETH');
  for (const [unit, o] of [[1990, {}], [2945, { cls: 'pool' }], [2945, { hops: 250 }], [2945, { sats: saleSats(2000n * TAC, 1799), amount: 2000n * TAC }]]) { const w = await go(unit, o); assert.equal(w.takes.length, 0); assert.ok(w.swaps[0].at - T0 < 43200, `no waiting: ${unit}`); }
  const v = world({ stuck: hundred(10), asks: [lot()], ethUnit: 2945 }); for (const k of v.book.keys()) v.spends.set(k, { txid: 'ee', confirmed: false, vin: [], vout: [] }); await run(v, cfg({ ceiling: 3100 }), 30); assert.ok(v.swaps.length, 'a spent lot is not waited for');
});
test('with lots it could pay for still unread, the ETH way waits a look', async () => {
  const cheap = (d) => lot({ cls: 'pool', sats: lot().sats - d }), w = world({ asks: [cheap(3000), cheap(2000), cheap(1000), lot()], ethUnit: 2945 }); w.disk = JSON.stringify({ ...newState(), proceeds: 1_400_000 });
  await run(w, cfg({ ceiling: 3100, saveSecs: 0 }), 2); assert.equal(w.swaps.length, 0); assert.equal(w.takes.length, 1, 'the fourth lot, read on the second look');
});
test('a swap for ETH that comes back or is never sent gives its sats back, waits, and is tried again', async () => {
  for (const end of ['back', 'unsent']) {
    let n = 0; const w = world({ stuck: hundred(6), asks: [lot({ cls: 'pool' })], ethUnit: 1880, ethEnd: () => (n++ ? 'home' : end) }), c = cfg(), { st } = await run(w, c, 200);
    const home = w.swaps.filter((s) => s.end === 'home'), first = w.swaps[0]; assert.ok(home.length && w.swaps[1].at - first.at >= c.buyWaitSecs);
    assert.equal(st.spent, home.reduce((s, x) => s + x.sats, 0) + (home.length + (end === 'back' ? 1 : 0)) * c.feeReserveSats, end);
  }
});
test('by way of ETH, a crash before or after any outside call: every swap is made once and counted once', async () => {
  const mk = () => world({ stuck: hundred(6), asks: [lot({ cls: 'pool' })], ethUnit: 1880 }), c = cfg(), w0 = mk(), r0 = await run(w0, c, 110); assert.equal(r0.st.eth, null); let hit = 0;
  for (let n = 1; n <= w0.calls; n++) for (const at of [n - 0.5, n]) {
    const w = mk(); w.crash = at; const r = await run(w, c, 125); hit += r.crashes; check(w, c, r.st);
    assert.equal(r.st.eth, null, `crash at ${at}`); assert.equal(r.st.totals.homeTac, String(w.lent), `crash at ${at}`); assert.equal(r.st.totals.soldTac, r0.st.totals.soldTac);
    assert.equal(r.st.spent, w.swaps.reduce((s, x) => s + x.sats + c.feeReserveSats, 0), `crash at ${at}: a swap lost or charged twice`);
  }
  assert.equal(hit, 2 * w0.calls);
});
test('price: follows the market a step at a time, stops at the floor, a small ask does not move it', () => {
  const c = cfg(), e = { low: 1799, at: 0 }, now = c.stepSecs;
  assert.equal(nextPrice({ ref: 1799, cfg: c, now }), 1799); assert.equal(nextPrice({ ref: null, cfg: c, now }), 1900); assert.equal(nextPrice({ ref: 10, cfg: c, now }), 1400);
  assert.equal(nextPrice({ entry: e, ref: 1000, cfg: c, now }), 1746); assert.equal(nextPrice({ entry: e, ref: 1790, cfg: c, now }), 1790); assert.equal(nextPrice({ entry: e, ref: 1000, cfg: c, now: now - 1 }), null); assert.equal(nextPrice({ entry: { low: 1400, at: 0 }, ref: 1, cfg: c, now }), null);
  assert.equal(nextPrice({ entry: { low: 1420, at: 0 }, ref: 1000, cfg: c, now }), 1400, 'the last step stops at the floor');
  assert.equal(nextPrice({ entry: { low: 20, at: 0 }, ref: 1, cfg: cfg({ floor: 5, ceiling: 30 }), now }), null, 'a step too small to lower the price signs nothing');
  const n = { txid: '1', vout: 0, amount: 100n * TAC }, dear = { id: 'x', txid: '2', vout: 0, amount: 600n * TAC, sats: saleSats(600n * TAC, 1800), expiry: 9e9 }, bait = { ...dear, txid: '3', amount: 2n * TAC, sats: 600 };
  assert.equal(planOffers({ st: newState(), notes: [n], asks: [dear, bait], cfg: c, now: 1 })[0].unit, 1800);
});
test('a floor raised later: a note offered lower is not put up again', () => {
  const n = { txid: '1', vout: 0, amount: 100n * TAC }, st = newState(); st.notes[keyOf(n)] = { ...n, amount: String(n.amount), low: 1200, at: 0 };
  assert.deepEqual(planOffers({ st, notes: [n], asks: [], cfg: cfg(), now: 1e6 }), []);
});
test('a spend that is not the listing is not counted as a sale', () => {
  const e = { txid: 'a', vout: 0, amount: String(100n * TAC), low: 1500 }, tx = (vin, sats, script = ME) => ({ vin, vout: [{ script: ME, sats: 1e6 }, { script, sats }] }), me = { txid: 'a', vout: 0 }, x = { txid: 'b', vout: 0 };
  assert.equal(saleOf(e, tx([x, me], 150000), ME), 150000); assert.equal(saleOf(e, tx([x, me], 149999), ME), null); assert.equal(saleOf(e, tx([me, x], 150000), ME), null); assert.equal(saleOf(e, tx([x, me], 150000, 'ff'), ME), null);
});
test('a purchase that failed frees its price, keeps its fee, and is charged if it lands late', async () => {
  const w = world({ stuck: hundred(8), asks: [lot()] }), c = cfg(); let lost = null, tries = 0; const take = w.io.take;
  w.io.take = async (a) => { lost = a; tries++; throw new Error('node timed out'); };
  const r1 = await run(w, c, 120); assert.ok(r1.st.late.length === 1 && !r1.st.buy); assert.equal(tries, 2, 'two tries, then left alone'); const before = heldSats(r1.st); assert.equal(before, r1.st.proceeds - 2 * c.feeReserveSats);
  await take(lost); const r2 = await run(w, c, 20); assert.equal(heldSats(r2.st), before - lost.sats); assert.equal(w.lent, LOT); assert.equal(r2.st.late.length, 0);
});
test('a purchase refused before anything was sent costs nothing', async () => {
  const w = world({ stuck: hundred(8), asks: [lot()] }), c = cfg(), take = w.io.take; let no = 5;
  w.io.take = async (a) => { if (no-- > 0) throw Object.assign(new Error('no free sats'), { unsent: true }); return take(a); };
  const { st, alerts } = await run(w, c, 120); assert.equal(w.lent, LOT); assert.equal(heldSats(st), st.proceeds - saleSats(LOT, 1799) - c.feeReserveSats); assert.ok(alerts.some((a) => /not begun/.test(a.msg)));
});
test('a lot already spent, or one that is always refused, does not stand in front of the next', async () => {
  const w = world({ stuck: hundred(10), asks: [lot()] }), gone = w.ask({ ...lot(), sats: lot().sats - 20000 }), bad = w.ask({ ...lot(), sats: lot().sats - 10000 }), take = w.io.take;
  w.spends.set(keyOf(gone), { txid: 'ee', confirmed: true, vin: [], vout: [] });
  w.io.take = async (a) => { assert.notEqual(a.id, gone.id); if (a.id === bad.id) throw Object.assign(new Error('refused'), { unsent: true }); return take(a); };
  const { st } = await run(w, cfg(), 120); assert.equal(w.lent, LOT); assert.equal(heldSats(st), st.proceeds - lot().sats - cfg().feeReserveSats);
});
test('dry: reads and says, signs nothing', async () => {
  const w = world({ stuck: hundred(3), asks: [lot()] }); const logs = []; const l = makeStuckLoop({ cfg: cfg({ mode: 'dry' }), io: w.io, script: ME, load: w.load, save: w.save, now: () => w.t, log: (x) => logs.push(x) });
  for (let i = 0; i < 5; i++) await l.step(); assert.equal(w.signed.length + w.takes.length + w.homes.size, 0); assert.match(logs[0].msg, /dry/); assert.ok(logs.some((x) => x.did.some((d) => d.unit === 1799)));
});
test('a trace that will not answer, or a chain that cannot be read, sells and buys nothing', async () => {
  const w = world({ stuck: hundred(3), asks: [lot()] }); w.io.own = w.io.trace = async () => null; await run(w, cfg(), 10); assert.equal(w.signed.length, 0);
  const v = world({ stuck: hundred(3), asks: [lot()] }); v.io.own = v.io.trace = async () => { throw new Error('429'); }; const r = await run(v, cfg(), 10); assert.equal(v.signed.length, 0); assert.equal(r.alerts.length, 2);
});
test('a held note that may not be stuck is kept and said once, and sold only when the config says so', async () => {
  const w = world({ stuck: [...hundred(2, 'untracked'), ...hundred(1, 'pool')] }), a = await run(w, cfg(), 40);
  assert.equal(w.signed.length > 0 && w.signed.every((s) => w.cls.get(s.k).cls === 'pool'), true); assert.equal(w.held.size, 2);
  assert.equal(a.alerts.filter((x) => /kept, not sold/.test(x.msg)).length, 2, 'once a note, not once a look');
  const b = await run(w, cfg({ sellUntracked: true }), 60); assert.equal(w.held.size, 0, 'switched on later, it sells what it kept'); assert.ok(!b.alerts.some((x) => /kept, not sold/.test(x.msg)));
  assert.throws(() => cfg({ sellUntracked: 'yes' }), /true or false/);
});
