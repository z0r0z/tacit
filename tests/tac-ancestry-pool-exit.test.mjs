// The chain-of-custody walk (worker/src/tac-ancestry.js) must accept TAC that came out of the Bitcoin shielded pool.
//
// A holder whose TAC passed through a pool exit (a T_BTC_SPEND output) could not vote or propose with it: the walk stopped
// at the exit with "opcode 0x6d is not covered by ancestry verification yet". The exit is now a root of the walk, taken from
// the pool replay's own record of it (the envelope cannot say whether the pool accepted the spend) and cross-checked against
// what the spend envelope declares. The fixture is real mainnet data: an exit (78a58036…) and the transfer that spends it.
//   node --test tests/tac-ancestry-pool-exit.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bytesToHex } from '@noble/hashes/utils';

import { verifyTacAncestry, CANONICAL_TAC_ASSET_ID_HEX } from '../worker/src/index.js';

const FX = JSON.parse(readFileSync(new URL('./fixtures/pool-exit-lineage-2026-11-29.json', import.meta.url), 'utf8'));
const X = FX.exit, C = FX.child;
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const hex64 = (n) => '0x' + n.toString(16).padStart(64, '0');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let txs, poolSays, poolAsked;
const reset = () => {
  txs = { ...FX.txs };
  poolSays = () => json(FX.record);
  poolAsked = [];
};
reset();

const realFetch = globalThis.fetch;
test.before(() => {
  globalThis.fetch = async (input) => {
    const u = String(input?.url ?? input);
    const pool = u.match(/\/btc-pool\/exit\/([0-9a-f]{64})\/(\d+)$/);
    if (pool) { poolAsked.push(`${pool[1]}:${pool[2]}`); return poolSays(pool[1], Number(pool[2])); }
    const m = u.match(/\/tx\/([0-9a-f]{64})$/);
    if (m && txs[m[1]]) return json(txs[m[1]]);
    return new Response('not found', { status: 404 });
  };
});
test.after(() => { globalThis.fetch = realFetch; });

// A KV that records what the walk keeps for good.
function kv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    store,
    async get(k, type) { const v = store.get(k); return v === undefined ? null : type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { store.set(k, v); },
  };
}
const kept = (k) => [...k.store.keys()].filter((x) => x.startsWith('tacanc:'));
const mkEnv = (REGISTRY_KV) => ({ MAINNET_API: 'https://stub.test/api', REGISTRY_KV });
const walk = (env, txid, vout) => verifyTacAncestry(env, txid, vout, 'mainnet');
const expectedCommitment = () => {
  const cx = FX.record.Cx.replace(/^0x/, ''), cy = FX.record.Cy.replace(/^0x/, '');
  return ((parseInt(cy.slice(-2), 16) & 1) ? '03' : '02') + cx;
};

test('the real exit resolves to TAC, with the commitment the pool recorded', async () => {
  reset();
  const r = await walk(mkEnv(kv()), X, 0);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.assetIdHex, CANONICAL_TAC_ASSET_ID_HEX);
  assert.equal(bytesToHex(r.commitment), expectedCommitment());
  assert.deepEqual(poolAsked, [`${X}:0`], 'the pool is asked about this output and nothing else');
});

test('the real transfer that spends the exit verifies above it (kernel signature and range proof at the hop)', async () => {
  reset();
  for (const vout of [0, 1]) {
    const r = await walk(mkEnv(kv()), C, vout);
    assert.equal(r.ok, true, `${vout}: ${r.reason}`);
    assert.equal(r.assetIdHex, CANONICAL_TAC_ASSET_ID_HEX);
  }
});

test('the exit is a root: the walk above it never asks about anything older', async () => {
  reset();
  const asked = [];
  const f = globalThis.fetch;
  globalThis.fetch = async (input) => { asked.push(String(input?.url ?? input)); return f(input); };
  try { await walk(mkEnv(kv()), X, 0); } finally { globalThis.fetch = f; }
  assert.deepEqual(asked.filter((u) => /\/tx\//.test(u)).map((u) => u.split('/tx/')[1]), [X], 'only the exit transaction is read');
});

test('a proven exit is kept, so the next walk does not ask the pool again', async () => {
  reset();
  const k = kv();
  await walk(mkEnv(k), X, 0);
  assert.ok(kept(k).includes(`tacanc:mainnet:${X}:0`));
  poolAsked = [];
  const again = await walk(mkEnv(k), X, 0);
  assert.equal(again.ok, true);
  assert.deepEqual(poolAsked, []);
  assert.equal(bytesToHex(again.commitment), expectedCommitment(), 'the commitment survives the cache');
});

test('an exit the pool has reached and does not know is no note, for good', async () => {
  reset();
  poolSays = () => json({ exists: false, height: 977982 });
  const k = kv();
  const r = await walk(mkEnv(k), C, 1);
  assert.equal(r.ok, false);
  assert.match(r.reason, /is not an exit the pool accepted/);
  assert.ok(kept(k).includes(`tacanc:mainnet:${X}:0`), 'a verdict about the transaction is kept');
});

test('a pool that has not reached the block yet, or cannot be asked, is "try again", never kept as a no', async () => {
  reset();
  const k = kv();
  const cases = [
    () => json({ exists: false, height: 971000 }),          // behind the exit's block (972016)
    () => json({ exists: false }),                           // says nothing about where it is
    () => json({ error: 'down' }, 503),
    () => { throw new Error('connect ETIMEDOUT'); },
  ];
  for (const c of cases) {
    poolSays = c;
    const r = await walk(mkEnv(k), C, 1);
    assert.equal(r.ok, false);
    assert.match(r.reason, /fetch pool exit/, r.reason);
  }
  assert.deepEqual(kept(k), [], 'nothing about this lineage was entombed');
  poolSays = () => json(FX.record);
  const ok = await walk(mkEnv(k), C, 1);
  assert.equal(ok.ok, true, 'and the next ask succeeds once the pool answers');
});

test('the record has to be the exit the envelope declares', async () => {
  const cy = BigInt(FX.record.Cy);
  const records = {
    'the negated commitment (other parity)': { ...FX.record, Cy: hex64(P - cy) },
    'another asset': { ...FX.record, asset: '0x' + '11'.repeat(32) },
  };
  for (const [name, rec] of Object.entries(records)) {
    reset();
    poolSays = () => json(rec);
    const r = await walk(mkEnv(kv()), X, 0);
    assert.equal(r.ok, false, name);
    assert.match(r.reason, /is not an exit this pool transaction declares/, `${name}: ${r.reason}`);
  }
  reset();
  poolSays = () => json({ ...FX.record, Cy: hex64((cy + 1n) % P) });
  const off = await walk(mkEnv(kv()), X, 0);
  assert.equal(off.ok, false);
  assert.match(off.reason, /^fetch pool exit .* off the curve/, 'a commitment off the curve is the service\'s fault, not a verdict');
});

test('an output the spend does not declare as an exit is no note', async () => {
  reset();
  // vout 1 of the exit transaction does not exist; vout 0's record is the only one the pool has.
  poolSays = (txid, vout) => (vout === 0 ? json(FX.record) : json({ exists: false, height: 977982 }));
  const r = await walk(mkEnv(kv()), X, 3);
  assert.equal(r.ok, false);
  assert.match(r.reason, /is not an output of this pool transaction/);
});

test('an exit whose spend rides a later input is read the way the dapp reads it', async () => {
  reset();
  const exit = FX.txs[X];
  const plain = { txid: 'aa'.repeat(32), vout: 0, witness: ['30'.repeat(71), '02' + '22'.repeat(32)], prevout: exit.vin[0].prevout };
  txs[X] = { ...exit, vin: [plain, ...exit.vin] };
  const r = await walk(mkEnv(kv()), X, 0);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.assetIdHex, CANONICAL_TAC_ASSET_ID_HEX);
});

test('a coverage gap is never kept, and an entry kept before the gap was closed is walked again', async () => {
  // An op the walk does not cover (here the exit's envelope relabelled as a shield, 0x6c) fails closed and is not kept.
  reset();
  const shield = structuredClone(FX.txs[X]);
  assert.ok(shield.vin[0].witness[1].includes('6df0bbe868'), 'the fixture envelope carries the opcode where the test expects it');
  shield.vin[0].witness[1] = shield.vin[0].witness[1].replace('6df0bbe868', '6cf0bbe868');
  txs[X] = shield;
  const k0 = kv();
  const gap = await walk(mkEnv(k0), X, 0);
  assert.equal(gap.ok, false);
  assert.match(gap.reason, /opcode 0x6c is not covered by ancestry verification yet/);
  assert.deepEqual(kept(k0), [], 'a gap in this code is not a fact about the transaction');

  // What the old code kept for the real lineage: the exit and the transfer above it, both "not covered".
  reset();
  const stale = {
    [`tacanc:mainnet:${X}:0`]: { ok: false, reason: 'opcode 0x6d is not covered by ancestry verification yet' },
    [`tacanc:mainnet:${C}:1`]: { ok: false, reason: `input ${X}:0: opcode 0x6d is not covered by ancestry verification yet` },
  };
  const k = kv(stale);
  const r = await walk(mkEnv(k), C, 1);
  assert.equal(r.ok, true, r.reason);
  assert.equal(JSON.parse(k.store.get(`tacanc:mainnet:${C}:1`)).ok, true, 'the stale no is replaced by the real answer');
  assert.equal(JSON.parse(k.store.get(`tacanc:mainnet:${X}:0`)).ok, true);

  // The old code also kept a failure above a failed LOOKUP (the reason reads "input <outpoint>: fetch …"), which is no fact either.
  const nested = kv({ [`tacanc:mainnet:${C}:1`]: { ok: false, reason: `input ${X}:0: fetch ${X} failed: mainnet all sources failed [stub:503]` } });
  const healed = await walk(mkEnv(nested), C, 1);
  assert.equal(healed.ok, true, healed.reason);

  // A real "no" kept before is still believed.
  const real = kv({ [`tacanc:mainnet:${C}:1`]: { ok: false, reason: 'kernel signature invalid' } });
  const again = await walk(mkEnv(real), C, 1);
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'kernel signature invalid');
});
