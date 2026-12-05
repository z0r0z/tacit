// Hybrid stealth locks (ML-KEM-768 + secp256k1, dapp/confidential-airdrop.js): the recipient opens the memo and finds the one-time key only
// with both keys; the one-time address itself depends on the ML-KEM secret, so knowing e (what breaking secp256k1 gives from E) and the
// recipient's B does not reproduce it; the sender's tail sealed with a root key opens only with it; classical locks still open.
// Run: node --test tests/stealth-hybrid-lock.test.mjs
import test from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { ml_kem768 } from '../dapp/vendor/tacit-pq.min.js';
import { randomScalar, bppGens, G as BPP_G } from '../dapp/bulletproofs-plus.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import { signSchnorr, SECP_N } from '../dapp/bulletproofs.js';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { makeConfidentialTransfer } from '../dapp/confidential-transfer.js';
import { makeConfidentialStealth } from '../dapp/confidential-stealth.js';
import { makeConfidentialAirdrop, STEALTH_HYBRID_BYTES, STEALTH_TAIL_LEN, STEALTH_MEMO_SIZES } from '../dapp/confidential-airdrop.js';
import { makeConfidentialRecovery } from '../dapp/confidential-recovery.js';

const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const keccak256 = (b) => keccak_256(b);
const pool = makeConfidentialPool({ secp, keccak256, sha256 });
const transfer = makeConfidentialTransfer({ keccak256 });
const stealth = makeConfidentialStealth({ keccak256, secp, signSchnorr, curveOrder: SECP_N, pool, transfer });
const airdrop = makeConfidentialAirdrop({ stealth, secp, sha256, keccak256, curveOrder: SECP_N, pool, transfer });
const G = secp.ProjectivePoint.BASE;
const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const bytes = (h) => (h.length - 2) / 2;

function lock({ withKem = true, selfKey = null } = {}) {
  const bPriv = randomScalar(), B = hex(G.multiply(bPriv).toRawBytes(true));
  const kp = ml_kem768.keygen(new Uint8Array(64).fill(6));
  const decaps = (ct) => ml_kem768.decapsulate(ct, kp.secretKey);
  const sPriv = randomScalar(), e = randomScalar();
  const hybrid = withKem ? airdrop.stealthHybrid({ recipientSpendPub: B, ephemeralPriv: e, kemPk: kp.publicKey, kem: ml_kem768 }) : null;
  const { ownerPub, ephemeralPub } = stealth.oneTimeAddress({ recipientSpendPub: B, ephemeralPriv: e, hybrid: hybrid && hybrid.K });
  const asset = '0x' + 'ab'.repeat(32), amount = 5000n, lBlinding = '0x' + randomScalar().toString(16).padStart(64, '0'), deadline = 1900000000n;
  const refundPriv = randomScalar(), refundPub = hex(G.multiply(refundPriv).toRawBytes(true).slice(1));
  const { cx, cy } = pool.commitXY(amount, lBlinding);
  const leaf = stealth.stealthLockLeafBlind(asset, cx, cy, ownerPub, deadline, refundPub);
  const rec = airdrop.sealStealthMemo({ recipientSpendPub: B, ephemeralPriv: e, asset, amount, lBlinding, deadline, refundPub, hybrid });
  const tail = airdrop.sealStealthSenderTail({ senderPriv: sPriv, ephemeralPub, asset, amount, lBlinding, deadline, refundPriv: '0x' + refundPriv.toString(16).padStart(64, '0'), ownerPub, recipientPub: B, selfKey });
  return { bPriv, B, e, decaps, sPriv, ownerPub, ephemeralPub, leaf, memo: rec + tail.slice(2), rec, amount };
}

test('a hybrid lock memo is 1,233 bytes, 1,410 with the sender tail, sizes no other memo has', () => {
  const l = lock();
  assert.strictEqual(bytes(l.rec), STEALTH_HYBRID_BYTES);
  assert.strictEqual(bytes(l.memo), STEALTH_HYBRID_BYTES + STEALTH_TAIL_LEN);
  assert.deepStrictEqual(STEALTH_MEMO_SIZES, [145, 322, 1233, 1410]);
  for (const other of [169, 1257]) assert.ok(!STEALTH_MEMO_SIZES.includes(other));
});

test('the recipient with both keys opens it and gets the one-time key that owns the lock', () => {
  const l = lock();
  const m = airdrop.openStealthMemo({ recipientSpendPriv: l.bPriv, leaf: l.leaf, memoHex: l.memo, decaps: l.decaps });
  assert.ok(m && m.amount === l.amount && m.hybrid);
  const { ownerPub } = stealth.recoverOneTimeKey({ recipientSpendPriv: l.bPriv, ephemeralPub: m.ephemeralPub, hybrid: m.hybrid });
  assert.strictEqual(ownerPub.toLowerCase(), l.ownerPub.toLowerCase());
});

test('the secp256k1 key alone opens nothing, and e with B (a curve-breaker\'s view) does not reproduce the one-time address', () => {
  const l = lock();
  assert.strictEqual(airdrop.openStealthMemo({ recipientSpendPriv: l.bPriv, leaf: l.leaf, memoHex: l.memo }), null);
  const classicGuess = stealth.oneTimeAddress({ recipientSpendPub: l.B, ephemeralPriv: l.e }).ownerPub;
  assert.notStrictEqual(classicGuess.toLowerCase(), l.ownerPub.toLowerCase());
});

test('the sender tail sealed with a root key opens only with it; a classical tail still opens', () => {
  const selfKey = new Uint8Array(32).fill(1);
  const recovery = makeConfidentialRecovery({ pool, memo: {}, keccak256, secp, hmac, sha256, curveOrder: SECP_N, lockScan: {}, airdrop, cdp: {}, bpp: { H: bppGens().H, G: BPP_G } });
  const l = lock({ selfKey });
  const args = (sk) => ({ senderPriv: '0x' + l.sPriv.toString(16).padStart(64, '0'), lockLeaves: [l.leaf], lockMemos: [l.memo], selfKey: sk });
  assert.strictEqual(recovery.openSentLocks(args(null)).length, 0, 'the secp256k1 key alone does not open a root-sealed tail');
  const got = recovery.openSentLocks(args(selfKey));
  assert.strictEqual(got.length, 1);
  assert.strictEqual(got[0].ephemeralPub.toLowerCase(), l.ephemeralPub.toLowerCase());
  const c = lock({ withKem: false });
  assert.strictEqual(bytes(c.memo), 322);
  assert.strictEqual(recovery.openSentLocks({ senderPriv: '0x' + c.sPriv.toString(16).padStart(64, '0'), lockLeaves: [c.leaf], lockMemos: [c.memo], selfKey }).length, 1, 'a classical tail opens with a key that also has a root');
});

test('classical locks still open as before, with or without an ML-KEM key on hand', () => {
  const c = lock({ withKem: false });
  for (const decaps of [null, c.decaps]) {
    const m = airdrop.openStealthMemo({ recipientSpendPriv: c.bPriv, leaf: c.leaf, memoHex: c.memo, decaps });
    assert.ok(m && !m.hybrid);
    assert.strictEqual(stealth.recoverOneTimeKey({ recipientSpendPriv: c.bPriv, ephemeralPub: m.ephemeralPub }).ownerPub.toLowerCase(), c.ownerPub.toLowerCase());
  }
});
