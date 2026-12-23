// The chain-of-custody walk (worker/src/tac-ancestry.js) must answer within the time its caller gives it.
//
// A history can be wide as well as deep: one mainnet transfer merges 35 notes, each with a lineage of
// its own, and every hop is an explorer read and a range proof. The walk had no time limit, so a Bitcoin vote citing a note
// below that transfer never got an answer (the Govern page said "Voting…" for good) and the request held the service
// meanwhile; POST /outpoints/classify hung the same way, since its deadline was only checked between walks.
// Now a walk reads no new hop after its deadline and says so; what it verified is kept, so the next ask gets further.
// The fixture is real mainnet data: a pool exit and the transfer that spends it (two hops).
//   node --test tests/tac-ancestry-deadline.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { verifyTacAncestry, ancestryOutOfTime, CANONICAL_TAC_ASSET_ID_HEX } from '../worker/src/index.js';

const FX = JSON.parse(readFileSync(new URL('./fixtures/pool-exit-lineage-2026-11-29.json', import.meta.url), 'utf8'));
const X = FX.exit, C = FX.child;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// A clock the test moves: every transaction read costs `txCost` ms of it.
let clock, txCost, asked;
const realFetch = globalThis.fetch, realNow = Date.now;
test.before(() => {
  Date.now = () => clock;
  globalThis.fetch = async (input) => {
    const u = String(input?.url ?? input);
    if (/\/btc-pool\/exit\/[0-9a-f]{64}\/\d+$/.test(u)) return json(FX.record);
    const m = u.match(/\/tx\/([0-9a-f]{64})$/);
    if (m && FX.txs[m[1]]) { asked.push(m[1]); clock += txCost; return json(FX.txs[m[1]]); }
    return new Response('not found', { status: 404 });
  };
});
test.after(() => { globalThis.fetch = realFetch; Date.now = realNow; });
const reset = (cost = 0) => { clock = 1_800_000_000_000; txCost = cost; asked = []; };

function kv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    store,
    async get(k, type) { const v = store.get(k); return v === undefined ? null : type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { store.set(k, v); },
  };
}
const kept = (k) => [...k.store.keys()].filter((x) => x.startsWith('tacanc:'));
const mkEnv = (REGISTRY_KV) => ({ MAINNET_API: 'https://stub.test/api', REGISTRY_KV });
const walk = (env, txid, vout, opts) => verifyTacAncestry(env, txid, vout, 'mainnet', opts);

test('a walk whose deadline has already passed does one hop and stops: it says so, and keeps no verdict', async () => {
  reset();
  const k = kv();
  const r = await walk(mkEnv(k), C, 0, { deadline: clock - 1 });
  assert.equal(r.ok, false);
  assert.match(r.reason, new RegExp(`^input ${X}:0: ancestry walk ran out of time`));
  assert.equal(ancestryOutOfTime(r), true);
  assert.deepEqual(asked, [C], 'the first hop is read whatever the time (every ask gets further), and nothing after it');
  assert.deepEqual(kept(k), [], 'out of time is not a verdict about the transaction');
});

test('a deadline that passes mid-walk stops it at the next hop, and the hop above says why', async () => {
  reset(10_000);                                   // each read costs 10 s
  const k = kv();
  const r = await walk(mkEnv(k), C, 0, { deadline: clock + 5_000 });
  assert.equal(r.ok, false);
  assert.match(r.reason, new RegExp(`^input ${X}:0: ancestry walk ran out of time`));
  assert.equal(ancestryOutOfTime(r), true, 'out of time is read through the hops above it');
  assert.deepEqual(asked, [C], 'the transfer was read, its input was not');
  assert.deepEqual(kept(k), [], 'nothing is kept as a no');
});

test('what a walk verified is kept, so the next ask finishes on the same budget', async () => {
  reset(10_000);
  const k = kv();
  // first ask: the exit alone fits
  assert.equal((await walk(mkEnv(k), X, 0, { deadline: clock + 5_000 })).ok, true);
  assert.ok(kept(k).includes(`tacanc:mainnet:${X}:0`));
  // second ask: the transfer is read (the budget is gone after it), and the exit below is served from what was kept
  asked = [];
  const r = await walk(mkEnv(k), C, 0, { deadline: clock + 5_000 });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.assetIdHex, CANONICAL_TAC_ASSET_ID_HEX);
  assert.deepEqual(asked, [C], 'a kept hop is not read again and does not count against the deadline');
  assert.ok(kept(k).includes(`tacanc:mainnet:${C}:0`));
});

test('a caller that gives no deadline gets a default one; null walks to the end', async () => {
  reset(30_000);                                   // each read costs 30 s: past the default after one
  const k = kv();
  const r = await walk(mkEnv(k), C, 0);
  assert.equal(ancestryOutOfTime(r), true, 'no route can be held by one walk');
  reset(30_000);
  const whole = await walk(mkEnv(kv()), C, 0, { deadline: null });
  assert.equal(whole.ok, true, whole.reason);
});

test('a verdict that is only "ran out of time" or a failed lookup is walked again when found kept, under a mint too', async () => {
  for (const reason of [
    `input ${X}:0: ancestry walk ran out of time — the hops verified so far are kept, ask again`,
    `T_MINT etch ancestor: fetch ${X} failed: HTTP 502`,
    `T_MINT etch ancestor: ancestry walk ran out of time — the hops verified so far are kept, ask again`,
  ]) {
    reset();
    const k = kv({ [`tacanc:mainnet:${C}:0`]: { ok: false, reason } });
    const r = await walk(mkEnv(k), C, 0, { deadline: null });
    assert.equal(r.ok, true, `${reason} -> ${r.reason}`);
  }
});

test('ancestryOutOfTime is only that: other failures and successes are not it', () => {
  assert.equal(ancestryOutOfTime({ ok: true }), false);
  assert.equal(ancestryOutOfTime({ ok: false, reason: 'kernel signature invalid' }), false);
  assert.equal(ancestryOutOfTime({ ok: false, reason: `input ${X}:0: fetch ${X} failed: HTTP 502` }), false);
  assert.equal(ancestryOutOfTime(null), false);
});
