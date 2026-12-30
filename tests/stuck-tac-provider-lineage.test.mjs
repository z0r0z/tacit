import assert from 'node:assert/strict';
import { makeProviderLineage } from '../fastbridge-lp/lib/lineage.mjs';
import { classifyStuckTac } from '../dapp/stuck-tac-classify.js';

const note = { txid: 'ab'.repeat(32), vout: 0 }, assetId = 'cd'.repeat(32);
const classify = async (result, status = 200) => {
  const vet = makeProviderLineage({ base: 'https://worker.test', network: 'mainnet', assetId, fetchImpl: async (_url, req) => {
    assert.equal(JSON.parse(req.body).maxDepth, 512);
    return { ok: status === 200, status, json: async () => result };
  } });
  return classifyStuckTac([((await vet([note])).get(`${note.txid}:${note.vout}`))]);
};
for (const [hops, expected] of [[253, 'clean'], [254, 'unknown'], [255, 'unknown'], [256, 'long'], [257, 'long'], [512, 'long']]) {
  const cxfers = Array.from({ length: hops }, (_, i) => ({ txid: i === 0 ? note.txid : i.toString(16).padStart(64, '0'), tx: '0x00', inputs: [{}], outputs: [{ vout: 0 }] }));
  assert.equal(await classify({ ok: true, hops, bundle: { cxfers } }), expected);
}
assert.equal(await classify({ ok: true, hops: 257, bundle: { cxfers: [] } }), 'unknown');
assert.equal(await classify({ ok: true, hops: 1, bundle: { cxfers: [{}] } }), 'unknown');
assert.equal(await classify({ ok: true, hops: 1, bundle: { cxfers: [{ txid: 'ff'.repeat(32), tx: '0x00', inputs: [{}], outputs: [{ vout: 0 }] }] } }), 'unknown');
assert.equal(await classify({ ok: true, hops: 1, bundle: { cxfers: [{ txid: note.txid, tx: '0x00', inputs: [{}], outputs: [{ vout: 1 }] }] } }), 'unknown');
assert.equal(await classify({ ok: false, pending: true, read: 300 }, 202), 'unknown');
assert.equal(await classify({ error: 'provenance exceeded maxDepth (512)' }, 502), 'unknown');
const error = opcode => ({ error: `trace failed: burndep-live-tracer: ${'ee'.repeat(32)}:0 carries an envelope this module does not recognize as a resolvable leaf (opcode 0x${opcode})` });
assert.equal(await classify(error('6d'), 502), 'poolExit');
assert.equal(await classify(error('6c'), 502), 'unknown');
let active = 0, peak = 0, calls = 0;
const six = Array.from({ length: 6 }, (_, i) => ({ txid: (i + 1).toString(16).padStart(64, '0'), vout: 0 }));
const parallel = makeProviderLineage({ base: 'https://worker.test', network: 'mainnet', assetId, fetchImpl: async (_url, req) => {
  const n = JSON.parse(req.body).note, call = ++calls; active++; peak = Math.max(peak, active);
  await new Promise(resolve => setTimeout(resolve, 5)); active--;
  if (call === 6) return { ok: false, status: 429, json: async () => ({ retryAfter: 0.001 }) };
  return { ok: true, status: 200, json: async () => ({ ok: true, hops: 1, bundle: { cxfers: [{ txid: n.txid, tx: '00', inputs: [{}], outputs: [{ vout: 0 }] }] } }) };
} });
const response = await parallel(six);
assert.equal(peak, 6, 'inputs are traced concurrently');
assert.equal(calls, 7, 'a bounded 429 response is retried once');
assert.ok([...response.values()].every(v => v.state === 'traced'));
console.log('provider lineage transport checks passed');
