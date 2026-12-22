#!/usr/bin/env node
// Test fixture for the EIP-2537 verifier: a DEV setup (one local contribution, toxic waste discarded but NOT a
// ceremony) of dapp/circuits/pool-v2/test/pub8.circom, its verifier, and proofs plus bad points to throw at it.
//
//   node tools/pool-v2/make-pub8-fixture.mjs <dev.ptau>
// Writes contracts/poolv2/test/fixtures/pub8.json and contracts/poolv2/test/Pub8VerifierBLS.sol.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as snarkjs from 'snarkjs';
import { getCurveFromName } from 'ffjavascript';
import { encodeProof, g1, R, Q } from '../../dapp/pool-v2/groth16-bls.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ptau = process.argv[2];
if (!ptau) { console.error('usage: make-pub8-fixture.mjs <dev.ptau>'); process.exit(2); }
const build = join(ROOT, 'dapp/circuits/pool-v2/build');
const r1cs = join(build, 'pub8.r1cs');
const wasm = join(build, 'pub8_js/pub8.wasm');
const zkey0 = join(build, 'pub8_0.zkey'), zkey = join(build, 'pub8_dev.zkey');

await snarkjs.zKey.newZKey(r1cs, ptau, zkey0);
await snarkjs.zKey.contribute(zkey0, zkey, 'DEV pub8', randomBytes(32).toString('hex'));
const vk = await snarkjs.zKey.exportVerificationKey(zkey);
writeFileSync(join(build, 'pub8_vk.json'), JSON.stringify(vk, null, 1));

const curve = await getCurveFromName('bls12381', true);
const rnd = () => BigInt('0x' + randomBytes(32).toString('hex')) % R;

// Square root in Fr by Tonelli-Shanks (ffjavascript's Fr.sqrt did not return on a non-residue here), or null.
function sqrtR(a) {
  const pw = (b, e) => { let r = 1n; b %= R; while (e > 0n) { if (e & 1n) r = (r * b) % R; b = (b * b) % R; e >>= 1n; } return r; };
  if (a === 0n) return 0n;
  if (pw(a, (R - 1n) / 2n) !== 1n) return null;
  let q = R - 1n, s = 0n;
  while ((q & 1n) === 0n) { q >>= 1n; s++; }
  let z = 2n;
  while (pw(z, (R - 1n) / 2n) !== R - 1n) z++;
  let m = s, c = pw(z, q), t = pw(a, q), r = pw(a, (q + 1n) / 2n);
  while (t !== 1n) {
    let i = 0n, t2 = t;
    while (t2 !== 1n) { t2 = (t2 * t2) % R; i++; }
    const b = pw(c, 1n << (m - i - 1n));
    m = i; c = (b * b) % R; t = (t * c) % R; r = (r * b) % R;
  }
  return r;
}

// Inputs x[8] whose sum of squares is a square in Fr, so w exists.
async function prove() {
  for (;;) {
    const x = Array.from({ length: 8 }, rnd);
    const acc = x.reduce((s, v) => (s + v * v) % R, 0n);
    const w = sqrtR(acc);
    if (w === null) continue;
    const { proof, publicSignals } = await snarkjs.groth16.fullProve(
      { x: x.map(String), w: w.toString() }, wasm, zkey);
    if (!(await snarkjs.groth16.verify(vk, publicSignals, proof))) throw new Error('snarkjs refused its own proof');
    return { proof: encodeProof(proof), pub: publicSignals.map((s) => '0x' + BigInt(s).toString(16).padStart(64, '0')) };
  }
}
const proofs = [];
for (let i = 0; i < 3; i++) proofs.push(await prove());

// A G1 point on the curve y^2 = x^3 + 4 but (almost surely) outside the order-R subgroup, checked below.
const mod = (a, m) => ((a % m) + m) % m;
const pow = (b, e, m) => { let r = 1n; b = mod(b, m); while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; };
let offSub = null;
for (let x = 1n; !offSub; x++) {
  const rhs = mod(x * x * x + 4n, Q);
  const y = pow(rhs, (Q + 1n) / 4n, Q); // Q = 3 mod 4
  if ((y * y) % Q !== rhs) continue;
  offSub = { x, y };
}
// Check it: on the curve, and R * P is not the identity (so P is outside the subgroup).
{
  const P = curve.G1.fromObject([offSub.x, offSub.y, 1n]);
  const rBytes = new Uint8Array(32);
  let v = R; for (let i = 0; i < 32; i++) { rBytes[i] = Number(v & 0xffn); v >>= 8n; }
  if (curve.G1.isZero(curve.G1.timesScalar(P, rBytes))) throw new Error('point is in the subgroup');
  if (!curve.G1.isValid(P)) throw new Error('point not on the curve');
}
const offSubgroupG1 = g1([offSub.x, offSub.y, 1n]);
const offCurveG1 = g1([offSub.x, mod(offSub.y + 1n, Q), 1n]);

const out = {
  note: 'DEV setup, not a ceremony: tools/pool-v2/make-pub8-fixture.mjs',
  vk_hash: null,
  proofs,
  offSubgroupG1: '0x' + offSubgroupG1,
  offCurveG1: '0x' + offCurveG1,
};
mkdirSync(join(ROOT, 'contracts/poolv2/test/fixtures'), { recursive: true });
const sol = join(ROOT, 'contracts/poolv2/test/Pub8VerifierBLS.sol');
const log = execFileSync('node', [join(ROOT, 'tools/pool-v2/gen-verifier.mjs'), join(build, 'pub8_vk.json'), 'Pub8VerifierBLS', sol, 'DEV pub8 test key']).toString();
out.vk_hash = log.match(/VK_HASH (0x[0-9a-f]{64})/)[1];
writeFileSync(join(ROOT, 'contracts/poolv2/test/fixtures/pub8.json'), JSON.stringify(out, null, 1) + '\n');
console.log(log.trim());
await curve.terminate();
process.exit(0);
