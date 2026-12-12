// Poseidon2 over the BLS12-381 scalar field, as pool v2 uses it (design: confidential pool v2, section 7).
// The HorizenLabs reference instances t = 3 and t = 4: S-box x^5, 4 full rounds, 56 partial rounds, 4 full rounds.
// Constants are generated from the reference file (tools/pool-v2/gen-poseidon2.mjs); the permutation follows the
// reference's poseidon2.rs step for step. Plain BigInt, no dependencies.
//
//   h2(tag, a, b)    = permute3([a, b, tag])[0]          (tag 0 = a Merkle node: the reference's own compress)
//   h3(tag, a, b, c) = permute4([a, b, c, tag])[0]
import { RC3, RC4, DIAG4_M_1 } from './poseidon2-bls-constants.js';

export const R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;

const rc3 = RC3.map((r) => r.map(BigInt));
const rc4 = RC4.map((r) => r.map(BigInt));
const d4 = DIAG4_M_1.map(BigInt);
const RF_HALF = 4, RP = 56, ROUNDS = 64;

const mod = (x) => { const y = x % R; return y < 0n ? y + R : y; };
const sbox = (x) => { const x2 = (x * x) % R; return (((x2 * x2) % R) * x) % R; };

function ext3(s) {
  const sum = s[0] + s[1] + s[2];
  s[0] = mod(s[0] + sum); s[1] = mod(s[1] + sum); s[2] = mod(s[2] + sum);
}
function int3(s) {
  const sum = s[0] + s[1] + s[2];
  s[0] = mod(s[0] + sum); s[1] = mod(s[1] + sum); s[2] = mod(2n * s[2] + sum);
}
function ext4(s) {
  const t0 = s[0] + s[1], t1 = s[2] + s[3];
  const t2 = 2n * s[1] + t1, t3 = 2n * s[3] + t0;
  const t4 = 4n * t1 + t3, t5 = 4n * t0 + t2;
  s[0] = mod(t3 + t5); s[1] = mod(t5); s[2] = mod(t2 + t4); s[3] = mod(t4);
}
function int4(s) {
  const sum = s[0] + s[1] + s[2] + s[3];
  for (let i = 0; i < 4; i++) s[i] = mod(s[i] * d4[i] + sum);
}

function check(input, t) {
  if (!Array.isArray(input) || input.length !== t) throw new Error(`poseidon2-bls: t = ${t} takes ${t} elements`);
  return input.map((x) => {
    const v = BigInt(x);
    if (v < 0n || v >= R) throw new Error('poseidon2-bls: an input is not a field element (0 <= x < R)');
    return v;
  });
}

function permute(input, t, rc, ext, intl) {
  const s = check(input, t);
  ext(s);
  for (let r = 0; r < ROUNDS; r++) {
    if (r < RF_HALF || r >= RF_HALF + RP) {
      for (let j = 0; j < t; j++) s[j] = sbox(mod(s[j] + rc[r][j]));
      ext(s);
    } else {
      s[0] = sbox(mod(s[0] + rc[r][0]));
      intl(s);
    }
  }
  return s;
}

export const permute3 = (input) => permute(input, 3, rc3, ext3, int3);
export const permute4 = (input) => permute(input, 4, rc4, ext4, int4);

/** Two-to-one hash with a domain tag in the third lane. */
export const h2 = (tag, a, b) => permute3([a, b, tag])[0];
/** Three-to-one hash with a domain tag in the fourth lane. */
export const h3 = (tag, a, b, c) => permute4([a, b, c, tag])[0];

/** Domain tags (pool v2 note model). NODE = 0 makes a tree node the reference's compress([l, r, 0])[0]. */
export const TAG = Object.freeze({ NODE: 0n, NPK: 1n, INNER: 2n, LEAF: 3n, NF: 4n });
