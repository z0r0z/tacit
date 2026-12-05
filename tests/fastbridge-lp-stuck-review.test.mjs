import assert from 'node:assert/strict';
import test from 'node:test';
import { makeStuckLoop, recoveryFor, stuckLoopConfig } from '../fastbridge-lp/lib/stuck-loop.mjs';
import { makeStuckLive } from '../fastbridge-lp/lib/stuck-live.mjs';
import { buildBook } from '../dapp/btc-book.js';

// Offline review regressions for the stuck TAC loop (PR #166 review): the first three are the reviewer's (dialethia), unchanged but for their import paths;
// they failed on b7aac93. External wallets and chains are fakes. No network requests or real transactions.
//   node tests/fastbridge-lp-stuck-review.test.mjs
const T = 100_000_000n, NOW = 100_000;
const cfg = stuckLoopConfig({ stuckLoop: { mode: 'on', floorUnit: 100, maxBuyUnit: 110,
  minRecoverBps: 8000, maxOpen: 2, maxPerTickTac: 100, maxPerDayTac: 200,
  bookBase: 'https://unused.invalid', traceBase: 'https://unused.invalid' } }, {});
const emptyBook = { decimals: 8, bids: [], asks: [] };
const memory = (initial = {}) => {
  let state = structuredClone(initial);
  return { load: async () => structuredClone(state), save: async s => { state = structuredClone(s); }, read: () => state };
};
const storage = () => {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k,v) => m.set(k,v), flush() {} };
};
const pub = Uint8Array.from([2, ...Array(32).fill(1)]);
const prims = { wallet: { pub }, p2wpkhScript: () => new Uint8Array([0,20,...Array(20).fill(7)]) };

test('two confirmed sales preserve both proceeds in the buyback budget', async () => {
  const m = memory({ day: 1, daySold: '0', open: ['a','b'].map(id => ({
    id, txid: id.repeat(64), vout: 0, amount: String(100n*T), expectedSats: 10000, at: NOW,
  })) });
  const loop = makeStuckLoop({ cfg, ...m, now: () => NOW, notes: async () => [],
    verdicts: async () => ({}), book: async () => emptyBook,
    reconcileOpen: async () => ({ status: 'filled', sats: 10000, fillUnit: 100 }) });
  await loop.step();
  assert.equal(m.read().open.length, 0);
  assert.equal(m.read().daySold, String(200n*T));
  assert.equal(m.read().proceedsSats, 20000, 'both real receipts must remain budgeted, not only the last');
});

test('an in-flight bridge continues after the source UTXO leaves inventory', async () => {
  const note = { txid: 'a'.repeat(64), vout: 0, amount: 100n*T, verdict: { cls: 'bridgeable' } };
  let visible = true, advances = 0;
  let rec = { id: `${note.txid}:0`, stage: 'burn-submitted', path: 'deposit' };
  const ux = {
    list: () => [rec], mintRetryDue: () => true,
    advance: async () => { advances++; visible = false; rec = { ...rec, stage: advances === 1 ? 'folded' : 'minted' }; return rec; },
  };
  const tacit = { wallet: { pub, address: () => 'fake-address' }, bridgeUx: () => ux };
  const live = makeStuckLive({ cfg, C: { btcAsset: 'aa' }, tacit, key: new Uint8Array(32), prims,
    btc: {}, inventory: { notes: async () => [] }, storage: storage(),
    fetchImpl: async () => { throw new Error('network forbidden'); } });
  const m = memory();
  const loop = makeStuckLoop({ cfg, ...m, now: () => NOW,
    notes: async () => visible ? [note] : [], verdicts: async () => ({}), book: async () => emptyBook,
    bridgeHome: live.bridgeHome });
  assert.equal((await loop.step()).did, 'bridge-home');
  assert.equal(rec.stage, 'folded');
  await loop.step();
  assert.equal(rec.stage, 'minted', 'pending bridge records need servicing independently of unspent inventory');
});

test('unsupported manual asks do not halt a loop with usable instant liquidity', async () => {
  const book = buildBook({ assetId: 'aa', decimals: 8, nowSec: NOW, listings: [
    { kind: 'intent', intent_id: 'manual', asset_id: 'aa', expiry: NOW+9999,
      created_at: NOW, maker_pubkey: 'other', amount: String(100n*T), price_sats: 9000 },
    { kind: 'preauth', sale_id: 'instant', asset_id: 'aa', expiry: NOW+9999,
      seller_pubkey: 'other', asset_opening: { amount: String(100n*T) }, min_price_sats: 10000 },
  ], bids: [] });
  let bought = 0;
  const tacit = { wallet: { pub, address: () => 'fake-address' }, takePreauthSale: async () => {
    bought++; return { reveal_txid: 'b'.repeat(64) };
  } };
  const live = makeStuckLive({ cfg, C: { btcAsset: 'aa' }, tacit, key: new Uint8Array(32), prims,
    btc: {}, inventory: { notes: async () => [] }, storage: storage(),
    fetchImpl: async () => { throw new Error('network forbidden'); } });
  const m = memory({ proceedsSats: 10000 });
  const loop = makeStuckLoop({ cfg, ...m, now: () => NOW,
    notes: async () => [], verdicts: async () => ({}), book: async () => book, buy: live.buy });
  const result = await loop.step();
  assert.equal(result.did, 'buy', result.why);
  assert.equal(bought, 1);
});

const note = { txid: 'a'.repeat(64), vout: 0, amount: 100n*T, verdict: { cls: 'bridgeable' } };
const noteKey = `${note.txid}:0`;
const liveWith = (tacit, extra = {}) => makeStuckLive({ cfg, C: { btcAsset: 'aa' }, tacit, key: new Uint8Array(32), prims,
  btc: {}, inventory: { notes: async () => [] }, storage: storage(), fetchImpl: async () => { throw new Error('network forbidden'); }, ...extra });
const longNote = { txid: 'c'.repeat(64), vout: 0, amount: 100n*T, verdict: { cls: 'too long' } };
const bidBook = { decimals: 8, bestBid: 100, bestAsk: 100,
  asks: [{ id: 'ask', mine: false, instant: true, whole: false, kind: 'preauth', unit: 100, amount: 100n*T, sats: 10000, fullAmount: 100n*T, fullSats: 10000, minTake: T }],
  bids: [{ id: 'bid', mine: false, auto: true, kind: 'preauth', unit: 100, amount: 100n*T, priceSats: 10000, fullAmount: 100n*T }] };

test('a sale receipt is credited once: a replayed record does not add its sats again', async () => {
  const rec = { id: 'a', txid: 'a'.repeat(64), vout: 0, amount: String(100n*T), expectedSats: 10000, at: NOW };
  const m = memory({ day: 1, daySold: '0', open: [rec] });
  const loop = makeStuckLoop({ cfg, ...m, now: () => NOW, notes: async () => [], verdicts: async () => ({}), book: async () => emptyBook,
    reconcileOpen: async () => ({ status: 'filled', sats: 10000, fillUnit: 100 }) });
  await loop.step();
  assert.equal(m.read().proceedsSats, 10000);
  const again = { ...m.read(), open: [rec] };
  const m2 = memory(again);
  const loop2 = makeStuckLoop({ cfg, ...m2, now: () => NOW, notes: async () => [], verdicts: async () => ({}), book: async () => emptyBook,
    reconcileOpen: async () => ({ status: 'filled', sats: 10000, fillUnit: 100 }) });
  await loop2.step();
  assert.equal(m2.read().proceedsSats, 10000, 'the same receipt after a restart adds nothing');
  assert.equal(m2.read().open.length, 0);
});

test('a pending sale and an immediate sale add to the budget they find, they do not replace it', async () => {
  const pend = memory({ day: 1, daySold: '0', proceedsSats: 5000, pending: { action: 'sell', note: noteKey, amount: String(100n*T), ref: {}, possibleLand: true } });
  await makeStuckLoop({ cfg, ...pend, now: () => NOW, notes: async () => [], verdicts: async () => ({}), book: async () => emptyBook,
    reconcile: async () => ({ status: 'filled', sats: 10000, fillUnit: 100 }) }).step();
  assert.equal(pend.read().proceedsSats, 15000);
  assert.equal(pend.read().pending, null);
  const now = memory({ day: 1, daySold: '0', proceedsSats: 300 });
  const r = await makeStuckLoop({ cfg: { ...cfg, minRecoverBps: 1 }, ...now, now: () => NOW, notes: async () => [longNote], verdicts: async () => ({}), book: async () => bidBook,
    sell: async () => ({ sats: 10000, fillUnit: 100 }) }).step();
  assert.equal(r.did, 'sell');
  assert.equal(now.read().proceedsSats, 10300);
});

test('an under-floor listing fill halts with the record kept, so the receipt is not forgotten', async () => {
  const rec = { id: 'a', txid: 'a'.repeat(64), vout: 0, amount: String(100n*T), expectedSats: 10000, at: NOW };
  const m = memory({ day: 1, daySold: '0', open: [rec] });
  const r = await makeStuckLoop({ cfg, ...m, now: () => NOW, notes: async () => [], verdicts: async () => ({}), book: async () => emptyBook,
    reconcileOpen: async () => ({ status: 'filled', sats: 10000, fillUnit: 50 }) }).step();
  assert.equal(r.did, 'halted');
  assert.equal(m.read().open.length, 1);
});

test('an in-flight bridge is serviced by a restarted loop from its own record, with nothing unspent in inventory', async () => {
  let visible = true;
  let rec = { id: noteKey, stage: 'burn-submitted', path: 'deposit' };
  const ux = { list: () => [rec], mintRetryDue: () => true,
    advance: async () => { visible = false; rec = { ...rec, stage: rec.stage === 'burn-submitted' ? 'folded' : 'minted' }; return rec; } };
  const live = liveWith({ wallet: { pub, address: () => 'fake-address' }, bridgeUx: () => ux });
  const m = memory();
  const mk = () => makeStuckLoop({ cfg, ...m, now: () => NOW, notes: async () => (visible ? [note] : []), verdicts: async () => ({}), book: async () => emptyBook, bridgeHome: live.bridgeHome });
  await mk().step();
  assert.equal(rec.stage, 'folded');
  assert.deepEqual(m.read().bridging.map((b) => b.key), [noteKey]);
  assert.doesNotThrow(() => JSON.stringify(m.read()), 'the record is plain JSON, as the file store keeps it');
  await mk().step();
  assert.equal(rec.stage, 'minted');
  assert.deepEqual(m.read().bridging, []);
  assert.deepEqual(m.read().bridged, [noteKey]);
});

test('a bridge begun before a crash (pending, not yet recorded as bridging) is serviced after the restart, not reconciled as a sale', async () => {
  let rec = { id: noteKey, stage: 'folded', path: 'deposit' }, resumed = 0;
  const ux = { list: () => [rec], mintRetryDue: () => true, advance: async () => { resumed++; rec = { ...rec, stage: 'minted' }; return rec; } };
  const live = liveWith({ wallet: { pub, address: () => 'fake-address' }, bridgeUx: () => ux });
  const m = memory({ pending: { action: 'bridge-home', note: noteKey, amount: String(100n*T), possibleLand: true, ref: { txid: note.txid, vout: 0, amount: String(100n*T) } } });
  await makeStuckLoop({ cfg, ...m, now: () => NOW, notes: async () => [], verdicts: async () => ({}), book: async () => emptyBook, bridgeHome: live.bridgeHome }).step();
  assert.equal(resumed, 1);
  assert.equal(m.read().pending, null);
  assert.equal(m.read().halted, undefined);
  assert.deepEqual(m.read().bridged, [noteKey]);
});

test('a resumed bridge with no record is dropped for a fresh look, and a held record halts under its own name', async () => {
  const noRec = liveWith({ wallet: { pub, address: () => 'fake-address' }, bridgeUx: () => ({ list: () => [] }) });
  assert.equal((await noRec.bridgeHome({ note, resume: true })).missing, true);
  const held = liveWith({ wallet: { pub, address: () => 'fake-address' }, bridgeUx: () => ({ list: () => [{ id: noteKey, stage: 'stopped' }] }) });
  const m = memory();
  const r = await makeStuckLoop({ cfg, ...m, now: () => NOW, notes: async () => [note], verdicts: async () => ({}), book: async () => emptyBook, bridgeHome: held.bridgeHome }).step();
  assert.equal(r.did, 'halted');
  assert.match(r.why, /bridge-home halted: bridge-home halted at stopped/);
  assert.doesNotMatch(r.why, /lost/);
});

test('recovery is estimated on asks the loop can take: a cheap manual ask counts for nothing', () => {
  const book = buildBook({ assetId: 'aa', decimals: 8, nowSec: NOW, listings: [
    { kind: 'intent', intent_id: 'manual', asset_id: 'aa', expiry: NOW+9999, created_at: NOW, maker_pubkey: 'other', amount: String(100n*T), price_sats: 9000 },
  ], bids: [] });
  const r = recoveryFor({ amount: 100n*T, sellSats: 10000, sellFees: 0, book, cfg });
  assert.equal(r.ok, false);
  assert.equal(r.recovered, 0n);
});

test('a buy the live adapter refuses before sending is a known refusal, not a lost send', async () => {
  let sent = 0;
  const live = liveWith({ wallet: { pub, address: () => 'fake-address' }, takePreauthSale: async () => { sent++; return {}; } });
  const m = memory({ proceedsSats: 10000 });
  const manual = { sats: 9000, amount: 100n*T, ask: { kind: 'intent', raw: {} } };
  const manualBook = { decimals: 8, bids: [], asks: [{ id: 'm', mine: false, instant: true, whole: false, kind: 'intent', unit: 90, amount: 100n*T, sats: 9000, fullAmount: 100n*T, fullSats: 9000, minTake: 1n }] };
  const r = await makeStuckLoop({ cfg, ...m, now: () => NOW, notes: async () => [], verdicts: async () => ({}), book: async () => manualBook,
    buy: (p) => live.buy({ ...p, plan: { ...p.plan, fills: [manual] } }) }).step();
  assert.equal(sent, 0);
  assert.equal(r.did, 'halted');
  assert.match(r.why, /buy preflight refused: stuck loop buys only an instant preauth sale/);
  assert.doesNotMatch(r.why, /lost/);
  assert.equal(m.read().pending, null);
});
