// Groth16 over BLS12-381 in EIP-2537's encoding, for pool v2's verifier (contracts/poolv2/src/Groth16VerifierBLS.sol).
//
// EIP-2537 encodings (https://eips.ethereum.org/EIPS/eip-2537):
//   Fp   64 bytes: 16 zero bytes, then the 48-byte big-endian value
//   Fp2  128 bytes: c0 then c1
//   G1   128 bytes: x, y          (the point at infinity: all zero)
//   G2   256 bytes: x (Fp2), y (Fp2)
// A proof is A (G1) ‖ B (G2) ‖ C (G1) = 512 bytes. snarkjs writes points as decimal strings in projective form
// with z = 1 (or z = 0 for infinity); its Fp2 elements are [c0, c1].

export const R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
export const Q = 0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn;

const fp = (x) => {
  const v = BigInt(x);
  if (v < 0n || v >= Q) throw new Error('groth16-bls: not an Fp element');
  return v.toString(16).padStart(128, '0');
};
const isZero = (z) => (Array.isArray(z) ? z.every((c) => BigInt(c) === 0n) : BigInt(z) === 0n);

/** A G1 point (snarkjs [x, y, z]) as 128 bytes of hex, no 0x. */
export function g1(p) {
  if (p.length === 3 && isZero(p[2])) return '0'.repeat(256);
  if (p.length === 3 && BigInt(p[2]) !== 1n) throw new Error('groth16-bls: G1 point not affine');
  return fp(p[0]) + fp(p[1]);
}

/** A G2 point (snarkjs [[x0, x1], [y0, y1], [z0, z1]]) as 256 bytes of hex, no 0x. */
export function g2(p) {
  if (p.length === 3 && isZero(p[2])) return '0'.repeat(512);
  if (p.length === 3 && !(BigInt(p[2][0]) === 1n && BigInt(p[2][1]) === 0n)) throw new Error('groth16-bls: G2 point not affine');
  return fp(p[0][0]) + fp(p[0][1]) + fp(p[1][0]) + fp(p[1][1]);
}

/** A snarkjs Groth16 proof as the verifier's 512-byte `proof` argument (0x-hex). */
export function encodeProof(proof) {
  return '0x' + g1(proof.pi_a) + g2(proof.pi_b) + g1(proof.pi_c);
}

/** The verifying key's points in the verifier's order: alpha, beta, gamma, delta, IC[0..n] (0x-hex). */
export function encodeVk(vk) {
  return '0x' + g1(vk.vk_alpha_1) + g2(vk.vk_beta_2) + g2(vk.vk_gamma_2) + g2(vk.vk_delta_2) + vk.IC.map(g1).join('');
}
