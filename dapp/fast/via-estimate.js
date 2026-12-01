// What the Bitcoin market would pay for TAC right now, for the way round by sats (fast/via-sats.js): the bids that are waiting, taken the way the market's own sell
// ticket takes them (btc-book.js planSell: the bids that fill by themselves, the best price first). Read-only: two public reads and a sum.
//
//   sellEstimate({ units, fetchImpl, api, asset }) -> { sats, filledUnits, whole, usd } | { none: true } | null
//     units   the TAC to sell, in base units (8 places); `whole`: the bids take all of it; `filledUnits`: how much they take; `none`: no bid is waiting
//     null    the bids could not be read (the card says nothing rather than guess)
import { buildBook, planSell } from '/btc-book.js?cb=7b5337d9';

export const TAC_BTC_ASSET = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const API = 'https://api.tacit.finance';
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('too slow')), ms))]);

export async function sellEstimate({ units, fetchImpl = (...a) => fetch(...a), api = API, asset = TAC_BTC_ASSET, priceUrl = 'https://mempool.space/api/v1/prices', timeoutMs = 8000, now = () => Math.floor(Date.now() / 1000) } = {}) {
  let want;
  try { want = BigInt(units); } catch { return null; }
  if (want <= 0n) return null;
  let bids;
  try {
    const r = await withTimeout(fetchImpl(`${api}/assets/${asset}/bid-intents?network=mainnet`), timeoutMs);
    if (!r.ok) return null;
    const j = await r.json();
    bids = Array.isArray(j && j.intents) ? j.intents : null;
  } catch { return null; }
  if (!bids) return null;
  let plan;
  try {
    // only bids are needed to sell, so no listings go in
    const book = buildBook({ assetId: asset, decimals: 8, listings: [], bids, myPubHex: null, myH160: null, nowSec: now() });
    plan = planSell(book, { sellBase: want });
  } catch { return null; }
  const filled = (plan.fills || []).reduce((s, f) => s + BigInt(f.amount), 0n);
  if (!plan.fills || !plan.fills.length || filled <= 0n) return { none: true };
  const out = { sats: Number(plan.sats || 0), filledUnits: filled, whole: filled >= want };
  try {
    const r = await withTimeout(fetchImpl(priceUrl), 4000);
    const usd = r.ok ? Number((await r.json()).USD) : NaN;
    if (Number.isFinite(usd) && usd > 0) out.usd = (out.sats / 1e8) * usd;
  } catch { /* the dollar figure is left out */ }
  return out;
}
