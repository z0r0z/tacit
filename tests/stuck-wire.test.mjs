// Daemon wiring for the stuck-TAC screen (fastbridge-lp/lib/stuck-wire.mjs + verdictFromTrace in stuck.mjs): mapping the
// burndep trace's answer to a lineage-style verdict, the live-set check that accepts tracked notes without a trace, the
// per-outpoint cache, and the policy.screen + anyTac flag the daemon installs.
//   node tests/stuck-wire.test.mjs        (Node 22)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verdictFromTrace } from '../fastbridge-lp/lib/stuck.mjs';
import { buildStuckScreen } from '../fastbridge-lp/lib/stuck-wire.mjs';

test('verdictFromTrace: ok with hops is a traced verdict', () => {
  assert.deepEqual(verdictFromTrace({ ok: true, hops: 42 }), { state: 'traced', hops: 42 });
});

test('verdictFromTrace: a shielded-pool-exit error is unprovable', () => {
  const v = verdictFromTrace({ ok: false, error: 'burndep-live-tracer: input ab:0 resolvable leaf (opcode 0x6d)' });
  assert.equal(v.state, 'unprovable');
  assert.equal(v.through, 'shielded');
});

test('verdictFromTrace: a pool/farm trade is unprovable', () => {
  const v = verdictFromTrace({ ok: false, error: "input ab:0 classified as 'swap_var', which this module does not resolve" });
  assert.equal(v.state, 'unprovable');
  assert.equal(v.through, 'pool');
});

test('verdictFromTrace: a too-long history is long', () => {
  assert.equal(verdictFromTrace({ ok: false, error: 'provenance exceeded maxDepth (256)' }).state, 'long');
});

test('verdictFromTrace: anything else is unread (fail closed)', () => {
  assert.equal(verdictFromTrace({ ok: false, error: 'network timeout' }).state, 'unread');
});

const IN = [{ txid: 'ab'.repeat(32), vout: 0 }];
const stubTrace = (verdict) => { const t = async () => verdict; t.calls = 0; const wrapped = async (x) => { wrapped.calls++; return verdict; }; wrapped.calls = 0; return wrapped; };
const stubTrack = (state) => async (notes) => new Map(notes.map((n) => [`${n.txid}:${n.vout}`, state]));

test('buildStuckScreen: disabled supplies no screen and keeps anyTac', () => {
  const r = buildStuckScreen({ C: { stuck: { enabled: false } }, env: {}, trace: stubTrace({ state: 'traced', hops: 1 }) });
  assert.equal(r.screen, null);
  assert.equal(r.anyTac, true);
});

test('buildStuckScreen: enabled supplies a screen and drops anyTac', async () => {
  const r = buildStuckScreen({ C: { stuck: { enabled: true } }, env: {}, trace: stubTrace({ state: 'unprovable', through: 'shielded' }), track: stubTrack('untracked') });
  assert.equal(typeof r.screen, 'function');
  assert.equal(r.anyTac, false);
  const refused = await r.screen(IN, {});
  assert.ok(refused && refused.why);   // pool-exit refused by the default refuse list
});

test('buildStuckScreen: a tracked input is accepted without a trace call', async () => {
  const trace = stubTrace({ state: 'unprovable', through: 'shielded' }); // would refuse if it were ever called
  const r = buildStuckScreen({ C: { stuck: { enabled: true } }, env: {}, trace, track: stubTrack('tracked') });
  assert.equal(await r.screen(IN, {}), null);
  assert.equal(trace.calls, 0);
});

test('buildStuckScreen: an untracked clean input is traced and passes', async () => {
  const trace = stubTrace({ state: 'traced', hops: 10 });
  const r = buildStuckScreen({ C: { stuck: { enabled: true } }, env: {}, trace, track: stubTrack('untracked') });
  assert.equal(await r.screen(IN, {}), null);
  assert.equal(trace.calls, 1);
});

test('buildStuckScreen: the verdict is cached per outpoint across screen calls', async () => {
  const trace = stubTrace({ state: 'traced', hops: 10 });
  const r = buildStuckScreen({ C: { stuck: { enabled: true } }, env: {}, trace, track: stubTrack('untracked') });
  await r.screen(IN, {});
  await r.screen(IN, {});
  assert.equal(trace.calls, 1);   // second call served from cache
});
