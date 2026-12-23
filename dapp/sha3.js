// SHA3-256 (FIPS 202), for ERC-8441's hybrid combiner, which the vendored bundle does not carry (it has keccak_256, whose padding differs).
// Keccak-f[1600] on 32-bit lane halves. Small and slow: an ERC-8441 combiner input is about 2.4 kB, a few hundred microseconds here.
// Checked against Node's own sha3-256 and, with Keccak padding, against the bundle's keccak_256 (tests/stealth-pq.test.mjs).
const RC = [
  0x00000001, 0x00000000, 0x00008082, 0x00000000, 0x0000808a, 0x80000000, 0x80008000, 0x80000000, 0x0000808b, 0x00000000, 0x80000001, 0x00000000,
  0x80008081, 0x80000000, 0x00008009, 0x80000000, 0x0000008a, 0x00000000, 0x00000088, 0x00000000, 0x80008009, 0x00000000, 0x8000000a, 0x00000000,
  0x8000808b, 0x00000000, 0x0000008b, 0x80000000, 0x00008089, 0x80000000, 0x00008003, 0x80000000, 0x00008002, 0x80000000, 0x00000080, 0x80000000,
  0x0000800a, 0x00000000, 0x8000000a, 0x80000000, 0x80008081, 0x80000000, 0x00008080, 0x80000000, 0x80000001, 0x00000000, 0x80008008, 0x80000000,
];
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];

function rotl(lo, hi, n) {
  if (n === 0) return [lo, hi];
  if (n >= 32) { [lo, hi] = [hi, lo]; n -= 32; }
  if (n === 0) return [lo, hi];
  return [((lo << n) | (hi >>> (32 - n))) >>> 0, ((hi << n) | (lo >>> (32 - n))) >>> 0];
}

function f1600(s) {
  const C = new Uint32Array(10), B = new Uint32Array(50);
  for (let r = 0; r < 24; r++) {
    for (let x = 0; x < 5; x++) for (let h = 0; h < 2; h++) C[x * 2 + h] = s[x * 2 + h] ^ s[x * 2 + 10 + h] ^ s[x * 2 + 20 + h] ^ s[x * 2 + 30 + h] ^ s[x * 2 + 40 + h];
    for (let x = 0; x < 5; x++) {
      const [rl, rh] = rotl(C[((x + 1) % 5) * 2], C[((x + 1) % 5) * 2 + 1], 1);
      const dl = C[((x + 4) % 5) * 2] ^ rl, dh = C[((x + 4) % 5) * 2 + 1] ^ rh;
      for (let y = 0; y < 5; y++) { s[(y * 5 + x) * 2] ^= dl; s[(y * 5 + x) * 2 + 1] ^= dh; }
    }
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) {
      const i = y * 5 + x, [l, h] = rotl(s[i * 2], s[i * 2 + 1], ROT[i]), j = ((2 * x + 3 * y) % 5) * 5 + y;
      B[j * 2] = l; B[j * 2 + 1] = h;
    }
    for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) for (let h = 0; h < 2; h++) {
      const i = (y * 5 + x) * 2 + h;
      s[i] = B[i] ^ (~B[(y * 5 + (x + 1) % 5) * 2 + h] & B[(y * 5 + (x + 2) % 5) * 2 + h]);
    }
    s[0] ^= RC[r * 2]; s[1] ^= RC[r * 2 + 1];
  }
}

/// Keccak sponge, 256-bit output, rate 136. `pad` 0x06 is SHA3-256, 0x01 is the original Keccak-256.
export function sponge256(msg, pad = 0x06) {
  const rate = 136, s = new Uint32Array(50), len = msg.length, blocks = Math.floor(len / rate) + 1, buf = new Uint8Array(blocks * rate);
  buf.set(msg); buf[len] ^= pad; buf[buf.length - 1] ^= 0x80;
  for (let b = 0; b < blocks; b++) {
    for (let i = 0; i < rate / 4; i++) { const o = b * rate + i * 4; s[i] ^= buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16) | (buf[o + 3] << 24); }
    f1600(s);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) { out[i * 4] = s[i] & 0xff; out[i * 4 + 1] = (s[i] >>> 8) & 0xff; out[i * 4 + 2] = (s[i] >>> 16) & 0xff; out[i * 4 + 3] = s[i] >>> 24; }
  return out;
}
export const sha3_256 = (msg) => sponge256(msg, 0x06);
