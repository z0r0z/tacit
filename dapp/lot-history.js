// The slow answer for a lot the bridge has not reached.
//
// Both Bitcoin order books mark a lot the bridge to Ethereum does not track. They tell from the reflection's own list (GET /reflection/live),
// which is as of the block the reflection has reached, and that can be half a day behind Bitcoin. A lot made since then is 'new': the list
// cannot say. The bridge's own trace (POST /reflection/burndep/trace) walks a note's history itself, whatever block it is in, and for one
// kind of history its answer is the reflection's too: a history through Bitcoin's shielded pool. The trace says so in as many words ("the
// reflection proof does not follow notes through the pool"), and such a lot is marked now instead of half a day later.
//
// The trace is not the reflection, so nothing else it says marks a lot. It proves a history back to the etch for a burn; the reflection folds
// block by block and follows things the trace does not (TAC that came over from Ethereum, pool and farm trades, a history longer than the trace
// walks). A trace that fails for one of those reasons, or passes, leaves the lot as it was, not checked, until the reflection reaches it.
//
//   'no'      the history goes through the shielded pool: the lot will be untracked, and is marked so now
//   'yes'     the trace proves the history (within the bridge's own limit of hops)
//   'unsure'  the trace cannot prove it for another reason, which says nothing certain of the reflection
//
// The trace is limited to about one a minute for an address, and the holder's own bridge uses the same limit (burndep-ux.js traceNote). So it
// is asked rarely and by one asker at a time, across this page's books and this browser's tabs: one note, the lot nearest the market first, at
// most one every two minutes, never twice for a transaction (every note a transaction makes has the history of what it spent), and not for
// five minutes after a refusal for the limit. A note whose trace fails without an answer is left for a while, so it does not hold up the rest.
// A verdict does not change, so it is kept in the browser.
//
// No imports: the trade page loads this beside its book, and the wallet library beside its own.
export const LOT_HISTORY_KEY = 'tacit-lot-history-v1', LOT_HISTORY_NEXT_KEY = 'tacit-lot-history-next-v1';
export const LOT_HISTORY_GAP_MS = 120_000, LOT_HISTORY_LIMITED_MS = 300_000, LOT_HISTORY_RETRY_MS = 900_000, LOT_HISTORY_KEEP = 400, LOT_HISTORY_HOPS = 255;
const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const VERDICTS = ['no', 'yes', 'unsure'];

// Why a trace failed, when it failed because the history cannot be proven: dapp/burndep-ux.js unprovableThrough, word for word (the bridge
// itself goes by it; tests/lot-history.test.mjs holds this to that function's whole body), and 'long' for a history past the trace's depth.
// null for a failure that says nothing of the history.
export function unprovable(message) {
  const m = String(message || '');
  const kind = /classified as '([a-z_]+)'/.exec(m), op = /resolvable leaf \(opcode 0x([0-9a-f]{2})\)/i.exec(m);
  if (kind) return kind[1] === 'crossout_mint' ? 'arrived' : /^(swap|lp_|harvest|protocol_fee|farm)/.test(kind[1]) ? 'pool' : 'other';
  if (op) return /^6[cd]$/i.test(op[1]) ? 'shielded' : 'other';
  if (/not produced by a known cxfer and not a supply leaf|non-confidential input at index|atomic settlement whose asset input/.test(m)) return 'other';
  if (/provenance exceeded (?:maxDepth \(\d+\)|\d+ outpoints)/.test(m)) return 'long';
  return null;
}

// The trace, asked of the API: resolves to { status, json } and never throws (a request that failed is status 0).
export const traceAsk = (base, { fetchImpl = (...a) => fetch(...a), assetId = TAC, network = 'mainnet', maxDepth = 256 } = {}) => async ({ txid, vout }) => {
  try {
    const r = await fetchImpl(`${base}/reflection/burndep/trace?network=${network}`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ note: { txid, vout }, assetId, maxDepth }), signal: AbortSignal.timeout(30e3) });
    return { status: r.status, json: await r.json().catch(() => null) };
  } catch { return { status: 0, json: null }; }
};

// ask({ txid, vout }) → { status, json } as traceAsk gives it. storage: an object with getItem and setItem (localStorage), or none.
export function makeLotHistory({ ask, storage = null, now = () => Date.now(), gapMs = LOT_HISTORY_GAP_MS } = {}) {
  const kept = new Map(), later = new Map();      // later: a note whose trace gave no answer, and when it may be asked again
  const read = () => { const m = new Map(); try { for (const [t, v] of Object.entries(JSON.parse((storage && storage.getItem(LOT_HISTORY_KEY)) || '{}'))) if (/^[0-9a-f]{64}$/.test(t) && VERDICTS.includes(v)) m.set(t, v); } catch { } return m; };
  for (const [t, v] of read()) kept.set(t, v);
  let busy = false, nextAt = 0;
  const keep = (txid, v) => {
    for (const [t, w] of read()) if (!kept.has(t)) kept.set(t, w);      // what another book or tab has learned since is kept, not written over
    kept.delete(txid); kept.set(txid, v);
    while (kept.size > LOT_HISTORY_KEEP) kept.delete(kept.keys().next().value);
    try { if (storage) storage.setItem(LOT_HISTORY_KEY, JSON.stringify(Object.fromEntries(kept))); } catch { }
  };
  // when anyone in this browser may ask next: this asker's own clock and the one the books and tabs share
  const sharedNext = () => { try { const v = Number(storage && storage.getItem(LOT_HISTORY_NEXT_KEY)); return Number.isFinite(v) ? v : 0; } catch { return 0; } };
  const wait = (ms) => { nextAt = now() + ms; try { if (storage) storage.setItem(LOT_HISTORY_NEXT_KEY, String(Math.max(sharedNext(), nextAt))); } catch { } };
  const verdict = (txid) => kept.get(String(txid || '').toLowerCase());      // (what another book or tab learned is taken in at the next step)
  // Asks about the first note not yet answered, when none is being asked and the gap has passed. Resolves to the verdict learned, or null.
  async function step(notes) {
    const t0 = now();
    if (busy || !ask || t0 < nextAt || t0 < sharedNext()) return null;
    const stored = read();
    for (const [t, v] of stored) if (!kept.has(t)) kept.set(t, v);
    const n = (notes || []).find((x) => { const t = String((x && x.txid) || '').toLowerCase(); return /^[0-9a-f]{64}$/.test(t) && Number.isInteger(Number(x.vout)) && !kept.has(t) && !(later.get(t) > t0); });
    if (!n) return null;
    const txid = String(n.txid).toLowerCase();
    busy = true; wait(gapMs);
    try {
      const { status, json } = await ask({ txid, vout: Number(n.vout) });
      // refused for the limit: the holder's own bridge may be using the trace, so stay well out of its way
      if (status === 429) { wait(Math.max(LOT_HISTORY_LIMITED_MS, (Number(json && json.retryAfter) || 0) * 1000 + gapMs)); return null; }
      if (json && json.pending) { later.set(txid, now() + 2 * gapMs); return null; }      // a long history still being read from Bitcoin: the next lot first, then this one again
      if (json && json.ok) { const v = Number(json.hops) <= LOT_HISTORY_HOPS ? 'yes' : 'unsure'; keep(txid, v); return v; }
      const why = json && json.error ? unprovable(json.error) : null;
      if (why) { const v = why === 'shielded' ? 'no' : 'unsure'; keep(txid, v); return v; }
      later.set(txid, now() + LOT_HISTORY_RETRY_MS);      // no answer of either kind: not asked again for a while, and the next lot is not kept waiting behind it
      return null;
    } finally { busy = false; }
  }
  return { verdict, step, get busy() { return busy; }, size: () => kept.size };
}

// A lot's state with what the trace has said: a 'new' lot whose history goes through the shielded pool is as good as untracked.
export const withHistory = (state, txid, history) => (state === 'new' && history && history.verdict(txid) === 'no' ? 'untracked' : state);
