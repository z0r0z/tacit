import { bodyType } from '../rpc-body.js';
import { refuses, logSpan } from '../eth-nodes.js';
import * as NODES from '../eth-nodes.js';
import { pace } from '../rpc-pace.js';
import { communityTail } from '../community-nodes.js';
export { bodyType };
export const hedgeDelay = (fallback = 2500) => { try { const v = localStorage.getItem('tacit-trade-hedge-ms'); return v == null || v === '' || !Number.isFinite(Number(v)) ? fallback : Math.max(0, Number(v)); } catch { return fallback; } };
const idOf = (h) => (typeof h === 'string' ? h.replace(/^https?:\/\//, '') : h.id);
const LIMITED = /rate.?limit|usage limit|too many|\b429\b|compute units|capacity|quota|throttl|slow down/i;
// a used-up allowance, as opposed to a busy moment: '… request units per day for origin …' is BuidlGuidl's cap on every visitor of this site together, which no retry in the next minutes can clear
export const QUOTA = /api usage limit|usage limit|quota|daily limit|request units per (?:hour|day)/i;

// Cheap reads of the LATEST state go to a light node first (ours, or the reader's own at 127.0.0.1): it answers from proofs and its limits are published
// (eth-nodes.js LIMITS: logs 512, no numbered-block state), so the public nodes keep their per-address budgets for the deep reads only they can serve.
// Receipts, transactions, blocks and logs are NOT here: a light node has no history index and answers an old transaction with null, which a caller reads as
// "not there". 'tacit-light-first' = '0' in localStorage turns this off for one browser. A light node is recognised by its published log span, no host named here.
const SHALLOW = new Set(['eth_chainId', 'eth_blockNumber', 'eth_getBalance', 'eth_getCode', 'eth_getStorageAt', 'eth_getTransactionCount', 'eth_call', 'eth_estimateGas', 'eth_gasPrice', 'eth_maxPriorityFeePerGas']);
const isLight = (h) => typeof h === 'string' && logSpan(h) === 512;
// A node that keeps history only from a published block (eth-nodes.js LIMITS since: ours) has no older transaction or receipt, and its null for one is not "not there": such an
// answer is passed over while another node is left to ask. Read through the namespace with `?.`: eth-nodes.js is served without a cache token, so a page can hold it older than this file.
const NULL_IS_MISS = new Set(['eth_getTransactionByHash', 'eth_getTransactionReceipt']);
const partialHistory = (h) => typeof h === 'string' && NODES.historyFrom?.(h) != null;
const lightFirst = (hosts, method) => {
  if (!SHALLOW.has(method) || !hosts.some(isLight)) return hosts;
  try { if (localStorage.getItem('tacit-light-first') === '0') return hosts; } catch { }
  return [...hosts.filter(isLight), ...hosts.filter((h) => !isLight(h))];
};

// A node that says when its allowance comes back ('retry in 51528 s', data.retryAfter) is believed, up to an hour: BuidlGuidl's cap is on every visitor of this site together, so a
// probe every few minutes from every browser can only fail. Not exported: this file is served without a cache token, and a page may hold it older than the one that imports it.
const toldMs = (e) => { const s = Number(e?.data?.retryAfter) || Number(/retry in ~?(\d+)\s*s\b/i.exec(String(e?.message || ''))?.[1]); return Number.isFinite(s) && s > 0 ? s * 1000 : null; };
// An eth_call that ran through the gas it was given: an answer about that call, and no sign of a node in trouble. (A node that refuses the gas itself says 'gas required exceeds', and does rest.)
const SPENT = /^(?:execution )?out of gas$/i;
const SHARED = new WeakMap(), PAGE = {};
// What is kept for the next page is written once this page has stayed for a moment after it. Leaving a page cancels the reads it has open, and each looks like a node that failed: written at
// once, that had the next page resting our own node and asking the public ones (every reload of the Portfolio, 2027-01-02). Where there is no page to leave it is written at once.
const KEEP_MS = 3000;
export function nodeHealth({ now = () => Date.now(), store = null, key = 'tacit-rpc-rest-v1', strict = false, shared = false } = {}) {
  const scope = shared ? (typeof shared === 'object' || typeof shared === 'function' ? shared : PAGE) : null;
  const records = scope ? SHARED.get(scope) || SHARED.set(scope, new Map()).get(scope) : null;
  if (records?.has(key)) return records.get(key);
  const REST = { limited: 15e3, slow: 20e3, down: 30e3, quota: 60e3 }, LONGEST = 120e3, QUOTA_LONGEST = 300e3, TOLD_LONGEST = 3600e3, until = new Map(), strikes = new Map(), quota = new Set(), told = new Set();
  try { for (const [k, t] of Object.entries(JSON.parse(store?.getItem(key) || 'null') || {})) { const q = k.startsWith('q!'), tq = k.startsWith('t!'), id = q || tq ? k.slice(2) : k; if (t > now()) { until.set(id, Math.min(t, now() + (tq ? TOLD_LONGEST : q ? QUOTA_LONGEST : LONGEST))); if (q || tq) quota.add(id); if (tq) told.add(id); } } } catch { }
  const write = () => { try { store?.setItem(key, JSON.stringify(Object.fromEntries([...until].filter(([, t]) => t > now()).map(([id, t]) => [told.has(id) ? 't!' + id : quota.has(id) ? 'q!' + id : id, t])))); } catch { } };
  let later = 0;
  const save = () => { if (typeof document === 'undefined') return write(); later ||= setTimeout(() => { later = 0; write(); }, KEEP_MS); };
  const health = {
    strict,
    order(hosts) { const t = now(), tired = (h) => (until.get(idOf(h)) || 0) > t; return [...hosts.filter((h) => !tired(h)), ...hosts.filter(tired)]; },
    fail(h, kind = 'down', toldFor = null) { const id = idOf(h), n = Math.min((strikes.get(id) || 0) + 1, 4); strikes.set(id, n); if (kind === 'quota') quota.add(id); else quota.delete(id); const tell = kind === 'quota' && toldFor > 0; if (tell) told.add(id); else told.delete(id); until.set(id, now() + (tell ? Math.min(Math.max(toldFor, REST.quota), TOLD_LONGEST) : Math.min(REST[kind] * 2 ** (n - 1), kind === 'quota' ? QUOTA_LONGEST : LONGEST))); save(); },
    ok(h) { const id = idOf(h); strikes.delete(id); quota.delete(id); told.delete(id); if (until.delete(id)) save(); },
    quotaRest(h) { const id = idOf(h); return quota.has(id) && (until.get(id) || 0) > now(); },
  };
  records?.set(key, health);
  return health;
}
const sendVia = (h, method, params, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
  Promise.resolve(h.send(method, params, signal)).then(resolve, (e) => reject(Object.assign(e instanceof Error ? e : new Error(e?.message || 'the node refused'), { rpc: true, revert: e?.code === 3 || /revert/i.test(e?.message || '') })));
});
export function hedgedRpc(hosts, method, params, { hedgeMs = hedgeDelay(), timeoutMs = 12e3, lastTimeoutMs = 30e3, fetchImpl = (...a) => fetch(...a), health = null } = {}) {
  return new Promise((resolve, reject) => {
    // community nodes are appended last, for fee reads only and only once a pinned key has verified a list (community-nodes.js); no money-gating read reaches them
    const usable = [...hosts, ...communityTail(method, params)].filter((h) => typeof h === 'string' || !h.usable || h.usable(method, params));
    if (!usable.length) return reject(new Error('no RPC answered'));
    const ordered = health ? health.order(lightFirst(usable, method)) : lightFirst(usable, method);
    const urls = ordered.filter((h) => typeof h === 'string'), fine = urls.filter((h) => !refuses(h, method, params));
    const list = fine.length ? ordered.filter((h) => typeof h !== 'string' || fine.includes(h)) : ordered;
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), ctrls = new Set();
    let next = 0, live = 0, over = false, last = null, hedge = 0, hedged = false, softNull = false;
    const finish = (f, v) => { if (over) return; over = true; clearTimeout(hedge); for (const c of ctrls) c.abort(); f(v); };
    const launch = () => {
      if (over || next >= list.length) return;
      const n = next++, h = list[n], ctrl = Object.assign(new AbortController(), { node: h, at: Date.now() }), timer = setTimeout(() => { ctrl.timedOut = true; ctrl.abort(); }, n === list.length - 1 ? lastTimeoutMs : timeoutMs);
      ctrls.add(ctrl); live++;
      clearTimeout(hedge); if (hedgeMs > 0 && !hedged && next < list.length) hedge = setTimeout(() => { hedged = true; launch(); }, hedgeMs);
      (async () => {
        if (typeof h !== 'string') return sendVia(h, method, params, ctrl.signal);
        const r = await pace(h, method, () => fetchImpl(h, { method: 'POST', headers: { 'content-type': bodyType(h) }, body, signal: ctrl.signal }), ctrl.signal);
        let j; try { j = await r.json(); } catch (e) { throw Object.assign(new Error(`${idOf(h)} answered ${r.status ?? 'with no JSON'}`), { status: r.status }); }
        if (j.error) throw Object.assign(new Error(j.error.message), { rpc: true, revert: j.error.code === 3 || /revert/i.test(j.error.message || ''), data: j.error.data });
        if (!('result' in j)) throw new Error('rpc: no result');
        return j.result;
      })().then(
        (v) => {
          clearTimeout(timer); ctrls.delete(ctrl); health?.ok(h);
          if (v === null && NULL_IS_MISS.has(method) && partialHistory(h) && (next < list.length || live > 1)) { softNull = true; live--; if (next < list.length) launch(); return; }
          if (hedgeMs > 0) for (const c of ctrls) if (Date.now() - c.at >= hedgeMs) health?.fail(c.node, 'slow'); finish(resolve, v); },
        (e) => {
          clearTimeout(timer); ctrls.delete(ctrl); live--; if (over) return;
          if (e.revert) return finish(reject, e);
          if (health && (!e.rpc || (health.strict && !SPENT.test(e.message)) || LIMITED.test(e.message))) { const kind = ctrl.timedOut ? 'slow' : QUOTA.test(e.message) ? 'quota' : e.status === 429 || LIMITED.test(e.message) ? 'limited' : 'down'; health.fail(h, kind, kind === 'quota' ? toldMs(e) : null); }
          // what a node said of the call itself stands over a later node that was only busy or out of reach: whoever reads the error has to know a refusal from a lost line
          if (!(last?.rpc && !LIMITED.test(last.message)) || (e.rpc && !LIMITED.test(e.message))) last = e;
          if (next < list.length) launch(); else if (!live) { if (softNull) finish(resolve, null); else finish(reject, last); }
        },
      );
    };
    launch();
  });
}
const READS = new Set(['eth_call', 'eth_getBalance', 'eth_gasPrice', 'eth_blockNumber', 'eth_chainId', 'eth_getCode', 'eth_getStorageAt', 'eth_getLogs', 'eth_getBlockByNumber', 'eth_getTransactionReceipt', 'eth_feeHistory', 'eth_maxPriorityFeePerGas', 'eth_getProof']);
export function shareReads(rpc = hedgedRpc) {
  const out = new Map();
  return (hosts, method, params, o) => {
    if (!READS.has(method)) return rpc(hosts, method, params, o);
    const k = `${method}${JSON.stringify(params)}|${hosts.map(idOf).join()}`;
    let p = out.get(k);
    if (!p) out.set(k, p = rpc(hosts, method, params, o).finally(() => out.delete(k)));
    return p;
  };
}
export function takeEarly(hosts, method, params, { hedgeMs = hedgeDelay(), store = globalThis.__tradeEarly, rpc = hedgedRpc } = {}) {
  const k = method + JSON.stringify(params), p = store?.get(k);
  if (!p) return rpc(hosts, method, params);
  store.delete(k);
  return new Promise((resolve, reject) => {
    let over = false, asked = false, timer = 0;
    const done = (f, v) => { if (!over) { over = true; clearTimeout(timer); f(v); } };
    const fall = (slow) => { if (asked || over) return; asked = true; rpc(hosts.slice(1), method, params, slow ? { hedgeMs: 0 } : {}).then((v) => done(resolve, v), (e) => done(reject, e)); };
    if (hedgeMs > 0) timer = setTimeout(() => fall(true), hedgeMs);
    p.then((v) => done(resolve, v), (e) => (e?.revert ? done(reject, e) : fall(false)));
  });
}
