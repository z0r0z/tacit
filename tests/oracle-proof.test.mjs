// The vault oracle's proof relay (worker/src/oracle-proof.js): only a proof the oracle's record takes is kept, only a newer one replaces it, a post
// the chain could not check is not a verdict, and one client posts once in a while.
//   node --test tests/oracle-proof.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeOracleProof, oracleProofConfig, recordCalldata, ORACLE_PROOF, proofInterval } from '../worker/src/oracle-proof.js';

const kvStore = () => { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); } }; };
const pvFor = (x) => '0x' + 'ab'.repeat(32) + x.toString(16).padStart(64, '0') + 'cd'.repeat(32);
const PROOF = '0x' + '11'.repeat(288);
// `cast calldata 'record(bytes,bytes,bytes[],bytes[],bytes[])' <pvFor(100)> <PROOF> '[]' '[]' '[]'`, laid out word by word.
const w = (n) => n.toString(16).padStart(64, '0');
const calldataFor = (x) => '0x3113428b' + [0xa0, 0x120, 0x260, 0x280, 0x2a0, 96].map(w).join('') + pvFor(x).slice(2) + w(288) + PROOF.slice(2) + w(0).repeat(3);
// What the oracle's `record` answers for the proof it was handed: (x, count). The public values start after the 5 offsets and their length.
const taken = (call) => ({ ok: true, result: '0x' + call.data.slice(10 + 6 * 64 + 64, 10 + 6 * 64 + 128).slice(-8).padStart(64, '0') + (5).toString(16).padStart(64, '0') });
const make = (verify, t = { now: 1_000_000 }) => {
  const kv = kvStore();
  return { kv, t, op: makeOracleProof({ kv, cfg: ORACLE_PROOF, verify, now: () => t.now }) };
};

test('the interval is the low 32 bits of the second word', () => {
  assert.equal(proofInterval(pvFor(529504).slice(2)), 529504);
});

test('a proof the oracle takes is kept and read back', async () => {
  const seen = [];
  const { op } = make(async (c) => { seen.push(c); return taken(c); });
  assert.equal((await op.get()).status, 404);
  const r = await op.submit({ publicValues: pvFor(100), proof: PROOF, client: 'a' });
  assert.deepEqual([r.status, r.body], [200, { ok: true, x: 100 }]);
  assert.equal(seen[0].to, ORACLE_PROOF.oracle);
  assert.equal(seen[0].data, calldataFor(100), 'the oracle is asked for the record the keeper and the page would send');
  const g = await op.get();
  assert.equal(g.status, 200);
  assert.equal(g.body.x, 100);
  assert.equal(g.body.publicValues, pvFor(100));
  assert.equal(g.body.proof, PROOF);
});

test('a proof the oracle refuses is not kept', async () => {
  const { op } = make(async () => ({ ok: false, reverted: true, definite: true }));
  assert.equal((await op.submit({ publicValues: pvFor(100), proof: PROOF, client: 'a' })).status, 400);
  assert.equal((await op.get()).status, 404);
});

test('a check the chain could not answer is not a verdict', async () => {
  const { op } = make(async () => ({ ok: false }));
  assert.equal((await op.submit({ publicValues: pvFor(100), proof: PROOF, client: 'a' })).status, 503);
  assert.equal((await op.get()).status, 404);
});

test('only a newer interval replaces the one held, and an old one is not even checked', async () => {
  let calls = 0;
  const { op, t } = make(async (c) => { calls++; return taken(c); });
  await op.submit({ publicValues: pvFor(100), proof: PROOF, client: 'a' });
  t.now += 60_000;
  assert.equal((await op.submit({ publicValues: pvFor(100), proof: PROOF, client: 'a' })).status, 409);
  assert.equal((await op.submit({ publicValues: pvFor(99), proof: PROOF, client: 'a' })).status, 409);
  assert.equal(calls, 1);
  assert.equal((await op.submit({ publicValues: pvFor(101), proof: PROOF, client: 'a' })).status, 200);
  assert.equal((await op.get()).body.x, 101);
});

test('what is not a proof is refused before anything is asked', async () => {
  let calls = 0;
  const { op } = make(async (c) => { calls++; return taken(c); });
  for (const bad of [
    { publicValues: '0x12', proof: PROOF },
    { publicValues: pvFor(5) + 'zz', proof: PROOF },
    { publicValues: pvFor(5), proof: '0x1234' },
    { publicValues: pvFor(5), proof: PROOF + '00' },
    { publicValues: undefined, proof: PROOF },
    { publicValues: '0x' + '00'.repeat(2000), proof: PROOF },
  ]) assert.equal((await op.submit({ ...bad, client: 'a' })).status, 400, JSON.stringify(bad).slice(0, 60));
  assert.equal(calls, 0);
});

test('one client posts once in a while, another is not held up by it', async () => {
  const { op, t } = make(async (c) => taken(c));
  assert.equal((await op.submit({ publicValues: pvFor(1), proof: PROOF, client: 'a' })).status, 200);
  assert.equal((await op.submit({ publicValues: pvFor(2), proof: PROOF, client: 'a' })).status, 429);
  assert.equal((await op.submit({ publicValues: pvFor(2), proof: PROOF, client: 'b' })).status, 200);
  t.now += ORACLE_PROOF.rateMs + 1;
  assert.equal((await op.submit({ publicValues: pvFor(3), proof: PROOF, client: 'a' })).status, 200);
});

test('an answer that is not the oracle recording that interval keeps nothing', async () => {
  const word = (n) => n.toString(16).padStart(64, '0');
  for (const result of [undefined, '0x', '0x' + word(1), '0x' + word(99) + word(5)]) {
    const { op } = make(async () => ({ ok: true, result }));
    assert.equal((await op.submit({ publicValues: pvFor(100), proof: PROOF, client: 'a' })).status, 503, String(result));
    assert.equal((await op.get()).status, 404);
  }
});

test('the one held is for the oracle in use', async () => {
  const { op, kv } = make(async (c) => taken(c));
  await kv.put('op:latest', JSON.stringify({ publicValues: pvFor(101), proof: PROOF, oracle: '0x' + '34'.repeat(20), x: 101, at: 1 }));
  assert.equal((await op.get()).status, 404);
  assert.equal((await op.submit({ publicValues: pvFor(100), proof: PROOF, client: 'a' })).status, 200);
  assert.equal((await op.get()).body.x, 100);
});

test('the record call and the oracle can be set', () => {
  assert.equal(recordCalldata(pvFor(100).slice(2), PROOF.slice(2)), calldataFor(100));
  const other = '0x' + '12'.repeat(20);
  assert.equal(oracleProofConfig({ ORACLE_PROOF_ADDRESS: other }).oracle, other);
  assert.equal(oracleProofConfig({ ORACLE_PROOF_ADDRESS: 'nope' }).oracle, ORACLE_PROOF.oracle);
});
