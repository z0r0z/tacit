// What the portfolio's gallery shows beside each of a wallet's NFTs (GET /nft/holdings?all=1), put together from what the API already keeps, so the page asks one thing once: a .wei or
// .gwei name and when it runs out, the address a vanity token stands for, its rarity rank, the price it is listed at, and the lowest price of its kind in the shop. A part that could not
// be read is left out, and the NFT is still shown.
import { kindOf, tokenURIData, getTokenDataData, computeAddressData, decodeAddress, decodeString } from '../../dapp/shop/cards.js';
import { cardMeta } from './nft-meta.js';
import { readMany } from './nft-reconcile.js';

const RANKED = new Set(['zombi', 'zorgified', 'zorgz', 'milady', 'aeon']);
const more = (v) => typeof v === 'string' && /^\d+$/.test(v) && BigInt(v) > 0n;
const least = (a, b) => (!more(b) ? a : !more(a) || BigInt(b) < BigInt(a) ? b : a);

// rpc(method, params); cards [{ collection, tokenId }] all held by `owner`; ranks(group, ids) -> { n, ranks } | null; listings: the shop's live ones, or null
// -> the same cards, each with its `kind`, and `name`, `expires` (seconds), `address`, `rank` and `of`, `sale` ({ tac?, eth? } in wei) where known. At most `most` names and addresses are read.
export async function galleryCards({ rpc, cards, owner, ranks = async () => null, listings = null, most = 1000 }) {
  const who = String(owner).toLowerCase(), out = cards.map((c) => ({ collection: c.collection, tokenId: String(c.tokenId), kind: kindOf(c.collection, c.tokenId) }));
  const of = (...kinds) => out.filter((c) => kinds.includes(c.kind));
  const names = of('wns', 'gns').slice(0, most), places = of('vanity').slice(0, most);

  const read = async () => {
    const calls = [...names.map((c) => ({ to: c.collection, data: tokenURIData(c.tokenId) })), ...places.map((c) => ({ to: c.collection, data: getTokenDataData(c.tokenId) }))];
    if (!calls.length) return;
    const got = await readMany(rpc, calls, 100), next = [];
    names.forEach((c, i) => {
      const m = got[i] ? cardMeta(decodeString(got[i])) : null, e = Number(m?.attributes.find((a) => a.trait_type === 'Expires')?.value);
      if (m?.name && m.name.endsWith(c.kind === 'wns' ? '.wei' : '.gwei')) c.name = m.name;
      if (e > 0) c.expires = e;
    });
    // a vanity token's nonce says which of its addresses it stands for; one the market does not know answers that it is not minted
    places.forEach((c, i) => { const h = String(got[names.length + i] || '').slice(2); if (h.length >= 128 && BigInt('0x' + h.slice(0, 64)) === 1n) next.push([c, BigInt('0x' + h.slice(64, 128))]); });
    const at = next.length ? await readMany(rpc, next.map(([c, nonce]) => ({ to: c.collection, data: computeAddressData(c.tokenId, nonce) })), 100) : [];
    next.forEach(([c], i) => { const a = at[i] && decodeAddress(at[i]); if (a) c.address = a; });
  };
  const rank = async () => {
    for (const g of new Set(out.map((c) => c.kind).filter((k) => RANKED.has(k)))) {
      const mine = of(g), r = await ranks(g, mine.map((c) => c.tokenId));
      if (r) for (const c of mine) if (r.ranks[c.tokenId] != null) { c.rank = Number(r.ranks[c.tokenId]); c.of = Number(r.n); }
    }
  };
  await Promise.all([read().catch(() => {}), rank().catch(() => {})]);

  const at = new Map(out.map((c) => [`${c.collection.toLowerCase()}:${c.tokenId}`, c]));
  for (const l of Array.isArray(listings) ? listings : []) {
    const c = String(l.seller).toLowerCase() === who ? at.get(`${String(l.collection).toLowerCase()}:${l.tokenId}`) : null;
    if (!c) continue;
    const tac = least(c.sale?.tac, l.priceTac), eth = least(c.sale?.eth, l.priceEth);
    if (tac || eth) c.sale = { ...(tac ? { tac } : {}), ...(eth ? { eth } : {}) };
  }
  return out;
}

// The lowest price others ask for each kind in `cards`, from the same listings: { kind: { tac?, eth? } } in wei, without the kinds nobody else sells. (The wallet's own price is left out: what it asks
// for one of its NFTs does not say what the others would fetch.)
export function galleryFloors(listings, cards, owner) {
  const who = String(owner).toLowerCase(), held = new Set(cards.map((c) => c.kind)), out = {};
  for (const l of Array.isArray(listings) ? listings : []) {
    const kind = String(l.seller).toLowerCase() === who ? null : kindOf(l.collection, l.tokenId);
    if (!held.has(kind)) continue;
    const tac = least(out[kind]?.tac, l.priceTac), eth = least(out[kind]?.eth, l.priceEth);
    if (more(tac) || more(eth)) out[kind] = { ...(more(tac) ? { tac } : {}), ...(more(eth) ? { eth } : {}) };
  }
  return out;
}
