// GET /pool/snapshot/block/<cid>: the pool snapshot's blocks from the API's own origin (the page otherwise takes them from third-party IPFS gateways).
//   node tests/pool-snapshot-block-route.test.mjs
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import worker from '../worker/src/index.js';
import { rawCid } from '../dapp/pool-snapshot.js';

let n = 0;
const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };
const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const ctx = { waitUntil() {}, passThroughOnException() {} };
const store = new Map();
const env = { CONFIDENTIAL_BOX_TOKEN: 'box-token-box-token-box-token', REGISTRY_KV: { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); }, delete: async (k) => { store.delete(k); }, list: async () => ({ keys: [], list_complete: true }) } };
const call = (path, ip = '198.51.100.7') => worker.fetch(new Request(`https://api.test${path}`, { headers: { 'CF-Connecting-IP': ip, origin: 'https://tacit.finance' } }), env, ctx);

// a snapshot: two pieces of logs and one of transaction inputs, and the manifest that names them
const enc = new TextEncoder();
const A = enc.encode('piece A '.repeat(2000)), B = enc.encode('piece B '.repeat(3000)), C = enc.encode('inputs C '.repeat(1000)), D = enc.encode('piece D '.repeat(1500));
const cids = { A: rawCid(A, sha256), B: rawCid(B, sha256), C: rawCid(C, sha256), D: rawCid(D, sha256) };
const manifest = enc.encode(JSON.stringify({ v: 1, pieces: [{ cid: cids.A }, { cid: cids.B }, { cid: cids.D }], txInputs: { pieces: [{ cid: cids.C }] } }));
const M = rawCid(manifest, sha256);
const OTHER = rawCid(enc.encode('a block that is not in the manifest'), sha256);
const bytesOf = { [M]: manifest, [cids.A]: A, [cids.B]: B, [cids.C]: C, [cids.D]: D, [OTHER]: enc.encode('a block that is not in the manifest') };
const asked = [];
let lieFor = new Set(), downFor = new Set();
globalThis.fetch = async (url) => {
  const u = String(url), cid = u.split('/ipfs/')[1]; asked.push(u);
  if (!cid) return new Response('{}', { status: 404 });
  await new Promise((r) => setTimeout(r, 15));
  const host = new URL(u).host;
  if (downFor.has(host)) return new Response('busy', { status: 503 });
  if (lieFor.has(host)) return new Response(enc.encode('other bytes'), { status: 200 });
  return bytesOf[cid] ? new Response(bytesOf[cid], { status: 200 }) : new Response('no', { status: 404 });
};

// no snapshot pinned yet: nothing is served
let r = await call(`/pool/snapshot/block/${cids.A}`);
ok(r.status === 404, 'with no snapshot yet, a block is not served');
store.set('snap:pub', JSON.stringify({ cid: M, to: 123, at: 1 }));
// (the allowed set is read at most every 30 s: the first read above found no manifest, so ask again after that read is stale)
const t0 = Date.now(); const realNow = Date.now; Date.now = () => t0 + 60_000;

r = await call('/pool/snapshot/block/not-a-cid');
ok(r.status === 400, 'an id that is not a raw-block CID is refused');
asked.length = 0;
r = await call(`/pool/snapshot/block/${OTHER}`);
ok(r.status === 404 && asked.every((u) => !u.includes(OTHER)), 'a valid CID the manifest does not name is refused and never fetched: this is not a proxy for any CID');
r = await call(`/pool/snapshot/block/${cids.A}`);
ok(r.status === 200 && Buffer.compare(Buffer.from(await r.arrayBuffer()), Buffer.from(A)) === 0, 'a piece the manifest names is served, byte for byte');
ok(r.headers.get('cache-control').includes('immutable') && r.headers.get('access-control-allow-origin') === '*' && r.headers.get('content-type') === 'application/octet-stream' && r.headers.get('x-content-type-options') === 'nosniff', 'with immutable caching, CORS for any origin and no sniffing');
asked.length = 0;
r = await call(`/pool/snapshot/block/${cids.A}`);
ok(r.status === 200 && asked.length === 0, 'asked again, it comes from memory: no gateway is asked');
asked.length = 0;
const crowd = await Promise.all([1, 2, 3, 4, 5, 6].map(() => call(`/pool/snapshot/block/${cids.B}`)));
ok(crowd.every((x) => x.status === 200) && asked.filter((u) => u.includes(cids.B)).length === 1, 'six asks for one block at once make one request to a gateway');
// a gateway that serves other bytes, or is down, is passed over: the block is only ever the bytes that hash to its CID
lieFor = new Set(['ipfs.filebase.io']); downFor = new Set(['ipfs.orbitor.dev']);
r = await call(`/pool/snapshot/block/${cids.C}`);
ok(r.status === 200 && Buffer.compare(Buffer.from(await r.arrayBuffer()), Buffer.from(C)) === 0, 'a gateway serving other bytes and one that is down are passed over for one that is honest');
// every gateway serving other bytes: the block is not served at all (a 502), and nothing wrong is kept
lieFor = new Set(['ipfs.filebase.io', 'ipfs.orbitor.dev', 'gateway.pinata.cloud']);
r = await call(`/pool/snapshot/block/${cids.D}`);
ok(r.status === 502 && r.headers.get('cache-control') === 'no-store', 'with every gateway serving other bytes, the block is a 502 and not cached');
lieFor = new Set();
r = await call(`/pool/snapshot/block/${cids.D}`);
ok(r.status === 200 && Buffer.compare(Buffer.from(await r.arrayBuffer()), Buffer.from(D)) === 0, 'and once a gateway is honest again it is served: the earlier failure left nothing behind');
Date.now = realNow;
console.log(`\n${n} checks passed`);
