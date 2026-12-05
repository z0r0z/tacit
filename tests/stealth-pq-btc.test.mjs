// DRAFT 0x6F: a flagged output's one-time address is keyed by the input-sum ECDH secret AND the output's ML-KEM secret
// (stealthSharedPq), so a scan with the curve secret alone (what a curve break gives) cannot link it to the recipient.
import { test } from 'node:test';
import assert from 'node:assert';
import { secp, sha256, ripemd160, concatBytes } from '../dapp/vendor/tacit-deps.min.js';
import { ml_kem768 } from '../dapp/vendor/tacit-pq.min.js';
import * as core from '../dapp/stealth-scan-core.js';

const SENDER = new Uint8Array(32).fill(0x31), RECIP = new Uint8Array(32).fill(0x32);
const pub = (k) => secp.getPublicKey(k, true);
const DOMAIN = new TextEncoder().encode('tacit-cxfer-stealth-v1');
const HEAD = new Uint8Array(36).fill(0x0c);
const kp = ml_kem768.keygen(new Uint8Array(64).fill(3));
const { cipherText: ct, sharedSecret: kss } = ml_kem768.encapsulate(kp.publicKey, new Uint8Array(32).fill(4));
const wpkh = (pk) => concatBytes(Uint8Array.of(0x00, 0x14), ripemd160(sha256(pk)));
const inputs = [{ kind: 'p2wpkh', pub: pub(SENDER) }];

// the sender's side: its key with the recipient's, the ciphertext's secret bound in, output 0
function oneTime(pq) {
  let shared = core.deriveStealthEcdhSharedSecret({ ourPriv: SENDER, theirPub: pub(RECIP) });
  if (pq) shared = core.stealthSharedPq(shared, pq);
  const b = core.deriveStealthBlindingFromShared({ shared, networkTag: 'mainnet', domain: DOMAIN, txAnchor: concatBytes(HEAD, core._stealthU32le(0)) });
  return core.computeStealthCommit({ underlyingPub: pub(RECIP), blinding: b });
}
const scan = (outputs, pqOf) => core.recipientScanTxForStealth({ classifiedInputs: inputs, outputs, walletPriv: RECIP, walletPub: pub(RECIP), networkTag: 'mainnet', domain: DOMAIN, txAnchorHead: HEAD, pqOf });

test('the recipient finds a pq one-time output with its ML-KEM secret, and spends it with the tweaked key', () => {
  const commit = oneTime({ kss, ct });
  const outputs = [{ script: wpkh(commit) }];
  const mine = { kss: ml_kem768.decapsulate(ct, kp.secretKey), ct };
  const got = scan(outputs, (v) => (v === 0 ? mine : undefined));
  assert.strictEqual(got.length, 1);
  assert.deepStrictEqual(pub(got[0].tweakedSk), commit);
});

test('with the curve secret alone the output does not link to the recipient', () => {
  const outputs = [{ script: wpkh(oneTime({ kss, ct })) }];
  assert.deepStrictEqual(scan(outputs), [], 'classical keying');
  assert.deepStrictEqual(scan(outputs, () => null), [], 'no ML-KEM key: passed over');
  const wrong = { kss: ml_kem768.decapsulate(ct, ml_kem768.keygen(new Uint8Array(64).fill(5)).secretKey), ct };
  assert.deepStrictEqual(scan(outputs, () => wrong), [], 'another ML-KEM key');
});

test('classical outputs in the same scan still open the old way', () => {
  const outputs = [{ script: wpkh(oneTime(null)) }];
  assert.strictEqual(scan(outputs, () => undefined).length, 1);
  assert.throws(() => core.stealthSharedPq(new Uint8Array(32), { kss, ct: ct.slice(1) }));
});
