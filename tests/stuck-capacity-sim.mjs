// Numbers for the stuck-TAC entry: a provider's free pool-TAC capacity after N fast bridges, WITH the hop-margin policy and
// WITHOUT it (today's anyTac daemon). Offline and deterministic — no chain, a seeded class mix. It also reports the capital a
// "traced = clean" model (the other entries) counts as recoverable but which strands once the provider takes it.
//   node tests/stuck-capacity-sim.mjs        (Node 22)

import assert from 'node:assert/strict';
import { stuckConfig, simulateCapacity } from '../fastbridge-lp/lib/stuck.mjs';

const TAC = 10n ** 8n;
const fmt = (v) => `${(v / TAC).toLocaleString('en-US')}.${String((v % TAC) * 100n / TAC).padStart(2, '0')}`;

// a small deterministic PRNG so the table is the same every run
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// the class mix: the bounty counted ~5% of unspent notes over the history limit, pool exits uncounted. We model 5% long,
// 5% pool-exit, and a 5% near-limit slice (traced but within swapHops of the cap — the class the other entries miss).
const MIX = [['tracked', 0.50], ['clean-traced', 0.35], ['near-limit', 0.05], ['long', 0.05], ['pool-exit', 0.05]];
const pick = (r) => { let x = r; for (const [cls, p] of MIX) { if ((x -= p) <= 0) return cls; } return 'clean-traced'; };

const N = 1000, START = 100000n * TAC;
const rng = mulberry32(42);
const bridges = Array.from({ length: N }, () => ({ trueClass: pick(rng()), amount: BigInt(10 + Math.floor(rng() * 990)) * TAC }));

const strict = stuckConfig({ stuck: { enabled: true, refuse: ['pool-exit', 'long'], nearLimitAction: 'refuse' } }, {});
const example = stuckConfig({ stuck: { enabled: true, refuse: ['pool-exit'], nearLimitAction: 'account' } }, {});

const run = (cfg, k) => simulateCapacity({ bridges: bridges.slice(0, k), cfg, startCapacity: START });

console.log(`\nProvider free pool-TAC capacity after N bridges (start ${fmt(START)} TAC, seeded mix: ${MIX.map(([c, p]) => `${c} ${p * 100}%`).join(', ')})\n`);
console.log('  N      without policy        with policy (strict)   drained (without)   near-limit a "traced=clean" model mis-counts');
for (const k of [250, 500, 1000]) {
  const r = run(strict, k);
  console.log(`  ${String(k).padStart(4)}   ${fmt(r.without.endCapacity).padStart(16)} TAC  ${fmt(r.withPolicy.endCapacity).padStart(16)} TAC  ${fmt(r.without.stuck).padStart(14)} TAC  ${fmt(r.wronglyRecoverable).padStart(14)} TAC`);
  assert.ok(r.withPolicy.endCapacity >= r.without.endCapacity, 'policy must preserve at least as much capacity');
}
const ex = run(example, N), st = run(strict, N);
console.log(`\n  At N=${N}:`);
console.log(`    without policy (today's anyTac daemon):            ${fmt(ex.without.endCapacity)} TAC free  (drained ${fmt(ex.without.stuck)} TAC)`);
console.log(`    example config (refuse pool-exit, account others): ${fmt(ex.withPolicy.endCapacity)} TAC free  (drained ${fmt(ex.withPolicy.stuck)} TAC)`);
console.log(`    strict config (refuse pool-exit + long + near):    ${fmt(st.withPolicy.endCapacity)} TAC free  (drained ${fmt(st.withPolicy.stuck)} TAC)`);
console.log(`    near-limit TAC a "traced = clean" model counts recoverable but strands: ${fmt(st.wronglyRecoverable)} TAC`);
assert.ok(ex.withPolicy.endCapacity >= ex.without.endCapacity && st.withPolicy.endCapacity >= ex.withPolicy.endCapacity);
console.log('\nOK: with-policy capacity >= example-config >= without-policy, every milestone.');
