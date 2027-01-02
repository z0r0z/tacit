// The shop's cards (contracts/src/TacitShop.sol): Zombi, the Zorgified Zombis made by transmutation (the same contract, ids from 1,000,000) and zOrgz, sold by their
// holders for TAC or ETH. A seller signs a listing (EIP-712) and posts it to the shop, which keeps it as an event; a buyer pays in one transaction and the card moves
// from the seller's wallet in that same transaction. The shelf is read from the shop's events and each card is checked against its collection before anyone pays.
// Nothing here touches the page or the wallet: the words, the calldata and the arithmetic, so a test can check each against the contract.

// The shop (TacitShop, CREATE3 through CreateX from the Tacit deployer, tx 0xd18917eeb7391410a8156b4e42592c6d34aa3c2160f31b26dd590d4b33deffdb).
export const CARDS_SHOP = '0x0000000000013c24454e1172517f8aea9856711f';
export const CARDS_FROM_BLOCK = 26526996;         // the block the shop was deployed in: its events start there
// The royalty shop (TacitShopV2, the same code plus a royalty and a settable fee rate; CREATE3 through CreateX from the Tacit deployer, tx
// 0x91cba92791c60f06472ca5bcec4c7cc495cca5663039da5f508d05c9d7a955b7). Both shops run side by side: the first keeps selling what it already holds
// listings for, and new listings go here. A listing signed for one can never be used on the other -- the EIP-712 domain versions differ ("1", "2").
export const CARDS_SHOP_V2 = '0x0000000049db6f5269312ebd5f6c0eb7589fd1ef';
export const CARDS_V2_FROM_BLOCK = 26682107;
// Every board a shelf is read from, newest first: the one a new listing is signed for is `BOARDS[0]`.
export const BOARDS = [
  { shop: CARDS_SHOP_V2, fromBlock: CARDS_V2_FROM_BLOCK, version: '2', royalties: true },
  { shop: CARDS_SHOP, fromBlock: CARDS_FROM_BLOCK, version: '1', royalties: false },
].filter((b) => b.shop);
export const boardOf = (shop) => BOARDS.find((b) => sameAddress(b.shop, shop)) || null;
// The shop a new listing is signed for: the newest open board. The others are read, not written to -- what is already on their shelves keeps selling.
export const SELL_BOARD = BOARDS[0] || null;
export const SCAN_FROM = BOARDS.length ? Math.min(...BOARDS.map((b) => b.fromBlock)) : 0;
// CardZap (contracts/src/CardZap.sol, reviewed, CREATE3 through CreateX from the Tacit deployer, Sourcify-verified): pays a TAC price with ETH in one transaction, the
// swap and the buy together. Unset (null), the page swaps through zRouter into the buyer's wallet and buys with the TAC instead.
export const CARD_ZAP = '0x000000000001968e12a4669d9929d7f95103b096';   // tx 0x3bbe0643a5bf86660e34f27acb1fa6e1dfdf64db5158a7a2b95894c3bd058f51
export const CARD_ZAP_V2 = '0x000000004d760092f71524c8a29b0659ba959170';   // the royalty shop's own zap: the same contract over its 12-field listing
// who holds which card, kept by tacit-api from our own node (worker/src/nft-holdings.js). A vault's is read from here; a wallet's own by the private route (dapp/own-nfts.js)
export const ART_API = 'https://api.tacit.finance/nft/art';   // a card's metadata, read once from its contract by the server and cached for a day
export const HOLDINGS_API = 'https://api.tacit.finance/nft/holdings';
// OpenRarity ranks (as OpenSea ranks cards: 1 is the rarest), worked out by tacit-api from each card's own traits; Zombis, Zorgified and zOrgz ranked apart
export const RARITY_API = 'https://api.tacit.finance/nft/rarity';
export const RARITY_GROUPS = ['zombi', 'zorgified', 'zorgz', 'milady'];
// The groups whose every card can be looked through, not only the ones for sale: their rank table names every card there is, and their pictures are on chain (a zOrg's is
// drawn from its number). Milady Maker is left out: its pictures are made small by our server from the collection's own, one at a time, which a walk through ten thousand
// would ask of it ten thousand times.
export const GALLERY_GROUPS = ['zombi', 'zorgified', 'zorgz'];
// rank r of n as a share (smaller is rarer), comparable across groups for sorting; Infinity when not ranked
export const rarityShare = (r, n) => (r > 0 && n > 0 ? r / n : Infinity);
export const ZOMBI = '0x000000000000765241e6295cd414deabd647a1a1';
export const ZORGZ = '0x00000000008835cef3e0d2333695f288ee6b63a6';
export const MILADY = '0x5Af0D9827E0c53E4799BB226655A1de152A425a5';        // Milady Maker: 10,000 cards, ids 0 to 9999, pictures on its own web server
export const AEON = '0xc374a204334d4edd4c6a62f0867c752d65e9579c';          // Project AEON: 3,333 cards, ids 1 to 3333, pictures pinned to IPFS
export const FACE = '0x000000EfFDC3c95de4385781007BB89467182050';          // FACE Contributors: the vanity-address sale's own cards (VanityTacSale), one for each address that bought, ids 1 up, pictures on chain
export const HABIT = '0xcbd7eee922ae52f536ac0589e0f8d768975e5649';        // Bad Habits: 1,000 nuns, ids 1 to 1000 (only the minted ones exist), pictures on chain
export const ZOMBI_FROM_BLOCK = 26522755;          // Project Zombi's deploy: its transmutations start there
export const HYBRID_OFFSET = 1000000n;            // a Zorgified Zombi's id is this plus the id of the zOrg it wears
export const UNIT = 10n ** 10n;                   // the pool's grain for TAC and ETH: every price is a whole number of these
export const FEE_BPS = 100n;                      // the FIRST shop's fee: 1% of each sale, fixed in it for good
// The royalty shop's rate is not fixed: its owner can change what it ASKS of a new listing (never above 5%), and every listing signs and pays the rate
// it was signed with, so a change reaches no listing already signed. Read `feeBps()` off the shop before signing one; this is only the deployed start.
export const FEE_BPS_V2_AT_DEPLOY = 50n;          // 0.5%
export const MAX_FEE_BPS = 500n;
export const MAX_ROYALTY_BPS = 1000n;
export const MAX_DECIMALS = 8;                    // what a price can say below the point (a whole number of UNIT)
export const COLLECTIONS = [
  { address: ZOMBI, key: 'zombi', name: 'Project Zombi', first: 1, last: 10000 },
  { address: ZORGZ, key: 'zorgz', name: 'zOrgz', first: 0, last: 9999 },
  { address: MILADY, key: 'milady', name: 'Milady Maker', first: 0, last: 9999 },
  { address: AEON, key: 'aeon', name: 'Project AEON', first: 1, last: 3333 },
  { address: FACE, key: 'face', name: 'FACE Contributors', first: 1, last: 1000 },   // (a scan for a holder's cards reads ids up to `last`; the holdings API reads the logs, so it finds any id)
  { address: HABIT, key: 'habit', name: 'Bad Habits', first: 1, last: 1000 },
];
// Collections that are never scanned by id (a holder's tokens come from tacit-api's list, each checked against the contract's own ownerOf): the vanity-address market (VanityMarket,
// philogy's CREATE3 address tokens: a token is the right to deploy any contract to one address, its picture drawn from the address itself), the two name services whose ids are
// 256-bit name hashes (WNS .wei, GNS .gwei: the picture and the name are in tokenURI on chain), and Normies (6,829 pixel people, the picture and traits on chain in tokenURI).
export const VANITY_MARKET = '0x000000000000b361194cfe6312EE3210d53C15AA';
export const NORMIES = '0x9eb6e2025b64f340691e424b7fe7022ffde12438';
export const WNS = '0x0000000000696760e15f265e828db644a0c242eb';            // Wei Name Service: .wei names, id = namehash
export const GNS = '0x9d51d507bc7264d4fe8ad1cf7fe191933a0a81d6';            // Gwei Name Service: .gwei names, id = namehash
export const WIDE = [{ address: VANITY_MARKET, key: 'vanity', name: 'Vanity addresses' }, { address: NORMIES, key: 'normies', name: 'Normies' },
  { address: WNS, key: 'wns', name: '.wei names' }, { address: GNS, key: 'gns', name: '.gwei names' }];
export const CARD_TOPICS = {
  listed: '0x994ee91d875bbbcd86345e050147e06ad32c80413116267269f5c813f74883fc',    // Listed(bytes32 indexed listing, address indexed collection, uint256 indexed tokenId, Listing l, bytes sig)
  sold: '0x355a0781c6b4df8ad26af209e2e9b083bc0f17116f577b338b2157ceb7305cc6',      // Sold(bytes32 indexed listing, address indexed collection, uint256 indexed tokenId, bytes32 order, address recipient, bool eth, uint256 price, uint256 fee, bool shielded)
  called: '0xc2368ee5963dcb4fc1cfc7433d5600952f1febe21b72311df060b8d4d403fba7',    // Called(bytes32 indexed listing)
  calledBelow: '0x49b6b41664915cf6ea95df5f5e0858de53d852c62ac51e63f682025b6a5ec87c', // CalledBelow(address indexed seller, uint256 nonce)
};
// The royalty shop's own topics. Its `Listing` carries two more words and its `Sold` two more fields, so the hash of each signature differs from the first shop's and
// a log says by its own topic which shop's listing layout it holds. `Called` and `CalledBelow` take no listing, so those two are the same words in both.
export const CARD_TOPICS_V2 = {
  listed: '0x21164b06cb6ad9784fd9482abd93fd990ad281632688268560af561f254c7254',    // Listed(bytes32,address,uint256,(…,uint16 feeBps,uint16 royaltyBps),bytes)
  sold: '0x19cf451f71edfb1c08dbeaa604bf378bc9eb3fb86cfd2227495bd479d37e3a97',      // Sold(…, uint256 fee, uint256 royalty, address royaltyTo, bool shielded)
  called: CARD_TOPICS.called,
  calledBelow: CARD_TOPICS.calledBelow,
};
// Every topic either shop writes, for one `eth_getLogs` filter over both.
export const CARD_TOPICS_ALL = [...new Set([...Object.values(CARD_TOPICS), ...Object.values(CARD_TOPICS_V2)])];
// Which shop's layout a log holds: '2' for the royalty shop's, '1' for the first shop's, null for neither.
export const topicVersion = (topic) => (topic === CARD_TOPICS_V2.listed || topic === CARD_TOPICS_V2.sold ? '2'
  : Object.values(CARD_TOPICS).includes(topic) ? '1' : null);
export const topicsOf = (version) => (String(version) === '2' ? CARD_TOPICS_V2 : CARD_TOPICS);
// Whether a topic is a Listed, at either shop (the one log that carries a listing).
export const isListedTopic = (topic) => topic === CARD_TOPICS.listed || topic === CARD_TOPICS_V2.listed;
export const TRANSMUTED = '0x3e648c46c06dc2b3dcf296da9794e939c1b8b1e055c4109f478010527361dca2';  // Project Zombi's Transmuted(address indexed owner, uint256 indexed zombiId, uint256 indexed zorgId, uint256 hybridId)
const SEL = {
  post: '0x1f215b02', buy: '0xe39f80ab', buyWithTac: '0x1ebd4866', fill: '0xfae4b389', cancel: '0x3cdc4632', cancelBelow: '0xf28ad83b',
  listingId: '0x975d17ca', boxOf: '0x91c4e808', done: '0x388a3cf5', minNonce: '0xaa99fa98',
  ownerOf: '0x6352211e', isApprovedForAll: '0xe985e9c5', setApprovalForAll: '0xa22cb465', tokenURI: '0xc87b56dd', balanceOf: '0x70a08231',
};
// The royalty shop's own selectors: every call that takes a listing is a different function there, because its listing carries two more words. The calls that take
// none -- a box, a nonce, a card -- are the same word at both shops, so only the six are listed here.
const SEL_V2 = {
  ...SEL,
  post: '0x072ee7b4', buy: '0x769ac888', buyWithTac: '0xba1fdc83', fill: '0x3144d460', cancel: '0x0f509722', listingId: '0x1f7c6c93',
  feeBps: '0x24a9d853', feeDue: '0x5cd1c615', royaltyOn: '0x190bd25d', royaltyDue: '0xfdc74bac',
};
const sel = (l) => (listingVersion(l) === '2' ? SEL_V2 : SEL);

const strip = (h) => String(h ?? '').replace(/^0x/i, '').toLowerCase();
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const addrWord = (a) => strip(a).padStart(64, '0');
const b32 = (h) => { const s = strip(h || '0x'); if (!/^[0-9a-f]{0,64}$/.test(s)) throw new Error('not 32 bytes'); return s.padStart(64, '0'); };
const tail = (hex) => { const d = strip(hex); return word(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0'); };
const num = (v) => { try { return Number(BigInt(v)); } catch { return NaN; } };
export const isAddress = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a));
// EIP-55: a mixed-case address must carry its checksum (a typed typo in one is caught); all lower or all upper case says nothing either way. `keccak` takes and
// returns bytes.
export function checksumOk(a, keccak) {
  const h = String(a).slice(2);
  if (!/^[0-9a-fA-F]{40}$/.test(h)) return false;
  if (h === h.toLowerCase() || h === h.toUpperCase()) return true;
  const d = Array.from(keccak(new TextEncoder().encode(h.toLowerCase())), (b) => b.toString(16).padStart(2, '0')).join('');
  for (let i = 0; i < 40; i++) { const c = h[i]; if (/[a-f]/i.test(c) && ((parseInt(d[i], 16) >= 8) !== (c === c.toUpperCase()))) return false; }
  return true;
}
export const isId = (h) => /^0x[0-9a-f]{64}$/.test(String(h));
export const sameAddress = (a, b) => isAddress(a) && isAddress(b) && a.toLowerCase() === b.toLowerCase();
export const collectionOf = (address) => COLLECTIONS.find((c) => sameAddress(c.address, address)) || WIDE.find((c) => sameAddress(c.address, address)) || null;

// ── a listing ──
// The struct the seller signs, in the shop's order. Prices are TAC wei and ETH wei (0: not sold for that); the two commitments are the pool notes the proceeds go to (zero: paid to
// `payTo` in public); `expiry` is a unix time; `nonce` lets a seller call back everything under a number at once.
export const LISTING_FIELDS = [['collection', 'address'], ['tokenId', 'uint256'], ['seller', 'address'], ['priceTac', 'uint256'], ['priceEth', 'uint256'], ['tacCommit', 'bytes32'],
  ['ethCommit', 'bytes32'], ['payTo', 'address'], ['expiry', 'uint64'], ['nonce', 'uint256']];
// The royalty shop's listing says two more things, and the shop holds a seller to both: `feeBps`, the fee rate the sale pays (it cannot sell while the shop asks more),
// and `royaltyBps`, the share of the price the collection's creator is paid (it cannot sell while the collection asks more). Both are fixed here and not read live at the
// sale, so what the seller is left with -- the amount their note is written for -- is settled by what they signed and can never be moved by anyone afterwards.
export const LISTING_FIELDS_V2 = [...LISTING_FIELDS, ['feeBps', 'uint16'], ['royaltyBps', 'uint16']];
// Which shop a listing is for: one that says a royalty rate is the royalty shop's. (A listing is never valid at the other: the two shops' EIP-712 domains differ.)
export const listingVersion = (l) => (l && l.royaltyBps !== undefined && l.royaltyBps !== null ? '2' : '1');
// The shops a private purchase (from shielded tETH, or TAC on the Tacit chain) can be made at, by their listings' version: the ones the settle relay hands cards over for. The page offers
// the private ways on their listings alone, so nobody opens a purchase the relay cannot finish.
export const PRIVATE_VERSIONS = ['1', '2'];
export const privateOpen = (l) => PRIVATE_VERSIONS.includes(listingVersion(l));
export const NEW_LISTINGS_PRIVATE = PRIVATE_VERSIONS.includes(SELL_BOARD?.version);
export const fieldsOf = (version) => (String(version) === '2' ? LISTING_FIELDS_V2 : LISTING_FIELDS);
export const shopOf = (version) => (String(version) === '2' ? CARDS_SHOP_V2 : CARDS_SHOP) || null;
export function listingWords(l) {
  const head = addrWord(l.collection) + word(l.tokenId) + addrWord(l.seller) + word(l.priceTac) + word(l.priceEth) + b32(l.tacCommit) + b32(l.ethCommit) + addrWord(l.payTo) + word(l.expiry) + word(l.nonce);
  return listingVersion(l) === '2' ? head + word(l.feeBps) + word(l.royaltyBps) : head;
}
// What the wallet is asked to sign: the shop's EIP-712 domain ("TacitShop", the shop's version) and the listing, every number as a decimal string. The version comes
// from the listing itself, so a royalty listing can never be signed for the first shop, nor the other way about.
export function listingTyped(l, shop = shopOf(listingVersion(l)), chainId = 1) {
  const message = {}, fields = fieldsOf(listingVersion(l));
  for (const [k, t] of fields) message[k] = t === 'address' ? String(l[k]).toLowerCase() : t === 'bytes32' ? '0x' + b32(l[k]) : BigInt(l[k]).toString();
  return {
    types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }],
      Listing: fields.map(([name, type]) => ({ name, type })) },
    primaryType: 'Listing', domain: { name: 'TacitShop', version: listingVersion(l), chainId, verifyingContract: String(shop).toLowerCase() }, message,
  };
}
// An order: what a private buyer pays a box for (the shop's `boxOf`). Kept here so the page can ask the shop where a box is; paying one is the private way to buy.
export function orderWords(o) {
  return b32(o.listing) + addrWord(o.recipient) + word(o.eth ? 1 : 0) + word(o.pay) + b32(o.refundCommit) + addrWord(o.refundTo) + word(o.deadline);
}

// ── calldata ──
// Where the signature starts in each call: the listing's own words, then the offset word itself, then whatever stands between it and the signature (the recipient, the
// permit, the order). Counted from the listing's field list, so the royalty shop's two extra words move every one of them without a number being written twice.
const sigAt = (l, after) => word((fieldsOf(listingVersion(l)).length + 1 + after) * 32);
export const listingIdData = (l) => sel(l).listingId + listingWords(l);
export const postData = (l, sig) => sel(l).post + listingWords(l) + sigAt(l, 0) + tail(sig);
export const buyData = (l, sig, to) => sel(l).buy + listingWords(l) + sigAt(l, 1) + addrWord(to) + tail(sig);
export const buyWithTacData = (l, sig, to, { deadline = 0, v = 0, r = '0x', s = '0x' } = {}) => sel(l).buyWithTac + listingWords(l) + sigAt(l, 5) + addrWord(to) + word(deadline) + word(v) + b32(r) + b32(s) + tail(sig);
export const fillData = (l, sig, o) => sel(l).fill + listingWords(l) + sigAt(l, 7) + orderWords(o) + tail(sig);
export const cancelData = (l) => sel(l).cancel + listingWords(l);
export const cancelBelowData = (nonce) => SEL.cancelBelow + word(nonce);
// The royalty shop's own reads, for the seller's side of a listing. Ask the shop, never work them out here: the two shares settle what the seller is left with, and a
// listing signed for any other amount than the shop's own arithmetic gives cannot be made good afterwards.
export const feeBpsData = () => SEL_V2.feeBps;                                                  // feeBps(): the rate the shop asks of a new listing, in hundredths of a percent
export const feeDueData = (price, bps) => SEL_V2.feeDue + word(price) + word(bps);              // feeDue(price, feeBps): what a listing at that rate pays
export const royaltyOnData = (collection, tokenId, price) => SEL_V2.royaltyOn + addrWord(collection) + word(tokenId) + word(price);   // royaltyOn(): who the collection names, and what it asks
export const royaltyDueData = (price, bps) => SEL_V2.royaltyDue + word(price) + word(bps);      // royaltyDue(price, royaltyBps): what a listing at that rate pays the creator
// royaltyOn's answer: the address the creator is paid at and the amount it asks (zero and zero when the collection names none, or answers nothing a shop can use).
export function decodeRoyalty(hexData) {
  const d = strip(hexData || '');
  if (d.length < 128) return null;
  const to = '0x' + d.slice(24, 64), amount = BigInt('0x' + d.slice(64, 128));
  return { to: to.toLowerCase(), amount };
}
// The royalty rate a listing must sign to cover what a collection asks on each of its prices: the smallest whole rate whose share, as the shop works it out, is at least
// the amount asked. Given each price with the amount the collection asks on it. null when no rate within the shop's ceiling would cover it (the card cannot be listed).
export function royaltyBpsFor(asks) {
  let bps = 0n;
  for (const { price, asked } of asks) {
    // what the shop compares against is the asked amount as IT reads it: rounded down to the grain, as royaltyOn already gives it. A fraction of a grain is asked of nobody.
    const p = BigInt(price || 0), raw = BigInt(asked || 0), a = raw - (raw % UNIT);
    if (p <= 0n || a <= 0n) continue;
    let want = (a * 10000n + p - 1n) / p;                        // the rate that price would need, rounded up
    while (want <= MAX_ROYALTY_BPS && shareOn(p, want) < a) want += 1n;   // the shop rounds its share down to the grain: a rate that lands short is raised
    if (want > MAX_ROYALTY_BPS) return null;
    if (want > bps) bps = want;
  }
  return bps;
}
export const boxOfData = (o) => SEL.boxOf + orderWords(o);
export const doneData = (id) => SEL.done + b32(id);
export const minNonceData = (who) => SEL.minNonce + addrWord(who);
export const ownerOfData = (id) => SEL.ownerOf + word(id);
export const isApprovedForAllData = (owner, op) => SEL.isApprovedForAll + addrWord(owner) + addrWord(op);
export const setApprovalForAllData = (op, yes = true) => SEL.setApprovalForAll + addrWord(op) + word(yes ? 1 : 0);
export const tokenURIData = (id) => SEL.tokenURI + word(id);
// The vanity market's own reads: a token's nonce (which of its addresses it stands for) and the address a salt and nonce give.
export const getTokenDataData = (id) => '0xb09afec1' + word(id);
export const computeAddressData = (id, nonce) => '0xe7139a09' + word(id) + word(nonce);
// Leading zero bits of an address: what a vanity address is priced and ranked by.
export function leadingZeroBits(address) {
  let bits = 0;
  for (const ch of String(address).replace(/^0x/, '').toLowerCase()) { const n = parseInt(ch, 16); if (!(n >= 0)) return 0; if (n === 0) bits += 4; else return bits + Math.clz32(n) - 28; }
  return bits;
}
// The card's picture, drawn from the address alone (no network): the address in four rows, its leading zeros in gold, and what they are worth. '' for anything that is not an address.
export function vanitySvg(address) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(address))) return '';
  const h = address.slice(2).toLowerCase(), zeros = h.match(/^0*/)[0].length, bits = leadingZeroBits(address);
  const rows = [0, 1, 2, 3].map((r) => {
    const part = h.slice(r * 10, r * 10 + 10), z = Math.max(0, Math.min(10, zeros - r * 10));
    return `<text x="22" y="${112 + r * 30}" font-family="ui-monospace,Menlo,Consolas,monospace" font-size="21" letter-spacing="1.5">${z ? `<tspan fill="#ffc533">${part.slice(0, z)}</tspan>` : ''}${z < 10 ? `<tspan fill="#f1eadb">${part.slice(z)}</tspan>` : ''}</text>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1b160c"/><stop offset="1" stop-color="#0c0a06"/></linearGradient></defs>`
    + `<rect width="256" height="256" fill="url(#g)"/><rect x="8" y="8" width="240" height="240" rx="14" fill="none" stroke="#ffc533" stroke-opacity=".35"/>`
    + `<text x="22" y="48" font-family="ui-monospace,Menlo,Consolas,monospace" font-size="11" letter-spacing="3" fill="#ffc533" fill-opacity=".8">VANITY ADDRESS</text>`
    + `<text x="22" y="86" font-family="ui-monospace,Menlo,Consolas,monospace" font-size="21" fill="#f1eadb" fill-opacity=".45">0x</text>${rows}`
    + `<text x="22" y="236" font-family="ui-monospace,Menlo,Consolas,monospace" font-size="12" fill="#f1eadb" fill-opacity=".7">${zeros} zeros · ${bits} bits</text></svg>`;
}
// The picture as an image address: UTF-8, percent-encoded (base64 of btoa would break the "·" in it).
export const vanityArtUrl = (address) => { const svg = vanitySvg(address); return svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : ''; };
export const nftBalanceData = (who) => SEL.balanceOf + addrWord(who);

// ── reading answers ──
export const decodeWord = (hex) => { const h = strip(hex || ''); return h.length >= 64 ? BigInt('0x' + h.slice(0, 64)) : null; };
export const decodeAddress = (hex) => { const h = strip(hex || ''); return h.length >= 64 ? '0x' + h.slice(24, 64) : null; };
export const decodeBool = (hex) => { const w = decodeWord(hex); return w === null ? null : w !== 0n; };
// an ABI string (tokenURI's answer)
export function decodeString(hex) {
  const h = strip(hex || '');
  if (h.length < 128) return null;
  const off = Number(BigInt('0x' + h.slice(0, 64))) * 2, len = Number(BigInt('0x' + h.slice(off, off + 64))) * 2, body = h.slice(off + 64, off + 64 + len);
  if (body.length !== len) return null;
  return new TextDecoder().decode(Uint8Array.from(body.match(/../g) || [], (b) => parseInt(b, 16)));
}
// A collection's tokenURI (a data: URL of JSON, base64 or plain) as { name, image, attributes }. Only a data: image is kept: the page shows nothing it would have to fetch.
export function parseTokenUri(uri) {
  try {
    const s = String(uri || '');
    let json;
    if (s.startsWith('data:application/json;base64,')) json = new TextDecoder().decode(Uint8Array.from(atob(s.slice(29)), (c) => c.charCodeAt(0)));
    else if (s.startsWith('data:application/json,')) json = decodeURIComponent(s.slice(22));
    else if (s.startsWith('data:application/json;utf8,')) json = s.slice(27);
    else return null;
    const m = JSON.parse(json);
    const image = typeof m.image === 'string' && /^data:image\/(svg\+xml|png|gif|webp)[;,]/.test(m.image) ? m.image : null;
    return { name: typeof m.name === 'string' ? m.name : null, image, description: typeof m.description === 'string' ? m.description.slice(0, 1000) : null, attributes: Array.isArray(m.attributes) ? m.attributes.filter((a) => a && typeof a === 'object').slice(0, 24) : [] };
  } catch { return null; }
}

// The shop a log was written by: its own address, which a node always gives. (Only a hand-made log has none; then the layout's own shop stands.)
const shopAddr = (log) => (/^0x[0-9a-fA-F]{40}$/.test(String(log?.address || '')) ? String(log.address).toLowerCase() : null);
// A seller's called-back nonce floor is the shop's own state, not the seller's: a nonce raised at one shop must not reach a listing at the other. Keyed by both. A log
// with no address of its own (only a hand-made one has none) counts as the first shop's, which is what decodeListed falls back to as well, so the two always agree.
const floorKey = (log, who) => `${shopAddr(log) || shopOf('1')}|${String(who).toLowerCase()}`;

// A Listed log's listing and signature (the data: the listing's words, the offset of the signature, its length and bytes). Which shop wrote it is read from the log's
// own first topic, so a shelf folded from both shops' logs keeps each listing in the layout its own shop holds it in -- and a listing carries the shop it is for.
export function decodeListed(log) {
  const t = Array.isArray(log?.topics) ? log.topics : [], d = strip(log?.data || '');
  const v = t[0] === CARD_TOPICS_V2.listed ? '2' : t[0] === CARD_TOPICS.listed ? '1' : null;
  const n = v === '2' ? 12 : 10;                                   // the listing's own words, before the signature's offset
  if (!v || t.length < 4 || d.length < 64 * (n + 2)) return null;
  const w = (i) => d.slice(64 * i, 64 * (i + 1)), big = (i) => BigInt('0x' + w(i)), addr = (i) => '0x' + w(i).slice(24);
  const l = { collection: addr(0), tokenId: big(1), seller: addr(2), priceTac: big(3), priceEth: big(4), tacCommit: '0x' + w(5), ethCommit: '0x' + w(6), payTo: addr(7), expiry: big(8), nonce: big(9) };
  if (v === '2') { l.feeBps = big(10); l.royaltyBps = big(11); }
  const off = Number(big(n)) * 2, len = Number(BigInt('0x' + d.slice(off, off + 64))) * 2, sig = d.slice(off + 64, off + 64 + len);
  if (sig.length !== len || len < 130) return null;
  if (v === '2' && (l.feeBps > MAX_FEE_BPS || l.royaltyBps > MAX_ROYALTY_BPS)) return null;   // neither rate can be above what the shop itself takes: no shop writes such a log
  // the indexed words must say what the data says: a log that does not agree with itself is not the shop's
  if (!sameAddress('0x' + strip(t[2]).slice(-40), l.collection) || BigInt(t[3]) !== l.tokenId) return null;
  const id = '0x' + strip(t[1]).padStart(64, '0');
  if (!/^0x[0-9a-f]{64}$/.test(id)) return null;
  return { id, listing: l, sig: '0x' + sig, version: v, shop: shopAddr(log) || shopOf(v) };
}

// An NFT vault's sale (contracts/src/NFTVaultSale.sol) asks less by the second. Each lower price is posted as a listing of its own, signed by the sale with bytes that begin with that
// price, which no wallet's signature does. All of them still sell, and anyone can post an older, dearer one again: of two of these the cheaper stands, whichever was posted last.
const falls = (x) => x.listing.priceEth > 0n && BigInt('0x' + strip(x.sig).slice(0, 64)) === x.listing.priceEth;
const replaces = (x, had) => (falls(x) && falls(had) ? x.listing.priceEth < had.listing.priceEth : x.block > had.block);

// The listing on the shelf `next` that took the place of `was`: the same card, from the same seller, at another price. Null when there is none, or `was` is still there.
export function listedAgain(was, next) {
  const a = was.listing;
  if (next.some((y) => y.id === was.id)) return null;
  return next.find(({ listing: b }) => b.tokenId === a.tokenId && sameAddress(b.collection, a.collection) && sameAddress(b.seller, a.seller)) || null;
}
// whether `to` can be paid in every currency `was` could, for no more
export const noDearer = (to, was) => ['priceTac', 'priceEth'].every((p) => was.listing[p] === 0n || (to.listing[p] > 0n && to.listing[p] <= was.listing[p]));

// The shelf from the shop's logs (its four topics, any order): a listing posted and not sold, called back or under its seller's raised nonce, and not past its
// expiry at `now` (unix seconds). Each id once; for one card the newest listing of its seller stands (of a falling price, the lowest). -> [{ id, listing, sig, block }]
// `all`: every live listing (a seller's older listings of a card included), for calling them back when it is listed again. Only the collections the shop
// sells here (Zombi, zOrgz) are kept: a listing of anything else is not shown.
export function foldCards(logs, now = Math.floor(Date.now() / 1000), { all = false } = {}) {
  const placed = [];
  for (const l of Array.isArray(logs) ? logs : []) {
    const at = l ? num(l.blockNumber) * 1e6 + num(l.logIndex) : NaN;
    if (Number.isFinite(at)) placed.push({ l, at });
  }
  const live = new Map(), gone = new Set(), floor = new Map();
  for (const { l } of placed.sort((a, b) => a.at - b.at)) {
    const t = Array.isArray(l.topics) ? l.topics : [];
    if (t[0] === CARD_TOPICS.listed || t[0] === CARD_TOPICS_V2.listed) {
      const x = decodeListed(l);
      if (x && !gone.has(x.id)) live.set(x.id, { ...x, block: num(l.blockNumber) });
    } else if ((t[0] === CARD_TOPICS.sold || t[0] === CARD_TOPICS_V2.sold || t[0] === CARD_TOPICS.called) && t[1]) {
      // a listing's id is its EIP-712 digest, and the two shops' domains differ, so one id is never both shops': the ids of either stand apart on their own
      const id = '0x' + strip(t[1]).padStart(64, '0');
      gone.add(id); live.delete(id);
    } else if (t[0] === CARD_TOPICS.calledBelow && t[1]) {
      const k = floorKey(l, '0x' + strip(t[1]).slice(-40)), n = decodeWord(l.data);
      if (n !== null) floor.set(k, n > (floor.get(k) ?? 0n) ? n : floor.get(k));
    }
  }
  const newest = new Map(), every = [];
  for (const x of live.values()) {
    const L = x.listing;
    if (!collectionOf(L.collection)) continue;
    if (L.expiry < BigInt(now) || L.nonce < (floor.get(`${x.shop}|${L.seller.toLowerCase()}`) ?? 0n)) continue;
    every.push(x);
    const card = `${L.collection.toLowerCase()}:${L.tokenId}:${L.seller.toLowerCase()}`, had = newest.get(card);
    if (!had || replaces(x, had)) newest.set(card, x);
  }
  return all ? every : [...newest.values()];
}

// The shop's events, kept down to what foldCards still needs from them, so a browser can keep the scan from one visit to the next and read only the blocks after it. A listing
// that is sold, called back, past its expiry or under its seller's raised nonce can never stand again (a sale and a call only ever add to what is gone, the nonce floor and the
// clock only rise), so its Listed log is dropped; what ended it stays as a bare mark (its block, its index, its topics) so a later replay of the same id stays gone; of a seller's
// raised nonces only the highest is kept. foldCards of the result plus any later logs is the same as foldCards of the original plus the same later logs, at this `now` or any later.
export function compactCards(logs, now = Math.floor(Date.now() / 1000)) {
  const placed = [];
  for (const l of Array.isArray(logs) ? logs : []) {
    const at = l ? num(l.blockNumber) * 1e6 + num(l.logIndex) : NaN;
    if (Number.isFinite(at)) placed.push({ l, at });
  }
  placed.sort((a, b) => a.at - b.at);
  const gone = new Map(), floor = new Map(), listed = [];
  for (const { l, at } of placed) {
    const t = Array.isArray(l.topics) ? l.topics : [];
    if (t[0] === CARD_TOPICS.listed || t[0] === CARD_TOPICS_V2.listed) { const x = decodeListed(l); if (x) listed.push({ l, x }); }
    else if ((t[0] === CARD_TOPICS.sold || t[0] === CARD_TOPICS_V2.sold || t[0] === CARD_TOPICS.called) && t[1]) { const id = '0x' + strip(t[1]).padStart(64, '0'); if (!gone.has(id)) gone.set(id, l); }
    else if (t[0] === CARD_TOPICS.calledBelow && t[1]) {
      const k = floorKey(l, '0x' + strip(t[1]).slice(-40)), n = decodeWord(l.data);
      if (n !== null && n > (floor.get(k)?.n ?? -1n)) floor.set(k, { n, l });
    }
  }
  const out = [];
  // each log keeps the shop that wrote it: with two shops open the nonce a seller called back at one must not reach their listings at the other
  for (const l of gone.values()) out.push({ address: l.address, blockNumber: l.blockNumber, logIndex: l.logIndex, topics: [l.topics[0], l.topics[1]], data: '0x' });
  for (const { l } of floor.values()) out.push({ address: l.address, blockNumber: l.blockNumber, logIndex: l.logIndex, topics: [l.topics[0], l.topics[1]], data: l.data });
  for (const { l, x } of listed) {
    const L = x.listing;
    if (gone.has(x.id) || L.expiry < BigInt(now) || L.nonce < (floor.get(floorKey(l, L.seller))?.n ?? 0n)) continue;
    out.push({ address: l.address, blockNumber: l.blockNumber, logIndex: l.logIndex, topics: l.topics, data: l.data });
  }
  return out.sort((a, b) => (num(a.blockNumber) * 1e6 + num(a.logIndex)) - (num(b.blockNumber) * 1e6 + num(b.logIndex)));    // in the chain's order, whatever order they came in
}
export const CARDS_SCAN_VERSION = 2;                      // 2: both shops in one scan, each log keeping the shop that wrote it
// Every shop a scan covers, as one word to compare: both shops are read in a single filter, so one kept scan stands for both.
export const scanShops = (shops) => (Array.isArray(shops) ? shops : [shops]).filter(Boolean).map((a) => String(a).toLowerCase()).sort().join(',');
// What a browser keeps of the shop scan: the shops, where it began, the settled block it was read to, and the logs of compactCards.
export const cardsScan = (shops, from, to, logs, now) => ({ v: CARDS_SCAN_VERSION, shop: scanShops(shops), from, to, logs: compactCards(logs, now) });
// A scan read back from the browser's storage as { to, logs } to start from, or null when it is not one for these shops and start block. It is only a head start: the listings it
// shows are each checked against the chain before they stand (stillGood), and the last `rewind` blocks are read again, so a reorganisation of that depth cannot leave a stale log.
export function validCardsScan(s, shops, from, { rewind = 64 } = {}) {
  try {
    if (!s || !Number.isSafeInteger(s.to) || s.to < from - 1 || !Array.isArray(s.logs) || s.logs.length > 20000) return null;
    if (s.v !== CARDS_SCAN_VERSION && s.v !== 1) return null;                 // a shape this release does not know
    if (s.from !== from) return null;
    const all = (Array.isArray(shops) ? shops : [shops]).filter(Boolean).map((a) => String(a).toLowerCase());
    const had = String(s.shop || '').toLowerCase().split(',').filter(Boolean);
    if (!had.length || !had.every((a) => all.includes(a))) return null;       // of some other contract: not ours to start from
    // A copy may hold fewer shops than the page now reads -- one kept before the second shop opened, or folded by a server that knows only the first. It is still a head
    // start for the shops it holds, good up to the block the first shop it is missing begins at; from there on every shop is read again, so no listing of theirs is missed.
    let cap = Infinity;
    if (had.length < all.length) {
      const starts = all.filter((a) => !had.includes(a)).map((a) => boardOf(a)?.fromBlock).filter((b) => Number.isSafeInteger(b));
      if (starts.length !== all.length - had.length) return null;
      cap = Math.min(...starts) - 1;
    }
    for (const l of s.logs) {
      if (!l || !Array.isArray(l.topics) || l.topics.length < 2 || l.topics.length > 4 || !l.topics.every((x) => /^0x[0-9a-f]{64}$/i.test(x)) || typeof l.data !== 'string' || !/^0x[0-9a-f]*$/i.test(l.data)) return null;
      if (!CARD_TOPICS_ALL.includes(l.topics[0])) return null;
      if (l.address !== undefined && !/^0x[0-9a-fA-F]{40}$/.test(String(l.address))) return null;
      if (l.address !== undefined && !had.includes(String(l.address).toLowerCase())) return null;
      const b = num(l.blockNumber);
      if (!Number.isSafeInteger(b) || b < from || b > s.to || !Number.isSafeInteger(num(l.logIndex))) return null;
    }
    const to = Math.max(from - 1, Math.min(s.to, cap) - rewind);
    const logs = s.logs.filter((l) => num(l.blockNumber) <= to);
    // a copy of one shop alone need not say so on every log: it is that shop's
    return { to, logs: had.length === 1 ? logs.map((l) => (l.address ? l : { ...l, address: had[0] })) : logs };
  } catch { return null; }
}

// The cheaper first (TAC, then ETH), the newer first among equals.
export function sortCards(list, { ethPerTac = null } = {}) {
  const tacOf = (x) => (x.listing.priceTac > 0n ? Number(x.listing.priceTac) / 1e18 : ethPerTac > 0 ? Number(x.listing.priceEth) / 1e18 / ethPerTac : Infinity);
  return [...list].sort((a, b) => tacOf(a) - tacOf(b) || b.block - a.block || (a.id < b.id ? -1 : 1));
}
export const KINDS = [['all', 'All'], ['zombi', 'Zombis'], ['zorgified', 'Zorgified'], ['zorgz', 'zOrgz'], ['milady', 'Miladys'], ['aeon', 'AEON'], ['face', 'FACE'], ['habit', 'Bad Habits'], ['normies', 'Normies'], ['wns', '.wei'], ['gns', '.gwei'], ['vanity', 'Addresses']];
export function kindOf(collection, tokenId) {
  if (sameAddress(collection, ZORGZ)) return 'zorgz';
  if (sameAddress(collection, MILADY)) return 'milady';
  if (sameAddress(collection, AEON)) return 'aeon';
  if (sameAddress(collection, FACE)) return 'face';
  if (sameAddress(collection, HABIT)) return 'habit';
  if (sameAddress(collection, VANITY_MARKET)) return 'vanity';
  if (sameAddress(collection, NORMIES)) return 'normies';
  if (sameAddress(collection, WNS)) return 'wns';
  if (sameAddress(collection, GNS)) return 'gns';
  if (sameAddress(collection, ZOMBI)) return BigInt(tokenId) >= HYBRID_OFFSET ? 'zorgified' : 'zombi';
  return 'other';
}
export const filterCards = (list, kind = 'all') => (kind === 'all' ? list : list.filter((x) => kindOf(x.listing.collection, x.listing.tokenId) === kind));

// A card's name as the page writes it.
export function cardName(collection, tokenId) {
  const id = BigInt(tokenId), k = kindOf(collection, id);
  if (k === 'zorgified') return `Zorgified #${id - HYBRID_OFFSET}`;
  if (k === 'zombi') return `Zombi #${id}`;
  if (k === 'zorgz') return `zOrg #${id}`;
  if (k === 'milady') return `Milady #${id}`;
  if (k === 'aeon') return `AEON #${id}`;
  if (k === 'face') return `FACE #${id}`;
  if (k === 'habit') return `Bad Habits #${id}`;
  if (k === 'vanity') return 'Vanity address';
  if (k === 'normies') return `Normie #${id}`;
  if (k === 'wns') return '.wei name';
  if (k === 'gns') return '.gwei name';
  return `#${id}`;
}
export const cardUrl = (collection, tokenId) => `https://etherscan.io/nft/${String(collection).toLowerCase()}/${BigInt(tokenId)}`;

// ── money ──
// A rate in hundredths of a percent as a percent to read: 500 -> "5%", 50 -> "0.5%", 25 -> "0.25%".
export const pctText = (bps) => `${(Number(bps) / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
// A share of a price, as the shop works one out: rounded down to the grain, so what is paid is always a whole number of them (TacitShopV2._checkFee and _checkRoyalty).
export const shareOn = (price, bps) => { const f = (BigInt(price) * BigInt(bps)) / 10000n; return f - (f % UNIT); };
// The fee the shop takes from a price. With no rate given it is the first shop's, fixed at 1% for good; a royalty listing says its own rate and pays that one.
export function feeOn(price, bps = FEE_BPS) { return shareOn(price, bps); }
export const feeOnListing = (l, price) => shareOn(price, listingVersion(l) === '2' ? l.feeBps : FEE_BPS);
// What the collection's creator is paid from a price: nothing at the first shop, and at the royalty shop the share the listing itself fixed.
export const royaltyOnListing = (l, price) => (listingVersion(l) === '2' ? shareOn(price, l.royaltyBps) : 0n);
// What the seller is left with: the price less the fee, less the royalty. This is the amount their note is written for, so it must be worked out exactly as the shop does
// -- a note written for any other amount is paid into the pool and can never be claimed. Read the two shares off the shop itself (feeDue, royaltyDue) before signing.
export const sellerGets = (price, l = null) => (l ? BigInt(price) - feeOnListing(l, price) - royaltyOnListing(l, price) : BigInt(price) - feeOn(price));
// A card priced in both: what paying its TAC price with ETH (swapped on the pool) saves against its ETH price, as a percent, when it saves enough to say so (3% or
// more, so a few cents of gas and quote noise never move the default); otherwise null and the ETH price stands.
export function swapSaving(priceEth, swapIn) {
  const e = BigInt(priceEth), w = BigInt(swapIn);
  if (e <= 0n || w <= 0n || w >= e) return null;
  const bps = ((e - w) * 10000n) / e;
  return bps >= 300n ? Number(bps) / 100 : null;
}
// A price typed in TAC or ETH -> wei, or null when it is not a positive amount the shop takes (at most eight decimals). Digits from other scripts and a comma point are read.
export function parsePrice(text) {
  let s = String(text ?? '').trim().replace(/[\s_]/g, '');
  s = s.replace(/[٠-٩۰-۹०-९０-９]/g, (c) => String((c.codePointAt(0) - [0x660, 0x6f0, 0x966, 0xff10].find((b) => c.codePointAt(0) >= b && c.codePointAt(0) <= b + 9)) % 10));
  // a comma as the site's amount fields read it (trade/util.js parseUnits): 1,000.5 and 1,000,000 are grouping, 0,5 is a decimal point, and 1,000 alone (a thousand,
  // or one?) is refused rather than guessed: a seller who meant a thousand must not list for one
  if (s.includes(',')) {
    if (/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?$/.test(s) && (s.includes('.') || s.indexOf(',') !== s.lastIndexOf(','))) s = s.replace(/,/g, '');
    else if (/^\d*,\d*$/.test(s) && !/^[1-9]\d{0,2},\d{3}$/.test(s)) s = s.replace(',', '.');
    else return null;
  }
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  if (f.length > MAX_DECIMALS) return null;
  const wei = BigInt(w || '0') * 10n ** 18n + BigInt((f + '0'.repeat(18)).slice(0, 18));
  return wei > 0n && wei % UNIT === 0n && wei < 2n ** 64n * UNIT ? wei : null;
}
// wei as text: grouped whole part, and up to `dp` decimals with trailing zeros dropped
export function amountText(wei, dp = 4) {
  const n = BigInt(wei), whole = n / 10n ** 18n, frac = (n % 10n ** 18n).toString().padStart(18, '0').slice(0, dp).replace(/0+$/, '');
  const g = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac ? `${g}.${frac}` : g;
}
// amountText, but an amount that would show as nothing (a tiny ETH price at four decimals) shows its digits: 0.00001, not 0
export function amountSafe(wei, dp = 4) {
  const t = amountText(wei, dp);
  if (BigInt(wei) <= 0n || /[1-9]/.test(t)) return t;
  const f = amountText(wei, 8);
  return /[1-9]/.test(f) ? f : '<0.00000001';
}
export const LASTS = [[1, '1 day'], [3, '3 days'], [7, '7 days'], [30, '30 days']];
// a signed listing stays good until it ends or is called back, so the page offers short lives and starts at three days
export const DEFAULT_DAYS = 3;
export const expiryIn = (days, now = Math.floor(Date.now() / 1000)) => BigInt(now + Math.round(Number(days) * 86400));
export function untilText(expiry, now = Math.floor(Date.now() / 1000)) {
  const s = Number(BigInt(expiry)) - now;
  if (s <= 0) return 'ended';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min left`;
  if (s < 2 * 86400) return `${Math.round(s / 3600)} h left`;
  return `${Math.round(s / 86400)} days left`;
}

// ── a holder's cards ──
// The ids whose owners a scan asks for: every Zombi and every zOrg, and the Zorgified ids the transmutations made (from Project Zombi's Transmuted logs), those few
// first. Neither collection can list a holder's ids, so the page asks who holds each, and stops once it has found as many as the holder's balanceOf says.
export function scanIds(collection, hybrids = []) {
  const c = collectionOf(collection);
  if (!c) return [];
  const ids = c.address === ZOMBI ? hybrids.map((h) => BigInt(h)) : [];
  for (let i = c.first; i <= c.last; i++) ids.push(BigInt(i));
  return ids;
}
export function hybridIds(logs) {
  const out = new Set();
  for (const l of Array.isArray(logs) ? logs : []) if (l?.topics?.[0] === TRANSMUTED && l.topics[3]) out.add(HYBRID_OFFSET + BigInt(l.topics[3]));
  return [...out];
}

// ── what the shop says when it refuses ──
const REFUSALS = {
  '0x3d693ada': 'The shop does not sell NFTs from that collection.',
  '0xce6b4a56': 'That listing is not complete.',
  '0x98c2c368': 'That order does not match the listing.',
  '0x203d82d8': 'That listing has ended.',
  '0x86ceaa08': 'That order ran out of time.',
  '0x9f9fb434': 'That one is sold or called back.',
  '0x63b95884': 'The seller called that listing back.',
  '0x5cd5d233': 'The listing is not signed by the NFT\'s seller.',
  '0x1d99ddbf': 'That NFT is not for sale at that price any more: the seller may have moved it.',
  '0xf3ebc384': 'Not enough was paid.',
  '0x2a2f45bc': 'The NFT did not arrive, so nothing was paid.',
  '0x0d3f7776': 'It is too early to pay that back.',
  '0xf9820cc1': 'There is nothing to pay back.',
  '0x5ec82351': 'Only the seller can call a listing back.',
  '0xbfabf2ef': 'That would not call anything back.',
};
export const cardRefusal = (data) => REFUSALS[String(data || '').slice(0, 10).toLowerCase()] || null;

// ── a private buy, from shielded tETH ──
// The buyer's page pays an order's box from the pool (an unwrap that pays exactly the price to the box, the relay's fee on top, the rest kept as a hidden change
// note) and posts the order to the API's board, where the settle relay picks it up and fills it once the box holds the price.
export const TETH_ID = '0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';   // ETH in the confidential pool (tETH): in-system units of UNIT wei
export const ZERO32 = '0x' + '0'.repeat(64);
export const ORDER_TTL = 2 * 3600;               // how long an order can wait to fill; after it the relay pays the box back
// The relay's fee for a payout of exactly `units`: the unwrap spends units + fee and the fee is quoted on what it spends, so the fee is the smallest that covers
// its own quote (quote is monotone; a few rounds settle it). `quote(units)` -> the fee in units.
export function pinFee(units, quote) {
  units = BigInt(units);
  let fee = BigInt(quote(units));
  for (let i = 0; i < 12; i++) { const f = BigInt(quote(units + fee)); if (f <= fee) return fee; fee = f; }
  throw new Error('the relay fee did not settle');
}
// The note that pays: the smallest that covers `need` units (an unwrap spends one note; the rest comes back as change). null when none does.
export function pickNote(notes, need) {
  const n = BigInt(need);
  return [...(notes || [])].filter((x) => BigInt(x.value) >= n).sort((a, b) => (BigInt(a.value) < BigInt(b.value) ? -1 : BigInt(a.value) > BigInt(b.value) ? 1 : 0))[0] || null;
}
// The order a private buyer pays: the card to `recipient`, a refund (if it cannot fill) to `refundTo` in public.
export function privateOrder({ id, recipient, refundTo = recipient, price, eth = true, now = Math.floor(Date.now() / 1000), ttl = ORDER_TTL }) {
  return { listing: id, recipient: String(recipient).toLowerCase(), eth: !!eth, pay: BigInt(price), refundCommit: ZERO32, refundTo: String(refundTo).toLowerCase(), deadline: BigInt(now + ttl) };
}
// What the API's board takes: every number as a decimal string.
export function boardEntry(listing, sig, order) {
  const s = (v) => BigInt(v).toString(), l = listing, o = order;
  return {
    listing: { collection: l.collection.toLowerCase(), tokenId: s(l.tokenId), seller: l.seller.toLowerCase(), priceTac: s(l.priceTac), priceEth: s(l.priceEth), tacCommit: '0x' + b32(l.tacCommit), ethCommit: '0x' + b32(l.ethCommit), payTo: l.payTo.toLowerCase(), expiry: s(l.expiry), nonce: s(l.nonce),
      ...(listingVersion(l) === '2' ? { feeBps: s(l.feeBps), royaltyBps: s(l.royaltyBps) } : {}) },            // (the royalty shop's two more words: without them the board cannot tell which listing it is)
    sig: String(sig).toLowerCase(),
    order: { listing: '0x' + b32(o.listing), recipient: o.recipient.toLowerCase(), eth: !!o.eth, pay: s(o.pay), refundCommit: '0x' + b32(o.refundCommit), refundTo: o.refundTo.toLowerCase(), deadline: s(o.deadline) },
  };
}

// An order's box, worked out here rather than asked of a node (an `eth_call boxOf(order)` would hand the node the order, recipient included, and trust the
// node's answer for where the money goes): CREATE2 of the shop over keccak256(abi.encode(order)) and the box's own init code hash. `keccak` takes and returns
// bytes (the vendor's keccak_256 in the page, noble's in the tests). The page checks once against the shop with an order that means nothing (sameBox).
export const BOX_INIT_HASH = '0xed5f9d3edc025de2a83c0a1cf58cc417c1cfc5b8c16cd5cfd46921b54a5d7a7a';
const bytesOf = (hex) => Uint8Array.from(strip(hex).match(/../g) || [], (b) => parseInt(b, 16));
const hexOf = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
export function orderKeyOf(o, keccak) { return '0x' + hexOf(keccak(bytesOf(orderWords(o)))); }
export function boxAddress(shop, o, keccak, initHash = BOX_INIT_HASH) {
  const key = orderKeyOf(o, keccak);
  return '0x' + hexOf(keccak(bytesOf('ff' + strip(shop).padStart(40, '0') + strip(key) + strip(initHash)))).slice(24);
}
// A throwaway order (random fields, so a node learns nothing from it) whose box the shop is asked for, to check this page's arithmetic against the deployed shop.
export function probeOrder(rand = () => '0x' + hexOf(crypto.getRandomValues(new Uint8Array(32)))) {
  const r = rand();
  return { listing: r, recipient: '0x' + strip(rand()).slice(0, 40), eth: true, pay: UNIT, refundCommit: ZERO32, refundTo: '0x' + strip(rand()).slice(24, 64), deadline: 1n };
}
// What a private buy's recipient must not be: empty, the connected wallet or any account the wallet offers, the wallet that opened the Tacit key, the shop, the
// collection, or an address already used for a buy this session. -> the words to say, or null.
export function recipientProblem(to, { shop, collection, connected = [], keyAddress = null, used = [] } = {}) {
  if (!isAddress(to)) return 'Name the address the NFT goes to: one you do not use anywhere else, so it cannot be tied back to you.';
  if (connected.some((a) => sameAddress(a, to))) return 'That is a wallet connected here: an NFT sent to it is tied to it. Name an address you do not use anywhere else.';
  if (keyAddress && sameAddress(keyAddress, to)) return 'That is the wallet your Tacit key was opened with: an NFT sent to it is tied to it. Name an address you do not use anywhere else.';
  if (used.some((a) => sameAddress(a, to))) return 'That address already received an NFT here. Use a new one for each buy, so your buys cannot be tied together.';
  if (sameAddress(to, shop) || sameAddress(to, collection)) return 'The NFT cannot go to the shop or the collection.';
  return null;
}
// The note that pays a private buy: the oldest note that covers it (the longer a note has sat in the pool, the more deposits came after it to hide among), never
// one worth exactly what the buy spends (a whole-note spend whose total matches an earlier deposit to the unit is a fingerprint). null when none does.
export function pickPrivateNote(notes, need) {
  const n = BigInt(need);
  const ok = [...(notes || [])].filter((x) => BigInt(x.value) > n);
  ok.sort((a, b) => (Number(a.leafIndex ?? Infinity) - Number(b.leafIndex ?? Infinity)) || (BigInt(a.value) < BigInt(b.value) ? -1 : 1));
  return ok[0] || null;
}
// An order deadline rounded up to ten minutes, so it does not carry the second the order was made.
export const coarseDeadline = (now, ttl = ORDER_TTL) => BigInt(Math.ceil((now + ttl) / 600) * 600);

// A zap's buyWithEth(bytes swapData, Listing l, bytes sig, address to): the swap call, the listing inline, the signature, the card's recipient.
// Each shop has its own: a zap holds its shop's address and its listing shape for good, so the royalty shop's listing goes to the royalty shop's zap and no other.
// The head is one word for the swap's offset, the listing inline (10 words at the first shop, 12 at the royalty shop), then the signature's offset and the recipient.
const ZAP_SEL = { '1': '3e2a9095', '2': 'b0524505' };
export const zapOf = (l) => (listingVersion(l) === '2' ? CARD_ZAP_V2 : CARD_ZAP) || null;
export const zapBuyData = (swapData, l, sig, to) => {
  const v = listingVersion(l), head = (fieldsOf(v).length + 3) * 32;
  return '0x' + ZAP_SEL[v] + word(head) + listingWords(l) + word(head + (tail(swapData).length / 2)) + addrWord(to) + tail(swapData) + tail(sig);
};

// ── paying from the Tacit chain ──
// The chain's exits credit an address (TacitBlocks.owed) and the shop takes in what the chain owes an order's box when it fills, so a buyer pays by exiting exactly the
// price to the box from their shielded TAC: the Send card of tacit.finance does that (a link opens it with the address and amount filled in).
export const CARDS_CHAIN = '0x00000000000A9147fFd8d41D152d730cA5F84E6c';       // TacitBlocks, the Tacit chain's contract on Ethereum
export const owedData = (who) => '0x' + OWED_SEL + String(who).replace(/^0x/, '').toLowerCase().padStart(64, '0');
const OWED_SEL = 'df18e047';
// the Send card for chain TAC, filled in: `box` receives exactly `price` (wei) TAC
export function chainPayLink(origin, box, price) {
  const tac = amountText(price, 8).replace(/,/g, '');
  return `${origin}/#card=send:ctac&to=${String(box).toLowerCase()}&amt=${tac}`;
}

// Whether the shop has been told to take a collection (TacitShop.allowed): the ops multisig allows collections one at a time, so a collection can be tracked here before it can be sold.
export const allowedData = (collection) => '0xd63a8e11' + String(collection).replace(/^0x/, '').toLowerCase().padStart(64, '0');

// ── sales ──
export const LISTINGS_API = 'https://api.tacit.finance/shop/listings';   // the validated shelf in one read (worker/src/shop-listings.js)
export const SCAN_API = 'https://api.tacit.finance/shop/cards-scan';        // the shop's events folded by our node, the start of a first visit's scan (worker/src/shop-listings.js scan)
export const HISTORY_API = 'https://api.tacit.finance/nft/history';   // a card's transfers, oldest first: who held it and when
export const SALES_API = 'https://api.tacit.finance/shop/sales';       // the shop's Sold events, kept by our node: recent sales, totals, a card's own history
export const EARN_API = 'https://api.tacit.finance/shop/points';   // what buying and listing earn (shop/points-rules.js)
// how long ago, as a short phrase (`at` and `now` in seconds)
// The wallet's signed listings (foldCards with all: true) for cards it no longer holds: they still sell if the card ever comes back to it while the shop is approved.
// `held` is the wallet's cards ({ collection, tokenId }); nothing is returned until that list is known.
export function staleListings(live, who, held) {
  if (!Array.isArray(held) || !who) return [];
  const have = new Set(held.map((m) => `${String(m.collection).toLowerCase()}:${BigInt(m.tokenId)}`));
  return (Array.isArray(live) ? live : []).filter((y) => String(y.listing.seller).toLowerCase() === String(who).toLowerCase()
    && !have.has(`${String(y.listing.collection).toLowerCase()}:${BigInt(y.listing.tokenId)}`));
}
// The API's listings (decimal strings) as the page holds them (BigInt), and back, for the copy kept between visits. A row that is not whole, or of a collection the
// shop does not show, is left out.
export function listingsFromApi(rows) {
  const out = [], A = /^0x[0-9a-fA-F]{40}$/, N = /^\d{1,78}$/, H = /^0x[0-9a-fA-F]{64}$/;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !H.test(r.id || '') || !A.test(r.collection || '') || !A.test(r.seller || '') || !A.test(r.payTo || '') || !collectionOf(r.collection)) continue;
    if (![r.tokenId, r.priceTac, r.priceEth, r.expiry, r.nonce].every((v) => N.test(String(v))) || !H.test(r.tacCommit || '') || !H.test(r.ethCommit || '')) continue;
    if (!/^0x([0-9a-fA-F]{2}){65,2048}$/.test(r.sig || '')) continue;
    // A row that says nothing about a royalty is the first shop's, as every row was before the royalty shop opened. One that says which shop it is for must name a shop
    // this page knows, and its two rates must be whole numbers no higher than that shop's own ceilings: anything else is dropped rather than guessed at.
    const v = r.version !== undefined ? String(r.version) : r.royaltyBps !== undefined ? '2' : '1';
    if (v !== '1' && v !== '2') continue;
    if (r.shop !== undefined && !BOARDS.some((b) => sameAddress(b.shop, r.shop) && b.version === v)) continue;
    const listing = { collection: r.collection, tokenId: BigInt(r.tokenId), seller: r.seller, priceTac: BigInt(r.priceTac), priceEth: BigInt(r.priceEth), tacCommit: r.tacCommit,
      ethCommit: r.ethCommit, payTo: r.payTo, expiry: BigInt(r.expiry), nonce: BigInt(r.nonce) };
    if (v === '2') {
      if (![r.feeBps, r.royaltyBps].every((x) => /^\d{1,5}$/.test(String(x)))) continue;
      listing.feeBps = BigInt(r.feeBps); listing.royaltyBps = BigInt(r.royaltyBps);
      if (listing.feeBps > MAX_FEE_BPS || listing.royaltyBps > MAX_ROYALTY_BPS) continue;
    }
    out.push({ id: r.id.toLowerCase(), listing, sig: r.sig, block: /^\d{1,12}$/.test(String(r.block)) ? Number(r.block) : 0, version: v, shop: shopOf(v) });
  }
  return out;
}
export const listingRows = (list) => list.map((x) => ({ id: x.id, collection: x.listing.collection, tokenId: x.listing.tokenId.toString(), seller: x.listing.seller, priceTac: x.listing.priceTac.toString(), priceEth: x.listing.priceEth.toString(),
  tacCommit: x.listing.tacCommit, ethCommit: x.listing.ethCommit, payTo: x.listing.payTo, expiry: x.listing.expiry.toString(), nonce: x.listing.nonce.toString(), sig: x.sig, ...(x.block > 0 ? { block: x.block } : {}),
  ...(listingVersion(x.listing) === '2' ? { version: '2', shop: CARDS_SHOP_V2, feeBps: Number(x.listing.feeBps), royaltyBps: Number(x.listing.royaltyBps) } : {}) }));
// What a seller can look at when naming a price: the cheapest live listing and the latest sale of the same kind of card (a Zombi against Zombis, a zOrg against zOrgz), in the
// currency being priced, and a few one-tap prices from them. `own` is the id of this card's listing already on the shelf (left out of the floor). Vanity addresses are priced
// by their zeros, not by their kind, so they get none. null when there is nothing to say.
export function priceGuide({ list = [], sales = [], collection, tokenId, eth = false, own = null }) {
  const kind = kindOf(collection, tokenId);
  if (kind === 'vanity') return null;
  let floor = null, last = null;
  for (const x of Array.isArray(list) ? list : []) {
    const L = x.listing;
    if (kindOf(L.collection, L.tokenId) !== kind || (own && x.id === own)) continue;
    const p = eth ? L.priceEth : L.priceTac;
    if (p > 0n && (floor === null || p < floor)) floor = p;
  }
  for (const r of Array.isArray(sales) ? sales : []) {
    if (!r || kindOf(r.c, r.id) !== kind || !!r.eth !== !!eth || !/^\d+$/.test(String(r.price))) continue;
    if (!last || r.at > last.at) last = { price: BigInt(r.price), at: r.at };
  }
  if (floor === null && !last) return null;
  const fills = [];
  if (floor !== null) {
    fills.push(['Match the cheapest', floor]);
    const under = floor * 95n / 100n; const u = under - (under % UNIT);
    if (u > 0n && u < floor) fills.push(['5% under', u]);
  }
  if (last && last.price % UNIT === 0n && last.price > 0n && last.price !== floor) fills.push(['Last sale', last.price]);
  return { kind, floor, last, fills };
}
// The recent sales as a price guide, optionally of one kind of card (a Zombi against Zombis): for each currency the median, the lowest, the highest, the count and the sum, and the
// newest sale. `sales` are the API's rows ({ c, id, eth, price, at }, newest first). null when there are none.
export function salesSummary(sales, kind = 'all') {
  const rows = (Array.isArray(sales) ? sales : []).filter((r) => r && /^\d+$/.test(String(r.price)) && BigInt(r.price) > 0n && (kind === 'all' || kindOf(r.c, r.id) === kind));
  if (!rows.length) return null;
  const by = (eth) => {
    const p = rows.filter((r) => !!r.eth === eth).map((r) => BigInt(r.price)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (!p.length) return null;
    const mid = p.length >> 1, median = p.length % 2 ? p[mid] : (p[mid - 1] + p[mid]) / 2n;
    return { n: p.length, median, min: p[0], max: p[p.length - 1], volume: p.reduce((a, b) => a + b, 0n) };
  };
  return { n: rows.length, tac: by(false), eth: by(true), last: rows.reduce((a, r) => (!a || r.at > a.at ? r : a), null) };
}
export function agoText(at, now = Math.floor(Date.now() / 1000)) {
  const d = Math.max(0, now - Number(at));
  if (!Number.isFinite(d) || !at) return '';
  if (d < 90) return 'just now';
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  if (d < 14 * 86400) { const n = Math.round(d / 86400); return `${n} ${n === 1 ? 'day' : 'days'} ago`; }
  return new Date(Number(at) * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// A receipt identifies one order, never the paying account or its notes. It is a lookup
// aid, not evidence of payment and never a source for a transaction or an RPC endpoint.
export function shopReceipt(shop, o, box) {
  return JSON.stringify({ format: 'tacit-shop-1', chain: 1, shop: shop.toLowerCase(), box,
    listing: o.listing.toLowerCase(), recipient: o.recipient.toLowerCase(), eth: o.eth, pay: String(o.pay), deadline: String(o.deadline) });
}

export function openShopReceipt(text, keccak) {
  if (typeof text !== 'string' || text.length > 1024) throw Error('size');
  const r = JSON.parse(text);
  const addr = x => typeof x === 'string' && /^0x[0-9a-f]{40}$/i.test(x) && BigInt(x) !== 0n;
  if (r?.format !== 'tacit-shop-1' || r.chain !== 1 || !addr(r.shop) || !addr(r.recipient) ||
      !addr(r.box) || typeof r.listing !== 'string' || !/^0x[0-9a-f]{64}$/i.test(r.listing) ||
      typeof r.eth !== 'boolean' || typeof r.pay !== 'string' || !/^[1-9][0-9]{0,77}$/.test(r.pay) ||
      BigInt(r.pay) >= 2n ** 256n || typeof r.deadline !== 'string' || !/^[1-9][0-9]{9}$/.test(r.deadline)) throw Error('format');
  const board = boardOf(r.shop);
  if (!board) throw Error('shop');
  // These are the only refund terms used by the page's privateOrder.
  const order = { listing: r.listing.toLowerCase(), recipient: r.recipient.toLowerCase(), eth: r.eth,
    pay: BigInt(r.pay), deadline: BigInt(r.deadline), refundCommit: ZERO32, refundTo: r.recipient.toLowerCase() };
  const box = boxAddress(board.shop, order, keccak);
  if (r.box !== box || text !== shopReceipt(board.shop, order, box)) throw Error('mismatch');
  return { board, order, box, key: orderKeyOf(order, keccak) };
}

const REFUNDED = '0x32825a4d268a504a9d63b61c057d65d4356d5b312ff744d19d2c3f2c52b6782b';
const TAC_TOKEN = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
export async function checkShopReceipt({ board, order, box, key }, read, onFullRefund) {
  const quantity = x => {
    if (typeof x !== 'string' || !/^0x(0|[1-9a-f][0-9a-f]{0,63})$/i.test(x)) throw Error('quantity');
    return BigInt(x);
  };
  const uint = x => {
    if (typeof x !== 'string' || !/^0x[0-9a-f]{64}$/i.test(x)) throw Error('word');
    return BigInt(x);
  };
  const head = await read('eth_blockNumber', []), height = quantity(head);
  if (height < BigInt(board.fromBlock)) throw Error('height');
  const from = height - 9599n > BigInt(board.fromBlock) ? height - 9599n : BigInt(board.fromBlock);
  const v2 = board.version === '2', sold = (v2 ? CARD_TOPICS_V2 : CARD_TOPICS).sold;
  const logs = topic => read('eth_getLogs', [{ address: board.shop, fromBlock: '0x' + from.toString(16), toBlock: head, topics: topic }]);
  const call = (to, data) => read('eth_call', [{ to, data }, head]).then(uint);
  const [sales, refunds, balance, block] = await Promise.all([
    logs([sold, order.listing]), logs([REFUNDED, key]),
    order.eth ? read('eth_getBalance', [box, head]).then(quantity)
      : Promise.all([call(TAC_TOKEN, nftBalanceData(box)), call(CARDS_CHAIN, owedData(box))]).then(([held, owed]) => held + owed),
    read('eth_getBlockByNumber', [head, false]),
  ]);
  if (block?.number !== head || !Array.isArray(sales) || !Array.isArray(refunds)) throw Error('snapshot');
  const expired = quantity(block.timestamp) > order.deadline;
  function words(log, topic, id, count) {
    if (log.removed || log.address?.toLowerCase() !== board.shop.toLowerCase() || log.topics?.[0] !== topic ||
        log.topics[1] !== id || quantity(log.blockNumber) < from || quantity(log.blockNumber) > height ||
        typeof log.data !== 'string' || log.data.length !== 2 + 64 * count || !/^0x[0-9a-f]+$/i.test(log.data)) throw Error('event');
    return log.data.slice(2).match(/.{64}/g).map(x => BigInt('0x' + x));
  }
  const delivered = sales.some(log => {
    const [id, recipient, eth, price] = words(log, sold, order.listing, v2 ? 8 : 6);
    return id === BigInt(key) && recipient === BigInt(order.recipient) && eth === BigInt(order.eth) && price === order.pay;
  });
  const returned = refunds.reduce((sum, log) => {
    const [eth, tac] = words(log, REFUNDED, key, 3);
    return sum + (order.eth ? eth : tac);
  }, 0n);
  // An order can receive another transfer after a sale or a refund. Report independent observations.
  const unit = order.eth ? 'ETH' : 'TAC';
  const facts = [];
  if (delivered) facts.push('Delivery recorded for this order.');
  if (returned) facts.push(`Refund recorded for ${amountText(returned, 18)} ${unit}.`);
  if (balance) facts.push(`Payment detected. ${amountText(balance, 18)} ${unit} held or credited${balance < order.pay ? ' (below the order amount)' : ''}.`);
  if (!delivered && !returned) facts.push(expired ? 'Deadline passed. Delivery and refund unconfirmed.' : 'Awaiting confirmation. Delivery and refund unconfirmed.');
  // Never infer a refund from an empty box or a sum of duplicate events.
  if (order.eth && expired && !sales.length && !balance && refunds.length === 1 && returned === order.pay &&
      refunds[0].topics.length === 2 && BigInt('0x' + refunds[0].data.slice(-128)) === 0n) onFullRefund?.();
  return `Ethereum blocks ${from}–${height}. ${facts.join(' ')} Older events may be missing. Do not resend based on this check.`;
}
