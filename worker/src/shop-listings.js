// What is for sale on TacitShop, ready to buy: the shop's Listed / Sold / Called / CalledBelow events folded by the page's own `foldCards` (dapp/shop/cards.js, so the page and
// this endpoint cannot disagree) and each live listing checked against the chain (the seller still holds the card, the shop is still approved for the collection, the listing
// is not done). The cron keeps the folded logs; a request reads a copy that is checked again at most every `checkEvery` ms. Only events the shop emitted are kept (a listing
// is posted only after the shop checked its signature), and nothing about a buyer is in any of them.
//
//   KV: shop:listings = { block, shop, logs: [{ topics, data, blockNumber, logIndex }] }   (the last block taken in, the shops it covers, the live Listed logs, and each seller's highest
//                       CalledBelow). A copy of other shops than the ones read now is dropped rather than carried on from: a shop added later opened at a block the copy is already past,
//                       so resuming would skip every event of its between.
import { foldCards, CARD_TOPICS, CARD_TOPICS_ALL, CARDS_SCAN_VERSION, validCardsScan, ownerOfData, isApprovedForAllData, doneData, decodeAddress, decodeBool, sameAddress,
  listingVersion, shopOf, isListedTopic, scanShops } from '../../dapp/shop/cards.js';
import { encodeBatch, decodeBatch, MULTICALL3 } from '../../dapp/trade/batch.js';

const hex = (n) => '0x' + n.toString(16);
const num = (x) => Number(BigInt(x));
const TOPICS = CARD_TOPICS_ALL;          // both shops': each log says by its own topic which shop's listing layout it holds

// A log kept as little as the fold needs.
const slim = (l) => ({ address: l.address, topics: l.topics, data: l.data, blockNumber: l.blockNumber, logIndex: l.logIndex });

// The logs worth keeping after `all` (everything so far): each live listing's Listed log and each seller's highest floor. A sold, called back, expired or floored listing is
// dropped for good (the shop never lets a done listing be posted again), so the state stays the size of the shelf.
export function prune(logs, now = Math.floor(Date.now() / 1000)) {
  const live = foldCards(logs, now, { all: true });
  const keepIds = new Set(live.map((x) => x.id));
  const floors = new Map();
  for (const l of logs) {
    if (l.topics?.[0] !== CARD_TOPICS.calledBelow || !l.topics[1]) continue;
    // a nonce called back at one shop is that shop's own: keyed by the shop as well as the seller
    const who = `${String(l.address || '').toLowerCase()}|0x${l.topics[1].replace(/^0x/, '').slice(-40)}`, n = BigInt(l.data);
    if (!floors.has(who) || n > floors.get(who).n) floors.set(who, { n, l });
  }
  const out = [];
  for (const l of logs) {
    if (isListedTopic(l.topics?.[0]) && keepIds.has('0x' + l.topics[1].replace(/^0x/, '').padStart(64, '0'))) out.push(slim(l));
  }
  for (const { l } of floors.values()) out.push(slim(l));
  return out;
}

const row = (x) => {
  const L = x.listing;
  return { id: x.id, collection: L.collection.toLowerCase(), tokenId: L.tokenId.toString(), seller: L.seller.toLowerCase(), priceTac: L.priceTac.toString(), priceEth: L.priceEth.toString(),
    tacCommit: L.tacCommit, ethCommit: L.ethCommit, payTo: L.payTo.toLowerCase(), expiry: L.expiry.toString(), nonce: L.nonce.toString(), sig: x.sig, block: x.block,
    // a royalty listing says so, with the shop it is for and the two rates it signed: the page holds a row to them and drops one that does not agree
    ...(listingVersion(L) === '2' ? { version: '2', shop: (x.shop || shopOf('2')).toLowerCase(), feeBps: Number(L.feeBps), royaltyBps: Number(L.royaltyBps) } : {}) };
};

// rpc(method, params) -> result; `shop` = the shop, or a list of them when more than one is open (both are read in one filter and folded onto one shelf, exactly as the page
// does it); fromBlock = the earliest of their deploy blocks.
export function makeShopListings({ kv, rpc, pin = null, shop, fromBlock, confirm = 3, logSpan = 20000, checkEvery = 30000, staleFor = 180000, persistLag = 300, now = () => Date.now(), log = () => {} }) {
  const shops = (Array.isArray(shop) ? shop : [shop]).filter(Boolean).map((a) => String(a).toLowerCase());
  const address = shops.length > 1 ? shops : shops[0];
  let st = null, running = null, checked = null, checking = null, loadedAt = -Infinity, savedBlock = -1;
  // The state is read from the KV at most every `checkEvery`, and only taken over when another isolate's pass is ahead of this one's.
  const load = async (force = false) => {
    if (st && !force && now() - loadedAt < checkEvery) return st;
    let k = null;
    try { k = JSON.parse((await kv.get('shop:listings')) || 'null'); } catch { k = null; }
    // a copy says which shops it covers; one from before that field (one shop was read then) is taken only while one shop is read now
    if (k && String(k.shop || (shops.length === 1 ? scanShops(shops) : '?')) !== scanShops(shops)) k = null;   // other shops than these: read them again from the first of their blocks
    if (k && (!st || k.block > st.block)) { st = k; savedBlock = k.block; }
    loadedAt = now();
    return st;
  };

  async function pass() {
    const r = pin ? await pin() : rpc;
    const head = num(await r('eth_blockNumber', [])) - confirm;
    let s = (await load(true)) || { block: fromBlock - 1, logs: [] };
    while (s.block < head) {
      const from = s.block + 1, to = Math.min(head, s.block + logSpan);
      let got;
      try { got = await r('eth_getLogs', [{ address, fromBlock: hex(from), toBlock: hex(to), topics: [TOPICS] }]); }
      catch (e) { log(`shop listings: logs ${from}-${to} not given (${String(e.message || e).slice(0, 100)}); next tick`); break; }
      if (!Array.isArray(got)) { log('shop listings: logs not a list; next tick'); break; }
      const fresh = got.filter((l) => l && !l.removed && shops.includes(String(l.address).toLowerCase()) && TOPICS.includes(l.topics?.[0]));
      const seen = new Set(s.logs.map((l) => `${num(l.blockNumber)}:${num(l.logIndex)}`));
      const added = fresh.filter((l) => !seen.has(`${num(l.blockNumber)}:${num(l.logIndex)}`)).map(slim);
      const merged = [...s.logs, ...added];
      const kept = prune(merged, Math.floor(now() / 1000));
      // the shelf is written when it changed, or when the block it was read to is `persistLag` blocks behind (the blocks in between are read again after a restart: cheap, and the
      // logs are de-duplicated); not on every tick
      const changed = added.length > 0 || kept.length !== s.logs.length;
      s = { block: to, shop: scanShops(shops), logs: kept };
      st = s;
      if (changed || to - savedBlock >= persistLag || savedBlock < 0) { await kv.put('shop:listings', JSON.stringify(s)); savedBlock = to; }
    }
    return s;
  }

  // Live listings against the chain, in Multicall3 batches of 300: still the seller's card, the shop still approved for the collection, not done.
  async function check(s) {
    const r = pin ? await pin() : rpc;
    const folded = foldCards(s.logs, Math.floor(now() / 1000));
    // one approval question per (collection, seller), however many cards that seller has listed
    const calls = [], appr = new Map(), at = [];
    for (const x of folded) {
      // the approval a listing needs is for ITS shop, and whether it is done is that shop's own state
      const at2 = (x.shop || shops[0]).toLowerCase(), k = `${x.listing.collection.toLowerCase()}:${x.listing.seller.toLowerCase()}:${at2}`;
      if (!appr.has(k)) { appr.set(k, calls.length); calls.push({ to: x.listing.collection, data: isApprovedForAllData(x.listing.seller, at2) }); }
      at.push([calls.length, appr.get(k)]);
      calls.push({ to: x.listing.collection, data: ownerOfData(x.listing.tokenId) }, { to: at2, data: doneData(x.id) });
    }
    const out = [];
    for (let i = 0; i < calls.length; i += 300) {
      const n = Math.min(300, calls.length - i);
      out.push(...decodeBatch(await r('eth_call', [{ to: MULTICALL3, data: encodeBatch(calls.slice(i, i + n)) }, 'latest']), n));
    }
    const good = folded.filter((x, i) => sameAddress(decodeAddress(out[at[i][0]]), x.listing.seller) && decodeBool(out[at[i][1]]) === true && decodeBool(out[at[i][0] + 1]) === false);
    return { at: now(), block: s.block, events: eventsOf(s), listings: good.map(row).sort((a, b) => b.block - a.block || (a.id < b.id ? -1 : 1)) };
  }

  async function fresh() {
    const s = await load();
    if (!s) return null;
    if (checked && checked.block === s.block && now() - checked.at < checkEvery) return checked;
    if (!checking) checking = check(s).then((c) => (checked = c)).catch((e) => { log(`shop listings: check failed (${String(e.message || e).slice(0, 100)})`); return checked; }).finally(() => { checking = null; });
    return checking;
  }

  // The whole shelf for a page opening: the last check if it is at most `staleFor` old and nothing has happened in the shop since, with a newer one made behind the answer. (A new listing or a sale is
  // checked at once. A question about one NFT or one seller waits for its own, and a
  // page confirms what it was given against the chain.)
  const eventsOf = (s) => `${s.logs.length}:${s.logs.at(-1)?.blockNumber}:${s.logs.at(-1)?.logIndex}`;
  async function soon() {
    const s = await load();
    if (!s || !checked || checked.events !== eventsOf(s) || now() - checked.at > staleFor) return fresh();
    const had = checked; fresh().catch(() => {});
    return had;
  }

  return {
    // one pass over the new blocks; a pass already running is joined
    tick() { return (running ||= pass().finally(() => { running = null; })); },
    // The folded events as the page's own scan (dapp/shop/cards.js: cardsScan, validCardsScan), so a first visit starts from them and reads only the blocks after `to` from a public node, and
    // not every event since the shop was deployed. Nothing is checked against the chain here (the page checks each listing before it shows it, and a buy asks the shop). null before the first
    // pass, or when the state is not one the page would take.
    async scan() {
      const s = await load();
      if (!s) return null;
      const out = { v: CARDS_SCAN_VERSION, shop: scanShops(shops), from: fromBlock, to: s.block, logs: s.logs.map(slim) };
      return validCardsScan(out, shops, fromBlock, { rewind: 0 }) ? out : null;
    },
    // The whole validated shelf as the last check made it (`{ at (ms), block, listings: [row] }`, rows carry the seller and the signature; callers must not change them), or null before the first pass.
    validated() { return fresh(); },
    // -> { block, checkedAt, listings, next } or null before the first pass. `c` collection, `seller`, `id` a token id; `limit` 1..500; `cursor` an offset from `next`.
    // A check that failed serves the last good one; none yet: null.
    async view({ c = null, seller = null, id = null, limit = 50, cursor = 0 } = {}) {
      const v = await (c || seller || id != null ? fresh() : soon());
      if (!v) return null;
      const lc = c ? String(c).toLowerCase() : null, ls = seller ? String(seller).toLowerCase() : null, want = id != null ? String(BigInt(id)) : null;
      const all = v.listings.filter((x) => (!lc || x.collection === lc) && (!ls || x.seller === ls) && (want == null || x.tokenId === want));
      const at = Math.max(0, Math.floor(Number(cursor)) || 0), n = Math.max(1, Math.min(500, Math.floor(Number(limit)) || 50));
      const page = all.slice(at, at + n);      // (with the block each was listed in: a page orders equal prices by it, and would order them again once it had read the chain)
      return { block: v.block, checkedAt: Math.floor(v.at / 1000), total: all.length, listings: page, next: at + n < all.length ? String(at + n) : null };
    },
  };
}
