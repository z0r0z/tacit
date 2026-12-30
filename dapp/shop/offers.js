// Offers on the shop's cards, through zSwap's Floorboard (0x…0080198137F790DA4C52bb902cf87c276748), the buy-side board: a bidder escrows the payment (TAC, or ETH wrapped by the
// board) and any holder sells into the bid, the card going straight from the holder to the bidder. A bid names a whole collection (a floor bid: the seller picks the card) or
// named cards (ids), may climb from a start price to a ceiling over its duration, and expires; after that anyone can sweep it and the escrow goes back to its holder.
// Pure of the page: the calls the board takes, its reads decoded, and the sorting of what a card's page shows. Only collections the shop sells and the two payments the
// shop knows (TAC and ETH) are ever shown or made here: the board itself leaves what a collection is safe to the app (its own words).
export const FLOOR = '0x00000080198137F790DA4C52bb902cf87c276748';
export const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
const ZERO = '0x0000000000000000000000000000000000000000';
export const MAX_U96 = (1n << 96n) - 1n;
export const OFFER_LASTS = [[1, '1 day'], [3, '3 days'], [7, '7 days']];
export const DEFAULT_OFFER_DAYS = 3;

const SEL = { bid: '3d8d260b', hitNFT: 'd001810f', cancel: '40e58ee5', cancelUnwrap: '8382de65', getBids: '86514e26', nextId: '61b8ce8c' };
const strip = (h) => String(h || '').replace(/^0x/, '');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const addrWord = (a) => strip(a).toLowerCase().padStart(64, '0');
const wordAt = (hex, i) => BigInt('0x' + (strip(hex).slice(i * 64, (i + 1) * 64) || '0'));
const addrAt = (hex, i) => '0x' + strip(hex).slice(i * 64 + 24, i * 64 + 64);
const lc = (a) => String(a).toLowerCase();

// ── the calls ──
export const nextIdData = () => '0x' + SEL.nextId;
export const getBidsData = (start, end) => '0x' + SEL.getBids + word(start) + word(end);
// An ETH bid is escrowed as WETH: `cancel` hands the escrow back as WETH, `cancelUnwrap` as ETH, which is what the bidder wants
export const cancelBidData = (id, eth = false) => '0x' + (eth ? SEL.cancelUnwrap : SEL.cancel) + word(id);
// bid(Terms): the terms are a dynamic tuple (the ids), so one offset to it, then eight words, the offset of the ids inside it, and the ids
export function bidData(t) {
  const ids = t.ids || [];
  return '0x' + SEL.bid + word(32) + addrWord(t.token) + addrWord(t.quote || ZERO) + word(t.want ?? 1n) + word(t.startPrice) + word(t.endPrice) + word(t.startTime ?? 0)
    + word(t.duration) + word(t.isNFT === false ? 0 : 1) + word(9 * 32) + word(ids.length) + ids.map(word).join('');
}
// hitNFT(id, ids, minProceeds, unwrap): sells `ids` (the cards, from the bid's collection) into bid `id`
export function hitNftData(id, ids, minProceeds = 0n, unwrap = false) {
  return '0x' + SEL.hitNFT + word(id) + word(4 * 32) + word(minProceeds) + word(unwrap ? 1 : 0) + word(ids.length) + ids.map(word).join('');
}

// ── the board's list, decoded: getBids(start, end) -> BidView[] ──
// a bid: { id, bidder, token, quote, isNFT, startTime, duration, startPrice, endPrice, locked, initial, remaining, ids: [BigInt], price, takeable }; a closed one has bidder 0
export function decodeBids(hex) {
  const h = strip(hex);
  if (h.length < 128) return [];
  const arr = Number(wordAt(h, 0)) / 32, n = Number(wordAt(h, arr)), out = [];
  if (!Number.isSafeInteger(n) || n < 0 || n > 5000) return [];
  for (let i = 0; i < n; i++) {
    const b = arr + 1 + Number(wordAt(h, arr + 1 + i)) / 32;
    if (h.length < (b + 15) * 64) return out;
    const io = b + Number(wordAt(h, b + 12)) / 32, len = Number(wordAt(h, io));
    if (!Number.isSafeInteger(len) || len > 100 || h.length < (io + 1 + len) * 64) continue;
    out.push({ id: wordAt(h, b), bidder: addrAt(h, b + 1), token: addrAt(h, b + 2), quote: addrAt(h, b + 3), isNFT: wordAt(h, b + 4) === 1n, startTime: Number(wordAt(h, b + 5)), duration: Number(wordAt(h, b + 6)),
      startPrice: wordAt(h, b + 7), endPrice: wordAt(h, b + 8), locked: wordAt(h, b + 9), initial: wordAt(h, b + 10), remaining: wordAt(h, b + 11),
      ids: Array.from({ length: len }, (_, k) => wordAt(h, io + 1 + k)), price: wordAt(h, b + 13), takeable: wordAt(h, b + 14) === 1n });
  }
  return out;
}

// ── the climb and what a card pays, as the board computes them ──
export function priceAt(b, now) {
  if (now <= b.startTime) return b.startPrice;
  const el = BigInt(now - b.startTime);
  if (el >= BigInt(b.duration)) return b.endPrice;
  return b.startPrice + ((b.endPrice - b.startPrice) * el) / BigInt(b.duration);
}
export const proceedsFor = (b, now, give = 1n) => (priceAt(b, now) * give) / b.initial;
// where a bid is on its way from the start price to the ceiling, for a picture: frac 0..1 of the time elapsed, and the seconds left
export function climbOf(o, now) {
  const total = Math.max(0, o.expiry - o.start), el = Math.max(0, Math.min(total, now - o.start));
  return { flat: o.endPrice === o.startPrice, frac: total > 0 ? el / total : 1, left: Math.max(0, o.expiry - now), total };
}
export const isLive = (b, now) => b.bidder !== ZERO && b.remaining > 0n && now >= b.startTime && now < b.startTime + b.duration;

// A bid as the shop shows it: the payment is TAC or ETH (the board pays ETH bids as WETH), the card is of a collection the shop sells.
function shown(b, now, { tac, sells }) {
  if (!b.isNFT || !isLive(b, now) || !sells(b.token)) return null;
  const q = lc(b.quote), eth = q === lc(WETH);
  if (!eth && q !== lc(tac)) return null;
  const pays = proceedsFor(b, now);
  return pays > 0n ? { id: b.id, bidder: b.bidder, collection: b.token, eth, pays, startPrice: b.startPrice, endPrice: b.endPrice, climbs: b.endPrice > b.startPrice, start: b.startTime, expiry: b.startTime + b.duration, remaining: b.remaining, ids: b.ids, anyId: b.ids.length === 0,
    startEach: b.startPrice / b.initial, endEach: b.endPrice / b.initial } : null;      // (the board's prices are for all the cards a bid wants: what one card is paid is its share)
}
// TAC offers first, then ETH ones (an amount of one is not an amount of the other), the best payment first within each, the older bid first among equals
const byPays = (a, b) => (a.eth !== b.eth ? (a.eth ? 1 : -1) : a.pays !== b.pays ? (a.pays > b.pays ? -1 : 1) : a.id < b.id ? -1 : 1);

// The offers a card can take: bids on its id, and floor bids on its collection, best payment first within each currency. `sells` says whether the shop sells a collection; `tac` is TAC's address.
export function offersFor(bids, { collection, tokenId, now, tac, sells }) {
  const id = BigInt(tokenId), c = lc(collection);
  return (bids || []).filter((b) => lc(b.token) === c && (b.ids.length === 0 || b.ids.includes(id))).map((b) => shown(b, now, { tac, sells })).filter(Boolean).sort(byPays);
}
// The best floor bid (any card) of each collection, by currency: { [collection]: { tac: offer|null, eth: offer|null } }
export function floorBest(bids, { now, tac, sells }) {
  const out = {};
  for (const b of bids || []) {
    if (b.ids.length) continue;
    const o = shown(b, now, { tac, sells });
    if (!o) continue;
    const slot = (out[lc(o.collection)] ||= { tac: null, eth: null }), k = o.eth ? 'eth' : 'tac';
    if (!slot[k] || byPays(o, slot[k]) < 0) slot[k] = o;
  }
  return out;
}
// Every floor bid standing on one collection, best payment first within each currency: the buying side of its order book
export const floorOffers = (bids, collection, { now, tac, sells }) => (bids || []).filter((b) => b.ids.length === 0 && lc(b.token) === lc(collection)).map((b) => shown(b, now, { tac, sells })).filter(Boolean).sort(byPays);
// Every live bid on anything the shop sells, a collection's floor bids and the bids naming one NFT alike (a `.wei` name is offered for by its id, never as "any name")
export const liveOffers = (bids, { now, tac, sells }) => (bids || []).map((b) => shown(b, now, { tac, sells })).filter(Boolean).sort(byPays);
// What a wallet has open: its own bids not yet closed, newest first. An ended one stays here: the board keeps its escrow until the bidder cancels it (or someone sweeps it).
export const mineOpen = (bids, who, now) => (bids || []).filter((b) => b.isNFT && lc(b.bidder) === lc(who) && b.bidder !== ZERO && b.remaining > 0n).sort((a, b) => (a.id < b.id ? 1 : -1));

// ── making one ──
// `tokenId` null: a floor bid (any card of the collection); otherwise that card. `eth`: paid in ETH (the board wraps it). Prices are in wei and whole units of 1e10, the ceiling
// at least the start, both within the board's 96 bits; the bid runs `seconds`. -> { terms, escrow } or { error }
export function offerTerms({ collection, tokenId = null, eth = false, tac, startPrice, endPrice = null, seconds, now = 0 }) {
  const sp = BigInt(startPrice || 0), ep = BigInt(endPrice ?? startPrice ?? 0);
  if (sp <= 0n) return { error: 'Name a price.' };
  if (ep < sp) return { error: 'The most it climbs to must be at least where it starts.' };
  if (ep > MAX_U96) return { error: 'That is more than an offer can hold.' };
  if (sp % 10n ** 10n !== 0n || ep % 10n ** 10n !== 0n) return { error: 'Prices are in whole units of 0.00000001.' };
  if (!(seconds >= 3600 && seconds <= 30 * 86400)) return { error: 'An offer runs for between an hour and thirty days.' };
  if (tokenId !== null && !/^\d{1,78}$/.test(String(tokenId))) return { error: 'That is not a card.' };
  return { terms: { token: collection, quote: eth ? ZERO : tac, want: 1n, startPrice: sp, endPrice: ep, startTime: 0n, duration: BigInt(seconds), isNFT: true, ids: tokenId === null ? [] : [BigInt(tokenId)] }, escrow: ep, startsAt: now };
}
