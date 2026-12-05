// The recovery guard seals a hybrid memo (ML-KEM-768 + secp256k1) to an owner with a post-quantum key, and its submit-time check opens it with
// { priv, decaps } (the key set pq-keys.js gives). An owner with a key and no ML-KEM module loaded throws: nothing goes out unsealed by mistake.
// Run: node --test tests/confidential-recovery-guard-pq.test.mjs
import test from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { ml_kem768 } from '../dapp/vendor/tacit-pq.min.js';
import { randomScalar, G } from '../dapp/bulletproofs-plus.js';
import { makeConfidentialMemo } from '../dapp/confidential-memo.js';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { makeRecoveryGuard } from '../dapp/confidential-recovery-guard.js';
import { HYBRID_MEMO_BYTES, CLASSIC_MEMO_BYTES } from '../dapp/confidential-memo-probe.js';

const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const pool = makeConfidentialPool({ secp, sha256, keccak256: keccak_256 });
const pubHex = (p) => '0x' + Buffer.from(G.multiply(p).toRawBytes(true)).toString('hex');
const ASSET = '0x' + 'a5'.repeat(32), NK = '0x' + '7'.repeat(64), OWNER = pool.nkToOwner(NK);
const bytes = (m) => (m.length - 2) / 2;

function setup(withKem = true) {
  const memo = makeConfidentialMemo({ secp, sha256, keccak256: keccak_256 });
  if (withKem) memo.setKem(ml_kem768);
  const priv = randomScalar(), pub = pubHex(priv);
  const kp = ml_kem768.keygen(new Uint8Array(64).fill(4));
  const decaps = (ct) => ml_kem768.decapsulate(ct, kp.secretKey);
  const note = { value: '777', blinding: '0x' + randomScalar().toString(16).padStart(64, '0'), secret: NK, asset: ASSET, owner: OWNER };
  const { cx, cy } = memo.commitXY(BigInt(note.value), note.blinding);
  const leaf = memo.leafHash(ASSET, cx, cy, OWNER);
  return { memo, priv, pub, kp, decaps, note, leaf };
}

test('an owner with an ML-KEM key gets a hybrid memo, and the tripwire opens it with { priv, decaps }', () => {
  const { memo, priv, pub, kp, decaps, note, leaf } = setup();
  const guard = makeRecoveryGuard({ memo, kemFor: (p) => (p === pub ? kp.publicKey : null), openKeyFor: (p) => (p === pub ? { priv: '0x' + priv.toString(16), decaps } : null) });
  const outputs = [{ ...note, ownerPub: pub }];
  const memos = guard.sealMemosForOutputs({ outputs, ephRand: randomScalar });
  assert.strictEqual(bytes(memos[0]), HYBRID_MEMO_BYTES);
  guard.assertOutputsRecoverable({ leaves: [leaf], outputs, memos });
  assert.ok(memo.openMemo({ priv, decaps }, leaf, memos[0]));
  assert.strictEqual(memo.openMemo(priv, leaf, memos[0]), null, 'the secp256k1 key alone opens nothing');
});

test('an owner with no ML-KEM key keeps the classical memo', () => {
  const { memo, pub, note } = setup();
  const guard = makeRecoveryGuard({ memo, kemFor: () => null });
  assert.strictEqual(bytes(guard.sealMemosForOutputs({ outputs: [{ ...note, ownerPub: pub }], ephRand: randomScalar })[0]), CLASSIC_MEMO_BYTES);
});

test('a key known but no ML-KEM module loaded throws rather than sealing classically', () => {
  const { memo, pub, kp, note } = setup(false);
  const guard = makeRecoveryGuard({ memo, kemFor: () => kp.publicKey });
  assert.throws(() => guard.sealMemosForOutputs({ outputs: [{ ...note, ownerPub: pub }], ephRand: randomScalar }), /ML-KEM module is not loaded/);
});

test('the tripwire refuses a hybrid memo that does not open with the wallet key set', () => {
  const { memo, priv, pub, kp, note, leaf } = setup();
  const other = ml_kem768.keygen(new Uint8Array(64).fill(8));
  const guard = makeRecoveryGuard({ memo, kemFor: () => kp.publicKey, openKeyFor: () => ({ priv, decaps: (ct) => ml_kem768.decapsulate(ct, other.secretKey) }) });
  const outputs = [{ ...note, ownerPub: pub }];
  const memos = guard.sealMemosForOutputs({ outputs, ephRand: randomScalar });
  assert.throws(() => guard.assertOutputsRecoverable({ leaves: [leaf], outputs, memos }), /does not open/);
});

test('an output to oneself with a self key takes the 169-byte self form, not ML-KEM, and the tripwire opens it', () => {
  const { memo, priv, pub, kp, decaps, note, leaf } = setup();
  const self = new Uint8Array(32).fill(3);
  const guard = makeRecoveryGuard({ memo, kemFor: () => kp.publicKey, selfFor: (p) => (p === pub ? self : null), openKeyFor: (p) => (p === pub ? { priv, decaps, self } : null) });
  const outputs = [{ ...note, ownerPub: pub }];
  const memos = guard.sealMemosForOutputs({ outputs, ephRand: randomScalar });
  assert.strictEqual(bytes(memos[0]), CLASSIC_MEMO_BYTES);
  guard.assertOutputsRecoverable({ leaves: [leaf], outputs, memos });
  assert.strictEqual(memo.openMemo(priv, leaf, memos[0]), null);
});
