// The bridge's word on each listing of the Bitcoin order book, for the two pages that draw it (the price page's ladder and the orders page's list).
import { makeLotHistory, traceAsk, withHistory, LOT_HISTORY_GAP_MS } from '/lot-history.js';
import { API, api, now, strip } from '/trade/util.js?cb=d4b2bf29';
import { TAC_BTC_ID } from '/trade/btc-ticket.js?cb=dfe90363';

// Which of the Bitcoin book's listings the bridge to Ethereum can carry, by the book's row id: 'tracked' when the reflection holds the lot's
// note (GET /reflection/live, keyed keccak(txid in internal order ‖ vout LE)), 'untracked' when it does not and the note's block is one the
// reflection has passed (its proof did not follow the note's history: the TAC trades on Bitcoin and may never cross), 'new' when the note was
// made since. A mark on the ladder and no more: nothing is credited from this, so the set is read as the API gives it and not checked against
// Ethereum as the wallet's is. The page's own listings carry no outpoint, so the full listings are read for them once a new row appears; a
// confirmed transaction's block does not change, so each is read from the explorer once and kept in this browser, a few in a pass.
const LOTS_KEY = 'tacit-trade-lot-blocks-v1', LOT_READS = 6, LIVE_TTL = 600;
// A lot made since the reflection last looked ('new') is asked about with the bridge's own trace, rarely and only while this book is shown
// (lot-history.js): a history through the shielded pool marks the lot now, and not half a day later when the reflection reaches its block.
// -> { state: Map(row id -> 'tracked' | 'untracked' | 'new'), live, read() }. `asks()` is the book's own rows, `on()` whether they are on show, `changed()` is called
// when a mark has; `keccak()` resolves to the hash the bridge's list is keyed by.
export function makeLots({ keccak, asks, on = () => true, changed = () => {} }) {
  const lotHistory = makeLotHistory({ ask: traceAsk(API), storage: (() => { try { return localStorage; } catch { return null; } })() });
  const lots = { op: new Map(), blocks: new Map(), fresh: new Map(), live: null, fullAt: 0, state: new Map(), sig: '', busy: false, again: null };      // fresh: a transaction not in a block when last asked, and when that was
  try { for (const [t, h] of Object.entries(JSON.parse(localStorage.getItem(LOTS_KEY) || '{}'))) if (/^[0-9a-f]{64}$/.test(t) && Number.isInteger(h)) lots.blocks.set(t, h); } catch { }
  function lotKey(keccak_256, txid, vout) {
    const b = new Uint8Array(36); b.set(Uint8Array.from(txid.match(/../g).reverse().map((x) => parseInt(x, 16))), 0); new DataView(b.buffer).setUint32(32, vout, true);
    return Array.from(keccak_256(b), (x) => x.toString(16).padStart(2, '0')).join('');
  }
  async function readLots() {
    const rows = (asks() || []).filter((a) => !a.mine && a.kind === 'preauth');
    if (lots.busy || !rows.length || !on() || document.hidden) return;
    lots.busy = true; clearTimeout(lots.again);
    let more = false;
    try {
      if (rows.some((a) => !lots.op.has(a.id)) && now() - lots.fullAt > 30) {
        lots.fullAt = now();
        const full = await api(`/assets/${TAC_BTC_ID}/preauth-sales?network=mainnet`), hash = await keccak();
        for (const x of full?.sales || []) {
          const txid = String(x?.asset_outpoint?.txid || '').toLowerCase(), vout = Number(x?.asset_outpoint?.vout);
          if (x?.sale_id && /^[0-9a-f]{64}$/.test(txid) && Number.isInteger(vout) && vout >= 0) lots.op.set(`p:${x.sale_id}`, { txid, vout, key: lotKey(hash, txid, vout) });
        }
      }
      if (!lots.live || now() - lots.live.at > LIVE_TTL) {
        const l = await api('/reflection/live?network=mainnet');
        if (Number.isInteger(l?.height) && Array.isArray(l.liveTriples)) lots.live = { at: now(), height: l.height, keys: new Set(l.liveTriples.map((t) => strip(t?.[0] ?? '').toLowerCase().padStart(64, '0'))) };
        else if (lots.live) lots.live.at = now() - LIVE_TTL + 60;      // the set last read stands; asked again in a minute
      }
      if (!lots.live) return;
      const unread = [...new Set(rows.map((a) => lots.op.get(a.id)).filter((o) => o && !lots.live.keys.has(o.key) && !lots.blocks.has(o.txid) && !(now() - lots.fresh.get(o.txid) < 600)).map((o) => o.txid))];      // nearest the market first, as the book is
      let got = 0;
      await Promise.all(unread.slice(0, LOT_READS).map(async (txid) => {
        // through the private route (dapp/esplora-route.js), and not asked of the explorer in the open when the road fails
        const st = await import('/esplora-route.js').then((m) => m.esploraRead(`/tx/${txid}/status`, { signal: AbortSignal.timeout(10e3) }) || fetch(`https://mempool.space/api/tx/${txid}/status`, { signal: AbortSignal.timeout(10e3) })).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        if (!st) return;
        got++;
        if (st.confirmed && Number.isInteger(st.block_height)) { lots.blocks.set(txid, st.block_height); lots.fresh.delete(txid); } else lots.fresh.set(txid, now());
      }));
      more = got > 0 && unread.length > LOT_READS;      // an explorer that does not answer is not asked again until the book next refreshes
      const state = new Map();
      for (const a of rows) {
        const o = lots.op.get(a.id); if (!o) continue;
        if (lots.live.keys.has(o.key)) { state.set(a.id, 'tracked'); continue; }
        const h = lots.blocks.get(o.txid);
        if (h != null) state.set(a.id, withHistory(h <= lots.live.height ? 'untracked' : 'new', o.txid, lotHistory)); else if (lots.fresh.has(o.txid)) state.set(a.id, 'new');
      }
      // (the slow answer, for the confirmed lots still 'new', nearest the market first; a 'no' draws the book again)
      const young = rows.filter((a) => state.get(a.id) === 'new' && lots.blocks.has(lots.op.get(a.id)?.txid)).map((a) => lots.op.get(a.id));
      if (young.length) {
        lotHistory.step(young).then((v) => { if (v === 'no') readLots().catch(() => {}); }).catch(() => {});
        clearTimeout(lots.slow); lots.slow = setTimeout(() => readLots().catch(() => {}), LOT_HISTORY_GAP_MS + 2000);      // the next one, as soon as it may be asked (readLots does nothing while the book is not shown)
      }
      if (got) { const here = new Set(rows.map((a) => lots.op.get(a.id)?.txid)); try { localStorage.setItem(LOTS_KEY, JSON.stringify(Object.fromEntries([...lots.blocks].filter(([t]) => here.has(t))))); } catch { } }
      const sig = [...state].map(([k, v]) => `${k}=${v}`).sort().join(',');
      lots.state = state;
      if (sig !== lots.sig) { lots.sig = sig; changed(); }
    } finally {
      lots.busy = false;
      if (more) lots.again = setTimeout(() => readLots().catch(() => {}), 1500);
    }
  }
  return { get state() { return lots.state; }, get live() { return lots.live; }, read: () => { readLots().catch(() => {}); } };
}
