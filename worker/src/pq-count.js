// How many accounts have a backup on the PQ recovery registry (ERC-8810, /pq/), counted from the registry's own events on the four chains it is on.
// The registry keeps no counter, but its first write for an account is final and emits one `Registered`, so the events are the count: an account is
// counted once however many chains it is on. Each chain is read forward from where the last read stopped (the registry's first block to start with), a
// few blocks behind the head so a reorg cannot take back a count, and the totals are kept in KV, so a read costs little and the first one catches up.
//
//   GET /pq/stats  ->  { accounts, registrations, contested, rotated, chains: [{ id, name, registered }], behind, updated }
//
// `accounts` is the number of different accounts; `registrations` the sum over the chains (one account on three chains is three). `behind` is true while
// a chain has not caught up to the head, and then the numbers are a floor (the page shows nothing rather than a low count).
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';

export const REGISTRY = '0x0000000000002128fD14004c9f5EA831e93f2022';
const topic = (sig) => '0x' + bytesToHex(keccak_256(new TextEncoder().encode(sig)));
export const T = {
  registered: topic('Registered(address,uint8,bytes32,bytes32,bool)'),
  contested: topic('Contested(address,uint8,bytes32,bool)'),
  rotated: topic('Rotated(address,uint32,uint8,bytes32,bytes32)'),
};
// Deployed blocks (the first block with the registry's code on each chain) and public nodes; PQ_RPC_<id> in the environment goes first.
export const CHAINS = [
  { id: 1, name: 'Ethereum', from: 26563370, lag: 12, rpcs: ['https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io', 'https://eth.merkle.io'] },
  { id: 8453, name: 'Base', from: 66418646, lag: 20, rpcs: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'] },
  { id: 42161, name: 'Arbitrum', from: 530450388, lag: 60, rpcs: ['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com'] },
  { id: 10, name: 'OP Mainnet', from: 160438353, lag: 20, rpcs: ['https://mainnet.optimism.io', 'https://optimism-rpc.publicnode.com'] },
];
const KEY = 'pq:count:v1', FRESH_MS = 60e3, BUDGET_MS = 8e3, MIN_SPAN = 500, MAX_SPAN = 100_000;
const hex = (n) => '0x' + Number(n).toString(16);

async function nodeCall(urls, method, params, fetchFn) {
  let last;
  for (const u of urls) {
    try {
      const r = await fetchFn(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10_000) });
      const j = await r.json();
      if (j.error) throw new Error(String(j.error.message || 'rpc error'));
      return j.result;
    } catch (e) { last = e; }
  }
  throw last || new Error('no node');
}

const fresh = () => ({ chains: Object.fromEntries(CHAINS.map((c) => [c.id, { to: c.from - 1, reg: 0, contested: 0, rotated: 0, head: 0, span: 20_000 }])), acc: {}, at: 0 });
const load = async (kv) => { try { const v = JSON.parse((await kv.get(KEY)) || 'null'); return v && v.chains && v.acc ? v : fresh(); } catch { return fresh(); } };

// Reads one chain forward until it reaches the head (less its lag) or the time is up. A node that refuses a wide range gets a narrower one.
export async function advanceChain(st, chain, call, { deadline }) {
  const c = st.chains[chain.id], bit = 1 << CHAINS.findIndex((x) => x.id === chain.id);
  const head = Number(BigInt(await call('eth_blockNumber', []))) - chain.lag;
  c.head = head;
  while (c.to < head && Date.now() < deadline) {
    const lo = c.to + 1, hi = Math.min(head, lo + c.span - 1);
    let logs;
    try { logs = await call('eth_getLogs', [{ address: REGISTRY, fromBlock: hex(lo), toBlock: hex(hi), topics: [[T.registered, T.contested, T.rotated]] }]); }
    catch (e) { if (c.span > MIN_SPAN) { c.span = Math.max(MIN_SPAN, c.span >> 1); continue; } throw e; }
    if (!Array.isArray(logs)) throw new Error('eth_getLogs answered without a list');
    for (const l of logs) {
      const t0 = l.topics && l.topics[0];
      if (t0 === T.registered) {
        const a = '0x' + String(l.topics[1]).slice(-40).toLowerCase();
        st.acc[a] = (st.acc[a] || 0) | bit; c.reg++;
      } else if (t0 === T.contested) c.contested++;
      else if (t0 === T.rotated) c.rotated++;
    }
    c.to = hi;
    if (c.span < MAX_SPAN) c.span = Math.min(MAX_SPAN, c.span * 2);
  }
}

export const summary = (st, now) => ({
  accounts: Object.keys(st.acc).length,
  registrations: CHAINS.reduce((n, c) => n + st.chains[c.id].reg, 0),
  contested: CHAINS.reduce((n, c) => n + st.chains[c.id].contested, 0),
  rotated: CHAINS.reduce((n, c) => n + st.chains[c.id].rotated, 0),
  chains: CHAINS.map((c) => ({ id: c.id, name: c.name, registered: st.chains[c.id].reg })),
  behind: CHAINS.some((c) => st.chains[c.id].to < st.chains[c.id].head || !st.chains[c.id].head),
  updated: Math.floor((st.at || now) / 1000),
});

let flying = null;
export function refresh(env, { now = Date.now, fetchFn = fetch, budgetMs = BUDGET_MS } = {}) {
  if (flying) return flying;
  flying = (async () => {
    const kv = env.REGISTRY_KV, st = await load(kv);
    if (now() - st.at < FRESH_MS && !summary(st, now()).behind) return st;
    const deadline = Date.now() + budgetMs;
    await Promise.all(CHAINS.map((chain) => {
      const urls = [env[`PQ_RPC_${chain.id}`], ...chain.rpcs].filter(Boolean);
      return advanceChain(st, chain, (m, p) => nodeCall(urls, m, p, fetchFn), { deadline }).catch((e) => console.warn(`[pq-count] ${chain.name}: ${(e && e.message) || e}`));
    }));
    st.at = now();
    await kv.put(KEY, JSON.stringify(st));
    return st;
  })().finally(() => { flying = null; });
  return flying;
}

export async function handlePqStats(env, cors, opts = {}) {
  const headers = { ...cors, 'Content-Type': 'application/json' };
  if (!env.REGISTRY_KV) return new Response(JSON.stringify({ error: 'no kv' }), { status: 500, headers });
  try {
    const st = await refresh(env, opts);
    return new Response(JSON.stringify(summary(st, (opts.now || Date.now)())), { status: 200, headers: { ...headers, 'Cache-Control': 'public, max-age=30' } });
  } catch (e) {
    return new Response(JSON.stringify({ error: 'not read yet' }), { status: 503, headers: { ...headers, 'Retry-After': '30' } });
  }
}
