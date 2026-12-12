// POST /confidential/submit for a fast bring-back (type 'fastlane') with the fee floor on: tETH comes out of Bitcoin this way only with no fee (the pool takes none
// out of an escrow-backed asset and refuses the op, BtcHomedValueExitMustBridge), so a fee-less cETH move is taken on the day's free settles; a fee below the floor
// is still turned back.
//   node --test tests/fastlane-free-door.test.mjs
import { test } from 'node:test';
import assert from 'node:assert';
import { CONFIDENTIAL_DEPLOYMENTS } from '../dapp/confidential-deployments.js';

const worker = await import('../worker/src/index.js');
const CETH = CONFIDENTIAL_DEPLOYMENTS.mainnet.assets.find((a) => a.ticker === 'cETH').assetId;

function memKv() {
  const m = new Map();
  return { get: async (k, t) => { const v = m.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; }, put: async (k, v) => { m.set(k, String(v)); }, delete: async (k) => { m.delete(k); }, list: async () => ({ keys: [], list_complete: true }), _m: m };
}
globalThis.fetch = async (url, init) => {
  const body = init && init.body ? JSON.parse(init.body) : null;
  if (body && body.method === 'eth_gasPrice') return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x3b9aca00' }), { status: 200 });
  return new Response('{}', { status: 404 });
};
const kv = memKv();
// OP_SHAPE_CHECK=0: this is about the fee gate, not about building a whole provable op
const env = { CONFIDENTIAL_SETTLE: '1', REGISTRY_KV: kv, CONFIDENTIAL_KV: kv, CONFIDENTIAL_BOX_TOKEN: 'box-token-for-the-test-0123456789', RELAY_FEE_FLOOR: '1', PROVE_RL_BURST: '1000', OP_SHAPE_CHECK: '0' };
let seq = 0;
const submit = async (op) => {
  const res = await worker.default.fetch(new Request('https://api.test/confidential/submit', { method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': `203.0.113.${++seq}` }, body: JSON.stringify({ type: 'fastlane', op, memos: [] }) }), env, { waitUntil() {} });
  return { status: res.status, body: await res.json() };
};
const used = () => Number(kv._m.get(`cps:budget:free:${new Date().toISOString().slice(0, 10)}`) || 0);
const op = (fee, n) => ({ transfer: { asset: CETH, fee, inputs: [{ n }], outputs: [] } });

test('a fee-less fast bring-back of tETH is taken, on the day\'s free settles', async () => {
  const before = used();
  const r = await submit(op('0', 1));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.ok && r.body.jobId, JSON.stringify(r.body));
  assert.equal(used(), before + 1, 'charged to the free allowance, which bounds it');
});

test('one with a fee under the floor is still turned back', async () => {
  const r = await submit(op('1', 2));
  assert.notEqual(r.status, 200, JSON.stringify(r.body));
  assert.match(String(r.body.error), /fee/i);
});
