// The pool sync worker reads history from the chain's logs alone (feed: false): it has no route of the page's for keeper requests.
//   node tests/r2-misc-sync-worker-feed.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../dapp/evm-pool-sync-worker.js', import.meta.url), 'utf8');
const made = src.match(/makeEvmPoolWallet\(\{[^}]*\}/g) || [];
assert.ok(made.length >= 1, 'the worker makes a wallet');
for (const m of made) assert.match(m, /\bfeed:\s*false\b/, 'every wallet the worker makes is told not to read the keeper feed');
assert.doesNotMatch(src, /\bfetch\(/, 'the worker makes no fetch of its own');
console.log('r2-misc-sync-worker-feed: all checks passed');
