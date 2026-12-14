#!/usr/bin/env node
// A pile of burns that always fail must not stop the sweep reaching the others, and a burn naming another pool is left out.
// The chain reads and the check are stood in.
//   node tests/burndep-sweep-order.test.mjs
import assert from 'node:assert/strict';
import { sweepPendingBurnDeposits, autoSweepStrandedBurns, assetKey } from '../worker/src/index.js';
import { burnSweepOrder, mintsHere, burnsAwaitingBundle } from '../worker/src/pending-burns.js';

const id = (n) => n.toString(16).padStart(4, '0').repeat(16);
const OURS = '0x' + 'ab'.repeat(32), OTHER = '0x' + '22'.repeat(32);
const ASSET = id(9999);
const rec = (n, target = OURS) => ({ burnedTxid: id(n + 5000), burnedVout: 0, burnTxidDisplay: id(n), asset: '0x' + ASSET, target, height: n, completed: false });
const store = (records, extra = []) => {
  const m = new Map([
    ['reflection:scan:mainnet', JSON.stringify({ attestedHeight: 100, snapshot: { pendingDepositRecords: records } })],
    [assetKey('mainnet', ASSET), JSON.stringify({ etch_txid: id(7777), etch_vout: 0 })],
    ...extra,
  ]);
  return { m, async get(k, mode) { const v = m.has(k) ? m.get(k) : null; return v !== null && mode === 'json' ? JSON.parse(v) : v; }, async put(k, v) { m.set(k, v); } };
};
globalThis.fetch = async () => new Response('00'.repeat(20), { status: 200 });
console.log = ((log) => (...a) => { if (!String(a[0]).startsWith('[burn-autosweep]')) log(...a); })(console.log);
// The snapshot reader keeps a copy per network for a few seconds; each case moves the clock past it so it reads its own records.
const realNow = Date.now; let skew = 0; Date.now = () => realNow() + skew;
let n = 0; const ok = async (label, fn) => { skew += 3600_000; await fn(); n++; console.log('  PASS ', label); };

// Runs the real automatic pass tick by tick; `good` are the burns whose trace succeeds. Returns the tick each was registered at.
async function run(records, good, ticks) {
  const kv = store(records), done = new Map();
  const env = { REGISTRY_KV: kv, REFLECTION_CHAIN_BINDING: OURS, burnDepositCheckOffThread: async () => ({ status: 200, body: { admitted: true } }) };
  const build = async ({ noteTxid }) => {
    const r = records.find((x) => x.burnedTxid.match(/../g).reverse().join('') === noteTxid);
    if (!good.includes(r.burnTxidDisplay)) throw new Error('dangling lineage');
    return { bundle: { tag: r.burnTxidDisplay } };
  };
  const sweep = (e, net, opts) => sweepPendingBurnDeposits(e, net, { ...opts, build });
  for (let i = 0; i < ticks; i++) {
    kv.m.delete('reflection:burndep:autosweep-lease:mainnet');
    await autoSweepStrandedBurns(env, 'mainnet', { now: () => 1e12 + i * 300_000, tickIdx: i, sweep });
    for (const g of good) if (!done.has(g) && kv.m.has(`reflection:burndep:mainnet:${g}`)) done.set(g, i);
  }
  return { done, kv };
}
const many = (count) => Array.from({ length: count }, (_, i) => rec(i + 1));

await ok('the order takes unread burns oldest and newest by turns, then the longest unread', () => {
  assert.deepEqual(burnSweepOrder([1, 2, 3, 4, 5]), [1, 5, 2, 4, 3]);
  const at = { 1: 30, 3: 10 };
  assert.deepEqual(burnSweepOrder([1, 2, 3, 4], (x) => at[x]), [2, 4, 3, 1]);
  assert.deepEqual(burnSweepOrder([]), []);
});
await ok('the newest burn behind 200 failing ones is registered on the first pass', async () => {
  const records = many(201), good = [id(201)];
  assert.equal((await run(records, good, 3)).done.get(id(201)), 0);
});
await ok('one in the middle of the pile is reached too, within one turn through the list', async () => {
  const records = many(201), good = [id(101)];
  const at = (await run(records, good, 120)).done.get(id(101));
  assert.ok(at !== undefined && at <= 101, `registered at tick ${at}`);
});
await ok('the turn is kept in the store, so another process carries on from it', async () => {
  const records = many(9);
  const kv = store(records); const asked = [];
  const sweep = (e, net, opts) => sweepPendingBurnDeposits(e, net, { ...opts, build: async ({ noteTxid }) => { asked.push(noteTxid); throw new Error('no'); } });
  for (let i = 0; i < 4; i++) {
    kv.m.delete('reflection:burndep:autosweep-lease:mainnet');
    await autoSweepStrandedBurns({ REGISTRY_KV: kv }, 'mainnet', { now: () => 1e12 + i * 300_000, tickIdx: 1, sweep });
  }
  assert.equal(asked.length, 8);
  assert.equal(new Set(asked).size, 8);
  assert.equal(Object.keys(JSON.parse(kv.m.get('reflection:burndep-seen:mainnet'))).length, 8);
});
await ok('stored registrations are checked in turn, not the same two each time', async () => {
  const records = many(6);
  const kv = store(records, records.map((r) => [`reflection:burndep:mainnet:${r.burnTxidDisplay}`, JSON.stringify({ tag: r.burnTxidDisplay })]));
  const checked = [];
  const env = { REGISTRY_KV: kv, burnDepositCheckOffThread: async (net, body) => { checked.push(body.bundle.tag); return { status: 200, body: { admitted: true } }; } };
  for (let i = 0; i < 3; i++) {
    kv.m.delete('reflection:burndep:autosweep-lease:mainnet');
    await autoSweepStrandedBurns(env, 'mainnet', { now: () => 1e12 + i * 3600_000, tickIdx: 0 });
  }
  assert.equal(new Set(checked).size, 6);
});
await ok('a burn naming another pool is not built, and not counted as awaiting', async () => {
  const records = [rec(1, OTHER), rec(2), rec(3, OTHER)];
  const r = await sweepPendingBurnDeposits({ REGISTRY_KV: store(records), REFLECTION_CHAIN_BINDING: OURS }, 'mainnet', { maxCount: 3, build: async () => { throw new Error('no'); } });
  assert.deepEqual(r.looked, [id(2)]);
  assert.deepEqual(burnsAwaitingBundle(records, [], OURS), { count: 1, oldestHeight: 2 });
});
await ok('without a readable binding nothing is ruled out', () => {
  for (const b of [null, undefined, '', 'not-a-binding']) assert.equal(mintsHere(rec(1, OTHER), b), true);
  assert.equal(mintsHere({ ...rec(1), target: undefined }, OURS), true);
  assert.equal(mintsHere(rec(1), OURS.toUpperCase().replace('0X', '0x')), true);
});
console.log(`\n${n} passed`);
process.exit(0);
