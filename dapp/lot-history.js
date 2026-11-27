// The slow answer for a lot the bridge has not reached.
//
// Both Bitcoin order books mark a lot the bridge to Ethereum does not track. They tell from the reflection's own list (GET /reflection/live),
// which is as of the block the reflection has reached, and that can be half a day behind Bitcoin. A lot made since then is 'new': the list
// cannot say. The bridge's own trace can (POST /reflection/burndep/trace walks a note's history itself, whatever block it is in), but it is
// slow and limited to about one a minute for an address, a limit it shares with the holder's own bridges. So it is asked rarely: one note at
// a time, the lot nearest the market first, never while another is asked, and never twice for a transaction, since every note a transaction
// makes has the history of what the transaction spent. A verdict does not change, so it is kept in the browser.
//
//   'no'    the history cannot be proven to the bridge (it goes through the shielded pool, a pool or farm trade, a mint that came over from
//           Ethereum, or is longer than the proof folds): the lot will be untracked when the reflection reaches it, and is marked so now
//   'yes'   the history can be proven: the lot stays 'new' until the reflection reaches it
//
// No imports: the trade page loads this beside its book, and the wallet library beside its own.
export const LOT_HISTORY_KEY = 'tacit-lot-history-v1';
export const LOT_HISTORY_GAP_MS = 70_000, LOT_HISTORY_KEEP = 400;
const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';

// Why a trace failed, when it failed because the history cannot be proven: the words of dapp/burndep-ux.js unprovableThrough, which the
// bridge itself goes by (tests/lot-history.test.mjs holds the two to each other). null for a failure that says nothing of the history.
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
  const kept = new Map();
  try { for (const [t, v] of Object.entries(JSON.parse((storage && storage.getItem(LOT_HISTORY_KEY)) || '{}'))) if (/^[0-9a-f]{64}$/.test(t) && (v === 'no' || v === 'yes')) kept.set(t, v); } catch { }
  let busy = false, nextAt = 0;
  const keep = (txid, v) => {
    kept.delete(txid); kept.set(txid, v);
    while (kept.size > LOT_HISTORY_KEEP) kept.delete(kept.keys().next().value);
    try { if (storage) storage.setItem(LOT_HISTORY_KEY, JSON.stringify(Object.fromEntries(kept))); } catch { }
  };
  const verdict = (txid) => kept.get(String(txid || '').toLowerCase());
  // Asks about the first note not yet answered, when none is being asked and the gap has passed. Resolves to the verdict learned, or null.
  async function step(notes) {
    if (busy || !ask || now() < nextAt) return null;
    const n = (notes || []).find((x) => x && /^[0-9a-f]{64}$/.test(String(x.txid || '').toLowerCase()) && Number.isInteger(Number(x.vout)) && !kept.has(String(x.txid).toLowerCase()));
    if (!n) return null;
    const txid = String(n.txid).toLowerCase();
    busy = true; nextAt = now() + gapMs;
    try {
      const { status, json } = await ask({ txid, vout: Number(n.vout) });
      // limited (the holder's own bridge may be using the trace): wait as long as it says, and at least the gap
      if (status === 429) { nextAt = now() + Math.max(gapMs, (Number(json && json.retryAfter) || 60) * 1000 + 5000); return null; }
      if (json && json.pending) return null;      // a long history still being read from Bitcoin: asked again after the gap
      if (json && json.ok) { keep(txid, 'yes'); return 'yes'; }
      if (json && json.error && unprovable(json.error)) { keep(txid, 'no'); return 'no'; }
      return null;      // anything else says nothing of the history: asked again later
    } finally { busy = false; }
  }
  return { verdict, step, get busy() { return busy; }, size: () => kept.size };
}

// A lot's state with what the trace has said: a 'new' lot whose history cannot be proven is as good as untracked.
export const withHistory = (state, txid, history) => (state === 'new' && history && history.verdict(txid) === 'no' ? 'untracked' : state);
