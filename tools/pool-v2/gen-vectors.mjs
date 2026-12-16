#!/usr/bin/env node
// Writes tests/vectors/pool-v2-poseidon2-bls.json: inputs chosen here, outputs computed by the HorizenLabs reference
// code itself (tools/pool-v2/p2ref, built by fetch.sh). Nothing in this file computes a permutation.
//
//   bin=$(tools/pool-v2/p2ref/fetch.sh /tmp/p2ref) && node tools/pool-v2/gen-vectors.mjs "$bin"
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
const bin = process.argv[2];
if (!bin) { console.error('usage: gen-vectors.mjs <p2ref binary>'); process.exit(2); }

const hex = (x) => '0x' + x.toString(16).padStart(64, '0');
const prf = (...parts) => BigInt('0x' + createHash('sha256').update(parts.join('/')).digest('hex')) % R;

function inputs(t) {
  const rows = [];
  const fill = (f) => Array.from({ length: t }, (_, j) => f(j));
  rows.push(fill(() => 0n));
  rows.push(fill((j) => BigInt(j)));
  rows.push(fill(() => R - 1n));
  rows.push(fill((j) => (j === 0 ? R - 1n : BigInt(j))));
  rows.push(fill(() => 1n));
  rows.push(fill((j) => (1n << 64n) - 1n - BigInt(j)));
  rows.push(fill((j) => (1n << 254n) + BigInt(j)));
  rows.push(fill((j) => R - 1n - BigInt(j)));
  for (let i = 0; i < 64; i++) rows.push(fill((j) => prf('tacit-pool-v2-poseidon2-vector', t, i, j)));
  return rows;
}

const all = { 3: inputs(3), 4: inputs(4) };
const stdin = [3, 4].flatMap((t) => all[t].map((row) => `${t} ${row.map(hex).join(' ')}`)).join('\n') + '\n';
const out = execFileSync(bin, { input: stdin }).toString().trim().split('\n');
const vectors = { 3: [], 4: [] };
let k = 0;
for (const t of [3, 4]) {
  for (const row of all[t]) {
    const [tt, ...outs] = out[k++].split(' ');
    if (Number(tt) !== t || outs.length !== t) throw new Error('reference output shape');
    vectors[t].push({ in: row.map(hex), out: outs.map((h) => hex(BigInt(h))) });
  }
}
const doc = {
  note: 'Poseidon2 over BLS12-381 Fr, t = 3 and t = 4 (x^5, RF 8, RP 56). Outputs computed by the HorizenLabs reference ' +
    'code (poseidon2.rs + poseidon2_instance_bls12.rs @ 055bde3f4782731ba5f5ce5888a440a94327eaf3) through ' +
    'tools/pool-v2/p2ref; inputs from tools/pool-v2/gen-vectors.mjs.',
  t3: vectors[3],
  t4: vectors[4],
};
mkdirSync(join(ROOT, 'tests/vectors'), { recursive: true });
writeFileSync(join(ROOT, 'tests/vectors/pool-v2-poseidon2-bls.json'), JSON.stringify(doc, null, 1) + '\n');
console.log(`vectors: t3 ${vectors[3].length}, t4 ${vectors[4].length}`);
