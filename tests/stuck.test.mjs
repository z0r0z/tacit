// The stuck-TAC classifier, screen and config (fastbridge-lp/lib/stuck.mjs): a note's class by lineage state AND remaining
// hop margin (the provider's own lock+take consume 2 of the 255-hop budget — the move home is already reserved in the 255 —
// so a `traced` note near 255 strands once taken), the combined verdict for a lock's several inputs, the policy.screen the
// Ethereum locker calls, and the config that gates it.
//   node tests/stuck.test.mjs        (Node 22)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stuckConfig, classify, classifyInputs, makeStuckScreen, simulateCapacity, DEFAULT_SWAP_HOPS } from '../fastbridge-lp/lib/stuck.mjs';

// a config as stuckConfig would build it, enabled, for the common case
const cfg = (over = {}) => stuckConfig({ stuck: { enabled: true, ...over } }, {});

test('stuckConfig defaults: off, swapHops 2, cap 255', () => {
  const c = stuckConfig({}, {});
  assert.equal(c.enabled, false);
  assert.equal(c.swapHops, 2);
  assert.equal(DEFAULT_SWAP_HOPS, 2);
  assert.equal(c.cap, 255);
  assert.equal(c.nearLimitAction, 'account');
});

test('stuckConfig: enabled with no refuse defaults to refusing pool-exit', () => {
  const c = stuckConfig({ stuck: { enabled: true } }, {});
  assert.ok(c.refuse.has('pool-exit'));
  // an explicit empty list is honoured (the operator drops anyTac but refuses nothing)
  assert.equal(stuckConfig({ stuck: { enabled: true, refuse: [] } }, {}).refuse.size, 0);
});

test('stuckConfig rejects a non-integer swapHops', () => {
  assert.throws(() => stuckConfig({ stuck: { enabled: true, swapHops: 2.5 } }, {}), /swapHops/);
});

test('classify: a tracked note is always tracked', () => {
  assert.equal(classify({ state: 'tracked' }, cfg()).class, 'tracked');
});

test('classify: an unprovable note is a pool-exit (arrived from Ethereum included)', () => {
  assert.equal(classify({ state: 'unprovable', through: 'shielded' }, cfg()).class, 'pool-exit');
  assert.equal(classify({ state: 'unprovable', through: 'arrived' }, cfg()).class, 'pool-exit');
});

test('classify: an unreadable trace is unknown (fail closed)', () => {
  assert.equal(classify({ state: 'unread' }, cfg()).class, 'unknown');
});

test('classify: a long history is long', () => {
  assert.equal(classify({ state: 'long', hops: 300 }, cfg()).class, 'long');
  assert.equal(classify({ state: 'long' }, cfg()).class, 'long');
});

test('classify: margin boundary at hops = cap - swapHops (255 - 2 = 253)', () => {
  const c = cfg(); // swapHops 2, cap 255
  assert.equal(classify({ state: 'traced', hops: 253 }, c).class, 'clean-traced'); // 253 + 2 = 255 <= 255
  assert.equal(classify({ state: 'traced', hops: 254 }, c).class, 'near-limit');   // 254 + 2 = 256 > 255
  assert.equal(classify({ state: 'traced', hops: 5 }, c).class, 'clean-traced');
});

test('classifyInputs: two inputs whose combined history passes the cap are near-limit', () => {
  const v = [{ state: 'traced', hops: 130 }, { state: 'traced', hops: 130 }];
  const r = classifyInputs(v, cfg()); // 260 + 2 = 262 > 255
  assert.equal(r.class, 'near-limit');
  assert.equal(r.hops, 260);
});

test('classifyInputs: one unread among clean inputs is unknown', () => {
  assert.equal(classifyInputs([{ state: 'traced', hops: 10 }, { state: 'unread' }], cfg()).class, 'unknown');
});

test('classifyInputs: one unprovable among clean inputs is pool-exit', () => {
  assert.equal(classifyInputs([{ state: 'traced', hops: 10 }, { state: 'unprovable', through: 'shielded' }], cfg()).class, 'pool-exit');
});

// a vet that returns the given verdict for every input, keyed by `${txid}:${vout}`
const vetOf = (verdict) => async (inputs) => new Map(inputs.map((n) => [`${n.txid}:${n.vout}`, verdict]));
const IN = [{ txid: 'ab'.repeat(32), vout: 0 }];

test('makeStuckScreen: refuses a pool-exit input', async () => {
  const r = await makeStuckScreen({ vet: vetOf({ state: 'unprovable', through: 'shielded' }), cfg: cfg() })(IN, {});
  assert.ok(r && r.why && !r.retry);
});

test('makeStuckScreen: asks to retry on an unreadable trace', async () => {
  const r = await makeStuckScreen({ vet: vetOf({ state: 'unread' }), cfg: cfg() })(IN, {});
  assert.ok(r && r.retry === true);
});

test('makeStuckScreen: lets a clean-traced input through, and a tracked one', async () => {
  assert.equal(await makeStuckScreen({ vet: vetOf({ state: 'traced', hops: 10 }), cfg: cfg() })(IN, {}), null);
  assert.equal(await makeStuckScreen({ vet: vetOf({ state: 'tracked' }), cfg: cfg() })(IN, {}), null);
});

test('makeStuckScreen: near-limit accepted (account) vs refused, and account fires the alert once', async () => {
  const nl = { state: 'traced', hops: 254 };
  const seen = [];
  const acc = makeStuckScreen({ vet: vetOf(nl), cfg: cfg({ nearLimitAction: 'account' }), alert: (o) => seen.push(o) });
  assert.equal(await acc(IN, {}), null);
  assert.equal(seen.length, 1);              // accepting a non-clean class is surfaced, not silent
  const r = await makeStuckScreen({ vet: vetOf(nl), cfg: cfg({ nearLimitAction: 'refuse', refuse: ['pool-exit', 'near-limit'] }) })(IN, {});
  assert.ok(r && r.why && !r.retry);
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
});
