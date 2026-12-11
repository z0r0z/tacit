// The stuck-TAC order book (fastbridge-lp/lib/stuck-book.mjs): class a note, refuse a sale under the floor,
// and count what a provider holds after N bridges. The book snapshot is tests/fixtures/btc-book-tac-2026-09-29.json.
//   node tests/fastbridge-lp-stuck-book.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const S = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const {
  stuckBookConfig, classOfVerdict, verdictFromTrace, bridgeClass, planTick, holdingsOver, makeStuckBook, fetchBook, buildBook,
} = await import(`${S}/fastbridge-lp/lib/stuck-book.mjs`);

const UNIT = 100_000_000n;
const TAC = (n) => BigInt(n) * UNIT;
const fx = JSON.parse(readFileSync(new URL('./fixtures/btc-book-tac-2026-09-29.json', import.meta.url)));
const NOW = fx.captured_at;
const AID = fx.asset_id;
const liveBook = () => buildBook({ assetId: AID, decimals: 8, listings: fx.listings, bids: fx.bids, nowSec: NOW });

const cfg = (over = {}) => ({
  mode: 'on', floorUnit: 180, maxBuyUnit: 250, minRecoverBps: 8000,
  maxPerTick: TAC(1000), maxPerDay: TAC(100000), maxOpen: 1, decimals: 8, everySecs: 60, vetPerTick: 1,
  ...over,
});

// A bid and an ask deep enough that one note does not empty them. The ask is 192.10 sats/TAC, the cheapest ask on the
// 2026-09-29 snapshot. The bid is a watchtower bid at the floor.
function deepBook({ floor = 180, ask = 192.1, now = NOW } = {}) {
  const amount = TAC(10_000_000).toString();
  const bidSats = Math.round(floor * 10_000_000);
  const askSats = Math.round(ask * 10_000_000);
  return buildBook({
    assetId: AID, decimals: 8, nowSec: now, varIntents: true,
    bids: [{ bid_id: 'w', amount, price_sats: bidSats, expiry: now + 9e5, created_at: now, buyer_pubkey: '02' + '11'.repeat(32), watchtower: true, min_fill_amount: '1', remaining_amount: amount }],
    listings: [{ kind: 'intent', asset_id: AID, intent_id: 'a', amount, price_sats: askSats, expiry: now + 9e5, created_at: now, maker_pubkey: '02' + '22'.repeat(32), min_take_amount: '1', remaining_amount: amount }],
  });
}

const note = (amount, cls, n = 1) => ({ txid: n.toString(16).padStart(64, 'b'), vout: 0, amount, cls });

test('the switch is off unless set, and a bad value or a missing floor stops the start', () => {
  assert.equal(stuckBookConfig({}).mode, 'off');
  assert.equal(stuckBookConfig({}, { FB_LP_STUCK_BOOK: 'off' }).mode, 'off');
  assert.throws(() => stuckBookConfig({}, { FB_LP_STUCK_BOOK: 'yes' }), /on, dry or off/);
  const env = { FB_LP_STUCK_BOOK: 'dry' };
  assert.throws(() => stuckBookConfig({}, env), /floorUnit/);
  assert.throws(() => stuckBookConfig({ stuckBook: { floorUnit: 180, maxBuyUnit: 250, minRecoverBps: 8000, maxPerTickTac: '1000', maxPerDayTac: '500', bookBase: 'https://api.tacit.finance' } }, env), /maxPerTickTac/);
  assert.throws(() => stuckBookConfig({ stuckBook: { floorUnit: 180, maxBuyUnit: 250, minRecoverBps: 8000, maxPerTickTac: '1000', maxPerDayTac: '5000', bookBase: 'http://api.tacit.finance' } }, env), /https/);
  const ok = stuckBookConfig({ stuckBook: { floorUnit: '180', maxBuyUnit: 250, minRecoverBps: 8000, maxPerTickTac: '1000', maxPerDayTac: '5000', bookBase: 'https://api.tacit.finance/' } }, env);
  assert.equal(ok.mode, 'dry');
  assert.equal(ok.floorUnit, 180);
  assert.equal(ok.bookBase, 'https://api.tacit.finance');
  assert.equal(ok.maxPerTick, TAC(1000));
});

test('classes follow the trace the bridge already returns, and an unclear body is unread', () => {
  assert.equal(classOfVerdict({ state: 'tracked' }), 'clean');
  assert.equal(classOfVerdict({ state: 'traced' }), 'clean');
  assert.equal(classOfVerdict({ state: 'long' }), 'long');
  assert.equal(classOfVerdict({ state: 'unprovable', through: 'shielded' }), 'poolExit');
  assert.equal(classOfVerdict({ state: 'unprovable', through: 'pool' }), 'other');
  assert.equal(classOfVerdict({ state: 'unprovable', through: 'arrived' }), 'other');
  assert.equal(classOfVerdict({ state: 'unread' }), 'unread');
  assert.equal(classOfVerdict(null), 'unread');
  assert.equal(classOfVerdict(verdictFromTrace({ ok: true, hops: 4 })), 'clean');
  assert.equal(classOfVerdict(verdictFromTrace({ error: 'provenance exceeded maxDepth (256)' })), 'long');
  assert.equal(classOfVerdict(verdictFromTrace({ error: 'resolvable leaf (opcode 0x6d)' })), 'poolExit');
  assert.equal(classOfVerdict(verdictFromTrace({ error: "classified as 'crossout_mint'" })), 'other');
  assert.equal(classOfVerdict(verdictFromTrace({ error: "classified as 'swap'" })), 'other');
  assert.equal(classOfVerdict(verdictFromTrace({ pending: true })), 'unread');
  assert.equal(classOfVerdict(verdictFromTrace({ error: 'boom' })), 'unread');
  assert.equal(bridgeClass(0), 'long');
  assert.equal(bridgeClass(10), 'poolExit');
  assert.equal(bridgeClass(7), 'clean');
  assert.equal([...Array(100)].filter((_, i) => bridgeClass(i) === 'long').length, 5);
  assert.equal([...Array(100)].filter((_, i) => bridgeClass(i) === 'poolExit').length, 2);
});

test('a clean note and an unread note are not sold, and a bid under the floor is not hit', () => {
  const book = deepBook();
  assert.equal(planTick({ notes: [note(TAC(100), 'clean')], book, cfg: cfg() }).skip, 'no stuck note to sell');
  assert.equal(planTick({ notes: [note(TAC(100), 'unread')], book, cfg: cfg() }).skip, 'a note is not classed yet');
  const low = planTick({ notes: [note(TAC(100), 'poolExit')], book: deepBook({ floor: 100 }), cfg: cfg() });
  assert.notEqual(low.kind, 'sell');
  assert.equal(low.kind, 'list');
  assert.equal(low.unit, 180);
});

test('a watchtower bid at the floor sells the note whole; a short bid does not, and the note is not split', () => {
  const sell = planTick({ notes: [note(TAC(100), 'long')], book: deepBook(), cfg: cfg() });
  assert.equal(sell.kind, 'sell');
  assert.equal(sell.amount, TAC(100));
  assert.equal(sell.cls, 'long');
  assert.ok(sell.unit + 1e-9 >= 180);
  assert.ok(sell.recoverBps >= 8000);
  assert.ok(sell.minSats < sell.sats);
  const book = buildBook({
    assetId: AID, decimals: 8, nowSec: NOW,
    bids: [{ bid_id: 'w', amount: TAC(10).toString(), price_sats: 1800, expiry: NOW + 9e5, created_at: NOW, buyer_pubkey: '02' + '11'.repeat(32), watchtower: true, min_fill_amount: '1', remaining_amount: TAC(10).toString() }],
    listings: deepBook().asks.map((a) => a.raw),
  });
  const partial = planTick({ notes: [note(TAC(100), 'poolExit')], book, cfg: cfg() });
  assert.notEqual(partial.kind, 'sell');
});

test('the 2026-09-29 book has no watchtower bid, so the loop does not hit a manual bid', () => {
  const book = liveBook();
  assert.equal(book.bids.some((b) => b.auto), false);
  const small = planTick({ notes: [note(TAC(100), 'poolExit')], book, cfg: cfg() });
  const large = planTick({ notes: [note(TAC(1000), 'other')], book, cfg: cfg() });
  assert.notEqual(small.kind, 'sell');
  assert.notEqual(large.kind, 'sell');
  assert.equal(large.kind, 'list');
  assert.equal(large.unit, 180);
  assert.ok(large.recoverBps >= 8000);
  // a floor above what the asks can return is not listed either
  const dear = planTick({ notes: [note(TAC(1000), 'poolExit')], book, cfg: cfg({ floorUnit: 100, minRecoverBps: 9500 }) });
  assert.notEqual(dear.kind, 'list');
  assert.notEqual(dear.kind, 'sell');
});

test('proceeds buy one ask at or under the cap, and do not start another sale while they sit', () => {
  const book = deepBook();
  const buy = planTick({ notes: [], book, cfg: cfg(), sats: 16_400 });
  assert.equal(buy.kind, 'buy');
  assert.ok(buy.unit <= 250);
  assert.ok(buy.sats <= 16_400);
  const blocked = planTick({ notes: [note(TAC(100), 'long')], book, cfg: cfg(), sats: 16_400 });
  assert.equal(blocked.kind, 'buy');
  const pricedOut = planTick({ notes: [], book, cfg: cfg({ maxBuyUnit: 100 }), sats: 16_400 });
  assert.match(pricedOut.skip, /proceeds/);
});

test('a tick cap is not crossed by splitting the note', () => {
  const over = planTick({ notes: [note(TAC(1500), 'long')], book: deepBook(), cfg: cfg() });
  assert.match(over.skip, /not split/);
});

test('dry says what it would sell and calls no broadcast; on with no broadcast sends nothing', async () => {
  let sent = 0;
  const alerts = [];
  const common = {
    notes: async () => [note(TAC(100), 'poolExit')],
    book: async () => deepBook(),
    broadcast: async () => { sent += 1; return { ok: true, sats: 1 }; },
    now: () => NOW, alert: (a) => alerts.push(a),
  };
  const dry = makeStuckBook({ ...common, cfg: cfg({ mode: 'dry' }) });
  const d = await dry.step();
  assert.equal(d.did, 'dry');
  assert.equal(d.plan.kind, 'sell');
  assert.equal(sent, 0);
  const held = makeStuckBook({ ...common, broadcast: null, cfg: cfg({ mode: 'on' }) });
  const h = await held.step();
  assert.equal(h.did, 'held');
  assert.equal(sent, 0);
  assert.match(alerts.at(-1).msg, /nothing was sent/);
});

test('a fill under the floor is credited and the loop halts; a later tick sends nothing', async () => {
  let calls = 0;
  const loop = makeStuckBook({
    cfg: cfg(), now: () => NOW,
    notes: async () => [note(TAC(100), 'long')],
    book: async () => deepBook(),
    broadcast: async (a) => { calls += 1; return { ok: true, sats: a.minSats - 1 }; },
    alert: () => {},
  });
  const first = await loop.step();
  assert.equal(first.did, 'halted');
  assert.equal(calls, 1);
  assert.match(loop.info().halted, /under the/);
  const second = await loop.step();
  assert.equal(second.did, 'halted');
  assert.equal(calls, 1);
});

test('a send that may have landed halts instead of being sent again', async () => {
  let calls = 0;
  const loop = makeStuckBook({
    cfg: cfg(), now: () => NOW,
    notes: async () => [note(TAC(100), 'poolExit')],
    book: async () => deepBook(),
    broadcast: async () => { calls += 1; throw Object.assign(new Error('reply lost'), { sent: true }); },
    alert: () => {},
  });
  assert.equal((await loop.step()).did, 'halted');
  assert.equal((await loop.step()).did, 'halted');
  assert.equal(calls, 1);
});

test('a sale, a buy of a clean note, and bridge-home move the TAC back; the same note is not sold twice', async () => {
  const wallet = [note(TAC(100), 'poolExit')];
  const bought = [];
  let t = NOW;
  const disk = [];
  const loop = makeStuckBook({
    cfg: cfg({ everySecs: 60 }),
    now: () => t,
    notes: async () => wallet.filter((n) => !bought.some((b) => b.txid === n.txid)),
    book: async () => deepBook(),
    broadcast: async (a) => {
      if (a.kind === 'sell') {
        const at = wallet.findIndex((n) => n.txid === a.note.txid);
        if (at >= 0) wallet.splice(at, 1);
        return { ok: true, sats: a.minSats };
      }
      if (a.kind === 'buy') {
        const n = { txid: 'c'.repeat(64), vout: 0, amount: a.amount };
        bought.push(n);
        return { ok: true, sats: a.sats, note: n };
      }
      return { ok: false };
    },
    vet: async () => ({ state: 'traced' }),
    bridge: async (n) => { bought.splice(bought.findIndex((b) => b.txid === n.txid), 1); return { ok: true }; },
    save: async (s) => { disk.push(JSON.parse(JSON.stringify(s))); },
    alert: () => {},
  });
  const sold = await loop.step();
  assert.equal(sold.did, 'sell');
  t += 60;
  const buy = await loop.step();
  assert.equal(buy.did, 'buy');
  t += 60;
  const home = await loop.step();
  assert.equal(home.did, 'bridge');
  assert.equal(loop.info().bridged, '85.3722');
  t += 60;
  const idle = await loop.step();
  assert.equal(idle.did, 'idle');
  assert.equal(wallet.length, 0);
});

test('a bought note the bridge cannot carry is held and not listed again', async () => {
  const wallet = [note(TAC(100), 'long')];
  let t = NOW;
  const kinds = [];
  const loop = makeStuckBook({
    cfg: cfg({ everySecs: 60 }), now: () => t, alert: () => {},
    notes: async () => wallet,
    book: async () => deepBook(),
    broadcast: async (a) => {
      kinds.push(a.kind);
      if (a.kind === 'sell') return { ok: true, sats: a.minSats };
      return { ok: true, sats: a.sats, note: { txid: 'd'.repeat(64), vout: 1, amount: a.amount } };
    },
    vet: async () => ({ state: 'unprovable', through: 'shielded' }),
  });
  await loop.step();
  t += 60;
  await loop.step();
  t += 60;
  const next = await loop.step();
  assert.equal(kinds.filter((k) => k === 'sell').length, 1);
  assert.equal(kinds.filter((k) => k === 'list').length, 0);
  assert.equal(loop.info().heldBack, 1);
  assert.notEqual(next.did, 'sell');
});

test('the book endpoints are read as the trade page reads them, and a failed read sells nothing', async () => {
  const book = await fetchBook({
    base: 'https://book.example', asset: AID, nowSec: NOW,
    fetchImpl: async (url) => {
      if (url.includes('preauth-sales')) return { ok: true, json: async () => ({ sales: fx.listings.filter((l) => l.kind === 'preauth') }) };
      if (url.includes('bid-intents')) return { ok: true, json: async () => ({ intents: fx.bids }) };
      if (url.includes('/market')) return { ok: true, json: async () => ({ listings: fx.listings.filter((l) => l.kind === 'intent') }) };
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  assert.ok(book.asks.length > 0);
  assert.equal(book.bids.some((b) => b.auto), false);
  await assert.rejects(() => fetchBook({
    base: 'https://book.example', asset: AID,
    fetchImpl: async () => { throw new Error('down'); },
  }), /down/);
});

test('holdings after N bridges: the floor that clears comes home, and the snapshot does not spend', () => {
  const start = TAC(10_000);
  const size = TAC(100);
  const book = deepBook();
  const cleared = [1, 20, 100].map((bridges) => holdingsOver({ bridges, size, start, book, cfg: cfg() }));
  for (const row of cleared) {
    assert.equal(BigInt(row.with.eth) - BigInt(row.without.eth), BigInt(row.with.back));
    assert.ok(BigInt(row.with.eth) > BigInt(row.without.eth), 'a cleared book returns TAC to the pool side');
    assert.equal(BigInt(row.with.stuck), 0n);
    assert.equal(BigInt(row.with.listed), 0n);
    assert.ok(BigInt(row.without.stuck) > 0n);
  }
  const snap = holdingsOver({ bridges: 20, size, start, book: liveBook(), cfg: cfg(), fillLists: false });
  assert.equal(snap.with.eth, snap.without.eth);
  assert.equal(BigInt(snap.with.back), 0n);
  const big = holdingsOver({ bridges: 20, size: TAC(1000), start, book, cfg: cfg() });
  const snapBig = holdingsOver({ bridges: 20, size: TAC(1000), start, book: liveBook(), cfg: cfg(), fillLists: false });
  // The write-up in docs/STUCK-TAC-BOOK.md quotes these figures. They are this function, not a second model.
  assert.deepEqual(cleared.map((r) => [r.bridges, r.without.ethTac, r.without.stuckTac, r.with.ethTac, r.with.backTac, r.with.sats]), [
    [1, '9900.3000', '100.0000', '9985.6722', '85.3722', 1],
    [20, '9806.0000', '200.0000', '9976.7496', '170.7496', 1],
    [100, '9330.0000', '700.0000', '9927.6366', '597.6366', 1],
  ]);
  assert.equal(big.without.ethTac, '8060.0000');
  assert.equal(big.without.stuckTac, '2000.0000');
  assert.equal(big.with.ethTac, '9917.3711');
  assert.equal(big.with.backTac, '1857.3711');
  assert.equal(snap.with.eth, snap.without.eth);
  assert.equal(snap.with.listedTac, '0.0000');
  assert.equal(snap.without.stuckTac, '200.0000');
  assert.equal(snapBig.with.eth, snapBig.without.eth);
  assert.equal(snapBig.with.listedTac, '1000.0000');
  assert.equal(snapBig.with.stuckTac, '1000.0000');
  assert.equal(snapBig.with.backTac, '0.0000');
  const listed = planTick({ notes: [note(TAC(1000), 'poolExit')], book: liveBook(), cfg: cfg() });
  assert.equal(listed.kind, 'list');
  assert.equal(listed.unit, 180);
  assert.equal(listed.recoverBps, 8727);
  assert.equal(listed.minSats, 177600);
});
