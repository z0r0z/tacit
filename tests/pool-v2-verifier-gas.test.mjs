// The generated verifiers give every EIP-2537 precompile call all the gas left, `gas()`, never a fixed allowance (tools/pool-v2/gen-verifier.mjs).
// The pool is immutable, and a call given less than its price reads as "proof invalid": any fixed allowance, however generous, would freeze every
// exit the day a fork repriced a precompile past it. This checks the committed verifiers still follow that policy, so the generator and the
// files cannot drift apart: every call site to 0x0b (G1ADD), 0x0c (G1MSM, cases 1..8) and 0x0f (pairing) passes `gas()`, and none a number.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const calls = (src) => [...src.matchAll(/staticcall\(\s*([^,()]*(?:\([^()]*\))?[^,()]*)\s*,\s*(0x0[bcf])\s*,/g)].map((m) => ({ gas: m[1].trim(), to: m[2] }));
let n = 0;
for (const f of ['TransactVerifierDEV', 'Pub8VerifierBLS']) {
  const src = readFileSync(new URL(`../contracts/poolv2/test/${f}.sol`, import.meta.url), 'utf8');
  const cs = calls(src);
  assert.equal(cs.length, 10, `${f}: expected 10 precompile call sites (1 G1ADD, 8 G1MSM cases, 1 pairing), found ${cs.length}`);
  assert.equal(cs.filter((c) => c.to === '0x0b').length, 1, `${f}: G1ADD call sites`);
  assert.equal(cs.filter((c) => c.to === '0x0c').length, 8, `${f}: G1MSM call sites`);
  assert.equal(cs.filter((c) => c.to === '0x0f').length, 1, `${f}: pairing call sites`);
  for (const c of cs) assert.equal(c.gas, 'gas()', `${f}: the call to ${c.to} is given "${c.gas}", not gas()`);
  // no staticcall at all with a literal allowance, whatever the target
  assert.ok(!/staticcall\(\s*\d/.test(src), `${f}: a staticcall with a fixed gas allowance is left`);
  n++;
}
const gen = readFileSync(new URL('../tools/pool-v2/gen-verifier.mjs', import.meta.url), 'utf8');
assert.ok(!/staticcall\(\$\{/.test(gen), 'generator: no templated fixed allowance');
console.log(`pool-v2 verifier gas: ${n} verifiers pass gas() at all 10 precompile call sites`);
