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
function lift(bytes) {
  if (bytes?.length !== 33 || (bytes[0] !== 2 && bytes[0] !== 3)) return null;
  const x = BigInt('0x' + bytesToHex(bytes.subarray(1)));
  if (x >= P) return null;
  const y2 = (x * x % P * x + 7n) % P, y = sqrt(y2);
  if (y * y % P !== y2) return null;
  return [x, (y & 1n) === BigInt(bytes[0] & 1) ? y : P - y];
}

// The non-adjacent form of a scalar, most significant digit first.
export function naf(k) {
  const d = [];
  while (k > 0n) {
    let z = 0;
    if (k & 1n) { z = (k & 3n) === 1n ? 1 : -1; k -= BigInt(z); }
    d.push(z); k >>= 1n;
  }
  return d.reverse();
}

// digits × (x, y), as the 33 compressed bytes of the result, or null at infinity. Jacobian coordinates, one inversion at the end.
export function mulCompressed(point, digits) {
  const pt = lift(point);
  if (!pt) return null;
  const [x2, y2] = pt, ny2 = P - y2;
  let X = 0n, Y = 1n, Z = 0n;
  const dbl = () => {
    const A = X * X % P, B = Y * Y % P, C = B * B % P, t = X + B;
    const D = mod(2n * (t * t - A - C)), E = 3n * A, X3 = mod(E * E - 2n * D);
    const Z3 = 2n * Y * Z % P;
    Y = mod(E * (D - X3) - 8n * C); X = X3; Z = Z3;
  };
  for (const z of digits) {
    if (Z !== 0n) dbl();
    if (!z) continue;
    const sy = z > 0 ? y2 : ny2;
    if (Z === 0n) { X = x2; Y = sy; Z = 1n; continue; }
    const ZZ = Z * Z % P, H = mod(x2 * ZZ - X), r = mod(sy * ZZ % P * Z - Y);
    if (H === 0n) { if (r === 0n) dbl(); else Z = 0n; continue; }
    const HH = H * H % P, HHH = H * HH % P, V = X * HH % P, X3 = mod(r * r - HHH - 2n * V);
    Y = mod(r * (V - X3) - Y * HHH); Z = Z * H % P; X = X3;
  }
  if (Z === 0n) return null;
  const i = invert(Z), ii = i * i % P, x = X * ii % P, y = Y * ii % P * i % P;
  const out = new Uint8Array(33);
  out[0] = y & 1n ? 3 : 2;
  out.set(hexToBytes(x.toString(16).padStart(64, '0')), 1);
  return out;
}

const TAG = sha256(new TextEncoder().encode('BIP0352/SharedSecret'));
const K0 = new Uint8Array(4);

// keys: [{ scanPriv, spendPub }]. Returns a screen over index entries { tweak, outputs: [{ xonly }] }.
export function makeSpScreen(keys) {
  const sets = keys.map((k) => ({ digits: naf(BigInt('0x' + bytesToHex(k.scanPriv))), spend: secp.ProjectivePoint.fromHex(bytesToHex(k.spendPub)) }));
  return (entry) => {
    const tweak = hexToBytes(entry.tweak);
    for (const s of sets) {
      const shared = mulCompressed(tweak, s.digits);
      if (!shared) continue;
      const t = BigInt('0x' + bytesToHex(sha256(concatBytes(TAG, TAG, shared, K0)))) % secp.CURVE.n;
      if (!t) continue;
      const want = bytesToHex(secp.ProjectivePoint.BASE.multiply(t).add(s.spend).toRawBytes(true).subarray(1));
      if (entry.outputs.some((o) => o.xonly === want)) return true;
    }
    return false;
  };
}
