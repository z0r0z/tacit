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
// Takes a finished ceremony key only.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const G2_GENERATOR = [
  ['352701069587466618187139116011060144890029952792775240219908644239793785735715026873347600343865175952761926303160', '3059144344244213709971259814753781636986470325476647558659373206291635324768958432433509563104347017837885763365758'],
  ['1985150602287291935568054521177171638300868978215655730859378665066344726373823718423869104263333984641494340347905', '927553665492332455747201965776037880757740193453592970025027978793976877002675564980949289727957565575433344219582'],
  ['1', '0'],
];
if (same(vk.vk_delta_2, vk.vk_gamma_2) || same(vk.vk_delta_2, G2_GENERATOR)) throw new Error('not a finished ceremony key');
if (vk.IC.some((p) => BigInt(p[2]) === 0n)) throw new Error('bad IC point');

// Gas for the precompile calls. Each call is given gas(), everything left (the EVM passes at most 63/64 of it). The pool is immutable, and a
// call given less than its price fails and reads as "proof invalid": any fixed allowance, however generous, would freeze every exit for
// ever the day a fork reprices a precompile past it (an allowance that was 2x the price at 0xb, 0xc and 0xf was exactly that bet). What it
// costs is paid only by whoever sends a proof that makes a precompile fail (a point off the curve or outside its subgroup): that call burns
// what it was given, so a garbage proof costs its sender up to 63/64 of the gas limit it chose. An honest proof is unaffected: a call that
// succeeds uses its price, not what it was given, and the rest comes back. Nothing here catches a failed proof and carries on (the pool
// reverts InvalidProof), so no other party's gas is spent.
const G1MSM_DISCOUNT = [1000, 949, 848, 797, 764, 750, 738, 728, 719, 712, 705, 698, 692, 687, 682, 677]; // k = 1..16
if (n < 1 || n > G1MSM_DISCOUNT.length) throw new Error(`${n} public inputs: discount table covers 1..16`);
// EIP-2537 prices as of Prague, for the NatSpec only: msm(k) = k * 12000 * discount(k) / 1000, G1ADD 375, pairing 32600 * 4 + 37700.
const msmPrice = (k) => Math.floor((k * 12000 * G1MSM_DISCOUNT[k - 1]) / 1000);
const MSM_PRICE = msmPrice(n);
const ADD_PRICE = 375;
const PAIRING_PRICE = 32600 * 4 + 37700;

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
lines.push(`    // y' = Q - y over the two words (y < Q is checked above); y = 0 gives Q, which is not a canonical Fp encoding, and the`);
lines.push(`    // pairing precompile refuses it`);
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
// A precompile that is missing returns success and nothing, so each output is also checked for its size. The call is its own statement:
// Yul evaluates the arguments of and() right to left, so returndatasize() inside the same expression would be read before the call.
for (let k = 1; k <= n; k++) {
  lines.push(`case ${k} {`);
  lines.push(`    ok := staticcall(gas(), 0x0c, s, ${160 * k}, s, 128)`);
  lines.push(`    ok := and(ok, eq(returndatasize(), 128))`);
  lines.push(`}`);
}
lines.push(...store(g1(vk.IC[0]), 's', 128));
lines.push(`ok := and(ok, staticcall(gas(), 0x0b, s, 256, add(${P}, 768), 128))`);
lines.push(`ok := and(ok, eq(returndatasize(), 128))`);
lines.push(`ok := and(ok, staticcall(gas(), 0x0f, ${P}, 1536, s, 32))`);
lines.push(`ok := and(ok, eq(returndatasize(), 32))`);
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
///         Each precompile call is given all the gas left (at most 63/64 of it), not a fixed allowance: a call given less than its
///         price fails, which reads as an invalid proof, so a fixed allowance would freeze every exit for ever once a fork repriced a
///         precompile past it, and this contract cannot be changed. (Prices today: MSM by its number of pairs, the inputs that are not 0,
///         at most ${MSM_PRICE}; G1ADD ${ADD_PRICE}; pairing ${PAIRING_PRICE}.) A call that succeeds uses its price and the rest comes
///         back; one that fails burns what it was given, which only the sender of such a proof pays. Each output's size is checked too.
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
        {
            // A's y coordinate must be a canonical field element (below Q): the negation below is Q - y, and y = Q would read as
            // 0, which turns the point (0, Q) into the encoding of infinity (0, 0).
            uint256 yHi = uint256(bytes32(proof[64:96]));
            uint256 yLo = uint256(bytes32(proof[96:128]));
            if (yHi > Q_HI || (yHi == Q_HI && yLo >= Q_LO)) return false;
        }
        // Not marked memory-safe: the pairing input is built past the free memory pointer without moving it (scratch that is dead
        // once the block returns), which is outside what the annotation promises.
        assembly {
            let p := mload(0x40)
${lines.map((l) => '            ' + l).join('\n')}
        }
    }
}
`;
writeFileSync(outPath, sol);
console.log(`${name}: ${n} public inputs, VK_HASH ${vkHash}`);
