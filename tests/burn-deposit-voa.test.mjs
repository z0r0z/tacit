// dapp/burn-deposit-voa.js must give the Rust verdicts (contracts/sp1/confidential/provenance-voa) on the pinned
// vector, which the Rust suite regenerates and checks byte for byte (`js_parity_vector_is_pinned`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3';
import { makeBurnDepositVoa, VOA_DOMAIN, MAX_ANCHORS } from '../dapp/burn-deposit-voa.js';

const vec = JSON.parse(readFileSync(new URL('../contracts/sp1/confidential/fixtures/voa_anchor_vector.json', import.meta.url), 'utf8'));
const voa = makeBurnDepositVoa({ keccak256: keccak_256 });

test('domain tag matches the Rust', () => {
  assert.equal(VOA_DOMAIN, vec.voaDomain);
});

test('voaValue matches the Rust for every note', () => {
  for (const v of vec.voaValues) assert.equal(voa.voaValue(v.asset, v.commitmentHash), v.value);
});

test('every anchor case gets the Rust verdict', () => {
  for (const c of vec.cases) {
    const got = voa.verifyAnchor(c.asset, vec.voaRoot, vec.consumedRoot, c.anchor);
    assert.equal(got !== null, c.ok, c.name);
    if (c.ok) assert.deepEqual(got, [c.anchor.outpoint, c.anchor.commitmentHash]);
  }
});

test('a malformed witness is refused, never thrown', () => {
  const good = vec.cases.find((c) => c.ok);
  const short = { ...good.anchor, voaPath: good.anchor.voaPath.slice(1) };
  assert.equal(voa.verifyAnchor(good.asset, vec.voaRoot, vec.consumedRoot, short), null);
  for (const voaIndex of [2 ** 32, -1, 1.5, '1', 2 ** 53]) {
    assert.equal(voa.verifyAnchor(good.asset, vec.voaRoot, vec.consumedRoot, { ...good.anchor, voaIndex }), null, String(voaIndex));
  }
  const junk = { ...good.anchor, outpoint: 'zz' };
  assert.equal(voa.verifyAnchor(good.asset, vec.voaRoot, vec.consumedRoot, junk), null);
  assert.equal(voa.verifyAnchor(good.asset, vec.voaRoot, vec.consumedRoot, {}), null);
});

test('anchor sets are capped and distinct', () => {
  const good = vec.cases.find((c) => c.ok);
  assert.deepEqual(voa.verifyAnchors(good.asset, vec.voaRoot, vec.consumedRoot, [good.anchor]), [[good.anchor.outpoint, good.anchor.commitmentHash]]);
  assert.equal(voa.verifyAnchors(good.asset, vec.voaRoot, vec.consumedRoot, [good.anchor, good.anchor]), null);
  assert.equal(voa.verifyAnchors(good.asset, vec.voaRoot, vec.consumedRoot, Array(MAX_ANCHORS + 1).fill(good.anchor)), null);
});

test('a missing keccak is a construction error', () => {
  assert.throws(() => makeBurnDepositVoa({}));
});
