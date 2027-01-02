// The pool module's Ethereum reads (confidential-pool-ux.js rpc and its event logs) over the public nodes of eth-nodes.js, with every node stood in
// for: a node that resets the connection is passed over, and rests for the next page of the visit; a revert is the contract's answer and ends the
// call at once; a node's own refusal of a send ("insufficient funds") reaches the caller in its words; the connected wallet is asked only once every
// public node has failed, and only for reads; nothing answering says so plainly; a node's widest range of logs is learned, and kept for the next page.
//   node tests/pool-eth-reads.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import { sha256 as nobleSha256 } from '../node_modules/@noble/hashes/sha2.js';
import { ETH_NODES, ETH_LOG_NODES, logSpan } from '../dapp/eth-nodes.js';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const { makeConfidentialPoolUx } = await import('../dapp/confidential-pool-ux.js');
const { setActiveNetwork } = await import('../dapp/confidential-deployments.js');
setActiveNetwork('mainnet');
const _cat = (a) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
secp.etc.hmacSha256Sync = (k, ...m) => hmac(nobleSha256, k, _cat(m));
const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());

// A world of nodes: each URL answers by `nodes[url](method, params)` -> result | { error } | 'reset'.
function world(nodes) {
  const asked = [];
  const fetchImpl = async (url, opts) => {
    const { method, params } = JSON.parse(opts.body);
    asked.push([url, method]);
    const f = nodes[url];
    const out = f ? await f(method, params) : 'reset';
    if (out === 'reset') throw new TypeError('Failed to fetch');
    const body = out && out.error ? { jsonrpc: '2.0', id: 1, error: out.error } : { jsonrpc: '2.0', id: 1, result: out };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { asked, ux: () => makeConfidentialPoolUx({ secp, keccak256: keccak_256, sha256, network: 'mainnet', fetchImpl, logStore: null }),
    uxWith: (extra) => makeConfidentialPoolUx({ secp, keccak256: keccak_256, sha256, network: 'mainnet', fetchImpl, logStore: null, ...extra }) };
}
const only = (host, f) => Object.fromEntries(ETH_NODES.map((u) => [u, u === host ? f : () => 'reset']));

test('a node that resets is passed over, and rests for the next page: it is asked last there', async () => {
  mem.clear();
  // a receipt lookup: not one of the cheap latest-state reads that go to a light node first (tests/light-first.test.mjs), so the list order is the plain one
  const RECEIPT = ['0x' + '11'.repeat(32)];
  const w = world({ ...only(ETH_NODES[1], () => '0x10') });
  assert.equal(await w.ux().rpc('eth_getTransactionReceipt', RECEIPT), '0x10');
  assert.equal(w.asked[0][0], ETH_NODES[0], 'the first node is asked first');
  const w2 = world({ ...only(ETH_NODES[1], () => '0x11') });
  assert.equal(await w2.ux().rpc('eth_getTransactionReceipt', RECEIPT), '0x11');
  assert.equal(w2.asked[0][0], ETH_NODES[1], 'a new page of the visit starts from the node that answered');
});

test('a read is asked of our own node first, and passed on when that node resets', async () => {
  mem.clear();
  const ours = ETH_NODES.find((u) => u.includes('tacit-node-gw'));
  assert.equal(ours, ETH_NODES[0], 'our node is the first of the list');
  const w = world({ ...only(ETH_NODES[1], () => '0x12') });
  assert.equal(await w.ux().rpc('eth_blockNumber', []), '0x12', 'our node resets, the next node answers');
  assert.equal(w.asked[0][0], ours, 'our node is asked first');
  assert.ok(w.asked.length >= 2 && w.asked[1][0] === ETH_NODES[1], 'and the read is passed to the next node, as with any node that resets');
});

test('a log node that says its allowance is spent for hours is not asked again by the next scans of the visit, and the rest is remembered', async () => {
  mem.clear();
  const head = 30_000_000, spent = { error: { code: -32005, message: 'Rate limit exceeded: 40,000 request units per day for origin tacit.finance; retry in 51528 s', data: { retryAfter: 51528 } } };
  let dead = null;
  const w = world(Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (method) => (method === 'eth_blockNumber' ? '0x' + head.toString(16) : method === 'eth_getLogs' ? ((dead ||= u) === u ? spent : []) : '0x0')])));
  const ux = w.ux();
  await ux.fetchEvents({ fromBlock: head - 3_000, toBlock: head });
  const afterFirst = w.asked.filter(([u, m]) => u === dead && m === 'eth_getLogs').length;
  assert.ok(dead && afterFirst >= 1, 'the first node asked said its allowance is spent');
  await ux.fetchEvents({ fromBlock: head - 9_000, toBlock: head - 3_001 });
  await ux.fetchEvents({ fromBlock: head - 15_000, toBlock: head - 9_001 });
  assert.equal(w.asked.filter(([u, m]) => u === dead && m === 'eth_getLogs').length, afterFirst, 'two more windows, and that node was not asked again');
  const stored = JSON.parse(mem.get('tacit-pool-rpc-logrest-v1:1') || '{}');
  assert.ok(Object.keys(stored).some((k) => k.startsWith('t!')), 'the rest it named is carried to the next page as a told rest: ' + Object.keys(stored).join());
});

test('a revert ends the call at once; a node\'s refusal of a send reaches the caller in its words', async () => {
  mem.clear();
  const w = world(Object.fromEntries(ETH_NODES.map((u) => [u, () => ({ error: { code: 3, message: 'execution reverted' } })])));
  await assert.rejects(() => w.ux().rpc('eth_call', [{ to: '0x' + '11'.repeat(20), data: '0x' }, 'latest']), /execution reverted/);
  assert.equal(w.asked.length, 1, 'one node asked: the contract answered');
  mem.clear();
  const w2 = world(Object.fromEntries(ETH_NODES.map((u) => [u, () => ({ error: { code: -32000, message: 'insufficient funds for gas * price + value' } })])));
  await assert.rejects(() => w2.ux().rpc('eth_sendRawTransaction', ['0x01']), (e) => /insufficient funds/.test(e.message) && e.kind === 'rpc');
});

test('the connected wallet is asked once every public node has failed, for reads only; with none, the page is told plainly', async () => {
  mem.clear();
  const w = world({});
  const ux = w.ux();
  const asked = [];
  ux.useWallet(() => ({ request: async ({ method }) => { asked.push(method); return '0x2a'; } }));
  assert.equal(await ux.rpc('eth_blockNumber', []), '0x2a');
  assert.deepEqual(asked, ['eth_blockNumber']);
  assert.ok(w.asked.length >= ETH_NODES.length, 'every public node was asked first');
  await assert.rejects(() => ux.rpc('eth_sendRawTransaction', ['0x01']), (e) => e.unreachable === true && /public nodes did not answer/.test(e.message));
  assert.deepEqual(asked, ['eth_blockNumber'], 'a send never goes through the wallet\'s node');
  ux.useWallet(() => ({ isWalletConnect: true, request: async () => '0x1' }));
  await assert.rejects(() => ux.rpc('eth_blockNumber', []), (e) => e.unreachable === true, 'nor a read through WalletConnect');
});

test('two readers in a page (the same module loaded twice) ask the nodes for a range of logs once', async () => {
  mem.clear();
  const head = 30_000_000;
  const w = world({ [ETH_NODES[0]]: () => 'reset', ...Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (method, params) => {
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method === 'eth_getLogs') return [];
    return '0x0';
  }])) });
  const a = w.ux(), b = w.ux();
  const ask = (ux) => ux.fetchEvents({ fromBlock: head - 120_000, toBlock: head });
  await Promise.all([ask(a), ask(b)]);
  const logCalls = w.asked.filter(([, m]) => m === 'eth_getLogs');
  const ranges = Math.ceil(120_001 / logSpan(ETH_LOG_NODES[0]));                         // our own node serves them, a chunk of its span at a time
  assert.ok(ranges > 1, 'the read takes several ranges');
  assert.equal(logCalls.length, ranges, 'a hundred and twenty thousand blocks, each range asked once though two readers wanted it');
  // asked again soon after: each reader re-reads only the last blocks, which are not final yet, and the two share that one read
  await Promise.all([ask(a), ask(b)]);
  assert.equal(w.asked.filter(([, m]) => m === 'eth_getLogs').length, ranges + 1, 'one more read, for both');
});

test('a deep read of logs goes to our own node first (in chunks of 15,000 blocks, kept from block 25,998,000), and the nodes a browser gets 429s from (mevblocker, BuidlGuidl: last resorts) are not asked while it serves', async () => {
  mem.clear();
  const head = 30_000_000;
  const w = world(Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (method) => (method === 'eth_blockNumber' ? '0x' + head.toString(16) : method === 'eth_getLogs' ? [] : '0x0')])));
  await w.ux().fetchEvents({ fromBlock: head - 30_000, toBlock: head });
  const first = w.asked.find(([, m]) => m === 'eth_getLogs')[0];
  assert.ok(first.includes('tacit-node-gw'), 'our node is the first asked for a 30,000-block range: ' + first);
  assert.ok(w.asked.filter(([u, m]) => m === 'eth_getLogs' && /mevblocker|buidlguidl|nodereal/.test(u)).length === 0, 'and neither the 429 nodes nor the shared key are asked at all while it served');
});

test('log nodes are tried wide first, the shared key among the wide ones last; the nodes of a few blocks follow, and the last resorts come after all of them', async () => {
  mem.clear();
  const head = 30_000_000, order = [];
  const w = world(Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (method) => {
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method === 'eth_getLogs') { order.push(u); return { error: { code: -32000, message: 'service temporarily unavailable' } }; }
    return '0x0';
  }])));
  await w.ux().fetchEvents({ fromBlock: head - 3_000, toBlock: head }).catch(() => {});
  const seen = [...new Set(order)];
  const at = (frag) => seen.findIndex((u) => u.includes(frag));
  assert.ok(at('rpc.mevblocker.io') >= 0 && at('nodereal') >= 0 && at('stakely') >= 0, 'every node was tried: ' + seen.join(' '));
  assert.equal(at('tacit-node-gw'), 0, 'our own node (wide, its own quota) first');
  assert.equal(at('1rpc.io'), -1, '1rpc.io left the lists on 2026-11-26 and is not asked');
  assert.ok(at('nodereal') < at('stakely'), 'the shared key (wide) before the node of 25 blocks');
  assert.ok(at('stakely') < at('rpc.mevblocker.io') && at('nodereal') < at('rpc.mevblocker.io'), 'mevblocker (429s from a browser) after every other node');
});

test('a node that is certain to refuse a range is not asked, and one whose quota is used up is not asked again during its rest', async () => {
  mem.clear();
  const head = 30_000_000, asked = {};
  const w = world(Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (method) => {
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method !== 'eth_getLogs') return '0x0';
    asked[u] = (asked[u] || 0) + 1;
    return u.includes('nodereal') ? { error: { code: -32005, message: 'You have reached the maximum API usage limit of public. If you need more, upgrade' } } : { error: { code: -32000, message: 'service temporarily unavailable' } };
  }])));
  const ux = w.ux();
  // a range far behind the head: publicnode keeps recent blocks only and says so with a 403, which is known
  await ux.fetchEvents({ fromBlock: head - 400_000, toBlock: head - 380_000 }).catch(() => {});
  assert.equal(asked['https://ethereum-rpc.publicnode.com'], undefined, 'publicnode was not asked for blocks it does not serve');
  const nodereal = Object.keys(asked).find((u) => u.includes('nodereal'));
  assert.equal(asked[nodereal], 1, 'nodereal was asked once, said its quota was used up, and was not asked again');
  await ux.fetchEvents({ fromBlock: head - 370_000, toBlock: head - 360_000 }).catch(() => {});
  assert.equal(asked[nodereal], 1, 'nor for the next range, while it rests');
});

test('the connected wallet serves a log read of the pool\'s own events when every public node has failed, and never one that names an address', async () => {
  mem.clear();
  const head = 30_000_000, bad = Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (method) => (method === 'eth_blockNumber' ? '0x' + head.toString(16) : 'reset')]));
  // the pool's events by kind: nothing in the filter says whose key is reading
  const w = world(bad), ux = w.ux(), seen = [];
  const publicReads = () => new Set(w.asked.filter(([, m]) => m === 'eth_getLogs').map(([u]) => u));
  ux.useWallet(() => ({ request: async ({ method, params }) => {
    seen.push({ method, filter: params[0], tried: publicReads() });
    return [];
  } }));
  const events = await ux.fetchEvents({ fromBlock: head - 8_000, toBlock: head });
  assert.ok(Array.isArray(events));
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0].tried, new Set(ETH_LOG_NODES), 'public nodes tried before the wallet');
  const hex = (n) => '0x' + n.toString(16);
  assert.deepEqual(seen.map(({ method, filter }) => [method, filter.fromBlock, filter.toBlock]), [
    ['eth_getLogs', hex(head - 8_000), hex(head - 3_001)],
    ['eth_getLogs', hex(head - 3_000), hex(head)],
  ]);
  // a filter on an address (an account derived from the Tacit key) is never sent to the wallet's provider, which would learn whose account it is:
  // cbtcBonds reads the engine's postings for the key's own accounts
  const nodes3 = { ...bad };
  const w2 = world(nodes3), ux2 = w2.ux(), seen2 = [];
  ux2.useWallet(() => ({ request: async ({ method, params }) => { seen2.push([method, JSON.stringify(params[0].topics || null)]); return method === 'eth_blockNumber' ? '0x' + head.toString(16) : []; } }));
  await assert.rejects(() => ux2.cbtcBonds('0x' + '07'.repeat(32), { btcHistory: { lockOutputs: [] } }), /./, 'with every public node down the read fails rather than going to the wallet');
  assert.deepEqual(seen2.filter(([m]) => m === 'eth_getLogs'), [], 'the wallet was never asked for logs that name an account');
  assert.ok(w2.asked.some(([, m]) => m === 'eth_getLogs'), 'the public nodes were tried');
});

// The wait before a second node is asked (LOG_HEDGE_MS), gone through in a few milliseconds.
function quickHedge(t) {
  const timer = globalThis.setTimeout, now = Date.now;
  let offset = 0;
  t.mock.method(Date, 'now', () => now() + offset);
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => (ms === 5000 ? timer(() => { offset += 5000; fn(...args); }, 5) : timer(fn, ms, ...args)));
}
const silent = () => new Promise(() => {});
const logHosts = (w) => w.asked.filter(([, m]) => m === 'eth_getLogs').map(([u]) => u);

test('a node that takes a log read and never answers is not waited for: the next one is asked, and the silent one rests', { timeout: 8000 }, async (t) => {
  mem.clear(); quickHedge(t);
  const head = '0x1c9c380', [ours, next] = [ETH_LOG_NODES[0], ETH_LOG_NODES.find((u) => u.includes('nodereal'))];
  const w = world(Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (method) => (method === 'eth_blockNumber' ? head : u === ours ? silent() : [])]))), ux = w.ux();
  ux.useWallet(() => ({ request: async () => { throw new Error('the wallet was asked while a node could still answer'); } }));
  assert.deepEqual(await ux.fetchEvents({ fromBlock: 29_999_000, toBlock: 30_000_000 }), []);
  assert.deepEqual(logHosts(w), [ours, next], 'our node first, then the next, and no more once one has answered');
  await ux.fetchEvents({ fromBlock: 29_998_000, toBlock: 30_000_000 });
  assert.deepEqual(logHosts(w).slice(2), [next], 'the silent node rests: the next read does not begin with it');
});

test('when every node is silent or failing but one, that one\'s answer is taken, however late', { timeout: 8000 }, async (t) => {
  mem.clear(); quickHedge(t);
  const ours = ETH_LOG_NODES[0], timer = setTimeout;
  const w = world(Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (method) => (method === 'eth_blockNumber' ? '0x1c9c380' : u === ours ? new Promise((r) => timer(r, 120, [])) : 'reset')]))), ux = w.ux();
  let asked = 0; ux.useWallet(() => ({ request: async () => { asked++; return []; } }));
  assert.deepEqual(await ux.fetchEvents({ fromBlock: 29_999_000, toBlock: 30_000_000 }), []);
  assert.equal(logHosts(w).filter((u) => u === ours).length, 1, 'our node was asked once and its answer used');
  assert.equal(asked, 0, 'the wallet is not asked while a node is still being waited for');
});

test('a log read that names the key\'s own account is with one node at a time, however slow that one is', { timeout: 8000 }, async (t) => {
  mem.clear(); quickHedge(t);
  let answer; const ours = ETH_LOG_NODES[0], slow = new Promise((r) => { answer = r; });
  const w = world(Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (method) => (method === 'eth_blockNumber' ? '0x18cbb00' : method === 'eth_getLogs' ? (u === ours ? slow : []) : 'reset')]))), ux = w.ux();
  const bonds = ux.cbtcBonds('0x' + '07'.repeat(32), { btcHistory: { lockOutputs: [] } }).catch(() => 'failed later');
  await new Promise((r) => setTimeout(r, 120));
  const first = logHosts(w);
  assert.equal(new Set(first).size, 1, `only one node has the account: ${[...new Set(first)].join(', ')}`);
  answer([]); await bonds;
});

function outage(up = () => false) {
  return world(Object.fromEntries(ETH_LOG_NODES.map(url => [url, method =>
    method === 'eth_blockNumber' ? '0x1c9c380' : up() ? [] : 'reset'])));
}

test('a silent wallet cannot pin a scan after public logs recover', { timeout: 5000 }, async t => {
  mem.clear();
  let online = false, calls = 0, late;
  const w = outage(() => online), ux = w.ux();
  const range = { fromBlock: 29_997_000, toBlock: 30_000_000 };
  // Shorten only the log deadline. Leave the provider's concurrency hold intact.
  const timer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => timer(fn, ms === 25_000 ? 5 : ms, ...args));
  ux.useWallet(() => ({ request: () => { calls++; return new Promise(resolve => { late = resolve; }); } }));
  try {
    await assert.rejects(ux.fetchEvents(range), /Failed to fetch|wallet log read timed out/i);
    assert.equal(calls, 1, 'do not pile retries onto a silent wallet');
    online = true;
    const before = w.asked.length;
    assert.deepEqual(await ux.fetchEvents(range), []);
    assert.ok(w.asked.slice(before).some(([, method]) => method === 'eth_getLogs'));
    assert.equal(calls, 1);
  } finally { late?.([]); }
});

test('queued scans skip a silent wallet temporarily and retry it after the pause', { timeout: 8000 }, async t => {
  mem.clear();
  const ux = outage().ux();
  const range = { fromBlock: 29_999_900, toBlock: 30_000_000 };
  const timer = globalThis.setTimeout, now = Date.now;
  let offset = 0, calls = 0, late;
  t.mock.method(Date, 'now', () => now() + offset);
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => timer(fn, ms === 25_000 ? 5 : ms, ...args));
  const wallet = { request: () => ++calls === 1 ? new Promise(resolve => { late = resolve; }) : Promise.resolve([]) };
  ux.useWallet(() => wallet);
  try {
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => ux.fetchEvents(range)));
    assert.equal(calls, 1, 'queued callers must not each wait on the wallet');
    for (const result of results) {
      assert.equal(result.status, 'rejected');
      assert.match(result.reason.message, /Failed to fetch|wallet log read timed out/i);
    }
    offset = 30_001;
    assert.deepEqual(await ux.fetchEvents(range), []);
    assert.equal(calls, 2);
  } finally { late?.([]); }
});

test('slow public passes cannot make already queued scans retry a silent wallet', { timeout: 8000 }, async t => {
  mem.clear();
  const timer = globalThis.setTimeout, now = Date.now;
  let elapsed = 0, calls = 0, late, recovered = false;
  t.mock.method(Date, 'now', () => now() + elapsed);
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => timer(fn, ms === 25_000 ? 5 : ms, ...args));
  const ux = outage(() => { elapsed += 4000; return false; }).ux();
  const range = { fromBlock: 29_999_900, toBlock: 30_000_000 };
  const wallet = { request: async () => {
    calls++;
    if (recovered) return [];
    if (calls > 1) throw Error('unexpected wallet retry');
    return new Promise(resolve => { late = resolve; });
  } };
  ux.useWallet(() => wallet);
  try {
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => ux.fetchEvents(range)));
    assert.ok(elapsed > 60_000, 'public retries outlasted the pause');
    assert.equal(calls, 1);
    assert.ok(results.every(r => r.status === 'rejected'));
    recovered = true;
    assert.deepEqual(await ux.fetchEvents(range), [], 'a fresh scan can retry after expiry');
    assert.equal(calls, 2);
  } finally { late?.([]); }
});

test('a timeout follows the silent provider across wallet changes', { timeout: 5000 }, async t => {
  mem.clear();
  const timer = globalThis.setTimeout, ux = outage().ux();
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => timer(fn, ms === 25_000 ? 5 : ms, ...args));
  let late, calls = 0, replacements = 0;
  const silent = { request: () => { calls++; return new Promise(resolve => { late = resolve; }); } };
  const working = { request: async () => { replacements++; return []; } };
  let current = silent;
  ux.useWallet(() => current);
  const scan = fromBlock => ux.fetchEvents({ fromBlock, toBlock: 30_000_000 });
  try {
    await assert.rejects(scan(29_999_900), /Failed to fetch|wallet log read timed out/i);
    current = working;
    assert.deepEqual(await scan(29_999_900), []);
    assert.equal(replacements, 1);
    ux.useWallet(() => silent);
    await assert.rejects(scan(29_999_901), /Failed to fetch/);
    assert.equal(calls, 1, 'switching back does not reset the silent provider');
  } finally { late?.([]); }
});

test('a wallet losing eligibility at dispatch preserves the public log error', async () => {
  mem.clear();
  const ux = outage().ux();
  let checks = 0, calls = 0;
  const wallet = { request: () => { calls++; return []; } };
  ux.useWallet(() => ++checks % 2 ? wallet : null);
  await assert.rejects(ux.fetchEvents({ fromBlock: 29_999_900, toBlock: 30_000_000 }), /Failed to fetch/);
  assert.equal(checks, 4, 'both passes recheck at dispatch');
  assert.equal(calls, 0);
});

test('concurrent fallback scans share the two wallet read slots', async () => {
  mem.clear();
  let active = 0, peak = 0;
  const wallet = { request: async () => {
    peak = Math.max(peak, ++active);
    await new Promise(setImmediate);
    active--;
    return [];
  } };
  const scans = Array.from({ length: 5 }, (_, i) => {
    const ux = outage().ux();
    ux.useWallet(() => wallet);
    return ux.fetchEvents({ fromBlock: 29_999_900 + i, toBlock: 30_000_000 });
  });
  const results = await Promise.allSettled(scans);
  assert.equal(peak, 2);
  assert.ok(results.some(r => r.status === 'fulfilled'));
  for (const r of results) if (r.status === 'rejected') assert.match(r.reason.message, /Failed to fetch/);
});

test('an eligible wallet can retry with a smaller range without gaps', async () => {
  mem.clear();
  const ux = outage().ux(), seen = [];
  ux.useWallet(() => ({ request: async ({ params: [f] }) => {
    seen.push([Number(f.fromBlock), Number(f.toBlock)]);
    if (seen.length === 1) throw Error('maximum block range: 1000');
    return [];
  } }));
  await ux.fetchEvents({ fromBlock: 29_998_000, toBlock: 30_000_000 });
  assert.deepEqual(seen, [
    [29_998_000, 30_000_000], [29_998_000, 29_998_999],
    [29_999_000, 29_999_999], [30_000_000, 30_000_000],
  ]);
});

test('a narrower wallet retry checks eligibility again', async () => {
  mem.clear();
  const ux = outage().ux(), seen = [];
  ux.useWallet(() => ({ isWalletConnect: seen.length > 0, request: async ({ params }) => {
    seen.push(params[0]);
    throw Error('maximum block range: 1000');
  } }));
  await assert.rejects(ux.fetchEvents({ fromBlock: 29_997_000, toBlock: 30_000_000 }));
  assert.equal(seen.length, 1);
  assert.equal(Number(seen[0].toBlock) - Number(seen[0].fromBlock) + 1, 3001);
});

test('a wallet that becomes WalletConnect after one log chunk is not asked for the next', async () => {
  mem.clear();
  const head = 30_000_000, calls = [];
  const ux = world(Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (m) => m === 'eth_blockNumber' ? '0x' + head.toString(16) : 'reset']))).ux();
  ux.useWallet(() => ({ isWalletConnect: calls.length > 0, request: async ({ method }) => { calls.push(method); return []; } }));
  await assert.rejects(() => ux.fetchEvents({ fromBlock: head - 5_000, toBlock: head }));
  assert.deepEqual(calls, ['eth_getLogs']);
});

test('a node\'s widest range of logs is learned from its refusal and kept for the next page', async () => {
  mem.clear();
  const head = 30_000_000;
  const WIDE = 'https://rpc.mevblocker.io';
  const logNode = (cap) => (method, params) => {
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method !== 'eth_getLogs') return '0x0';
    const span = parseInt(params[0].toBlock, 16) - parseInt(params[0].fromBlock, 16) + 1;
    return span > cap ? { error: { code: -32005, message: `exceed maximum block range: ${cap}` } } : [];
  };
  const nodes = { ...Object.fromEntries([...ETH_NODES, ...ETH_LOG_NODES].map((u) => [u, () => 'reset'])), [WIDE]: logNode(20000), [ETH_NODES[0]]: (m) => (m === 'eth_blockNumber' ? '0x' + head.toString(16) : 'reset') };
  const w = world(nodes);
  await w.ux().fetchEvents({ fromBlock: head - 99_999, toBlock: head });
  const kept = Object.entries(JSON.parse(mem.get('tacit-pool-rpc-span-v1:1') || '{}'));
  assert.deepEqual(kept, [[WIDE, 20000]], 'the range it serves is kept');
  const w2 = world(nodes);
  await w2.ux().fetchEvents({ fromBlock: head - 99_999, toBlock: head });
  const spans = w2.asked.filter(([u, m]) => u === WIDE && m === 'eth_getLogs');
  assert.equal(spans.length, 5, 'the next page asks in ranges it serves, with no refusal first');
});

// The Wrap scan of one asset (nextWrapIndex) reads the pool's whole history of that asset's deposits through the log nodes. The wide nodes fail in
// patches (mevblocker "service temporarily unavailable", the shared key's quota, BuidlGuidl's per-origin quota), and the nodes of 25 and 50 blocks
// cannot carry it: they answered last, and their word ("method not available") was what the card showed.
const DEPLOY = 25_998_736, TAC_KEY = '0x' + '11'.repeat(32);
const NARROW = (u) => u.includes('stakely') || u.includes('1rpc.io');
const range = (p) => [parseInt(p[0].fromBlock, 16), parseInt(p[0].toBlock, 16)];

test('a wrap scan that fails says what the wide nodes said, not what a node of a few blocks said last', async () => {
  mem.clear();
  const head = DEPLOY + 100_000;
  const w = world(Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (method) => (method === 'eth_blockNumber' ? '0x' + head.toString(16)
    : method === 'eth_getLogs' ? { error: { code: -32000, message: NARROW(u) ? 'method not available' : 'service temporarily unavailable' } } : '0x0')])));
  await assert.rejects(() => w.ux().nextWrapIndex({ walletPriv: TAC_KEY, ticker: 'TAC' }),
    (e) => /could not read this asset's wrap deposits \(service temporarily unavailable\).*pass an explicit index/.test(e.message), 'the wide nodes\' word, in the same shape');
});

test('a wrap scan that meets a bad patch of the nodes tries again by itself, and a later try picks up where the last stopped', async () => {
  mem.clear();
  const head = DEPLOY + 100_000, realNow = Date.now;
  let failing = 12, outage = false;
  const asks = [];
  const mk = () => world(Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (method, params) => {
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method !== 'eth_getLogs') return '0x0';
    const [from, to] = range(params);
    asks.push([u, from, to]);
    if (failing > 0) { failing--; return { error: { code: -32000, message: 'service temporarily unavailable' } }; }
    if (outage && to >= DEPLOY + 60_000) return { error: { code: -32000, message: NARROW(u) ? 'method not available' : 'service temporarily unavailable' } };
    return [];
  }])));
  try {
    assert.equal(await mk().ux().nextWrapIndex({ walletPriv: TAC_KEY, ticker: 'TAC' }), 0, 'the first requests failed and the scan still came back');
    // a scan that is read part-way, with the rest down: the first range is read, then the nodes fail
    mem.clear(); asks.length = 0; outage = true; failing = 0;
    const ux = mk().ux();
    await assert.rejects(() => ux.nextWrapIndex({ walletPriv: TAC_KEY, ticker: 'TAC' }), /could not read this asset's wrap deposits/);
    assert.ok(asks.some(([, from]) => from === DEPLOY), 'the first range was read');
    // the nodes come back a minute later: the ranges already read are not read again
    outage = false; asks.length = 0;
    Date.now = () => realNow() + 60_000;
    assert.equal(await ux.nextWrapIndex({ walletPriv: TAC_KEY, ticker: 'TAC' }), 0);
    assert.ok(asks.length > 0, 'the rest was read');
    assert.equal(asks.filter(([, from]) => from === DEPLOY).length, 0, 'the range already read was not read again');
  } finally { Date.now = realNow; }
});

// The wallet's own pass of the pool (fetchEvents: every event of the pool in one query, from its deploy block) already holds every Wrap log. A read of one
// asset's deposits for the next wrap index takes what that pass finished and asks the nodes only for the blocks after it.
const WRAP_T = '0x' + Buffer.from(keccak_256(new TextEncoder().encode('Wrap(bytes32,bytes32,uint256)'))).toString('hex');
const POOL_A = '0x000000000Ed1eabD231Be41d93b719056F7febFC'.toLowerCase();
const wrapLogAt = (built, asset, block) => ({ address: POOL_A, topics: [WRAP_T, built.depositId, asset], data: '0x' + BigInt(built.amount).toString(16).padStart(64, '0'), blockNumber: '0x' + block.toString(16), logIndex: '0x0', transactionHash: '0x' + 'ab'.repeat(32) });
function wrapWorld(head, logs, asks) {
  return world(Object.fromEntries(ETH_LOG_NODES.map((u) => [u, (method, params) => {
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method !== 'eth_getLogs') return '0x0';
    const [from, to] = range(params);
    asks.push([u, from, to]);
    const [t0, , asset] = params[0].topics;
    if (!(Array.isArray(t0) ? t0.includes(WRAP_T) : t0 === WRAP_T)) return [];
    return logs.filter((l) => { const b = parseInt(l.blockNumber, 16); return b >= from && b <= to && (!asset || l.topics[2] === asset); });
  }])));
}
function twoWraps(head) {
  const ux0 = world({}).ux(), asset = ux0.assetByTicker.TAC.assetId.toLowerCase();
  const first = ux0.buildWrap({ walletPriv: TAC_KEY, amountWei: (5n * 10n ** 18n).toString(), ticker: 'TAC', index: 0 });
  const second = ux0.buildWrap({ walletPriv: TAC_KEY, amountWei: (7n * 10n ** 18n).toString(), ticker: 'TAC', index: 1 });
  // index 0 long ago (inside what the wallet's pass finished), index 1 a few blocks ago (inside the last blocks, which it does not call final)
  return [wrapLogAt(first, asset, DEPLOY + 10), wrapLogAt(second, asset, head - 10)];
}

test('a wrap read after the wallet\'s own pass of the pool asks only for the blocks after it, and still finds every deposit', async () => {
  mem.clear();
  const head = DEPLOY + 200_000, asks = [];
  const ux = wrapWorld(head, twoWraps(head), asks).ux();
  await ux.fetchEvents({ include: ['wraps'] });
  assert.ok(asks.some(([, from]) => from === DEPLOY), 'the wallet\'s pass read the history');
  asks.length = 0;
  assert.equal(await ux.nextWrapIndex({ walletPriv: TAC_KEY, ticker: 'TAC' }), 2, 'index 0 (read by the pass) and index 1 (in the newest blocks) are both taken');
  assert.ok(asks.length >= 1 && asks.every(([, from]) => from > head - 500), 'only recent blocks were asked for: ' + JSON.stringify(asks.slice(0, 3)));
});

test('a wrap read with no pass of the pool behind it, or one that began later than the deploy block, reads the whole history of the asset', async () => {
  mem.clear();
  const head = DEPLOY + 200_000, asks = [];
  const logs = twoWraps(head);
  assert.equal(await wrapWorld(head, logs, asks).ux().nextWrapIndex({ walletPriv: TAC_KEY, ticker: 'TAC' }), 2);
  assert.ok(asks.some(([, from]) => from === DEPLOY), 'no pass: from the deploy block');
  mem.clear(); asks.length = 0; // the first call kept its index as a hint for the next one
  const ux = wrapWorld(head, logs, asks).ux();
  await ux.fetchEvents({ fromBlock: head - 1000, include: ['wraps'] });
  asks.length = 0;
  assert.equal(await ux.nextWrapIndex({ walletPriv: TAC_KEY, ticker: 'TAC' }), 2, 'a pass of the last 1,000 blocks does not stand for the history');
  assert.ok(asks.some(([, from]) => from === DEPLOY), 'so the history is read from the deploy block');
});

test('the newest blocks of the wallet\'s pass are asked for again: a deposit that a reorg took out of them does not count', async () => {
  mem.clear();
  const head = DEPLOY + 200_000, asks = [], logs = twoWraps(head);
  const ux = wrapWorld(head, logs, asks).ux();
  await ux.fetchEvents({ include: ['wraps'] });
  logs.pop(); // index 1's deposit was in the last blocks of the pass, and is gone from the chain now
  assert.equal(await ux.nextWrapIndex({ walletPriv: TAC_KEY, ticker: 'TAC' }), 1, 'index 1 is free again');
});

// A record kept in the browser is checked only at the end of the pass that starts from it. A wrap read that finds such a pass under way waits for it (since 2026-12-01: it used to walk the
// asset's whole history beside the pass, minutes of it), and never answers from the record before that.
function recordWorld() {
  const head = DEPLOY + 200_000, asks = [], logs = twoWraps(head), st = { failing: false };
  // the browser kept a pass up to head - 100 (index 0's deposit inside it); this page's pass is under way, asking the nodes for the blocks since
  const record = { v: 1, finalTo: head - 100, logs: [logs[0]] };
  const gate = new Promise((r) => { st.release = r; });
  const w = world(Object.fromEntries(ETH_LOG_NODES.map((u) => [u, async (method, params) => {
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method !== 'eth_getLogs') return '0x0';
    const [from, to] = range(params), [t0, , asset] = params[0].topics;
    asks.push([u, from, to, Array.isArray(t0) ? 'all' : 'asset']);
    if (Array.isArray(t0)) { await gate; if (st.failing) return { error: { code: -32000, message: 'service temporarily unavailable' } }; }
    return logs.filter((l) => { const b = parseInt(l.blockNumber, 16); return b >= from && b <= to && (!asset || l.topics[2] === asset); });
  }])));
  const ux = w.uxWith({ logStore: { get: async (key) => (key.includes('|[[') ? record : null), put: async () => {}, del: async () => {} } }); // the record is the pass of every event (its topics are one list)
  return { ux, head, asks, st, ofAsset: () => asks.filter((a) => a[3] === 'asset') };
}

test('a record kept in the browser counts only once its own pass has finished: a wrap read waits for the pass under way, then reads only the blocks after it', async () => {
  mem.clear();
  const { ux, head, asks, st, ofAsset } = recordWorld();
  const pass = ux.fetchEvents({ include: ['wraps'] });
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(asks.some((a) => a[3] === 'all'), 'the pass is under way');
  let idx = null;
  const read = ux.nextWrapIndex({ walletPriv: TAC_KEY, ticker: 'TAC' }).then((v) => { idx = v; });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(idx, null, 'no index is given out while the record is unchecked');
  assert.equal(ofAsset().length, 0, 'and the history is not walked beside the pass');
  st.release(); await pass; await read;
  assert.equal(idx, 2, 'index 0 (in the record) and index 1 (in the newest blocks) are both taken');
  assert.ok(ofAsset().length >= 1 && ofAsset().every(([, from]) => from > head - 500), 'only recent blocks were asked for: ' + JSON.stringify(ofAsset().slice(0, 3)));
});

test('a record kept in the browser whose pass fails is not counted: the asset\'s history is read from the nodes', async () => {
  mem.clear();
  const { ux, st, ofAsset } = recordWorld();
  const pass = assert.rejects(() => ux.fetchEvents({ include: ['wraps'] }), /service temporarily unavailable/);
  await new Promise((r) => setTimeout(r, 50));
  const read = ux.nextWrapIndex({ walletPriv: TAC_KEY, ticker: 'TAC' });
  st.failing = true; st.release(); await pass;
  assert.equal(await read, 2);
  assert.ok(ofAsset().some(([, from]) => from === DEPLOY), 'the asset\'s deposits were read from the deploy block: ' + JSON.stringify(ofAsset().slice(0, 2)));
});
