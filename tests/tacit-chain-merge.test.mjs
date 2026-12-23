// A balance on the Tacit chain spends whole whatever notes it is in: a spend proves two notes at most, so a send the two largest cannot carry first
// merges the notes (mergeSteps), and the most a send can carry (mostOf) counts the fees of that merging. Pure arithmetic over the pool's rate.
//
// Run: node tests/tacit-chain-merge.test.mjs
import assert from 'node:assert/strict';
import { reachOf, mergeSteps, mostOf, sharesWorth } from '../dapp/tacit-chain-client.js';
import { worthOf, sharesToPay, poolShare } from '../dapp/tacit-chain-wallet.js';

const T = 100_000_000n;
const rate = { pool: 5_000_000n * T, shares: 5_000_000n * T };      // a share is worth a unit (the hundred-million virtual units on each side keep it near that)
const feeSh = sharesWorth(1_086_918n, rate);
const cost = feeSh + poolShare(rate);
const desc = (a, b) => (b > a ? 1 : -1);

// the reach of one spend is what the old quote said for the two largest notes: a payment's own share and the leader's fee off the top
{
  const top = 1200n * T, avail = top - feeSh - poolShare(rate);
  assert.equal(reachOf('pay', top, rate, feeSh), worthOf(avail, rate));
  const out = reachOf('withdraw', top, rate, feeSh), pay = reachOf('withdraw', top, rate, feeSh);
  assert.ok(sharesToPay(out, rate) <= top - feeSh && sharesToPay(out + 1n, rate) > top - feeSh, 'an exit carries the most that its shares fit');
  assert.equal(out, pay);
  assert.equal(reachOf('pay', feeSh, rate, feeSh), 0n, 'less than the fees carries nothing');
  assert.equal(reachOf('hop', 0n, rate, feeSh), 0n);
}

// one or two notes: nothing to merge, and the most is the old one
for (const vs of [[], [900n * T], [900n * T, 300n * T], [1n, 5n * T]]) {
  const top = vs.reduce((a, b) => a + b, 0n);
  for (const kind of ['pay', 'withdraw', 'hop']) {
    assert.equal(mostOf(kind, vs, rate, feeSh), reachOf(kind, top, rate, feeSh), `${vs.length} notes: the most is what they carry`);
    assert.equal(mergeSteps(kind, vs, mostOf(kind, vs, rate, feeSh), rate, feeSh), 0, `${vs.length} notes: nothing to merge`);
  }
}

// the case reported: about 1,600 TAC held in notes whose two largest carry about 1,203. A send of 1,500 merges, and the most is the balance less fees
{
  const vs = [800n * T, 400n * T, 200n * T, 100n * T, 60n * T, 40n * T];
  const held = vs.reduce((a, b) => a + b, 0n), two = reachOf('pay', vs[0] + vs[1], rate, feeSh);
  assert.ok(two < 1300n * T && two > 1100n * T, 'two notes carry about 1,200');
  const most = mostOf('pay', vs, rate, feeSh);
  assert.ok(most > 1590n * T && most < worthOf(held, rate), `the most is the balance less a few cents of fees, was ${most}`);
  assert.equal(mergeSteps('pay', vs, 1100n * T, rate, feeSh), 0, 'what two carry goes at once');
  assert.equal(mergeSteps('pay', vs, 1450n * T, rate, feeSh), 2, '800+400 -> 1,200, +200 -> 1,400, and 1,400 beside 100 carries 1,450');
  assert.equal(mergeSteps('pay', vs, 1500n * T, rate, feeSh), 3, 'but not 1,500 after the fees: one merge more');
  assert.equal(mergeSteps('pay', vs, most, rate, feeSh), vs.length - 2, 'the most takes every merge but the last two notes');
  assert.equal(mergeSteps('pay', vs, most + 1n, rate, feeSh), null, 'one unit over the most: no number of merges');
  // each merge costs the fee and the pool's share, about a hundredth of a TAC and nothing like a quarter of the balance
  assert.ok(held - worthOf(BigInt(vs.length - 2) * cost, rate) - most < 2n * T / 100n, 'the whole of the fees is a few hundredths of a TAC');
}

// dust beside two large notes is not merged in: a merge that costs more than the note it takes in only loses
{
  const vs = [1000n * T, 500n * T, ...new Array(30).fill(1n)], two = reachOf('pay', vs[0] + vs[1], rate, feeSh);
  assert.equal(mostOf('pay', vs, rate, feeSh), two, 'thirty dust notes add nothing to the most and take nothing off it');
  assert.equal(mergeSteps('pay', vs, two, rate, feeSh), 0);
  assert.equal(mergeSteps('pay', vs, two + 1n, rate, feeSh), null, 'and no merging of them makes a send of more');
  const mixed = [800n * T, 400n * T, 200n * T, cost, cost - 1n, 5n];
  assert.equal(mostOf('pay', mixed, rate, feeSh), reachOf('pay', 1400n * T - cost, rate, feeSh), 'a note worth only its merge adds nothing; one worth more adds the difference');
}

// the property: merging the two largest each time, the steps are exactly as many as it takes, and never past the most
{
  let seed = 7n;
  const rnd = (n) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n); return (seed >> 20n) % BigInt(n); };
  for (let i = 0; i < 400; i++) {
    const n = 1 + Number(rnd(12)), vs = Array.from({ length: n }, () => (1n + rnd(2000)) * T / 10n + rnd(1000)), kind = ['pay', 'withdraw', 'hop'][i % 3];
    const most = mostOf(kind, vs, rate, feeSh), u = most === 0n ? 0n : 1n + (most - 1n) * (1n + rnd(1000)) / 1000n;
    const steps = mergeSteps(kind, vs, u, rate, feeSh);
    assert.notEqual(steps, null, `an amount within the most is reachable (${kind}, ${vs})`);
    // replay: merge the two largest `steps` times, then the two largest carry it, and with one merge fewer they do not
    const run = (k) => { let w = [...vs].sort(desc); for (let j = 0; j < k; j++) w = [w[0] + w[1] - cost, ...w.slice(2)].sort(desc); return reachOf(kind, (w[0] ?? 0n) + (w[1] ?? 0n), rate, feeSh); };
    assert.ok(run(steps) >= u, `after ${steps} merges it carries ${u} (${kind}, ${vs})`);
    if (steps > 0) assert.ok(run(steps - 1) < u, `with one merge fewer it does not (${kind}, ${vs})`);
    assert.ok(steps <= Math.max(0, n - 2), 'never more merges than notes beyond two');
    assert.equal(mergeSteps(kind, vs, most + 1n, rate, feeSh), n > 2 || reachOf(kind, vs.reduce((a, b) => a + b, 0n), rate, feeSh) < most + 1n ? null : 0, 'over the most is not reachable');
  }
}

// merging that the fees would eat up is refused, not looped on
assert.equal(mergeSteps('pay', [cost - 1n, 1n, 1n], 1n, rate, feeSh), null, 'notes that hold no more than the fees of a merge');
assert.equal(mergeSteps('pay', [3n * T, 2n * T, 1n], 5n * T, rate, feeSh), null, 'over what the two largest carry, with dust beside them');
// at a price that is not one for one the same holds
{
  const r2 = { pool: 5_000_000n * T, shares: 4_000_000n * T }, f2 = sharesWorth(1_086_918n, r2), c2 = f2 + poolShare(r2);
  const vs = [800n * T, 400n * T, 200n * T, 100n * T, 60n * T, 40n * T], most = mostOf('pay', vs, r2, f2);
  assert.equal(mergeSteps('pay', vs, most, r2, f2), vs.length - 2);
  assert.equal(mergeSteps('pay', vs, most + 1n, r2, f2), null);
  const w = [...vs].sort(desc).slice(2), top = (vs[0] + vs[1]) - 0n;
  assert.ok(most <= worthOf(vs.reduce((a, b) => a + b, 0n), r2) && c2 > 0n && w.length === 4 && top > 0n);
}
console.log('ok   merging notes: steps, the most, and fees');
