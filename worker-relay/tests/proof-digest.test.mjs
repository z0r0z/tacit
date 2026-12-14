// A Bitcoin proof is sent only when it reaches the state its job names (src/lib/proof-digest.js).
// node --test tests/proof-digest.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pvNewDigest, reachesJob, makeBuyHold } from '../src/lib/proof-digest.js';

const w = (n) => BigInt(n).toString(16).padStart(64, '0');
const digest = '0x' + 'ab'.repeat(32), other = '0x' + 'cd'.repeat(32);
// The head of abi.encode(BitcoinRelayPublicValues): offset, priorDigest, three roots, bitcoinHeight, newDigest.
const pv = (newDigest) => '0x' + w(0x20) + w(1) + w(2) + w(3) + w(4) + w(978764) + newDigest.slice(2) + w(5);

test('the newDigest is read from its place in the public values', () => {
  assert.equal(pvNewDigest(pv(digest)), digest);
  assert.equal(pvNewDigest(pv(digest).slice(2).toUpperCase()), digest);
  assert.equal(pvNewDigest('0x' + w(0x20)), null);
});

test('the struct still puts newDigest sixth', () => {
  const sol = readFileSync(new URL('../../contracts/src/ReflectionLib.sol', import.meta.url), 'utf8');
  const body = sol.match(/struct BitcoinRelayPublicValues \{([^}]*)\}/)[1];
  const names = body.split(';').map((l) => l.trim().split(/\s+/).pop()).filter(Boolean);
  assert.equal(names.indexOf('newDigest'), 5);
});

test('a proof reaches its job only on the same digest', () => {
  assert.ok(reachesJob(pv(digest), digest));
  assert.ok(reachesJob(pv(digest), digest.toUpperCase().replace('0X', '0x')));
  assert.ok(!reachesJob(pv(other), digest));
  assert.ok(!reachesJob('0x', digest));
  assert.ok(reachesJob(pv(other), null), 'a job that names none is not judged here');
});

test('after a miss nothing is bought on that prior state for a while', () => {
  let t = 0;
  const h = makeBuyHold({ holdMs: 1000, now: () => t });
  assert.ok(!h.holds(digest));
  h.note(digest);
  assert.ok(h.holds(digest));
  assert.ok(!h.holds(other), 'a later state is bought as usual');
  t = 1000;
  assert.ok(!h.holds(digest));
});
