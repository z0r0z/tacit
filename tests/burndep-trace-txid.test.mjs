#!/usr/bin/env node
// When body.note.txid is a truthy string, the real code extracts it (stripping 0x, lowercasing).
// A broken version using && instead of || would produce '' instead.
// This test sends a valid txid and verifies the handler accepts it (does not return 400).
import worker from '../worker/src/index.js';

const realFetch = globalThis.fetch;
let n = 0; const ok = (c, m) => { if (c) { console.log('ok  -', m); n++; } else { console.error('FAIL -', m); process.exitCode = 1; } };
function makeKv() { const m = new Map(); return { m, async get(k, t) { return m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null; }, async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); } }; }
const post = (env, path, body) => worker.fetch(new Request(`https://api.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.0.0.9' }, body: JSON.stringify(body) }), env, { waitUntil() {} });

const VALID_TXID = 'a'.repeat(64);
const VALID_ASSET = 'b'.repeat(64);

{
  const kv = makeKv();
  await kv.put(`asset:mainnet:${VALID_ASSET}`, JSON.stringify({ asset_id: VALID_ASSET, etch_txid: 'c'.repeat(64), etch_vout: 0, etched_at_height: 948242 }));
  globalThis.fetch = async () => new Response(JSON.stringify({ txid: VALID_TXID, vout: 0 }), { status: 200 });
  const env = { REGISTRY_KV: kv, BURNDEP_TRACE_BUDGET_MS: '5000', MAINNET_API: 'https://esplora.test/api' };
  const res = await post(env, '/reflection/burndep/trace?network=mainnet', { note: { txid: VALID_TXID, vout: 0 }, assetId: VALID_ASSET, maxDepth: 1 });
  const body = await res.json();
  ok(res.status !== 400, `a valid txid is accepted (status ${res.status}, not 400)`);
}

{
  const kv = makeKv();
  await kv.put(`asset:mainnet:${VALID_ASSET}`, JSON.stringify({ asset_id: VALID_ASSET, etch_txid: 'c'.repeat(64), etch_vout: 0, etched_at_height: 948242 }));
  globalThis.fetch = async () => new Response(JSON.stringify({ txid: VALID_TXID, vout: 0 }), { status: 200 });
  const env = { REGISTRY_KV: kv, BURNDEP_TRACE_BUDGET_MS: '5000', MAINNET_API: 'https://esplora.test/api' };
  const res = await post(env, '/reflection/burndep/trace?network=mainnet', { note: { txid: '0x' + 'd'.repeat(64), vout: 0 }, assetId: VALID_ASSET, maxDepth: 1 });
  const body = await res.json();
  ok(res.status !== 400, `a 0x-prefixed txid is accepted (status ${res.status}, not 400)`);
}

console.log(`\n${n} burndep-trace-txid checks${process.exitCode ? ' (some FAILED)' : ' passed'}`);
