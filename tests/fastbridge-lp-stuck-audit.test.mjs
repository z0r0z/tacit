// Audit of the stuck TAC loop after the PR #166 review: each of these failed at 72a57c1b4 and asserts the behavior that should hold.
// Fakes only: no network, no keys, nothing sent.   node --test tests/fastbridge-lp-stuck-audit.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeStuckLoop, planTick, stuckLoopConfig } from '../fastbridge-lp/lib/stuck-loop.mjs';
import { makeStuckLive } from '../fastbridge-lp/lib/stuck-live.mjs';

const T = 100_000_000n, NOW = 1_000_000;
const mk = (extra = {}) => stuckLoopConfig({ stuckLoop: { mode: 'on', floorUnit: 100, maxBuyUnit: 110, minRecoverBps: 1, maxOpen: 1, maxPerTickTac: 100, maxPerDayTac: 200,
  bookBase: 'https://unused.invalid', ...extra } }, {});
const cfg = mk();
const memory = (initial = {}) => { let s = structuredClone(initial); return { load: async () => structuredClone(s), save: async (x) => { s = structuredClone(x); }, read: () => s }; };
const storage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), flush() {} }; };
const pub = Uint8Array.from([2, ...Array(32).fill(1)]);
const spk = new Uint8Array([0, 20, ...Array(20).fill(7)]);
const prims = { wallet: { pub }, p2wpkhScript: () => spk };
const spkHex = Buffer.from(spk).toString('hex');
const emptyBook = { decimals: 8, bids: [], asks: [] };
const askBook = { decimals: 8, bestBid: null, bestAsk: 100, bids: [],
  asks: [{ id: 'ask', mine: false, instant: true, whole: false, kind: 'preauth', unit: 100, amount: 100n * T, sats: 10000, fullAmount: 100n * T, fullSats: 10000, minTake: T }] };
const longNote = (id, amount) => ({ txid: id.repeat(64), vout: 0, amount, verdict: { cls: 'too long' } });
const ODD = 3712345678n; // 37.12345678 TAC

test('a listing is never priced under the floor by rounding its sats down', () => {
  const plan = planTick({ cfg, notes: [longNote('a', ODD)], book: askBook, now: NOW });
  assert.equal(plan.action, 'list');
  assert.ok((plan.sats * 1e8) / Number(ODD) >= cfg.floorUnit, `listed ${plan.sats} sats for ${ODD} base is under the floor of ${cfg.floorUnit}`);
});

test('a listing that sells at exactly its listed price is not halted as an under-floor fill', async () => {
  const n = longNote('a', ODD);
  const plan = planTick({ cfg, notes: [n], book: askBook, now: NOW });
  assert.equal(plan.action, 'list');
  const live = makeStuckLive({ cfg, C: { btcAsset: 'aa' }, tacit: { wallet: { pub } }, key: new Uint8Array(32), prims, inventory: { notes: async () => [] }, storage: storage(),
    btc: { outspend: async () => 'b'.repeat(64), fetchTx: async () => ({ status: { confirmed: true }, vout: [{ value: plan.sats, scriptpubkey: spkHex }] }) } });
  const m = memory({ day: Math.floor(NOW / 86400), daySold: '0', open: [{ id: 's', note: `${n.txid}:0`, txid: n.txid, vout: 0, amount: String(ODD), expectedSats: plan.sats, at: NOW }] });
  const r = await makeStuckLoop({ cfg, ...m, now: () => NOW, notes: async () => [], verdicts: async () => ({}), book: async () => emptyBook, reconcileOpen: live.reconcileOpen }).step();
  assert.notEqual(r.did, 'halted', r.why);
  assert.equal(m.read().proceedsSats, plan.sats);
});

test('a note with an open listing is not listed or sold again (maxOpen above 1)', () => {
  const c = mk({ maxOpen: 2 });
  const n = longNote('a', 100n * T);
  const state = { day: Math.floor(NOW / 86400), daySold: '0', open: [{ id: 's', note: `${n.txid}:0`, txid: n.txid, vout: 0, amount: String(100n * T), at: NOW }] };
  const p = planTick({ cfg: c, notes: [n], book: askBook, state, now: NOW });
  assert.ok(!(p.note && p.note.txid === n.txid), `planned ${p.action} on a note that is already listed`);
});

test('a sale that never lands (pending, waiting) does not stop the in-flight bridges being serviced', async () => {
  let serviced = 0;
  const m = memory({ day: Math.floor(NOW / 86400), daySold: '0', pending: { action: 'sell', at: NOW, note: `${'c'.repeat(64)}:0`, amount: String(100n * T), ref: {}, possibleLand: true },
    bridging: [{ key: `${'a'.repeat(64)}:0`, txid: 'a'.repeat(64), vout: 0, amount: String(100n * T) }] });
  await makeStuckLoop({ cfg, ...m, now: () => NOW, notes: async () => [], verdicts: async () => ({}), book: async () => emptyBook,
    reconcile: async () => ({ status: 'waiting' }), bridgeHome: async () => { serviced++; return { minted: false, stage: 'folded' }; } }).step();
  assert.equal(serviced, 1);
});

test('a pending sale that has waited longer than a listing may live is reported, not waited on in silence', async () => {
  const alerts = [];
  const m = memory({ day: Math.floor(NOW / 86400), daySold: '0', pending: { action: 'sell', at: NOW - 3 * cfg.listingTtlSecs, note: `${'c'.repeat(64)}:0`, amount: String(100n * T), ref: {}, possibleLand: true } });
  await makeStuckLoop({ cfg, ...m, now: () => NOW, notes: async () => [], verdicts: async () => ({}), book: async () => emptyBook, reconcile: async () => ({ status: 'waiting' }), alert: (a) => alerts.push(a) }).step();
  assert.ok(alerts.some((a) => a.level === 'alert' || a.level === 'warn'));
});

test('a note the bridge could not judge (a read that failed) is asked again, not kept as its verdict', async () => {
  let calls = 0;
  const st = storage();
  const live = makeStuckLive({ cfg, C: { btcAsset: 'aa' }, tacit: { wallet: { pub } }, key: new Uint8Array(32), prims, btc: {}, inventory: { notes: async () => [] }, storage: st,
    fetchImpl: async () => { throw new Error('network forbidden'); },
    check: async () => (++calls === 1 ? { ok: false, pf: { steps: [{ name: 'source-lookup', ok: false, detail: 'esplora 503' }] } } : { ok: true, pf: { path: 'reflected', steps: [] } }) });
  const n = { txid: 'a'.repeat(64), vout: 0 };
  await live.verdicts([n]);
  const second = await live.verdicts([n]);
  assert.equal(second[`${n.txid}:0`].cls, 'bridgeable');
  await live.verdicts([n]);
  assert.equal(calls, 2, 'a settled verdict is kept');
});

test('a listing whose buyer payment is still unconfirmed is not cancelled and forgotten at its TTL', async () => {
  const n = longNote('a', 100n * T);
  const live = makeStuckLive({ cfg, C: { btcAsset: 'aa' }, tacit: { wallet: { pub } }, key: new Uint8Array(32), prims, inventory: { notes: async () => [] }, storage: storage(),
    btc: { outspend: async () => 'b'.repeat(64), fetchTx: async () => ({ status: { confirmed: false }, vout: [{ value: 10000, scriptpubkey: spkHex }] }) } });
  const m = memory({ day: Math.floor(NOW / 86400), daySold: '0', open: [{ id: 's', note: `${n.txid}:0`, txid: n.txid, vout: 0, amount: String(100n * T), expectedSats: 10000, at: NOW - cfg.listingTtlSecs - 1 }] });
  let cancelled = 0;
  await makeStuckLoop({ cfg, ...m, now: () => NOW, notes: async () => [n], verdicts: async () => ({}), book: async () => emptyBook, reconcileOpen: live.reconcileOpen,
    cancel: async () => { cancelled++; return {}; } }).step();
  assert.equal(cancelled, 0, 'the payment is in the mempool: the record must stay until it confirms');
  assert.equal(m.read().open.length, 1);
});

test('a blank FB_LP_STUCK_LOOP is the same as unset, as every other FB_LP_ variable is', () => {
  assert.doesNotThrow(() => stuckLoopConfig({}, { FB_LP_STUCK_LOOP: '' }));
  assert.equal(stuckLoopConfig({}, { FB_LP_STUCK_LOOP: '  ' }).mode, 'off');
});

test('a bridge that makes no progress for days is reported', async () => {
  const alerts = [];
  const m = memory({ bridging: [{ key: `${'a'.repeat(64)}:0`, txid: 'a'.repeat(64), vout: 0, amount: String(100n * T), at: NOW }] });
  let t = NOW;
  const loop = makeStuckLoop({ cfg, ...m, now: () => t, notes: async () => [], verdicts: async () => ({}), book: async () => emptyBook,
    bridgeHome: async () => ({ minted: false, stage: 'folded' }), alert: (a) => alerts.push(a) });
  for (let i = 0; i < 10; i++) { await loop.step(); t += 86400; }
  assert.ok(alerts.some((a) => a.level === 'alert' || a.level === 'warn'), 'ten days with the bridge on the same stage and no word');
});

test('a call that never answers does not freeze the loop: a read fails the look, a send halts as uncertain, and the next look runs', async () => {
  const { withDeadlines, startStuckLoop } = await import('../fastbridge-lp/lib/stuck-wire.mjs');
  const never = () => new Promise(() => {});
  const deps = withDeadlines({ notes: never, verdicts: async () => ({}), book: async () => emptyBook, sell: never }, { readMs: 20, sendMs: 20 });
  const alerts = [];
  const mkLoop = (d, mem) => startStuckLoop({ cfg, stuckDeps: d, kv: { get: async () => mem.read().v, put: async (r) => { mem.set(r); } }, swapStore: { list: async () => [] }, log: () => {}, alert: (a) => alerts.push(a), setTimer: () => ({}), setEvery: () => ({}) });
  let state = {};
  const mem = { read: () => ({ v: state }), set: (r) => { state = r; } };
  const a = mkLoop(deps, mem);
  await a.go();
  assert.ok(alerts.some((x) => /look failed/.test(x.msg) && /notes did not answer/.test(x.error)), 'the hung read ends the look');
  await a.go();
  assert.equal(alerts.filter((x) => /look failed/.test(x.msg)).length, 2, 'the busy flag was cleared, so the next look ran');
  const b = mkLoop(withDeadlines({ notes: async () => [longNote('a', 100n * T)], verdicts: async () => ({}), book: async () => ({ decimals: 8, bestBid: 100, bestAsk: 100, asks: askBook.asks,
    bids: [{ id: 'bid', mine: false, auto: true, kind: 'preauth', unit: 100, amount: 100n * T, priceSats: 10000, fullAmount: 100n * T }] }), sell: never }, { readMs: 20, sendMs: 20 }), { read: () => ({ v: state }), set: (r) => { state = r; } });
  state = {};
  await b.go();
  assert.match(state.halted || '', /sell reply was lost or failed after send: sell did not answer/);
  assert.equal(state.pending.action, 'sell', 'the record of the send is kept');
});

test('my own listing is recognised whatever the spelling of the key: x-only, or upper case', async () => {
  const { fetchStuckBook } = await import('../fastbridge-lp/lib/stuck-live.mjs');
  const mine = '02' + 'ab'.repeat(32);
  for (const seller of [mine, mine.slice(2), mine.toUpperCase(), mine.slice(2).toUpperCase()]) {
    const replies = { 'preauth-sales': { sales: [{ kind: 'preauth', sale_id: 's', asset_id: 'aa', expiry: 999999, min_price_sats: 1000, asset_opening: { amount: '100000000' }, seller_pubkey: seller }] }, 'bid-intents': { bids: [] }, market: { listings: [] } };
    const got = await fetchStuckBook({ base: 'https://book.test', assetId: 'aa', network: 'mainnet', myPubHex: mine, nowSec: 1,
      fetchImpl: async (u) => ({ ok: true, json: async () => replies[Object.keys(replies).find((k) => u.includes(k))] }) });
    assert.equal(got.asks[0].mine, true, `seller ${seller.slice(0, 8)}…`);
  }
});

test('the loop learns which of its own notes are stuck from the regular bridge\'s preflight, with its own key, and reads no trace of its own', async () => {
  const asked = [];
  const tacit = { wallet: { pub }, bridgeUx: () => ({ preflight: async ({ note, walletPub }) => { asked.push({ note: `${note.txid}:${note.vout}`, walletPub });
    return { ok: false, steps: [{ name: 'trace', ok: false, tooLong: true, detail: 'over 256 hop(s) to the etch (max 256)' }] }; } }) };
  const live = makeStuckLive({ cfg, C: { btcAsset: 'aa' }, tacit, key: new Uint8Array(32), prims, btc: {}, inventory: { notes: async () => [] }, storage: storage(),
    fetchImpl: async (u) => { throw new Error(`the loop read ${u}`); } });
  const n = { txid: 'a'.repeat(64), vout: 0, amount: 100n * T };
  const v = await live.verdicts([n]);
  assert.equal(v[`${n.txid}:0`].cls, 'too long');
  assert.deepEqual(asked, [{ note: `${n.txid}:0`, walletPub: pub }]);
});
