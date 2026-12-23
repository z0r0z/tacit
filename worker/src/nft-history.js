// One card's ownership history (GET /nft/history?c=&id=): every transfer of one token of a collection the shop supports, oldest to newest, from Blockscout's
// keyless token-instance transfers (the same chain data Etherscan shows; our own index keeps only each card's current owner). Pure of the platform: `fetchJson` is passed in.
// A card is asked about at most `pages` pages (50 transfers each), and the answer is kept `ttl` ms, so a busy card costs one upstream read a few minutes.
export const BLOCKSCOUT = 'https://eth.blockscout.com/api/v2/tokens';
const A = /^0x[0-9a-fA-F]{40}$/, H = /^0x[0-9a-fA-F]{64}$/;

// Blockscout's items -> [{ block, at (unix s), kind: 'mint' | 'burn' | 'transfer', from, to, tx }], oldest first. An item that is not whole is left out.
export function normalize(items) {
  const out = [];
  for (const t of Array.isArray(items) ? items : []) {
    const from = t?.from?.hash, to = t?.to?.hash, tx = t?.transaction_hash, block = Number(t?.block_number), at = Date.parse(t?.timestamp) / 1000;
    if (!A.test(from || '') || !A.test(to || '') || !H.test(tx || '') || !Number.isSafeInteger(block) || !Number.isFinite(at)) continue;
    const zero = (a) => /^0x0{40}$/.test(a);
    out.push({ block, at: Math.floor(at), kind: zero(from) ? 'mint' : zero(to) ? 'burn' : 'transfer', from: from.toLowerCase(), to: to.toLowerCase(), tx: tx.toLowerCase(), i: Number(t?.log_index) || 0 });
  }
  return out.sort((a, b) => a.block - b.block || a.i - b.i).map(({ i, ...x }) => x);
}

// The sales the shop made of this card (`sales`: [{ tx, price, eth }], in the order they happened) put on the transfer rows of the same transaction: the first sale of a
// transaction goes to the first transfer of that transaction, the second to the second. A row gets `sale: { price, eth, via: 'shop' }` and nothing about who bought. Pure: the rows
// are copied, the cached answer is not touched.
export function withSales(transfers, sales) {
  if (!sales?.length) return transfers;
  const byTx = new Map();
  for (const s of sales) { const k = String(s.tx).toLowerCase(); (byTx.get(k) || byTx.set(k, []).get(k)).push(s); }
  const used = new Map();
  return transfers.map((t) => {
    const q = byTx.get(t.tx);
    if (!q || t.kind !== 'transfer') return t;
    const i = used.get(t.tx) || 0;
    if (i >= q.length) return t;
    used.set(t.tx, i + 1);
    return { ...t, sale: { price: String(q[i].price), eth: q[i].eth === true, via: 'shop' } };
  });
}

export function makeNftHistory({ fetchJson, collections, sales = null, pages = 4, ttl = 120000, now = () => Date.now(), base = BLOCKSCOUT }) {
  const ok = new Set(collections.map((c) => String(c).toLowerCase()));
  const kept = new Map();
  // → { ok: true, transfers, more } or { ok: false, error, status }
  return async function history(collection, id) {
    const c = String(collection || '').toLowerCase(), n = String(id || '');
    if (!ok.has(c)) return { ok: false, status: 400, error: 'not a collection the shop supports' };
    if (!/^\d{1,78}$/.test(n)) return { ok: false, status: 400, error: 'id is required' };
    const key = `${c}:${BigInt(n)}`, hit = kept.get(key);
    // the sales are looked up on every answer (they are our own, in memory), the Blockscout read is what is kept
    const join = async (r) => { if (!sales) return r; try { return { ...r, transfers: withSales(r.transfers, await sales(c, n)) }; } catch { return r; } };
    if (hit && now() - hit.at < ttl) return join(hit.r);
    let items = [], params = null, more = false;
    try {
      for (let p = 0; p < pages; p++) {
        const q = params ? '?' + new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])) : '';
        const j = await fetchJson(`${base}/${c}/instances/${BigInt(n)}/transfers${q}`);
        if (!j || !Array.isArray(j.items)) throw new Error('bad answer');
        items = items.concat(j.items);
        params = j.next_page_params;
        if (!params) break;
        if (p === pages - 1) more = true;
      }
    } catch (e) { return { ok: false, status: 502, error: 'the history could not be read, try again shortly' }; }
    const r = { ok: true, transfers: normalize(items), more };
    kept.set(key, { at: now(), r });
    if (kept.size > 500) kept.delete(kept.keys().next().value);
    return join(r);
  };
}
