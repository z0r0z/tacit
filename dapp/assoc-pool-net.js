// What the first-generation association-set pool's client reads and calls: the approval service's published lists
// (the same public list for everyone, nothing of the account sent), the pool's events (eth_getLogs through the page's
// own JSON-RPC reader, filtered by the depositor where it can be), and a withdrawal relayer (only when asked to quote or
// send one). Every answer is data the caller checks against the chain
// (assoc-pool.js: the lists must fold to the pool's roots; an event must reproduce its commitment), so nothing here is
// trusted for what it says, only for what it hands over.
//
// Deps injected: { fetchImpl, rpc } where rpc(method, params) is a JSON-RPC call to Ethereum.

import { ETH_POOL, NATIVE, SEL, TOPIC } from './assoc-pool.js';

export const ASP_URL = 'https://api.0xbow.io';
// A page can call this relayer (it answers any origin). The other relayer the pool's own app lists does not answer pages.
export const RELAYERS = ['https://fastrelay.xyz'];
export const MAX_RELAY_BPS = 1000;   // the entrypoint refuses a relay fee above 10% of the amount

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wordsOf = (data) => { const h = String(data).replace(/^0x/, ''); return Array.from({ length: h.length / 64 }, (_, i) => BigInt('0x' + h.slice(i * 64, (i + 1) * 64))); };
const pad32 = (a) => '0x' + String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const byPlace = (a, b) => a.block - b.block || a.logIndex - b.logIndex;

const hexN = (n) => '0x' + Number(n).toString(16);
// How a refused log range is answered: a smaller range the node names (or a quarter of it), a wait and another try (at most
// `busy` in a row) on a rate limit or a stall, else nothing.
function logFailure(e, step) {
  const each = (e?.all || [e]).map((x) => `${x?.message || x} ${JSON.stringify(x?.rpc?.data ?? x?.data ?? '')}`);
  const below = each.flatMap((t) => [...t.matchAll(/(\d[\d,]*)\s*(?:blocks?|range)\b/gi)].map((x) => Number(x[1].replace(/,/g, '')))).filter((n) => n > 0 && n < step);
  if (below.length) return { step: Math.max(...below) };
  if (each.some((t) => /rate.?limit|too many requests|\b429\b|over rate|capacity/i.test(t))) return { busy: 6 };
  if (each.some((t) => /timed? ?out|failed to fetch|load failed|networkerror/i.test(t))) return { busy: 2 };   // (a node that stalled: the page's reader starts at the next one)
  if (step > 1 && each.some((t) => /range|limit|too many|too large|exceed|response size|10000/i.test(t))) return { step: Math.max(1, Math.floor(step / 4)) };
  return null;
}

// The keeper's /rpc carries a log range of at most 5000 blocks; a wider one is sent by the page's reader to a public node
// directly, with the depositor in it.
export const LOG_STEP = 5000;
const SETTLED = 64;   // blocks behind the head after which a range read is kept and not read again
const LANES = 6;      // parts of a long range walked side by side

export function makeAssocNet({ fetchImpl = globalThis.fetch?.bind(globalThis), rpc, aspUrl = ASP_URL, relayers = RELAYERS, target = ETH_POOL, logStep = LOG_STEP }) {
  if (!fetchImpl) throw new Error('assoc-pool-net: fetch is required');
  const scope = String(target.scope);
  const past = target.accounts || { from: target.entryBlock, deposits: 0n, leaves: 0n };
  async function json(url, init, { tries = 3 } = {}) {
    for (let t = 0; ; t++) {
      const r = await fetchImpl(url, init);
      if ((r.status === 429 || r.status >= 500) && t < tries - 1) { await sleep(1500 * (t + 1)); continue; }
      if (!r.ok) throw new Error(`${new URL(url).host}: HTTP ${r.status}`);
      return r.json();
    }
  }

  // ──────────────────── the approval service ────────────────────

  const aspHeaders = { 'X-Pool-Scope': scope };
  const decimals = (xs, what) => {
    if (!Array.isArray(xs) || xs.some((x) => typeof x !== 'string' || !/^[0-9]+$/.test(x))) throw new Error(`the approval service sent a malformed ${what}`);
    return xs.map(BigInt);
  };
  // The approved labels and the pool's commitments, in tree order. Both are checked against the chain by the caller.
  async function leaves() {
    const d = await json(`${aspUrl}/${target.chainId}/public/mt-leaves`, { headers: aspHeaders });
    return { aspLeaves: decimals(d?.aspLeaves, 'approval list'), stateLeaves: decimals(d?.stateTreeLeaves, 'commitment list') };
  }
  // Review status per label, read from the public approval list: a label on it is approved, any other is still pending.
  // No label is sent; the list is the same for every caller.
  async function reviews(labels) {
    if (!labels.length) return new Map();
    const approved = new Set((await leaves()).aspLeaves);
    return new Map(labels.map((l) => [BigInt(l), approved.has(BigInt(l)) ? 'approved' : 'pending']));
  }

  // ──────────────────── the chain ────────────────────

  const callBig = async (to, data) => BigInt(await rpc('eth_call', [{ to, data }, 'latest']));
  async function head() {
    const [stateRoot, aspRoot, nonce, treeSize, block] = await Promise.all([
      callBig(target.pool, SEL.currentRoot), callBig(target.entrypoint, SEL.latestRoot), callBig(target.pool, SEL.nonce), callBig(target.pool, SEL.currentTreeSize), rpc('eth_blockNumber', []),
    ]);
    return { stateRoot, aspRoot, nonce, treeSize, block: Number(BigInt(block)) };
  }
  // The entrypoint's terms for ETH: its smallest deposit, the fee it keeps from one, and the most a relay may take. Read
  // for a few minutes at a time; the constants stand in when the read fails.
  let cfg = null;
  async function config() {
    if (cfg && Date.now() - cfg.at < 300e3) return cfg.v;
    let v = { minDeposit: 10n ** 16n, vettingBps: 50n, maxRelayBps: BigInt(MAX_RELAY_BPS) };
    try {
      const w = wordsOf(await rpc('eth_call', [{ to: target.entrypoint, data: SEL.assetConfig + pad32(target.asset).slice(2) }, 'latest']));
      if (w.length >= 4 && w[1] > 0n) v = { minDeposit: w[1], vettingBps: w[2], maxRelayBps: w[3] };
    } catch {}
    cfg = { v, at: Date.now() };
    return v;
  }
  // Whether the pool still accepts `root` as a state root: its current one, or one of the last 64 it kept.
  async function stateRootKnown(root) {
    if (root === (await callBig(target.pool, SEL.currentRoot))) return true;
    const slots = await Promise.all(Array.from({ length: 64 }, (_, i) => callBig(target.pool, SEL.roots + i.toString(16).padStart(64, '0')).catch(() => 0n)));
    return slots.includes(root);
  }

  // ──────────────────── events ────────────────────

  // eth_getLogs through the page's RPC reader, in block ranges that shrink when a node refuses one as too large, a long range
  // as LANES parts side by side: `topic0` is one event or a list of them, and a depositor (or any indexed address) as topic1
  // narrows it to one account's. A read to the head keeps what it found up to SETTLED blocks behind it, and the same read
  // later starts from there.
  const kept = new Map();
  async function logs({ topic0, topic1, from = past.from, to, address = target.pool }) {
    const toHead = to == null || to === 'latest';
    const end = toHead ? Number(BigInt(await rpc('eth_blockNumber', []))) : Number(to);
    const topics = topic1 ? [topic0, pad32(topic1)] : [topic0];
    const start = Number(from ?? past.from);
    const key = toHead ? `${address}|${topics.join(',')}|${start}`.toLowerCase() : null;
    const hit = key ? kept.get(key) : null;
    let failed = false;
    const walk = async (a, last) => {
      const mine = []; let step = logStep, busy = 0;
      while (a <= last && !failed) {
        const b = Math.min(last, a + step - 1);
        try {
          const got = await rpc('eth_getLogs', [{ address, topics, fromBlock: hexN(a), toBlock: hexN(b) }]);
          if (!Array.isArray(got)) throw new Error('the node did not answer the log query');
          for (const l of got) if (!l?.removed) mine.push(l);
          a = b + 1; busy = 0;
        } catch (e) {
          const f = logFailure(e, step);
          if (f?.step) { step = f.step; continue; }
          if (f?.busy && (busy += 1) <= f.busy) { await sleep(1500 * busy); continue; }
          failed = true; throw e;
        }
      }
      return mine;
    };
    const first = hit ? hit.through + 1 : start, part = Math.ceil(Math.max(1, (end - first + 1) / logStep / LANES)) * logStep, walks = [];
    for (let a = first; a <= end; a += part) walks.push(walk(a, Math.min(end, a + part - 1)));
    const out = (hit ? hit.logs : []).concat(...await Promise.all(walks));
    if (key) {
      const through = Math.max(hit ? hit.through : start - 1, end - SETTLED);
      kept.set(key, { through, logs: out.filter((l) => l?.blockNumber == null || Number(BigInt(l.blockNumber)) <= through) });
    }
    return out;
  }
  // A log of the wrong shape is read again from its transaction's receipt, and the result is one entry per log.
  const receiptOf = async (hash) => { const r = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null); return r?.logs ? r : null; };
  const SHAPE = new Map([[TOPIC.deposited, 4], [TOPIC.withdrawn, 3], [TOPIC.ragequit, 3]]);
  const wellFormed = (l) => Array.isArray(l?.topics) && l.topics.length === 2 && wordsOf(l.data || '').length === SHAPE.get(l.topics[0]);
  const logKey = (l) => `${l.transactionHash}:${BigInt(l.logIndex || 0)}`;
  async function sound(ls) {
    const out = new Map();
    for (const l of ls) {
      let g = wellFormed(l) ? l : null;
      if (!g) {
        const rc = await receiptOf(l.transactionHash);
        const cands = (rc?.logs || []).filter((x) => x.address.toLowerCase() === l.address.toLowerCase() && x.topics[0] === l.topics[0] && wellFormed(x));
        const same = cands.find((x) => BigInt(x.logIndex) === BigInt(l.logIndex || 0));
        g = same || (cands.length === 1 ? cands[0] : null);
        if (g) g = { ...g, blockNumber: g.blockNumber || l.blockNumber };
      }
      if (g && !out.has(logKey(g))) out.set(logKey(g), g);
    }
    return [...out.values()];
  }
  const place = (l) => ({ block: Number(BigInt(l.blockNumber)), logIndex: Number(BigInt(l.logIndex || 0)), tx: l.transactionHash });
  const asDeposit = (l) => { const w = wordsOf(l.data); return { depositor: '0x' + l.topics[1].slice(26), commitment: w[0], label: w[1], value: w[2], precommitment: w[3], ...place(l) }; };
  const asWithdrawal = (l) => { const w = wordsOf(l.data); return { processooor: '0x' + l.topics[1].slice(26), value: w[0], spentNullifier: w[1], newCommitment: w[2], ...place(l) }; };
  const asRagequit = (l) => { const w = wordsOf(l.data); return { ragequitter: '0x' + l.topics[1].slice(26), commitment: w[0], label: w[1], value: w[2], ...place(l) }; };
  const decode = async (ls, f) => (await sound(ls)).map(f).sort(byPlace);
  const deposits = async ({ depositor, from } = {}) => decode(await logs({ topic0: TOPIC.deposited, topic1: depositor, from }), asDeposit);
  const withdrawals = async ({ from } = {}) => decode(await logs({ topic0: TOPIC.withdrawn, from }), asWithdrawal);
  const ragequits = async ({ ragequitter, from } = {}) => decode(await logs({ topic0: TOPIC.ragequit, topic1: ragequitter, from }), asRagequit);

  // Everything of one account that made its deposits from `depositor`: its deposits, then the withdrawals since the first
  // of them (a note's chain of change can only start there), and its public exits.
  async function historyOf(depositor) {
    const own = await logs({ topic0: [TOPIC.deposited, TOPIC.ragequit], topic1: depositor }), of = (t) => own.filter((l) => l?.topics?.[0] === t);
    const [dep, rq] = await Promise.all([decode(of(TOPIC.deposited), asDeposit), decode(of(TOPIC.ragequit), asRagequit)]);
    const from = dep.length ? Math.min(...dep.map((d) => d.block)) : null;
    const wd = from == null ? [] : await withdrawals({ from });
    return { deposits: dep, withdrawals: wd, ragequits: rq };
  }
  // Every deposit event of the pool since an account of this kind could be, for one whose deposits were made from other
  // wallets (its phrase loaded in the pool's own app). The count must be what the pool's nonce grew by, else some were
  // missed (or one was made since).
  async function allDeposits() {
    const [raw, h] = await Promise.all([logs({ topic0: TOPIC.deposited }), head()]);
    const events = await decode(raw, asDeposit);
    const expected = h.nonce - past.deposits;
    return { events, complete: BigInt(events.length) === expected, expected };
  }
  // Every withdrawal since `from`, and whether that is all of them: each withdrawal and each deposit adds one leaf, so from
  // the first block read on, their counts add up to what the tree grew by.
  async function allWithdrawals({ from = past.from } = {}) {
    const [raw, h] = await Promise.all([logs({ topic0: TOPIC.withdrawn, from }), head()]);
    const events = await decode(raw, asWithdrawal);
    const expected = (h.treeSize - past.leaves) - (h.nonce - past.deposits);
    return { events, complete: from > past.from ? null : BigInt(events.length) === expected, expected };
  }
  // Whether the pool has marked a nullifier hash spent: the check that no event was missed for a note about to be spent.
  const spent = async (nullifierHash) => (await callBig(target.pool, SEL.nullifierHashes + BigInt(nullifierHash).toString(16).padStart(64, '0'))) !== 0n;

  // ──────────────────── a relayer ────────────────────

  const relayerOf = (url) => ({
    url,
    details: () => json(`${url}/relayer/details?chainId=${target.chainId}&assetAddress=${NATIVE}`),
    quote: (amount) => json(`${url}/relayer/quote`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chainId: target.chainId, amount: String(amount), asset: NATIVE }) }, { tries: 1 }),
    async request({ withdrawal, proof, publicSignals, scope: s = target.scope }) {
      const r = await fetchImpl(`${url}/relayer/request`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ withdrawal, proof, publicSignals: publicSignals.map(String), scope: String(s), chainId: target.chainId }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || body.success === false) throw new Error(body.error || body.message || `the relayer refused (HTTP ${r.status})`);
      return body;
    },
  });
  // The first relayer that answers, with its fee address and the fee it asks for `amount`.
  async function pickRelayer(amount) {
    let err = null;
    for (const url of relayers) {
      try {
        const r = relayerOf(url);
        const [d, q] = await Promise.all([r.details(), r.quote(amount)]);
        if (!/^0x[0-9a-fA-F]{40}$/.test(String(d.feeReceiverAddress))) throw new Error('no fee address');
        const ask = BigInt(q.feeBPS);
        // Gas can move between the quote and the relay; ask a fifth more, within the entrypoint's cap, and an amount that
        // needs more than the cap is too small to relay at today's gas.
        const bps = ask + (ask + 4n) / 5n, cap = (await config()).maxRelayBps;
        return { relayer: r, feeReceiver: d.feeReceiverAddress, quotedBps: ask, bps: bps > cap ? (ask <= cap ? cap : null) : bps, capBps: cap, gasPrice: BigInt(q.gasPrice ?? 0), maxGasPrice: BigInt(d.maxGasPrice ?? 0) };
      } catch (e) { err = e; }
    }
    throw new Error(`no relayer answered${err ? `: ${err.message}` : ''}`);
  }

  return { leaves, reviews, head, config, stateRootKnown, spent, logs, deposits, withdrawals, ragequits, historyOf, allDeposits, allWithdrawals, relayerOf, pickRelayer };
}
