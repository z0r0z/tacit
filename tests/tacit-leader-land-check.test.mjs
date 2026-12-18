// The leader's check of a candidate proof (tacit-leader/land-check.mjs): a revert from a node behind the parent's landing does not make a sound proof bad.
//   node tests/tacit-leader-land-check.test.mjs
import assert from 'node:assert/strict';
import { makeLandCheck } from '../tacit-leader/land-check.mjs';
import { makeRpc } from '../tacit-leader/rpc.mjs';

const PARENT = 100;
const revert = (data) => ({ error: { code: 3, message: 'execution reverted', data } });
const NotOnTop = '0xc69bc100', ProofInvalid = '0x7fcdd1f4', Other = '0xdeadbeef';
// an endpoint through the leader's real client; `answers` are taken in turn, one per request
function node(answers) {
  const asked = [];
  const rpc = makeRpc('http://node.test', { retries: 0, fetchImpl: async (_u, o) => {
    const { method, params } = JSON.parse(o.body);
    asked.push(method === 'eth_call' ? `call@${params[1]}` : method);
    const a = answers.shift();
    if (a === undefined) throw new Error('unexpected request');
    if (a === 'down') throw new Error('fetch failed');
    return { json: async () => (a.error ? a : { result: a }) };
  } });
  const naps = [];
  const check = makeLandCheck({ rpc, floor: () => PARENT, tries: 3, waitMs: 1, sleep: async (ms) => { naps.push(ms); } });
  return { asked, naps, run: () => check({ to: '0x' + '11'.repeat(20), data: '0x' }) };
}
const hex = (n) => '0x' + n.toString(16);
const missing = { error: { code: -32000, message: 'header not found' } };
const cases = [
  ['a proof that lands at latest is taken with one call', ['0x'], true, ['call@latest']],
  ['NotOnTop from a node two blocks behind, the proof lands at the parent: taken', [revert(NotOnTop), hex(PARENT - 2), '0x'], true, ['call@latest', 'eth_blockNumber', 'call@0x64']],
  ['any revert from the node behind is asked again at the parent', [revert(Other), hex(PARENT - 2), '0x'], true, ['call@latest', 'eth_blockNumber', 'call@0x64']],
  ['a node that has not the parent cannot refuse it; asked again until one has', [revert(NotOnTop), hex(PARENT - 2), missing, hex(PARENT), '0x'], true, ['call@latest', 'eth_blockNumber', 'call@0x64', 'eth_blockNumber', 'call@0x64']],
  ['pinned to the head when that is newer than the parent', [revert(NotOnTop), hex(PARENT + 3), '0x'], true, ['call@latest', 'eth_blockNumber', 'call@0x67']],
  ['a proof the verifier refuses is bad at once, with no second look', [revert(ProofInvalid)], false, ['call@latest']],
  ['a revert that stands at the parent is bad', [revert(Other), hex(PARENT), revert(Other)], false, ['call@latest', 'eth_blockNumber', 'call@0x64']],
  ['a revert with no data that stands at the parent is bad', [revert(), hex(PARENT), revert()], false, ['call@latest', 'eth_blockNumber', 'call@0x64']],
  ['a call that runs out of gas is bad, not unchecked', [{ error: { code: -32000, message: 'out of gas' } }, hex(PARENT), { error: { code: -32000, message: 'out of gas' } }], false, ['call@latest', 'eth_blockNumber', 'call@0x64']],
  ['NotOnTop at or after the parent (read from the revert data) is stale', [revert(NotOnTop), hex(PARENT + 1), revert(NotOnTop)], 'stale', ['call@latest', 'eth_blockNumber', 'call@0x65']],
  ['no node answers: unchecked, never bad', ['down', 'down', 'down', 'down'], 'unchecked', ['call@latest', 'eth_blockNumber', 'eth_blockNumber', 'eth_blockNumber']],
  ['no node ever has the parent: unchecked, never bad', [revert(NotOnTop), hex(98), missing, hex(98), missing, hex(98), missing], 'unchecked', null],
];
for (const [name, answers, want, asked] of cases) {
  const n = node(answers);
  assert.equal(await n.run(), want, name);
  if (asked) assert.deepEqual(n.asked, asked, name);
  assert.equal(answers.length, 0, `${name}: every answer used`);
  assert.ok(n.naps.length <= 2, `${name}: bounded`);
  console.log('ok', name);
}
console.log('tacit-leader-land-check: ok');
