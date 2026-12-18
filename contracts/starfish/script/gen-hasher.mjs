// Writes src/TacitV2Hasher.sol: KoalaBear Poseidon2 (width 16) and SHA-256's compression function as Yul, from the round
// constants and diagonal the spend crate's Plonky3 has (test/fixtures/exodus-hashes.json, which `cargo run --example exodus_vectors`
// in contracts/starfish/spend writes from the crate itself; nothing here is typed by hand but SHA-256's own constants, which FIPS 180-4
// fixes and the vectors check). test/TacitV2Hasher.t.sol holds the contract to every vector in that file.
//
//   node contracts/starfish/script/gen-hasher.mjs           writes the contract
//   node contracts/starfish/script/gen-hasher.mjs --check   exits 1 unless the contract is what this writes
import { readFileSync, writeFileSync } from 'node:fs';
import { keccak_256 } from '../../../dapp/vendor/tacit-deps.min.js';

const here = new URL('..', import.meta.url);
const fx = JSON.parse(readFileSync(new URL('test/fixtures/exodus-hashes.json', here), 'utf8'));
const P = 0x7f000001;
if (fx.p !== P || fx.rcInitial.length !== 64 || fx.rcInternal.length !== 20 || fx.rcFinal.length !== 64 || fx.diag.length !== 16) throw new Error('fixture: not KoalaBear Poseidon2 width 16');

const hx = (n) => '0x' + n.toString(16).padStart(8, '0');
const st = (i) => '0x' + (0x80 + 32 * i).toString(16); // state element i
const sel = (sig) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(sig)).slice(0, 4)).toString('hex');

// ──────────────────── Poseidon2 ────────────────────

// Memory: the state at 0x80-0x27f; the round constants, eight to a word (element i of a word in its bits 255-32i … 224-32i), at RCI
// (the 4 initial full rounds, two words each), RCP (the 20 partial rounds) and RCF (the 4 final full rounds); SHA-256's 64 constants
// one to a word at KK and its message schedule at WW.
// SAVE keeps the permutation's first eight input elements, which the feed-forward adds back to its output.
const SAVE = 0x1500;
const RCI = 0x280, RCP = 0x380, RCF = 0x3e0, KK = 0x4e0, WW = 0xce0;
const pack = (xs) => '0x' + xs.map((x) => x.toString(16).padStart(8, '0')).join('').padEnd(64, '0');
const words = (xs) => Array.from({ length: Math.ceil(xs.length / 8) }, (_, k) => pack(xs.slice(8 * k, 8 * k + 8)));
const at = (n) => '0x' + n.toString(16);

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
  0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

const consts = [
  ...words(fx.rcInitial).map((w, k) => `                mstore(${at(RCI + 32 * k)}, ${w})`),
  ...words(fx.rcInternal).map((w, k) => `                mstore(${at(RCP + 32 * k)}, ${w})`),
  ...words(fx.rcFinal).map((w, k) => `                mstore(${at(RCF + 32 * k)}, ${w})`),
  ...K.map((k, t) => `                mstore(${at(KK + 32 * t)}, ${hx(k)})`),
].join('\n');

// A full round on the constants at c: every element plus its constant, cubed, then the external layer. Every S-box input is reduced
// first (addmod), so its cube is below 2^93; the external layer only adds, so its outputs stay below 35p < 2^37.
let full = '';
for (let i = 0; i < 16; i++) {
  if (i === 0) full += `                let w := mload(c)\n`;
  if (i === 8) full += `                w := mload(add(c, 0x20))\n`;
  const k = i % 8 === 0 ? 'shr(224, w)' : i % 8 === 7 ? 'and(w, 0xffffffff)' : `and(shr(${224 - 32 * (i % 8)}, w), 0xffffffff)`;
  full += `                { let x := addmod(mload(${st(i)}), ${k}, 0x7f000001) mstore(${st(i)}, mod(mul(mul(x, x), x), 0x7f000001)) }\n`;
}

// A partial round with constant rc: element 0 plus rc, cubed; then every element becomes the sum of all plus V_i times itself (V_1 = 1,
// the rest reduced by mulmod). Elements 1-15 are left unreduced: each round multiplies their bound by at most 16 and adds 2p, so after
// the 20 rounds they stay below 2^118, and the next S-box reduces whatever it takes.
if (fx.diag[1] !== 1) throw new Error('V_1 is 1 for KoalaBear16');
// The sum is taken in a loop (three times five elements) so that the optimizer, which would otherwise keep each element loaded for the
// sum on the stack until its update, loads each again instead.
let partial = `                let x := addmod(mload(${st(0)}), rc, 0x7f000001)\n                x := mod(mul(mul(x, x), x), 0x7f000001)\n                let sum := x\n`;
partial += `                for { let o := ${st(1)} } lt(o, ${st(16)}) { o := add(o, 0xa0) } {\n                    sum := add(add(add(sum, mload(o)), add(mload(add(o, 0x20)), mload(add(o, 0x40)))), add(mload(add(o, 0x60)), mload(add(o, 0x80))))\n                }\n`;
partial += `                mstore(${st(0)}, add(sum, mulmod(x, ${hx(fx.diag[0])}, 0x7f000001)))\n`;
partial += `                mstore(${st(1)}, add(sum, mload(${st(1)})))\n`;
for (let i = 2; i < 16; i++) partial += `                mstore(${st(i)}, add(sum, mulmod(mload(${st(i)}), ${hx(fx.diag[i])}, 0x7f000001)))\n`;

// ──────────────────── SHA-256's compression function ────────────────────

// Eight rounds, the working variables' roles turning by one each round instead of moving: in round j, a is v[-j mod 8], b v[1 - j mod
// 8], …, h v[7 - j mod 8]; the round writes its new e into d's variable and its new a into h's. A 32-bit rotation is a shift of the
// word doubled (x ‖ x), and only the low 32 bits of each sum are kept, so the bits a doubled word leaves above them never reach a result.
let rounds = '';
for (let j = 0; j < 8; j++) {
  const v = (k) => `v${(((k - j) % 8) + 8) % 8}`;
  const [A, B, C, D, E, F, G, H] = [0, 1, 2, 3, 4, 5, 6, 7].map(v);
  const kw = j === 0 ? 'p' : `add(p, ${at(32 * j)})`;
  rounds += `                    {\n`;
  rounds += `                        let t1 := add(${H}, add(mload(add(${at(KK)}, ${kw})), mload(add(${at(WW)}, ${kw}))))\n`;
  rounds += `                        t1 := add(t1, xor(${G}, and(${E}, xor(${F}, ${G}))))\n`;
  rounds += `                        { let e2 := or(${E}, shl(32, ${E})) t1 := add(t1, xor(xor(shr(6, e2), shr(11, e2)), shr(25, e2))) }\n`;
  rounds += `                        ${D} := and(add(${D}, t1), 0xffffffff)\n`;
  rounds += `                        let a2 := or(${A}, shl(32, ${A}))\n`;
  rounds += `                        ${H} := and(add(add(t1, xor(xor(shr(2, a2), shr(13, a2)), shr(22, a2))), or(and(${A}, ${B}), and(${C}, or(${A}, ${B})))), 0xffffffff)\n`;
  rounds += `                    }\n`;
}
const ivs = IV.map((x, i) => `                let v${i} := ${hx(x)}`).join('\n');
const out = IV.map((x, i) => `shl(${224 - 32 * i}, and(add(v${i}, ${hx(x)}), 0xffffffff))`).reduce((a, b) => `or(${a}, ${b})`);

// ──────────────────── the entry points ────────────────────

const SIGS = {
  permute: 'permute(uint256[16])',
  compress: 'compress(bytes32,bytes32)',
  ownerOf: 'ownerOf(bytes32,bytes32)',
  leaf: 'leaf(bytes32,uint256[6],uint256,uint256)',
  nullifier: 'nullifier(bytes32,uint256)',
  noteRoot: 'noteRoot(bytes32,uint256,bytes32[32])',
  h64: 'h64(bytes32,bytes32)',
  nfRoot: 'nfRoot(bytes32,bytes32,uint256,bytes32[32])',
};
const S = Object.fromEntries(Object.entries(SIGS).map(([k, v]) => [k, sel(v)]));
const NOT_CANONICAL = sel('NotCanonical()');

const sol = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

// Generated by script/gen-hasher.mjs from test/fixtures/exodus-hashes.json (the spend crate's own Poseidon2 constants): do not edit.

/// @notice The two hashes an exodus exit from TacitBlocksV2 checks that Ethereum has no precompile for, as \`TacitV2Hasher\` computes
///         them. A digest is eight KoalaBear elements, each a 4-byte big-endian word below p = 2^31 - 2^24 + 1 (the spend relation's
///         encoding, \`tacit_spend_v2::relation::word_of\`); every Poseidon digest, rho element and asset taken (the note tree's) must be canonical (below p), a value
///         below 2^64 and an index below 2^32, or the call reverts with NotCanonical; the SHA-256 side (\`h64\`, \`nfRoot\`) takes any bytes32.
interface ITacitV2Hasher {
    error NotCanonical();

    /// @notice Plonky3's KoalaBear Poseidon2 permutation of width 16 (\`default_koalabear_poseidon2_16\`), each element below p.
    function permute(uint256[16] calldata state) external pure returns (uint256[16] memory);

    /// @notice The first half of the permutation of a ‖ b plus a ‖ b's first half, lane by lane (prefix8(P(x) + x), \`tacit_spend_v2::compress\`), the note tree's node.
    function compress(bytes32 a, bytes32 b) external pure returns (bytes32);

    /// @notice A note owner's key from its bind key and its nullifier key: compress(compress(bindKey, [4, 0, …]), nullifierKey)
    ///         (\`owner_from(bind_hash(bind), nk)\`).
    function ownerOf(bytes32 bindKey, bytes32 nullifierKey) external pure returns (bytes32);

    /// @notice A note's leaf: compress(compress(owner, [rho3, rho4, rho5, 5, 0, …]), [rho0, rho1, rho2, asset, value as four 16-bit
    ///         limbs, least first]) (\`leaf\`).
    function leaf(bytes32 owner, uint256[6] calldata rho, uint256 asset, uint256 value) external pure returns (bytes32);

    /// @notice A note's nullifier: compress(nullifierKey, [2, index mod 2^16, index / 2^16, 0, …]) (\`nullifier\`).
    function nullifier(bytes32 nullifierKey, uint256 index) external pure returns (bytes32);

    /// @notice The root a leaf at \`index\` reaches through its 32 siblings, bottom up (bit d of the index: the node is the right child).
    function noteRoot(bytes32 leaf_, uint256 index, bytes32[32] calldata siblings) external pure returns (bytes32);

    /// @notice SHA-256's compression function on the one block a ‖ b from SHA-256's IV, no padding (\`tacit_block_v2::h64\`): the
    ///         nullifier tree's hash, which the SHA-256 precompile (padding included) cannot give.
    function h64(bytes32 a, bytes32 b) external pure returns (bytes32);

    /// @notice The nullifier tree's root above the record (value, next) at \`index\` with its 32-level path (\`nf_root_of\`).
    function nfRoot(bytes32 value, bytes32 next, uint256 index, bytes32[32] calldata path) external pure returns (bytes32);
}

/// @title TacitV2Hasher
/// @notice \`ITacitV2Hasher\`: KoalaBear Poseidon2 (width 16, 8 full and 20 partial rounds, x^3, Plonky3's external layer of 4x4 blocks
///         and internal layer 1 + diag(V)) and SHA-256's compression function, as round functions. No storage, no owner, nothing
///         but these functions; the landing contract takes its address at deployment, and the deploy script checks its code hash
///         against \`programs/pins.json\`. Every function is pure; the contract has only a fallback, which dispatches on the selector.
contract TacitV2Hasher {
    fallback() external {
        assembly {
            function fail() {
                mstore(0x00, ${NOT_CANONICAL})
                revert(0x1c, 0x04)
            }

            // the 4x4 block of the external layer on the four elements at o: [2 3 1 1; 1 2 3 1; 1 1 2 3; 3 1 1 2]
            function mat4(o) {
                let x0 := mload(o)
                let x1 := mload(add(o, 0x20))
                let x2 := mload(add(o, 0x40))
                let x3 := mload(add(o, 0x60))
                let t01 := add(x0, x1)
                let t23 := add(x2, x3)
                let t0123 := add(t01, t23)
                let t01123 := add(t0123, x1)
                let t01233 := add(t0123, x3)
                mstore(add(o, 0x60), add(t01233, add(x0, x0)))
                mstore(add(o, 0x20), add(t01123, add(x2, x2)))
                mstore(o, add(t01123, t01))
                mstore(add(o, 0x40), add(t01233, t23))
            }

            // the external layer: the 4x4 block on each four elements, then each element plus the sum of those at its place in every block (loops,
            // not straight lines: with constant places the optimizer would carry every element on the stack instead of in memory)
            function mds() {
                for { let o := ${st(0)} } lt(o, ${st(16)}) { o := add(o, 0x80) } { mat4(o) }
                for { let o := ${st(0)} } lt(o, ${st(4)}) { o := add(o, 0x20) } {
                    let a := mload(o)
                    let b := mload(add(o, 0x80))
                    let c := mload(add(o, 0x100))
                    let d := mload(add(o, 0x180))
                    let s := add(add(a, b), add(c, d))
                    mstore(o, add(a, s))
                    mstore(add(o, 0x80), add(b, s))
                    mstore(add(o, 0x100), add(c, s))
                    mstore(add(o, 0x180), add(d, s))
                }
            }

            // the round constants and SHA-256's constants into memory
            function init() {
${consts}
            }

            // a full round on the round constants at c
            function full(c) {
${full}                mds()
            }

            // a partial round with round constant rc
            function partial(rc) {
${partial}            }

            // the permutation of the state at ${st(0)}-${st(15)}, each element below p on the way in; the elements come out unreduced
            function permute() {
                for { let i := 0 } lt(i, 8) { i := add(i, 1) } { mstore(add(${at(SAVE)}, shl(5, i)), mload(add(${st(0)}, shl(5, i)))) }
                mds()
                for { let r := 0 } lt(r, 4) { r := add(r, 1) } { full(add(${at(RCI)}, shl(6, r))) }
                for { let r := 0 } lt(r, 20) { r := add(r, 1) } {
                    partial(and(shr(sub(224, shl(5, and(r, 7))), mload(add(${at(RCP)}, shl(5, shr(3, r))))), 0xffffffff))
                }
                for { let r := 0 } lt(r, 4) { r := add(r, 1) } { full(add(${at(RCF)}, shl(6, r))) }
            }

            // the eight elements of digest w into the state from o, each checked canonical
            function put(w, o) {
                for { let i := 0 } lt(i, 8) { i := add(i, 1) } {
                    let x := and(shr(sub(224, shl(5, i)), w), 0xffffffff)
                    if iszero(lt(x, 0x7f000001)) { fail() }
                    mstore(add(o, shl(5, i)), x)
                }
            }

            // the first eight elements of the state plus the input's first eight that permute() saved, reduced, as a digest
            function digest() -> w {
                for { let i := 0 } lt(i, 8) { i := add(i, 1) } {
                    let o := shl(5, i)
                    w := or(w, shl(sub(224, o), mod(add(mload(add(${st(0)}, o)), mload(add(${at(SAVE)}, o))), 0x7f000001)))
                }
            }

            function compress(a, b) -> c {
                put(a, ${st(0)})
                put(b, ${st(8)})
                permute()
                c := digest()
            }

            function element(x) -> y {
                if iszero(lt(x, 0x7f000001)) { fail() }
                y := x
            }

            // compress(compress(owner, [rho3, rho4, rho5, 5, 0, 0, 0, 0]), [rho0, rho1, rho2, asset, value's four limbs])
            function leafOf(owner, rhoAt, asset, value) -> l {
                if gt(value, 0xffffffffffffffff) { fail() }
                put(owner, ${st(0)})
                mstore(${st(8)}, element(calldataload(add(rhoAt, 0x60))))
                mstore(${st(9)}, element(calldataload(add(rhoAt, 0x80))))
                mstore(${st(10)}, element(calldataload(add(rhoAt, 0xa0))))
                mstore(${st(11)}, 5)
${[12, 13, 14, 15].map((i) => `                mstore(${st(i)}, 0)`).join('\n')}
                permute()
                put(digest(), ${st(0)})
                mstore(${st(8)}, element(calldataload(rhoAt)))
                mstore(${st(9)}, element(calldataload(add(rhoAt, 0x20))))
                mstore(${st(10)}, element(calldataload(add(rhoAt, 0x40))))
                mstore(${st(11)}, element(asset))
                mstore(${st(12)}, and(value, 0xffff))
                mstore(${st(13)}, and(shr(16, value), 0xffff))
                mstore(${st(14)}, and(shr(32, value), 0xffff))
                mstore(${st(15)}, shr(48, value))
                permute()
                l := digest()
            }

            // compress(x, [tag, lo, hi, 0, 0, 0, 0, 0])
            function tagged(x, tag, lo, hi) -> y {
                put(x, ${st(0)})
                mstore(${st(8)}, tag)
                mstore(${st(9)}, lo)
                mstore(${st(10)}, hi)
${[11, 12, 13, 14, 15].map((i) => `                mstore(${st(i)}, 0)`).join('\n')}
                permute()
                y := digest()
            }

            function nullifierOf(nk, index) -> n {
                if gt(index, 0xffffffff) { fail() }
                n := tagged(nk, 2, and(index, 0xffff), shr(16, index))
            }

            // the root above leaf l at index through the 32 siblings in calldata from at
            function rootOf(l, index, at) -> r {
                if gt(index, 0xffffffff) { fail() }
                r := l
                for { let d := 0 } lt(d, 32) { d := add(d, 1) } {
                    let s := calldataload(add(at, shl(5, d)))
                    switch and(shr(d, index), 1)
                    case 0 { r := compress(r, s) }
                    default { r := compress(s, r) }
                }
            }

            // SHA-256's compression function on the block x ‖ y from the IV
            function sha(x, y) -> o {
                for { let t := 0 } lt(t, 8) { t := add(t, 1) } {
                    let sh := sub(224, shl(5, t))
                    mstore(add(${at(WW)}, shl(5, t)), and(shr(sh, x), 0xffffffff))
                    mstore(add(${at(WW + 256)}, shl(5, t)), and(shr(sh, y), 0xffffffff))
                }
                for { let q := ${at(WW + 512)} } lt(q, ${at(WW + 2048)}) { q := add(q, 0x20) } {
                    let a := mload(sub(q, ${at(15 * 32)}))
                    let b := mload(sub(q, 0x40))
                    let a2 := or(a, shl(32, a))
                    let b2 := or(b, shl(32, b))
                    let s1 := add(xor(xor(shr(17, b2), shr(19, b2)), shr(10, b)), mload(sub(q, ${at(7 * 32)})))
                    mstore(q, and(add(s1, add(xor(xor(shr(7, a2), shr(18, a2)), shr(3, a)), mload(sub(q, ${at(16 * 32)})))), 0xffffffff))
                }
${ivs}
                for { let p := 0 } lt(p, 0x800) { p := add(p, 0x100) } {
${rounds}                }
                o := ${out}
            }

            function args(n) {
                if lt(calldatasize(), add(4, mul(32, n))) { revert(0x00, 0x00) }
            }

            function ret(w) {
                mstore(0x00, w)
                return(0x00, 0x20)
            }

            init()
            switch shr(224, calldataload(0x00))
            case ${S.compress} {
                args(2)
                ret(compress(calldataload(0x04), calldataload(0x24)))
            }
            case ${S.ownerOf} {
                args(2)
                ret(compress(tagged(calldataload(0x04), 4, 0, 0), calldataload(0x24)))
            }
            case ${S.leaf} {
                args(9)
                ret(leafOf(calldataload(0x04), 0x24, calldataload(0xe4), calldataload(0x104)))
            }
            case ${S.nullifier} {
                args(2)
                ret(nullifierOf(calldataload(0x04), calldataload(0x24)))
            }
            case ${S.noteRoot} {
                args(34)
                ret(rootOf(calldataload(0x04), calldataload(0x24), 0x44))
            }
            case ${S.h64} {
                args(2)
                ret(sha(calldataload(0x04), calldataload(0x24)))
            }
            case ${S.nfRoot} {
                args(35)
                let index := calldataload(0x44)
                if gt(index, 0xffffffff) { fail() }
                let r := sha(calldataload(0x04), calldataload(0x24))
                for { let d := 0 } lt(d, 32) { d := add(d, 1) } {
                    let s := calldataload(add(0x64, shl(5, d)))
                    switch and(shr(d, index), 1)
                    case 0 { r := sha(r, s) }
                    default { r := sha(s, r) }
                }
                ret(r)
            }
            case ${S.permute} {
                args(16)
                for { let i := 0 } lt(i, 16) { i := add(i, 1) } { mstore(add(${st(0)}, shl(5, i)), element(calldataload(add(0x04, shl(5, i))))) }
                permute()
                for { let i := 0 } lt(i, 16) { i := add(i, 1) } {
                    let o := add(${st(0)}, shl(5, i))
                    mstore(o, mod(mload(o), 0x7f000001))
                }
                return(${st(0)}, 0x200)
            }
            default { revert(0x00, 0x00) }
        }
    }
}
`;

const path = new URL('src/TacitV2Hasher.sol', here);
if (process.argv.includes('--check')) {
  if (readFileSync(path, 'utf8') !== sol) { console.error('src/TacitV2Hasher.sol is not what script/gen-hasher.mjs writes'); process.exit(1); }
  console.log('src/TacitV2Hasher.sol is current');
} else {
  writeFileSync(path, sol);
  console.log('wrote src/TacitV2Hasher.sol');
}
