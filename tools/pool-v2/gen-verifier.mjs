#!/usr/bin/env node
// Writes a Groth16 verifier for BLS12-381 on the EIP-2537 precompiles from a snarkjs verification key.
// snarkjs's own Solidity template is BN254-only (EIP-196/197), so pool v2 has its own.
//
//   node tools/pool-v2/gen-verifier.mjs <verification_key.json> <ContractName> <out.sol> [label]
//
// The key's points are constants in code; VK_HASH = keccak256 of their EIP-2537 encoding (alpha ‖ beta ‖ gamma ‖
// delta ‖ IC[0..n]), as dapp/pool-v2/groth16-bls.js encodeVk writes it, so a client can check which key it proves for.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { keccak_256 } from '@noble/hashes/sha3';
import { g1, g2, encodeVk, R, Q } from '../../dapp/pool-v2/groth16-bls.js';

const [vkPath, name, outPath, label = ''] = process.argv.slice(2);
if (!vkPath || !name || !outPath) { console.error('usage: gen-verifier.mjs <vk.json> <ContractName> <out.sol> [label]'); process.exit(2); }
const vk = JSON.parse(readFileSync(vkPath, 'utf8'));
if (vk.protocol !== 'groth16' || vk.curve !== 'bls12381') throw new Error(`not a groth16/bls12381 key: ${vk.protocol}/${vk.curve}`);
const n = vk.nPublic;
if (vk.IC.length !== n + 1) throw new Error('IC length');

// EIP-2537 prices. A failed precompile call burns all the gas it was given, so each call is given a bounded amount, not everything:
// a bad proof then costs the caller that much, not 63/64 of the transaction. The amount is the price times MARGIN. The pool is
// immutable, and a call given less than its price fails and reads as "proof invalid": a fork that raised a precompile's price would
// then freeze every exit for ever. A margin of 2 keeps exits working through a repricing of up to 2x, and costs only the sender of a
// garbage proof (never an honest one: a call that succeeds uses its price, not what it was given).
const MARGIN = 2;
const G1MSM_DISCOUNT = [1000, 949, 848, 797, 764, 750, 738, 728, 719, 712, 705, 698, 692, 687, 682, 677]; // k = 1..16
if (n < 1 || n > G1MSM_DISCOUNT.length) throw new Error(`${n} public inputs: discount table covers 1..16`);
const msmPrice = (k) => Math.floor((k * 12000 * G1MSM_DISCOUNT[k - 1]) / 1000);
const msmGas = (k) => msmPrice(k) * MARGIN;
const MSM_GAS = msmGas(n);
const ADD_GAS = 375 * MARGIN;
const PAIRING_GAS = (32600 * 4 + 37700) * MARGIN;

const vkHex = encodeVk(vk).slice(2);
const vkHash = '0x' + Buffer.from(keccak_256(Buffer.from(vkHex, 'hex'))).toString('hex');
const words = (hex) => hex.match(/.{64}/g).map((w) => '0x' + w); // 32-byte words
const h = (x) => '0x' + x.toString(16).padStart(64, '0');

// mstore lines writing `hex` (a whole number of words) at `base + off`.
const store = (hex, base, off) => words(hex).map((w, i) => `mstore(add(${base}, ${off + 32 * i}), ${w})`);

const lines = [];
const P = 'p';            // pairing input: 4 slots of G1 (128) ‖ G2 (256)
const S = 'add(p, 1536)'; // scratch: MSM input, then G1ADD input, then the pairing's output word
// slot 0: -A, B
lines.push(`// slot 0: -A, B`);
lines.push(`calldatacopy(${P}, proof.offset, 64)`);
lines.push(`{`);
lines.push(`    let yHi := calldataload(add(proof.offset, 64))`);
lines.push(`    let yLo := calldataload(add(proof.offset, 96))`);
lines.push(`    // y' = Q - y over the two words; y = 0 or y >= Q gives a value that is not a canonical Fp encoding, which the`);
lines.push(`    // pairing precompile refuses`);
lines.push(`    mstore(add(${P}, 96), sub(Q_LO, yLo))`);
lines.push(`    mstore(add(${P}, 64), sub(sub(Q_HI, yHi), lt(Q_LO, yLo)))`);
lines.push(`}`);
lines.push(`calldatacopy(add(${P}, 128), add(proof.offset, 128), 256)`);
lines.push(`// slot 1: alpha, beta`);
lines.push(...store(g1(vk.vk_alpha_1), P, 384));
lines.push(...store(g2(vk.vk_beta_2), P, 512));
lines.push(`// slot 2: vk_x (below), gamma`);
lines.push(...store(g2(vk.vk_gamma_2), P, 896));
lines.push(`// slot 3: C, delta`);
lines.push(`calldatacopy(add(${P}, 1152), add(proof.offset, 384), 128)`);
lines.push(...store(g2(vk.vk_delta_2), P, 1280));
lines.push(`// vk_x = IC[0] + sum pub[i] IC[i + 1]: one G1MSM over the points whose input is not 0 (0 IC[i + 1] adds nothing, and the`);
lines.push(`// precompile is priced by its number of pairs), then G1ADD. With every input 0 the sum is the point at infinity (all zero bytes).`);
lines.push(`let s := ${S}`);
lines.push(`let q := s`);
for (let i = 0; i < n; i++) {
  lines.push(`{`);
  lines.push(`    let x := calldataload(add(pub, ${32 * i}))`);
  lines.push(`    if x {`);
  lines.push(...store(g1(vk.IC[i + 1]), 'q', 0).map((l) => `        ${l}`));
  lines.push(`        mstore(add(q, 128), x)`);
  lines.push(`        q := add(q, 160)`);
  lines.push(`    }`);
  lines.push(`}`);
}
lines.push(`let ok := 1`);
lines.push(`switch div(sub(q, s), 160)`);
lines.push(`case 0 {`);
lines.push(`    mstore(s, 0)`);
lines.push(`    mstore(add(s, 32), 0)`);
lines.push(`    mstore(add(s, 64), 0)`);
lines.push(`    mstore(add(s, 96), 0)`);
lines.push(`}`);
for (let k = 1; k <= n; k++) lines.push(`case ${k} { ok := staticcall(${msmGas(k)}, 0x0c, s, ${160 * k}, s, 128) }`);
lines.push(...store(g1(vk.IC[0]), 's', 128));
lines.push(`ok := and(ok, staticcall(${ADD_GAS}, 0x0b, s, 256, add(${P}, 768), 128))`);
lines.push(`ok := and(ok, staticcall(${PAIRING_GAS}, 0x0f, ${P}, 1536, s, 32))`);
lines.push(`r := and(ok, eq(mload(s), 1))`);

const sol = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

// Generated by tools/pool-v2/gen-verifier.mjs from a snarkjs verification key${label ? ` (${label})` : ''}. Do not edit.

/// @title ${name}
/// @notice Groth16 verifier over BLS12-381 on the EIP-2537 precompiles (Prague), for one fixed verifying key.
///         \`proof\` is A (G1, 128 bytes) ‖ B (G2, 256 bytes) ‖ C (G1, 128 bytes) in EIP-2537 encoding; \`pub\` holds
///         the ${n} public inputs in circuit order. Returns false, never reverts, on any bad input:
///         - a proof that is not 512 bytes;
///         - a public input >= R (the G1MSM precompile takes any 32-byte scalar, so x and x + R would both verify);
///         - a point off the curve, outside its prime-order subgroup or not canonically encoded (the MSM and pairing
///           precompiles check every point; a failed precompile call is a false result).
///         Each precompile call is given ${MARGIN}x its EIP-2537 price (MSM by its number of pairs, the inputs that are not 0: at
///         most ${MSM_GAS}; G1ADD ${ADD_GAS}, pairing ${PAIRING_GAS}), because a failed call burns all the gas it was given. The
///         margin keeps exits working if a fork raises a price (a call given less than its price fails, which reads as an invalid proof).
contract ${name} {
    /// The BLS12-381 scalar field.
    uint256 internal constant R = ${h(R)};
    /// The base field modulus Q (381 bits) as two words.
    uint256 internal constant Q_HI = ${h(Q >> 256n)};
    uint256 internal constant Q_LO = ${h(Q & ((1n << 256n) - 1n))};
    uint256 public constant N_PUBLIC = ${n};
    /// keccak256 of alpha ‖ beta ‖ gamma ‖ delta ‖ IC[0..${n}] in EIP-2537 encoding.
    bytes32 public constant VK_HASH = ${vkHash};

    function verifyProof(bytes calldata proof, uint256[${n}] calldata pub) external view returns (bool r) {
        if (proof.length != 512) return false;
        for (uint256 i; i < ${n}; ++i) {
            if (pub[i] >= R) return false;
        }
        assembly ("memory-safe") {
            let p := mload(0x40)
${lines.map((l) => '            ' + l).join('\n')}
        }
    }
}
`;
writeFileSync(outPath, sol);
console.log(`${name}: ${n} public inputs, VK_HASH ${vkHash}`);
