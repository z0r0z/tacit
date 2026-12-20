// Pool v2's Poseidon2 (BLS12-381 Fr, t = 3 and t = 4) against the reference vectors: the JS implementation always,
// and the circom permutations when they are built (dapp/circuits/pool-v2/build.sh). The Solidity library is checked
// against the same file by contracts/poolv2 (forge test --match-contract Poseidon2BLSTest).
//
// Optional cross-check against our SP1 BLS12-381 port's own copy of the t = 3 round constants (crate slop-bls12-381,
// poseidon2_rc.rs): SP1_RC3_FILE=<path to poseidon2_rc.rs> node tests/pool-v2-poseidon2.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { R, permute3, permute4, h2, h3, TAG } from '../dapp/pool-v2/poseidon2-bls.js';
import { RC3 } from '../dapp/pool-v2/poseidon2-bls-constants.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const V = JSON.parse(readFileSync(join(ROOT, 'tests/vectors/pool-v2-poseidon2-bls.json'), 'utf8'));
const hex = (x) => '0x' + x.toString(16).padStart(64, '0');

assert.ok(V.t3.length >= 64 && V.t4.length >= 64, 'at least 64 vectors per width');

// The reference's own known answers (poseidon2.rs, mod poseidon2_tests_bls12, fn kats).
assert.equal(hex(permute3([0n, 1n, 2n])[0]), '0x1b152349b1950b6a8ca75ee4407b6e26ca5cca5650534e56ef3fd45761fbf5f0');
assert.equal(hex(permute4([0n, 1n, 2n, 3n])[3]), '0x07cfb49540ee456cce38b8a7d1a930a57ffc6660737f6589ef184c5e15334e36');

// JS against every vector.
for (const v of V.t3) assert.deepEqual(permute3(v.in.map(BigInt)).map(hex), v.out);
for (const v of V.t4) assert.deepEqual(permute4(v.in.map(BigInt)).map(hex), v.out);

// h2 / h3 are the first lane with the tag in the last lane; tag 0 is the reference's compress.
const [a, b, c] = [11n, 22n, 33n];
assert.equal(h2(TAG.NODE, a, b), permute3([a, b, 0n])[0]);
assert.equal(h3(TAG.LEAF, a, b, c), permute4([a, b, c, TAG.LEAF])[0]);
assert.notEqual(h2(TAG.NPK, a, b), h2(TAG.INNER, a, b));

// Non-field inputs are refused, not reduced (x and x + R would alias).
assert.throws(() => permute3([R, 0n, 0n]));
assert.throws(() => permute4([0n, 0n, 0n, -1n]));
assert.throws(() => permute3([0n, 0n]));

// The circuits, when built.
const build = join(ROOT, 'dapp/circuits/pool-v2/build');
const require = createRequire(import.meta.url);
let circuitChecks = 0;
for (const [name, vecs] of [['perm3', V.t3], ['perm4', V.t4]]) {
  const wasm = join(build, `${name}_js/${name}.wasm`);
  if (!existsSync(wasm)) { console.log(`skip ${name}: not built (dapp/circuits/pool-v2/build.sh)`); continue; }
  const builder = require(join(build, `${name}_js/witness_calculator.cjs`));
  const wc = await builder(readFileSync(wasm));
  const t = vecs[0].in.length;
  for (const v of vecs) {
    const w = await wc.calculateWitness({ in: v.in.map((x) => BigInt(x).toString()) }, true);
    // Witness layout: [1, out[0..t), in[0..t), ...]
    assert.deepEqual(w.slice(1, 1 + t).map((x) => hex(BigInt(x))), v.out, `${name} ${v.in}`);
    circuitChecks++;
  }
}

// Optional: our SP1 port's copy of RC3 equals ours, entry for entry.
if (process.env.SP1_RC3_FILE) {
  const all = readFileSync(process.env.SP1_RC3_FILE, 'utf8');
  const start = all.indexOf('const RC3_HEX');
  const src = all.slice(start, all.indexOf('\n];', start));
  const theirs = [...src.matchAll(/"0x([0-9a-f]{64})"/g)].map((m) => '0x' + m[1]);
  assert.equal(theirs.length, 64 * 3);
  assert.deepEqual(theirs, RC3.flat());
  console.log('SP1 port RC3: 192 constants equal');
}

console.log(`pool-v2 poseidon2: JS ${V.t3.length + V.t4.length} vectors ok, circuit ${circuitChecks} vectors ok`);
