// dapp/stealth-pq.js (ERC-8441 scheme 3) against the frozen end-to-end payments of the erc8441-ts conformance suite
// (github.com/siriusthemaster/erc8441-ts, conformance/, MIT), copied unchanged to tests/vectors/erc8441-conformance/payments.json.
// erc8441-official-vectors.test.mjs checks the ERC's rows one at a time; this suite checks whole payments: eight sends with fixed
// randomness to the V3-09 recipient (A) and one to a second recipient (B), each with its address, 1,121-byte ephemeralPubKey, view tag
// and one-time key. The ERC author's Rust reference reproduces every one of them, so a match here means Tacit's exits and scans
// interoperate with the other scheme 3 implementations byte for byte.
// The suite has 19 cases. The 15 that do not go through the ERC's 128-byte seed keygen run here (M01 to M04, P01 to P04, S01 to S06,
// and K01's keys as a cross-check against V3-09); K02 to K05 do not apply, as Tacit derives its keys from the PQ ID root
// (dapp/stealth-receive-pq.js).
//   node tests/erc8441-conformance-payments.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as PQ from '../dapp/stealth-pq.js';
import { T_ANNOUNCE } from '../dapp/stealth-withdraw.js';
import { secp, keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const G = load('./vectors/erc8441-conformance/payments.json');
const V = load('./vectors/erc8441-official/section-2.json').vectors;
const A = G.recipients.A, B = G.recipients.B, P = G.paymentsA;
const lc = (h) => { const s = String(h).toLowerCase(); return s.startsWith('0x') ? s : '0x' + s; };
const hex = (b) => Buffer.from(b).toString('hex');
const tag = (t) => '0x' + t.toString(16).padStart(2, '0');
const pub = (sk) => '0x' + hex(secp.getPublicKey(lc(sk).slice(2), true));
const addressOf = (sk) => '0x' + hex(keccak_256(secp.getPublicKey(lc(sk).slice(2), false).slice(1)).slice(12));
const scannerA = PQ.pqScanner(A.trackingKey, pub(A.spendingKey));
const scannerB = PQ.pqScanner(B.trackingKey, pub(B.spendingKey));
const ann = (p, metadata = tag(p.viewTag)) => ({ stealthAddress: p.stealthAddress, ephemeralPublicKey: p.ephemeralPubKey, metadata });
const fixed = { esk: P[0].esk, m: P[0].m };
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok', name); };
const skip = (what, sc, a) => { let r; assert.doesNotThrow(() => { r = PQ.openPq(sc, a); }, `${what}: a skip must not throw`); assert.equal(r, null, `${what}: expected a skip`); };

t('K01 cross-check: recipient A is the official V3-09 recipient (meta-address, tracking key, spending key)', () => {
  assert.equal(lc(A.metaAddress), lc(V['V3-09'].expect.meta_address));
  assert.equal(lc(A.trackingKey), lc(V['V3-09'].expect.tracking));
  assert.equal(lc(A.spendingKey), lc(V['V3-09'].expect.master));
  assert.equal(lc(A.metaAddress).slice(0, 68), pub(A.spendingKey));
});

t('M01 [V3-11] a meta-address of 1249 or 1251 bytes is an error; 1250 is accepted', () => {
  const m = V['V3-11'].given.meta_addresses;
  assert.throws(() => PQ.deriveStealthPq(lc(m['1249']), fixed));
  assert.doesNotThrow(() => PQ.deriveStealthPq(lc(m['1250']), fixed));
  assert.throws(() => PQ.deriveStealthPq(lc(m['1251']), fixed));
});

t('M02 [V3-03] a viewing_pk_ec with tag 0x05 is an error', () => {
  assert.throws(() => PQ.deriveStealthPq(lc(V['V3-03'].given.meta_address), fixed));
});

t('M03 [V3-12] a viewing_pk_ec that is not on the curve is an error; the valid one is accepted', () => {
  assert.throws(() => PQ.deriveStealthPq(lc(V['V3-12'].given.meta_address_nonpoint), fixed));
  assert.doesNotThrow(() => PQ.deriveStealthPq(lc(V['V3-12'].given.meta_address_valid), fixed));
});

t('M04 [V3-19] an ek that fails the FIPS 203 encapsulation key check is an error; the valid ek is accepted', () => {
  assert.throws(() => PQ.deriveStealthPq(lc(V['V3-19'].given.meta_address_invalid_ek), fixed));
  assert.doesNotThrow(() => PQ.deriveStealthPq(lc(V['V3-19'].given.meta_address_valid_ek), fixed));
});

t('P01 [2.4] eight sends with fixed randomness give the frozen address, ephemeralPubKey (1,121 B) and view tag', () => {
  for (const [i, p] of P.entries()) {
    const d = PQ.deriveStealthPq(A.metaAddress, { esk: p.esk, m: p.m });
    assert.equal(lc(d.stealthAddress), lc(p.stealthAddress), `payment ${i} address`);
    assert.equal(lc(d.ephemeralPublicKey), lc(p.ephemeralPubKey), `payment ${i} ephemeralPubKey`);
    assert.equal(parseInt(d.viewTag, 16), p.viewTag, `payment ${i} view tag`);
  }
  const d = PQ.deriveStealthPq(B.metaAddress, { esk: G.paymentB.esk, m: G.paymentB.m });
  assert.equal(lc(d.stealthAddress), lc(G.paymentB.stealthAddress));
  assert.equal(lc(d.ephemeralPublicKey), lc(G.paymentB.ephemeralPubKey));
  assert.equal(parseInt(d.viewTag, 16), G.paymentB.viewTag);
});

t('P02 [2.5] the scanner finds every payment to A', () => {
  for (const [i, p] of P.entries()) assert.ok(PQ.openPq(scannerA, ann(p)), `payment ${i} not found`);
});

t('P03 [V3-16, 2.6] the one-time key is the frozen one and controls the address', () => {
  for (const [i, p] of P.entries()) {
    const sk = PQ.pqStealthKey(A.spendingKey, PQ.openPq(scannerA, ann(p)).ss);
    assert.equal(lc(sk), lc(p.stealthKey), `payment ${i} key`);
    assert.equal(addressOf(sk), lc(p.stealthAddress), `payment ${i}: the key does not control the address`);
  }
});

t('P04 [V3-08a] the view tag is metadata[0]; 57-byte metadata with a token block still matches', () => {
  const p = P[1];
  assert.ok(PQ.openPq(scannerA, ann(p, tag(p.viewTag) + 'ee'.repeat(24) + '00'.repeat(31) + '01')));
});

t('S01 [V3-15] malformed announcements are skips, not errors', () => {
  const g = V['V3-15'].given;
  for (const len of ['33', '1120', '1122']) skip(`official ${len} B ephemeralPubKey`, scannerA, { stealthAddress: P[0].stealthAddress, ephemeralPublicKey: lc(g.ephemeralPubKeys[len]), metadata: '0x02' });
  skip('empty metadata', scannerA, ann(P[0], '0x'));
  skip('ephemeralPubKey one byte short', scannerA, { ...ann(P[0]), ephemeralPublicKey: P[0].ephemeralPubKey.slice(0, -2) });
  skip('ephemeralPubKey one byte long', scannerA, { ...ann(P[0]), ephemeralPublicKey: P[0].ephemeralPubKey + '00' });
});

t('S02 [V3-18] a 1,121-byte ephemeralPubKey whose epk is not a valid compressed point is a skip', () => {
  for (const [name, epk] of Object.entries(V['V3-18'].given.ephemeralPubKeys)) skip(`official ${name}`, scannerA, { stealthAddress: P[0].stealthAddress, ephemeralPublicKey: lc(epk), metadata: '0x02' });
  skip('epk tag 0x04', scannerA, { ...ann(P[2]), ephemeralPublicKey: '0x04' + P[2].ephemeralPubKey.slice(4) });
});

t('S03 [V3-14] a view tag mismatch is a skip', () => {
  skip('view tag + 1', scannerA, ann(P[3], tag((P[3].viewTag + 1) % 256)));
});

t('S04 [V3-17] right view tag, different announced address is a skip', () => {
  skip('another address', scannerA, { ...ann(P[4]), stealthAddress: P[5].stealthAddress });
});

t('S05 [V3-06a, V3-14] a tampered ML-KEM ciphertext is a skip (implicit rejection, no error)', () => {
  const p = P[6], last = (parseInt(p.ephemeralPubKey.slice(-2), 16) ^ 1).toString(16).padStart(2, '0');
  skip('last ct byte flipped', scannerA, { ...ann(p), ephemeralPublicKey: p.ephemeralPubKey.slice(0, -2) + last });
});

t('S06 [2.5] a payment to another recipient is a skip, and that recipient finds it', () => {
  const q = G.paymentB, a = { stealthAddress: q.stealthAddress, ephemeralPublicKey: q.ephemeralPubKey, metadata: tag(q.viewTag) };
  skip("B's payment scanned by A", scannerA, a);
  assert.ok(PQ.openPq(scannerB, a));
});

t('the Announcer path: scanStealthPq reads the eight payments from logs and gives the frozen keys', () => {
  const word = (v) => BigInt(v).toString(16).padStart(64, '0');
  const bytes = (h) => { const s = lc(h).slice(2); return word(s.length / 2) + s.padEnd(Math.ceil(s.length / 64) * 64, '0'); };
  const logs = P.map((p) => {
    const e = bytes(p.ephemeralPubKey), m = bytes(tag(p.viewTag));
    return { topics: [T_ANNOUNCE, PQ.PQ_SCHEME_TOPIC, '0x' + '00'.repeat(12) + lc(p.stealthAddress).slice(2), '0x' + '00'.repeat(32)], data: '0x' + word(64) + word(64 + e.length / 2) + e + m };
  });
  const found = PQ.scanStealthPq(logs, scannerA, A.spendingKey);
  assert.equal(found.length, P.length);
  for (const [i, f] of found.entries()) assert.equal(lc(f.stealthPrivateKey), lc(P[i].stealthKey));
});

console.log(`${n} passed (15 of the suite's 19 cases, K02 to K05 do not apply)`);
