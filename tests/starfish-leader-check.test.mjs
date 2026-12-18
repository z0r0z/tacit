// The beta chain's `check` before a streaming send (starfish-leader/check.mjs): the call it makes, what stops a settlement and what does not.
// Run: node tests/starfish-leader-check.test.mjs
import assert from 'node:assert/strict';
import { chainCheck, HARD_REFUSALS } from '../starfish-leader/check.mjs';
import { calldata, hexOf, ABI } from '../starfish-leader/abi.mjs';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

const lens = '0x' + '11'.repeat(20), lander = '0x' + '22'.repeat(20), pv = '0x' + 'ab'.repeat(544);
const errData = (name) => {
  const e = ABI.TacitBlocksV2.find((x) => x.type === 'error' && x.name === name);
  return '0x' + Buffer.from(keccak_256(new TextEncoder().encode(`${name}(${e.inputs.map((i) => i.type).join(',')})`))).subarray(0, 4).toString('hex');
};
const revert = (name) => Object.assign(new Error('execution reverted'), { rpc: { data: name ? errData(name) : '0x' } });
const run = async (reaction) => {
  const calls = [];
  const out = await chainCheck({ call: async (m, p) => { calls.push({ m, p }); return reaction(); }, lens, lander, publicValues: pv });
  return { out, calls };
};

{ // the call: `check(lander, pv)` on the lens, as the lander, at the latest block, with the selector the contract has
  const { out, calls } = await run(() => '0x');
  assert.deepEqual(out, { ok: true });
  assert.equal(calls.length, 1); assert.equal(calls[0].m, 'eth_call');
  assert.equal(calls[0].p[0].to, lens); assert.equal(calls[0].p[0].from, lander); assert.equal(calls[0].p[1], 'latest');
  assert.ok(calls[0].p[0].data.startsWith('0xe2b24085'), 'check(address,bytes)');
  assert.equal(calls[0].p[0].data, hexOf(calldata('TacitV2Lens', 'check', [lander, pv])));
}
// errors no passing of time undoes are hard; clock-dependent ones are not
for (const name of ['NotOnTop', 'Frozen', 'BadPublicValues', 'WrongRelation', 'BadFeeTo', 'WrongCaps']) assert.deepEqual((await run(() => { throw revert(name); })).out, { refused: name, hard: true }, name);
for (const name of ['BadTime', 'NotYourTurn', 'BadQueue', 'BadSkip', 'QueueOverdue']) assert.deepEqual((await run(() => { throw revert(name); })).out, { refused: name, hard: false }, name);
assert.equal(HARD_REFUSALS.has('BadTime'), false);
// the alpha has no `check` (an empty revert), a node that fails or an unknown error: no answer, nothing stops
assert.deepEqual((await run(() => { throw revert(null); })).out, { unavailable: true });
assert.deepEqual((await run(() => { throw new Error('timeout'); })).out, { unavailable: true });
assert.deepEqual((await run(() => { throw Object.assign(new Error('x'), { rpc: { data: '0xdeadbeef' } }); })).out, { unavailable: true });
// wiring (the leader runs on import, so it is read, not run): off unless USE_CHECK=1, asked before each settlement call and inside the pre-landing refusal
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../starfish-leader/leader.mjs', import.meta.url), 'utf8');
assert.match(src, /const USE_CHECK = env\.USE_CHECK === '1'/);
assert.match(src, /if \(!USE_CHECK\) return null;/);
assert.match(src, /const LENS = USE_CHECK \? need\('LENS'\)\.toLowerCase\(\) : '';/);
assert.match(src, /chainCheck\(\{ call: \(m, p\) => rpc\.call\(m, p\), lens: LENS,/);
assert.doesNotMatch(src, /chainCheck\(\{[^}]*blocks:/);
assert.match(src, /stillOnTop: async \(\) => \(await settlementStillCurrent\(rpc, BLOCKS, height, wordOf\(pv, 0\)\)\) && !\(await checkRefusal\(pv\)\)/);
assert.match(src, /landRefusal\(pv, c, at \+ LAND_SLACK \+ ahead, me\) \|\| await checkRefusal\(pv\)/);
console.log('starfish leader check: ok');
