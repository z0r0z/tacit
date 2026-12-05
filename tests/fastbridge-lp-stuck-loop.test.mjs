import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classOfVerdict, holdingsOver, makeStuckLoop, planTick, stuckLoopConfig } from '../fastbridge-lp/lib/stuck-loop.mjs';
import { fetchStuckBook, makeStuckLive, verdictFromCheck } from '../fastbridge-lp/lib/stuck-live.mjs';
import { buildBook } from '../dapp/btc-book.js';

const note = (id, amount = 100n * 100_000_000n, verdict = { cls: 'too long' }) => ({ txid: id.repeat(64), vout: 0, amount, verdict });
const cfg = stuckLoopConfig({ stuckLoop: { mode: 'dry', floorUnit: 100, maxBuyUnit: 110, minRecoverBps: 8000, maxOpen: 1, maxPerTickTac: 100, maxPerDayTac: 200, bookBase: 'https://api.tacit.finance' } }, {});
const bid = (unit = 100, amount = 100n * 100_000_000n) => ({ id: 'bid', mine: false, auto: true, kind: 'preauth', unit, amount, priceSats: 10000, fullAmount: amount });
const ask = (unit = 100, amount = 100n * 100_000_000n) => ({ id: 'ask', mine: false, instant: true, whole: false, kind: 'preauth', unit, amount, sats: 10000, fullAmount: amount, fullSats: 10000, minTake: 1n * 100_000_000n });
const book = (bids = [bid()], asks = [ask()]) => ({ decimals: 8, bids, asks, bestBid: bids[0]?.unit ?? null, bestAsk: asks[0]?.unit ?? null });

assert.equal(classOfVerdict({ cls: 'bridgeable' }), 'clean');
assert.equal(classOfVerdict({ cls: 'too long' }), 'long');
assert.equal(classOfVerdict({ cls: 'other', through: 'shielded' }), 'pool-exit');
assert.equal(classOfVerdict({ cls: 'other', why: 'opcode 0x6d' }), 'pool-exit');
assert.equal(classOfVerdict({ cls: 'other' }), 'other-unprovable');
assert.equal(classOfVerdict({ cls: 'unknown', why: 'network' }), 'unread');
assert.equal(classOfVerdict({ cls: 'unknown', why: 'rate limit exceeded' }), 'unread', 'no verdict is not a long history, whatever its message');
// the bridge's own preflight answer (dapp/bridge-in.js checkNote) for one of the provider's own notes
const pf = (...steps) => ({ ok: false, pf: { steps } });
assert.equal(verdictFromCheck({ ok: true, pf: { path: 'reflected', steps: [] } }).cls, 'bridgeable');
assert.equal(classOfVerdict(verdictFromCheck(pf({ name: 'cap', ok: true }, { name: 'trace', ok: false, detail: 'over 256 hop(s) to the etch (max 256)', tooLong: true }))), 'long');
assert.equal(classOfVerdict(verdictFromCheck(pf({ name: 'trace', ok: false, unprovable: true, through: 'shielded' }))), 'pool-exit');
assert.equal(classOfVerdict(verdictFromCheck(pf({ name: 'trace', ok: false, unprovable: true, through: 'pool' }))), 'other-unprovable');
for (const name of ['source-lookup', 'source-ownership', 'reflection', 'not-tracked', 'old-leaf', 'bound', 'fee-estimate', 'mara-rates']) {
  assert.equal(classOfVerdict(verdictFromCheck(pf({ name, ok: false, detail: 'provenance exceeded maxDepth (256)' }))), 'unread', `${name}: a refusal that is not about the note's history is no verdict`);
}
assert.equal(classOfVerdict(verdictFromCheck(pf({ name: 'trace', ok: false, reading: true }))), 'unread', 'a history still being read is no verdict');
{
  const replies = {
    'preauth-sales': { sales: [{ kind: 'preauth', sale_id: 's', asset_id: 'aa', expiry: 999999, min_price_sats: 1000, asset_opening: { amount: '100000000' }, seller_pubkey: 'other' }] },
    'bid-intents': { bids: [] }, market: { listings: [] },
  };
  const got = await fetchStuckBook({ base: 'https://book.test', assetId: 'aa', network: 'mainnet', nowSec: 1, fetchImpl: async (u) => ({ ok: true, json: async () => replies[Object.keys(replies).find((k) => u.includes(k))] }) });
  assert.equal(got.asks.length, 1); assert.equal(got.bestAsk, 1000);
}
{
  const calls = [], pub = Uint8Array.from([2, ...new Array(32).fill(1)]), spk = Uint8Array.from([0, 20, ...new Array(20).fill(7)]), txid = 'd'.repeat(64);
  const storageMap = new Map(), storage = { getItem: (k) => storageMap.get(k) ?? null, setItem: (k, v) => storageMap.set(k, v), flush() {} };
  const tacit = { wallet: { pub, address: () => 'bc1test' },
    publishPreauthSale: async (x) => { calls.push(['list', x]); return { sale_id: '1'.repeat(32) }; }, cancelPreauthSale: async (x) => calls.push(['cancel', x]),
    takePreauthSale: async (x) => { calls.push(['buy', x]); return { reveal_txid: txid }; }, fulfilBidIntent: async (x) => { calls.push(['sell', x]); return { offer: { intent_id: 'offer' } }; },
  };
  const live = makeStuckLive({ cfg, C: { btcAsset: 'aa' }, tacit, key: new Uint8Array(32), prims: { wallet: { pub }, p2wpkhScript: () => spk },
    btc: { outspend: async () => txid, fetchTx: async () => ({ status: { confirmed: true }, vout: [{ value: 10000, scriptpubkey: Buffer.from(spk).toString('hex') }] }) },
    inventory: { notes: async () => [] }, storage,
  });
  const listed = await live.list({ note: { txid: 'a'.repeat(64), vout: 0, amount: 100n * 100_000_000n, blinding: 1n }, sats: 10000, unit: 100 });
  await live.cancel({ listing: listed });
  const bought = await live.buy({ plan: { fills: [{ sats: 10000, amount: 100n * 100_000_000n, ask: { kind: 'preauth', raw: { sale_id: '2'.repeat(32) } } }] } });
  const sold = await live.sell({ note: { txid: 'b'.repeat(64), vout: 0, amount: 100n * 100_000_000n, blinding: 1n }, plan: { fills: [{ sats: 10000, amount: 100n * 100_000_000n, bid: { raw: { bid_id: 'bid' } } }] } });
  assert.equal(bought.note.txid, txid); assert.equal(sold.pending, true); assert.equal((await live.reconcile({ action: 'sell', ref: sold.ref })).status, 'filled');
  assert.deepEqual(calls.map((x) => x[0]), ['list', 'cancel', 'buy', 'sell']);
}

assert.equal(planTick({ cfg, notes: [note('a', undefined, { cls: 'bridgeable' })], book: book() }).action, 'bridge-home');
assert.equal(planTick({ cfg, notes: [note('a', undefined, { cls: 'unknown' })], book: book() }).action, 'nothing');
assert.notEqual(planTick({ cfg, notes: [note('a')], book: book([bid(99)]) }).action, 'sell', 'bid below floor is not taken');
assert.equal(planTick({ cfg, notes: [note('a')], book: book([bid(100)], []) }).action, 'hold', 'no buyback liquidity fails recovery');
assert.equal(planTick({ cfg, notes: [note('a')], book: book(), state: { open: [{ id: 'x', at: 0 }] }, now: 99999 }).action, 'cancel');
assert.equal(planTick({ cfg, notes: [note('a')], book: book(), state: { open: [{ id: 'x', at: 99999 }] }, now: 100000 }).action, 'cap');
assert.equal(planTick({ cfg, notes: [note('a')], book: book(), state: { day: 1, daySold: String(200n * 100_000_000n) }, now: 86401 }).action, 'cap');
assert.equal(planTick({ cfg, notes: [note('a'), note('b')], book: book(), busy: new Set([`${'a'.repeat(64)}:0`]) }).note.txid, 'b'.repeat(64), 'pair mode skips only busy notes');
{
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/btc-book-tac-2026-09-29.json', import.meta.url), 'utf8'));
  const captured = buildBook({ ...fixture, nowSec: fixture.captured_at });
  const thinCfg = stuckLoopConfig({ stuckLoop: { mode: 'dry', floorUnit: 180, maxBuyUnit: 250, minRecoverBps: 8000, maxOpen: 1, maxPerTickTac: 1000, maxPerDayTac: 5000, bookBase: 'https://api.tacit.finance' } }, {});
  const p = planTick({ cfg: thinCfg, notes: [note('c')], book: captured });
  assert.notEqual(p.action, 'sell', 'captured thin book does not pretend a 100 TAC note cleared');
}

const mem = () => { let x = null; return { load: async () => x, save: async (v) => { x = structuredClone(v); }, get: () => x }; };
const loopDeps = (overrides = {}) => ({
  notes: async () => [note('a')], verdicts: async () => ({}), book: async () => book(), ...overrides,
});
{
  const scenarios = [
    ['sell', {}, {}],
    ['list', {}, { book: async () => book([], [ask()]) }],
    ['cancel', { open: [{ id: 'old', at: 0 }] }, { now: () => cfg.listingTtlSecs + 1 }],
    ['buy', { proceedsSats: 10000 }, {}],
    ['bridge-home', {}, { notes: async () => [note('a', undefined, { cls: 'bridgeable' })] }],
  ];
  for (const [action, initial, overrides] of scenarios) {
    const m = mem(), calls = [], alerts = [];
    await m.save(initial);
    const sends = Object.fromEntries(['sell', 'list', 'cancel', 'buy', 'bridgeHome'].map((name) => [name, async () => calls.push(name)]));
    const loop = makeStuckLoop({ cfg, load: m.load, save: m.save, ...loopDeps(overrides), ...sends, alert: (x) => alerts.push(x) });
    const r = await loop.step();
    assert.equal(r.did, 'dry'); assert.equal(r.plan.action, action); assert.deepEqual(calls, [], `dry ${action} sends nothing`);
    assert.deepEqual(alerts.map((x) => x.msg), [`stuck loop (dry): would ${action}`]);
  }
}
{
  const m = mem(), on = { ...cfg, mode: 'on' }, cancelled = [];
  await m.save({ open: [{ id: 'old', at: 0 }] });
  const loop = makeStuckLoop({ cfg: on, load: m.load, save: m.save, ...loopDeps(), now: () => cfg.listingTtlSecs + 1, cancel: async (p) => { cancelled.push(p.listing.id); return {}; } });
  const r = await loop.step();
  assert.equal(r.did, 'cancel'); assert.deepEqual(cancelled, ['old']); assert.deepEqual(m.get().open, []);
}
{
  const m = mem(), on = { ...cfg, mode: 'on' }, calls = [];
  const loop = makeStuckLoop({ cfg: on, load: m.load, save: m.save, ...loopDeps({ notes: async () => [note('a', undefined, { cls: 'bridgeable' })] }), bridgeHome: async () => { calls.push('bridge-home'); throw Object.assign(new Error(`fee rate is over ${cfg.maxFee}`), { wait: true }); } });
  assert.equal((await loop.step()).did, 'wait'); assert.equal(m.get().halted, undefined);
  assert.equal((await loop.step()).did, 'wait'); assert.equal(calls.length, 2, 'high fee is retried next tick');
}
{
  const m = mem(), on = { ...cfg, mode: 'on' };
  const loop = makeStuckLoop({ cfg: on, load: m.load, save: m.save, ...loopDeps({ notes: async () => [note('a', undefined, { cls: 'bridgeable' })] }), bridgeHome: async () => { throw Object.assign(new Error('note is not accepted'), { preflight: true }); } });
  const r = await loop.step();
  assert.equal(r.did, 'halted'); assert.match(r.why, /bridge-home preflight refused: note is not accepted/); assert.equal(m.get().pending, null);
}
{
  const scenarios = [
    ['sell', {}, {}],
    ['list', {}, { book: async () => book([], [ask()]) }],
    ['cancel', { open: [{ id: 'old', at: 0 }] }, { now: () => cfg.listingTtlSecs + 1 }],
    ['buy', { proceedsSats: 10000 }, {}],
    ['bridge-home', {}, { notes: async () => [note('a', undefined, { cls: 'bridgeable' })] }],
  ];
  for (const [action, initial, overrides] of scenarios) {
    const m = mem(), on = { ...cfg, mode: 'on' }; await m.save(initial);
    const loop = makeStuckLoop({ cfg: on, load: m.load, save: m.save, ...loopDeps(overrides) });
    const r = await loop.step();
    assert.equal(r.did, 'halted'); assert.equal(r.why, `no ${action} sign/broadcast adapter`);
  }
}
{
  let touched = 0;
  const off = { ...cfg, mode: 'off' };
  const loop = makeStuckLoop({ cfg: off, load: async () => { touched++; }, save: async () => { touched++; }, ...loopDeps({ notes: async () => { touched++; return []; } }), sell: async () => { touched++; } });
  assert.equal((await loop.step()).did, 'off'); assert.equal(touched, 0, 'off does not read state or call adapters');
  assert.throws(() => stuckLoopConfig({}, { FB_LP_STUCK_LOOP: 'invalid' }), /off, dry, or on/);
}
{
  const m = mem(), on = { ...cfg, mode: 'on' }, seen = [];
  const loop = makeStuckLoop({ cfg: on, load: m.load, save: async (v) => { await m.save(v); seen.push(v.pending?.action || 'saved'); }, notes: async () => [note('a')], verdicts: async () => ({}), book: async () => book(), sell: async () => { assert.equal(m.get().pending.action, 'sell', 'persisted before send'); throw new Error('timeout'); } });
  assert.equal((await loop.step()).did, 'halted'); assert.match(m.get().halted, /reply was lost/);
  assert.equal((await loop.step()).did, 'halted', 'does not double-send after uncertainty');
}
{
  const m = mem(), on = { ...cfg, mode: 'on' };
  const loop = makeStuckLoop({ cfg: on, load: m.load, save: m.save, notes: async () => [note('a')], verdicts: async () => ({}), book: async () => book(), sell: async () => ({ fillUnit: 99, sats: 10000 }) });
  assert.equal((await loop.step()).did, 'halted'); assert.match(m.get().halted, /below floor/);
}
{
  const m = mem(), on = { ...cfg, mode: 'on' }; let sent = 0, checks = 0, books = 0;
  const loop = makeStuckLoop({ cfg: on, load: m.load, save: m.save, notes: async () => [note('a')], verdicts: async () => ({}), book: async () => (++books === 1 ? book() : book([bid()], [])),
    sell: async () => { sent++; return { pending: true, ref: { txid: 'a'.repeat(64), vout: 0 } }; },
    reconcile: async () => (++checks === 1 ? { status: 'waiting' } : { status: 'filled', sats: 10000, fillUnit: 100 }),
  });
  assert.equal((await loop.step()).did, 'pending'); assert.equal(sent, 1);
  assert.equal((await loop.step()).did, 'pending'); assert.equal(sent, 1, 'a claimed bid is not sent twice while payment is unknown');
  assert.equal((await loop.step()).did, 'hold-proceeds'); assert.equal(m.get().proceedsSats, 10000);
}
{
  const m = mem(), on = { ...cfg, mode: 'on' }; await m.save({ open: [{ id: 'sale', txid: 'a'.repeat(64), vout: 0, amount: String(100n * 100_000_000n), expectedSats: 10000, at: 1 }], day: 0, daySold: '0' });
  const loop = makeStuckLoop({ cfg: on, load: m.load, save: m.save, notes: async () => [], verdicts: async () => ({}), book: async () => book([], []), reconcileOpen: async () => ({ status: 'filled', sats: 10000, fillUnit: 100 }) });
  assert.equal((await loop.step()).did, 'hold-proceeds'); assert.equal(m.get().open.length, 0); assert.equal(m.get().proceedsSats, 10000);
}
{
  const lag = holdingsOver({ loop: true, homeSuccess: 0 });
  const ok = holdingsOver({ loop: true, homeSuccess: 1 });
  assert.ok(Math.abs(lag.ethereumLendable - 9272.1) < 1e-9); assert.ok(Math.abs(lag.cleanBitcoinAwaitingHome - 697.9) < 1e-9);
  assert.ok(Math.abs(ok.ethereumLendable - 9970) < 1e-9); assert.ok(Math.abs(ok.boughtAndMintedHome - 697.9) < 1e-9);
  assert.ok(Math.abs(holdingsOver({ loop: false }).stuckBitcoin - 697.9) < 1e-9);
}

assert.throws(() => stuckLoopConfig({ stuckLoop: { mode: 'on' } }, {}), /floorUnit/);
assert.throws(() => stuckLoopConfig({}, { FB_LP_STUCK_LOOP: 'yes' }), /off, dry, or on/);
console.log('fastbridge-lp stuck loop tests: ok');
