// A swap's ETH counts by the fee its pool charges (POINTS_SWAP_FEE_WEIGHT: src/lib/points-engagement.js, lib/pool-swap-input.js, and the
// store's fee_weight column): a pool charging at least the reference counts in full, a cheaper one in proportion to its fee, a pool whose fee is
// not known counts in full, a failed read is never taken for a cheap pool, and days before the rule starts are scored as they were.
//   node worker-relay/tests/points-fee-weight.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/lib/points-store.js';
import { feeWeight, feeWeightOfLegs, readPoolFeePpm } from '../src/lib/pool-swap-input.js';
import { parseSwapFeeWeight, swapFeeRefForDay } from '../src/lib/points-engagement.js';

const ok = (m) => console.log('ok -', m);
const ETH = 10n ** 18n;

{
  assert.equal(feeWeight(100, 500), 0.2, 'a 0.01% pool against 0.05%: a fifth');
  assert.equal(feeWeight(500, 500), 1);
  assert.equal(feeWeight(3000, 500), 1, 'a dearer pool counts in full, never more');
  assert.equal(feeWeight(null, 500), 1, 'a pool whose fee is not known counts in full');
  assert.equal(feeWeight(100, 0), 1, 'with no reference nothing is weighed');
  assert.equal(feeWeight(100, undefined), 1);
  ok('a pool at or above the reference fee counts in full, a cheaper one in proportion, an unknown one in full');
}

{
  assert.equal(feeWeightOfLegs([{ amountWei: ETH / 2n, feePpm: 100 }], 500), 0.2);
  assert.equal(feeWeightOfLegs([{ amountWei: ETH, feePpm: 100 }, { amountWei: ETH, feePpm: null }], 500), 0.6, 'legs are weighed by their own ETH');
  assert.equal(feeWeightOfLegs([{ amountWei: 3n * ETH, feePpm: 500 }, { amountWei: ETH, feePpm: 100 }], 500), 0.8);
  assert.equal(feeWeightOfLegs([], 500), 1, 'no legs: nothing to weigh');
  assert.equal(feeWeightOfLegs([{ amountWei: 0n, feePpm: 100 }, { amountWei: ETH, feePpm: 500 }], 500), 1, 'a leg of nothing weighs nothing');
  assert.equal(feeWeightOfLegs([{ amountWei: ETH, feePpm: 100 }], 0), 1);
  ok('a swap with several legs counts each at its own weight, by its own ETH');
}

{
  const client = (impl) => ({ readContract: async (a) => { assert.equal(a.functionName, 'fee'); return impl(a); } });
  const node = (name) => { const e = new Error('down'); e.name = name; return e; };
  const unanswered = (e) => { for (let x = e; x; x = x.cause) if (x.name === 'HttpRequestError' || x.name === 'TimeoutError') return true; return false; };
  assert.equal(await readPoolFeePpm(client(() => 100), '0xpool', unanswered), 100);
  assert.equal(await readPoolFeePpm(client(() => 3000n), '0xpool', unanswered), 3000, 'a bigint answer reads the same');
  assert.equal(await readPoolFeePpm(client(() => { throw new Error('execution reverted'); }), '0xpool', unanswered), null, 'a pool with no fee(): not known, counts in full');
  assert.equal(await readPoolFeePpm(client(() => 0), '0xpool', unanswered), null, 'a zero fee is not a fee');
  assert.equal(await readPoolFeePpm(client(() => 2_000_000), '0xpool', unanswered), null, 'nor one past the unit');
  await assert.rejects(readPoolFeePpm(client(() => { throw node('HttpRequestError'); }), '0xpool', unanswered), /down/, 'a node that does not answer is not read as a cheap or dear pool');
  await assert.rejects(readPoolFeePpm(client(() => { const e = new Error('wrapped'); e.cause = node('TimeoutError'); throw e; }), '0xpool', unanswered), /wrapped/);
  ok('the pool fee is read as is, an unknown one is null, and a node that does not answer throws');
}

{
  const s = parseSwapFeeWeight('20787:500;20800:off;20790:2000');
  assert.deepEqual(s.map((e) => [e.fromDay, e.refPpm]), [[20787, 500], [20790, 2000], [20800, 0]], 'sorted by day');
  assert.equal(swapFeeRefForDay(s, 20786), 0, 'nothing before the first day');
  assert.equal(swapFeeRefForDay(s, 20787), 500);
  assert.equal(swapFeeRefForDay(s, 20795), 2000, 'a later entry replaces the earlier one');
  assert.equal(swapFeeRefForDay(s, 20800), 0, '"off" ends it');
  const bad = [];
  assert.deepEqual(parseSwapFeeWeight('nonsense;20787:;20787:2000000;20787:-5', (m) => bad.push(m)), [], 'a malformed entry makes no rule');
  assert.equal(bad.length, 4, 'and each one is reported');
  assert.deepEqual(parseSwapFeeWeight('', () => {}), []);
  ok('the schedule parses by day, a later entry replaces an earlier one, off ends it, bad entries are reported');
}

const dir = mkdtempSync(join(tmpdir(), 'points-feew-'));
try {
  const store = openStore(join(dir, 'p.db'));
  const A = '0x' + 'a'.repeat(40);
  const row = (n, extra = {}) => ({ txHash: '0x' + n.toString(16).padStart(64, '0'), blockNumber: n, blockTime: 20787 * 86400 + n, depositor: A, amountWei: String(ETH / 2n), priorDepositCount: 0, points: 500, activity: 'zswapeth', chainId: 8453, ...extra });
  assert.equal(store.recordDeposit(row(1)), true);
  assert.equal(store.recordDeposit(row(2, { points: 100, feeWeight: 0.2 })), true);
  const got = store.depositsFor(A, 10);
  assert.equal(got.find((d) => d.block_number === 1).fee_weight, 1, 'a row recorded with no weight carries 1');
  assert.equal(got.find((d) => d.block_number === 2).fee_weight, 0.2, 'a weighed row keeps its weight');
  assert.equal(got.find((d) => d.block_number === 2).points, 100, 'and its points are the weighed points');
  assert.equal(Math.round(store.dayPointsByAddress(20787 * 86400, 20788 * 86400).find((r) => r.address === A).dayPoints), 600, 'the day sums the points as recorded');
  ok('a row keeps its fee weight, one recorded without is 1, and the day sums the points recorded');
  store.db.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
