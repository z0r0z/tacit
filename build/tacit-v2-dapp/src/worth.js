// What private balances are worth in dollars, from prices the page read on chain (no DOM and no network here, so it can be tested alone).
const UNIT = 1e8;   // a balance is in value units of 1e-8 coin

/// $1,234 from a thousand up, $12.34 below.
export const money = (x) => `$${x.toLocaleString('en-US', x >= 1000 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/// 42000.5 reads as 42,000.5: the whole part of a plain figure is grouped, and anything else ("Scanning…", "—") comes back as it is.
export const grouped = (t) => { const m = /^(\d+)(\.\d+)?$/.exec(String(t)); return m ? m[1].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (m[2] || '') : String(t); };

const read = (b) => { if (b == null || b === '') return null; try { const n = BigInt(b); return n < 0n ? null : n; } catch { return null; } };

/// `balances`: value units by asset id (a BigInt or a decimal string; missing while it has not been read). `prices`: dollars per whole coin, in the order of
/// `ids` (null where no price is known). Each row says whether the balance is read, whether it is zero, and what it is worth (null without a price, or for a
/// zero). `total` is a number only when every balance is read, something is held and everything held has a price: a sum that leaves a coin out is not shown.
export function worth(balances, prices, ids = [1, 2, 3, 4]) {
  let total = 0, whole = true, some = false;
  const rows = ids.map((id, i) => {
    const bal = read(balances?.[id]), px = prices?.[i], priced = typeof px === 'number' && Number.isFinite(px) && px >= 0;
    if (bal == null) { whole = false; return { read: false, zero: false, usd: null }; }
    if (bal === 0n) return { read: true, zero: true, usd: null };
    some = true;
    if (!priced) { whole = false; return { read: true, zero: false, usd: null }; }
    const usd = Number(bal) / UNIT * px;
    total += usd;
    return { read: true, zero: false, usd };
  });
  return { rows, total: whole && some ? total : null };
}
