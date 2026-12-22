// Offline command fixtures exercise the leader's real process groups and output checks.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { proveBoth } from '../starfish-leader/provers.mjs';

const answer = (proof, pv = '{publicValues}') => `printf '%s\\n%s\\n' ${proof} ${pv} > "{out}"`;
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'starfish-provers-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = [];
  const run = (options = {}) => proveBoth({
    dir, height: 17, input: '0xcafe', publicValues: '0xfeed', timeoutMs: 5000,
    ziren: answer('0xaa'), sp1: answer('0xbb'), log: (event) => events.push(event), ...options,
  });
  // Exact schema excludes proofs, inputs, commands, paths and error messages on every path.
  function check(ziren, sp1) {
    assert.equal(events.length, 1);
    const event = events.shift();
    assert.deepEqual(Object.keys(event.proverLegs), ['ziren', 'sp1']);
    const expected = {};
    for (const [leg, outcome] of Object.entries({ ziren, sp1 })) {
      const ms = event.proverLegs[leg].ms;
      assert.ok(Number.isSafeInteger(ms) && ms >= 0);
      expected[leg] = { outcome, ms: ['disabled', 'stub'].includes(outcome) ? 0 : ms };
    }
    assert.deepEqual(event, { height: 17, proverLegs: expected });
    return event.proverLegs;
  }
  return { run, check, events };
}

test('measures each command until its own completion and preserves verifier order', async (t) => {
  const { run, check } = fixture(t);
  assert.deepEqual(await run({ ziren: `sleep 0.2; ${answer('0xaa')}` }), ['0xaa', '0xbb']);
  const { ziren, sp1 } = check('success', 'success');
  assert.ok(ziren.ms >= 150 && ziren.ms > sp1.ms);
});

test('failure cancels only the running peer and a retry at the same height stands alone', async (t) => {
  const { run, check } = fixture(t);
  await assert.rejects(run({ ziren: 'exec sleep 10', sp1: 'exit 7' }), { code: 7, message: 'exited 7' });
  check('cancelled', 'failed');
  assert.deepEqual(await run(), ['0xaa', '0xbb']);
  check('success', 'success');
});

test('a peer stop request cannot hide an independent nonzero exit', async (t) => {
  const { run, check } = fixture(t);
  // Model a signal arriving too late to change the peer's exit status. Both shells exit on their own.
  const kill = t.mock.method(process, 'kill', () => true);
  await assert.rejects(run({ ziren: 'exit 2', sp1: 'sleep 0.1; exit 3' }), /exited [23]/);
  assert.equal(kill.mock.callCount(), 1);
  check('failed', 'failed');
});

test('a shared deadline reports the first timeout and the cancellation it triggered', async (t) => {
  const { run, check } = fixture(t);
  await assert.rejects(run({ ziren: 'exec sleep 10', sp1: 'exec sleep 10', timeoutMs: 100 }), /took over/);
  const legs = check('timeout', 'cancelled');
  assert.ok(legs.ziren.ms >= 80);
});

test('invalid output fails even after a successful command exit', async (t) => {
  const { run, check } = fixture(t);
  await assert.rejects(run({ ziren: answer('bad'), sp1: 'exec sleep 10' }), /wrote no proof/);
  check('failed', 'cancelled');
  await assert.rejects(run({ sp1: `sleep 0.2; ${answer('0xbb', '0xdead')}` }), /other public values/);
  check('success', 'failed');
});

test('disabled and stub legs never count as successful proofs', async (t) => {
  const { run, check, events } = fixture(t);
  assert.deepEqual(await run({ active: [true, false], sp1: 'exit 9' }), ['0xaa', '0x']);
  check('success', 'disabled');
  assert.deepEqual(await run({ active: [false, true], sp1: 'stub' }), ['0x', '0x']);
  check('disabled', 'stub');
  await assert.rejects(run({ active: [false, false] }), /no verifier/);
  assert.deepEqual(events, []);
});

test('a throwing logger cannot mask a failure or discard valid proofs', async (t) => {
  const { run } = fixture(t);
  const log = () => { throw new Error('logger unavailable'); };
  assert.deepEqual(await run({ log }), ['0xaa', '0xbb']);
  await assert.rejects(run({ log, ziren: 'exit 3', sp1: 'stub' }), /exited 3/);
});
