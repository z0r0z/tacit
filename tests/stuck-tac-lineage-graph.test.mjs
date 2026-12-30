// Deterministic locally signed test transactions; no network or real funds.
import assert from 'node:assert/strict';
import { bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { bigintToBytes32, modN, signSchnorr } from '../dapp/bulletproofs.js';
import { bpRangeAggProve } from './bulletproofs.mjs';
import { P, tacit, C, buildOp, etchNote, scalar, validate } from './lib/btc-sim.mjs';
import { pool, sha256 } from './lib/chain-sim.mjs';
import { traceBurnDepositProvenance } from '../worker/src/burndep-live-tracer.js';
import { makeBurnDepositTracer } from '../dapp/burn-deposit-tracer.js';
import { classifyStuckTac } from '../dapp/stuck-tac-classify.js';
import { makeProviderLineage } from '../fastbridge-lp/lib/lineage.mjs';
import worker from '../worker/src/index.js';

const spk = P.p2wpkhScript(P.wallet.pub), etch = etchNote({ value: 10n, r: 1n, script: spk, signerD: scalar('graph-etch') });
const txs = new Map(), nodes = [{ txid: etch.txid, vout: 0, value: 10n, r: 1n }];
function save(op) {
  txs.set(op.txid, { json: op.esplora, hex: bytesToHex(P.serializeTx(op.reveal)) });
  txs.set(P.txid(op.commitTx), { json: { status: { confirmed: true }, vin: [] }, hex: bytesToHex(P.serializeTx(op.commitTx)) });
}
save(etch);
const proofs = new Map();
function transfer(ins, outs) {
  const key = outs.map(o => `${o.value}:${o.r}`).join(',');
  if (!proofs.has(key)) proofs.set(key, bpRangeAggProve(outs.map(o => o.value), outs.map(o => o.r)).proof);
  const cs = outs.map(o => C(o.value, o.r));
  const msg = tacit.computeKernelMsg(etch.asset, ins.map(i => ({ txid: i.txid, vout: i.vout })), cs, 0n);
  const secret = modN(outs.reduce((s, o) => s + o.r, 0n) - ins.reduce((s, i) => s + i.r, 0n));
  const payload = tacit.encodeCXferPayload({ assetId: etch.asset, kernelSig: signSchnorr(msg, bigintToBytes32(secret)), outputs: cs.map(commitment => ({ commitment, encryptedAmount: new Uint8Array(8) })), rangeproof: proofs.get(key) });
  const op = buildOp({ payload, signerD: scalar('graph-sign'), inputs: ins.map(i => ({ ...i, value: 546, spk, sign: (tx, idx, prevouts) => P.signP2wpkhInput(tx, idx, prevouts[idx].value) })), outputs: outs.map(() => ({ script: spk })) });
  save(op);
  return outs.map((o, vout) => ({ txid: op.txid, vout, ...o }));
}
for (let i = 1; i <= 260; i++) nodes.push(transfer([nodes[i - 1]], [{ value: 10n, r: i % 2 ? 2n : 3n }])[0]);
const split = transfer([nodes[253]], [{ value: 5n, r: 11n }, { value: 5n, r: 12n }]);
const left = transfer([split[0]], [{ value: 5n, r: 13n }])[0], right = transfer([split[1]], [{ value: 5n, r: 14n }])[0];
const merged = transfer([left, right], [{ value: 10n, r: 15n }])[0];
const valid = await validate(async id => txs.get(id)?.json || null, nodes[2].txid, 0);
assert.equal(valid.ok, true, `generated transfer fixture validates: ${valid.reason || ''}`);
const apiText = async (_env, path) => {
  const m = /^\/tx\/([0-9a-f]{64})(\/hex)?$/.exec(path), tx = m && txs.get(m[1]);
  if (!tx) throw new Error('missing fixture ' + path);
  return m[2] ? tx.hex : JSON.stringify(tx.json);
};
async function walk(note, maxDepth = 512) {
  return traceBurnDepositProvenance({ env: {}, apiText, apiRawBytes: async () => { throw new Error('offline'); }, network: 'signet', outpointKey: pool.outpointKey, sha256,
    trace: makeBurnDepositTracer({ outpointKey: pool.outpointKey }).trace, note, leaves: [{ txid: etch.txid, vout: 0 }], maxDepth });
}
const results = new Map();
for (const n of [253, 254, 255, 256, 257, 260]) {
  const result = await walk(nodes[n]);
  assert.equal(result.cxfers.length, n);
  results.set(nodes[n].txid, result);
}
const branch = await walk(merged);
assert.equal(branch.cxfers.length, 257, 'shared ancestors are counted once across both branches');
results.set(merged.txid, branch);
const vet = makeProviderLineage({ base: 'https://worker.test', network: 'signet', assetId: bytesToHex(etch.asset), fetchImpl: async (_url, req) => {
  const r = results.get(JSON.parse(req.body).note.txid);
  return { ok: true, status: 200, json: async () => ({ ok: true, hops: r.cxfers.length, bundle: { cxfers: r.cxfers } }) };
} });
for (const n of [253, 254, 255, 256, 257, 260]) {
  const note = { txid: nodes[n].txid, vout: nodes[n].vout }, verdict = (await vet([note])).get(`${note.txid}:${note.vout}`);
  assert.equal(classifyStuckTac([verdict]), n === 253 ? 'clean' : n < 256 ? 'unknown' : 'long');
}
const mergedOutpoint = { txid: merged.txid, vout: merged.vout };
assert.equal(classifyStuckTac([(await vet([mergedOutpoint])).get(`${merged.txid}:${merged.vout}`)]), 'long');
await assert.rejects(() => walk(nodes[257], 256), /maxDepth/);
// Exercise the actual HTTP handler, not just its underlying walk.
const records = new Map(), kv = { get: async (k, t) => records.has(k) ? (t === 'json' ? JSON.parse(records.get(k)) : records.get(k)) : null, put: async (k, v) => records.set(k, v) };
const asset = bytesToHex(etch.asset);
await kv.put(`asset:${asset}`, JSON.stringify({ asset_id: asset, etch_txid: etch.txid, etch_vout: 0, etched_at_height: 330000 }));
const oldFetch = globalThis.fetch;
globalThis.fetch = async url => {
  const m = /\/tx\/([0-9a-f]{64})(\/hex)?$/.exec(new URL(String(url)).pathname), tx = m && txs.get(m[1]);
  return tx ? new Response(m[2] ? tx.hex : JSON.stringify(tx.json), { status: 200 }) : new Response('not found', { status: 404 });
};
try {
  const env = { REGISTRY_KV: kv, SIGNET_API: 'https://fixture.test/api', BURNDEP_TRACE_BUDGET_MS: '120000' };
  const request = maxDepth => worker.fetch(new Request('https://worker.test/reflection/burndep/trace?network=signet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note: { txid: nodes[260].txid, vout: 0 }, assetId: asset, maxDepth }) }), env, { waitUntil() {} });
  const short = await request(256), shortBody = await short.json();
  assert.equal(short.status, 502);
  assert.match(shortBody.error, /maxDepth \(256\)/);
  const long = await request(512), longBody = await long.json();
  assert.equal(long.status, 200, JSON.stringify(longBody).slice(0, 300));
  assert.equal(longBody.hops, 260, 'HTTP endpoint accepts maxDepth 512');
} finally { globalThis.fetch = oldFetch; }
console.log('signed transaction graph: boundaries and shared ancestry passed');
process.exit(0);
