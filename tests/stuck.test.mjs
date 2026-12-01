// The stuck-TAC classifier, screen and config (fastbridge-lp/lib/stuck.mjs): a note's class by lineage state AND remaining
// hop margin (the provider's own lock+take+move consume margin, so a `traced` note near 255 strands once taken), the
// combined verdict for a lock's several inputs, the policy.screen the Ethereum locker calls, and the config that gates it.
//   node tests/stuck.test.mjs        (Node 22)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stuckConfig, classify, classifyInputs, makeStuckScreen, splitInventory, simulateCapacity } from '../fastbridge-lp/lib/stuck.mjs';

// a config as stuckConfig would build it, enabled, for the common case
const cfg = (over = {}) => stuckConfig({ stuck: { enabled: true, swapHops: 3, refuse: ['pool-exit'], ...over } }, {});

test('stuckConfig defaults: off, swapHops 3, cap 255', () => {
  const c = stuckConfig({}, {});
  assert.equal(c.enabled, false);
  assert.equal(c.swapHops, 3);
  assert.equal(c.cap, 255);
  assert.equal(c.nearLimitAction, 'account');
  assert.ok(c.refuse instanceof Set && c.refuse.size === 0);
});

test('stuckConfig rejects a non-integer swapHops', () => {
  assert.throws(() => stuckConfig({ stuck: { enabled: true, swapHops: 2.5 } }, {}), /swapHops/);
});

test('classify: a tracked note is always tracked', () => {
  assert.equal(classify({ state: 'tracked' }, cfg()).class, 'tracked');
});

test('classify: an unprovable note is a pool-exit', () => {
  assert.equal(classify({ state: 'unprovable', through: 'shielded' }, cfg()).class, 'pool-exit');
  assert.equal(classify({ state: 'unprovable', through: 'pool' }, cfg()).class, 'pool-exit');
});

test('classify: an unreadable trace is unknown (fail closed)', () => {
  assert.equal(classify({ state: 'unread' }, cfg()).class, 'unknown');
});

test('classify: a long history is long', () => {
  assert.equal(classify({ state: 'long', hops: 300 }, cfg()).class, 'long');
  assert.equal(classify({ state: 'long' }, cfg()).class, 'long');
});

test('classify: margin boundary at hops = cap - swapHops', () => {
  const c = cfg({ swapHops: 3 }); // cap 255
  assert.equal(classify({ state: 'traced', hops: 252 }, c).class, 'clean-traced'); // 252 + 3 = 255 <= 255
  assert.equal(classify({ state: 'traced', hops: 253 }, c).class, 'near-limit');   // 253 + 3 = 256 > 255
  assert.equal(classify({ state: 'traced', hops: 5 }, c).class, 'clean-traced');
});

test('classifyInputs: two near-limit-when-combined traced inputs are near-limit', () => {
  const v = [{ state: 'traced', hops: 130 }, { state: 'traced', hops: 130 }];
  const r = classifyInputs(v, cfg({ swapHops: 3 })); // 260 + 3 = 263 > 255
  assert.equal(r.class, 'near-limit');
  assert.equal(r.hops, 260);
});

test('classifyInputs: one unread among clean inputs is unknown', () => {
  const v = [{ state: 'traced', hops: 10 }, { state: 'unread' }];
  assert.equal(classifyInputs(v, cfg()).class, 'unknown');
});

test('classifyInputs: one unprovable among clean inputs is pool-exit', () => {
  const v = [{ state: 'traced', hops: 10 }, { state: 'unprovable', through: 'shielded' }];
  assert.equal(classifyInputs(v, cfg()).class, 'pool-exit');
});

// a vet that returns the given verdict for every input, keyed by `${txid}:${vout}`
const vetOf = (verdict) => async (inputs) => new Map(inputs.map((n) => [`${n.txid}:${n.vout}`, verdict]));
const IN = [{ txid: 'ab'.repeat(32), vout: 0 }];

test('makeStuckScreen: refuses a pool-exit input', async () => {
  const screen = makeStuckScreen({ vet: vetOf({ state: 'unprovable', through: 'shielded' }), cfg: cfg() });
  const r = await screen(IN, {});
  assert.ok(r && r.why && !r.retry);
});

test('makeStuckScreen: asks to retry on an unreadable trace', async () => {
  const screen = makeStuckScreen({ vet: vetOf({ state: 'unread' }), cfg: cfg() });
  const r = await screen(IN, {});
  assert.ok(r && r.retry === true);
});

test('makeStuckScreen: lets a clean-traced input through', async () => {
  const screen = makeStuckScreen({ vet: vetOf({ state: 'traced', hops: 10 }), cfg: cfg() });
  assert.equal(await screen(IN, {}), null);
});

test('makeStuckScreen: near-limit accepted when nearLimitAction is account, refused when refuse', async () => {
  const nl = { state: 'traced', hops: 254 };
  assert.equal(await makeStuckScreen({ vet: vetOf(nl), cfg: cfg({ nearLimitAction: 'account' }) })(IN, {}), null);
  const r = await makeStuckScreen({ vet: vetOf(nl), cfg: cfg({ nearLimitAction: 'refuse' }) })(IN, {});
  assert.ok(r && r.why && !r.retry);
});

test('splitInventory: a bridgeable note near the limit lands in near-limit, not clean', () => {
  const c = stuckConfig({ stuck: { swapHops: 3 } }, {}); // swapHops/cap apply regardless of enabled
  const results = [
    { amount: '100000000', cls: 'bridgeable', hops: 252 },   // 252 + 3 = 255 -> clean
    { amount: '200000000', cls: 'bridgeable', hops: 254 },   // 254 + 3 = 257 -> near-limit
    { amount: '50000000', cls: 'shielded-pool exit' },
    { amount: '30000000', cls: 'too long' },
    { amount: '10000000', cls: 'unknown' },
  ];
  const s = splitInventory(results, c);
  assert.equal(s.clean.n, 1);
  assert.equal(s.clean.amount, 100000000n);
  assert.equal(s.nearLimit.n, 1);
  assert.equal(s.nearLimit.amount, 200000000n);
  assert.equal(s.poolExit.n, 1);
  assert.equal(s.long.n, 1);
  assert.equal(s.unknown.n, 1);
});

test('simulateCapacity: a protective policy preserves at least as much capacity as none', () => {
  const c = stuckConfig({ stuck: { enabled: true, refuse: ['pool-exit', 'long'], nearLimitAction: 'refuse' } }, {});
  const bridges = [
    { amount: 100n, trueClass: 'clean-traced' },
    { amount: 100n, trueClass: 'pool-exit' },
    { amount: 100n, trueClass: 'near-limit' },
    { amount: 100n, trueClass: 'long' },
  ];
  const r = simulateCapacity({ bridges, cfg: c, startCapacity: 1000n });
  assert.equal(r.without.endCapacity, 700n);      // anyTac strands pool-exit + near-limit + long
  assert.equal(r.withPolicy.endCapacity, 1000n);  // all three refused, nothing stuck taken
  assert.equal(r.wronglyRecoverable, 100n);       // the near-limit a "traced=clean" model counts recoverable
  assert.ok(r.withPolicy.endCapacity >= r.without.endCapacity);
});
