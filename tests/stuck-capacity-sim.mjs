// Numbers for the stuck-TAC entry: a provider's free pool-TAC capacity after N fast bridges, WITH the hop-margin policy and
// WITHOUT it (today's anyTac daemon). Offline and deterministic. The class mix is ASSUMED except the `long` share, which is
// anchored to the bounty's own count (230 of 4,546 unspent notes, ~5%, over the history limit). The `near-limit` share — a
// `traced` note within swapHops of the 255-hop cap — is a narrow 2-3-hop band, so its real share is likely well under 1%; we
// sweep it (0%, 0.5%, 5%) to show the effect is bounded and does not rest on an invented headline number.
//   node tests/stuck-capacity-sim.mjs        (Node 22)

import assert from 'node:assert/strict';
import { stuckConfig, simulateCapacity } from '../fastbridge-lp/lib/stuck.mjs';

const TAC = 10n ** 8n;
const fmt = (v) => `${(v / TAC).toLocaleString('en-US')}`;
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const N = 1000, START = 100000n * TAC;
const LONG = 0.05, POOL_EXIT = 0.03;   // long: bounty-anchored; pool-exit: assumed (the bounty did not count exits)

// build N bridges for a given near-limit share; the rest is clean (tracked / clean-traced), which always comes home
function bridgesFor(nearShare, seed = 42) {
  const rng = mulberry32(seed);
  const mix = [['near-limit', nearShare], ['long', LONG], ['pool-exit', POOL_EXIT]];
  return Array.from({ length: N }, () => {
    const x = rng(); let acc = 0, cls = 'clean-traced';
    for (const [c, p] of mix) { if (x < (acc += p)) { cls = c; break; } }
    return { trueClass: cls, amount: BigInt(10 + Math.floor(rng() * 990)) * TAC };
  });
}

const strict = stuckConfig({ stuck: { enabled: true, refuse: ['pool-exit', 'long'], nearLimitAction: 'refuse' } }, {});
const example = stuckConfig({ stuck: { enabled: true, refuse: ['pool-exit'], nearLimitAction: 'account' } }, {});

console.log(`\nProvider free pool-TAC after ${N} bridges (start ${fmt(START)} TAC). Mix ASSUMED except long (~${LONG * 100}%, bounty-anchored);`);
console.log(`pool-exit assumed ${POOL_EXIT * 100}%. near-limit swept — its true share is a 2-3-hop band, likely < 1%.\n`);
console.log('  near-limit  without policy   example cfg      strict cfg       near-limit TAC a "traced=clean" model mis-counts');
for (const nearShare of [0, 0.005, 0.05]) {
  const bridges = bridgesFor(nearShare);
  const w = simulateCapacity({ bridges, cfg: strict, startCapacity: START });   // without is the same for any cfg
  const ex = simulateCapacity({ bridges, cfg: example, startCapacity: START });
  assert.ok(w.withPolicy.endCapacity >= w.without.endCapacity && ex.withPolicy.endCapacity >= ex.without.endCapacity);
  console.log(`  ${String(nearShare * 100).padStart(5)}%   ${fmt(w.without.endCapacity).padStart(12)} TAC  ${fmt(ex.withPolicy.endCapacity).padStart(12)} TAC  ${fmt(w.withPolicy.endCapacity).padStart(12)} TAC  ${fmt(w.wronglyRecoverable).padStart(12)} TAC`);
}

console.log('\nReading it:');
console.log('  - without policy, capacity drains as every stuck-class note the daemon takes becomes TAC it can never lend again.');
console.log('  - the example config (refuse pool-exit, account the rest) recovers the pool-exit drain but still takes long/near-limit.');
console.log('  - the strict config refuses all three, so nothing stuck is taken — but that COSTS the holder its lock (~a day) and');
console.log('    forgoes all anyTac flow (pool-exit volume and split-flow intake). It is a floor, not a free win.');
console.log('  - the last column is the near-limit capital a model that calls every `traced` note clean (the other entries) would');
console.log('    count as recoverable, but which strands once the provider takes it. It scales with the (small, uncertain) share.');
console.log('\nOK: with-policy capacity >= without, every share.');
