// What the stuck TAC loop decides to do in one look, and what it sends: the planner, prices and recovery, the book it reads, dry and off modes,
// direct sells and buys and how a bought note is judged. Fakes only: no network, no keys, nothing sent.   node --test tests/fastbridge-lp-stuck-planning.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { makeStuckLoop, planTick, recoveryFor, stuckLoopConfig } from '../fastbridge-lp/lib/stuck-loop.mjs';
import { fetchStuckBook } from '../fastbridge-lp/lib/stuck-live.mjs';
import { buildBook } from '../dapp/btc-book.js';
import { T, NOW, DAY_OF_NOW, stuckCfg, cfg, memory, emptyBook, bid, ask, book, askBook, bidBook, note, cleanNote, keyOf, live, reads, chain, spkHex } from './_stuck-fixtures.mjs';

const dry = stuckCfg({ mode: 'dry', minRecoverBps: 8000 });
const ODD = 3712345678n; // 37.12345678 TAC

test('the planner bridges clean notes, never sells under the floor or without buyback liquidity, cancels stale listings and keeps its caps', () => {
  assert.equal(planTick({ cfg: dry, notes: [cleanNote()], book: book() }).action, 'bridge-home');
  assert.equal(planTick({ cfg: dry, notes: [note('a', undefined, { cls: 'unknown' })], book: book() }).action, 'nothing');
  assert.notEqual(planTick({ cfg: dry, notes: [note('a')], book: book([bid(99)]) }).action, 'sell', 'bid below floor is not taken');
  assert.equal(planTick({ cfg: dry, notes: [note('a')], book: book([bid(100)], []) }).action, 'hold', 'no buyback liquidity fails recovery');
  assert.equal(planTick({ cfg: dry, notes: [note('a')], book: book(), state: { open: [{ id: 'x', at: 0 }] }, now: 99999 }).action, 'cancel');
  assert.equal(planTick({ cfg: dry, notes: [note('a')], book: book(), state: { open: [{ id: 'x', at: 99999 }] }, now: 100000 }).action, 'cap');
  assert.equal(planTick({ cfg: dry, notes: [note('a')], book: book(), state: { day: 1, daySold: String(200n * T) }, now: 86401 }).action, 'cap');
  assert.equal(planTick({ cfg: dry, notes: [note('a'), note('b')], book: book(), busy: new Set([`${'a'.repeat(64)}:0`]) }).note.txid, 'b'.repeat(64), 'pair mode skips only busy notes');
});

test('a captured thin book does not pretend a 100 TAC note cleared', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/btc-book-tac-2026-09-29.json', import.meta.url), 'utf8'));
  const captured = buildBook({ ...fixture, nowSec: fixture.captured_at });
  const thin = stuckCfg({ mode: 'dry', floorUnit: 180, maxBuyUnit: 250, minRecoverBps: 8000, maxPerTickTac: 1000, maxPerDayTac: 5000 });
  assert.notEqual(planTick({ cfg: thin, notes: [note('c')], book: captured }).action, 'sell');
});

test('a listing is never priced under the floor by rounding its sats down', () => {
  const plan = planTick({ cfg, notes: [note('a', ODD)], book: askBook, now: NOW });
  assert.equal(plan.action, 'list');
  assert.ok((plan.sats * 1e8) / Number(ODD) >= cfg.floorUnit, `listed ${plan.sats} sats for ${ODD} base is under the floor of ${cfg.floorUnit}`);
});

test('a note is offered once: not while it is listed, being cancelled, waiting for a payment, quarantined or bought and not yet judged', () => {
  const c = stuckCfg({ maxOpen: 3 }), n = note('a'), k = keyOf(n), base = { day: DAY_OF_NOW, daySold: '0' };
  const offered = (state) => { const p = planTick({ cfg: c, notes: [n], book: askBook, state: { ...base, ...state }, now: NOW }); return !!(p.note && p.note.txid === n.txid); };
  assert.equal(offered({}), true, 'the control: a free stuck note is offered');
  assert.equal(offered({ open: [{ id: 's', note: k, txid: n.txid, vout: 0, amount: String(100n * T), at: NOW }] }), false, 'listed');
  assert.equal(offered({ closing: [{ id: 's', note: k, cancelAt: NOW }] }), false, 'being cancelled');
  assert.equal(offered({ lateSales: [{ note: k }] }), false, 'a sale past its timeout');
  assert.equal(offered({ quarantined: [k] }), false, 'quarantined');
  assert.equal(offered({ bought: [k] }), false, 'bought, no verdict yet');
});

test('recovery is estimated on asks the loop can take: a cheap manual ask counts for nothing', () => {
  const b = buildBook({ assetId: 'aa', decimals: 8, nowSec: NOW, listings: [
    { kind: 'intent', intent_id: 'manual', asset_id: 'aa', expiry: NOW + 9999, created_at: NOW, maker_pubkey: 'other', amount: String(100n * T), price_sats: 9000 },
  ], bids: [] });
  const r = recoveryFor({ amount: 100n * T, sellSats: 10000, sellFees: 0, book: b, cfg: stuckCfg({ minRecoverBps: 8000 }) });
  assert.equal(r.ok, false); assert.equal(r.recovered, 0n);
});

test('the book is read from the service, and my own listing is recognised whatever the spelling of the key', async () => {
  const mine = '02' + 'ab'.repeat(32);
  for (const seller of ['other', mine, mine.slice(2), mine.toUpperCase(), mine.slice(2).toUpperCase()]) {
    const replies = { 'preauth-sales': { sales: [{ kind: 'preauth', sale_id: 's', asset_id: 'aa', expiry: 999999, min_price_sats: 1000, asset_opening: { amount: '100000000' }, seller_pubkey: seller }] }, 'bid-intents': { bids: [] }, market: { listings: [] } };
    const got = await fetchStuckBook({ base: 'https://book.test', assetId: 'aa', network: 'mainnet', myPubHex: mine, nowSec: 1,
      fetchImpl: async (u) => ({ ok: true, json: async () => replies[Object.keys(replies).find((k) => u.includes(k))] }) });
    assert.equal(got.asks.length, 1); assert.equal(got.bestAsk, 1000);
    assert.equal(got.asks[0].mine, seller !== 'other', `seller ${seller.slice(0, 8)}…`);
  }
});

test('dry mode plans every action and sends none; off reads nothing', async () => {
  const scenarios = [
    ['sell', {}, {}],
    ['list', {}, { book: async () => book([], [ask()]) }],
    ['cancel', { open: [{ id: 'old', at: 0 }] }, { now: () => dry.listingTtlSecs + 1 }],
    ['buy', { proceedsSats: 10000 }, {}],
    ['bridge-home', {}, { notes: async () => [cleanNote()] }],
  ];
  for (const [action, initial, overrides] of scenarios) {
    const m = memory(initial), calls = [], alerts = [];
    const sends = Object.fromEntries(['sell', 'list', 'cancel', 'buy', 'bridgeHome'].map((name) => [name, async () => calls.push(name)]));
    const r = await makeStuckLoop({ cfg: dry, ...m, ...reads({ notes: async () => [note('a')], book: async () => book() }), ...overrides, ...sends, alert: (x) => alerts.push(x) }).step();
    assert.equal(r.did, 'dry'); assert.equal(r.plan.action, action); assert.deepEqual(calls, [], `dry ${action} sends nothing`);
    assert.deepEqual(alerts.map((x) => x.msg), [`stuck loop (dry): would ${action}`]);
  }
  let touched = 0;
  const off = makeStuckLoop({ cfg: { ...dry, mode: 'off' }, load: async () => { touched++; }, save: async () => { touched++; }, notes: async () => { touched++; return []; }, verdicts: async () => ({}), book: async () => emptyBook, sell: async () => { touched++; } });
  assert.equal((await off.step()).did, 'off'); assert.equal(touched, 0, 'off does not read state or call adapters');
});

test('an action with no send adapter halts instead of guessing', async () => {
  const scenarios = [
    ['sell', {}, {}],
    ['list', {}, { book: async () => book([], [ask()]) }],
    ['cancel', { open: [{ id: 'old', at: 0 }] }, { now: () => cfg.listingTtlSecs + 1 }],
    ['buy', { proceedsSats: 10000 }, {}],
    ['bridge-home', {}, { notes: async () => [cleanNote()] }],
  ];
  for (const [action, initial, overrides] of scenarios) {
    const m = memory(initial);
    const r = await makeStuckLoop({ cfg: stuckCfg({ minRecoverBps: 8000 }), ...m, ...reads({ notes: async () => [note('a')], book: async () => book() }), ...overrides }).step();
    assert.equal(r.did, 'halted'); assert.equal(r.why, `no ${action} sign/broadcast adapter`);
  }
});

test('a direct sell adds to the budget it finds, and an under-floor fill halts', async () => {
  const m = memory({ day: 1, daySold: '0', proceedsSats: 300 });
  const r = await makeStuckLoop({ cfg, ...m, now: () => NOW, ...reads({ notes: async () => [note('c')], book: async () => bidBook }), sell: async () => ({ sats: 10000, fillUnit: 100 }) }).step();
  assert.equal(r.did, 'sell'); assert.equal(m.read().proceedsSats, 10300);
  const low = memory();
  assert.equal((await makeStuckLoop({ cfg, ...low, ...reads({ notes: async () => [note('a')], book: async () => bidBook }), sell: async () => ({ fillUnit: 99, sats: 10000 }) }).step()).did, 'halted');
  assert.match(low.read().halted, /below floor/);
});

test('unsupported manual asks do not halt a loop with usable instant liquidity', async () => {
  const b = buildBook({ assetId: 'aa', decimals: 8, nowSec: NOW, listings: [
    { kind: 'intent', intent_id: 'manual', asset_id: 'aa', expiry: NOW + 9999, created_at: NOW, maker_pubkey: 'other', amount: String(100n * T), price_sats: 9000 },
    { kind: 'preauth', sale_id: 'instant', asset_id: 'aa', expiry: NOW + 9999, seller_pubkey: 'other', asset_opening: { amount: String(100n * T) }, min_price_sats: 10000, asset_outpoint: { txid: 'c'.repeat(64), vout: 1 } },
  ], bids: [] });
  let bought = 0;
  const l = live({ tacit: { takePreauthSale: async () => { bought++; return { reveal_txid: 'b'.repeat(64) }; } } });
  const m = memory({ proceedsSats: 10000 });
  const r = await makeStuckLoop({ cfg, ...m, now: () => NOW, ...reads({ book: async () => b }), buy: l.buy }).step();
  assert.equal(r.did, 'buy', r.why); assert.equal(bought, 1);
});

test('a buy the live adapter refuses before sending is a known refusal, not a lost send', async () => {
  let sent = 0;
  const l = live({ tacit: { takePreauthSale: async () => { sent++; return {}; } } });
  const m = memory({ proceedsSats: 10000 });
  const manual = { sats: 9000, amount: 100n * T, ask: { kind: 'intent', raw: {} } };
  const manualBook = { decimals: 8, bids: [], asks: [{ id: 'm', mine: false, instant: true, whole: false, kind: 'intent', unit: 90, amount: 100n * T, sats: 9000, fullAmount: 100n * T, fullSats: 9000, minTake: 1n }] };
  const r = await makeStuckLoop({ cfg, ...m, now: () => NOW, ...reads({ book: async () => manualBook }), buy: (p) => l.buy({ ...p, plan: { ...p.plan, fills: [manual] } }) }).step();
  assert.equal(sent, 0); assert.equal(r.did, 'halted');
  assert.match(r.why, /buy preflight refused: stuck loop buys only an instant preauth sale/); assert.doesNotMatch(r.why, /lost/);
  assert.equal(m.read().pending, null);
});

test('a bought note is not quarantined for having no verdict yet: clean, it is bridged home; stuck, it is quarantined and never sold', async () => {
  const bn = note('e', 100n * T, undefined), k = keyOf(bn);
  delete bn.verdict;
  const m = memory({ proceedsSats: 10000 });
  let verdict = {}, alerts = [];
  const mk = () => makeStuckLoop({ cfg, ...m, now: () => NOW, alert: (a) => alerts.push(a), ...reads({ book: async () => book([], [ask()]), notes: async () => [bn], verdicts: async () => verdict }),
    buy: async () => ({ sats: 10000, note: { txid: bn.txid, vout: 0, amount: bn.amount } }), bridgeHome: async () => ({ minted: false, stage: 'folded' }) });
  assert.equal((await mk().step()).did, 'buy');
  assert.deepEqual(m.read().quarantined, [], 'no verdict is not a stuck verdict');
  assert.deepEqual(m.read().bought, [k]);
  assert.equal((await mk().step()).did, 'nothing', 'still unread: not sold, not bridged');
  verdict = { [k]: { cls: 'bridgeable' } };
  assert.equal((await mk().step()).did, 'bridge-home', 'judged clean: it goes home');
  assert.deepEqual(m.read().bought, []); assert.deepEqual(m.read().quarantined, []);
  const s = memory({ bought: [k] });
  verdict = { [k]: { cls: 'too long' } }; alerts = [];
  const r = await makeStuckLoop({ cfg, ...s, now: () => NOW, alert: (a) => alerts.push(a), ...reads({ book: async () => bidBook, notes: async () => [bn], verdicts: async () => verdict }), sell: async () => { throw new Error('must not sell'); } }).step();
  assert.equal(r.did, 'nothing'); assert.deepEqual(s.read().quarantined, [k]);
  assert.ok(alerts.some((a) => /bought note is stuck/.test(a.msg)));
});

test('the live adapters send through the dapp\'s own signed order-book calls, and a claimed bid is paid only on a confirmed payout', async () => {
  const calls = [], txid = 'd'.repeat(64);
  const l = live({ tacit: {
    publishPreauthSale: async (x) => { calls.push(['list', x]); return { sale_id: '1'.repeat(32) }; },
    takePreauthSale: async (x) => { calls.push(['buy', x]); return { reveal_txid: txid }; },
    fulfilBidIntent: async (x) => { calls.push(['sell', x]); return { offer: { intent_id: 'offer' } }; },
  }, btc: chain({ [`${'b'.repeat(64)}:0`]: { txid, vout: [{ value: 10000, scriptpubkey: spkHex }] } }) });
  const listed = await l.list({ note: { txid: 'a'.repeat(64), vout: 0, amount: 100n * T, blinding: 1n }, sats: 10000, unit: 100 });
  assert.equal(listed.id, '1'.repeat(32)); assert.equal(calls[0][1].minPriceSats, 10000);
  const bought = await l.buy({ plan: { fills: [{ sats: 10000, amount: 100n * T, ask: { kind: 'preauth', raw: { sale_id: '2'.repeat(32), asset_outpoint: { txid: 'c'.repeat(64), vout: 1 } } } }] } });
  assert.equal(bought.note.txid, txid);
  const sold = await l.sell({ note: { txid: 'b'.repeat(64), vout: 0, amount: 100n * T, blinding: 1n }, plan: { fills: [{ sats: 10000, amount: 100n * T, bid: { raw: { bid_id: 'bid' } } }] } });
  assert.equal(sold.pending, true);
  assert.equal((await l.reconcile({ action: 'sell', ref: sold.ref })).status, 'filled');
  assert.deepEqual(calls.map((x) => x[0]), ['list', 'buy', 'sell']);
});

// Follow-up review of PR #166 (dialethia, 2026-12-09): a listing being cancelled can still be taken by a buyer until the cancel confirms.
const closingOf = (extra = {}) => ({ id: 'closing', note: `${'b'.repeat(64)}:0`, txid: 'b'.repeat(64), vout: 0, amount: String(100n * T), cancelAt: NOW, ...extra });
const room = (extra = {}) => stuckCfg({ maxOpen: 1, maxPerTickTac: 100, maxPerDayTac: 100, ...extra });
const planWith = (c, state, now = NOW) => planTick({ cfg: c, now, notes: [note('a')], book: bidBook, state: { day: DAY_OF_NOW, daySold: '0', ...state } });

test('closing listings count against maxOpen and maxPerDayTac, through a day change, until the cancel confirms or the buyer fill is booked', () => {
  assert.equal(planWith(room(), { closing: [closingOf()] }).why, 'maxOpen');
  assert.equal(planWith(room({ maxOpen: 2 }), { closing: [closingOf()] }).why, 'maxPerDayTac', '100 TAC may still fill; another 100 would be 200 under a 100 cap');
  assert.equal(planWith(room({ maxOpen: 2, maxPerDayTac: 200 }), { closing: [closingOf()] }).action, 'sell', 'room for both');
  assert.equal(planWith(room({ maxOpen: 2 }), { open: [closingOf({ cancelAt: undefined })] }).why, 'maxPerDayTac', 'an open listing is reserved the same way');
  // the reservation outlives the day it was made on, and is added to what the new day has sold
  assert.equal(planWith(room(), { day: DAY_OF_NOW - 1, closing: [closingOf()] }).why, 'maxOpen');
  assert.equal(planWith(room({ maxOpen: 2 }), { day: DAY_OF_NOW - 1, daySold: String(50n * T), closing: [closingOf()] }).why, 'maxPerDayTac');
  assert.equal(planWith(room({ maxOpen: 2 }), { day: DAY_OF_NOW - 1, daySold: String(50n * T) }).action, 'sell', 'yesterday\'s sales are not counted today');
  // released: the cancel confirmed
  assert.equal(planWith(room(), { closing: [] }).action, 'sell');
});

test('a confirmed cancel releases the reserved capacity, and a buyer fill replaces the reservation with a booked sale', async () => {
  const mk = (status) => { const m = memory({ day: DAY_OF_NOW, daySold: '0', closing: [closingOf()] });
    return { m, loop: makeStuckLoop({ cfg: room(), ...m, now: () => NOW, ...reads({ notes: async () => [note('a')], book: async () => bidBook }),
      reconcileOpen: async () => (status === 'cancelled' ? { status } : { status, sats: 10000, fillUnit: 100 }), sell: async () => ({ pending: true, ref: {} }) }) }; };
  const a = mk('cancelled'); assert.equal((await a.loop.step()).did, 'pending', 'the freed note is sold at once'); assert.equal(a.m.read().sales.length, 1); assert.equal(a.m.read().closing.length, 0); assert.equal(a.m.read().daySold, '0');
  const b = mk('filled'); await b.loop.step();
  assert.equal(b.m.read().closing.length, 0); assert.equal(b.m.read().daySold, String(100n * T)); assert.equal(b.m.read().proceedsSats, 10000);
  assert.equal(planWith(room(), { daySold: String(100n * T) }).why, 'maxPerDayTac', 'the booked sale now holds the day\'s allowance');
});
