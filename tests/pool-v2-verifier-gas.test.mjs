// The generated verifiers give each precompile call a bounded allowance: MARGIN x its EIP-2537 price (tools/pool-v2/gen-verifier.mjs).
// The pool is immutable, and a call given less than its price reads as "proof invalid": without the margin a fork that raised a price would
// freeze every exit. This checks the committed verifiers still carry it (the generator and the files must not drift apart).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const MARGIN = 2;
const DISCOUNT = [1000, 949, 848, 797, 764, 750, 738, 728]; // k = 1..8, EIP-2537 G1MSM
const price = (k) => Math.floor((k * 12000 * DISCOUNT[k - 1]) / 1000);
let n = 0;
for (const f of ['TransactVerifierDEV', 'Pub8VerifierBLS']) {
  const src = readFileSync(new URL(`../contracts/poolv2/test/${f}.sol`, import.meta.url), 'utf8');
  for (let k = 1; k <= 8; k++) {
    assert.ok(src.includes(`case ${k} { ok := staticcall(${price(k) * MARGIN}, 0x0c, s, ${160 * k}, s, 128) }`), `${f}: MSM case ${k}`);
  }
  assert.ok(src.includes(`staticcall(${375 * MARGIN}, 0x0b,`), `${f}: G1ADD`);
  assert.ok(src.includes(`staticcall(${(32600 * 4 + 37700) * MARGIN}, 0x0f,`), `${f}: pairing`);
  assert.ok(!/staticcall\((12000|375|168100),/.test(src), `${f}: an exact-price call is left`);
  n++;
}
console.log(`pool-v2 verifier gas: ${n} verifiers carry the ${MARGIN}x margin`);
