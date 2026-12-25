// What /claim answers (src/lib/points-claim-view.js): the proof for the last published root and what the distributor shows as claimed. The read of the
// distributor is the slow part and is made only when it can say something: not for an address with nothing published, not for a client that reads the
// distributor itself (?chain=0), once per ten seconds per address for everyone else. When the node does not answer, the last amount read stands in.
//   node worker-relay/tests/points-claim-view.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeClaimView } from '../src/lib/points-claim-view.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`ok - ${m}`); };
const A = '0x' + 'a1'.repeat(20), B = '0x' + 'B2'.repeat(20), NONE = '0x' + 'c3'.repeat(20), DIST = '0x' + 'd4'.repeat(20);
const published = { [A]: { cumulativeAmount: '1000', proof: ['0x01', '0x02'] }, [B.toLowerCase()]: { cumulativeAmount: '500', proof: ['0x03'] } };

const make = (over = {}) => {
  const s = { t: 0, reads: [], claimed: { [A.toLowerCase()]: 300n, [B.toLowerCase()]: 500n }, down: false, logs: [] };
  s.view = makeClaimView({
    claimFor: (a) => published[a.toLowerCase()] ?? null,
    readClaimed: async (a) => { s.reads.push(a); if (s.down) throw new Error('rpc down'); return s.claimed[a.toLowerCase()] ?? 0n; },
    distributor: DIST, ttlMs: 10_000, max: 3, now: () => s.t, log: (m) => s.logs.push(m), ...over,
  });
  return s;
};

{
  const s = make();
  assert.deepEqual(await s.view(A), { address: A, distributor: DIST, cumulativeAmount: '1000', claimedWei: '300', unclaimedWei: '700', proof: ['0x01', '0x02'] });
  assert.deepEqual(Object.keys(await s.view(A)), ['address', 'distributor', 'cumulativeAmount', 'claimedWei', 'unclaimedWei', 'proof'], 'the fields a client has always been given, in their order');
  assert.deepEqual(await s.view(B), { address: B, distributor: DIST, cumulativeAmount: '500', claimedWei: '500', unclaimedWei: '0', proof: ['0x03'] });
  s.claimed[B.toLowerCase()] = 900n;                     // claimed past what is published here (a newer root elsewhere): never negative
  s.t = 10_000;
  assert.equal((await s.view(B)).unclaimedWei, '0');
  ok('an address with a published amount is answered as before: proof, claimed, and what is left');
}

{
  const s = make();
  assert.deepEqual(await s.view(NONE), { address: NONE, distributor: DIST, cumulativeAmount: '0', claimedWei: '0', unclaimedWei: '0', proof: null });
  for (let i = 0; i < 50; i++) await s.view(`0x${String(i).padStart(40, '0')}`);
  assert.deepEqual(s.reads, [], 'no read of the distributor for an address with nothing published');
  const off = make({ distributor: null });
  assert.deepEqual(await off.view(A), { address: A, distributor: null, cumulativeAmount: '1000', claimedWei: '0', unclaimedWei: '1000', proof: ['0x01', '0x02'] });
  assert.deepEqual(off.reads, [], 'nor when no distributor is set');
  ok('an address with nothing published is answered at once, without a chain read');
}

{
  const s = make();
  assert.deepEqual(await s.view(A, { chain: false }), { address: A, distributor: DIST, cumulativeAmount: '1000', claimedWei: null, unclaimedWei: null, proof: ['0x01', '0x02'] });
  assert.deepEqual(await s.view(NONE, { chain: false }), { address: NONE, distributor: DIST, cumulativeAmount: '0', claimedWei: null, unclaimedWei: null, proof: null });
  assert.deepEqual(s.reads, [], 'a client that reads the distributor itself costs the service no read');
  assert.equal((await s.view(A)).claimedWei, '300', 'and the plain question is still answered in full');
  ok('asked without the chain read, the proof is given alone and the two amounts that need the read are null, never a guess');
}

{
  const s = make();
  await Promise.all([s.view(A), s.view(A), s.view(A.toUpperCase().replace('0X', '0x'))]);
  assert.equal(s.reads.length, 1, 'asks together, in any letter case, share one read');
  s.claimed[A.toLowerCase()] = 1000n;
  s.t = 9_999;
  assert.equal((await s.view(A)).claimedWei, '300', 'within ten seconds the read is not made again');
  s.t = 10_000;
  assert.deepEqual([(await s.view(A)).claimedWei, (await s.view(A)).unclaimedWei, s.reads.length], ['1000', '0', 2], 'after ten seconds it is');
  ok('one read per address per ten seconds, whoever asks');
}

{
  // the node does not answer
  const s = make();
  s.down = true;
  assert.deepEqual(await s.view(A), { address: A, distributor: DIST, cumulativeAmount: '1000', claimedWei: '0', unclaimedWei: '1000', proof: ['0x01', '0x02'] }, 'never read: 0 claimed, as before');
  s.down = false;
  assert.equal((await s.view(A)).claimedWei, '300', 'a failed read is not kept');
  s.t = 60_000; s.down = true;
  assert.deepEqual([(await s.view(A)).claimedWei, (await s.view(A)).unclaimedWei], ['300', '700'], 'read before: the last amount read, not 0');
  s.claimed[A.toLowerCase()] = 800n; s.down = false; s.t = 120_000;
  assert.equal((await s.view(A)).claimedWei, '800');
  s.down = true; s.t = 180_000;
  assert.equal((await s.view(A)).claimedWei, '800', 'and it follows the newest read');
  assert.ok(s.logs.length >= 3 && s.logs.every((l) => /could not be read \(rpc down\)/.test(l)), 'each failure is logged');
  assert.ok(s.logs.every((l) => !/0x[0-9a-fA-F]{8}/.test(l)), 'without the address that asked');
  assert.match(s.logs[0], /answered with 0 claimed/);
  assert.match(s.logs[s.logs.length - 1], /answered with the last amount read/);
  // what is remembered is bounded
  const m = make({ claimFor: () => ({ cumulativeAmount: '10', proof: [] }), max: 3 });
  const addrs = Array.from({ length: 6 }, (_, i) => `0x${String(i + 1).padStart(40, '0')}`);
  for (const a of addrs) { m.claimed[a] = 4n; await m.view(a); }
  m.down = true; m.t = 60_000;
  assert.deepEqual(await Promise.all(addrs.map(async (a) => (await m.view(a)).claimedWei)), ['0', '0', '0', '4', '4', '4'], 'the last three read are remembered, the ones before them forgotten');
  ok('when the node does not answer, the last amount read for the address stands in, and 0 only where none was ever read');
}

{
  const src = readFileSync(new URL('../src/points-indexer.js', import.meta.url), 'utf8');
  assert.match(src, /res\.end\(JSON\.stringify\(await claimView\(claimMatch\[1\], \{ chain: url\.searchParams\.get\('chain'\) !== '0' \}\)\)\);/, 'the route answers with the view, and ?chain=0 alone leaves the read out');
  assert.match(src, /readClaimed: \(address\) => publicClient\.readContract\(\{ address: ADDR\.pointsDistributor, abi: CLAIMED_ABI, functionName: 'claimed', args: \[address\] \}\)/);
  assert.match(src, /claimFor: \(address\) => store\.claimFor\(address\)/);
  // the daily list stops at the program's last day
  assert.match(src, /const throughDay = CFG\.pointsProgramDays > 0 \? Math\.min\(todayDay, startDay \+ CFG\.pointsProgramDays - 1\) : todayDay;/);
  assert.match(src, /\.\.\.history\(daysMatch\[1\], \{ fromDay: startDay, throughDay, lastSettledDay \}\)/);
  const proxy = readFileSync(new URL('../../worker/src/index.js', import.meta.url), 'utf8');
  assert.match(proxy, /_swrDedupedKick\(`points-proxy:\$\{prefix\}\$\{pathname\}\$\{search\}`/, 'the API keeps the two questions apart');
  assert.match(proxy, /fetch\(`\$\{base\}\$\{pathname\}\$\{search\}`/, 'and passes the query on');
  ok('the route is the view, with the distributor\'s own claimed() behind it, and the API passes ?chain=0 through');
}

console.log(`\n${n} points-claim-view checks passed`);
