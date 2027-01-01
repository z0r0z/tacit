// Silent-payment (BIP-352) detection, fast enough to run a scan in the page: "is any of this transaction's taproot outputs the first payment to these keys".
// It only screens. A transaction it names is matched again by the wallet's own receiver code (tacit.js spMatchIndexedTx) before anything is recorded.
// The arithmetic is variable time: it runs on this device over public points, and nothing it times leaves the page.
import { secp, sha256, concatBytes, hexToBytes, bytesToHex } from './vendor/tacit-deps.min.js';

const P = (1n << 256n) - (1n << 32n) - 977n;               // the field prime of secp256k1
const mod = (a) => { const r = a % P; return r < 0n ? r + P : r; };

function invert(a) {
  let lo = mod(a), hi = P, x = 1n, y = 0n;
  while (lo > 1n) { const q = hi / lo; [lo, hi] = [hi - q * lo, lo]; [x, y] = [y - q * x, x]; }
  if (lo !== 1n) throw new Error('not invertible');
  return mod(x);
}

function sqrt(a) {                                    // P ≡ 3 (mod 4): a^((P+1)/4)
  let r = 1n, b = a, e = (P + 1n) >> 2n;
  while (e) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; }
  return r;
}

// A compressed point as affine [x, y], or null when it is not on the curve.
export function lift(bytes) {
  if (bytes?.length !== 33 || (bytes[0] !== 2 && bytes[0] !== 3)) return null;
  const x = BigInt('0x' + bytesToHex(bytes.subarray(1)));
  if (x >= P) return null;
  const y2 = (x * x % P * x + 7n) % P, y = sqrt(y2);
  if (y * y % P !== y2) return null;
  return [x, (y & 1n) === BigInt(bytes[0] & 1) ? y : P - y];
}

// The non-adjacent form of a scalar of either sign, least significant digit first.
function naf(k) {
  const d = [], neg = k < 0n;
  if (neg) k = -k;
  while (k > 0n) {
    let z = 0;
    if (k & 1n) { z = (k & 3n) === 1n ? 1 : -1; k -= BigInt(z); }
    d.push(neg ? -z : z); k >>= 1n;
  }
  return d;
}

// secp256k1's endomorphism: LAMBDA·(x, y) = (BETA·x, y). A scalar split as k1 + k2·LAMBDA, each half as long, needs half the doublings.
const N = secp.CURVE.n;
const BETA = 0x7ae96a2b657c07106e64479eac3434e99cf0497512f58995c1396c28719501een;
const LAMBDA = 0x5363ad4cc05c30e0a5261c028812645a122e22ea20816678df02967c1b23bd72n;
const A1 = 0x3086d221a7d46bcde86c90e49284eb15n, B1 = -0xe4437ed6010e88286f547fa90abfe4c3n, A2 = 0x114ca50f7a8e2f3f657c1108d9d44cfd8n, B2 = A1;

// A scalar made ready for mulCompressed: once per key, used for every transaction.
export function prepare(k) {
  const c1 = (B2 * k + N / 2n) / N, c2 = (-B1 * k + N / 2n) / N;
  const k1 = k - c1 * A1 - c2 * A2, k2 = -c1 * B1 - c2 * B2;
  if ((k1 + k2 * LAMBDA - k) % N !== 0n) throw new Error('scalar split failed');
  const d1 = naf(k1), d2 = naf(k2), out = [];
  for (let i = Math.max(d1.length, d2.length) - 1; i >= 0; i--) out.push([d1[i] || 0, d2[i] || 0]);
  return out;
}

// k × point, as the 33 compressed bytes of the result, or null at infinity. Jacobian coordinates, one inversion at the end.
export function mulCompressed([x, y], prepared) {
  const bx = x * BETA % P, ny = P - y;
  let X = 0n, Y = 1n, Z = 0n;
  const dbl = () => {
    const A = X * X % P, B = Y * Y % P, C = B * B % P, t = X + B;
    const D = mod(2n * (t * t - A - C)), E = 3n * A, X3 = mod(E * E - 2n * D);
    Z = 2n * Y * Z % P;
    Y = mod(E * (D - X3) - 8n * C); X = X3;
  };
  const add = (x2, y2) => {
    if (Z === 0n) { X = x2; Y = y2; Z = 1n; return; }
    const ZZ = Z * Z % P, H = mod(x2 * ZZ - X), r = mod(y2 * ZZ % P * Z - Y);
    if (H === 0n) { if (r === 0n) dbl(); else Z = 0n; return; }
    const HH = H * H % P, HHH = H * HH % P, V = X * HH % P, X3 = mod(r * r - HHH - 2n * V);
    Y = mod(r * (V - X3) - Y * HHH); Z = Z * H % P; X = X3;
  };
  for (const [a, b] of prepared) {
    if (Z !== 0n) dbl();
    if (a) add(x, a > 0 ? y : ny);
    if (b) add(bx, b > 0 ? y : ny);
  }
  if (Z === 0n) return null;
  const i = invert(Z), ii = i * i % P, rx = X * ii % P, ry = Y * ii % P * i % P;
  const out = new Uint8Array(33);
  out[0] = ry & 1n ? 3 : 2;
  out.set(hexToBytes(rx.toString(16).padStart(64, '0')), 1);
  return out;
}

const TAG = sha256(new TextEncoder().encode('BIP0352/SharedSecret'));
const K0 = new Uint8Array(4);

// keys: [{ scanPriv, spendPub }]. Returns a screen over index entries { tweak, outputs: [{ xonly }] }.
export function makeSpScreen(keys) {
  const sets = keys.map((k) => ({ scan: prepare(BigInt('0x' + bytesToHex(k.scanPriv))), spend: secp.ProjectivePoint.fromHex(bytesToHex(k.spendPub)) }));
  return (entry) => {
    const tweak = lift(hexToBytes(entry.tweak));
    if (!tweak) return false;
    for (const s of sets) {
      const shared = mulCompressed(tweak, s.scan);
      if (!shared) continue;
      const t = BigInt('0x' + bytesToHex(sha256(concatBytes(TAG, TAG, shared, K0)))) % secp.CURVE.n;
      if (!t) continue;
      const want = bytesToHex(secp.ProjectivePoint.BASE.multiply(t).add(s.spend).toRawBytes(true).subarray(1));
      if (entry.outputs.some((o) => o.xonly === want)) return true;
    }
    return false;
  };
}
