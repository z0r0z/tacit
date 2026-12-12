// The registry's account count (worker/src/pq-count.js), read from its events: unique accounts, per-chain counts, narrowing on a refused range, no count past the lag.
import assert from 'node:assert/strict';
import { CHAINS, T, REGISTRY, handlePqStats, refresh, summary } from '../worker/src/pq-count.js';

const addr = (n) => '0x' + n.toString(16).padStart(64, '0'); // as an indexed topic
const log = (t0, n, block) => ({ topics: [t0, addr(n)], blockNumber: '0x' + block.toString(16) });
const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, m }; };

// A fake network: one log list per chain id; the node answers by URL, refuses ranges wider than `cap`, and has a head.
function net({ logs, head, cap = Infinity }) {
  const calls = [];
  const fetchFn = async (url, init) => {
    const { method, params } = JSON.parse(init.body);
    const chain = CHAINS.find((c) => c.rpcs.includes(url));
    const reply = (result) => ({ json: async () => ({ result }) });
    if (method === 'eth_blockNumber') return reply('0x' + head[chain.id].toString(16));
    const f = params[0], lo = Number(BigInt(f.fromBlock)), hi = Number(BigInt(f.toBlock));
    calls.push([chain.id, lo, hi]);
    if (hi - lo + 1 > cap) return { json: async () => ({ error: { message: 'range too large' } }) };
    assert.equal(f.address, REGISTRY);
    return reply(logs[chain.id].filter((l) => Number(BigInt(l.blockNumber)) >= lo && Number(BigInt(l.blockNumber)) <= hi && f.topics[0].includes(l.topics[0])));
  };
  return { fetchFn, calls };
}
const heads = { 1: 26563370 + 5000, 8453: 66418646 + 30000, 42161: 530450388 + 200000, 10: 160438353 + 9000 };
const logsFor = () => ({
  1: [log(T.registered, 1, 26563400), log(T.registered, 2, 26564000), log(T.contested, 2, 26564100), log(T.rotated, 1, 26565000)],
  8453: [log(T.registered, 1, 66418700), log(T.registered, 3, 66440000)],
  42161: [log(T.registered, 1, 530460000)],
  10: [],
});
let n = 0; const ok = (m) => { n++; console.log('ok', m); };

{ // counts accounts once however many chains, registrations per chain, and the other events
  const env = { REGISTRY_KV: kv() }, { fetchFn } = net({ logs: logsFor(), head: heads });
  const st = await refresh(env, { fetchFn, now: () => 1e12, budgetMs: 5000 }), s = summary(st, 1e12);
  assert.equal(s.accounts, 3, 'accounts 1, 2 and 3');
  assert.equal(s.registrations, 5);
  assert.deepEqual(s.chains.map((c) => c.registered), [2, 2, 1, 0]);
  assert.equal(s.contested, 1); assert.equal(s.rotated, 1); assert.equal(s.behind, false);
  ok('accounts are counted once across chains, registrations per chain');
}
{ // a second read starts where the first stopped, and adds only what is new
  const env = { REGISTRY_KV: kv() }, L = logsFor(), a = net({ logs: L, head: heads });
  await refresh(env, { fetchFn: a.fetchFn, now: () => 1e12 });
  L[1].push(log(T.registered, 9, heads[1] - 5));
  const b = net({ logs: L, head: { ...heads, 1: heads[1] + 100 } });
  const st = await refresh(env, { fetchFn: b.fetchFn, now: () => 1e12 + 120e3 });
  assert.equal(summary(st, 0).accounts, 4);
  assert.ok(b.calls.every(([id, lo]) => lo > CHAINS.find((c) => c.id === id).from + (id === 1 ? 4000 : 0) || id !== 1), 'Ethereum is read forward, not again from its first block');
  assert.equal(b.calls.filter(([id]) => id === 1)[0][1], heads[1] - 12 + 1, 'from just after the last block read');
  ok('a later read starts after the last block read');
}
{ // a node that refuses a wide range is asked for a narrower one
  const env = { REGISTRY_KV: kv() }, { fetchFn, calls } = net({ logs: logsFor(), head: heads, cap: 3000 });
  const s = summary(await refresh(env, { fetchFn, now: () => 1e12, budgetMs: 8000 }), 1e12);
  assert.equal(s.registrations, 5); assert.equal(s.behind, false);
  assert.ok(calls.some(([, lo, hi]) => hi - lo + 1 <= 3000));
  ok('a refused range is narrowed');
}
{ // nothing inside the lag is counted: a log in the last blocks waits
  const L = logsFor(); L[1].push(log(T.registered, 7, heads[1] - 3));
  const env = { REGISTRY_KV: kv() }, { fetchFn } = net({ logs: L, head: heads });
  const s = summary(await refresh(env, { fetchFn, now: () => 1e12 }), 1e12);
  assert.equal(s.chains[0].registered, 2, 'the log three blocks from the head is not counted yet');
  ok('blocks near the head are left until they settle');
}
{ // a chain whose nodes all fail leaves the others counted and the answer marked behind
  const env = { REGISTRY_KV: kv() }, good = net({ logs: logsFor(), head: heads });
  const fetchFn = async (url, init) => { if (CHAINS[2].rpcs.includes(url)) throw new Error('down'); return good.fetchFn(url, init); };
  const j = await (await handlePqStats(env, {}, { fetchFn, now: () => 1e12 })).json();
  assert.equal(j.behind, true); assert.equal(j.chains[0].registered, 2);
  ok('one chain down: the rest are counted and the answer says it is behind');
}
console.log(`${n} checks passed`);
