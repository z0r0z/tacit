// The order board for the private buys of both shops (contracts/src/TacitShop.sol and TacitShopV2.sol, dapp/shop/cards-app.js). A buyer paying from a shielded balance pays an order's box
// from the pool (or the Tacit chain, or Starfish) and posts { listing, sig, order } here; the settle relay reads the board, sends `fill` once the box holds the price (or
// `refund` once the order can no longer fill), and the order leaves the board when the chain shows it finished (orderFinished). It holds no secret: the listing is signed by
// its seller, and an order only says which box pays for which card and where it goes, which `fill` makes public anyway. The shop is the authority: the relay
// simulates before it sends.
//
// Storage (KV): shop:order:<key> (the entry, kept until a week past the order's deadline, the time a refund has) and shop:index (a list of { id, at, until, c }
// newest last, capped). <key> is keccak256(abi.encode(order)), the salt of the order's box. The list is served in turns, one order per client per turn.
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { takeTurns, recoverSigner, updateList } from './gas-relay-queue.js';

export const SHOP_BOARD = { maxOrders: 300, minTtlSecs: 300, maxTtlSecs: 7 * 86400, keepSecs: 7 * 86400, perClientPerHour: 20, livePerClient: 6 };
const H = /^0x[0-9a-fA-F]{64}$/, A = /^0x[0-9a-fA-F]{40}$/, NUM = /^\d{1,78}$/, SIG = /^0x([0-9a-fA-F]{2}){65,2048}$/;
const enc = (s) => new TextEncoder().encode(s);
const k = (...p) => keccak_256(concatBytes(...p));
const word = (x) => { const b = new Uint8Array(32); let n = BigInt(x); for (let i = 31; i >= 0; i--) { b[i] = Number(n & 0xffn); n >>= 8n; } return b; };
const addrWord = (a) => { const b = new Uint8Array(32); b.set(hexToBytes(a.slice(2)), 12); return b; };
const b32 = (h) => hexToBytes(h.slice(2));
const lc = (x) => String(x).toLowerCase();

const LISTING_TYPEHASH = k(enc('Listing(address collection,uint256 tokenId,address seller,uint256 priceTac,uint256 priceEth,bytes32 tacCommit,bytes32 ethCommit,address payTo,uint64 expiry,uint256 nonce)'));
// The royalty shop's listing (contracts/src/TacitShopV2.sol) says two more things, the fee rate and the royalty share the sale pays, and is signed under that shop's own domain (version 2).
// Which shop an entry is for is read off its listing; the order and its box are the same at both.
const LISTING_V2_TYPEHASH = k(enc('Listing(address collection,uint256 tokenId,address seller,uint256 priceTac,uint256 priceEth,bytes32 tacCommit,bytes32 ethCommit,address payTo,uint64 expiry,uint256 nonce,uint16 feeBps,uint16 royaltyBps)'));
export const isRoyaltyListing = (l) => l?.royaltyBps != null;
// Whether an order is finished, by what the chain shows of its box: empty, and either taken from already (a fill or a refund made the box's contract) or past its
// deadline. An empty box never taken from is not finished just because its listing has ended: a payment already on its way (a Starfish block takes minutes) can
// still land in it, and only an order still on the board is paid back by the relay.
export const orderFinished = ({ empty, collected, deadline }, now) => !!empty && (!!collected || Number(deadline) < now);
const DOMAIN_TYPEHASH = k(enc('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'));

// The listing's id, as its shop computes it (its EIP-712 digest under the shop's domain).
export function listingId(l, shop, chainId = 1) {
  const v2 = isRoyaltyListing(l), domain = k(DOMAIN_TYPEHASH, k(enc('TacitShop')), k(enc(v2 ? '2' : '1')), word(chainId), addrWord(shop));
  const struct = k(v2 ? LISTING_V2_TYPEHASH : LISTING_TYPEHASH, addrWord(l.collection), word(l.tokenId), addrWord(l.seller), word(l.priceTac), word(l.priceEth), b32(l.tacCommit), b32(l.ethCommit),
    addrWord(l.payTo), word(l.expiry), word(l.nonce), ...(v2 ? [word(l.feeBps), word(l.royaltyBps)] : []));
  return '0x' + bytesToHex(k(Uint8Array.of(0x19, 0x01), domain, struct));
}
// The order's key: keccak256(abi.encode(order)), the salt of its box.
export function orderKey(o) {
  return '0x' + bytesToHex(k(b32(o.listing), addrWord(o.recipient), word(o.eth ? 1 : 0), word(o.pay), b32(o.refundCommit), addrWord(o.refundTo), word(o.deadline)));
}

// What is wrong with a posted entry, or null. Only the shape and what costs nothing to check: the shop decides the rest when the relay simulates.
export function checkShopEntry(x, { shop: first, shopV2 = null, chainId = 1, now = Math.floor(Date.now() / 1000), cfg = SHOP_BOARD } = {}) {
  if (!x || typeof x !== 'object') return 'no entry';
  const { listing: l, sig, order: o } = x;
  if (!l || typeof l !== 'object' || !o || typeof o !== 'object') return 'a listing and an order are required';
  for (const f of ['collection', 'seller', 'payTo']) if (!A.test(String(l[f] ?? ''))) return `listing.${f} is not an address`;
  for (const f of ['tokenId', 'priceTac', 'priceEth', 'expiry', 'nonce']) if (!NUM.test(String(l[f] ?? ''))) return `listing.${f} is not a number`;
  for (const f of ['tacCommit', 'ethCommit']) if (!H.test(String(l[f] ?? ''))) return `listing.${f} is not 32 bytes`;
  if (isRoyaltyListing(l)) for (const f of ['feeBps', 'royaltyBps']) if (!/^\d{1,5}$/.test(String(l[f] ?? '')) || Number(l[f]) > 10000) return `listing.${f} is not a rate`;
  const shop = isRoyaltyListing(l) ? shopV2 : first;
  if (!shop) return 'the shop this listing is for takes no private orders here';
  if (!SIG.test(String(sig ?? ''))) return 'the signature is not one';
  for (const f of ['recipient', 'refundTo']) if (!A.test(String(o[f] ?? ''))) return `order.${f} is not an address`;
  for (const f of ['listing', 'refundCommit']) if (!H.test(String(o[f] ?? ''))) return `order.${f} is not 32 bytes`;
  for (const f of ['pay', 'deadline']) if (!NUM.test(String(o[f] ?? ''))) return `order.${f} is not a number`;
  if (typeof o.eth !== 'boolean') return 'order.eth must be true or false';
  if (/^0x0{40}$/i.test(o.recipient) || /^0x0{40}$/i.test(o.refundTo)) return 'the order names no address';
  for (const s of [first, shopV2]) if (s && (lc(o.recipient) === lc(s) || lc(o.refundTo) === lc(s))) return 'the order cannot pay the shop';
  const price = BigInt(o.eth ? l.priceEth : l.priceTac);
  if (price === 0n || BigInt(o.pay) !== price) return 'the order does not pay the listing\'s price';
  if (lc(o.listing) !== listingId(l, shop, chainId)) return 'the order is not for this listing';
  const d = Number(o.deadline);
  if (d < now + cfg.minTtlSecs || d > now + cfg.maxTtlSecs) return 'the order\'s deadline is out of range';
  if (BigInt(l.expiry) < BigInt(now)) return 'the listing has ended';
  return null;
}

// Whether `sig` is the seller's for the listing id `id`, as the shop's _sigOk reads it: a 65-byte r, s, v signature (v 27 or 28) that recovers to the
// seller, else, through `contractSig(seller, id, sig)` when given, the seller contract's ERC-1271 answer. true, false, or null when that answer could not be read.
export async function sellerSigned(seller, id, sig, contractSig = null) {
  const h = String(sig).replace(/^0x/, '');
  if (h.length === 130 && /^(1b|1c)$/i.test(h.slice(128))) {
    try { if (lc(recoverSigner(hexToBytes(id.slice(2)), h)) === lc(seller)) return true; } catch { /* not a key's signature */ }
  }
  return contractSig ? contractSig(lc(seller), lc(id), lc(sig)) : false;
}

// `contractSig(seller, id, sig)`, when given, reads a seller contract's ERC-1271 answer (true, false, or null when the chain could not be read).
export function makeShopBoard({ kv, shop, shopV2 = null, chainId = 1, cfg = SHOP_BOARD, now = () => Math.floor(Date.now() / 1000), contractSig = null } = {}) {
  const readIndex = async () => { const s = await kv.get('shop:index'); try { return JSON.parse(s || '[]') || []; } catch { return []; } };
  // the posting client's tag is kept only while its order can still fill (it limits how many live orders one client has); after the deadline it is dropped, so
  // what the board keeps for a refund cannot group one client's orders together
  const kept = (list) => list.slice(-cfg.maxOrders).map((e) => (e.c && e.until <= now() ? { ...e, c: null } : e));
  const live = (idx) => idx.filter((e) => e.until + cfg.keepSecs > now());
  return {
    // `client` is the posting client's keyed tag (never an address)
    async post(x, { client = null } = {}) {
      const why = checkShopEntry(x, { shop, shopV2, chainId, now: now(), cfg });
      if (why) return { ok: false, error: why };
      const signed = await sellerSigned(x.listing.seller, lc(x.order.listing), x.sig, contractSig);
      if (signed === null) return { ok: false, error: 'the seller\'s signature could not be checked, try again' };
      if (!signed) return { ok: false, error: 'the listing is not signed by its seller' };
      const id = orderKey(x.order), until = Number(x.order.deadline);
      if (await kv.get(`shop:order:${id}`)) return { ok: true, id, existing: true };
      // only the entry's own fields are kept, every number as a decimal string
      const L = x.listing, O = x.order, s = (v) => BigInt(v).toString();
      const stored = JSON.stringify({
        listing: { collection: lc(L.collection), tokenId: s(L.tokenId), seller: lc(L.seller), priceTac: s(L.priceTac), priceEth: s(L.priceEth), tacCommit: lc(L.tacCommit), ethCommit: lc(L.ethCommit), payTo: lc(L.payTo), expiry: s(L.expiry), nonce: s(L.nonce), ...(isRoyaltyListing(L) ? { feeBps: s(L.feeBps), royaltyBps: s(L.royaltyBps) } : {}) },
        sig: lc(x.sig), shop: lc(isRoyaltyListing(L) ? shopV2 : shop),
        order: { listing: lc(O.listing), recipient: lc(O.recipient), eth: O.eth, pay: s(O.pay), refundCommit: lc(O.refundCommit), refundTo: lc(O.refundTo), deadline: s(O.deadline) },
      });
      let res = null;
      await updateList(kv, 'shop:index', (list) => {
        const idx = live(list);
        if (idx.some((e) => e.id === id)) res = { ok: true, id, existing: true };
        else if (idx.length >= cfg.maxOrders) res = { ok: false, error: 'the board is full, try again shortly' };
        else if (client && idx.filter((e) => e.c === client && e.until > now()).length >= cfg.livePerClient) res = { ok: false, error: 'you have as many orders waiting as the board holds for one client, try again shortly' };
        else { idx.push({ id, at: now(), until, c: client || null }); res = { ok: true, id }; }
        return kept(idx);
      });
      if (res.ok && !res.existing) await kv.put(`shop:order:${id}`, stored, { expirationTtl: Math.max(60, until - now() + cfg.keepSecs) });
      return res;
    },
    async list(limit = 20) {
      const idx = takeTurns(live(await readIndex()), limit), out = [];
      for (const e of idx) { const s = await kv.get(`shop:order:${e.id}`); if (s) { try { out.push({ id: e.id, ...JSON.parse(s) }); } catch { /* skip */ } } }
      return out;
    },
    async get(id) { const s = await kv.get(`shop:order:${lc(id)}`); try { return s ? { id: lc(id), ...JSON.parse(s) } : null; } catch { return null; } },
    async remove(id) {
      id = lc(id);
      await kv.delete(`shop:order:${id}`);
      await updateList(kv, 'shop:index', (list) => kept(list.filter((e) => e.id !== id)));
      return { ok: true };
    },
  };
}
