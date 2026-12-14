// Pool v2's note model for the circuit tests and the contract fixtures: the wallet's own (dapp/pool-v2/model.js), plus
// a deterministic memo stand-in that only fixtures use. Design: /Users/z/praxis-notes/designs/confidential-pool-v2.md §3-§5.
import { keccak_256 } from '@noble/hashes/sha3';
import { MEMO_BYTES } from '../../dapp/pool-v2/model.js';

export * from '../../dapp/pool-v2/model.js';

export function memoBytes(seed) {
  // Deterministic stand-in for an encrypted memo (fixtures only): keccak stream of the seed.
  const out = new Uint8Array(MEMO_BYTES);
  for (let off = 0, ctr = 0; off < MEMO_BYTES; off += 32, ctr++) {
    out.set(keccak_256(new TextEncoder().encode(`${seed}:${ctr}`)).subarray(0, Math.min(32, MEMO_BYTES - off)), off);
  }
  return out;
}
