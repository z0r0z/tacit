// How the daemon starts the stuck TAC loop (fastbridge-lp/lib/stuck-wire.mjs, called by server.mjs): enabled in a standard TAC provider it is built and scheduled,
// bound to the TAC asset; a pair provider must name its TAC and can never get the sats asset in its place. Fakes only: no network, no keys, nothing sent.
//   node --test tests/fastbridge-lp-stuck-daemon-wiring.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stuckDepsFor, stuckTacAsset, startStandardStuckLoop } from '../fastbridge-lp/lib/stuck-wire.mjs';
import { makeStuckLoop } from '../fastbridge-lp/lib/stuck-loop.mjs';
import { NOW, stuckCfg, memory, askBook, note } from './_stuck-fixtures.mjs';
import { wireAutomation } from '../fastbridge-lp/lib/automation-wire.mjs';
import { pairConfig } from '../fastbridge-lp/lib/pair.mjs';
import { SATS_ASSET } from '../dapp/fastbridge-pair.js';

const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const stuckLoop = { mode: 'on', floorUnit: 100, maxBuyUnit: 110, everySecs: 120, bookBase: 'https://book.invalid' };
const pub = Uint8Array.from([2, ...Array(32).fill(1)]);
const prims = { wallet: { pub }, p2wpkhScript: () => new Uint8Array([0, 20, ...Array(20).fill(7)]) };
const storage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), flush() {} }; };
const holding = (txid) => ({ utxo: { txid, vout: 0, value: 546, status: { confirmed: true } }, amount: '100', blinding: '1' });
const tacitWith = () => ({
  wallet: {},
  scanHoldings: async () => new Map([[TAC, { utxos: [holding('11'.repeat(32))] }], [SATS_ASSET, { utxos: [holding('22'.repeat(32))] }]]),
});
const base = (C, extra = {}) => ({ C, tacit: tacitWith(), key: new Uint8Array(32), prims, btc: {}, network: 'mainnet', storage: storage(), ...extra });
const timers = () => { const t = { once: [], every: [] }; return { t, setTimer: (f, ms) => { t.once.push(ms); return {}; }, setEvery: (f, ms) => { t.every.push(ms); return {}; } }; };

test('a standard TAC provider with the loop on builds it, binds the TAC asset and schedules it', async () => {
  const C = { btcAsset: TAC, evmAsset: '0x' + TAC, stuckLoop };
  const d = await stuckDepsFor(base(C));
  assert.ok(d && typeof d.bridgeHome === 'function' && typeof d.buy === 'function');
  const ns = await d.notes();
  assert.deepEqual(ns.map((n) => n.txid), ['11'.repeat(32)], 'only the TAC notes are the loop\'s inventory');
  assert.ok(ns.every((n) => n.assetId === TAC));
  const tm = timers();
  const started = await startStandardStuckLoop({ ...base(C), data: mkdtempSync(join(tmpdir(), 'stuck-wire-')), swapStore: { list: async () => [] }, log: () => {}, alert: () => {}, ...tm });
  assert.ok(started && typeof started.go === 'function' && started.loop);
  assert.deepEqual(tm.t.once, [25000]);
  assert.deepEqual(tm.t.every, [120000]);
});

test('off, or a dry run of the daemon, starts nothing and never loads the live adapters', async () => {
  const tm = timers();
  let loaded = 0;
  const loadLive = async () => { loaded++; return (await import('../fastbridge-lp/lib/stuck-live.mjs')).makeStuckLive; };
  for (const extra of [{}, { dry: true }]) {
    const C = { btcAsset: TAC, stuckLoop: { ...stuckLoop, mode: extra.dry ? 'on' : 'off' } };
    assert.equal(await startStandardStuckLoop({ ...base(C, extra), data: tmpdir(), swapStore: { list: async () => [] }, log: () => {}, alert: () => {}, loadLive, ...tm }), null);
  }
  assert.deepEqual([tm.t.once, tm.t.every], [[], []]);
  assert.equal(loaded, 0, 'stuck-live.mjs (and the dapp bridge code it pulls in) is not imported while the loop is off');
  assert.ok(await stuckDepsFor({ ...base({ btcAsset: TAC, stuckLoop }), loadLive }));
  assert.equal(loaded, 1, 'and is loaded once it is on');
});

test('the wiring modules import no live adapter at load time', () => {
  for (const f of ['stuck-wire.mjs', 'automation-wire.mjs']) {
    const src = readFileSync(new URL(`../fastbridge-lp/lib/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /^import[^;]*stuck-live/m, `${f} imports stuck-live.mjs statically`);
  }
});

test('the standard provider\'s loop and its reverse side do not share the process wallet', async () => {
  await assert.rejects(() => stuckDepsFor(base({ btcAsset: TAC, stuckLoop }, { reverseOn: true })), /reverse side/);
});

test('a pair provider must name its TAC asset: its own asset is sats and is never substituted', async () => {
  const pair = (extra) => pairConfig({ pair: 'btc-eth', quote: {}, stuckLoop: { ...stuckLoop, ...extra } });
  assert.equal(pair({}).btcAsset, SATS_ASSET, 'the pair config really does swap in the sats asset');
  await assert.rejects(() => stuckDepsFor(base(pair({}), { pair: true })), /stuckLoop\.tacAsset .* required/);
  await assert.rejects(() => stuckDepsFor(base(pair({ tacAsset: SATS_ASSET }), { pair: true })), /sats asset/);
  await assert.rejects(() => stuckDepsFor(base(pair({ tacAsset: 'abcd' }), { pair: true })), /required/);
  const d = await stuckDepsFor(base(pair({ tacAsset: '0x' + TAC.toUpperCase() }), { pair: true }));
  const ns = await d.notes();
  assert.deepEqual(ns.map((n) => n.txid), ['11'.repeat(32)]);
  assert.ok(ns.every((n) => n.assetId === TAC));
});

test('a standard provider cannot name a different asset than its own', () => {
  assert.equal(stuckTacAsset({ btcAsset: TAC }), TAC);
  assert.throws(() => stuckTacAsset({ btcAsset: TAC, stuckLoop: { tacAsset: 'ab'.repeat(32) } }), /btcAsset/);
  assert.throws(() => stuckTacAsset({ btcAsset: SATS_ASSET }), /sats asset/);
});

test('the pair upkeep refuses to start the loop without its adapters', async () => {
  const C = pairConfig({ pair: 'btc-eth', quote: {}, stuckLoop: { ...stuckLoop, tacAsset: TAC } });
  const args = { C, key: new Uint8Array(32), prims, btc: {}, tacit: {}, ux: {}, evm: {}, service: {}, swapStore: { list: async () => [] }, quoteStore: {}, rside: null, rateFeed: {}, poolTurn: (f) => f(), data: mkdtempSync(join(tmpdir(), 'stuck-wire-')), keccak256: () => {}, log: () => {}, alert: () => {}, setLean: () => {}, env: {} };
  await assert.rejects(() => wireAutomation({ ...args, stuckDeps: null }), /not wired/);
});

test('what the loop shows in a pair provider\'s public /info is counts and the mode, never an open listing\'s outpoint, sale id or price', async () => {
  const n = note('a'), m = memory();
  const loop = makeStuckLoop({ cfg: stuckCfg(), ...m, now: () => NOW, notes: async () => [n], verdicts: async () => ({}), book: async () => askBook,
    list: async () => ({ id: 'sale-secret', saleId: 'sale-secret' }), reconcileOpen: async () => ({ status: 'waiting' }) });
  assert.equal((await loop.step()).did, 'list');
  await loop.step();
  const shown = JSON.stringify(loop.info());
  assert.equal(loop.info().open, 1);
  for (const secret of ['sale-secret', n.txid, String(m.read().open[0].sats)]) assert.ok(!shown.includes(secret), `/info shows ${secret.slice(0, 12)}`);
});
