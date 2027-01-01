// dapp/sp-fast.js, the screen a silent-payment scan runs over every indexed transaction: its multiplication is the library's, and it names exactly the payments the wallet's own matcher finds.
// Run: node tests/sp-fast.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { secp, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { naf, mulCompressed, makeSpScreen } from '../dapp/sp-fast.js';

const N = secp.CURVE.n, G = secp.ProjectivePoint.BASE;
const scalar = () => (BigInt('0x' + randomBytes(32).toString('hex')) % (N - 1n)) + 1n;
const hex = (b) => bytesToHex(b);
const same = (k, point) => assert.equal(hex(mulCompressed(point.toRawBytes(true), naf(k))), hex(point.multiply(k).toRawBytes(true)), `k=${k}`);
for (let i = 0; i < 200; i++) same(scalar(), G.multiply(scalar()));
for (const k of [1n, 2n, 3n, 4n, 7n, N - 1n, N - 2n, 1n << 255n]) { same(k, G); same(k, G.multiply(scalar())); }
assert.equal(mulCompressed(new Uint8Array(33), naf(5n)), null);
assert.equal(mulCompressed(new Uint8Array([2, ...new Uint8Array(31), 5]), naf(5n)), null);   // x = 5 is not on the curve

const T = await import('../dapp/bip352.js');
const key = () => Uint8Array.from(Buffer.from(scalar().toString(16).padStart(64, '0'), 'hex'));
const mine = { scanPriv: key() }, other = { scanPriv: key() };
for (const k of [mine, other]) k.spendPub = G.multiply(scalar()).toRawBytes(true);
const screen = makeSpScreen([other, mine]), stranger = makeSpScreen([other]);
const scanPub = secp.getPublicKey(mine.scanPriv, true);
for (let i = 0; i < 25; i++) {
  const tweakPoint = G.multiply(scalar());
  // the sender's side of the same shared secret: tweak · b_scan = B_scan · a, here written as the receiver computes it
  const shared = tweakPoint.multiply(BigInt('0x' + hex(mine.scanPriv))).toRawBytes(true);
  const t = BigInt('0x' + hex(T.bip352TaggedHash('BIP0352/SharedSecret', shared, T.bip352U32be(0)))) % N;
  const paid = hex(G.multiply(t).add(secp.ProjectivePoint.fromHex(hex(mine.spendPub))).toRawBytes(true).subarray(1));
  const entry = { tweak: hex(tweakPoint.toRawBytes(true)), outputs: [{ xonly: hex(randomBytes(32)) }, { xonly: paid }] };
  assert.equal(screen(entry), true);
  assert.equal(stranger(entry), false);
  assert.equal(screen({ ...entry, outputs: [entry.outputs[0]] }), false);
}
assert.ok(scanPub.length === 33);

const m = makeSpScreen([mine]), e = { tweak: hex(G.multiply(scalar()).toRawBytes(true)), outputs: [{ xonly: '00'.repeat(32) }] };
const at = performance.now(); for (let i = 0; i < 200; i++) m(e);
console.log(`sp-fast: ok (${((performance.now() - at) / 200).toFixed(2)} ms a transaction per key set)`);
