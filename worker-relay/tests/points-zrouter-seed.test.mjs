// The first run of a chain's zRouter scan: with ZROUTER_START_BLOCK_<chain> set (a service that starts after its program's first day) the cursor is seeded one
// block before it, so the swaps since are read; unset, or a seed ahead of the chain, it starts at the head as before. The function is cut from the indexer
// (which runs on import) and run against a fake store and chain.
//   node --test tests/points-zrouter-seed.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/points-indexer.js', import.meta.url), 'utf8');
const a = src.indexOf('async function scanZRouterCycle(');
const b = src.indexOf('const from = cursorBlock + 1n;', a);
assert.ok(a > 0 && b > a, 'the cursor start is where this test expects it');
const body = src.slice(a, b);
const run = (starts, cursor, tip = 1000n) => {
  const saved = [];
  const store = { loadZrouterCursor: () => cursor, saveZrouterCursor: (blk, id) => saved.push([blk, id]) };
  const client = { getBlockNumber: async () => tip + 12n };
  const f = new Function('CFG', 'capToBoostCoverage', `${body.replace('async function scanZRouterCycle(', 'return async function scanZRouterCycle(')} const from = cursorBlock + 1n; return { from }; }`)(
    { pointsConfirmations: 12, zrouterStartBlocks: starts }, (x) => x);
  return f(store, { chainId: 1, client }).then((r) => ({ saved, r }));
};
test('no seed: the first run starts at the confirmed head', async () => {
  const { saved, r } = await run({ 1: 0 }, null);
  assert.deepEqual(saved, [[1000n, 1]]); assert.equal(r, undefined);
});
test('a seed: the cursor is one block before it, so the scan reads from it', async () => {
  const { saved } = await run({ 1: 900 }, null);
  assert.deepEqual(saved, [[899n, 1]]);
});
test('a seed ahead of the chain is ignored', async () => {
  const { saved } = await run({ 1: 5000 }, null);
  assert.deepEqual(saved, [[1000n, 1]]);
});
test('a stored cursor is never moved by a seed', async () => {
  const { saved, r } = await run({ 1: 900 }, 950n);
  assert.deepEqual(saved, []); assert.deepEqual(r, { from: 951n });
});
