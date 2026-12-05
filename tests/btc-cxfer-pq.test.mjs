// DRAFT T_CXFER_PQ (0x6F): the 0x22 body plus `kem_mask ‖ kem_ct × popcount`. The wallet, the indexer and the reflection
// mirror parse it alike; a flagged output's opening needs ECDH AND the recipient's ML-KEM secret, so a curve key alone opens nothing.
import { test } from 'node:test';
import assert from 'node:assert';
import { secp, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { ml_kem768 } from '../dapp/vendor/tacit-pq.min.js';

const realFetch = globalThis.fetch, realST = globalThis.setTimeout, realCT = globalThis.clearTimeout;
await import('./_domshim.mjs');
globalThis.setTimeout = realST; globalThis.clearTimeout = realCT;
const T = await import('../dapp/tacit.js');
globalThis.fetch = realFetch;
const W = await import('../worker/src/index.js');
const { parseCxferEnvelopeFull } = await import('../dapp/burn-deposit-bitcoin.js');

const SENDER = new Uint8Array(32).fill(0x41), RECIP = new Uint8Array(32).fill(0x42), STRANGER = new Uint8Array(32).fill(0x43);
const pub = (k) => secp.getPublicKey(k, true);
const ANCHOR = new Uint8Array(36).fill(0x0a);
const kp = ml_kem768.keygen(new Uint8Array(64).fill(7));
const { cipherText: ct, sharedSecret: kss } = ml_kem768.encapsulate(kp.publicKey, new Uint8Array(32).fill(9));

const outputs = [
  { commitment: secp.getPublicKey(new Uint8Array(32).fill(5), true), encryptedAmount: new Uint8Array(8).fill(1) },
  { commitment: secp.getPublicKey(new Uint8Array(32).fill(6), true), encryptedAmount: new Uint8Array(8).fill(2) },
];
const base = { assetId: new Uint8Array(32).fill(0xaa), kernelSig: new Uint8Array(64).fill(0xbb), outputs, rangeproof: new Uint8Array(5).fill(0x77) };

test('encode → decode in the wallet, the indexer and the reflection mirror', () => {
  const pl = T.encodeCXferPqPayload({ ...base, kemCts: [{ index: 0, ct }] });
  assert.strictEqual(pl[0], 0x6f);
  assert.strictEqual(pl.length, T.encodeCXferBppPayload(base).length + 1 + 1088);
  const d = T.decodeCXferBppPayload(pl);
  assert.strictEqual(d.kind, 'cxfer_pq');
  assert.deepStrictEqual(d.outputs[0].kemCt, ct);
  assert.strictEqual(d.outputs[1].kemCt, undefined);
  const w = W.decodeCXferBppPayload(pl);
  assert.strictEqual(w.pq, true);
  assert.strictEqual(w.outputs[0].kem_ct, bytesToHex(ct));
  const r = parseCxferEnvelopeFull(bytesToHex(pl));
  const h = (x) => String(x).replace(/^0x/, '');
  assert.deepStrictEqual(r.kemCts.map((c) => [c.index, h(c.ct)]), [[0, bytesToHex(ct)]]);
  assert.strictEqual(h(r.rangeProof), '7777777777');
});

test('malformed tails reject everywhere; 0x22 keeps its exact length', () => {
  const pl = T.encodeCXferPqPayload({ ...base, kemCts: [{ index: 1, ct }] });
  const bad = [pl.slice(0, -1), Uint8Array.from([...pl, 0])];
  const past = T.encodeCXferPqPayload({ ...base, kemCts: [] }); past[past.length - 1] = 0b100;
  bad.push(Uint8Array.from([...past, ...ct]));
  const tailed = Uint8Array.from([...T.encodeCXferBppPayload(base), 1, ...ct]);
  for (const b of [...bad, tailed]) {
    assert.strictEqual(T.decodeCXferBppPayload(b), null);
    assert.strictEqual(W.decodeCXferBppPayload(b), null);
    assert.strictEqual(parseCxferEnvelopeFull(bytesToHex(b)), null);
  }
  assert.throws(() => T.encodeCXferPqPayload({ ...base, kemCts: [{ index: 2, ct }] }));
  assert.throws(() => T.encodeCXferPqPayload({ ...base, kemCts: [{ index: 0, ct: ct.slice(1) }] }));
});

test('the recipient re-derives the sender keying only with its ML-KEM secret', () => {
  const pq = { kss, ct };
  const sendB = T.deriveBlinding(SENDER, pub(RECIP), ANCHOR, 0, pq);
  const sendK = T.deriveAmountKeystreamECDH(SENDER, pub(RECIP), ANCHOR, 0, pq);
  assert.strictEqual(T.cxferPqFor(RECIP, ct), null, 'no ML-KEM key registered');
  T.setBtcKem(RECIP, (c) => ml_kem768.decapsulate(c, kp.secretKey));
  const mine = T.cxferPqFor(RECIP, ct);
  assert.ok(mine);
  assert.strictEqual(T.deriveBlinding(RECIP, pub(SENDER), ANCHOR, 0, mine), sendB);
  assert.deepStrictEqual(T.deriveAmountKeystreamECDH(RECIP, pub(SENDER), ANCHOR, 0, mine), sendK);
  // the curve key alone (classical keying) gets a different opening
  assert.notStrictEqual(T.deriveBlinding(RECIP, pub(SENDER), ANCHOR, 0), sendB);
  // another wallet's ML-KEM key decapsulates to a different secret (implicit rejection), so it opens nothing
  const other = ml_kem768.keygen(new Uint8Array(64).fill(8));
  T.setBtcKem(STRANGER, (c) => ml_kem768.decapsulate(c, other.secretKey));
  assert.notStrictEqual(T.deriveBlinding(STRANGER, pub(SENDER), ANCHOR, 0, T.cxferPqFor(STRANGER, ct)), sendB);
  T.setBtcKem(RECIP, null); T.setBtcKem(STRANGER, null);
  assert.strictEqual(T.cxferPqFor(RECIP, ct), null);
});
