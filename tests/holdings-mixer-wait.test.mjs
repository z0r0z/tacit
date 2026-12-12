// A holdings read waits for the mixer's pool registry (a refresh that verifies every pool leaf, several seconds) only on a page that needs it right after. A page without the
// mixer's controls (the front page, setHoldingsAwaitMixer(false)) reads its coins at once; a mixer withdrawal in some output's history still waits for the registry in its
// own check. The explorer here is a stub whose pool list stays unanswered until it is released.
//   node tests/holdings-mixer-wait.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import { tacit, P, scalar } from './lib/btc-sim.mjs';
import { bigintToBytes32 } from '../dapp/bulletproofs.js';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
tacit.wallet.priv = bigintToBytes32(scalar('wallet')); tacit.wallet.pub = P.wallet.pub;
const addr = tacit.wallet.address();
const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
let release = null, poolsAsked = 0;
globalThis.fetch = async (input) => {
  const url = String(input?.url ?? input);
  const p = url.replace(/^https?:\/\/[^/]+/, '').replace(/^\/chain/, '');
  if (p.startsWith('/pools?')) { poolsAsked++; return new Promise((r) => { release = () => r(json({ pools: [] })); }); }
  if (p.endsWith(`/address/${addr}/utxo`)) return json([]);
  throw new Error('offline test: ' + url);
};
const realNow = Date.now; let skew = 0; Date.now = () => realNow() + skew;
const later = (secs) => { skew += secs * 1000; };
const settledWithin = (p, ms) => Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), ms))]);

test('by default the read waits for the pool registry', async () => {
  const s = tacit.scanHoldings(true);
  assert.equal(await settledWithin(s, 1500), false, 'still waiting on the pool list');
  assert.equal(poolsAsked, 1);
  release();
  assert.equal(await settledWithin(s, 10_000), true, 'finished once the list came');
});

test('on a page that says it need not, the read does not wait; the refresh still runs', async () => {
  later(120);      // the registry is stale again
  tacit.setHoldingsAwaitMixer(false);
  const s = tacit.scanHoldings(true);
  assert.equal(await settledWithin(s, 10_000), true, 'finished with the pool list unanswered');
  assert.equal(poolsAsked, 2, 'the refresh was started all the same');
  release();
  tacit.setHoldingsAwaitMixer(true);
});

let passed = 0;
for (const [name, fn] of tests) { try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; } }
console.log(`\n${passed}/${tests.length} holdings mixer wait checks passed`);
process.exit(process.exitCode || 0);
