// The stuck TAC seller (tools/fastbridge-lp-stuck-sell-rules.mjs, tools/fastbridge-lp-stuck-sell.mjs): its settings, its prices, its caps, how it reads a take, what
// it buys, and the loop with the chain and the book stood in for. The rule every case comes back to: no price under the floor is ever signed, and a note's
// price only goes down.
//   node tests/fastbridge-lp-stuck-sell.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  stuckSellConfig, saleSats, perTacOf, atMost, refAsk, planSells, markOffered, settleOf, applySettle, planBuys, buyAccepts, markBuying, classifyTrace,
  newState, rollDay, budgetOf, exposureOf, makeStuckSeller, spentNothing, resolveBuy, tacUnits, UNIT, DUST,
} from '../tools/fastbridge-lp-stuck-sell-rules.mjs';
import { readConfigFile, addToInventory, parseArgs } from '../tools/fastbridge-lp-stuck-sell.mjs';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const OUR = '02' + 'aa'.repeat(32), OTHER = '03' + 'bb'.repeat(32), PAYOUT = '0014' + '11'.repeat(20);
const T0 = 1_800_000_000;                                       // a fixed "now"
const tx = (n) => n.toString(16).padStart(64, '0');
const note = (i, tac, cls = 'shielded-pool exit') => ({ txid: tx(i), vout: 0, amount: tacUnits(tac), cls });
let sid = 0;
const sale = ({ seller = OTHER, tac, perTac, sats, i = 900 + sid, expiry = T0 + 86400, expired = false } = {}) => {
  const amount = tacUnits(tac);
  const price = sats ?? saleSats(amount, perTac);
  return { sale_id: (++sid).toString(16).padStart(32, '0'), seller_pubkey: seller, asset_outpoint: { txid: tx(i), vout: 0, value: 546 }, asset_opening: { amount: String(amount), blinding: 'cd'.repeat(32) }, min_price_sats: price, expiry, expired, seller_payout_script: PAYOUT };
};
const CFG = (o = {}) => stuckSellConfig({ floorSatsPerTac: 1000, startSatsPerTac: 1500, stepBps: 500, stepSecs: 3600, maxListedTac: '5000', maxOfferedPerDayTac: '3000', ...o });

// ---------------------------------------------------------------- settings

test('settings: looking needs nothing; signing needs a floor; buying needs a ceiling', () => {
  const c = stuckSellConfig({});
  assert.equal(c.canSell, false); assert.equal(c.canBuy, false);
  assert.equal(CFG().canSell, true);
  assert.equal(CFG().startSatsPerTac, 1500);
  assert.equal(stuckSellConfig({ floorSatsPerTac: 1000 }).startSatsPerTac, 1250, 'the default first price is the floor and 25%');
  assert.throws(() => stuckSellConfig({ floorSatsPerTac: 1000, buy: { enabled: true } }), /ceilingSatsPerTac/);
  assert.equal(stuckSellConfig({ floorSatsPerTac: 1000, buy: { enabled: true, ceilingSatsPerTac: 1200 } }).canBuy, true);
});

test('settings: anything set and not valid stops it, and it never sells notes the bridge can carry', () => {
  for (const [raw, re] of [
    [{ floorSatsPerTac: 0 }, /floorSatsPerTac/], [{ floorSatsPerTac: '1000x' }, /floorSatsPerTac/], [{ floorSatsPerTac: 1.5 }, /floorSatsPerTac/],
    [{ floorSatsPerTac: 1000, startSatsPerTac: 900 }, /under the floor/], [{ classes: ['bridgeable'] }, /never sold/], [{ classes: ['nonsense'] }, /not a class/],
    [{ classes: [] }, /at least one/], [{ stepBps: 0 }, /stepBps/], [{ stepSecs: 10 }, /stepSecs/], [{ maxListedTac: '-1' }, /maxListedTac/], [{ minNoteTac: '1.123456789' }, /minNoteTac/],
    [{ buy: { maxHops: 255 } }, /maxHops/], [{ undercutBps: 5000 }, /undercutBps/],
  ]) assert.throws(() => stuckSellConfig(raw), re, JSON.stringify(raw));
});

test('settings file: a `stuckSell` block or the block alone; the arguments: --send needs tick and a config', () => {
  const d = mkdtempSync(join(tmpdir(), 'stuck-sell-'));
  writeFileSync(join(d, 'a.json'), JSON.stringify({ quote: {}, stuckSell: { floorSatsPerTac: 777 } }));
  writeFileSync(join(d, 'b.json'), JSON.stringify({ floorSatsPerTac: 888 }));
  assert.equal(readConfigFile(join(d, 'a.json')).floorSatsPerTac, 777);
  assert.equal(readConfigFile(join(d, 'b.json')).floorSatsPerTac, 888);
  assert.equal(readConfigFile(null).canSell, false);
  assert.equal(parseArgs([]).mode, 'plan');
  assert.throws(() => parseArgs(['tick', '--send']), /--config/);
  assert.throws(() => parseArgs(['plan', '--send', '--config', 'x']), /tick only/);
  assert.equal(parseArgs(['tick', '--send', '--config', 'x']).send, true);
  assert.throws(() => parseArgs(['tick', '--every', '1']), /--every/);
  // the network: mainnet and TAC unless told otherwise; signet takes a test asset of one's own; mainnet sells TAC only
  assert.equal(parseArgs([]).network, 'mainnet');
  assert.equal(parseArgs([]).asset, 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b');
  assert.deepEqual((({ network, asset }) => ({ network, asset }))(parseArgs(['plan', '--network', 'signet', '--asset', 'AB'.repeat(32)])), { network: 'signet', asset: 'ab'.repeat(32) });
  assert.throws(() => parseArgs(['plan', '--network', 'testnet']), /mainnet or signet/);
  assert.throws(() => parseArgs(['plan', '--network', 'signet', '--asset', 'xyz']), /64 hex/);
  assert.throws(() => parseArgs(['plan', '--asset', 'ab'.repeat(32)]), /TAC only/);
});

// ---------------------------------------------------------------- prices

test('a price in sats is rounded up for the seller and never under dust; an ask is compared exactly', () => {
  assert.equal(saleSats(tacUnits('100'), 1000), 100_000);
  assert.equal(saleSats(tacUnits('0.00000001') + tacUnits('1'), 1000), 1001, 'a part of a sat is rounded up');
  assert.equal(saleSats(tacUnits('0.1'), 1000), DUST, 'never under dust');
  const s = sale({ tac: '3', sats: 3001 });
  assert.equal(perTacOf(s), 1000, 'shown rounded down');
  assert.equal(atMost(s, 1000), false, '3001 sats for 3 TAC is over 1000 a TAC, however it rounds');
  assert.equal(atMost(s, 1001), true);
});

test('the market price: the lowest other ask big enough to count, live, well formed', () => {
  const sales = [
    sale({ tac: '1', perTac: 500 }),                             // too small to count
    sale({ seller: OUR, tac: '100', perTac: 600 }),              // our own
    sale({ tac: '100', perTac: 700, expired: true }),            // off the book
    sale({ tac: '100', perTac: 650, expiry: T0 - 1 }),           // lapsed
    { ...sale({ tac: '100', perTac: 100 }), min_price_sats: 'x' }, // malformed
    sale({ tac: '50', perTac: 1600 }), sale({ tac: '500', perTac: 1615 }),
  ];
  assert.equal(refAsk(sales, { ourPub: OUR, minRefUnits: tacUnits('10'), now: T0 }), 1600);
  assert.equal(refAsk([], { ourPub: OUR, minRefUnits: 0n, now: T0 }), null);
});

// ---------------------------------------------------------------- listing

test('a first listing follows the market, never under the floor, and starts at its first price on an empty book', () => {
  const st = newState();
  let p = planSells({ notes: [note(1, '100')], state: st, sales: [sale({ tac: '100', perTac: 1600 })], ourPub: OUR, cfg: CFG(), now: T0 });
  assert.equal(p.actions[0].kind, 'list'); assert.equal(p.actions[0].satsPerTac, 1600); assert.equal(p.actions[0].priceSats, 160_000);
  p = planSells({ notes: [note(1, '100')], state: newState(), sales: [sale({ tac: '100', perTac: 400 })], ourPub: OUR, cfg: CFG(), now: T0 });
  assert.equal(p.actions[0].satsPerTac, 1000, 'a market under the floor is met at the floor');
  p = planSells({ notes: [note(1, '100')], state: newState(), sales: [], ourPub: OUR, cfg: CFG(), now: T0 });
  assert.equal(p.actions[0].satsPerTac, 1500);
  p = planSells({ notes: [note(1, '100')], state: newState(), sales: [sale({ tac: '100', perTac: 1600 })], ourPub: OUR, cfg: CFG({ undercutBps: 100 }), now: T0 });
  assert.equal(p.actions[0].satsPerTac, 1584, 'one percent under');
});

test('with no floor nothing is planned at all', () => {
  const p = planSells({ notes: [note(1, '100')], state: newState(), sales: [], ourPub: OUR, cfg: stuckSellConfig({}), now: T0 });
  assert.equal(p.actions.length, 0); assert.match(p.skipped[0].why, /no floor/);
});

test('which notes: only the classes asked for, not too small, not in use, not listed by something else', () => {
  const cfg = CFG({ minNoteTac: '5' });
  const notes = [note(1, '100'), note(2, '100', 'too long'), note(3, '100', 'pool/farm trade'), note(4, '1'), { ...note(5, '100'), busy: 'an atomic intent' }, note(6, '100')];
  const p = planSells({ notes, state: newState(), sales: [sale({ seller: OUR, tac: '100', perTac: 2000, i: 6 })], ourPub: OUR, cfg, now: T0 });
  assert.deepEqual(p.actions.map((a) => a.note.txid).sort(), [tx(1), tx(2)]);
  const why = Object.fromEntries(p.skipped.map((s) => [s.note.txid, s.why]));
  assert.match(why[tx(3)], /class/); assert.match(why[tx(4)], /under 5/); assert.match(why[tx(5)], /in use/); assert.match(why[tx(6)], /not by this tool/);
});

test('lowering: not before its time, one step at most, not while it is the best ask, never under the floor, never up', () => {
  const cfg = CFG(), st = newState(), n = note(1, '100');
  markOffered(st, { kind: 'list', note: n, satsPerTac: 1500 }, T0);
  const look = (t, sales = []) => planSells({ notes: [n], state: st, sales: [...sales, sale({ seller: OUR, tac: '100', perTac: st.notes[`${n.txid}:0`].signedLow, i: 1, expiry: T0 + 365 * 86400 })], ourPub: OUR, cfg, now: t }).actions;
  assert.deepEqual(look(T0 + 100), [], 'too soon');
  assert.deepEqual(look(T0 + 3600, [sale({ tac: '100', perTac: 2000 })]), [], 'it is the best ask');
  let a = look(T0 + 3600);
  assert.equal(a[0].kind, 'lower'); assert.equal(a[0].satsPerTac, 1425, 'five percent down, on an empty book');
  a = look(T0 + 3600, [sale({ tac: '100', perTac: 1450 })]);
  assert.equal(a[0].satsPerTac, 1450, 'it follows the market down when that is less than a step');
  a = look(T0 + 3600, [sale({ tac: '100', perTac: 100 })]);
  assert.equal(a[0].satsPerTac, 1425, 'a market far under it is followed one step at a time');
  // walk it down to the floor
  let t = T0, prices = [1500];
  for (let i = 0; i < 40; i++) {
    t += 3600;
    const [x] = look(t);
    if (!x) break;
    markOffered(st, x, t); prices.push(x.satsPerTac);
  }
  assert.equal(prices.at(-1), 1000, 'it reaches the floor');
  assert.ok(prices.every((p, i) => i === 0 || p < prices[i - 1]), 'only ever down');
  assert.deepEqual(look(t + 86400), [], 'and stays there');
});

test('a listing the book let lapse goes back up at the same price, and is not counted as a new offer', () => {
  const st = newState(), n = note(1, '100');
  markOffered(st, { kind: 'list', note: n, satsPerTac: 1500 }, T0);
  const a = planSells({ notes: [n], state: st, sales: [sale({ tac: '100', perTac: 2000 })], ourPub: OUR, cfg: CFG(), now: T0 + 60 }).actions;
  assert.equal(a.length, 1); assert.equal(a[0].kind, 'republish'); assert.equal(a[0].satsPerTac, 1500);
  const before = st.day.offeredUnits; markOffered(st, a[0], T0 + 60);
  assert.equal(st.day.offeredUnits, before); assert.equal(st.notes[`${n.txid}:0`].signedAt, T0, 'its clock is not reset');
});

test('a floor raised over a price already offered: the lapsed listing is not put back, and the look goes on', async () => {
  const st = newState(), n = note(1, '100');
  markOffered(st, { kind: 'list', note: n, satsPerTac: 1000 }, T0);
  const p = planSells({ notes: [n, note(2, '100')], state: st, sales: [], ourPub: OUR, cfg: CFG({ floorSatsPerTac: 1200, startSatsPerTac: 1500 }), now: T0 + 60 });
  assert.deepEqual(p.actions.map((a) => [a.kind, a.note.txid, a.satsPerTac]), [['list', tx(2), 1500]]);
  assert.match(p.skipped[0].why, /floor was raised/);
  const w = world({ held: [n] }); await w.save(st);
  const s = makeStuckSeller({ cfg: CFG({ floorSatsPerTac: 1200 }), io: w.io, ourPub: OUR, payoutScriptHex: PAYOUT, load: w.load, save: w.save, now: () => T0 + 60 });
  const did = await s.tick({ send: true });
  assert.equal(did.signed.length, 0);
});

test('caps: the TAC on offer at once, and the TAC newly offered in a day', () => {
  const cfg = CFG({ maxListedTac: '250', maxOfferedPerDayTac: '1000' });
  const p = planSells({ notes: [note(1, '100'), note(2, '100'), note(3, '100')], state: newState(), sales: [], ourPub: OUR, cfg, now: T0 });
  assert.equal(p.actions.length, 2); assert.match(p.skipped[0].why, /on offer at once/);
  const st = newState(); rollDay(st, T0); st.day.offeredUnits = String(tacUnits('950'));
  const q = planSells({ notes: [note(1, '100'), note(2, '40')], state: st, sales: [], ourPub: OUR, cfg: CFG({ maxOfferedPerDayTac: '1000' }), now: T0 });
  assert.deepEqual(q.actions.map((a) => a.note.txid), [tx(2)], 'the big one waits for tomorrow, the small one fits');
  const r = planSells({ notes: [note(1, '100')], state: st, sales: [], ourPub: OUR, cfg: CFG({ maxOfferedPerDayTac: '1000' }), now: T0 + 86400 });
  assert.equal(r.actions.length, 1, 'a new UTC day');
});

test('no sequence of markets makes it sign under the floor, raise a price, or pass a cap (2,000 random runs)', () => {
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let run = 0; run < 2000; run++) {
    const floor = 200 + Math.floor(rnd() * 2000);
    const cfg = CFG({ floorSatsPerTac: floor, startSatsPerTac: floor + Math.floor(rnd() * 3000), stepBps: 1 + Math.floor(rnd() * 1999), undercutBps: Math.floor(rnd() * 2000), maxOfferedPerDayTac: '700', maxListedTac: '900' });
    const st = newState(), notes = Array.from({ length: 1 + Math.floor(rnd() * 8) }, (_, i) => note(i + 1, String(1 + Math.floor(rnd() * 300))));
    let t = T0; const last = new Map(), perDay = new Map();
    for (let step = 0; step < 30; step++) {
      t += Math.floor(rnd() * 3 * 3600);
      const book = Array.from({ length: Math.floor(rnd() * 4) }, () => sale({ tac: String(1 + Math.floor(rnd() * 200)), perTac: 1 + Math.floor(rnd() * 5000) }));
      for (const a of planSells({ notes, state: st, sales: book, ourPub: OUR, cfg, now: t }).actions) {
        assert.ok(a.satsPerTac >= floor && a.priceSats >= saleSats(a.note.amount, floor), 'under the floor');
        const k = a.note.txid;
        if (a.kind !== 'republish') { if (last.has(k)) assert.ok(a.satsPerTac < last.get(k), 'a price went up'); last.set(k, a.satsPerTac); }
        markOffered(st, a, t);
        if (a.kind !== 'republish') { const d = st.day.date; perDay.set(d, (perDay.get(d) || 0n) + BigInt(a.note.amount)); assert.ok(perDay.get(d) <= tacUnits('700'), 'over the day cap'); }
        assert.ok(exposureOf(st).units <= tacUnits('900'), 'over the cap on offer');
      }
    }
  }
});

// ---------------------------------------------------------------- reading a take

test('a take is read from its transaction: the note at input 1 and our script at output 1, for at least its price', () => {
  const entry = { txid: tx(1), vout: 0, amount: String(tacUnits('100')), signedLow: 1000 };
  const spend = (o = {}) => ({ txid: 'ee'.repeat(32), status: { confirmed: o.confirmed ?? true }, vin: [{ txid: tx(77), vout: 0 }, { txid: o.in ?? tx(1), vout: 0, witness: [o.sig ?? '30'.repeat(70) + '83', '02' + 'aa'.repeat(32)] }], vout: [{ value: 546, scriptpubkey: '0014' + '22'.repeat(20) }, { value: o.value ?? 100_000, scriptpubkey: o.spk ?? PAYOUT }] });
  assert.deepEqual(settleOf({ entry, outspend: { spent: false }, payoutScriptHex: PAYOUT }), { status: 'open' });
  assert.deepEqual(settleOf({ entry, outspend: { spent: true, txid: 'ee'.repeat(32) }, spendTx: spend(), payoutScriptHex: PAYOUT }), { status: 'sold', sats: 100_000, txid: 'ee'.repeat(32) });
  assert.equal(settleOf({ entry, outspend: { spent: true, txid: 'e' }, spendTx: spend({ spk: '0014' + '33'.repeat(20) }), payoutScriptHex: PAYOUT }).status, 'gone');
  assert.equal(settleOf({ entry, outspend: { spent: true, txid: 'e' }, spendTx: spend({ value: 99_999 }), payoutScriptHex: PAYOUT }).status, 'gone', 'paid under its price is never counted as a sale');
  assert.equal(settleOf({ entry, outspend: { spent: true, txid: 'e' }, spendTx: spend({ in: tx(2) }), payoutScriptHex: PAYOUT }).status, 'gone');
  assert.equal(settleOf({ entry, outspend: { spent: true, txid: 'e' }, spendTx: null, payoutScriptHex: PAYOUT }).status, 'unknown');
  assert.equal(settleOf({ entry, outspend: { spent: true, txid: 'e' }, spendTx: spend({ confirmed: false }), payoutScriptHex: PAYOUT }).status, 'open', 'a take in the mempool can be replaced: nothing is booked until it confirms');
  assert.equal(settleOf({ entry, outspend: { spent: true, txid: 'e' }, spendTx: spend({ sig: '30'.repeat(70) + '01' }), payoutScriptHex: PAYOUT }).status, 'gone', 'a SIGHASH_ALL spend of the key\'s own is not a take, whatever it pays');
  // a batch take (tacit.js _takePreauthSaleBatch): the i-th lot is input 1+i, paid at output 1+i
  const batch = { txid: 'ef'.repeat(32), status: { confirmed: true }, vin: [{ txid: tx(77), vout: 0 }, { txid: tx(8), vout: 1, witness: ['30'.repeat(70) + '83', '02' + 'aa'.repeat(32)] }, { txid: tx(9), vout: 0, witness: ['30'.repeat(70) + '83', '02' + 'aa'.repeat(32)] }, { txid: tx(1), vout: 0, witness: ['30'.repeat(70) + '83', '02' + 'aa'.repeat(32)] }, { txid: tx(78), vout: 2 }], vout: [{ value: 546, scriptpubkey: '0014' + '22'.repeat(20) }, { value: 50_000, scriptpubkey: '0014' + '44'.repeat(20) }, { value: 70_000, scriptpubkey: PAYOUT }, { value: 100_500, scriptpubkey: PAYOUT }, { value: 9_000, scriptpubkey: '0014' + '22'.repeat(20) }] };
  assert.deepEqual(settleOf({ entry, outspend: { spent: true, txid: batch.txid }, spendTx: batch, payoutScriptHex: PAYOUT }), { status: 'sold', sats: 100_500, txid: batch.txid }, 'the output paired with its input, not output 1 or another lot of ours');
  const swapped = { ...batch, vout: [batch.vout[0], batch.vout[1], batch.vout[3], { value: 70_000, scriptpubkey: PAYOUT }, batch.vout[4]] };
  assert.equal(settleOf({ entry, outspend: { spent: true, txid: batch.txid }, spendTx: swapped, payoutScriptHex: PAYOUT }).status, 'gone', 'a payment at another index is not this note\'s');
  const atZero = { ...batch, vin: [{ txid: tx(1), vout: 0, witness: ['30'.repeat(70) + '83', '02' + 'aa'.repeat(32)] }, ...batch.vin.slice(1, 3)], vout: [{ value: 200_000, scriptpubkey: PAYOUT }, ...batch.vout.slice(1)] };
  assert.equal(settleOf({ entry, outspend: { spent: true, txid: batch.txid }, spendTx: atZero, payoutScriptHex: PAYOUT }).status, 'gone', 'input 0 is a take\'s commit, never a listed note');
  const st = newState(); st.notes.x = { ...entry, status: 'listed' };
  applySettle(st, st.notes.x, { status: 'sold', sats: 100_000, txid: 'e' }, T0);
  assert.equal(st.proceedsSats, 100_000); assert.equal(budgetOf(st), 100_000); assert.equal(st.notes.x.status, 'sold');
});

// ---------------------------------------------------------------- buying

const BUYCFG = (o = {}) => CFG({ buy: { enabled: true, ceilingSatsPerTac: 1700, maxPerBuySats: 200_000, maxPerDaySats: 300_000, feeReserveSats: 10_000, minTac: '10', ...o } });
test('what it may buy: not its own, under the ceiling, within the budget and the caps, cheapest first', () => {
  const st = newState(); st.proceedsSats = 250_000;
  const sales = [
    sale({ tac: '100', perTac: 1650 }), sale({ tac: '100', perTac: 1600 }), sale({ seller: OUR, tac: '100', perTac: 1000 }), sale({ tac: '100', perTac: 1701 }),
    sale({ tac: '5', perTac: 1000 }), sale({ tac: '200', perTac: 1100 }), sale({ tac: '100', perTac: 1000, expiry: T0 + 100 }),
  ];
  const p = planBuys({ sales, ourPub: OUR, state: st, cfg: BUYCFG(), now: T0 });
  assert.deepEqual(p.asks.map(perTacOf), [1600, 1650]);
  const why = p.refused.map((r) => r.why).join(' | ');
  for (const re of [/ceiling/, /under 10/, /one buy/, /leaves the book/]) assert.match(why, re);
  st.spentSats = 100_000;
  assert.equal(planBuys({ sales, ourPub: OUR, state: st, cfg: BUYCFG(), now: T0 }).asks.length, 0, '150,000 left, less 10,000 for fees, does not cover 160,000');
  st.spentSats = 0; rollDay(st, T0); st.day.boughtSats = 200_000;
  assert.equal(planBuys({ sales, ourPub: OUR, state: st, cfg: BUYCFG(), now: T0 }).asks.length, 0, 'the day cap');
  assert.equal(planBuys({ sales, ourPub: OUR, state: newState(), cfg: CFG(), now: T0 }).asks.length, 0, 'off by default');
});

test('the trace decides: only a note the bridge can carry, with room for the transfer the purchase adds', () => {
  const cfg = BUYCFG({ maxHops: 200 });
  assert.equal(buyAccepts({ cls: 'bridgeable', hops: 199 }, cfg), true);
  assert.equal(buyAccepts({ cls: 'bridgeable', hops: 200 }, cfg), false);
  assert.equal(buyAccepts({ cls: 'bridgeable', hops: null }, cfg), false);
  assert.equal(buyAccepts({ cls: 'too long' }, cfg), false);
  assert.equal(buyAccepts(null, cfg), false);
  assert.deepEqual(classifyTrace(200, { ok: true, hops: 12 }), { cls: 'bridgeable', hops: 12 });
  assert.equal(classifyTrace(202, { pending: true }), null);
  assert.equal(classifyTrace(429, {}), null);
  assert.equal(classifyTrace(400, { error: 'unsupported opcode 0x6d at hop 3' }).cls, 'shielded-pool exit');
  assert.equal(classifyTrace(400, { error: "input classified as 'crossout_mint'" }).cls, 'arrived from Ethereum');
  assert.equal(classifyTrace(400, { error: "input classified as 'swap_out'" }).cls, 'pool/farm trade');
  assert.equal(classifyTrace(400, { error: 'history exceeds max depth 256' }).cls, 'too long');
});

test('a failed take: before its commit the sats go back; after it they stay spent and buying is held until resolved', () => {
  assert.equal(spentNothing(new Error('could not verify the seller\'s on-chain asset opening — no sats spent (x)')), true);
  assert.equal(spentNothing(new Error('preauth sale has expired')), true);
  assert.equal(spentNothing(new Error('insufficient sats for commit (need ~3000, have 0)')), true);
  assert.equal(spentNothing(new Error('another taker just spent this listing\'s asset UTXO — race lost between your commit and reveal. Your commit-locked sats are recoverable.')), false);
  assert.equal(spentNothing(new Error('insufficient sats for reveal (need 5, have 0). The commit tx broadcast — 900 sats locked at ab:0.')), false);
  assert.equal(spentNothing(new Error('socket hang up')), false, 'an unknown failure is taken as spent');
  const st = newState(); st.proceedsSats = 300_000;
  const s = sale({ tac: '100', perTac: 1600 });
  markBuying(st, s, { cls: 'bridgeable', hops: 4 }, T0, BUYCFG()); st.buys[s.sale_id].stage = 'failed';
  assert.equal(budgetOf(st), 130_000, 'the price and the take\'s fee reserve are both charged');
  assert.match(planBuys({ sales: [sale({ tac: '100', perTac: 1000 })], ourPub: OUR, state: st, cfg: BUYCFG(), now: T0 }).refused[0].why, /held/);
  assert.throws(() => resolveBuy(st, s.sale_id, 'bought', { tx: 'zz', now: T0 }), /reveal/);
  const rec = resolveBuy(st, s.sale_id, 'bought', { tx: 'ab'.repeat(32), now: T0 });
  assert.deepEqual(rec, { txid: 'ab'.repeat(32), vout: 0, amount: String(tacUnits('100')), cls: 'bridgeable', hops: 5, via: 'stuck-sell' });
  assert.throws(() => resolveBuy(st, s.sale_id, 'nothing', { now: T0 }), /not one to resolve/);
  const s2 = sale({ tac: '10', perTac: 1600 }); markBuying(st, s2, { cls: 'bridgeable', hops: 1 }, T0, BUYCFG());
  resolveBuy(st, s2.sale_id, 'nothing', { now: T0 });
  assert.equal(budgetOf(st), 130_000, 'nothing spent: its sats are back');
  assert.equal(st.day.boughtSats, 160_000, 'and the day\'s count too');
});

// ---------------------------------------------------------------- the loop

function world({ held, book = [], traces = {}, takeErr = null, publishErr = null, cancelErr = null } = {}) {
  let state = null;
  const calls = { publish: [], cancel: [], take: [], trace: [], added: [] };
  const spends = new Map();                                     // outpoint -> spending tx
  const io = {
    heldNotes: async () => held.filter((n) => !spends.has(`${n.txid}:${n.vout}`)),
    sales: async () => book,
    outspend: async (t, v) => (spends.has(`${t}:${v}`) ? { spent: true, txid: spends.get(`${t}:${v}`).txid } : { spent: false }),
    fetchTx: async (id) => [...spends.values()].find((x) => x.txid === id) || null,
    publish: async (x) => { if (publishErr) throw new Error(publishErr); calls.publish.push(x); const id = (900 + calls.publish.length).toString(16).padStart(32, '0'); book.push({ ...sale({ seller: OUR, tac: '1', perTac: 1 }), sale_id: id, asset_outpoint: { txid: x.note.txid, vout: x.note.vout }, asset_opening: { amount: String(x.note.amount), blinding: '' }, min_price_sats: x.priceSats, expiry: x.expiry }); return id; },
    cancel: async (id) => { if (cancelErr) throw new Error(cancelErr); calls.cancel.push(id); const i = book.findIndex((s) => s.sale_id === id); if (i >= 0) book.splice(i, 1); },
    trace: async (n) => { calls.trace.push(n); return traces[n.txid] ?? null; },
    take: async (s) => { calls.take.push(s.sale_id); if (takeErr) throw new Error(takeErr); return { reveal_txid: 'cc'.repeat(32) }; },
    addBridgeable: async (r) => { calls.added.push(r); },
  };
  const takeIt = (n, sats) => spends.set(`${n.txid}:${n.vout}`, { txid: 'dd'.repeat(31) + String(spends.size).padStart(2, '0'), status: { confirmed: true }, vin: [{ txid: tx(5000), vout: 0 }, { txid: n.txid, vout: n.vout, witness: ['30'.repeat(70) + '83', '02' + 'aa'.repeat(32)] }], vout: [{ value: 546, scriptpubkey: '0014' + '99'.repeat(20) }, { value: sats, scriptpubkey: PAYOUT }] });
  return { io, calls, takeIt, book, load: async () => (state ? JSON.parse(JSON.stringify(state)) : null), save: async (s) => { state = JSON.parse(JSON.stringify(s)); }, peek: () => state };
}

test('the loop, dry: it settles and plans, and signs, publishes and buys nothing', async () => {
  const w = world({ held: [note(1, '100')], book: [sale({ tac: '100', perTac: 1200 })] });
  const s = makeStuckSeller({ cfg: BUYCFG(), io: w.io, ourPub: OUR, payoutScriptHex: PAYOUT, load: w.load, save: w.save, now: () => T0 });
  const did = await s.tick({ send: false });
  assert.equal(did.plan.actions.length, 1);
  assert.deepEqual([w.calls.publish.length, w.calls.cancel.length, w.calls.take.length, w.calls.trace.length], [0, 0, 0, 0]);
  assert.deepEqual(w.peek().notes, {}, 'nothing on record as offered');
});

test('the loop: list, lower, settle a take, then buy a note the bridge can carry with what the sale brought, and hand it on', async () => {
  const n1 = note(1, '100'), n2 = note(2, '50', 'too long');
  const ask = sale({ tac: '60', perTac: 1650, i: 300 }), askLong = sale({ tac: '60', perTac: 1600, i: 301 });
  const w = world({ held: [n1, n2], book: [ask, askLong], traces: { [tx(300)]: { cls: 'bridgeable', hops: 30 }, [tx(301)]: { cls: 'too long' } } });
  let t = T0; const alerts = [];
  const s = makeStuckSeller({ cfg: BUYCFG({ maxPerBuySats: 200_000 }), io: w.io, ourPub: OUR, payoutScriptHex: PAYOUT, load: w.load, save: w.save, now: () => t, alert: (a) => alerts.push(a) });
  await s.tick({ send: true });
  assert.equal(w.calls.publish.length, 2, 'both stuck notes listed');
  assert.ok(w.calls.publish.every((p) => p.priceSats >= saleSats(p.note.amount, 1000)));
  assert.equal(w.calls.publish[0].priceSats, saleSats(n1.amount, 1600), 'at the market (the 1,600 ask)');
  assert.equal(w.calls.take.length, 0, 'no budget yet: nothing bought');
  // an hour on, someone asks 1,000: each listing is taken off the book first, then lowered one 5% step (not down to 1,000)
  w.book.splice(0, 2, sale({ tac: '100', perTac: 1000, i: 400 }));
  t += 3600;
  await s.tick({ send: true });
  assert.equal(w.calls.cancel.length, 2); assert.equal(w.calls.publish.length, 4);
  assert.equal(w.calls.publish[2].priceSats, saleSats(n1.amount, 1520));
  // n1 is taken at its price; the cheap ask is gone and the two others are back
  w.takeIt(n1, saleSats(n1.amount, 1520));
  w.book.splice(0, 1, ask, askLong);
  t += 60;
  const did = await s.tick({ send: true });
  assert.equal(did.settled[0].status, 'sold'); assert.equal(w.peek().proceedsSats, 152_000);
  assert.equal(w.calls.trace.length, 2, 'the cheaper ask was traced first');
  assert.equal(did.bought.sale, ask.sale_id, 'the too-long note was passed over for the one the bridge can carry');
  assert.deepEqual(w.calls.added[0], { txid: 'cc'.repeat(32), vout: 0, amount: String(tacUnits('60')), cls: 'bridgeable', hops: 31, via: 'stuck-sell' });
  assert.equal(budgetOf(w.peek()), 152_000 - 99_000 - 10_000, 'the price and the fee reserve');
  assert.ok(alerts.some((a) => /was sold/.test(a.msg)) && alerts.some((a) => /bought TAC/.test(a.msg)));
});

test('the loop: a price is on record before it is signed, so a listing the book refused is tried again at that price', async () => {
  const n1 = note(1, '100');
  const w = world({ held: [n1], publishErr: 'HTTP 503' });
  const s = makeStuckSeller({ cfg: CFG(), io: w.io, ourPub: OUR, payoutScriptHex: PAYOUT, load: w.load, save: w.save, now: () => T0 });
  await s.tick({ send: true });
  assert.equal(w.peek().notes[`${n1.txid}:0`].signedLow, 1500);
  const w2 = world({ held: [n1] }); await w2.save(w.peek());
  const s2 = makeStuckSeller({ cfg: CFG(), io: w2.io, ourPub: OUR, payoutScriptHex: PAYOUT, load: w2.load, save: w2.save, now: () => T0 + 60 });
  const did = await s2.tick({ send: true });
  assert.equal(did.signed[0].kind, 'republish'); assert.equal(did.signed[0].satsPerTac, 1500);
});

test('the loop: a listing that cannot be taken off the book is not lowered', async () => {
  const n1 = note(1, '100');
  const w = world({ held: [n1] });
  let t = T0;
  const s = makeStuckSeller({ cfg: CFG(), io: w.io, ourPub: OUR, payoutScriptHex: PAYOUT, load: w.load, save: w.save, now: () => t });
  await s.tick({ send: true });
  t += 7200; w.io.cancel = async () => { throw new Error('HTTP 500'); };
  const did = await s.tick({ send: true });
  assert.equal(did.signed.length, 0); assert.equal(w.peek().notes[`${n1.txid}:0`].signedLow, 1500);
});

test('the loop: a take that fails before its commit gives the sats back; one after holds buying', async () => {
  for (const [err, stage, budget] of [['preauth sale has expired', 'refused', 200_000], ['commit tx broadcast — locked at x', 'failed', 30_000]]) {
    const w = world({ held: [], book: [sale({ tac: '100', perTac: 1600, i: 300 })], traces: { [tx(300)]: { cls: 'bridgeable', hops: 2 } }, takeErr: err });
    await w.save({ ...newState(), proceedsSats: 200_000 });
    const alerts = [];
    const s = makeStuckSeller({ cfg: BUYCFG(), io: w.io, ourPub: OUR, payoutScriptHex: PAYOUT, load: w.load, save: w.save, now: () => T0, alert: (a) => alerts.push(a) });
    await s.tick({ send: true });
    const b = Object.values(w.peek().buys)[0];
    assert.equal(b.stage, stage, err); assert.equal(budgetOf(w.peek()), budget, err);
    if (stage === 'failed') {
      assert.ok(alerts.some((a) => a.level === 'error'));
      await s.tick({ send: true });
      assert.equal(w.calls.take.length, 1, 'no second buy while one is not resolved');
    }
  }
});

test('the loop: a note spent by something that is not a take is alerted and never counted as a sale', async () => {
  const n1 = note(1, '100');
  const w = world({ held: [n1] });
  const alerts = [];
  const s = makeStuckSeller({ cfg: CFG(), io: w.io, ourPub: OUR, payoutScriptHex: PAYOUT, load: w.load, save: w.save, now: () => T0, alert: (a) => alerts.push(a) });
  await s.tick({ send: true });
  w.takeIt(n1, 5); // pays 5 sats: not a take at its price
  await s.tick({ send: true });
  assert.equal(w.peek().notes[`${n1.txid}:0`].status, 'gone'); assert.equal(w.peek().proceedsSats, 0);
  assert.ok(alerts.some((a) => a.level === 'warn'));
});

test('the inventory: a bought note is added once, as one the bridge can carry', () => {
  const d = mkdtempSync(join(tmpdir(), 'stuck-sell-inv-')), f = join(d, 'inv.json');
  writeFileSync(f, JSON.stringify([{ txid: tx(1), vout: 0, amount: '100', cls: 'too long' }]));
  assert.equal(addToInventory(f, { txid: tx(2), vout: 0, amount: '5', cls: 'bridgeable' }), true);
  assert.equal(addToInventory(f, { txid: tx(2), vout: 0, amount: '5', cls: 'bridgeable' }), false);
  const inv = JSON.parse(readFileSync(f, 'utf8'));
  assert.equal(inv.length, 2); assert.equal(inv.filter((r) => r.cls === 'bridgeable').length, 1);
});

test('the model of N bridges: without the tool the stuck share is lost to lending; sold at the market almost all comes back', async () => {
  const { model, DEFAULTS } = await import('../tools/fastbridge-lp-stuck-sell-model.mjs');
  const base = model({ ...DEFAULTS, n: 100 });
  assert.ok(Math.abs(base.lendable - (10_000 - 10_000 + 10_030 * (1 - 0.0506))) < 1e-6);
  assert.ok(Math.abs(base.heldStuck - 10_030 * 0.0506) < 1e-6);
  const sold = model({ ...DEFAULTS, n: 100, sellAt: DEFAULTS.market });
  assert.equal(sold.heldStuck, 0);
  assert.ok(sold.recovered > 0.98 * base.heldStuck && sold.recovered < base.heldStuck, 'the spread and the takes cost under 2%');
  const floor = model({ ...DEFAULTS, n: 100, sellAt: 1000 });
  assert.ok(floor.recovered < sold.recovered && floor.recovered > 0);
  assert.ok(Math.abs(floor.recovered + floor.lostToHaircut - base.heldStuck) < 1e-6, 'what is sold is either bought back or lost to the haircut');
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log(`  ok - ${name}`); }
  catch (e) { failed++; console.log(`  FAIL - ${name}\n    ${String(e && e.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}
console.log(`\n${tests.length - failed}/${tests.length} stuck-sell checks passed`);
if (failed) process.exit(1);
