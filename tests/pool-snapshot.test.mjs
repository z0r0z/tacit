// Snapshots of the pool's history (dapp/pool-snapshot.js) and the page's first read from one (confidential-pool-ux.js), with every node and
// gateway stood in for: a raw-block CID is the sha256 of its bytes and a gateway's other bytes are refused; the pieces cut the same each time,
// so a growing snapshot changes only its last; the trees the logs build are checked against the pool's storage, and a snapshot whose trees
// differ is dropped for a read from launch; a snapshot that holds is used, the rest read from the nodes, and its range read again afterwards,
// what the nodes say replacing it.
//   node tests/pool-snapshot.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import { sha256 as nobleSha256 } from '../node_modules/@noble/hashes/sha2.js';
import { ETH_NODES, ETH_LOG_NODES } from '../dapp/eth-nodes.js';
import { makeConfidentialMemo } from '../dapp/confidential-memo.js';
import { makeMemoProbe } from '../dapp/confidential-memo-probe.js';
import { SNAPSHOT, PAGE_GATEWAYS, rawCid, cidSha, packPiece, unpackPiece, cutPieces, encodePiece, packInputs, unpackInputs, cutInputs, encodeInputs, gunzip, treesOf, poolTrees, sameTrees, loadSnapshot, fetchBlock, pointerCall, readPointer, selectLogs, TREE_SLOTS } from '../dapp/pool-snapshot.js';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const { makeConfidentialPoolUx, forgetKeys } = await import('../dapp/confidential-pool-ux.js');
const { makeConfidentialPool } = await import('../dapp/confidential-pool.js');
const { makeConfidentialEvmLog } = await import('../dapp/confidential-evm-log.js');
const { setActiveNetwork, getConfidentialDeployment } = await import('../dapp/confidential-deployments.js');
setActiveNetwork('mainnet');
const _cat = (a) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
secp.etc.hmacSha256Sync = (k, ...m) => hmac(nobleSha256, k, _cat(m));
const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const cfg = getConfidentialDeployment('mainnet');
const evmLog = makeConfidentialEvmLog({ keccak256: keccak_256 });
const { Tree } = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
const T = evmLog.TOPIC0;
const W = (n) => BigInt(n).toString(16).padStart(64, '0');
const h32 = (n) => '0x' + W(n);
const enc = new TextEncoder();
const hex = (b) => Buffer.from(b).toString('hex');

// The pool's logs, ABI-encoded as the pool emits them.
const bytes32s = (xs) => W(xs.length) + xs.map((x) => x.slice(2)).join('');
function leaves(block, i, first, ls) {
  const memos = ls.map(() => '0x' + 'ab'.repeat(40));
  const memoHead = memos.map((_, k) => W(32 * memos.length + k * (32 + 64))).join('');
  const memoBody = memos.map((m) => W(40) + m.slice(2).padEnd(128, '0')).join('');
  const offMemos = 64 + 32 * (1 + ls.length);
  return { address: cfg.pool, topics: [T.LeavesInserted, h32(first)], data: '0x' + W(64) + W(offMemos) + bytes32s(ls) + W(memos.length) + memoHead + memoBody,
    blockNumber: '0x' + block.toString(16), logIndex: '0x' + i.toString(16), transactionHash: h32(block * 1000 + i) };
}
const locks = (block, i, first, ls) => ({ address: cfg.pool, topics: [T.LockLeavesInserted, h32(first)], data: '0x' + W(32) + bytes32s(ls), blockNumber: '0x' + block.toString(16), logIndex: '0x' + i.toString(16), transactionHash: h32(block * 1000 + i) });
const spent = (block, i, nfs) => ({ address: cfg.pool, topics: [T.NullifiersSpent], data: '0x' + W(32) + bytes32s(nfs), blockNumber: '0x' + block.toString(16), logIndex: '0x' + i.toString(16), transactionHash: h32(block * 1000 + i) });
const cdp = (block, i, leaf) => ({ address: cfg.pool, topics: [T.CdpPositionInserted, leaf], data: '0x', blockNumber: '0x' + block.toString(16), logIndex: '0x' + i.toString(16), transactionHash: h32(block * 1000 + i) });

// A history: note leaves, lock leaves, a position and nullifiers over blocks from the deploy block on.
function history(n, start = Number(cfg.deployBlock) + 10) {
  const out = [];
  let note = 0, lock = 0;
  for (let k = 0; k < n; k++) {
    const b = start + k * 7;
    out.push(leaves(b, 0, note, [h32(1000 + note), h32(1001 + note)])); note += 2;
    if (k % 3 === 0) { out.push(locks(b, 1, lock, [h32(5000 + lock)])); lock += 1; }
    if (k % 4 === 1) out.push(spent(b, 2, [h32(9000 + k)]));
    if (k === 5) out.push(cdp(b, 3, h32(7777)));
  }
  return out;
}
const treesFor = (logs) => treesOf(logs, { decodeLogs: evmLog.decodeLogs, Tree, pool: cfg.pool });

test('a raw-block CID is the sha256 of its bytes, and nothing else is one', () => {
  assert.equal(rawCid(enc.encode('hello world'), sha256), 'bafkreifzjut3te2nhyekklss27nh3k72ysco7y32koao5eei66wof36n5e');
  assert.equal(hex(cidSha('bafkreifzjut3te2nhyekklss27nh3k72ysco7y32koao5eei66wof36n5e')), hex(sha256(enc.encode('hello world'))));
  assert.equal(cidSha('bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi'), null, 'a dag-pb CID is not a raw block');
  assert.equal(cidSha('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'), null);
});

test('a piece packs and unpacks to the logs the page reads, and the pieces cut the same each time', async () => {
  const logs = history(60);
  const addrs = [cfg.pool, cfg.farm.manager];
  assert.deepEqual(unpackPiece(packPiece(logs, addrs)), logs.map((l) => ({ ...l, address: l.address.toLowerCase(), data: l.data.toLowerCase() })));
  const all = cutPieces(logs, 3000);
  assert.ok(all.length > 3, 'several pieces');
  const sealed = all.slice(0, -1).flat().length;
  const again = cutPieces(logs.slice(0, sealed + 1), 3000);
  assert.deepEqual(again.slice(0, -1), all.slice(0, -1), 'a snapshot that grows keeps its earlier pieces');
  for (const p of all) for (let i = 1; i < p.length; i++) assert.ok(p[i].blockNumber >= p[i - 1].blockNumber);
  const split = await encodePiece(logs, addrs, sha256, 2000);
  assert.ok(split.length > 1 && split.every((p) => p.bytes.length <= 2000), 'a piece over the limit is split');
  assert.equal(split.reduce((s, p) => s + p.n, 0), logs.length);
});

test('the trees the logs build are the pool\'s; leaves out of place are refused', async () => {
  const logs = history(20);
  const t = treesFor(logs);
  assert.equal(t.note.count, 40);
  assert.equal(t.lock.count, 7);
  assert.equal(t.cdp.count, 1);
  const storage = storageFor(t);
  assert.ok(sameTrees(t, await poolTrees(async (slot) => storage[slot])));
  assert.ok(!sameTrees(treesFor(logs.slice(0, -3)), await poolTrees(async (slot) => storage[slot])), 'a history cut short is not the pool\'s');
  assert.throws(() => treesFor(logs.filter((l) => l.topics[0] === T.LeavesInserted).slice(1)), /note leaves at/);
});

// The pool's storage words for trees `t`.
function storageFor(t) {
  const out = {};
  for (const [k, [c, r]] of Object.entries(TREE_SLOTS)) { out['0x' + W(c)] = '0x' + W(t[k].count); out['0x' + W(r)] = t[k].root; }
  return out;
}

// A snapshot of `logs` up to `to`, served by gateways: { cid, files }.
async function snapshotOf(logs, to, inputs = null, cut = 3000) {
  const addresses = [cfg.pool, cfg.farm.manager];
  const pieces = [];
  for (const p of cutPieces(logs, cut)) pieces.push(...await encodePiece(p, addresses, sha256));
  const topics = [T.LeavesInserted, T.NullifiersSpent, T.LockLeavesInserted, T.Wrap, T.CdpPositionInserted, T.CrossOutRecorded, T.Bonded, T.Harvested];
  const inPieces = [];
  if (inputs) for (const g of cutInputs(inputs, 600)) inPieces.push(...await encodeInputs(g, sha256));
  const manifest = enc.encode(JSON.stringify({ v: 1, chainId: 1, pool: cfg.pool, addresses, topics, deployBlock: Number(cfg.deployBlock), to, pieces: pieces.map(({ cid, n, from, to: t }) => ({ cid, n, from, to: t })), trees: treesFor(logs), ...(inputs ? { txInputs: { pieces: inPieces.map(({ cid, n }) => ({ cid, n })), count: inputs.length, locks: inputs.length } } : {}) }));
  const files = new Map([...pieces, ...inPieces].map((p) => [p.cid, p.bytes]));
  const cid = rawCid(manifest, sha256);
  files.set(cid, manifest);
  return { cid, files };
}
const gatewayFetch = (files, { lie = new Set() } = {}) => async (url) => {
  const m = String(url).match(/\/(?:ipfs|snapshot\/block)\/(b[a-z2-7]+)/);
  if (!m || !files.has(m[1])) return new Response('no', { status: 404 });
  const host = new URL(url).host;
  const b = files.get(m[1]);
  return new Response(lie.has(host) ? Uint8Array.from(b, (x, i) => (i === 10 ? x ^ 1 : x)) : b, { status: 200 });
};

test('a snapshot loads from the gateways, a gateway\'s other bytes passed over; with every gateway lying it is refused', async () => {
  const logs = history(40);
  const { cid, files } = await snapshotOf(logs, 30_000_000);
  const expect = { chainId: 1, pool: cfg.pool, addresses: [cfg.pool, cfg.farm.manager], topics: [T.LeavesInserted, T.NullifiersSpent] };
  const first = new URL(SNAPSHOT.gateways[0]).host;
  const got = await loadSnapshot(cid, { fetchImpl: gatewayFetch(files, { lie: new Set([first]) }), sha256, expect });
  assert.equal(got.logs.length, logs.length);
  const all = new Set(PAGE_GATEWAYS.map((g) => new URL(g).host));
  await assert.rejects(() => loadSnapshot(cid, { fetchImpl: gatewayFetch(files, { lie: all }), sha256, expect }), /bytes that are not/);
  await assert.rejects(() => loadSnapshot(cid, { fetchImpl: gatewayFetch(files), sha256, expect: { ...expect, pool: '0x' + '11'.repeat(20) } }), /another pool/);
});

test('a burst of 5xx from every gateway is ridden out by a second pass; a gateway that served other bytes is not asked again', async () => {
  const logs = history(12);
  const { cid, files } = await snapshotOf(logs, 30_000_000);
  const expect = { chainId: 1, pool: cfg.pool, addresses: [cfg.pool, cfg.farm.manager], topics: [T.LeavesInserted, T.NullifiersSpent] };
  const good = gatewayFetch(files);
  const seen = new Map();
  const flaky = async (url, o) => { const k = String(url); seen.set(k, (seen.get(k) || 0) + 1); return seen.get(k) === 1 ? new Response('busy', { status: 500 }) : good(url, o); };
  const got = await loadSnapshot(cid, { fetchImpl: flaky, sha256, expect });
  assert.equal(got.logs.length, logs.length);
  const asked = new Map();
  const liar = gatewayFetch(files, { lie: new Set(SNAPSHOT.gateways.map((g) => new URL(g).host)) });
  const counting = async (url, o) => { const h = new URL(url).host; asked.set(h, (asked.get(h) || 0) + 1); return liar(url, o); };
  await assert.rejects(() => fetchBlock(cid, { fetchImpl: counting, sha256 }), /bytes that are not/);
  assert.deepEqual([...asked.values()], SNAPSHOT.gateways.map(() => 1));
});

// fetchBlock races the gateways: the first is asked at once, the next after `hedgeMs` or as soon as one has failed, the first answer whose bytes hash to the CID wins.
const GW_HOSTS = SNAPSHOT.gateways.map((g) => new URL(g).host), PAGE_HOSTS = PAGE_GATEWAYS.map((g) => new URL(g).host);
const raceWorld = async () => { const { cid, files } = await snapshotOf(history(5), 30_000_000); return { cid, good: gatewayFetch(files) }; };

test('a slow gateway is not waited for: the next is asked after the pause, its answer wins, and the slow request is cancelled', async () => {
  const { cid, good } = await raceWorld();
  const asked = []; let slow = null, slowCancelled = false;
  const fetchImpl = async (url, o) => {
    const h = new URL(url).host; asked.push(h);
    slow ||= h;                                   // whichever gateway is asked first is the slow one (the one tried first is the last that answered, and varies from test to test)
    if (h === slow) await new Promise((res, rej) => { const t = setTimeout(res, 5000); o.signal.addEventListener('abort', () => { clearTimeout(t); slowCancelled = true; rej(new Error('aborted')); }); });
    return good(url, o);
  };
  const t0 = Date.now();
  const got = await fetchBlock(cid, { fetchImpl, sha256, hedgeMs: 60 });
  assert.ok(got.length > 0);
  assert.ok(Date.now() - t0 < 1500, `not held up by the slow one (${Date.now() - t0} ms)`);
  assert.equal(asked.length, 2);
  assert.equal(asked[0], slow);
  assert.equal(slowCancelled, true, 'the slow request was cancelled when the other won');
  // the gateway that answered is asked first the next time, so the slow one is not tried first again
  const winner = asked[1]; asked.length = 0; slow = '(none)';
  await fetchBlock(cid, { fetchImpl, sha256, hedgeMs: 60 });
  assert.equal(asked[0], winner);
});

// A response whose body arrives in `n` chunks, `gap` ms apart (the link is slow but alive), or never (it stalls until the request is cancelled).
const trickle = (bytes, n, gap, signal, stall = false) => new Response(new ReadableStream({
  async start(c) {
    if (stall) { await new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted')))); return; }
    const step = Math.ceil(bytes.length / n);
    for (let i = 0; i < bytes.length; i += step) { await new Promise((r) => setTimeout(r, gap)); c.enqueue(bytes.slice(i, i + step)); }
    c.close();
  },
}), { status: 200 });

test('a slow body that keeps flowing is not hedged: that is the link, and a second download beside it only shares it', async () => {
  const { cid, good } = await raceWorld();
  const asked = [];
  const fetchImpl = async (url, o) => {
    asked.push(new URL(url).host);
    const r = await good(url, o);
    return asked.length > 1 ? r : trickle(new Uint8Array(await r.arrayBuffer()), 10, 40, o.signal);   // headers at once, then a chunk every 40 ms for 400 ms: slow, never quiet for the 100 ms pause
  };
  const got = await fetchBlock(cid, { fetchImpl, sha256, hedgeMs: 100 });
  assert.ok(got.length > 0);
  assert.equal(asked.length, 1, `the slow, flowing body was waited for, not duplicated (${asked.length} gateways asked)`);
});

test('a body that stalls IS hedged: nothing arrives for the pause, so the next gateway is asked and the stalled request is cancelled', async () => {
  const { cid, good } = await raceWorld();
  const asked = []; let cancelled = false;
  const fetchImpl = async (url, o) => {
    asked.push(new URL(url).host);
    if (asked.length > 1) return good(url, o);
    o.signal.addEventListener('abort', () => { cancelled = true; });
    return trickle(new Uint8Array(0), 1, 0, o.signal, true);   // headers at once, no bytes ever
  };
  const t0 = Date.now();
  const got = await fetchBlock(cid, { fetchImpl, sha256, hedgeMs: 100 });
  assert.ok(got.length > 0);
  assert.ok(Date.now() - t0 < 1500, `not held up by the stall (${Date.now() - t0} ms)`);
  assert.equal(asked.length, 2);
  assert.equal(cancelled, true);
});

test('a gateway that fails at once starts the next one at once, not after the pause', async () => {
  const { cid, good } = await raceWorld();
  const asked = [];
  const fetchImpl = async (url, o) => { const h = new URL(url).host; asked.push(h); return h === asked[0] ? new Response('busy', { status: 503 }) : good(url, o); };
  const t0 = Date.now();
  const got = await fetchBlock(cid, { fetchImpl, sha256, hedgeMs: 60000 });
  assert.ok(got.length > 0);
  assert.ok(Date.now() - t0 < 1000, `no wait for the pause (${Date.now() - t0} ms)`);
  assert.equal(asked.length, 2);
});

test('a gateway that answers within the pause is the only one asked', async () => {
  const { cid, good } = await raceWorld();
  const asked = [];
  const got = await fetchBlock(cid, { fetchImpl: async (url, o) => { asked.push(new URL(url).host); return good(url, o); }, sha256, hedgeMs: 2000 });
  assert.ok(got.length > 0);
  assert.equal(asked.length, 1);
});

test('the first answer whose bytes hash to the CID wins: fast gateways serving other bytes lose to an honest one, and none is asked twice', async () => {
  const { cid, good } = await raceWorld();
  const liars = [], asked = new Map();
  const fetchImpl = async (url, o) => {
    const h = new URL(url).host; asked.set(h, (asked.get(h) || 0) + 1);
    if (!liars.includes(h) && liars.length < 2) liars.push(h);     // the first two gateways asked serve other bytes at once
    return liars.includes(h) ? new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }) : good(url, o);
  };
  const got = await fetchBlock(cid, { fetchImpl, sha256, hedgeMs: 30 });
  assert.ok(got.length > 4, 'the honest gateway\'s bytes');
  for (const h of liars) assert.equal(asked.get(h), 1, `${h} asked once`);
});

test('a snapshot\'s pieces are spread over the first two gateways; one that refuses, or never answers, is soon left alone and costs the load little', async () => {
  const logs = history(200), { cid, files } = await snapshotOf(logs, 30_000_000, null, 8), good = gatewayFetch(files), pieces = files.size - 1;
  const expect = { chainId: 1, pool: cfg.pool, addresses: [cfg.pool], topics: [T.LeavesInserted] };
  assert.ok(pieces >= 40, `${pieces} pieces`);
  const load = async (odd) => {
    const asked = new Map(), t0 = Date.now();
    const got = await loadSnapshot(cid, { sha256, expect, fetchImpl: async (url, o) => {
      const h = new URL(url).host; if (!url.includes(cid)) asked.set(h, (asked.get(h) || 0) + 1);
      await new Promise((r) => setTimeout(r, 15));
      return (odd && h === PAGE_HOSTS[0] && !url.includes(cid) ? odd(o) : good(url, o));
    } });
    assert.equal(got.logs.length, logs.length);
    return { first: asked.get(PAGE_HOSTS[0]) || 0, second: asked.get(PAGE_HOSTS[1]) || 0, others: [...asked].filter(([h]) => !PAGE_HOSTS.slice(0, 2).includes(h)).length, ms: Date.now() - t0 };
  };
  const well = await load();
  assert.ok(well.first >= pieces * 0.3 && well.second >= pieces * 0.3 && well.first + well.second === pieces && !well.others, `both serve them, each once (${well.first} and ${well.second} of ${pieces})`);
  const refusing = await load(() => new Response('too many', { status: 429 }));
  assert.ok(refusing.first < pieces * 0.3, `one that refuses is asked for few (${refusing.first})`);
  const hanging = await load((o) => new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('aborted')))));
  assert.ok(hanging.first < pieces * 0.3 && hanging.ms < 5000, `one that never answers holds only what it was asked (${hanging.first}, ${hanging.ms} ms)`);
});

test('the record is read from the WNS text record', () => {
  const call = pointerCall(keccak_256);
  assert.equal(call.to, SNAPSHOT.wns);
  assert.equal(call.data.slice(0, 10), '0x' + hex(keccak_256(enc.encode('text(uint256,string)'))).slice(0, 8));
  const v = enc.encode(JSON.stringify({ v: 1, cid: 'bafkreifzjut3te2nhyekklss27nh3k72ysco7y32koao5eei66wof36n5e', to: 123 }));
  assert.deepEqual(readPointer('0x' + W(32) + W(v.length) + hex(v).padEnd(Math.ceil(v.length / 32) * 64, '0')), { cid: 'bafkreifzjut3te2nhyekklss27nh3k72ysco7y32koao5eei66wof36n5e', to: 123 });
  assert.equal(readPointer('0x' + W(32) + W(0)), null, 'no record yet');
});

// The page, its nodes and gateways stood in for. `chain`: every log on chain; `snap`: what the snapshot holds (up to snapTo); `storage`: the pool's words.
// A JSON-RPC batch is answered item by item (`batches` counts them); `swap(h)` → the transaction a lying node hands back in a batch in place of h.
function page({ chain, head, snap, snapTo, storage, lie = false, txs = null, swap = null, logStore = null, retryMs = null, slowMs = 0, auditMs = 0, hold = null, refuse = null }) {
  const asked = [], txAsked = [], batches = [];
  const record = snap ? (() => { const v = enc.encode(JSON.stringify({ v: 1, cid: snap.cid, to: snapTo })); return '0x' + W(32) + W(v.length) + hex(v).padEnd(Math.ceil(v.length / 32) * 64, '0'); })() : '0x' + W(32) + W(0);
  const node = (method, params) => {
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method === 'eth_call' && String(params[0].to).toLowerCase() === SNAPSHOT.wns.toLowerCase()) return record;
    if (method === 'eth_call') return '0x' + W(treesFor(chain).note.count);
    if (method === 'eth_getStorageAt') return storage['0x' + W(BigInt(params[1]))] ?? '0x' + W(0);   // (a slot as the lock scan names it, 0x54, or as a word)
    if (method === 'eth_getTransactionByHash') { txAsked.push(params[0]); const i = txs && txs(params[0]); return i ? { hash: params[0], input: i, to: cfg.pool } : null; }
    if (method === 'eth_getLogs') {
      const a = parseInt(params[0].fromBlock, 16), b = parseInt(params[0].toBlock, 16);
      asked.push([a, b]);
      return selectLogs(chain, params[0]).filter((l) => { const n = Number(BigInt(l.blockNumber)); return n >= a && n <= b; });
    }
    return null;
  };
  const files = snap ? snap.files : new Map();
  const fetchImpl = async (url, opts) => {
    if (/\/(ipfs|snapshot\/block)\//.test(url)) { if (hold) await hold(url); if (slowMs) await new Promise((r) => setTimeout(r, slowMs)); return gatewayFetch(files, { lie: lie ? new Set(PAGE_GATEWAYS.map((g) => new URL(g).host)) : new Set() })(url); }
    if (/\/pool\/snapshot$/.test(url)) return new Response('no', { status: 503 });
    const body = JSON.parse(opts.body);
    if (refuse && !Array.isArray(body) && refuse(body.method)) return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'not just now' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (Array.isArray(body)) {
      batches.push(body.length);
      const outs = body.map((b) => { const h = swap && b.method === 'eth_getTransactionByHash' ? swap(b.params[0]) : null; return { jsonrpc: '2.0', id: b.id, result: h ? node(b.method, [h]) : node(b.method, b.params) }; });
      return new Response(JSON.stringify(outs), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const { method, params } = body;
    const out = node(method, params);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: out }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const ux = makeConfidentialPoolUx({ secp, keccak256: keccak_256, sha256, network: 'mainnet', fetchImpl, logStore, snapshotOpts: { auditMs, ...(retryMs != null ? { retryMs } : {}) } });
  return { ux, asked, txAsked, batches };
}
const settle = () => new Promise((r) => setTimeout(r, 50));

test('a first read starts from a snapshot that holds: only the blocks after it are read, then its range again in the background', async () => {
  mem.clear();
  const chain = history(80);
  const head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500;
  const snapTo = Number(BigInt(chain[100].blockNumber));
  const snap = await snapshotOf(chain.filter((l) => Number(BigInt(l.blockNumber)) <= snapTo), snapTo);
  const { ux, asked } = page({ chain, head, snap, snapTo, storage: storageFor(treesFor(chain)) });
  const evs = await ux.fetchEvents();
  assert.equal(evs.filter((e) => e.type === 'LeavesInserted').length, 80);
  assert.ok(asked[0][0] === snapTo + 1, `the first log read starts after the snapshot (${asked[0][0]})`);
  await settle();
  assert.ok(asked.some(([a]) => a === Number(cfg.deployBlock)), 'its range was read again afterwards');
});

// A snapshot of four fifths of a history, and the page's reads while its pieces are on their way: `seen` is what had been asked for when the last piece was let go.
async function heldBack({ refuse = null, until }) {
  mem.clear();
  const chain = history(90), head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500, snapTo = Number(BigInt(chain[140].blockNumber));
  const snap = await snapshotOf(chain.filter((l) => Number(BigInt(l.blockNumber)) <= snapTo), snapTo);
  const words = storageFor(treesFor(chain)), slots = [], w = { pieces: true, refused: [] };
  const hold = async (url) => { if (url.includes(snap.cid)) return; for (let i = 0; i < 300 && !until(w); i++) await new Promise((r) => setTimeout(r, 20)); w.seen ??= { logs: [...w.asked], slots: slots.length }; w.pieces = false; };
  const p = page({ chain, head, snap, snapTo, hold, auditMs: 60e3, storage: new Proxy(words, { get: (t, k) => { slots.push(k); return t[k]; } }), refuse: refuse && ((method) => { const no = refuse(method, w); if (no) w.refused.push([method, Date.now()]); return no; }) });
  Object.assign(w, { asked: p.asked, slots, snapTo });
  const evs = await p.ux.fetchEvents();
  assert.deepEqual(evs.filter((e) => e.type === 'LeavesInserted').flatMap((e) => e.leaves), treesForLeaves(chain), 'every note, in order');
  return w;
}

test('the blocks after a snapshot, and the trees it is held to, are asked for while its pieces are on their way, and once', async () => {
  const w = await heldBack({ until: (w) => w.asked.length && w.slots.length });
  assert.deepEqual(w.seen.logs.map(([a]) => a), [w.snapTo + 1], 'the newest blocks were asked for before the pieces were in');
  assert.ok(w.seen.slots > 0, 'and the pool\'s trees');
  assert.deepEqual(w.asked.map(([a]) => a), [w.snapTo + 1], 'neither is read a second time');
});

test('what was asked for early and refused by every node is asked for again once the pieces are in, and nothing is read from launch', async () => {
  const quiet = (w) => w.refused.some(([m]) => m === 'eth_getLogs') && w.refused.some(([m]) => m === 'eth_getStorageAt') && Date.now() - w.refused[w.refused.length - 1][1] > 2500;
  const w = await heldBack({ refuse: (method, w) => w.pieces && (method === 'eth_getLogs' || method === 'eth_getStorageAt'), until: quiet });
  assert.equal(w.seen.logs.length, 0, 'no node gave the newest blocks while the pieces were on their way');
  assert.deepEqual(w.asked.map(([a]) => a), [w.snapTo + 1], 'then they were read, and only they');
});

test('a snapshot whose trees differ from the pool\'s is dropped, and the page reads from launch', async () => {
  mem.clear();
  const chain = history(30);
  const head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500;
  const snapTo = Number(BigInt(chain[40].blockNumber));
  const forged = chain.filter((l) => Number(BigInt(l.blockNumber)) <= snapTo).map((l, i) => (i === 2 ? leaves(Number(BigInt(l.blockNumber)), 0, Number(BigInt(l.topics[1])), [h32(1), h32(2)]) : l));
  assert.equal(forged[2].topics[0], T.LeavesInserted);
  const snap = await snapshotOf(forged, snapTo);
  const { ux, asked } = page({ chain, head, snap, snapTo, storage: storageFor(treesFor(chain)) });
  const evs = await ux.fetchEvents();
  assert.deepEqual(evs.filter((e) => e.type === 'LeavesInserted').flatMap((e) => e.leaves), treesForLeaves(chain));
  assert.ok(asked.some(([a]) => a === Number(cfg.deployBlock)), 'read from launch');
});
const treesForLeaves = (chain) => evmLog.decodeLogs(chain).filter((e) => e.type === 'LeavesInserted').flatMap((e) => e.leaves);

test('a snapshot whose nullifiers differ from the chain\'s holds the trees, and is replaced by what the nodes say once read again', async () => {
  mem.clear();
  const chain = history(30);
  const head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500;
  const snapTo = Number(BigInt(chain[40].blockNumber));
  const dropped = chain.filter((l) => Number(BigInt(l.blockNumber)) <= snapTo && l.topics[0] !== T.NullifiersSpent);
  const snap = await snapshotOf(dropped, snapTo);
  const { ux } = page({ chain, head, snap, snapTo, storage: storageFor(treesFor(chain)) });
  const before = (await ux.fetchEvents()).filter((e) => e.type === 'NullifiersSpent').length;
  await settle();
  const after = (await ux.fetchEvents()).filter((e) => e.type === 'NullifiersSpent').length;
  assert.ok(before < after, `the nodes' nullifiers replace the snapshot's (${before} -> ${after})`);
  assert.equal(after, chain.filter((l) => l.topics[0] === T.NullifiersSpent).length);
});

test('a snapshot that failed at once the first time is asked for again, and the first read starts from it', async () => {
  mem.clear();
  const chain = history(40);
  const head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500;
  const snapTo = Number(BigInt(chain[50].blockNumber));
  const snap = await snapshotOf(chain.filter((l) => Number(BigInt(l.blockNumber)) <= snapTo), snapTo);
  const held = new Map(snap.files); snap.files.clear();            // the gateways answer 404 for every block at first
  setTimeout(() => { for (const [k, v] of held) snap.files.set(k, v); }, 30);   // and have them a moment later
  const { ux, asked } = page({ chain, head, snap, snapTo, storage: storageFor(treesFor(chain)), retryMs: 80 });
  const evs = await ux.fetchEvents();
  assert.equal(evs.filter((e) => e.type === 'LeavesInserted').length, 40);
  assert.equal(asked[0][0], snapTo + 1, `the first log read starts after the snapshot, not at the launch (${asked[0][0]})`);
});

test('the deposits of an asset, asked for while the first pass is still on the snapshot, wait for the pass: nothing is walked from launch beside it', async () => {
  mem.clear();
  const chain = history(30);
  const head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500;
  const snapTo = Number(BigInt(chain[40].blockNumber));
  const snap = await snapshotOf(chain.filter((l) => Number(BigInt(l.blockNumber)) <= snapTo), snapTo);
  const { ux, asked } = page({ chain, head, snap, snapTo, storage: storageFor(treesFor(chain)), slowMs: 120, auditMs: 3000 });   // (the gateways are slow: the pass is still on the snapshot when the shield asks)
  const walletPriv = '0x' + '71'.repeat(32);
  const [, idx] = await Promise.all([ux.fetchEvents(), ux.nextWrapIndex({ walletPriv })]);
  assert.equal(idx, 0);
  assert.ok(asked.length >= 1 && asked.every(([a]) => a > Number(cfg.deployBlock)), `no read starts at the launch block, the snapshot's tail is all that is read (${JSON.stringify(asked.slice(0, 4))})`);
  assert.equal(asked[0][0], snapTo + 1);
});

test('no snapshot record at all is not asked again: the page goes straight to reading from launch', async () => {
  mem.clear();
  const chain = history(10);
  const head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500;
  const t0 = Date.now();
  const p = page({ chain, head, storage: storageFor(treesFor(chain)) });   // (the default pause between tries is 1.5 s)
  const evs = await p.ux.fetchEvents();
  assert.equal(evs.filter((e) => e.type === 'LeavesInserted').length, 10);
  assert.equal(p.asked[0][0], Number(cfg.deployBlock));
  assert.ok(Date.now() - t0 < 1200, `no pause for a record that is not there (${Date.now() - t0} ms)`);
});

test('with every gateway lying, or no record, the page reads from launch as before', async () => {
  mem.clear();
  const chain = history(10);
  const head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500;
  const snapTo = Number(BigInt(chain[10].blockNumber));
  const snap = await snapshotOf(chain.filter((l) => Number(BigInt(l.blockNumber)) <= snapTo), snapTo);
  for (const p of [page({ chain, head, snap, snapTo, storage: storageFor(treesFor(chain)), lie: true }), page({ chain, head, storage: storageFor(treesFor(chain)) })]) {
    const evs = await p.ux.fetchEvents();
    assert.equal(evs.filter((e) => e.type === 'LeavesInserted').length, 10);
    assert.ok(p.asked.some(([a]) => a === Number(cfg.deployBlock)), 'from launch, whatever it had asked for while it waited for the snapshot');
  }
});

// tacit-api's job (worker/src/pool-snapshot-job.js) over a chain stood in for, pinning into a map the gateways serve.
const { makePoolSnapshotJob, SNAPSHOT_JOB } = await import('../worker/src/pool-snapshot-job.js');
function jobWorld(chain, { refuseOver = Infinity, cfg: over = {}, checkpoint = null } = {}) {
  const kvm = new Map(), files = new Map(), pinned = [];
  let head = 0;
  const rpc = async (method, params) => {
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method === 'eth_getLogs') {
      const a = parseInt(params[0].fromBlock, 16), b = parseInt(params[0].toBlock, 16);
      if (b - a + 1 > refuseOver) throw new Error('range too wide');
      return selectLogs(chain, params[0]).filter((l) => { const n = Number(BigInt(l.blockNumber)); return n >= a && n <= b; });
    }
    throw new Error(method);
  };
  const topics = [T.LeavesInserted, T.NullifiersSpent, T.LockLeavesInserted, T.Wrap, T.CdpPositionInserted, T.CrossOutRecorded, T.Bonded, T.Harvested];
  const job = (now) => makePoolSnapshotJob({
    kv: { get: async (k) => kvm.get(k) ?? null, put: async (k, v) => { kvm.set(k, v); } }, rpcs: [rpc],
    pin: async (b) => { const c = rawCid(b, sha256); files.set(c, b); pinned.push(c); return c; },
    fetchImpl: gatewayFetch(files), sha256, keccak256: keccak_256, decodeLogs: evmLog.decodeLogs,
    pool: cfg.pool, manager: cfg.farm.manager, deployBlock: Number(cfg.deployBlock), topics, now, checkpoint, cfg: { ...SNAPSHOT_JOB, final: 0, span: 200, cutChars: 3000, ...over },
  });
  return { kvm, files, pinned, job, setHead: (h) => { head = h; }, topics };
}

test('the job pins a snapshot that loads with the pool\'s trees; a later run re-pins only its last piece and the manifest', async () => {
  const chain = history(400);
  const mid = Number(BigInt(chain[300].blockNumber)), end = Number(BigInt(chain[chain.length - 1].blockNumber));
  const w = jobWorld(chain);
  w.setHead(mid + 400);
  const t0 = Date.now();
  const a = await w.job(() => t0).run();
  assert.equal(a.status, 'published');
  const first = JSON.parse(w.kvm.get('snap:state')).pieces;
  assert.ok(first.length > 2, 'several pieces');
  const on = chain.filter((l) => Number(BigInt(l.blockNumber)) <= a.to);
  assert.ok(sameTrees(JSON.parse(w.kvm.get('snap:pub')).trees, treesFor(on)), 'the manifest names the trees of the logs it holds');
  assert.equal((await w.job(() => t0 + 60_000).run()).status, 'idle', 'nothing new within the hour');
  w.setHead(end + 400);
  w.pinned.length = 0;
  const b = await w.job(() => t0 + 2 * 3600_000).run();
  assert.equal(b.status, 'published');
  const second = JSON.parse(w.kvm.get('snap:state')).pieces;
  assert.deepEqual(second.slice(0, first.length - 1), first.slice(0, -1), 'earlier pieces kept');
  assert.ok(w.pinned.length < second.length, `only the changed pieces pinned (${w.pinned.length} of ${second.length})`);
  const got = await loadSnapshot(b.cid, { fetchImpl: gatewayFetch(w.files), sha256, expect: { chainId: 1, pool: cfg.pool, addresses: [cfg.pool], topics: w.topics } });
  assert.equal(got.logs.length, chain.length);
  assert.ok(sameTrees(treesFor(got.logs), treesFor(chain)));
});

test('the job narrows a range every node refuses, and a run cut short resumes where it stopped', async () => {
  const chain = history(200);
  const end = Number(BigInt(chain[chain.length - 1].blockNumber));
  const w = jobWorld(chain, { refuseOver: 60, cfg: { minSpan: 10, budgetMs: 400 } });
  w.setHead(end + 400);
  let t = Date.now();
  const clock = () => (t += 20);
  const first = await makeShort(w, clock).run();
  assert.equal(first.status, 'behind', 'out of time before the head');
  let r = first;
  for (let i = 0; i < 400 && r.status === 'behind'; i++) r = await makeShort(w, clock).run();
  assert.equal(r.status, 'published');
  const got = await loadSnapshot(r.cid, { fetchImpl: gatewayFetch(w.files), sha256, expect: { chainId: 1, pool: cfg.pool, addresses: [cfg.pool], topics: w.topics } });
  assert.equal(got.logs.length, chain.length);
});
const makeShort = (w, now) => {
  const j = w.job(now);
  return { run: () => j.run() };
};

test('the manifest carries the cross-chain checkpoint at its block; one that cannot be read is left out, the snapshot still made', async () => {
  const chain = history(40);
  const end = Number(BigInt(chain[chain.length - 1].blockNumber));
  const cp = (to) => ({ eth: { block: to, hash: h32(to) }, tacit: { height: 39, hash: h32(77) }, bitcoin: { relayTip: 974739, relayTipHash: h32(5), spentRoot: h32(6) } });
  const w = jobWorld(chain, { checkpoint: async (to) => cp(to) });
  w.setHead(end + 400);
  const r = await w.job(() => Date.now()).run();
  const m = JSON.parse(new TextDecoder().decode(w.files.get(r.cid)));
  assert.deepEqual(m.checkpoint, cp(r.to));
  assert.deepEqual(JSON.parse(w.kvm.get('snap:pub')).checkpoint, cp(r.to), 'and so does GET /pool/snapshot');
  const w2 = jobWorld(chain, { checkpoint: async () => { throw new Error('node down'); } });
  w2.setHead(end + 400);
  const r2 = await w2.job(() => Date.now()).run();
  assert.equal(r2.status, 'published');
  assert.equal(JSON.parse(new TextDecoder().decode(w2.files.get(r2.cid))).checkpoint, undefined);
});

// ── the calldata of the lock transactions, as a part of the snapshot ──────────────────────────────────────────────────────────────────────────────
const inputFor = (hash) => '0xdeadbeef' + hash.slice(2);                       // a stand-in for a transaction's input: even hex, tied to the hash
const lockTxs = (logs) => [...new Set(logs.filter((l) => l.topics[0] === T.LockLeavesInserted).map((l) => l.transactionHash))];
const rowsOf = (logs) => lockTxs(logs).map((h) => [h, inputFor(h)]);

test('inputs pack, cut and encode the same each time, a growing set changes only its last piece, and a row that is not a transaction is refused', async () => {
  const noise = (k, n) => { let s = ''; for (let i = 0; s.length < n * 2; i++) s += hex(sha256(enc.encode(`${k}:${i}`))); return '0x' + s.slice(0, n * 2); };
  const rows = Array.from({ length: 40 }, (_, k) => [h32(100 + k), noise(k, 900 + k)]);
  assert.deepEqual(unpackInputs(packInputs(rows)), rows);
  const a = cutInputs(rows, 20_000), b = cutInputs([...rows, [h32(999), noise(999, 900)]], 20_000);
  assert.ok(a.length > 2, 'several pieces');
  assert.deepEqual(b.slice(0, a.length - 1), a.slice(0, -1), 'earlier pieces unchanged by a new row');
  const enc1 = await encodeInputs(a[0], sha256), enc2 = await encodeInputs(a[0], sha256);
  assert.deepEqual(enc1.map((p) => p.cid), enc2.map((p) => p.cid), 'the same rows, the same CID');
  assert.equal(enc1[0].cid, rawCid(enc1[0].bytes, sha256));
  const split = await encodeInputs(a[0], sha256, 2500);
  assert.ok(split.length > 1 && split.every((p) => p.bytes.length <= 2500), 'a piece over the limit is split');
  assert.deepEqual((await Promise.all(split.map(async (p) => unpackInputs(await gunzip(p.bytes))))).flat(), a[0], 'and loses nothing');
  for (const bad of [{ v: 1, kind: 'logs', rows: [] }, { v: 2, kind: 'txin', rows: [] }, { v: 1, kind: 'txin', rows: [['0x12', '0xab']] }, { v: 1, kind: 'txin', rows: [[h32(1), '0xabc']] }, { v: 1, kind: 'txin', rows: [[h32(1), 'ab']] }, { v: 1, kind: 'txin', rows: 'x' }])
    assert.throws(() => unpackInputs(JSON.stringify(bad)), /not a piece|malformed/, JSON.stringify(bad).slice(0, 60));
});

test('a snapshot loads with its transaction inputs; one it cannot reach, or one that is not what it says, costs only those', async () => {
  const logs = history(60), rows = rowsOf(logs);
  const expect = { chainId: 1, pool: cfg.pool, addresses: [cfg.pool, cfg.farm.manager], topics: [T.LeavesInserted, T.NullifiersSpent] };
  const snap = await snapshotOf(logs, 30_000_000, rows);
  const got = await loadSnapshot(snap.cid, { fetchImpl: gatewayFetch(snap.files), sha256, expect });
  assert.equal(got.txInputs.size, rows.length); assert.equal(got.txInputs.get(rows[3][0]), rows[3][1]);
  assert.equal(got.logs.length, logs.length);
  // no field: null
  const plain = await snapshotOf(logs, 30_000_000);
  assert.equal((await loadSnapshot(plain.cid, { fetchImpl: gatewayFetch(plain.files), sha256, expect })).txInputs, null);
  // one input piece missing: the logs still load
  const man = JSON.parse(new TextDecoder().decode(snap.files.get(snap.cid)));
  const lost = new Map(snap.files); lost.delete(man.txInputs.pieces[1].cid);
  const g2 = await loadSnapshot(snap.cid, { fetchImpl: gatewayFetch(lost), sha256, expect });
  assert.equal(g2.logs.length, logs.length); assert.equal(g2.txInputs, null);
  // a piece of the wrong kind under a right CID (a log piece listed as inputs): ignored, logs load
  const wrong = JSON.parse(JSON.stringify(man)); wrong.txInputs.pieces = [{ cid: man.pieces[0].cid, n: 1 }];
  const wb = enc.encode(JSON.stringify(wrong)), wf = new Map(snap.files); wf.set(rawCid(wb, sha256), wb);
  const g3 = await loadSnapshot(rawCid(wb, sha256), { fetchImpl: gatewayFetch(wf), sha256, expect });
  assert.equal(g3.logs.length, logs.length); assert.equal(g3.txInputs, null);
  // a malformed section: ignored
  const mal = JSON.parse(JSON.stringify(man)); mal.txInputs = { pieces: 'x' };
  const mb = enc.encode(JSON.stringify(mal)), mf = new Map(snap.files); mf.set(rawCid(mb, sha256), mb);
  assert.equal((await loadSnapshot(rawCid(mb, sha256), { fetchImpl: gatewayFetch(mf), sha256, expect })).txInputs, null);
});

// the job over a stood-in chain that also knows transactions
function jobWorld2(chain, { cfg: over = {}, failHash = null, toFor = () => cfg.pool, receiptFor = () => null, inputOf = () => null } = {}) {
  const kvm = new Map(), files = new Map(), pinned = [], txCalls = [];
  let head = 0;
  const rpc = async (method, params) => {
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method === 'eth_getLogs') { const a = parseInt(params[0].fromBlock, 16), b = parseInt(params[0].toBlock, 16); return selectLogs(chain, params[0]).filter((l) => { const n = Number(BigInt(l.blockNumber)); return n >= a && n <= b; }); }
    if (method === 'eth_getTransactionByHash') { txCalls.push(params[0]); if (failHash && failHash(params[0])) throw new Error('node down'); return { input: inputOf(params[0]) || inputFor(params[0]), to: toFor(params[0]) }; }
    if (method === 'eth_getTransactionReceipt') return receiptFor(params[0]);
    throw new Error(method);
  };
  const topics = [T.LeavesInserted, T.NullifiersSpent, T.LockLeavesInserted, T.Wrap, T.CdpPositionInserted, T.CrossOutRecorded, T.Bonded, T.Harvested];
  const job = (now, o = {}) => makePoolSnapshotJob({
    kv: { get: async (k) => kvm.get(k) ?? null, put: async (k, v) => { kvm.set(k, v); } }, rpcs: [rpc],
    pin: async (b) => { const c = rawCid(b, sha256); files.set(c, b); pinned.push(c); return c; },
    fetchImpl: gatewayFetch(files), sha256, keccak256: keccak_256, decodeLogs: evmLog.decodeLogs,
    pool: cfg.pool, manager: cfg.farm.manager, deployBlock: Number(cfg.deployBlock), topics, now, lockTopic: o.lockTopic === undefined ? T.LockLeavesInserted : o.lockTopic,
    cfg: { ...SNAPSHOT_JOB, final: 0, span: 200, cutChars: 3000, ...over, ...(o.cfg || {}) },
  });
  return { kvm, files, pinned, txCalls, job, setHead: (h) => { head = h; } };
}
const expectFor = { chainId: 1, pool: cfg.pool, addresses: [cfg.pool, cfg.farm.manager], topics: [T.LeavesInserted, T.NullifiersSpent, T.LockLeavesInserted, T.Wrap, T.CdpPositionInserted, T.CrossOutRecorded, T.Bonded, T.Harvested] };

test('the job lists the calldata of the lock transactions it holds, adds the new ones each run, reads each from the nodes once, and pins only the pieces that changed', async () => {
  const chain = history(400);
  const mid = Number(BigInt(chain[300].blockNumber)), end = Number(BigInt(chain[chain.length - 1].blockNumber));
  const w = jobWorld2(chain, { cfg: { inputCutChars: 1500 } });
  w.setHead(mid + 400);
  const t0 = Date.now();
  const a = await w.job(() => t0).run();
  assert.equal(a.status, 'published');
  const got = await loadSnapshot(a.cid, { fetchImpl: gatewayFetch(w.files), sha256, expect: expectFor });
  const held = lockTxs(chain.filter((l) => Number(BigInt(l.blockNumber)) <= a.to));
  assert.deepEqual([...got.txInputs.keys()], held, 'every lock transaction, in the order first seen');
  for (const [h, i] of got.txInputs) assert.equal(i, inputFor(h));
  assert.equal(w.txCalls.length, held.length, 'each read once');
  const pinnedBefore = new Set(w.pinned);
  w.setHead(end + 400); w.txCalls.length = 0; w.pinned.length = 0;
  const b = await w.job(() => t0 + 2 * 3600_000).run();
  const got2 = await loadSnapshot(b.cid, { fetchImpl: gatewayFetch(w.files), sha256, expect: expectFor });
  const all = lockTxs(chain);
  assert.deepEqual([...got2.txInputs.keys()], all);
  assert.equal(w.txCalls.length, all.length - held.length, 'only the new ones read');
  const m1 = JSON.parse(new TextDecoder().decode(w.files.get(a.cid))).txInputs.pieces, m2 = JSON.parse(new TextDecoder().decode(w.files.get(b.cid))).txInputs.pieces;
  assert.ok(m1.length > 2, `several input pieces (${m1.length})`);
  assert.deepEqual(m2.slice(0, m1.length - 1), m1.slice(0, -1), 'earlier input pieces kept');
  const repinned = w.pinned.filter((c) => pinnedBefore.has(c));
  assert.equal(repinned.length, 0, 'nothing pinned twice');
});

test('a job started on a snapshot that predates the feature backfills the lock transactions from its sealed pieces, and a run cut short resumes where it stopped', async () => {
  const chain = history(300), end = Number(BigInt(chain[chain.length - 1].blockNumber));
  const w = jobWorld2(chain, { cfg: { budgetMs: 4_000, inputsConcurrency: 1 } });
  w.setHead(end + 400);
  const t0 = Date.now();
  await w.job(() => t0, { lockTopic: null, cfg: { budgetMs: 90_000 } }).run();     // the old job: no inputs
  assert.equal(JSON.parse(new TextDecoder().decode(w.files.get(JSON.parse(w.kvm.get('snap:pub')).cid))).txInputs, undefined);
  { let k = 0; const first = await w.job(() => t0 + 2 * 3600_000 + (k++) * 100, { cfg: { budgetMs: 1 } }).run(); void first; const st = JSON.parse(w.kvm.get('snap:txin')), sealed = JSON.parse(w.kvm.get('snap:state')).pieces.length - 1; assert.ok(st.scanned < sealed, `a run with no time left scans only part of the sealed pieces (${st.scanned} of ${sealed})`); }
  let clock = t0, runs = 0, last = null;
  const ticking = () => (clock += 100);
  do { clock = t0 + (++runs + 1) * 2 * 3600_000; const base = clock; let n = 0; last = await w.job(() => base + (n++) * 100).run(); }
  while ((JSON.parse(new TextDecoder().decode(w.files.get(last.cid))).txInputs?.count ?? 0) < lockTxs(chain).length && runs < 60);
  void ticking;
  const m = JSON.parse(new TextDecoder().decode(w.files.get(last.cid)));
  assert.ok(runs > 1, `the budget forced several runs (${runs})`);
  assert.equal(m.txInputs.count, lockTxs(chain).length); assert.equal(m.txInputs.locks, lockTxs(chain).length);
  assert.equal(new Set(w.txCalls).size, w.txCalls.length, 'no transaction read twice across runs');
  const got = await loadSnapshot(last.cid, { fetchImpl: gatewayFetch(w.files), sha256, expect: expectFor });
  assert.deepEqual([...got.txInputs.keys()], lockTxs(chain));
});

test('inputs the nodes cannot give are left out and read again next run; the snapshot is made regardless, and without lockTopic nothing changes', async () => {
  const chain = history(120), end = Number(BigInt(chain[chain.length - 1].blockNumber));
  let down = true;
  const lockSet = lockTxs(chain), bad = new Set(lockSet.slice(0, 5));
  const w = jobWorld2(chain, { failHash: (h) => down && bad.has(h) });
  w.setHead(end + 400);
  const t0 = Date.now();
  const a = await w.job(() => t0).run();
  assert.equal(a.status, 'published');
  const m = JSON.parse(new TextDecoder().decode(w.files.get(a.cid)));
  assert.equal(m.txInputs.count, lockSet.length - 5); assert.equal(m.txInputs.locks, lockSet.length, 'it says how many lock transactions there are');
  down = false;
  const b = await w.job(() => t0 + 2 * 3600_000).run();
  const m2 = JSON.parse(new TextDecoder().decode(w.files.get(b.cid)));
  assert.equal(m2.txInputs.count, lockSet.length, 'the five came with the next run');
  const off = jobWorld2(chain); off.setHead(end + 400);
  const c = await off.job(() => t0, { lockTopic: null }).run();
  assert.equal(JSON.parse(new TextDecoder().decode(off.files.get(c.cid))).txInputs, undefined);
  assert.equal(off.txCalls.length, 0);
});

test('the page takes the snapshot\'s transaction inputs after a few of them match a node, and then reads none of those from the nodes', async () => {
  mem.clear();
  const chain = history(120), head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500;
  const snapTo = Number(BigInt(chain[Math.floor(chain.length * 0.7)].blockNumber));
  const onSnap = chain.filter((l) => Number(BigInt(l.blockNumber)) <= snapTo);
  const snap = await snapshotOf(onSnap, snapTo, rowsOf(onSnap));
  const inSnap = new Set(lockTxs(onSnap)), tail = lockTxs(chain).filter((h) => !inSnap.has(h));
  const { ux, txAsked } = page({ chain, head, snap, snapTo, storage: storageFor(treesFor(chain)), txs: inputFor });
  await ux.fetchEvents();
  await ux.scanStealthLocks({ walletPriv: new Uint8Array(32).fill(7) }).catch(() => {});
  const fromSnap = txAsked.filter((h) => inSnap.has(h));
  assert.ok(fromSnap.length >= 1 && fromSnap.length <= 3, `only the spot check reads from the snapshot's set (${fromSnap.length} of ${inSnap.size})`);
  assert.ok(tail.every((h) => txAsked.includes(h)), 'what came after the snapshot is read from the nodes');
});

test('a snapshot whose inputs differ from what a node says, or that no node can check, is not trusted: every lock transaction is read from the nodes', async () => {
  mem.clear();
  const chain = history(80), head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500;
  const snapTo = Number(BigInt(chain[Math.floor(chain.length * 0.7)].blockNumber));
  const onSnap = chain.filter((l) => Number(BigInt(l.blockNumber)) <= snapTo);
  const snap = await snapshotOf(onSnap, snapTo, rowsOf(onSnap));
  const n = lockTxs(chain).length;
  for (const [name, txs] of [['a node that disagrees', (h) => '0xfeed' + h.slice(2)], ['no node that knows the transaction', () => null]]) {
    mem.clear();
    const p = page({ chain, head, snap, snapTo, storage: storageFor(treesFor(chain)), txs });
    await p.ux.fetchEvents();
    await p.ux.scanStealthLocks({ walletPriv: new Uint8Array(32).fill(7) }).catch(() => {});
    assert.equal(new Set(p.txAsked).size, n, `${name}: all ${n} lock transactions asked of the nodes (${new Set(p.txAsked).size})`);
  }
  mem.clear();
  const plain = await snapshotOf(onSnap, snapTo);
  const q = page({ chain, head, snap: plain, snapTo, storage: storageFor(treesFor(chain)), txs: inputFor });
  await q.ux.fetchEvents(); await q.ux.scanStealthLocks({ walletPriv: new Uint8Array(32).fill(7) }).catch(() => {});
  assert.equal(new Set(q.txAsked).size, n, 'a snapshot with no inputs: as before');
});

test('one draw that disagrees with a node stops the inputs of the snapshot being taken, even when the other draws agree', async () => {
  mem.clear();
  const chain = history(80), head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500;
  const snapTo = Number(BigInt(chain[Math.floor(chain.length * 0.7)].blockNumber));
  const onSnap = chain.filter((l) => Number(BigInt(l.blockNumber)) <= snapTo);
  const rows = rowsOf(onSnap);
  const snap = await snapshotOf(onSnap, snapTo, rows);
  const wrongFor = rows[2][0];                                  // the third draw lands on this one
  const was = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: (a) => { a[0] = 0; a[1] = 1; a[2] = 2; return a; } } });
  try {
    const p = page({ chain, head, snap, snapTo, storage: storageFor(treesFor(chain)), txs: (h) => (h === wrongFor ? '0xfeed' + h.slice(2) : inputFor(h)) });
    await p.ux.fetchEvents();
    await p.ux.scanStealthLocks({ walletPriv: new Uint8Array(32).fill(7) }).catch(() => {});
    assert.equal(new Set(p.txAsked).size, lockTxs(chain).length, 'two draws agreed and one did not: nothing taken, every lock transaction read from the nodes');
  } finally { if (was) Object.defineProperty(globalThis, 'crypto', was); }
});

test('the lock transactions are read in JSON-RPC batches; an answer that names another transaction is not taken, and that one is read on its own', async () => {
  mem.clear();
  const chain = history(150), head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500;
  const all = lockTxs(chain), liar = all[7], other = all[8];
  const p = page({ chain, head, snap: null, snapTo: 0, storage: storageFor(treesFor(chain)), txs: inputFor, swap: (h) => (h === liar ? other : null) });
  const got = await p.ux.readTxs(all);
  assert.ok(p.batches.length >= Math.ceil(all.length / 50) && p.batches.every((n) => n <= 50), `batches of the nodes' size (${p.batches.join(',')})`);
  for (const h of all) assert.equal(got.get(h).input, inputFor(h), `the input of ${h} is its own`);
  assert.equal(p.txAsked.filter((h) => h === liar).length, 1, 'the one a batch answered wrongly was asked again on its own');
  assert.ok(p.txAsked.filter((h) => h !== liar && h !== other).every((h, i, a) => a.indexOf(h) === i), 'the others were asked once');
  const before = p.batches.length, asked = p.txAsked.length;
  const set = await p.ux.scanLockSet();
  assert.equal(set.lockLeaves.length, chain.filter((l) => l.topics[0] === T.LockLeavesInserted).length, 'the lock set checks out against the pool');
  assert.ok(p.txAsked.length - asked <= 4, `the lock set takes the transactions already read from memory, not the nodes (${p.txAsked.length - asked} asked, ${p.batches.length - before} batches)`);
});

test('a relayer batch\'s input is published only when every call of it ran', async () => {
  const chain = history(60), all = lockTxs(chain), [ran, skipped] = [all[1], all[2]];
  const RELAYER = '0x000000009C28617AC88B52Eae5EFaAcdD4aC34c3';
  // relaySettle with one call whose three parts are empty: calls at 160, the call at 224, its parts at 96, 128 and 160 from there
  const one = '0x' + 'fcccb833' + [160, 0, 0, 0, 0, 1, 32, 96, 128, 160, 0, 0, 0].map((v) => W(v)).join('');
  const receipt = (n, landed) => ({ status: '0x1', logs: [{ address: RELAYER, topics: ['0x' + Buffer.from(keccak_256(new TextEncoder().encode('Relayed(address,address,uint256,uint256)'))).toString('hex')], data: '0x' + W(n) + W(landed) }] });
  const w = jobWorld2(chain, { toFor: (h) => (h === ran || h === skipped ? RELAYER : cfg.pool), receiptFor: (h) => receipt(1, h === ran ? 1 : 0), inputOf: (h) => (h === ran || h === skipped ? one : null) });
  w.setHead(Number(BigInt(chain[chain.length - 1].blockNumber)) + 400);
  await w.job(() => Date.now()).run();
  const kept = JSON.parse(w.kvm.get('snap:txin'));
  assert.ok(kept.inputs[ran] === one && !kept.inputs[skipped] && kept.other[skipped], 'the batch whose call ran is published, the other is not');
});

test('the job publishes only the inputs of transactions sent straight to the pool, and asks for each once', async () => {
  const chain = history(150), all = lockTxs(chain), other = all[3];
  const w = jobWorld2(chain, { toFor: (h) => (h === other ? '0x' + '22'.repeat(20) : cfg.pool) });
  w.setHead(Number(BigInt(chain[chain.length - 1].blockNumber)) + 400);
  const t0 = Date.now();
  const first = await w.job(() => t0).run();
  const kept = JSON.parse(w.kvm.get('snap:txin'));
  assert.ok(first.status !== 'idle' && !kept.inputs[other] && Object.keys(kept.inputs).length === all.length - 1, `every one but the one sent elsewhere (${Object.keys(kept.inputs).length} of ${all.length})`);
  const asked = w.txCalls.length;
  w.setHead(Number(BigInt(chain[chain.length - 1].blockNumber)) + 900);
  await w.job(() => t0 + 600_000).run();
  assert.equal(w.txCalls.length, asked, 'none is asked again');
});

test('a returning page takes the lock transactions it read on an earlier visit from its store, not from the nodes; a kept copy that was damaged is read from the nodes again and replaced', async () => {
  mem.clear();
  const chain = history(150), head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500, all = lockTxs(chain);
  const kept = new Map();
  const store = () => ({ get: async (k) => (kept.has(k) ? structuredClone(kept.get(k)) : null), put: async (k, v) => { kept.set(k, structuredClone(v)); }, del: async (k) => { kept.delete(k); } });
  const first = page({ chain, head, snap: null, snapTo: 0, storage: storageFor(treesFor(chain)), txs: inputFor, logStore: store() });
  const set1 = await first.ux.scanLockSet();
  await settle();
  assert.ok(new Set(first.txAsked).size >= all.length, `the first visit read every lock transaction (${new Set(first.txAsked).size} of ${all.length})`);
  const key = [...kept.keys()].find((k) => k.startsWith('lockinputs|'));
  assert.ok(key && kept.get(key).items.length >= all.length, 'and kept them');
  mem.clear();
  const again = page({ chain, head, snap: null, snapTo: 0, storage: storageFor(treesFor(chain)), txs: inputFor, logStore: store() });
  const set2 = await again.ux.scanLockSet();
  assert.deepEqual(set2.lockLeaves, set1.lockLeaves, 'the same lock set');
  assert.equal(again.txAsked.length, 0, `a returning page asks the nodes for none of them (${again.txAsked.length})`);
  // a kept copy with one input changed (damaged in storage): its digest does not match, so it is not used, the nodes are asked for all of them, and the copy is replaced
  const bad = structuredClone(kept.get(key));
  const at = bad.items.findIndex(([h]) => all.includes(h));
  bad.items[at][1] = '0x' + '00'.repeat(40);
  kept.set(key, bad);
  mem.clear();
  const third = page({ chain, head, snap: null, snapTo: 0, storage: storageFor(treesFor(chain)), txs: inputFor, logStore: store() });
  const set3 = await third.ux.scanLockSet();
  await settle();
  assert.deepEqual(set3.lockLeaves, set1.lockLeaves, 'the right lock set, from the nodes');
  assert.ok(new Set(third.txAsked).size >= all.length, `every lock transaction was read again (${new Set(third.txAsked).size} of ${all.length})`);
  assert.ok(kept.has(key) && !kept.get(key).items.some(([h, i]) => i === '0x' + '00'.repeat(40)), 'and what is kept now is the nodes\' answer');
});

test('the own-lock finder reads the pool module\'s lock set: a snapshot\'s inputs are taken after the spot check, only the later ones reach the nodes, and they come in batches', async () => {
  const { makeOwnLockFinder } = await import('../dapp/fastbridge-evm.js');
  const hmacSha256 = (k, m) => hmac(nobleSha256, k, m);
  mem.clear();
  const chain = history(120), head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500;
  const snapTo = Number(BigInt(chain[Math.floor(chain.length * 0.7)].blockNumber));
  const onSnap = chain.filter((l) => Number(BigInt(l.blockNumber)) <= snapTo);
  const snap = await snapshotOf(onSnap, snapTo, rowsOf(onSnap));
  const inSnap = new Set(lockTxs(onSnap)), tail = lockTxs(chain).filter((h) => !inSnap.has(h));
  const p = page({ chain, head, snap, snapTo, storage: storageFor(treesFor(chain)), txs: inputFor });
  assert.deepEqual(await makeOwnLockFinder({ ux: p.ux, hmacSha256, walletPriv: new Uint8Array(32).fill(7) })(), [], 'no lock of this key');
  const fromSnap = p.txAsked.filter((h) => inSnap.has(h));
  assert.ok(fromSnap.length >= 1 && fromSnap.length <= 3, `only the spot check reads the snapshot's set (${fromSnap.length} of ${inSnap.size})`);
  assert.ok(tail.every((h) => p.txAsked.includes(h)) && p.batches.length >= 1, 'the later ones are read from the nodes, in a batch');
  // a pool module without the shared lock set: the finder reads every lock transaction itself, still in batches
  mem.clear();
  const q = page({ chain, head, snap: null, snapTo: 0, storage: storageFor(treesFor(chain)), txs: inputFor });
  const bare = { ...q.ux, scanLockSet: undefined };
  assert.deepEqual(await makeOwnLockFinder({ ux: bare, hmacSha256, walletPriv: new Uint8Array(32).fill(7) })(), []);
  assert.equal(new Set(q.txAsked).size, lockTxs(chain).length);
  assert.ok(q.batches.length >= 1, 'in batches');
});

// ── a balance's first read: the memos are tried while the history is on its way ──
// A pool of strangers' notes with three of the key's own among them, in pieces of about 80 leaves (enough for the memo workers to be asked), and a stand-in for the browser's workers that
// runs the real probe and keeps what it was asked, in order.
const memoLib = makeConfidentialMemo({ secp, sha256, keccak256: keccak_256 }), notePool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 }), memoProbe = makeMemoProbe({ secp, sha256, keccak256: keccak_256 });
const scalar = (n) => BigInt('0x' + hex(sha256(enc.encode(`read-ahead ${n}`)))) >> 4n;
const pubOf = (p) => '0x' + hex(secp.getPublicKey(W(p), true));
function sealed(value, to, i) {
  const nk = h32(scalar(`nk${i}`)), note = { value, blinding: scalar(`b${i}`), secret: nk, asset: cfg.assets?.[0]?.assetId || h32(0xa5), owner: notePool.nkToOwner(nk) };
  const c = memoLib.commitXY(note.value, note.blinding);
  return { leaf: memoLib.leafHash(note.asset, c.cx, c.cy, note.owner), memo: memoLib.encodeMemo(memoLib.sealMemo(to, note, () => scalar(`e${i}`))) };
}
function memoLeaves(block, first, ns) {
  const len = (m) => (m.length - 2) / 2, pad = (m) => m.slice(2).padEnd(Math.ceil(len(m) / 32) * 64, '0');
  let at = 32 * ns.length; const heads = ns.map(({ memo }) => { const h = W(at); at += 32 + pad(memo).length / 2; return h; }).join('');
  return { address: cfg.pool, topics: [T.LeavesInserted, h32(first)], data: '0x' + W(64) + W(64 + 32 * (1 + ns.length)) + bytes32s(ns.map((n) => n.leaf)) + W(ns.length) + heads + ns.map(({ memo }) => W(len(memo)) + pad(memo)).join(''),
    blockNumber: '0x' + block.toString(16), logIndex: '0x0', transactionHash: h32(block * 1000) };
}
const ME = W(scalar('me')), OTHER = pubOf(scalar('other')), OWN = new Map([[7, 11n], [150, 12n], [318, 13n]]), LEAVES = 320;
const crowd = (() => { let made = null; return async () => (made ||= (async () => {
  const ns = Array.from({ length: LEAVES }, (_, i) => sealed(OWN.get(i) ?? BigInt(1000 + i), OWN.has(i) ? pubOf(scalar('me')) : OTHER, i)), chain = [];
  for (let i = 0; i < LEAVES; i += 10) chain.push(memoLeaves(Number(cfg.deployBlock) + 10 + i, i, ns.slice(i, i + 10)));
  const to = Number(BigInt(chain[chain.length - 1].blockNumber)), snap = await snapshotOf(chain, to, null, 80 * (memoLeaves(1, 0, ns.slice(0, 10)).data.length / 10));
  return { ns, chain, to, snap, last: [...snap.files.keys()].at(-2) };
})()); })();
// (the page keeps its memo workers for a few seconds, so a test may be answered by those of the one before it: they all go by what the last call here said)
const fakes = { asked: [], slowMs: 0, until: null };
function fakeWorkers(slowMs = 0, until = null) {
  const was = globalThis.Worker, asked = [];
  Object.assign(fakes, { asked, slowMs, until });
  globalThis.Worker = class {
    constructor(url, { name } = {}) { this.memo = name === 'confidential-memo'; }
    postMessage({ id, key, memos }) {
      if (!this.memo) { setTimeout(() => this.onerror?.(new Error('not in this test')), 0); return; }
      fakes.asked.push(...memos);
      const say = () => this.onmessage?.({ data: { id, said: Int8Array.from(memos, (m) => (memoProbe.maybeMine(key, m) ? 1 : 0)) } });
      if (fakes.until) fakes.until.then(say); else setTimeout(say, fakes.slowMs);
    }
    terminate() { }
  };
  return { asked, end: () => { if (was) globalThis.Worker = was; else delete globalThis.Worker; } };
}
const held = (r) => r.notes.map((n) => `${n.leafIndex}:${n.value}`).sort();
const wantHeld = [...OWN].map(([i, v]) => `${i}:${v}`).sort(), READ = { bridge: false, cbtc: false, spent: true };

// A scan goes on for a moment after its answer (it keeps what it tried): the next test starts once nothing more is written.
const newDevice = async () => { for (let was = null, same = 0; same < 12;) { const now = [...mem].map(([k, v]) => `${k} ${v}`).join('\n'); same = now === was ? same + 1 : 0; was = now; await new Promise((r) => setTimeout(r, 20)); } mem.clear(); };

test('a balance tries the memos of each piece while the rest of the history is on its way, each once, and finds the same notes as without', async () => {
  const { chain, to, snap, last } = await crowd();
  await newDevice();
  const plain = await page({ chain, head: to + 200, snap, snapTo: to, storage: storageFor(treesFor(chain)), auditMs: 60e3 }).ux.balance(ME, READ);
  assert.deepEqual(held(plain), wantHeld, 'with no workers: the scan alone');
  await newDevice();
  const w = fakeWorkers();
  try {
    let early = null;
    const hold = async (url) => { if (!url.includes(last)) return; for (let i = 0; i < 200 && w.asked.length < 200; i++) await new Promise((r) => setTimeout(r, 20)); early ??= w.asked.length; };   // (the first gateway asked for it: a second one is asked after a pause)
    const r = await page({ chain, head: to + 200, snap, snapTo: to, storage: storageFor(treesFor(chain)), auditMs: 60e3, hold }).ux.balance(ME, READ);
    assert.ok(early >= 200, `the last piece was still on its way when ${early} memos had been tried`);
    assert.deepEqual(held(r), wantHeld, 'the same notes');
    const times = new Map(); for (const m of w.asked) times.set(m, (times.get(m) || 0) + 1);
    assert.equal(times.size, LEAVES, 'every memo was tried');
    assert.equal([...times.values()].filter((n) => n > 1).length <= OWN.size, true, 'a stranger\'s memo is never tried again');
  } finally { w.end(); }
});

test('the quick pass over the newest notes does not wait for the rest to be tried', async () => {
  const { chain, to, snap } = await crowd();
  await newDevice();
  const w = fakeWorkers(150);
  try {
    const { ux } = page({ chain, head: to + 200, snap, snapTo: to, storage: storageFor(treesFor(chain)), auditMs: 60e3 });
    const first = await ux.balance(ME, { ...READ, recent: 30 }), then = w.asked.length;
    assert.equal(first.reading, true, 'the first answer says the rest is still to come');
    assert.ok(held(first).includes('318:13'), 'a note among the newest is in it');
    assert.ok(then < LEAVES, `it came when ${then} of ${LEAVES} memos had been tried`);
    assert.deepEqual(held(await ux.balance(ME, READ)), wantHeld, 'the full read has them all');
  } finally { w.end(); }
});

const soon = async (what, ms = 20000) => { for (const end = Date.now() + ms; !what() && Date.now() < end;) await new Promise((r) => setTimeout(r, 20)); return what(); };
test('after a quick pass the rest is scanned without being asked for, each memo once, and the full read finds it done; once the key is forgotten it is not', async () => {
  const { chain, to } = await crowd();
  for (const forgotten of [false, true]) {
    await newDevice();
    const w = fakeWorkers();
    try {
      const { ux } = page({ chain, head: to + 200, snap: null, snapTo: 0, storage: storageFor(treesFor(chain)), auditMs: 60e3 });
      assert.equal((await ux.balance(ME, { ...READ, recent: 70 })).reading, true);
      if (forgotten) { forgetKeys(); await new Promise((r) => setTimeout(r, 400)); assert.ok(w.asked.length < LEAVES, 'nothing more is tried for a key that was forgotten'); continue; }
      assert.ok(await soon(() => new Set(w.asked).size === LEAVES), `the rest was tried with nothing asking for it (${new Set(w.asked).size} of ${LEAVES})`);
      assert.deepEqual(held(await ux.balance(ME, READ)), wantHeld);
      const times = new Map(); for (const m of w.asked) times.set(m, (times.get(m) || 0) + 1);
      assert.ok([...times.values()].filter((n) => n > 1).length <= OWN.size, 'a stranger\'s memo is never tried again');
    } finally { w.end(); }
  }
});

test('two whole scans of one key at once: a stranger\'s memo is tried by one of them only, and both find the same', async () => {
  const { chain, to } = await crowd();
  await newDevice();
  const w = fakeWorkers(20);
  try {
    const { ux } = page({ chain, head: to + 200, snap: null, snapTo: 0, storage: storageFor(treesFor(chain)), auditMs: 60e3 });
    const [a, b] = await Promise.all([ux.balance(ME, READ), ux.balance(ME, { ...READ, positions: true })]);
    assert.deepEqual(held(a), wantHeld); assert.deepEqual(held(b), wantHeld);
    const times = new Map(); for (const m of w.asked) times.set(m, (times.get(m) || 0) + 1);
    assert.equal(times.size, LEAVES);
    assert.ok([...times.values()].filter((n) => n > 1).length <= OWN.size, 'only the key\'s own are opened by both');
  } finally { w.end(); }
});

test('the search for bridge mints does not wait for the memos, and a scan whose memos end last finds the same', async () => {
  const { ns } = await crowd(), at = Number(cfg.deployBlock) + 10, chain = [memoLeaves(at, 0, ns.slice(0, 160))];
  for (let i = 0; i < 5; i++) { const l = memoLeaves(at + 20 + i, 160 + i, [{ leaf: h32(81000 + i), memo: '0x' }]); chain.push(l, { ...spent(at + 20 + i, 1, [h32(82000 + i)]), transactionHash: l.transactionHash }); }
  const to = Number(BigInt(chain[chain.length - 1].blockNumber)), looked = () => [...mem.entries()].filter(([k]) => k.startsWith('tacit-bridge-tried-v2:')).flatMap(([, v]) => JSON.parse(v).leaves).length;
  await newDevice();
  let release; const w = fakeWorkers(0, new Promise((r) => { release = r; }));
  try {
    const { ux } = page({ chain, head: to + 200, snap: null, snapTo: 0, storage: storageFor(treesFor(chain)), auditMs: 60e3 }), run = ux.balance(ME, { cbtc: false, spent: true });
    assert.ok(await soon(() => looked() === 5, 60000), `the five were looked through while no memo had been answered (${looked()})`);
    release();
    const r = await run;
    assert.deepEqual(held(r), ['150:12', '7:11'].sort()); assert.equal(r.diag.bridge.attempted, true); assert.equal(r.diag.bridge.unsearchedLeaves, 0); assert.equal(r.diag.memoNotes, 2);
  } finally { release(); w.end(); }
});

test('two keys read at once: each gets its own notes, and nothing of one is taken for the other\'s', async () => {
  const { chain, to, snap } = await crowd();
  await newDevice();
  const w = fakeWorkers();
  try {
    const { ux } = page({ chain, head: to + 200, snap, snapTo: to, storage: storageFor(treesFor(chain)), auditMs: 60e3 });
    const [a, b] = await Promise.all([ux.balance(ME, READ), ux.balance(W(scalar('other')), READ)]);
    assert.deepEqual(held(a), wantHeld);
    assert.equal(b.notes.length, LEAVES - OWN.size);
  } finally { w.end(); }
});

test('a key this browser knows, whose bridge search was cut short: the first answer comes before the search, and the full read after it is whole', async () => {
  const { ns } = await crowd(), at = Number(cfg.deployBlock) + 10, chain = [];
  chain.push(memoLeaves(at, 0, ns.slice(0, 160)));
  // settles that spent something and left a leaf with no memo: what the bridge search has to look through
  const bare = (n) => { for (let i = 0; i < n; i++) { const b = at + 10 + chain.length, l = memoLeaves(b, 160 + (chain.length - 1) / 2, [{ leaf: h32(70000 + chain.length), memo: '0x' }]); chain.push(l, { ...spent(b, 1, [h32(90000 + chain.length)]), transactionHash: l.transactionHash }); } };
  const open = () => { const to = Number(BigInt(chain[chain.length - 1].blockNumber)); return page({ chain, head: to + 200, snap: null, snapTo: 0, storage: storageFor(treesFor(chain)), auditMs: 60e3 }).ux; };
  const mine = ['7:11', '150:12'].sort(), first = { btcHistory: () => new Promise((ok) => setTimeout(ok, waits, { anchors: [], lockOutputs: [] })), spent: true, recent: 150 };
  let waits = 0;
  await newDevice(); bare(3);
  await open().balance(ME, READ);                                      // an earlier visit: the notes are known, the bridge search not begun
  const few = await open().balance(ME, first);
  assert.equal(few.reading, false, 'a search of a few transactions is done at once');
  await newDevice(); bare(70);
  await open().balance(ME, READ);
  waits = 60e3;
  const ux = open(), quick = await Promise.race([ux.balance(ME, first), new Promise((ok) => setTimeout(ok, 30e3, { diag: { bridge: {} }, notes: [], reading: 'it waited for the key\'s Bitcoin history' }).unref())]);
  assert.equal(quick.reading, true, 'with 73 to look through, the answer says the rest is still to come');
  assert.equal(quick.diag.bridge.searchSkipped, true);
  assert.deepEqual(held(quick), mine, 'and has every note known so far, not only the newest');
  const whole = await ux.balance(ME, { cbtc: false, spent: true });
  assert.equal(whole.reading, false); assert.equal(whole.diag.bridge.unsearchedLeaves, 0); assert.deepEqual(held(whole), mine);
  const looked = [...mem.entries()].filter(([k]) => k.startsWith('tacit-bridge-tried-v2:')).flatMap(([, v]) => JSON.parse(v).leaves);
  assert.equal(new Set(looked).size, 73, 'every one of the 73 was looked through when the full read answered, by it or by the scan that goes on after a quick pass');
});

// ── the bridge mints, looked for while the history is on its way ──
// Settles that each spent something and left a leaf with no memo, in pieces among the strangers' notes: two of the leaves are mints of the key's own, and some are receipts a farm deposit names.
// The fakes answer for the workers that look for mints as well, with the same search the page runs.
const { walkNullifiers, valuePoints } = await import('../dapp/confidential-bridge-walk.js');
const { makeBridgeMintRecovery } = await import('../dapp/bridge-mint-recovery.js');
const { bppGens, G: BPP_G } = await import('../dapp/bulletproofs-plus.js');
const mintKeys = makeBridgeMintRecovery({ hmac: (...a) => hmac(...a), sha256: nobleSha256, curveOrder: secp.CURVE.n });
const TAC_NOTE = cfg.assets.find((a) => a.ticker === 'cTAC' && a.bitcoinLink).assetId, priv32 = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
function mintLeaf(nullifier, value) {
  const p = priv32(ME), blinding = mintKeys.deriveBridgeMintBlinding({ privkey: p, nullifier }), owner = notePool.nkToOwner(notePool.deriveNote(p, TAC_NOTE, 0).secret), c = notePool.commitXY(value, h32(blinding));
  return notePool.leaf(TAC_NOTE, c.cx, c.cy, owner);
}
const MINTS = new Map([[4, 500_000_000n], [33, 700n]]), RECEIPTS = new Set([10, 11, 20]), SETTLES = 48;
const bonded = (block, receipt) => ({ address: cfg.farm.manager, topics: [T.Bonded, receipt, h32(0)], data: '0x' + W(5) + W(9), blockNumber: '0x' + block.toString(16), logIndex: '0x2', transactionHash: h32(block * 1000) });
const minted = (() => { let made = null; return async () => (made ||= (async () => {
  const { ns } = await crowd(), chain = [];
  for (let k = 0, n = 0; k < SETTLES; k++) {
    const b = Number(cfg.deployBlock) + 10 + 5 * k, nu = h32(600_000 + k), own = MINTS.get(k), leaf = own ? mintLeaf(nu, own) : h32(700_000 + k);
    chain.push(memoLeaves(b, n, [...ns.slice(k * 6, k * 6 + 6), { leaf, memo: '0x' }]), { ...spent(b, 1, [nu]), transactionHash: h32(b * 1000) });
    if (RECEIPTS.has(k)) chain.push(bonded(b, leaf));
    n += 7;
  }
  // (four pieces of 12 settles, 72 notes with a memo in each)
  const to = Number(BigInt(chain[chain.length - 1].blockNumber)), chars = chain.reduce((n, l) => n + l.data.length + 64 * (l.topics.length + 1), 0), snap = await snapshotOf(chain, to, null, Math.floor(chars / 4.3));
  return { chain, to, snap, last: [...snap.files.keys()].at(-2), pieces: snap.files.size - 1, want: ['8:11', '175:12', ...[...MINTS].map(([k, v]) => `${k * 7 + 6}:${v}`)].sort() };
})()); })();
const seekers = { asked: [], fail: false, slowMs: 0 };
function allWorkers({ memoMs = 0, seekMs = 0, fail = false } = {}) {
  const w = fakeWorkers(memoMs), Memo = globalThis.Worker, points = new Map();
  Object.assign(seekers, { asked: [], fail, slowMs: seekMs });
  globalThis.Worker = class extends Memo {
    constructor(url, o = {}) { super(url, o); this.seeks = o.name === 'confidential-bridge'; }
    postMessage(m) {
      if (!this.seeks) return super.postMessage(m);
      if (seekers.fail) { setTimeout(() => this.onerror?.(new Error('a worker that does not start')), 0); return; }
      seekers.asked.push(...m.nulls.map((x) => x.n));
      (async () => {
        if (seekers.slowMs) await new Promise((r) => setTimeout(r, seekers.slowMs));
        const { p, owners, values, roundValues, maxExp, most } = m.setup;
        if (!points.has(m.setupKey)) points.set(m.setupKey, valuePoints({ H: bppGens().H, values: values.map(BigInt), roundValues, maxExp, most: most == null ? null : BigInt(most) }));
        const r = await walkNullifiers({ G: BPP_G, keccak256: keccak_256, deriveBlinding: (k, n) => mintKeys.deriveBridgeMintBlinding({ privkey: k, nullifier: n }), p, owners, pts: await points.get(m.setupKey), nulls: m.nulls.map((x) => ({ n: x.n, want: new Set(x.want) })) });
        this.onmessage?.({ data: { id: m.id, ...r } });
      })();
    }
  };
  return { ...w, seeks: seekers.asked };
}
const ALL = { cbtc: false, spent: true }, nuOf = (k) => h32(600_000 + k), searched = Array.from({ length: SETTLES }, (_, k) => k).filter((k) => !RECEIPTS.has(k)).map(nuOf);
// the last piece is on its way until the memos of the others have been tried
const lastWaits = (w, last, what = () => w.asked.length >= 216) => async (url) => { if (url.includes(last)) await until(what); };
const until = async (what, ms = 20000) => { for (const end = Date.now() + ms; !what() && Date.now() < end;) await new Promise((r) => setTimeout(r, 10)); return what(); };

test('the key\'s bridge mints are looked for while the rest of the history is on its way, each transaction once, a farm deposit\'s receipt never, and the first answer is then the whole', async () => {
  const { chain, to, snap, last, want, pieces } = await minted();
  assert.ok(pieces >= 4, `${pieces} pieces`);
  await newDevice();
  const plain = await page({ chain, head: to + 200, snap, snapTo: to, storage: storageFor(treesFor(chain)), auditMs: 60e3 }).ux.balance(ME, ALL);
  assert.deepEqual(held(plain), want, 'with no workers: the scan alone');
  assert.equal(plain.diag.bridge.unexplainedLeaves, SETTLES - RECEIPTS.size, 'a receipt is not looked for');
  await newDevice();
  const w = allWorkers();
  try {
    let early = null;
    const hold = lastWaits(w, last, () => { if (w.seeks.length < 24 || w.asked.length < 216) return false; early ??= w.seeks.length; return true; });
    const r = await page({ chain, head: to + 200, snap, snapTo: to, storage: storageFor(treesFor(chain)), auditMs: 60e3, hold }).ux.balance(ME, { ...ALL, recent: 20 });
    assert.ok(early >= 24, `the last piece was still on its way when ${early} had been looked through`);
    assert.deepEqual(held(r), want, 'the same notes');
    assert.equal(r.reading, false, 'with little left to try, the first answer is the whole');
    assert.equal(r.diag.bridge.found, MINTS.size); assert.equal(r.diag.bridge.unsearchedLeaves, 0);
    assert.deepEqual([...w.seeks].sort(), [...searched].sort(), 'each once, and no receipt\'s');
    const kept = [...mem.entries()].filter(([k]) => k.startsWith('tacit-bridge-tried-v2:')).flatMap(([, v]) => JSON.parse(v).leaves);
    assert.equal(new Set(kept).size, searched.length - MINTS.size, 'and it is kept that they were');
    const again = w.seeks.length;
    assert.deepEqual(held(await page({ chain, head: to + 200, snap, snapTo: to, storage: storageFor(treesFor(chain)), auditMs: 60e3 }).ux.balance(ME, ALL)), want);
    assert.ok(w.seeks.length - again <= MINTS.size, 'the next visit looks for none of them again');
  } finally { w.end(); }
});

test('workers that fail leave the search to the scan, and a slow search does not hold the first answer', async () => {
  const { chain, to, snap, last, want } = await minted();
  for (const o of [{ fail: true }, { seekMs: 6000 }]) {
    await newDevice();
    const w = allWorkers(o);
    try {
      const { ux } = page({ chain, head: to + 200, snap, snapTo: to, storage: storageFor(treesFor(chain)), auditMs: 60e3, hold: lastWaits(w, last) });
      const first = await ux.balance(ME, { ...ALL, recent: 20 });
      assert.ok(held(first).includes('8:11') && held(first).includes('175:12'), 'the notes with a memo are in the first answer');
      assert.equal(first.reading, !o.fail, 'and it says whether the rest is still to come');
      assert.deepEqual(held(first.reading ? await ux.balance(ME, ALL) : first), want, o.fail ? 'with workers that fail' : 'with slow ones');
      assert.ok(new Set(w.seeks).size === w.seeks.length, 'nothing is looked for twice');
    } finally { w.end(); }
  }
});

test('a key forgotten while its history lands: nothing of its search is kept', async () => {
  const { chain, to, snap, last, want } = await minted();
  await newDevice();
  const w = allWorkers();
  try {
    const { ux } = page({ chain, head: to + 200, snap, snapTo: to, storage: storageFor(treesFor(chain)), auditMs: 60e3, hold: lastWaits(w, last, () => w.seeks.length >= 24) });
    const run = ux.balance(ME, ALL).catch(() => null);
    await until(() => w.seeks.length >= 12);
    forgetKeys();
    await run; mem.clear();
    const before = w.seeks.length;
    assert.deepEqual(held(await page({ chain, head: to + 200, snap, snapTo: to, storage: storageFor(treesFor(chain)), auditMs: 60e3 }).ux.balance(ME, ALL)), want);
    assert.ok(w.seeks.length > before, 'the next read of it looks again');
  } finally { w.end(); }
});

test('a first answer does not wait for the key\'s Bitcoin history, which is asked for beside the pool\'s; with it in, the answer is the whole', async () => {
  const { chain, to, snap, last, want } = await minted();
  for (const late of [true, false]) {
    await newDevice();
    const w = allWorkers();
    try {
      let asked = 0, landed = 0;
      const held = lastWaits(w, last), hold = (url) => { landed++; return held(url); }, { ux } = page({ chain, head: to + 200, snap, snapTo: to, storage: storageFor(treesFor(chain)), auditMs: 60e3, hold });
      const btcHistory = () => { asked = asked || landed + 1; return late ? new Promise((ok) => setTimeout(ok, 60e3, { anchors: [], lockOutputs: [] }).unref()) : { anchors: [], lockOutputs: [] }; };
      const first = await Promise.race([ux.balance(ME, { spent: true, recent: 20, btcHistory }), new Promise((ok) => setTimeout(ok, 30e3, null).unref())]);
      assert.ok(first, 'it did not wait for it');
      assert.equal(asked, 1, 'asked for before a piece of the pool\'s history had been');
      assert.equal(first.reading, late); assert.equal(first.diag.cbtc.attempted, !late);
      assert.deepEqual(first.notes.map((n) => `${n.leafIndex}:${n.value}`).sort(), want);
    } finally { w.end(); }
  }
});

test('the snapshot\'s transaction inputs are asked for after its logs, and only the lock scan waits for them', async () => {
  mem.clear();
  const chain = history(120), head = Number(BigInt(chain[chain.length - 1].blockNumber)) + 500, snapTo = Number(BigInt(chain[chain.length - 1].blockNumber));
  const snap = await snapshotOf(chain, snapTo, rowsOf(chain)), man = JSON.parse(new TextDecoder().decode(snap.files.get(snap.cid)));
  const inputs = new Set(man.txInputs.pieces.map((p) => p.cid)), order = [];
  let release; const open = new Promise((r) => { release = r; });
  const hold = async (url) => { const cid = url.match(/(b[a-z2-7]{58})/)[1]; order.push(inputs.has(cid) ? 'input' : 'log'); if (inputs.has(cid)) await open; };
  const { ux, txAsked } = page({ chain, head, snap, snapTo, storage: storageFor(treesFor(chain)), txs: inputFor, hold });
  const evs = await Promise.race([ux.fetchEvents(), new Promise((ok) => setTimeout(ok, 15e3, null).unref())]);
  assert.ok(evs, 'the history did not wait for them');
  assert.ok(order.lastIndexOf('log') < order.indexOf('input') || !order.includes('input'), 'every piece of the logs was asked for first');
  const scan = ux.scanStealthLocks({ walletPriv: new Uint8Array(32).fill(7) }).catch(() => {});
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(txAsked.length <= 3, 'the lock scan reads none of them from the nodes meanwhile');
  release(); await scan;
  assert.ok(txAsked.length >= 1 && txAsked.length <= 3, `only the spot check did (${txAsked.length})`);
});
