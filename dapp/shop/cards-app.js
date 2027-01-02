// The shop's second tab: Zombi, Zorgified Zombis and zOrgz, sold by their holders for TAC or ETH through TacitShop (contracts/src/TacitShop.sol). The shelf is
// read from the shop's events and every card on it is checked against its collection (still the seller's, still approved, not sold) before it is shown; a buy is one
// transaction (ETH as its value, or TAC with a permit signed first), and the card moves from the seller in that same transaction. A holder's own cards are
// our API's list of them, asked for by the private route and checked against each collection, and a listing is a signature and the transaction that posts it, sent together with the collection's one approval when
// the wallet can send calls together. Until the shop is deployed the tab says when it opens and lets a holder see their cards.
import { shopReceipt, openShopReceipt, checkShopReceipt, CARD_TOPICS_ALL, BOARDS, SELL_BOARD, SCAN_FROM, listingVersion, privateOpen, NEW_LISTINGS_PRIVATE, royaltyOnListing, royaltyBpsFor, decodeRoyalty, feeBpsData, royaltyOnData, zapOf, ZOMBI, ZORGZ, ZOMBI_FROM_BLOCK, TRANSMUTED, HYBRID_OFFSET, COLLECTIONS, KINDS, foldCards, listedAgain, noDearer, sortCards, filterCards, cardName as cardNameBase, cardUrl, kindOf, listingTyped, postData,
  buyData, buyWithTacData, cancelData, doneData, minNonceData, ownerOfData, isApprovedForAllData, setApprovalForAllData, tokenURIData, decodeWord, decodeAddress, decodeBool, decodeString,
  parseTokenUri, shareOn, pctText, FEE_BPS, FEE_BPS_V2_AT_DEPLOY, parsePrice, swapSaving, amountText, amountSafe, LASTS, DEFAULT_DAYS, staleListings, expiryIn, untilText, scanIds, hybridIds, cardRefusal, recipientProblem, isAddress, sameAddress, collectionOf, nftBalanceData, checksumOk, isId, listingIdData, CARD_ZAP, CARD_ZAP_V2, HOLDINGS_API, ART_API, zapBuyData, RARITY_API, RARITY_GROUPS, GALLERY_GROUPS, rarityShare, MILADY, AEON, FACE, HABIT, VANITY_MARKET, WIDE, NORMIES, WNS, GNS, vanityArtUrl, leadingZeroBits, getTokenDataData, computeAddressData, allowedData, SALES_API, EARN_API, HISTORY_API, LISTINGS_API, priceGuide, salesSummary, listingsFromApi, listingRows, agoText, compactCards, cardsScan, validCardsScan, SCAN_API } from '/shop/cards.js?cb=47d18e85';

import { makePrivateBuy } from '/shop/cards-private.js?cb=ae04f564';
import { zorgzSvg } from '/prove/invader.js?cb=e8a5ec59';
import { FLOOR, WETH, priceAt, proceedsFor, climbOf, nextIdData, getBidsData, decodeBids, offersFor, floorBest, floorOffers, liveOffers, bidData, hitNftData, cancelBidData, offerTerms, mineOpen, OFFER_LASTS, DEFAULT_OFFER_DAYS } from '/shop/offers.js?cb=3f9d83af';
import { olderOwn } from '/evm-limit-orders.js';
import { buyPoints, listPoints, topPrice, isName, asTac, BUY_PERCENT, BUY_MAX, BUY_HABIT, LIST_PER_WALLET, HOLD_DAYS } from '/shop/points-rules.js?cb=485c5864';
import { rewardPop, warmChime } from '/reward-pop.js?cb=6b58b3f5';
import { mountMarket } from '/shop/market.js?cb=65bf7118';
import { sortBy, searchHit, facetsOf, passTraits, askIn, feedOf, pctOver, cheapestWay, isLow, underText, routeOf, hashOf, wholeRows, VAULT_KINDS, vaultSaid } from '/shop/book-core.js?cb=a354b19f';
import { MULTICALL3, encodeBatch, decodeBatch } from '/trade/batch.js';
import { pfpChoice, onPfp } from '/pfp.js?cb=6b83a852';
import { ownList, road, keptPicture, keepPicture } from '/own-nfts.js?cb=00000000';
import { COLLECTION_REQUESTS, requestData, requestWithPermitData, reclaimData, feeData, requestsData, shopAllowedData, shopOpenData, supportsErc721Data, decodeRequest, memoBytes, memoTooLong,
  reclaimableIn, requestRefusal } from '/shop/collection-requests.js?cb=38c5612f';

// deps come from the page (app.js): its wallet connection, its node, its helpers and the dollar prices it reads
export function mountCards({ conn, rpc, $, esc, prices, quoteEthToTac = null, TAC, TAC_NAME, balanceOfData, allowanceData, noncesData, approveData, MULTICALL3, encodeBatch, decodeBatch, usdText }) {
  // Two shops are open at once: the royalty shop, which every new listing is signed for, and the first shop, whose shelf keeps selling what it already holds. A listing
  // says which it is for; a call about one goes to its own shop, and only `SHOP` -- the selling board -- is written to.
  const W = conn.W, SHOPS = BOARDS.map((b) => b.shop), SHOP = SELL_BOARD?.shop || null;
  const ZAPS = [CARD_ZAP, CARD_ZAP_V2].filter(Boolean);   // a card sent to a zap could never be moved on again, so no purchase may name one
  const shopFor = (x) => (x && x.shop) || SHOP;
  const atShop = (a) => SHOPS.some((x) => sameAddress(x, a));
  const hex = (n) => '0x' + BigInt(n).toString(16);
  const TAC_MARK = '<svg class="tk xs inl" aria-hidden="true"><use href="#tk-tac"/></svg>';
  const ETH_MARK = '<svg class="tk xs inl" aria-hidden="true"><use href="#tk-eth"/></svg>';
  const txLink = (h) => (/^0x[0-9a-fA-F]{64}$/.test(String(h)) ? ` <a href="https://etherscan.io/tx/${h}" target="_blank" rel="noopener noreferrer">See it on Etherscan</a>.` : '');
  const C = { hybrid: {}, sales: null, salesAt: 0, last: {}, hist: {}, bids: null, bidsAt: 0, offer: null, offerNote: '', sellTo: null, open: {}, openAt: 0, chain: null, tab: 'addresses', list: [], loaded: false, failed: false, kind: 'all', busy: null, note: '', bad: false, noteAt: null, to: '', done: null, pick: null, way: null,
    view: null, sf: [], stepWay: 'private', cmp: {}, ranks: {}, ranksAt: 0, sort: 'mix', allLive: [], mine: null, scanning: false, scanFor: null, scanDone: 0, scanAll: 0, scanGen: 0, unlisted: 0, sell: null, form: { tac: '', eth: '', days: DEFAULT_DAYS, both: false, cur: 'tac' }, account: null,
    // the tab's view: which part of it is shown, what narrows the shelf, how many tiles are drawn, and which side a purchase opens on ('wallet' or 'private'; `priv` is the choice kept).
    // `whole`: every card of the collection is shown, not only those for sale (`wantWhole` is what was asked for, kept while a collection that cannot is looked at); `size`: the tiles'
    pane: 'items', whole: false, wantWhole: false, size: 'm', ranksBad: {}, q: '', pay: 'any', traits: {}, facets: new Set(), room: 40, filt: false, side: null, priv: false, step: 0, head: null, own: {}, bookCur: null, bookNear: true, feed: 'all', feedRoom: 24, colSales: {}, colAt: {},
    req: { open: false, addr: '', memo: '', busy: false, note: '', bad: false, status: null, checking: false }, rates: {} };
  try { C.priv = localStorage.getItem('tacit-shop-private') === '1'; } catch { /* shut: from the wallet, as before */ }
  try { const z = localStorage.getItem('tacit-shop-size'); if (z === 'l' || z === 's') C.size = z; } catch { /* the usual size */ }
  const SUB = { addresses: 'Addresses that start with zeros, for TAC. Each comes as a token you can use, once, to deploy any contract to that address on Ethereum.',
    cards: 'Buy and sell NFTs with TAC or ETH, straight from the seller. Or pay privately from your shielded balance, and nobody can tie the purchase to it.' };
  const art = new Map();          // `${collection}:${id}` -> { image, name } | 'wait' | null
  const keyOf = (collection, id) => `${String(collection).toLowerCase()}:${BigInt(id)}`;
  // a vanity-address card is named by its address (read from the market once the picture is drawn): the shortened address, not the 77-digit token id; a .wei or .gwei name by the
  // name its tokenURI gives (the id is a 77-digit hash)
  const cardName = (collection, id) => {
    const m = ['vanity', 'wns', 'gns'].includes(kindOf(collection, id)) ? art.get(keyOf(collection, id)) : null;
    return m && m !== 'wait' && m.name ? m.name : cardNameBase(collection, id);
  };
  const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
  const MK = mountMarket({ state: C, esc, prices, usdText, tac: TAC, sells: (c) => sellsHere(c), nameOf: (c, id) => { wantArt(c, id); return cardName(c, id); }, sayVault: (v) => VC.sayPrice(v), onData: () => renderSoon() });

  // ── the tabs ──
  const tabs = $('#tabs'), addresses = $('#tab-addresses'), cardsEl = $('#cards'), mineEl = $('#mine');
  // a card's own page: a modal over the shelf with its art, rank, story, traits and links, and the way to buy it (or sell it, for a card of this wallet's)
  const modal = document.createElement('dialog');
  modal.className = 'cmodal'; modal.id = 'cmodal'; modal.setAttribute('aria-labelledby', 'cm-title');
  document.body.append(modal);
  // Opened as a plain dialog over the page (the page behind it made inert), not a top-layer modal: the wallet's sheets and confirmations are fixed layers above
  // it, and a top-layer dialog would cover them.
  const page = cardsEl.closest('main')?.parentElement;
  const setInert = (on) => { if (page && page !== document.body) page.inert = on; document.documentElement.classList.toggle('cm-open', on); };
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('.bsheet, .bm-modal, dialog.tacit-ask[open]')) return;
    if (e.key === 'Escape' && modal.open) { e.preventDefault(); closeModal(); }
    else if (modal.open && !C.busy && /^Arrow(Left|Right)$/.test(e.key) && !e.metaKey && !e.altKey && !e.target.closest?.('input, select, textarea, svg')) modal.querySelector(`.cm-steps .cm-s:${e.key === 'ArrowLeft' ? 'first' : 'last'}-child:not(:disabled)`)?.click();
    else if (e.key === '/' && !modal.open && C.tab === 'cards' && C.pane === 'items' && !e.metaKey && !e.ctrlKey && !e.target.closest?.('input, select, textarea')) { e.preventDefault(); $('#cq')?.focus(); }
  });
  // ── where the page is, and its address ──
  // #addresses is the vanity shelf; the NFTs tab's own places are a collection (#zombi), its order book or activity (#zombi/book), this wallet's cards (#yours) and a card's page
  // (#zombi/884), so any of them can be linked to and the Back button closes a card (shop/book-core.js routeOf and hashOf). #zombi/all is every card of a collection.
  const KIND_KEYS = KINDS.map(([k]) => k), here = () => location.pathname + location.search;
  const tabOfHash = () => (/^#(addresses|vanity|address)$/i.test(location.hash) ? 'addresses' : 'cards');
  function show(tab, push = true, force = false) {
    C.tab = tab === 'cards' ? 'cards' : 'addresses';
    addresses.hidden = C.tab !== 'addresses';
    cardsEl.hidden = C.tab !== 'cards';
    mineEl.hidden = C.tab !== 'cards' || C.pane !== 'yours';
    for (const b of tabs.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === C.tab));
    const sub = document.querySelector('.hero .sub');
    if (sub && sub.textContent !== SUB[C.tab]) sub.textContent = SUB[C.tab];
    if (push) history.replaceState(null, '', C.tab === 'cards' ? here() + hashOf(C) : '#addresses');
    if (C.tab !== 'cards' && C.view) { C.view = null; C.pick = null; renderModal(); }
    document.dispatchEvent(new CustomEvent('shop-tab', { detail: C.tab }));   // the Addresses tab's shelf is read only once it is shown (shop/app.js)
    if (C.tab === 'cards') { if (!C.loaded && !C.failed) readShelf(); readOpen(); readSales(); readEarn(); readRanks(); readBids(); readColSales(); readVaultActs(); render(force); renderMine(); if (W.account && !C.mine && !C.scanning) scanMine(); }
  }
  // what the address asks for, at the first look and when Back or Forward is pressed
  function route() {
    const tab = tabOfHash();
    if (tab !== 'cards') { show(tab, false); return; }
    const r = routeOf(location.hash, KIND_KEYS), col = r.id !== null ? colOfKind(r.kind) : null, was = `${C.kind}/${C.pane}`;
    if (r.id === null && C.view && !C.busy) { C.view = null; C.pick = null; }
    if (!C.view || col) { if (r.id === null) C.wantWhole = r.whole; const whole = C.wantWhole && canWhole(r.kind); if (r.kind !== C.kind) { C.traits = {}; C.facets.clear(); C.sellTo = null; if (C.offer?.where === 'shelf' && !C.busy) C.offer = null; } if (r.kind !== C.kind || r.pane !== C.pane || whole !== C.whole) C.room = STEP; C.kind = r.kind; C.pane = r.pane; C.whole = whole; C.ask = r.ask || null; }
    show('cards', false, was !== `${C.kind}/${C.pane}`);       // (another view is drawn at once, though a field of the one left still has the keyboard)
    if (C.pane === 'book' && C.kind !== 'all') book();
    if (col) openAny(col.address, r.id, 'keep');
  }
  tabs.hidden = false;
  tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); });
  addEventListener('hashchange', route);

  // ── saying things ──
  // a new note is brought into view; a redraw only puts the note back where it was, without moving the page
  // (`step`: how far a private purchase has come, shown over the note)
  const say = (text, bad = false, step = null) => { C.note = text; C.bad = bad; if (step !== null) { C.step = step; const el = $('#cstep'); if (el) el.outerHTML = stepsHtml(); } paintNote(!!text); };
  // a press elsewhere closes a buy panel open for another card, so what that press says has its place
  const pressed = (id) => { if (C.earn) warmChime(); if (C.pick && C.pick !== id) C.pick = null; if (C.noteAt !== id) { C.noteAt = id; C.note = ''; C.bad = false; render(true); renderMine(); } };
  function paintNote(scroll = false) {
    const el = $('#cnote');
    if (el) { el.innerHTML = C.note; el.classList.toggle('bad', C.bad); if (scroll && C.note) el.scrollIntoView?.({ block: 'nearest' }); }
  }
  const NOTE = '<p class="cnote" id="cnote" role="status"></p>';
  let keccakP = null;
  const keccak = () => (keccakP ||= import('/vendor/tacit-deps.min.js').then((m) => m.keccak_256));
  // a typed recipient: an address, and if written in mixed case, one whose checksum agrees (a typo is caught before the card is sent to nobody)
  async function badRecipientText(to, L) {
    if (!isAddress(to) || atShop(to) || sameAddress(to, L.collection) || sameAddress(to, TAC) || ZAPS.some((z) => sameAddress(to, z))) return 'Name an address for the NFT: a wallet, not the shop, the collection or TAC.';
    if (!checksumOk(to, await keccak())) return 'That address has a typo: its capital letters do not match its checksum. Paste it again from your wallet.';
    return null;
  }
  // a connect that did not connect says so here (the page's own note is on the other tab)
  async function connectHere() { await conn.connect(); if (!W.account) say('No wallet connected. Open your wallet, or pick one in the sheet, and try again.', true); return !!W.account; }

  // ── sales ──
  // The shop's Sold events, kept by our node (worker/src/shop-sales.js): the newest few under the shelf with the totals, and a card's own last sale on its page. Prices are
  // shown in the currency they were paid in, never converted; nothing about who bought is in what is read. A read that fails leaves the section out.
  async function readSales() {
    if (!SHOP || Date.now() - C.salesAt < 30e3) return;
    C.salesAt = Date.now();
    try {
      const j = await (await fetch(`${SALES_API}?limit=50`, { signal: AbortSignal.timeout(8000) })).json();
      if (!j?.ok || !Array.isArray(j.sales)) return;
      C.sales = { sales: j.sales.filter(goodSale), stats: j.stats };
      C.sales.sales.forEach((x) => { const k = keyOf(x.c, x.id); if (!(k in C.last)) C.last[k] = x; });
      render(); renderMine();
    } catch { /* the shelf is as it was */ }
  }
  // ── what buying and listing earn ──
  // The API says whether the rewards are on, what each kind of card goes for and which cards sold too lately to earn again; the figures are worked out here by the same
  // rules it pays by (shop/points-rules.js). With nothing read, nothing is said about earning.
  let earnAt = 0;
  async function readEarn() {
    if (!SHOP || Date.now() - earnAt < 60e3) return;
    earnAt = Date.now();
    try {
      const j = await (await fetch(EARN_API, { signal: AbortSignal.timeout(8000) })).json();
      if (typeof j?.on !== 'boolean') return;
      C.earnOff = !j.on; C.earn = j.on && j.fair && Array.isArray(j.recent) ? j : null;
      render(); renderMine();
    } catch { /* as it was */ }
  }
  const fairOf = (kind) => { const f = C.earn?.fair[kind]; return f && /^\d+$/.test(String(f.wei)) ? { wei: BigInt(f.wei), known: !!f.known } : null; };
  const subName = (c, id) => isName(kindOf(c, id)) && cardName(c, id).split('.').length > 2;   // a name under another name: free to make, so it earns nothing
  const buyEarns = (L, eth, to = null) => { const kind = kindOf(L.collection, L.tokenId); return !C.earn || C.earn.recent.includes(keyOf(L.collection, L.tokenId)) || sameAddress(to, L.seller) || subName(L.collection, L.tokenId) ? 0 : buyPoints({ kind, price: L.priceTac, eth, fair: fairOf(kind) }); };
  const listEarns = (c, id, priceTac) => { const kind = kindOf(c, id); return !C.earn || subName(c, id) ? 0 : listPoints({ kind, price: priceTac, fair: fairOf(kind) }); };
  // the coins and the chime, once what they are for is on the page
  const cheer = (pts, sel, unit = 'TAC') => { if (pts > 0) setTimeout(() => rewardPop($(sel), { amount: asTac(pts), unit }), 80); };
  const goodSale = (x) => collectionOf(x.c) && /^\d{1,78}$/.test(String(x.id)) && /^\d+$/.test(String(x.price));
  // the last fifty sales of the collection chosen: the feed of every collection together may hold few of them. Read when its activity is looked at.
  async function readColSales() {
    const col = colOfKind(C.kind), k = col && lcAddr(col.address);
    if (!k || C.pane !== 'activity' || Date.now() - (C.colAt[k] || 0) < 60e3) return;
    C.colAt[k] = Date.now();
    try {
      const j = await (await fetch(`${SALES_API}?c=${k}&limit=50`, { signal: AbortSignal.timeout(8000) })).json();
      if (j?.ok && Array.isArray(j.sales)) { C.colSales[k] = j.sales.filter(goodSale); render(); }
    } catch { C.colAt[k] = 0; }
  }
  const VAULT_ACTS_API = 'https://api.tacit.finance/shop/vault/activity';
  // what has happened in the vaults (the API's record), for the feed: of the collection chosen, or of all of them. Without it the feed is whole in everything else.
  const vaultActs = {}, vaultAt = {}, vaultKey = () => (VAULT_KINDS.includes(C.kind) ? C.kind : C.kind === 'all' ? '' : null);
  async function readVaultActs() {
    const k = vaultKey();
    if (k === null || !['activity', 'vaults'].includes(C.pane) || Date.now() - (vaultAt[k] || 0) < 30e3) return;
    vaultAt[k] = Date.now();
    try {
      const j = await (await fetch(`${VAULT_ACTS_API}${k && `?v=${k}`}`, { signal: AbortSignal.timeout(8000) })).json();
      if (j?.ok && Array.isArray(j.rows)) { vaultActs[k] = j.rows.map((r) => ({ v: k, ...r })).filter((r) => VAULT_KINDS.includes(r.v) && /^0x[0-9a-f]{64}$/i.test(r.tx)); render(); }
    } catch { vaultAt[k] = 0; }
  }
  const salesHere = () => { const col = colOfKind(C.kind); return (col && C.colSales[lcAddr(col.address)]) || C.sales?.sales || []; };
  // one card's last sale: from the feed when it is in it, otherwise asked of the API once (null: it has not sold here)
  async function readLast(collection, id) {
    const k = keyOf(collection, id);
    if (k in C.last) return;
    C.last[k] = null;
    try {
      const j = await (await fetch(`${SALES_API}?c=${String(collection).toLowerCase()}&id=${BigInt(id)}&limit=1`, { signal: AbortSignal.timeout(8000) })).json();
      if (!j?.ok) throw new Error('unread');
      const x = j.sales?.[0];
      if (x && /^\d+$/.test(String(x.price))) { C.last[k] = x; if (C.view) renderModal(); }
    } catch { delete C.last[k]; }
  }
  // one card's ownership history (kept in C.hist: undefined = not asked, null = could not be read, else the transfers newest first). A card nobody has looked at before is read from
  // the node while the page waits (`pending`): it is asked for again while its page is open.
  async function readHistory(collection, id, tries = 0) {
    const k = keyOf(collection, id);
    if (!tries && k in C.hist) return;
    C.hist[k] = 'wait';
    let j = null;
    try { j = await (await fetch(`${HISTORY_API}?c=${String(collection).toLowerCase()}&id=${BigInt(id)}`, { signal: AbortSignal.timeout(14000) })).json(); } catch { /* said below */ }
    if (j?.ok && j.pending && tries < 24) { setTimeout(() => { if (C.histOf === k) readHistory(collection, id, tries + 1); else delete C.hist[k]; }, 4000); return; }
    C.hist[k] = j?.ok && !j.pending && Array.isArray(j.transfers) ? { rows: j.transfers.slice().reverse(), more: !!j.more, since: Number(j.since) || 0 } : null;
    if (C.view) renderModal();
  }
  function historyHtml(collection, id) {
    const h = C.hist[keyOf(collection, id)];
    if (h === 'wait') return '<div class="cm-hist"><h4>History</h4><p class="cm-meta">Reading the history…</p></div>';
    if (h === undefined) return '';
    if (h === null) return `<div class="cm-hist"><h4>History</h4><p class="cm-meta">The history could not be read just now. <a href="${esc(cardUrl(collection, id))}" target="_blank" rel="noopener noreferrer">Etherscan has it.</a></p></div>`;
    // our node's record starts at a block: a card older than that says from when, and where the rest is
    const older = h.more ? `${h.since ? `${h.rows.length ? 'This record starts' : 'No transfers since'} ${esc(new Date(h.since * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }))}. ` : ''}Older transfers are on <a href="${esc(cardUrl(collection, id))}" target="_blank" rel="noopener noreferrer">Etherscan</a>.` : '';
    if (!h.rows.length) return older ? `<div class="cm-hist"><h4>History</h4><p class="cm-meta">${older}</p></div>` : '';
    const who = (a) => `${addrLink(a)}${sameAddress(a, W.account) ? ' (you)' : ''}`;
    const row = (x) => `<li><span class="h-when" title="${esc(new Date(x.at * 1000).toISOString().slice(0, 16).replace('T', ' '))} UTC">${esc(agoText(x.at))}</span><span class="h-what">${x.kind === 'mint' ? `Minted to ${who(x.to)}` : x.kind === 'burn' ? `Burned by ${who(x.from)}` : `${who(x.from)} → ${who(x.to)}`}${MK.saleTag(x)}</span><a class="h-tx" href="https://etherscan.io/tx/${esc(x.tx)}" target="_blank" rel="noopener noreferrer" aria-label="Transaction on Etherscan">tx</a></li>`;
    return `<div class="cm-hist"><h4>History</h4><ol>${h.rows.map(row).join('')}</ol>${older ? `<p class="cm-meta">${older}</p>` : ''}</div>`;
  }
  // ── offers: bids on zSwap's Floorboard for these collections (shop/offers.js) ──
  // The board's last 300 bids (and any older one of this wallet's), read from the chain (a few calls: it has had ten in all so far), kept 30 seconds. A bid shows only for a collection the shop sells, paid in TAC or
  // ETH, and only while it is live: what a card's page and the shelf say of offers is worked out again from this list each time it is drawn.
  async function readBids(force = false) {
    if (!SHOP || (!force && Date.now() - C.bidsAt < 30e3)) return;
    C.bidsAt = Date.now();
    try {
      const next = BigInt(await call(FLOOR, nextIdData())), from = next > 300n ? next - 300n : 0n;
      let rows = [];
      for (let s = from; s < next; s += 100n) rows = rows.concat(decodeBids(await call(FLOOR, getBidsData(s, s + 100n < next ? s + 100n : next))));
      if (W.account && from > 0n) {                 // and this wallet's own older ones, whose money the board still holds
        const me = W.account.toLowerCase();
        rows = rows.concat(await olderOwn({ key: `${FLOOR}:${me}`, lo: Number(from), chunk: 100, own: (b) => b.bidder.toLowerCase() === me && b.remaining > 0n,
          read: async (a, b) => decodeBids(await call(FLOOR, getBidsData(BigInt(a), BigInt(b)))) }));
      }
      C.bids = rows;
      render(); renderMine(); if (C.view) renderModal();
    } catch { C.bidsAt = 0; /* no offers are shown until a read works */ }
  }
  const nowSec = () => Math.floor(Date.now() / 1000);
  const priceAtNow = (b) => priceAt(b, nowSec());
  const sellsHere = (c) => !!collectionOf(c);
  const offersOfCard = (collection, id) => (C.bids ? offersFor(C.bids, { collection, tokenId: id, now: nowSec(), tac: TAC, sells: sellsHere }) : []);
  // ── an offer as a card: what it pays now, how it climbs (a small picture), who is bidding, and how it is accepted ──
  const leftText = (secs) => {
    if (secs <= 0) return 'ended';
    const m = Math.max(1, Math.floor(secs / 60)), h = Math.floor(m / 60);
    return m < 60 ? `${m} min` : h < 48 ? `${h} h ${m % 60} min` : `${Math.round(secs / 86400)} days`;
  };
  // the price an offer pays now, shown with the digits a person can read (the exact figure is in the tooltip)
  const nowAmt = (o) => { const u = usdOf(o.pays, o.eth ? ethUsd() : tacUsd()); return `<span title="${esc(full(o.pays))} ${o.eth ? 'ETH' : 'TAC'} right now">${o.eth ? ETH_MARK : TAC_MARK}${esc(amountSafe(o.pays, o.eth ? 4 : 2))} ${o.eth ? 'ETH' : 'TAC'}</span>${u ? `<em class="usd">≈ ${esc(u)}</em>` : ''}`; };
  // the climb as a picture: the price from where it began to the most it reaches, the solid part already travelled, a dot where it is now, and when it ends
  function climbSvg(o) {
    const sym = o.eth ? 'ETH' : 'TAC', c = climbOf(o, nowSec()), from = o.startEach, to = o.endEach, W = 300, H = 104, px = 12, top = 26, bot = 74;
    const x0 = px, x1 = W - px, xn = Math.round((x0 + (x1 - x0) * c.frac) * 10) / 10;
    const y0 = bot, y1 = top, yn = Math.round((y0 + (y1 - y0) * c.frac) * 10) / 10;
    const said = `Rising offer: ${full(from)} ${sym} when it began, ${full(o.pays)} ${sym} now, rising to ${full(to)} ${sym} by the end, ${leftText(c.left)} left.`;
    const lab = (x, y, anchor, text, cls = '') => `<text class="lab ${cls}" x="${x}" y="${y}" text-anchor="${anchor}">${esc(text)}</text>`;
    return `<svg class="ofsvg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(said)}"><title>${esc(said)}</title>
      <line class="base" x1="${x0}" y1="${bot + 10}" x2="${x1}" y2="${bot + 10}"/>
      <line class="fut" x1="${xn}" y1="${yn}" x2="${x1}" y2="${y1}"/><line class="past" x1="${x0}" y1="${y0}" x2="${xn}" y2="${yn}"/>
      <circle class="end" cx="${x1}" cy="${y1}" r="3.5"/><circle class="dot" cx="${xn}" cy="${yn}" r="5.5"/>
      ${lab(x1, 14, 'end', `up to ${amountSafe(to, o.eth ? 4 : 2)} ${sym}`)}
      ${lab(Math.min(Math.max(xn, 24), x1 - 24), c.frac > 0.7 ? yn + 20 : Math.max(yn - 11, 24), 'middle', 'now', 'now')}
      ${lab(x0, H - 2, 'start', `began ${amountSafe(from, o.eth ? 4 : 2)} ${sym}`)}${lab(x1, H - 2, 'end', `ends in ${leftText(c.left)}`)}</svg>`;
  }
  // how a holder takes an offer, said once above the offers
  const OF_HOW = (o) => `<p class="ofexplain"><b>How it works.</b> The bidder's ${o && o.eth ? 'ETH' : 'TAC'} is locked in zSwap's Floorboard. A holder sells to the offer in one transaction and is paid straight away, with no shop fee. A <b>rising</b> offer pays what it has climbed to at that moment.</p>`;
  // `tokenId`: the card a page is about (null on the shelf, where an offer for any card is for whichever card the holder picks); `holds`: this wallet holds it
  function offerCard(o, { tokenId = null, holds = false } = {}) {
    const mineBid = sameAddress(o.bidder, W.account), off = !!C.busy, sym = o.eth ? 'ETH' : 'TAC', name = colOf(o.collection), left = leftText(Math.max(0, o.expiry - nowSec()));
    const act = mineBid ? `<button class="btn ghost" type="button" data-cancelbid="${o.id}" ${off ? 'disabled' : ''}>Cancel my offer</button>`
      : holds && tokenId !== null ? `<button class="btn" type="button" data-accept="${o.id}" data-ac="${esc(o.collection)}" data-at="${esc(String(tokenId))}" ${off ? 'disabled' : ''}>Sell this NFT for ${esc(amountSafe(o.pays, o.eth ? 5 : 4))} ${sym}</button>`
      : o.anyId && tokenId === null ? `<button class="btn${lowOffer(o) ? ' ghost' : ''}" type="button" data-sellto="${o.id}" aria-expanded="${C.sellTo?.id === String(o.id)}" ${off ? 'disabled' : ''}>Sell a ${esc(name)} NFT to this offer</button>` : '';
    const note = mineBid ? '<p class="ofhow">This is your offer. Its money stays locked until a holder sells to it, it ends, or you cancel. An ended offer is not paid back by itself: get it back under Your cards.</p>'
      : !o.anyId && !holds ? '<p class="ofhow">Only the holder of this NFT can sell to this offer.</p>' : '';
    return `<div class="ofcard${o.climbs ? ' rising' : ''}${mineBid ? ' mine' : ''}">
      <div class="ofhead"><span class="ofbadge">${o.climbs ? '▲ Rising offer' : 'Offer'}</span><span class="ofwhat">${o.anyId ? `for any ${esc(name)} NFT` : 'for this NFT'}</span><span class="ofwho">from ${addrLink(o.bidder)}${mineBid ? ' (you)' : ''}</span></div>
      <div class="ofbody"><div class="ofnow"><span class="ofp">${nowAmt(o)}</span><small>${o.climbs ? `pays this now, rising to ${esc(amountSafe(o.endEach, o.eth ? 4 : 2))} ${sym} · ${esc(left)} left` : `a fixed price · ${esc(left)} left`}${tokenId === null && lowOffer(o) ? ` · ${esc(underText(o.pays, floorIn(o.collection, o.eth ? 'eth' : 'tac')))}` : ''}</small></div>${o.climbs ? climbSvg(o) : ''}</div>
      ${note}${act}</div>`;
  }
  // a card's page: the offers it can take (its own, and the collection's floor bids), best first; the holder gets a button to sell, the bidder one to cancel
  function offersHtml(collection, id, holds = false, listingId = null) {
    const list = offersOfCard(collection, id), off = !!C.busy;
    if (C.bids === null) return '';
    const note = C.offerNote ? `<p class="cnote ok" role="status">${C.offerNote}</p>` : '';
    const make = !holds && listingId ? (C.offer?.where === 'modal' && C.offer.cardId === listingId ? offerForm() : `<button class="btn ghost" type="button" data-offer-card="${esc(listingId)}" ${off ? 'disabled' : ''}>Make an offer</button>`) : '';
    if (!list.length && !make && !note) return '';
    const cards = list.slice(0, 3).map((o) => offerCard(o, { tokenId: id, holds })).join('');
    return `<div class="cm-offers"><h4>Offers</h4>${note}${list.length ? OF_HOW(list[0]) + cards + (list.length > 3 ? `<p class="cm-meta">and ${list.length - 3} more</p>` : '') : '<p class="cm-meta">No offers yet.</p>'}${make}${C.noteAt === 'offer' && !(C.offer?.where === 'modal') ? NOTE : ''}</div>`;
  }
  // a tile says so when a bid names its card (a collection's floor bid is on the shelf's top line instead)
  const offerPill = (collection, id) => { const o = offersOfCard(collection, id).find((x) => !x.anyId); return o ? `<small class="offerpill" title="Someone has offered this for it">Offer ${esc(full(o.pays))} ${o.eth ? 'ETH' : 'TAC'}</small>` : ''; };
  // over the tiles, one line: the best offer standing for any card of the collection (or of each that has one), and the way to its order book; with neither, what just sold
  const FLOOR_OF = { zombi: 'zombi', zorgified: 'zombi' };
  // an offer for any card at under half the cheapest listing: it stays in the order book, and nothing on the page pushes a holder towards it
  const lowOffer = (o) => { const f = o.anyId ? floorIn(o.collection, o.eth ? 'eth' : 'tac') : null; return f !== null && isLow(o.pays, anyFor(o.collection, o.eth ? 'eth' : 'tac').price); };
  function floorLine() {
    const best = C.bids ? floorBest(C.bids, { now: nowSec(), tac: TAC, sells: sellsHere }) : {}, one = C.kind === 'all' ? null : colOfKind(C.kind);
    const rows = (one ? [one] : COLLECTIONS.concat(WIDE)).map((col) => { const f = best[lcAddr(col.address)], o = f && [f.tac, f.eth].find((x) => x && !lowOffer(x)); return o ? { col, o } : null; }).filter(Boolean).slice(0, 3);
    if (!rows.length) return one ? '' : justSoldHtml();
    return `<div class="offerhint" role="status">${rows.map(({ col, o }) => `<span>${o.climbs ? '▲ Rising offer' : 'Offer'}: <b>${nowAmt(o)}</b> for any ${esc(col.name)} NFT <button class="linkbtn" type="button" data-kind="${esc(one ? C.kind : col.key)}" data-to="book">See the offer</button></span>`).join('')}</div>`;
  }
  // "Sell a card to this offer": the cards this wallet holds from the collection, each with a button that sells it (the card's own page does the same for one card)
  const floorOfferById = (id) => COLLECTIONS.concat(WIDE).flatMap((c) => floorOffersOf(c.address)).find((o) => String(o.id) === String(id)) || null;
  function sellToHtml() {
    const S = C.sellTo, o = S && floorOfferById(S.id);
    if (!S || !o) return '';
    const name = colOf(o.collection), sym = o.eth ? 'ETH' : 'TAC';
    let body;
    if (!W.account) body = `<p class="cm-meta">Connect the wallet that holds your ${esc(name)} cards.</p><button class="btn" type="button" data-sellto-connect="1">Connect a wallet</button>`;
    else if (!Array.isArray(C.mine)) body = '<p class="cm-meta">Finding your NFTs…</p>';
    else {
      const mine = C.mine.filter((m) => sameAddress(m.collection, o.collection));
      body = mine.length ? `<ul class="selllist">${mine.slice(0, 40).map((m) => `<li><span class="sl-art">${artSlot(m.collection, m.tokenId)}</span><span class="sl-n"><b>${esc(cardName(m.collection, m.tokenId))}</b></span><button class="btn" type="button" data-pickcard="${o.id}:${esc(m.collection)}:${esc(String(m.tokenId))}" ${C.busy ? 'disabled' : ''}>Sell for ${esc(full(o.pays))} ${sym}</button></li>`).join('')}</ul>` : `<p class="cm-meta">This wallet holds no ${esc(name)} cards.</p>`;
    }
    return `<div class="sellto"><h4>Pick the NFT to sell</h4>${body}<button class="linkbtn" type="button" data-sellto-close="1">Close</button></div>`;
  }
  // ── making, cancelling and accepting offers (zSwap's Floorboard) ──
  const colOf = (c) => collectionOf(c)?.name || 'the collection';
  const askingOf = (collection, tokenId) => C.list.find((y) => sameAddress(y.listing.collection, collection) && y.listing.tokenId === BigInt(tokenId))?.listing || null;
  const offerSym = () => (C.offer.cur === 'eth' ? 'ETH' : 'TAC');
  function offerHintText() {
    const O = C.offer, eth = O.cur === 'eth', sp = parsePrice(O.price), ep = O.up ? parsePrice(O.climb) : sp;
    if (!sp) return 'Name the price you would pay.';
    if (O.up && !ep) return 'Name the most it may climb to.';
    const lock = ep >= sp ? ep : sp, u = usdOf(lock, eth ? ethUsd() : tacUsd());
    return `This locks ${esc(full(lock))} ${offerSym()}${u ? ` (about ${esc(u)})` : ''} in zSwap's Floorboard until a holder takes it, it runs out, or you cancel it; what is not used comes back.${O.up ? ` It starts at ${esc(full(sp))} and climbs to ${esc(full(ep))} by the end.` : ''}`;
  }
  // `at`: a price to start from (a rung of the order book), `cur` its currency. `listingId` may be a listing's id or, for a card not on sale, its `collection:id`.
  function openOffer(where, listingId = null, collection = null, { at = null, cur = null } = {}) {
    const x = listingId ? C.list.find((y) => y.id === listingId) : null, [kc, kt] = !x && listingId && /^0x[0-9a-f]{40}:\d+$/.test(listingId) ? listingId.split(':') : [];
    const c = x ? x.listing.collection : kc || collection, t = x ? String(x.listing.tokenId) : kt ?? null;
    // the currency the card, or the collection's cheapest, is priced in
    const own = x ? (x.listing.priceTac > 0n ? 'tac' : 'eth') : floorIn(c, 'tac') || !floorIn(c, 'eth') ? 'tac' : 'eth';
    C.offer = { where, cardId: listingId, collection: c, tokenId: t, cardToken: t, cur: cur || own, price: at ? fillText(at) : '', climb: '', up: false, days: DEFAULT_OFFER_DAYS };
    C.noteAt = 'offer'; C.note = ''; C.offerNote = '';
    // (the form is drawn once the book's code is here: the first press waits for it)
    const ready = book(); renderOfferUi(); ready.then(() => { const f = $('#offerform'); f?.scrollIntoView?.({ block: 'nearest' }); f?.querySelector('input[name="oprice"]')?.focus?.({ preventScroll: true }); });
  }
  const renderOfferUi = () => { render(true); renderMine(true); };
  // the cheapest listing of a collection in one currency
  const floorIn = (collection, cur) => { let f = null; for (const x of C.list) { const p = sameAddress(x.listing.collection, collection) ? askIn(x, cur) : null; if (p !== null && (f === null || p < f)) f = p; } return f; };
  const fillText = (wei) => amountText(wei, 8).replace(/,/g, '');
  const anyFor = (c, cur) => { const k = COLLECTIONS.concat(WIDE).find((x) => sameAddress(x.address, c))?.key; if (VAULT_KINDS.includes(k)) readPrices(); return cheapestWay({ tac: floorIn(c, 'tac'), eth: floorIn(c, 'eth'), vault: C.vaults?.[k]?.buy ?? null, cur, rate: tacUsd() && ethUsd() ? tacUsd() / ethUsd() : null }); };
  const REF_WORD = { floor: 'Floor', vault: 'The vault sells one for', other: 'Cheapest now, about' };
  // what an offer is measured against: the card's own price when it is for this card and it has one, otherwise the collection's floor
  function offerRef() {
    const O = C.offer; if (!O) return null;
    const a = O.tokenId !== null ? askingOf(O.collection, O.tokenId) : null, p = a ? (O.cur === 'eth' ? a.priceEth : a.priceTac) : 0n;
    if (p > 0n) return { price: p, card: true };
    const f = anyFor(O.collection, O.cur);
    return f ? { price: f.price, card: false, by: f.by } : null;
  }
  const shareOfPrice = (price, pc) => { const v = (price * BigInt(pc)) / 100n; return v - (v % 10n ** 10n); };
  function offerForm() {
    const O = C.offer, eth = O.cur === 'eth', sym = offerSym(), ref = offerRef(), mark = eth ? ETH_MARK : TAC_MARK;
    const seg = (name, label, opts) => `<div class="seg" role="radiogroup" aria-label="${label}">${opts.map(([v, t, on]) => `<label class="curopt"><input type="radio" name="${name}" value="${v}" ${on ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div>`;
    const target = O.cardToken !== null ? `<div class="fld"><p class="sf-label">Offer for</p>${seg('otarget', 'What the offer is for', [['card', 'This NFT', O.tokenId !== null], ['floor', `Any ${esc(colOf(O.collection))} NFT`, O.tokenId === null]])}</div>` : '';
    const chips = (attr, list, label) => (ref ? `<div class="kcs guidefill" role="group" aria-label="${label}">${list.map(([pc, t]) => `<button class="kc" type="button" ${attr}="${pc}">${t} <small>${esc(amountSafe(shareOfPrice(ref.price, pc), eth ? 5 : 2))}</small></button>`).join('')}</div>` : '');
    const field = (name, label, value) => `<label class="pricein"><span class="pfx">${mark}</span><input name="${name}" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="${label}" value="${esc(value)}"><span class="sfx">${sym}</span></label>`;
    const goal = ref?.card ? 'its price' : ref?.by === 'vault' ? 'the vault’s price' : ref?.by === 'other' ? 'the cheapest one' : 'the floor';
    return `<form class="sellform offerform" id="offerform" novalidate>
      <h3>${O.tokenId === null ? `Offer for any ${esc(colOf(O.collection))} NFT` : 'Make an offer'}</h3>
      ${target}
      <div class="fld2"><div class="fld"><p class="sf-label">Pay with</p>${seg('ocur', 'Pay with', [['tac', `${TAC_MARK}TAC`, !eth], ['eth', `${ETH_MARK}ETH`, eth]])}</div>
        <div class="fld"><p class="sf-label">Price</p>${seg('okind', 'Fixed or rising', [['fixed', 'Fixed', !O.up], ['rising', '▲ Rising', O.up]])}</div></div>
      <div class="fld"><p class="sf-label">${O.up ? 'Starts at' : 'Your price'}${ref ? `<small>${ref.card ? 'Listed at' : REF_WORD[ref.by]} ${esc(amountSafe(ref.price, eth ? 5 : 2))} ${sym}</small>` : ''}</p>
        ${field('oprice', O.up ? 'Starting price' : 'Your price', O.price)}
        ${chips('data-ofill', O.up ? [[60, '60%'], [70, '70%'], [80, '80%']] : [[70, '70%'], [80, '80%'], [90, '90%']], `A share of ${goal}`)}</div>
      ${O.up ? `<div class="fld"><p class="sf-label">Climbs to at most</p>${field('oup', 'The most it climbs to', O.climb)}${chips('data-oufill', [[90, '90%'], [95, '95%'], [100, `${goal[0].toUpperCase()}${goal.slice(1)}`]], `A share of ${goal}`)}</div>` : ''}
      <label class="to"><span class="sf-label">${O.up ? 'Climbs over' : 'Stands for'}</span><span class="sel"><select name="odays">${OFFER_LASTS.map(([d, t]) => `<option value="${d}" ${Number(O.days) === d ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></span></label>
      <div class="ofprev" id="ofprev" aria-live="polite"></div>
      <p class="hint" id="ohint">${offerHintText()}</p>
      <div class="ofactions"><button class="btn" type="submit" id="ogo" ${C.busy ? 'disabled' : ''}>Make the offer</button><button class="btn ghost" type="button" id="ocancel">Not now</button></div>
      ${C.noteAt === 'offer' ? NOTE : ''}
    </form>`;
  }
  // what the offer being typed would be beside the others, as words and a picture (shop/book.js): drawn as it is typed, without a redraw of the form
  function paintPreview() {
    const el = $('#ofprev'), O = C.offer;
    if (!el || !O || !BK) return;
    const sp = parsePrice(O.price), ep = O.up ? parsePrice(O.climb) : sp, ref = offerRef();
    el.innerHTML = sp && ep ? BK.preview({ offers: O.tokenId === null ? floorOffersOf(O.collection) : offersOfCard(O.collection, O.tokenId), ask: ref?.price ?? null, cur: O.cur, start: sp, end: ep, seconds: Number(O.days) * 86400, forCard: !!ref?.card, by: ref?.by }) : '';
  }
  // one confirmation where the wallet sends calls together, one after another otherwise: the calls are { to, data, value, what }, and sent one by one also { check, done }: `check` is run
  // before the wallet is asked for that call (it throws what to say instead), `done` once it is confirmed
  async function sendAll(calls, who) {
    let hash = null;
    if (calls.length > 1 && await conn.wallet.canBatch().catch(() => false)) {
      say(`Confirm in your wallet: one confirmation to ${calls.map((c) => c.what).join(', then ')}.`);
      try { hash = await conn.wallet.sendCalls(calls.map(({ to, data, value = 0n }) => ({ to, data, value })), { from: who, sent: () => say('Sent. Waiting for it to be confirmed.') }); }
      catch (e) { if (!e?.noBatch) throw e; hash = null; }
    }
    if (!hash) {
      for (const [i, c] of calls.entries()) {
        await c.check?.();
        say(`Confirm in your wallet${calls.length > 1 ? ` (${i + 1} of ${calls.length})` : ''}: ${c.what}.`);
        hash = await conn.wallet.sendTx({ to: c.to, data: c.data, value: c.value || 0n, from: who });
        say('Sent. Waiting for it to be confirmed.');
        const r = await conn.wallet.receipt(hash);
        if (r.status !== '0x1') throw Object.assign(new Error(`That did not go through, and nothing was taken.${txLink(hash)}`), { shown: true });
        c.done?.(hash);
      }
    }
    return hash;
  }
  async function makeOffer() {
    const O = C.offer;
    if (!O || C.busy) return;
    C.noteAt = 'offer';
    if (!W.account) { await connectHere(); return; }
    const eth = O.cur === 'eth', sp = parsePrice(O.price), ep = O.up ? parsePrice(O.climb) : sp;
    if (!sp || (O.up && !ep)) { say('Name your price.', true); return; }
    const t = offerTerms({ collection: O.collection, tokenId: O.tokenId, eth, tac: TAC, startPrice: sp, endPrice: ep, seconds: Number(O.days) * 86400 });
    if (t.error) { say(esc(t.error), true); return; }
    C.busy = 'offer'; renderOfferUi(); say('Checking your balance.');
    let hash = null;
    try {
      const who = W.account, sym = eth ? 'ETH' : 'TAC', calls = [];
      if (eth) {
        const bal = BigInt(await rpc('eth_getBalance', [who, 'latest']));
        if (bal <= t.escrow) { say(`You hold ${esc(full(bal))} ETH. The offer locks ${esc(full(t.escrow))} ETH, and the network fee comes on top.`, true); return; }
      } else {
        const bal = decodeWord(await call(TAC, balanceOfData(who)));
        if (bal === null || bal < t.escrow) { say(`You hold ${bal === null ? 'no readable' : esc(full(bal))} TAC. The offer locks ${esc(full(t.escrow))} TAC. <a href="/?from=ETH&amp;to=TAC">Buy TAC</a>`, true); return; }
        if ((decodeWord(await call(TAC, allowanceData(who, FLOOR))) ?? 0n) < t.escrow) calls.push({ to: TAC, data: approveData(FLOOR, t.escrow), what: `let the board hold the ${esc(full(t.escrow))} TAC the offer locks` });
      }
      calls.push({ to: FLOOR, data: bidData(t.terms), value: eth ? t.escrow : 0n, what: 'make the offer' });
      if (calls.length === 1) {                                 // the offer, as a read, when no approval has to come first
        say('Checking the offer before it is sent.');
        try { await rpc('eth_call', [{ from: who, to: FLOOR, data: calls[0].data, ...(eth ? { value: hex(t.escrow) } : {}) }, 'latest']); }
        catch (e) { if (!e?.revert) throw new Error('Could not reach the network to check this. Nothing was sent.'); say('The board would refuse this offer. Nothing was sent.', true); return; }
      }
      hash = await sendAll(calls, who);
      C.offerNote = `Offer made: ${esc(full(t.escrow))} ${sym} is locked until a holder takes it, it runs out, or you cancel it.${txLink(hash)}`;
      C.offer = null; C.noteAt = null; say('');
      await readBids(true);
    } catch (e) {
      if (e?.shown) say(e.message, true);
      else if (hash && !e?.replaced) say(`Sent, not confirmed yet.${txLink(hash)} Check it there before offering again.`, true);
      else say(esc(e?.message || 'It did not go through.'), true);
    } finally { C.busy = null; renderOfferUi(); }
  }
  async function cancelOffer(id) {
    const b = (C.bids || []).find((x) => String(x.id) === String(id));
    if (!b || C.busy) return;
    if (!W.account) { await connectHere(); return; }
    C.noteAt = 'offer'; C.busy = 'offer'; renderOfferUi();
    let hash = null;
    try {
      say('Confirm in your wallet. This closes the offer and gives back everything it still locks.');
      hash = await sendAll([{ to: FLOOR, data: cancelBidData(b.id, String(b.quote).toLowerCase() === WETH.toLowerCase()), what: 'cancel the offer' }], W.account);
      C.offerNote = `Offer closed: what it locked is back in your wallet.${txLink(hash)}`; say('');
      await readBids(true);
    } catch (e) {
      if (e?.shown) say(e.message, true); else if (hash && !e?.replaced) say(`Sent, not confirmed yet.${txLink(hash)}`, true); else say(esc(e?.message || 'It did not go through.'), true);
    } finally { C.busy = null; renderOfferUi(); }
  }
  async function acceptOffer(bidId, collection, tokenId) {
    const o = offersOfCard(collection, tokenId).find((x) => String(x.id) === String(bidId));
    if (C.busy) return;
    C.noteAt = 'offer';
    if (!o) { say('That offer has ended.', true); return; }
    if (!W.account) { await connectHere(); return; }
    C.busy = 'offer'; renderOfferUi(); say('Checking the NFT and the offer.');
    let hash = null;
    try {
      const who = W.account, id = BigInt(tokenId), calls = [];
      if (!sameAddress(decodeAddress(await call(collection, ownerOfData(id))), who)) { say('This NFT is no longer in this wallet.', true); return; }
      const approved = decodeBool(await call(collection, isApprovedForAllData(who, FLOOR)));
      if (approved !== true) calls.push({ to: collection, data: setApprovalForAllData(FLOOR), what: `let the board take your ${esc(colOf(collection))} NFT when you accept (once for the collection)` });
      // (a climbing offer pays a little less at the newest block's time than at this clock's: the least taken is what it paid a minute ago)
      const bid = C.bids?.find((b) => b.id === o.id), least = bid ? proceedsFor(bid, nowSec() - 60) : o.pays;
      let sold = null;
      const hit = { to: FLOOR, data: hitNftData(o.id, [id], least < o.pays ? least : o.pays, o.eth), done: (h) => { sold = h; }, what: `accept ${esc(full(o.pays))} ${o.eth ? 'ETH' : 'TAC'}` };
      calls.push(hit);
      if (calls.length === 1) {
        say('Checking the offer before it is sent.');
        try { await rpc('eth_call', [{ from: who, to: FLOOR, data: hit.data }, 'latest']); }
        catch (e) { if (!e?.revert) throw new Error('Could not reach the network to check this. Nothing was sent.'); say('That offer cannot be taken now: it was taken, cancelled or has ended. Nothing was sent.', true); readBids(true); return; }
      }
      const mineListing = myListing({ collection, tokenId: id });
      if (mineListing) calls.push({ to: shopFor(mineListing), data: cancelData(mineListing.listing), what: 'take your listing of it off sale' });
      try { hash = await sendAll(calls, who); } catch (e) { if (!sold) throw e; hash = sold; }      // sold: the listing left behind cannot sell a card that has gone
      C.offerNote = `Sold to the offer: ${esc(full(o.pays))} ${o.eth ? 'ETH' : 'TAC'} is in your wallet.${txLink(hash)}`; say('');
      if (Array.isArray(C.mine)) C.mine = C.mine.filter((m) => !(sameAddress(m.collection, collection) && BigInt(m.tokenId) === id));
      closeModal(false);
      await readBids(true); readShelf();
    } catch (e) {
      if (e?.shown) say(e.message, true); else if (hash && !e?.replaced) say(`Sent, not confirmed yet.${txLink(hash)}`, true); else say(esc(e?.message || 'It did not go through.'), true);
    } finally { C.busy = null; renderOfferUi(); }
  }
  // what is typed and chosen in the offer form is kept as it is (the hint and the picture follow without a redraw, so the keyboard stays where it is)
  const offerTyped = () => { const h = $('#ohint'); if (h) h.innerHTML = offerHintText(); paintPreview(); };
  function onOfferInput(e) {
    if (!C.offer || !e.target.closest?.('#offerform')) return;
    const n = e.target.name;
    if (n === 'oprice') C.offer.price = e.target.value; else if (n === 'oup') C.offer.climb = e.target.value; else return;
    offerTyped();
  }
  // a rising offer starts, unless prices are typed already, at 80% of the floor (or of the card's price) and climbs to it
  function riseFrom(O) {
    const ref = offerRef(); if (!ref) return;
    const s = parsePrice(O.price);
    if (!s || s >= ref.price) O.price = fillText(shareOfPrice(ref.price, 80));
    if (!parsePrice(O.climb)) O.climb = fillText(ref.price);
  }
  function onOfferChange(e) {
    if (!C.offer || !e.target.closest?.('#offerform')) return;
    const n = e.target.name, O = C.offer, v = e.target.value, again = () => { renderOfferUi(); $(`#offerform [name="${n}"]:checked`)?.focus?.({ preventScroll: true }); };
    if (n === 'ocur') { O.cur = v === 'eth' ? 'eth' : 'tac'; O.price = ''; O.climb = ''; if (O.up) riseFrom(O); again(); }      // (an amount of one is not an amount of the other)
    else if (n === 'okind') { O.up = v === 'rising'; if (O.up) riseFrom(O); again(); }
    else if (n === 'otarget') { O.tokenId = v === 'floor' ? null : O.cardToken; again(); }
    else if (n === 'odays') { O.days = Number(v) || DEFAULT_OFFER_DAYS; offerTyped(); }
  }
  // a press that is about offers: true when it was one
  function onOfferClick(t) {
    const d = t.dataset;
    if (d.offerCard) { if (!C.busy) openOffer('modal', d.offerCard); return true; }
    if (d.offerFloor) { if (!C.busy) { if (C.pane !== 'book' || C.view) { if (C.view) closeModal(false); go({ pane: 'book' }); } openOffer('shelf', null, d.offerFloor); } return true; }
    if (d.offerOpen || d.offerAt) { const col = colOfKind(C.kind); if (!C.busy && col) openOffer('shelf', null, col.address, { at: d.offerAt ? BigInt(d.offerAt) : null, cur: d.offerCur || (C.bookCur === 'eth' ? 'eth' : null) }); return true; }
    if (d.accept) { acceptOffer(d.accept, d.ac, d.at); return true; }
    if (d.sellto) {
      const id = d.sellto, o = floorOfferById(id);
      C.sellTo = C.sellTo?.id === id || !o ? null : { id, collection: o.collection };
      if (C.sellTo && W.account && !Array.isArray(C.mine) && !C.scanning) scanMine();
      render(true); if (C.sellTo) setTimeout(() => $('#cards .sellto')?.scrollIntoView?.({ block: 'nearest' }), 0);
      return true;
    }
    if (d.selltoConnect) { connectHere().then((ok) => { if (ok && !Array.isArray(C.mine) && !C.scanning) scanMine(); render(true); }); return true; }
    if (d.selltoClose) { C.sellTo = null; render(true); return true; }
    if (d.pickcard) { const [bid, col, tok] = d.pickcard.split(':'); C.sellTo = null; acceptOffer(bid, col, tok); return true; }
    if (d.cancelbid) { cancelOffer(d.cancelbid); return true; }
    if (t.id === 'ocancel') { if (!C.busy) { C.offer = null; C.noteAt = null; renderOfferUi(); } return true; }
    if (d.ofill || d.oufill) {
      const O = C.offer, ref = offerRef();
      if (O && ref) { const v = fillText(shareOfPrice(ref.price, Number(d.ofill || d.oufill) || 0)); if (d.ofill) O.price = v; else O.climb = v; const f = $(`#offerform [name="${d.ofill ? 'oprice' : 'oup'}"]`); if (f) f.value = v; offerTyped(); }
      return true;
    }
    return false;
  }
  // the offers this wallet has open, with Cancel, and its ended ones that still hold its money: under Your cards
  function yourOffersHtml() {
    if (!W.account || !C.bids) return '';
    const mine = mineOpen(C.bids, W.account, nowSec());
    if (!mine.length && !C.offerNote) return '';
    const rows = mine.map((b) => {
      const eth = String(b.quote).toLowerCase() === WETH.toLowerCase(), sym = eth ? 'ETH' : 'TAC', ended = nowSec() >= b.startTime + b.duration;
      const pays = ended ? b.locked : priceAtNow(b);   // an ended offer: what is still locked, which is what comes back
      return `<li><span class="of-p">${amt(pays, eth)}</span><span class="of-w">${b.ids.length ? `for ${b.ids.length === 1 ? esc(cardName(b.token, b.ids[0])) : `${b.ids.length} named NFTs`}` : `for any ${esc(colOf(b.token))} NFT`}${ended ? ' · ended, still locked' : `${b.endPrice > b.startPrice ? `, climbing to ${esc(full(b.endPrice))} ${sym}` : ''} · ${esc(untilText(BigInt(b.startTime + b.duration)))}`}</span><button class="linkbtn" type="button" data-cancelbid="${b.id}" ${C.busy ? 'disabled' : ''}>${ended ? `Get your ${sym} back` : 'Cancel'}</button></li>`;
    }).join('');
    return `<div class="yoffers"><h4>Your offers</h4>${C.offerNote ? `<p class="cnote ok" role="status">${C.offerNote}</p>` : ''}<ul>${rows}</ul></div>`;
  }
  const lastLine = (collection, id) => { const x = C.last[keyOf(collection, id)]; return x ? `<p class="cm-meta cm-last">Last sold for ${amt(BigInt(x.price), !!x.eth)} · ${esc(agoText(x.at))}</p>` : ''; };
  // the price guide above the list: the median, the range and what has traded, for the collection chosen above (or all of them)
  // (one quiet line under the chart: what was paid, apart from the figures the top of the page already has)
  function salesStatsHtml() {
    const sm = salesSummary(salesHere(), C.kind), g = sm && (sm.tac || sm.eth);
    if (!g) return '';
    const eth = !sm.tac, sym = eth ? 'ETH' : 'TAC', dp = eth ? 4 : 2, u = usdOf(g.median, eth ? ethUsd() : tacUsd()), one = g.min === g.max;
    return `<p class="paidline"><span>Last ${sm.n === 1 ? 'sale' : `${sm.n} sales`}</span>${one ? '' : `<span>from <b>${esc(amountSafe(g.min, dp))}</b> to <b>${esc(amountSafe(g.max, dp))} ${sym}</b></span>`}<span>${one ? 'at' : 'median'} <b>${esc(amountSafe(g.median, dp))} ${sym}</b>${u ? ` (${esc(u)})` : ''}</span></p>`;
  }
  // one line above the shelf when something sold in the last day (of the collection chosen, if one is): momentum, and a price to measure against
  function justSoldHtml() {
    const sm = C.sales ? salesSummary(C.sales.sales, C.kind) : null, x = sm?.last;
    if (!x || Math.floor(Date.now() / 1000) - Number(x.at) > 86400) return '';
    return `<p class="justsold" role="status"><span class="jsdot" aria-hidden="true"></span><b>${esc(cardName(x.c, x.id))}</b> sold ${esc(agoText(x.at))} for ${amt(BigInt(x.price), !!x.eth)}</p>`;
  }

  // ── which collections the shop takes ──
  // The ops multisig allows collections one at a time (TacitShop.allowed), so a collection can be shown here before it can be sold: its cards are listed under Your cards with
  // Sell held back, and its chip and name stay off the shelf until the shop says yes. A read that fails changes nothing (a refused listing is caught by its own check).
  const lcAddr = (a) => String(a).toLowerCase();
  const isOpen = (collection) => C.open[lcAddr(collection)] !== false;
  async function readOpen() {
    if (!SHOP || Date.now() - C.openAt < 10 * 60e3) return;
    C.openAt = Date.now();
    await Promise.all([...COLLECTIONS, ...WIDE].map((c) => call(SHOP, allowedData(c.address)).then((r) => { const v = decodeBool(r); if (v !== null) C.open[lcAddr(c.address)] = v; }, () => {})));
    render(); renderMine();
  }

  // ── reading the shelf ──
  async function logsBetween(address, topics, from, to) {
    try { return await rpc('eth_getLogs', [{ address, fromBlock: hex(from), toBlock: hex(to), topics }]); }
    catch (e) {
      if (to - from < 100) throw e;                        // a node that will not give a long range gives a short one (some cap ranges at 100 blocks)
      const mid = Math.floor((from + to) / 2);
      return [...await logsBetween(address, topics, from, mid), ...await logsBetween(address, topics, mid + 1, to)];
    }
  }
  // The scan of the shop's events is kept in this browser (compacted: what still stands, and bare marks for what ended), so a return visit reads only the blocks after the last
  // visit's, less 64 of them, and not every event since the shop was deployed (about 140 KB from a public node). It is a head start and no more: every listing it gives is still
  // checked against the chain (stillGood) before it is shown, and a copy that is not whole for this shop and start block is ignored.
  const SETTLE = 12, SCAN_KEY = 'tacit-shop-cards-scan-v2', kept = { to: SCAN_FROM - 1, logs: [] };
  try { const s = SHOP && validCardsScan(JSON.parse(localStorage.getItem(SCAN_KEY) || 'null'), SHOPS, SCAN_FROM); if (s) { kept.to = s.to; kept.logs = s.logs; } } catch { /* no copy, or not readable: read it all */ }
  // A first visit has no copy: it starts from our node's fold of the shop's events (one read, SCAN_API) and reads from a public node only the blocks after it. The same checks apply as to
  // the browser's own copy (validCardsScan), and each listing is still checked against the chain before it is shown; an answer that does not come or is not whole leaves the read to start
  // from the shop's first block, as before.
  // One read of it, however many shelf reads ask: they start together, and a second that passed a flag but not the answer would read the whole chain for nothing.
  let seedP = null;
  function seedScan() {
    if (!SHOP || kept.to >= SCAN_FROM) return Promise.resolve();
    return (seedP ||= (async () => {
      try {
        const s = validCardsScan(await (await fetch(SCAN_API, { signal: AbortSignal.timeout(7000) })).json(), SHOPS, SCAN_FROM);
        if (s && s.to > kept.to) { kept.to = s.to; kept.logs = s.logs; }
      } catch { /* read it all from the chain */ }
    })());
  }
  let scanSavedAt = 0;
  function saveScan() {
    if (Date.now() - scanSavedAt < 60e3) return;
    scanSavedAt = Date.now();
    try { const j = JSON.stringify(cardsScan(SHOPS, SCAN_FROM, kept.to, kept.logs)); if (j.length < 1.5e6) localStorage.setItem(SCAN_KEY, j); } catch { /* no room: the next visit reads it all */ }
  }
  let shelfGen = 0;
  // The shelf as soon as it can be shown: the copy this browser kept from its last visit, then the API's validated shelf (one read), both before the chain is read. The chain
  // read (below) still runs, to confirm them and to know every live listing of each seller; it only redraws the page when it finds something different.
  const SHELF_KEY = 'tacit-shop-cards-v1';
  function showFast(list) {
    const now = BigInt(Math.floor(Date.now() / 1000)), next = list.filter((x) => x.listing.expiry >= now);
    follow(next);
    C.list = next; C.loaded = true; C.failed = false;
    wantRanks();                                            // the shelf is here: now we know which groups of ranks are worth reading
    render(); renderMine();
  }
  async function fastShelf() {
    if (C.loaded || C.fastBusy) return;
    C.fastBusy = true;
    try {
      try { const c = JSON.parse(localStorage.getItem(SHELF_KEY) || 'null'); if (c && Date.now() - c.at < 6 * 3600e3 && !C.chainDone && !C.loaded) { const l = listingsFromApi(c.rows); if (l.length) showFast(l); } } catch { /* no copy */ }
      // the whole shelf in one answer (the page's head has already asked: index.html preloads the same address); if it does not fit, the rest is asked for together
      const page = async (cursor) => { const j = await (await fetch(`${LISTINGS_API}?limit=500&cursor=${cursor}`, { signal: AbortSignal.timeout(7000) })).json(); if (!j?.ok || !Array.isArray(j.listings)) throw new Error('no shelf'); return j; };
      const a = await page(0), step = Number(a.next) || 0, rest = [];
      for (let at = step; step && at < a.total && rest.length < 12; at += step) rest.push(page(at));
      const rows = [a, ...await Promise.all(rest)].flatMap((x) => x.listings);
      if (!C.chainDone) showFast(listingsFromApi(rows));
    } catch { /* the chain read shows the shelf */ }
    finally { C.fastBusy = false; }
  }
  const shelfSig = (list) => list.map((x) => `${x.id}:${x.listing.priceTac}:${x.listing.priceEth}`).sort().join();
  // The card open here was listed again at another price, which is a new listing: a price that falls is posted anew each time, and a seller can name another. The card moves to the new
  // listing. The buy panel moves with it only if that asks no more, so nobody pays more than the price they pressed Buy on.
  function follow(next) {
    const was = C.list.find((x) => x.id === (C.view?.id || C.pick)), to = was ? listedAgain(was, next) : null;
    if (!to || C.chain?.id === was.id || C.sf.some((o) => o.record.listingId === was.id && o.record.sent)) return;
    // the old listing is being paid, or a payment for it may still settle: the card stays on it until that is known
    if (C.busy || priv.paymentWarning(was.id)) { next[next.indexOf(to)] = was; return; }
    const fine = noDearer(to, was), same = to.listing.priceTac === was.listing.priceTac && to.listing.priceEth === was.listing.priceEth;
    if (C.view?.id === was.id) C.view = { ...C.view, id: to.id };
    if (C.offer?.cardId === was.id) C.offer.cardId = to.id;  // an offer is for the card, whatever it asks
    if (C.pick === was.id) {
      C.pick = fine ? to.id : null;
      if (!same) { C.noteAt = to.id; C.note = fine ? 'The price just went down.' : 'The seller just changed the price.'; C.bad = !fine; }
      if (fine) compare(to.id);
    }
    // drawn even under someone typing the address the card goes to: what they typed, and where they were in it, stay (an offer being typed names its own price, and is left alone)
    setTimeout(() => {
      if (C.view?.id !== to.id || typing('#offerform')) return;
      const el = document.activeElement, at = el?.id === 'cto' ? [el.selectionStart, el.selectionEnd] : null;
      renderModal(true);
      if (at) $('#cto')?.setSelectionRange(...at);
    }, 0);
  }
  async function readShelf() {
    fastShelf();
    if (!SHOP) { C.loaded = true; render(); return; }
    const gen = ++shelfGen;                               // one shelf at a time: a read that started earlier and ends later is dropped
    try {
      await seedScan();
      const head = Number(BigInt(await rpc('eth_blockNumber', []))), settled = head - SETTLE, at = (l) => Number(BigInt(l.blockNumber));
      C.head = { block: head, at: nowSec() };
      if (kept.to > head) { kept.to = SCAN_FROM - 1; kept.logs = []; }       // a start past the chain's head is not one: read it all
      const fresh = kept.to < head ? await logsBetween(SHOPS, [CARD_TOPICS_ALL], kept.to + 1, head) : [];
      if (settled > kept.to) { kept.logs.push(...fresh.filter((l) => at(l) <= settled)); kept.logs = compactCards(kept.logs); kept.to = settled; saveScan(); }
      const logsNow = [...kept.logs, ...fresh.filter((l) => at(l) > kept.to)];
      const folded = foldCards(logsNow);
      C.allLive = foldCards(logsNow, undefined, { all: true });
      const good = await stillGood(folded);
      if (gen !== shelfGen) return;
      // listings this page just posted stay shown until a node has them
      const local = C.list.filter((x) => x.local && !good.some((y) => y.id === x.id) && x.listing.expiry >= BigInt(Math.floor(Date.now() / 1000)));
      const next = [...good, ...local], same = C.loaded && shelfSig(C.list) === shelfSig(next);
      follow(next);
      C.list = next; C.chainDone = true; C.sameShelf = same; wantRanks();
      C.loaded = true; C.failed = false;
      try { localStorage.setItem(SHELF_KEY, JSON.stringify({ at: Date.now(), rows: listingRows(good) })); } catch { /* no room */ }
      if (C.pick && !C.list.some((x) => x.id === C.pick) && !C.busy) { C.pick = null; C.noteAt = 'shelf'; C.note = 'That NFT just sold or was taken off sale.'; C.bad = true; }
    } catch { if (gen !== shelfGen) return; C.failed = !C.loaded; }
    if (C.sameShelf) { C.sameShelf = false; renderMine(); } else { render(); renderMine(); }
    chainCheck();
    readHybrids(C.list.filter((x) => kindOf(x.listing.collection, x.listing.tokenId) === 'zorgz').map((x) => x.listing.tokenId));
  }
  // each listing against its collection and the shop, in one read: still the seller's card, the shop still approved, not sold or called back
  async function stillGood(list, read = null) {
    if (!list.length) return [];
    const reader = read ? (to, data) => read('eth_call', [{ to, data }, 'latest']) : call;
    const calls = list.flatMap((x) => [{ to: x.listing.collection, data: ownerOfData(x.listing.tokenId) }, { to: x.listing.collection, data: isApprovedForAllData(x.listing.seller, shopFor(x)) }, { to: shopFor(x), data: doneData(x.id) }]);
    const out = [];
    for (let i = 0; i < calls.length; i += 300) out.push(...decodeBatch(await reader(MULTICALL3, encodeBatch(calls.slice(i, i + 300))), Math.min(300, calls.length - i)));
    return list.filter((x, i) => sameAddress(decodeAddress(out[3 * i]), x.listing.seller) && decodeBool(out[3 * i + 1]) === true && decodeBool(out[3 * i + 2]) === false);
  }

  // ── rarity: a group's OpenRarity ranks, read once per group (and again after ten minutes) ──
  // A group's ranks are about a hundred kilobytes, so only the groups actually on this page are read: the collections on the shelf and in this wallet's cards, and no more.
  // Reading all four on every visit fetched a third of a megabyte, most of it for collections with nothing for sale.
  const ranksWanted = () => {
    const want = new Set();
    for (const x of [...(C.list || []), ...(C.allLive || [])]) want.add(kindOf(x.listing.collection, x.listing.tokenId));
    for (const m of C.mine || []) want.add(kindOf(m.collection, m.tokenId));
    if (C.kind && C.kind !== 'all') want.add(C.kind);
    if (C.sort === 'rare') for (const g of RARITY_GROUPS) want.add(g);     // sorting by rarity compares the groups against each other: all of them are needed
    return RARITY_GROUPS.filter((g) => want.has(g) && !C.ranks[g]);
  };
  async function readRanks() {
    const want = ranksWanted();
    if (!want.length || Date.now() - C.ranksAt < 10 * 60e3) return;
    C.ranksAt = Date.now();
    await Promise.all(want.map(async (g) => {
      try { const j = await (await fetch(`${RARITY_API}?group=${g}`, { signal: AbortSignal.timeout(10000) })).json(); if (j?.ok && j.ranks) { C.ranks[g] = { n: Number(j.n), ranks: j.ranks }; delete C.ranksBad[g]; } else C.ranksBad[g] = true; } catch { C.ranksBad[g] = true; /* the shelf shows without ranks */ }
    }));
    render(); renderMine();
  }
  // a group that comes into view later (the shelf read, a filter, a wallet's cards, Rarest first) is read then
  const wantRanks = () => { if (ranksWanted().length) { C.ranksAt = 0; readRanks(); } };
  const rankOf = (collection, id) => { const g = C.ranks[kindOf(collection, id)]; const r = g?.ranks?.[String(BigInt(id))]; return r ? { r: Number(r), n: g.n } : null; };
  const rankLine = (collection, id) => { const k = rankOf(collection, id); return k ? `<small class="rank" title="Rarity rank, as OpenSea ranks NFTs (OpenRarity): 1 is the rarest">Rank ${k.r.toLocaleString('en-US')} of ${k.n.toLocaleString('en-US')}</small>` : ''; };

  // ── transmuted: a zOrg already used to make a Zorgified Zombi (its hybrid, HYBRID_OFFSET + id, already exists on Project Zombi) can never be used again. Checked
  // fresh each time the shelf or a wallet's cards are read, for whichever zOrgz are shown, so a buyer sees this before paying for one meaning to transmute it. ──
  async function readHybrids(ids) {
    const list = [...new Set(ids.map((id) => BigInt(id).toString()))];
    if (!list.length) return;
    try {
      const out = decodeBatch(await call(MULTICALL3, encodeBatch(list.map((id) => ({ to: ZOMBI, data: ownerOfData(HYBRID_OFFSET + BigInt(id)) })))), list.length);
      C.hybrid = { ...C.hybrid, ...Object.fromEntries(list.map((id, i) => [id, out[i] !== null])) };
      render(); renderMine();
    } catch { /* shown without the flag this pass */ }
  }
  const isTransmuted = (collection, id) => kindOf(collection, id) === 'zorgz' && C.hybrid[String(BigInt(id))] === true;
  const transmutedBadge = (collection, id) => (isTransmuted(collection, id) ? '<small class="transmuted" title="Already used to make a Zorgified Zombi: it can never transmute again">Transmuted</small>' : '');
  const transmutedLine = (collection, id) => (isTransmuted(collection, id) ? '<p class="cm-meta cm-transmuted">Already transmuted into a Zorgified Zombi, so it can’t be used for one again.</p>' : '');

  // ── art: each card's own tokenURI, read once and kept ──
  // `first`: wanted now (a card's page, the viewer), ahead of the tiles waiting. `lite`: the picture alone will do (a tile): a zOrg's is drawn here from its number, so a
  // tile of one asks nothing of anyone, and its traits and story are read when something shows them (its page, the viewer, a filter, a word typed).
  const artQueue = [], artFirst = []; let artBusy = 0, manyBusy = 0, manyFails = 0;
  function wantArt(collection, id, { first = false, lite = false } = {}) {
    const k = keyOf(collection, id), had = art.get(k), drawn = had && had !== 'wait' && had.partial;
    if (had !== undefined && !(drawn && !had.asked && !lite)) {
      if (first && had === 'wait') { const i = artQueue.findIndex((x) => x.k === k); if (i >= 0) { artFirst.push(artQueue.splice(i, 1)[0]); pumpArt(); } }
      return;
    }
    if (sameAddress(collection, VANITY_MARKET)) { art.set(k, 'wait'); vanityArt(collection, id, k); paintArt(k); return; }
    if (drawn) had.asked = true;
    else if (sameAddress(collection, COLLECTIONS[1].address)) {
      try { art.set(k, { image: `data:image/svg+xml;base64,${btoa(zorgzSvg(Number(id), 256))}`, name: null, description: null, attributes: [], partial: true, asked: !lite }); } catch { art.set(k, 'wait'); }
      if (lite && art.get(k) !== 'wait') { paintArt(k); return; }
    } else art.set(k, 'wait');
    const x = { collection, id, k }, ask = () => { (first ? artFirst : artQueue).push(x); pumpArt(); };
    // (one of this wallet's own that this device has shown before: the picture is here, and the rest of it is read when something shows that)
    if (lite && short(id) && isMine(k)) keptPicture(collection, BigInt(id)).then((image) => (image ? artHere(x, { image, name: null, description: null, attributes: [], partial: true }) : ask())); else ask();
    paintArt(k);
  }
  // A vanity token's card: its nonce and address are read from the market (two eth_calls), the picture is drawn from the address here, no server. A token the market does not know
  // (burned, or never minted) is a card with no art.
  async function vanityArt(collection, id, k) {
    try {
      const td = String(await call(collection, getTokenDataData(id))).replace(/^0x/, '');
      if (td.length < 128 || BigInt('0x' + td.slice(0, 64)) !== 1n) throw new Error('not a token');
      const nonce = BigInt('0x' + td.slice(64, 128));
      const addr = decodeAddress(await call(collection, computeAddressData(id, nonce)));
      const image = addr ? vanityArtUrl(addr) : '';
      if (!image) throw new Error('no address');
      const bits = leadingZeroBits(addr), zeros = addr.slice(2).match(/^0*/)[0].length;
      art.set(k, { image, name: `${zeros} zeros · …${addr.slice(-6)}`, address: addr,
        description: `The right to deploy any contract to ${addr}, on Ethereum, through the vanity market. Burn this token with its init code and the contract lands at exactly this address.`,
        attributes: [{ trait_type: 'Zero bits', value: bits }, { trait_type: 'Leading zeros', value: zeros }, { trait_type: 'Nonce', value: Number(nonce) }] });
    } catch { art.set(k, null); }
    paintArt(k); renderSoon();
  }
  // The server reads a card for a visitor a card at a time and counts them (worker/src/index.js /nft/art: forty at once, then one every second and a half), which suits a
  // shelf and not a walk through a whole collection. The page keeps the same count: while it has reads left a card is asked of the server (the browser keeps the answer for a
  // day, so the shelf of a second visit asks nothing), and past that the cards waiting are read from their own contract, sixteen in one call.
  let apiLeft = 36, apiAt = Date.now();
  const apiTake = () => { const now = Date.now(), back = Math.floor((now - apiAt) / 1500); if (back > 0) { apiLeft = Math.min(36, apiLeft + back); apiAt = now; } if (apiLeft <= 0) return false; apiLeft--; return true; };
  // (the server reads collections with short ids; a name's or an address's id is a hash, which it refuses)
  const short = (id) => String(BigInt(id)).length < 10;
  // a card's metadata from the server (read once from the contract, cached for a day, the same for everyone): undefined when it did not answer, and the card's own contract is asked.
  // This wallet's own are asked for by the private route, since those asked for together say whose they are, and each picture is kept on this device. (One route for the visit: when it fails it is
  // left alone for a minute, and the contracts are asked at once.)
  let roadP = null;
  const byRoad = async (...a) => (await (roadP ||= road().catch((e) => { roadP = null; throw e; })))(...a);
  async function metaFromApi(collection, id) {
    const t0 = Date.now(), mine = isMine(keyOf(collection, id));
    try {
      const r = await (mine ? byRoad : fetch)(`${ART_API}?c=${String(collection).toLowerCase()}&id=${BigInt(id)}`, { signal: AbortSignal.timeout(mine ? 25000 : 10000) });
      if (r.status === 429) apiLeft = 0;                                    // the server's own count ran out first: the contract is asked from here on
      const j = await r.json();
      if (Date.now() - t0 < 30 && apiLeft < 36) apiLeft++;                  // (the browser had it: nothing was asked of the server)
      if (j?.ok && /^data:image\/(svg\+xml|png|gif|webp)[;,]/.test(j.image || '')) { if (mine) keepPicture(collection, BigInt(id), j.image); return { image: j.image, name: j.name ?? null, description: j.description ?? null, attributes: Array.isArray(j.attributes) ? j.attributes.slice(0, 24) : [] }; }
    } catch { /* the contract is asked below */ }
    return undefined;
  }
  // what a read brought: kept, shown where the card's picture stands, and told to whatever was waiting on it
  function artHere(x, m) {
    // a read that failed is forgotten (a zOrg keeps its drawn picture, and may be asked again), so the next drawing asks again; a card with no art is kept as none
    if (m === undefined) { const had = art.get(x.k); if (had && had !== 'wait' && had.partial) had.asked = false; else art.delete(x.k); } else art.set(x.k, m);
    paintArt(x.k);
    if (C.view?.card && keyOf(C.view.card.c, C.view.card.t) === x.k) renderModal();
    VW?.touch();
    // a picture that brings a name (.wei, .gwei), or traits something on the page is waiting for: the shelf, once for all that arrive together
    if (m && (C.filt || wordy() || ['wns', 'gns'].includes(kindOf(x.collection, x.id)))) renderSoon();
  }
  const fromChain = (x) => call(x.collection, tokenURIData(x.id)).then((r) => parseTokenUri(decodeString(r)), () => undefined);
  const readEach = (list, api = true) => { const done = () => { artBusy--; pumpArt(); }; Promise.all(list.map((x) => (api && short(x.id) ? metaFromApi(x.collection, x.id) : Promise.resolve(undefined)).then((m) => m ?? fromChain(x)).then((m) => artHere(x, m)))).then(done, done); };
  // (this wallet's own go sixteen to an envelope of the private route, so those waiting go together and take one place)
  const withOwn = (x) => { const list = [x], own = (y) => short(y.id) && isMine(y.k); if (own(x)) for (let i = 0; i < artQueue.length && list.length < 16; i++) if (own(artQueue[i]) && apiTake()) list.push(...artQueue.splice(i--, 1)); return list; };
  // sixteen cards of one collection in one call (Multicall3): each answer is the card's own tokenURI, as a read of one gives it. A call that fails sends its cards back to be
  // read one by one, and after two such the page stops trying (a node that will not run so much in one call).
  async function readMany(list) {
    let out = null;
    try { out = decodeBatch(await call(MULTICALL3, encodeBatch(list.map((x) => ({ to: x.collection, data: tokenURIData(x.id) })))), list.length); manyFails = 0; } catch { manyFails++; }
    artBusy--; manyBusy--;
    list.forEach((x, i) => {
      if (!out) { artQueue.unshift(x); return; }
      let m;
      try { m = out[i] ? parseTokenUri(decodeString(out[i])) : null; } catch { m = undefined; }
      artHere(x, m);
    });
    pumpArt();
  }
  // the placeholders on the screen, or close below it: their cards are read before the ones further down
  const artInView = () => { const vis = new Set(), h = window.innerHeight || 800; for (const el of document.querySelectorAll('#cards div.art.wait[data-art], #mine div.art.wait[data-art]')) { const r = el.getBoundingClientRect(); if (r.width && r.bottom > -200 && r.top < h + 500) vis.add(el.dataset.art); } return vis; };
  function pumpArt() {
    while (artBusy < 10 && (artFirst.length || artQueue.length)) {
      if (artFirst.length) { artBusy++; readEach([artFirst.shift()]); continue; }
      const many = manyFails < 2 && artQueue.length >= 6;
      if (!many || apiTake()) { artBusy++; readEach(withOwn(MK.nextArt(artQueue))); continue; }
      if (manyBusy >= 3) break;                                              // (three such calls at a time: forty-eight cards on their way)
      const vis = artInView(), first = artQueue.splice(Math.max(0, artQueue.findIndex((x) => vis.has(x.k))), 1)[0], list = [first];
      for (const on of [true, false]) for (let i = 0; i < artQueue.length && list.length < 16; i++) { const x = artQueue[i]; if (vis.has(x.k) === on && sameAddress(x.collection, first.collection)) { list.push(x); artQueue.splice(i--, 1); } }
      artBusy++; manyBusy++;
      if (list.length > 1) readMany(list); else { manyBusy--; readEach([first], false); }
    }
  }
  // A card's art arrives into its skeleton: the placeholder is swapped for the image in place (nothing else is redrawn), and the image fades in once decoded.
  // Art that cannot be read leaves a still tile, never a broken image.
  function paintArt(k) {
    const m = art.get(k);
    if (m === 'wait') return;
    for (const el of document.querySelectorAll(`[data-art="${k}"]`)) {
      if (el.tagName === 'IMG') continue;
      if (m && m.image) {
        const img = new Image();
        img.className = 'art fade';
        img.alt = el.getAttribute('aria-label') || '';
        img.dataset.art = k;
        img.decoding = 'async';
        img.src = m.image;
        const show = () => { el.replaceWith(img); requestAnimationFrame(() => img.classList.add('in')); };
        (img.decode ? img.decode() : Promise.resolve()).then(show, () => { el.classList.remove('wait'); el.classList.add('none'); });
      } else {
        el.classList.remove('wait'); el.classList.add('none');
      }
    }
  }
  // A picture is read when its place comes near the screen, not for every card on the shelf at once: each placeholder drawn is watched (the chips' own are asked
  // for on their own timer). Without IntersectionObserver every placeholder is read as soon as it is drawn.
  let artSeen = null, artWatching = false;
  function watchArt() {
    artWatching = false;
    const want = (el) => { const k = el.dataset.art, i = k.lastIndexOf(':'); wantArt(k.slice(0, i), BigInt(k.slice(i + 1)), { lite: !el.closest('#cmodal, .gv') }); };
    const waiting = [...document.querySelectorAll('div.art.wait[data-art]')];
    if (!('IntersectionObserver' in window)) return waiting.forEach(want);
    artSeen?.disconnect();
    // (a list that scrolls by itself hides the pictures past its own edge, however near the screen they are: the next few are read with each one seen, where the browser cannot be told how far to look)
    const next = (el) => { let li = el.closest('.vt-cards > li'); for (let i = 0; li && i < 9; i++) { li = li.nextElementSibling; const a = li?.querySelector('div.art.wait[data-art]'); if (a) { artSeen.unobserve(a); want(a); } } };
    artSeen = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { artSeen.unobserve(e.target); want(e.target); next(e.target); } }, { rootMargin: '500px 200px' });
    for (const el of waiting) artSeen.observe(el);
  }
  const artTag = (collection, id) => {
    if (!artWatching) { artWatching = true; setTimeout(watchArt, 0); }      // (once the drawing that asked is on the page)
    const k = keyOf(collection, id), m = art.get(k), name = esc(cardName(collection, id));
    if (m && m !== 'wait' && m.image) return `<img class="art" data-art="${esc(k)}" alt="${name}" src="${esc(m.image)}" decoding="async">`;
    // not read yet (a pulsing skeleton) or no art to show (a still tile): a block, not an image without a source
    return `<div class="art ${m === null ? 'none' : 'wait'}" data-art="${esc(k)}" role="img" aria-label="${name}"></div>`;
  };
  // A card's picture in markup that is compared before it is drawn: a mark in its place, so a picture arriving (paintArt puts it in where it stands) is no reason to draw anything
  // again. (No name can hold one: every name in the page's markup is escaped.)
  const artSlot = (collection, id) => `<!--ART ${lcAddr(collection)} ${BigInt(id)}-->`;
  const inked = (html) => html.replace(/<!--ART (0x[0-9a-f]{40}) (\d+)-->/g, (_, c, id) => artTag(c, BigInt(id)));
  // the pictures already on the page are carried over a redraw as they are: an image read and decoded once is never seen to blink
  function keepArt(el, draw) {
    const had = new Map(); for (const i of el.querySelectorAll('img.art[data-art]')) had.set(i.dataset.art, i);
    draw();
    if (had.size) for (const n of el.querySelectorAll('.art[data-art]')) { const i = had.get(n.dataset.art); if (i && i !== n) { n.replaceWith(i); had.delete(n.dataset.art); } }
  }
  // The three the page opens on: a known-good one of each (Zombi #1, zOrg #69, Zorgified #1410) exactly as its contract draws it, written into the page, so a collection's face is there with its name:
  // never scanned from the shelf (which may have none of a kind for sale right now) and never fetched
  const face = (svg) => `<span class="kcthumb"><img class="art" src="data:image/svg+xml,${encodeURIComponent(svg)}" alt=""></span>`;
  const CHIP_CARD = {
    zombi: face('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480" shape-rendering="crispEdges"><rect width="480" height="480" fill="#000"/><defs><pattern id="g" x="64" y="64" width="22" height="22" patternUnits="userSpaceOnUse"><path d="M22 0H0V22" fill="none" stroke="#b8860b" stroke-opacity=".45" stroke-width="2"/></pattern></defs><rect width="480" height="480" fill="url(#g)"/><g transform="translate(64 64) scale(22)"><path fill="#b8860b" d="M4 12h1v1h-1zM4 13h1v1h-1zM4 14h1v1h-1zM4 15h1v1h-1z"/><path fill="#fff" d="M2 0h1v1h-1zM13 0h1v1h-1zM2 1h2v1h-2zM12 1h2v1h-2zM3 2h2v1h-2zM11 2h2v1h-2zM3 3h3v1h-3zM10 3h3v1h-3zM3 4h10v1h-10zM2 5h12v1h-12zM2 6h12v1h-12zM0 7h1v1h-1zM2 7h12v1h-12zM15 7h1v1h-1zM0 8h16v1h-16zM2 9h12v1h-12zM2 10h12v1h-12zM2 11h12v1h-12zM3 12h3v1h-3zM10 12h3v1h-3zM2 13h2v1h-2zM12 13h2v1h-2zM2 14h1v1h-1zM13 14h1v1h-1z"/><path fill="#000" d="M3 6h3v1h-3zM10 6h3v1h-3zM3 7h3v1h-3zM10 7h3v1h-3zM3 8h3v1h-3zM10 8h3v1h-3zM3 10h1v1h-1zM12 10h1v1h-1zM4 11h8v1h-8z"/><path fill="#ffc93c" d="M4 7h1v1h-1zM11 7h1v1h-1z"/><path fill="#b8860b" d="M2 5h12v1h-12zM1 6h1v1h-1zM1 7h1v1h-1z"/></g><path fill="none" stroke="#ffc93c" stroke-width="3" stroke-linejoin="round" shape-rendering="auto" d="M149.3 21H330.7L459 149.3V330.7L330.7 459H149.3L21 330.7V149.3Z"/></svg>'),
    zorgz: face('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="512" height="512" shape-rendering="crispEdges" style="image-rendering:pixelated"><defs><linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#0a0a0a"/><stop offset="100%" stop-color="#111111"/></linearGradient></defs><rect width="64" height="64" fill="url(#bg)"/><rect x="10" y="52" width="4" height="8" fill="#ff6060"/><rect x="10" y="60" width="4" height="4" fill="#ff6060" opacity="0.5"/><rect x="24" y="52" width="6" height="10" fill="#ff6060"/><rect x="26" y="62" width="4" height="2" fill="#ff6060" opacity="0.3"/><rect x="46" y="52" width="4" height="12" fill="#ff6060"/><rect x="8" y="8" width="4" height="8" fill="#ffff00"/><rect x="4" y="4" width="4" height="8" fill="#ffff00"/><rect x="0" y="0" width="4" height="6" fill="#ffff00"/><rect x="52" y="8" width="4" height="8" fill="#ffff00"/><rect x="56" y="4" width="4" height="8" fill="#ffff00"/><rect x="60" y="0" width="4" height="6" fill="#ffff00"/><rect x="16" y="8" width="4" height="4" fill="#ff6060"/><rect x="20" y="12" width="4" height="4" fill="#ff6060"/><rect x="40" y="12" width="4" height="4" fill="#ff6060"/><rect x="44" y="8" width="4" height="4" fill="#ff6060"/><rect x="16" y="16" width="32" height="4" fill="#ff6060"/><rect x="12" y="20" width="8" height="4" fill="#ff6060"/><rect x="24" y="20" width="16" height="4" fill="#ff6060"/><rect x="44" y="20" width="8" height="4" fill="#ff6060"/><rect x="8" y="24" width="48" height="4" fill="#ff6060"/><rect x="8" y="28" width="48" height="4" fill="#ff6060"/><rect x="8" y="32" width="48" height="4" fill="#ff6060"/><rect x="12" y="36" width="40" height="4" fill="#ff6060"/><rect x="16" y="40" width="32" height="4" fill="#ff6060"/><rect x="14" y="26" width="10" height="8" fill="#fff"/><rect x="40" y="26" width="10" height="8" fill="#fff"/><rect x="16" y="28" width="6" height="4" fill="#ffff00"/><rect x="42" y="28" width="6" height="4" fill="#ffff00"/><rect x="22" y="44" width="20" height="4" fill="#0a0a0a"/><rect x="20" y="42" width="4" height="4" fill="#0a0a0a"/><rect x="40" y="42" width="4" height="4" fill="#0a0a0a"/><rect x="20" y="44" width="8" height="4" fill="#ff6060"/><rect x="36" y="44" width="8" height="4" fill="#ff6060"/><rect x="12" y="48" width="8" height="4" fill="#ff6060"/><rect x="28" y="48" width="8" height="4" fill="#ff6060"/><rect x="44" y="48" width="8" height="4" fill="#ff6060"/><rect x="8" y="52" width="8" height="4" fill="#ff6060"/><rect x="48" y="52" width="8" height="4" fill="#ff6060"/><rect x="30" y="54" width="4" height="8" fill="#ffff00"/><rect x="26" y="58" width="12" height="2" fill="#ffff00"/></svg>'),
    zorgified: face('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480" shape-rendering="crispEdges"><defs><filter id="z1410" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="-2.392 -4.696 -.912 0 8 -2.392 -4.696 -.912 0 8 -2.392 -4.696 -.912 0 8 0 0 0 1 0"/><feComponentTransfer><feFuncR type="discrete" tableValues="0 .3 .65 1"/><feFuncG type="discrete" tableValues="0 .3 .65 1"/><feFuncB type="discrete" tableValues="0 .3 .65 1"/></feComponentTransfer><feColorMatrix type="matrix" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0"/></filter></defs><rect width="480" height="480" fill="#000"/><image width="480" height="480" style="image-rendering:pixelated" filter="url(#z1410)" href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHNoYXBlLXJlbmRlcmluZz0iY3Jpc3BFZGdlcyIgc3R5bGU9ImltYWdlLXJlbmRlcmluZzpwaXhlbGF0ZWQiPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBpZD0iYmciIHgxPSIwJSIgeTE9IjAlIiB4Mj0iMTAwJSIgeTI9IjEwMCUiPjxzdG9wIG9mZnNldD0iMCUiIHN0b3AtY29sb3I9IiNmMGYwZjAiLz48c3RvcCBvZmZzZXQ9IjEwMCUiIHN0b3AtY29sb3I9IiNlOGU4ZTgiLz48L2xpbmVhckdyYWRpZW50PjwvZGVmcz48cmVjdCB3aWR0aD0iNjQiIGhlaWdodD0iNjQiIGZpbGw9InVybCgjYmcpIi8+PHJlY3QgeD0iMzAiIHk9IjAiIHdpZHRoPSI0IiBoZWlnaHQ9IjY0IiBmaWxsPSIjZjBmMGYwIi8+PHJlY3QgeD0iMzIiIHk9IjE2IiB3aWR0aD0iMiIgaGVpZ2h0PSI0MCIgZmlsbD0iI2ZmNjliNCIgb3BhY2l0eT0iMC41Ii8+PHJlY3QgeD0iMCIgeT0iMjAiIHdpZHRoPSI2NCIgaGVpZ2h0PSIyIiBmaWxsPSIjZmZmZmZmIiBvcGFjaXR5PSIwLjMiLz48cmVjdCB4PSIwIiB5PSIzNiIgd2lkdGg9IjY0IiBoZWlnaHQ9IjEiIGZpbGw9IiNmZmMwY2IiIG9wYWNpdHk9IjAuNCIvPjxyZWN0IHg9IjQiIHk9IjI0IiB3aWR0aD0iMjAiIGhlaWdodD0iMiIgZmlsbD0iI2ZmYzBjYiIgb3BhY2l0eT0iMC4yIi8+PHJlY3QgeD0iNDAiIHk9IjQwIiB3aWR0aD0iMjAiIGhlaWdodD0iMiIgZmlsbD0iI2ZmYzBjYiIgb3BhY2l0eT0iMC4yIi8+PHJlY3QgeD0iMTYiIHk9IjgiIHdpZHRoPSI0IiBoZWlnaHQ9IjQiIGZpbGw9IiNmZmMwY2IiLz48cmVjdCB4PSIyMCIgeT0iMTIiIHdpZHRoPSI0IiBoZWlnaHQ9IjQiIGZpbGw9IiNmZmMwY2IiLz48cmVjdCB4PSI0MCIgeT0iMTIiIHdpZHRoPSI0IiBoZWlnaHQ9IjQiIGZpbGw9IiNmZmMwY2IiLz48cmVjdCB4PSI0NCIgeT0iOCIgd2lkdGg9IjQiIGhlaWdodD0iNCIgZmlsbD0iI2ZmYzBjYiIvPjxyZWN0IHg9IjE2IiB5PSIxNiIgd2lkdGg9IjMyIiBoZWlnaHQ9IjQiIGZpbGw9IiNmZmMwY2IiLz48cmVjdCB4PSIxMiIgeT0iMjAiIHdpZHRoPSI4IiBoZWlnaHQ9IjQiIGZpbGw9IiNmZmMwY2IiLz48cmVjdCB4PSIyNCIgeT0iMjAiIHdpZHRoPSIxNiIgaGVpZ2h0PSI0IiBmaWxsPSIjZmZjMGNiIi8+PHJlY3QgeD0iNDQiIHk9IjIwIiB3aWR0aD0iOCIgaGVpZ2h0PSI0IiBmaWxsPSIjZmZjMGNiIi8+PHJlY3QgeD0iOCIgeT0iMjQiIHdpZHRoPSI0OCIgaGVpZ2h0PSI0IiBmaWxsPSIjZmZjMGNiIi8+PHJlY3QgeD0iOCIgeT0iMjgiIHdpZHRoPSI0OCIgaGVpZ2h0PSI0IiBmaWxsPSIjZmZjMGNiIi8+PHJlY3QgeD0iOCIgeT0iMzIiIHdpZHRoPSI0OCIgaGVpZ2h0PSI0IiBmaWxsPSIjZmZjMGNiIi8+PHJlY3QgeD0iMTIiIHk9IjM2IiB3aWR0aD0iNDAiIGhlaWdodD0iNCIgZmlsbD0iI2ZmYzBjYiIvPjxyZWN0IHg9IjE2IiB5PSI0MCIgd2lkdGg9IjMyIiBoZWlnaHQ9IjQiIGZpbGw9IiNmZmMwY2IiLz48cmVjdCB4PSIxNCIgeT0iMjYiIHdpZHRoPSIxMCIgaGVpZ2h0PSI4IiBmaWxsPSIjZmZmIi8+PHJlY3QgeD0iNDAiIHk9IjI2IiB3aWR0aD0iMTAiIGhlaWdodD0iOCIgZmlsbD0iI2ZmZiIvPjxyZWN0IHg9IjE2IiB5PSIyOCIgd2lkdGg9IjYiIGhlaWdodD0iNCIgZmlsbD0iI2ZmZmZmZiIvPjxyZWN0IHg9IjQyIiB5PSIyOCIgd2lkdGg9IjYiIGhlaWdodD0iNCIgZmlsbD0iI2ZmZmZmZiIvPjxyZWN0IHg9IjIyIiB5PSI0MiIgd2lkdGg9IjIwIiBoZWlnaHQ9IjEwIiBmaWxsPSIjMDAwMDAwIi8+PHJlY3QgeD0iMjYiIHk9IjQ2IiB3aWR0aD0iMTIiIGhlaWdodD0iNCIgZmlsbD0iIzIwMDAwMCIvPjxyZWN0IHg9IjIwIiB5PSI0NCIgd2lkdGg9IjgiIGhlaWdodD0iNCIgZmlsbD0iI2ZmYzBjYiIvPjxyZWN0IHg9IjM2IiB5PSI0NCIgd2lkdGg9IjgiIGhlaWdodD0iNCIgZmlsbD0iI2ZmYzBjYiIvPjxyZWN0IHg9IjEyIiB5PSI0OCIgd2lkdGg9IjgiIGhlaWdodD0iNCIgZmlsbD0iI2ZmYzBjYiIvPjxyZWN0IHg9IjI4IiB5PSI0OCIgd2lkdGg9IjgiIGhlaWdodD0iNCIgZmlsbD0iI2ZmYzBjYiIvPjxyZWN0IHg9IjQ0IiB5PSI0OCIgd2lkdGg9IjgiIGhlaWdodD0iNCIgZmlsbD0iI2ZmYzBjYiIvPjxyZWN0IHg9IjgiIHk9IjUyIiB3aWR0aD0iOCIgaGVpZ2h0PSI0IiBmaWxsPSIjZmZjMGNiIi8+PHJlY3QgeD0iNDgiIHk9IjUyIiB3aWR0aD0iOCIgaGVpZ2h0PSI0IiBmaWxsPSIjZmZjMGNiIi8+PHJlY3QgeD0iMzAiIHk9IjU0IiB3aWR0aD0iNCIgaGVpZ2h0PSIyIiBmaWxsPSIjZmZmZmZmIi8+PHJlY3QgeD0iMjgiIHk9IjU2IiB3aWR0aD0iOCIgaGVpZ2h0PSIyIiBmaWxsPSIjZmZmZmZmIi8+PHJlY3QgeD0iMzAiIHk9IjU4IiB3aWR0aD0iNCIgaGVpZ2h0PSIyIiBmaWxsPSIjZmZmZmZmIi8+PC9zdmc+"/><g transform="scale(7.5)"><path fill="#ffc93c" d="M29 3h1v6h-1zM29 10h1v1h-1zM33 3h1v6h-1zM33 10h1v1h-1z"/><path fill="#4a4a4a" d="M32 9h1v1h-1zM33 10h1v1h-1zM33 11h1v1h-1zM33 12h1v1h-1zM33 13h1v1h-1zM33 14h1v1h-1z"/><path fill="#7dff3a" d="M29 4h6v3h-6z"/><path fill="#000" d="M31 4h2v3h-2z"/></g><g transform="translate(318 318) scale(4.5)"><path fill="#b8860b" d="M10 12h1v1h-1zM10 13h1v1h-1zM10 14h1v1h-1z"/><path fill="#fff" d="M7 0h2v1h-2zM6 1h4v1h-4zM6 2h4v1h-4zM6 3h4v1h-4zM4 4h8v1h-8zM3 5h10v1h-10zM2 6h12v1h-12zM0 7h1v1h-1zM2 7h12v1h-12zM0 8h15v1h-15zM2 9h12v1h-12zM2 10h12v1h-12zM3 11h10v1h-10zM3 12h2v1h-2zM7 12h2v1h-2zM11 12h2v1h-2zM2 13h1v1h-1zM5 13h1v1h-1zM10 13h1v1h-1zM13 13h1v1h-1z"/><path fill="#000" d="M4 9h1v1h-1zM6 9h1v1h-1zM9 9h1v1h-1zM11 9h1v1h-1zM4 10h8v1h-8zM4 11h1v1h-1zM6 11h1v1h-1zM9 11h1v1h-1zM11 11h1v1h-1z"/><path fill="#ffc93c" d="M4 7h2v1h-2zM10 7h2v1h-2zM4 8h2v1h-2zM10 8h2v1h-2z"/></g><path fill="#ffc93c" d="M235 432h10v10h-10z"/></svg>'),
  };
  const CHIP_GATE = { milady: MILADY, aeon: AEON, face: FACE, habit: HABIT, vanity: VANITY_MARKET, normies: NORMIES, wns: WNS, gns: GNS };
  // Milady's and AEON's are a small picture served beside the page (#1 and #380). Every other chip's picture is small flat SVG written into the page: nothing is fetched and nothing is read from the chain for a 20 px circle. Each is a crop of one
  // of the collection's own cards, traced to one path per colour (habit #5, FACE #1, Normie #1). The name services and the vanity addresses draw only
  // text on their cards, so theirs are pixel marks (the name services' in the page's own ink, which follows the theme).
  const CHIP_MARK = {
    habit: '<span class="kcthumb" title="Bad Habits"><svg aria-hidden="true" viewBox="0 0 34 34" shape-rendering="crispEdges"><path fill="#040306" d="M0 0h34v34h-34z"/><path fill="#b3b8c1" d="M0 0h3v1h-3zM4 0h3v1h-3zM8 0h6v1h-6zM8 1h2v1h-2zM0 2h7v1h-7zM8 2h2v1h-2zM6 3h1v1h-1zM8 3h1v1h-1zM11 3h1v1h-1zM19 3h1v1h-1zM6 4h1v1h-1zM9 4h1v1h-1zM6 5h1v1h-1zM22 5h1v1h-1zM0 6h7v1h-7zM0 7h6v1h-6zM16 7h1v1h-1zM0 8h6v1h-6zM7 8h1v1h-1zM9 8h1v1h-1zM19 8h1v1h-1zM3 9h2v1h-2zM7 9h1v1h-1zM21 9h1v1h-1zM24 9h1v1h-1zM0 10h2v1h-2zM3 10h2v1h-2zM24 10h1v1h-1zM1 11h1v1h-1zM3 11h2v1h-2zM24 11h1v1h-1zM1 12h1v1h-1zM3 12h2v1h-2zM1 13h1v1h-1zM3 13h2v1h-2zM0 14h2v1h-2zM3 14h2v1h-2zM0 15h2v1h-2zM3 15h2v1h-2zM11 15h1v1h-1zM0 17h5v1h-5zM0 21h5v1h-5zM10 21h1v1h-1zM12 21h1v1h-1zM0 22h5v1h-5zM0 24h4v1h-4zM3 25h1v1h-1zM5 25h1v1h-1zM3 26h1v1h-1zM5 26h1v1h-1zM3 27h1v1h-1zM5 27h1v1h-1zM0 28h4v1h-4zM5 28h1v1h-1zM0 29h4v1h-4zM5 29h1v1h-1zM1 30h3v1h-3zM5 30h1v1h-1zM22 30h1v1h-1zM0 31h4v1h-4zM18 31h1v1h-1zM0 32h4v1h-4zM15 32h2v1h-2zM18 32h1v1h-1zM0 33h4v1h-4zM19 33h3v1h-3z"/><path fill="#100f12" d="M3 0h1v1h-1zM7 1h1v1h-1zM7 2h1v1h-1zM7 3h1v1h-1zM4 4h1v1h-1zM7 4h1v1h-1zM32 7h1v1h-1zM2 9h1v1h-1zM2 10h1v1h-1zM31 10h3v1h-3zM2 11h1v1h-1zM31 11h2v1h-2zM2 12h1v1h-1zM27 12h2v1h-2zM31 12h1v1h-1zM2 13h1v1h-1zM27 13h4v1h-4zM2 14h1v1h-1zM28 14h1v1h-1zM2 15h1v1h-1zM27 15h2v1h-2zM27 16h2v1h-2zM27 17h1v1h-1zM27 18h1v1h-1zM20 19h2v1h-2zM27 19h1v1h-1zM31 19h1v1h-1zM33 19h1v1h-1zM12 20h1v1h-1zM27 20h1v1h-1zM33 20h1v1h-1zM27 21h1v1h-1zM27 22h1v1h-1zM30 22h1v1h-1zM4 23h1v1h-1zM27 23h1v1h-1zM32 23h1v1h-1zM4 24h1v1h-1zM32 24h1v1h-1zM4 25h1v1h-1zM29 25h1v1h-1zM31 25h1v1h-1zM1 26h1v1h-1zM4 26h1v1h-1zM25 26h1v1h-1zM4 27h1v1h-1zM25 27h1v1h-1zM30 27h1v1h-1zM4 28h1v1h-1zM24 28h1v1h-1zM28 28h1v1h-1zM32 28h1v1h-1zM4 29h1v1h-1zM31 29h1v1h-1zM4 30h1v1h-1zM27 30h1v1h-1zM32 30h1v1h-1zM4 31h2v1h-2zM4 32h1v1h-1zM4 33h1v1h-1zM29 33h1v1h-1z"/><path fill="#b47b34" d="M7 0h1v1h-1zM11 8h8v1h-8zM13 9h1v1h-1zM16 10h1v1h-1zM18 11h1v1h-1zM21 11h1v1h-1zM21 12h2v1h-2zM7 26h8v1h-8zM7 27h1v1h-1zM14 27h2v1h-2zM7 28h1v1h-1zM15 28h1v1h-1zM7 29h1v1h-1zM14 29h1v1h-1zM7 30h1v1h-1zM15 30h1v1h-1zM7 31h2v1h-2zM13 31h2v1h-2z"/><path fill="#376c90" d="M14 0h1v1h-1zM16 0h1v1h-1zM28 0h1v1h-1zM31 0h3v1h-3zM12 1h3v1h-3zM32 1h2v1h-2zM10 2h1v1h-1zM33 2h1v1h-1zM0 3h3v1h-3zM9 3h1v1h-1zM33 3h1v1h-1zM0 4h3v1h-3zM8 4h1v1h-1zM0 5h3v1h-3zM7 6h1v1h-1zM6 7h2v1h-2zM6 8h1v1h-1zM6 9h1v1h-1zM5 10h1v1h-1zM5 11h1v1h-1zM5 12h1v1h-1zM5 13h1v1h-1zM5 14h1v1h-1zM5 15h1v1h-1zM5 16h1v1h-1zM5 17h1v1h-1zM0 18h6v1h-6zM0 19h6v1h-6zM0 20h6v1h-6zM5 21h1v1h-1zM5 22h1v1h-1zM5 23h1v1h-1zM5 24h2v1h-2zM6 25h1v1h-1zM5 32h2v1h-2zM5 33h8v1h-8z"/><path fill="#485457" d="M15 0h1v1h-1zM17 0h2v1h-2zM27 0h1v1h-1zM29 0h2v1h-2zM10 1h2v1h-2zM15 1h2v1h-2zM29 1h3v1h-3zM11 2h1v1h-1zM31 2h2v1h-2zM32 3h1v1h-1zM21 4h1v1h-1zM33 4h1v1h-1zM7 5h1v1h-1zM23 6h1v1h-1zM7 11h1v1h-1zM21 14h1v1h-1zM12 15h1v1h-1zM17 15h2v1h-2zM22 15h1v1h-1zM11 21h1v1h-1zM21 21h1v1h-1zM11 22h1v1h-1zM21 22h2v1h-2zM0 30h1v1h-1zM13 33h1v1h-1z"/><path fill="#2f3638" d="M19 0h8v1h-8zM28 1h1v1h-1zM17 2h3v1h-3zM31 3h1v1h-1zM6 10h1v1h-1zM6 11h1v1h-1zM6 12h1v1h-1zM6 13h1v1h-1zM6 14h1v1h-1zM11 14h1v1h-1zM18 14h1v1h-1zM6 15h1v1h-1zM6 16h1v1h-1zM6 17h1v1h-1zM6 18h1v1h-1zM12 18h1v1h-1zM6 19h1v1h-1zM19 19h1v1h-1zM6 20h1v1h-1zM6 21h1v1h-1zM23 21h1v1h-1zM6 22h1v1h-1zM10 22h1v1h-1zM6 23h1v1h-1zM7 24h1v1h-1zM24 27h1v1h-1zM20 29h1v1h-1zM22 29h1v1h-1zM21 32h1v1h-1z"/><path fill="#eaeeec" d="M0 1h7v1h-7zM8 6h1v1h-1zM8 7h1v1h-1zM8 8h1v1h-1zM0 9h2v1h-2zM0 16h5v1h-5zM9 17h1v1h-1zM19 17h2v1h-2zM20 20h1v1h-1zM24 20h1v1h-1zM12 22h1v1h-1zM0 23h4v1h-4zM10 23h1v1h-1zM22 23h1v1h-1zM22 24h1v1h-1zM16 33h1v1h-1z"/><path fill="#232225" d="M17 1h11v1h-11zM12 2h5v1h-5zM20 2h11v1h-11zM20 3h11v1h-11zM22 4h11v1h-11zM23 5h11v1h-11zM24 6h8v1h-8zM33 6h1v1h-1zM24 7h8v1h-8zM25 8h7v1h-7zM25 9h6v1h-6zM26 10h5v1h-5zM26 11h5v1h-5zM26 12h1v1h-1zM29 12h1v1h-1zM33 12h1v1h-1zM26 13h1v1h-1zM19 14h2v1h-2zM26 14h1v1h-1zM26 15h1v1h-1zM26 16h1v1h-1zM26 17h1v1h-1zM9 18h1v1h-1zM26 18h1v1h-1zM32 18h1v1h-1zM8 19h2v1h-2zM24 19h1v1h-1zM26 19h1v1h-1zM32 19h1v1h-1zM10 20h2v1h-2zM21 20h3v1h-3zM26 20h1v1h-1zM31 20h2v1h-2zM22 21h1v1h-1zM26 21h1v1h-1zM31 21h1v1h-1zM31 22h1v1h-1zM30 23h2v1h-2zM30 24h1v1h-1zM30 25h1v1h-1zM29 26h2v1h-2zM29 27h1v1h-1zM23 28h1v1h-1zM29 28h1v1h-1zM32 29h2v1h-2zM33 30h1v1h-1zM16 31h1v1h-1zM18 33h1v1h-1z"/><path fill="#d9d7ce" d="M3 3h3v1h-3zM3 4h1v1h-1zM5 4h1v1h-1zM3 5h3v1h-3zM21 5h1v1h-1zM22 6h1v1h-1zM22 7h1v1h-1zM22 8h1v1h-1zM10 9h2v1h-2zM22 9h1v1h-1zM9 10h3v1h-3zM14 10h1v1h-1zM0 11h1v1h-1zM0 12h1v1h-1zM0 13h1v1h-1zM14 14h1v1h-1zM18 17h1v1h-1zM22 17h1v1h-1zM9 20h1v1h-1zM24 22h1v1h-1zM11 23h1v1h-1zM9 24h1v1h-1zM0 25h3v1h-3zM0 26h1v1h-1zM2 26h1v1h-1zM0 27h3v1h-3z"/><path fill="#aa7c5a" d="M10 3h1v1h-1zM8 5h1v1h-1zM10 8h1v1h-1zM24 8h1v1h-1zM5 9h1v1h-1zM16 9h1v1h-1zM8 11h1v1h-1zM12 11h1v1h-1zM8 12h2v1h-2zM11 12h1v1h-1zM18 12h1v1h-1zM8 13h1v1h-1zM10 13h1v1h-1zM19 13h1v1h-1zM9 15h2v1h-2zM19 15h3v1h-3zM8 16h1v1h-1zM12 16h1v1h-1zM17 16h2v1h-2zM12 17h1v1h-1zM17 17h1v1h-1zM23 17h1v1h-1zM18 19h1v1h-1zM8 20h1v1h-1zM8 22h1v1h-1zM8 23h1v1h-1zM23 23h2v1h-2zM8 24h1v1h-1zM16 29h1v1h-1zM18 29h1v1h-1zM18 30h1v1h-1z"/><path fill="#e9f5f5" d="M12 3h6v1h-6zM10 4h10v1h-10zM9 5h12v1h-12zM9 6h13v1h-13zM9 7h2v1h-2zM17 7h5v1h-5zM20 8h2v1h-2zM21 17h1v1h-1zM19 20h1v1h-1zM9 21h1v1h-1zM19 21h2v1h-2zM24 21h1v1h-1zM9 22h1v1h-1zM19 22h2v1h-2zM21 23h1v1h-1z"/><path fill="#a5b7cf" d="M18 3h1v1h-1zM20 4h1v1h-1zM11 7h1v1h-1zM23 7h1v1h-1zM23 8h1v1h-1zM23 9h1v1h-1zM23 10h1v1h-1zM20 30h2v1h-2zM19 31h3v1h-3zM19 32h2v1h-2zM14 33h2v1h-2z"/><path fill="#382516" d="M32 6h1v1h-1zM32 8h1v1h-1zM14 9h1v1h-1zM31 9h2v1h-2zM7 10h1v1h-1zM22 10h1v1h-1zM23 11h1v1h-1zM33 11h1v1h-1zM24 12h1v1h-1zM30 12h1v1h-1zM24 13h1v1h-1zM33 13h1v1h-1zM9 14h2v1h-2zM24 14h1v1h-1zM27 14h1v1h-1zM33 14h1v1h-1zM24 15h1v1h-1zM33 15h1v1h-1zM24 16h1v1h-1zM33 16h1v1h-1zM24 17h1v1h-1zM32 17h2v1h-2zM8 18h1v1h-1zM18 18h1v1h-1zM23 18h2v1h-2zM33 18h1v1h-1zM10 19h2v1h-2zM22 19h2v1h-2zM32 21h1v1h-1zM26 22h1v1h-1zM32 22h1v1h-1zM26 23h1v1h-1zM26 24h1v1h-1zM31 24h1v1h-1zM7 25h8v1h-8zM26 25h1v1h-1zM6 26h1v1h-1zM15 26h1v1h-1zM6 27h1v1h-1zM16 27h1v1h-1zM6 28h1v1h-1zM16 28h1v1h-1zM6 29h1v1h-1zM15 29h1v1h-1zM23 29h1v1h-1zM28 29h1v1h-1zM6 30h1v1h-1zM16 30h1v1h-1zM6 31h1v1h-1zM15 31h1v1h-1zM7 32h8v1h-8z"/><path fill="#775e2f" d="M12 7h4v1h-4zM8 9h1v1h-1zM15 9h1v1h-1zM20 9h1v1h-1zM12 10h1v1h-1zM21 10h1v1h-1zM11 11h1v1h-1zM17 11h1v1h-1zM22 11h1v1h-1zM7 12h1v1h-1zM10 12h1v1h-1zM19 12h2v1h-2zM23 12h1v1h-1zM7 13h1v1h-1zM9 13h1v1h-1zM20 13h4v1h-4zM7 14h2v1h-2zM22 14h2v1h-2zM7 15h2v1h-2zM23 15h1v1h-1zM7 16h1v1h-1zM23 16h1v1h-1zM7 17h1v1h-1zM7 18h1v1h-1zM19 29h1v1h-1zM21 29h1v1h-1z"/><path fill="#e9c286" d="M9 9h1v1h-1zM12 9h1v1h-1zM18 9h1v1h-1zM8 10h1v1h-1zM13 10h1v1h-1zM15 10h1v1h-1zM18 10h2v1h-2zM9 11h2v1h-2zM13 11h3v1h-3zM12 12h1v1h-1zM11 13h1v1h-1zM18 13h1v1h-1zM12 14h1v1h-1zM17 14h1v1h-1zM16 15h1v1h-1zM16 16h1v1h-1zM16 17h1v1h-1zM13 18h1v1h-1zM17 18h1v1h-1zM13 19h1v1h-1zM13 20h1v1h-1zM13 21h1v1h-1zM13 22h1v1h-1zM13 23h1v1h-1zM13 24h1v1h-1zM16 24h1v1h-1zM21 24h1v1h-1zM15 25h3v1h-3zM20 25h2v1h-2zM16 26h2v1h-2zM20 26h2v1h-2zM8 27h6v1h-6zM17 27h1v1h-1zM19 27h4v1h-4zM8 28h7v1h-7zM17 28h4v1h-4zM8 29h6v1h-6zM8 30h7v1h-7zM9 31h4v1h-4z"/><path fill="#d19c6c" d="M17 9h1v1h-1zM19 9h1v1h-1zM17 10h1v1h-1zM20 10h1v1h-1zM16 11h1v1h-1zM19 11h2v1h-2zM17 12h1v1h-1zM9 16h3v1h-3zM19 16h4v1h-4zM8 17h1v1h-1zM10 17h2v1h-2zM8 21h1v1h-1zM23 22h1v1h-1zM9 23h1v1h-1zM14 24h2v1h-2zM23 24h2v1h-2zM22 25h3v1h-3zM22 26h3v1h-3zM23 27h1v1h-1zM21 28h2v1h-2zM17 29h1v1h-1zM19 30h1v1h-1z"/><path fill="#e7bd93" d="M13 12h4v1h-4zM12 13h6v1h-6zM13 14h1v1h-1zM15 14h2v1h-2zM13 15h3v1h-3zM13 16h3v1h-3zM13 17h3v1h-3zM14 18h3v1h-3zM14 19h4v1h-4zM14 20h5v1h-5zM14 21h5v1h-5zM14 22h5v1h-5zM12 23h1v1h-1zM14 23h7v1h-7zM10 24h3v1h-3zM17 24h4v1h-4zM18 25h2v1h-2zM18 26h2v1h-2zM18 27h1v1h-1z"/></svg></span>',
    face: '<span class="kcthumb" title="FACE Contributors"><svg aria-hidden="true" viewBox="-2 -3 17 17" shape-rendering="crispEdges"><path fill="#000000" d="M-2 -3h17v17h-17z"/><path fill="#ffffff" d="M2 0h1v1h-1zM3 1h1v1h-1zM8 2h1v1h-1zM2 3h1v1h-1zM5 3h1v1h-1zM1 4h1v1h-1zM7 4h2v1h-2zM10 4h1v1h-1zM2 5h1v1h-1zM11 5h1v1h-1zM1 6h2v1h-2zM5 6h1v1h-1zM8 6h1v1h-1zM10 6h1v1h-1zM1 7h1v1h-1zM3 7h1v1h-1zM7 7h1v1h-1zM11 7h1v1h-1zM9 8h2v1h-2zM12 8h1v1h-1zM5 9h1v1h-1zM12 9h1v1h-1zM1 10h1v1h-1zM8 10h1v1h-1zM11 10h1v1h-1z"/><path fill="#f0f0f0" d="M10 0h1v1h-1zM7 2h1v1h-1zM3 3h2v1h-2zM2 4h1v1h-1zM9 4h1v1h-1zM7 5h1v1h-1zM10 5h1v1h-1zM3 6h2v1h-2zM12 6h1v1h-1zM2 7h1v1h-1zM8 7h2v1h-2zM2 8h1v1h-1zM3 9h1v1h-1zM9 9h1v1h-1zM12 10h1v1h-1z"/><path fill="#e2e2e2" d="M9 1h1v1h-1zM5 2h1v1h-1zM3 4h1v1h-1zM5 4h2v1h-2zM1 5h1v1h-1zM6 5h1v1h-1zM0 6h1v1h-1zM7 6h1v1h-1zM4 7h2v1h-2zM11 8h1v1h-1zM1 9h2v1h-2zM4 9h1v1h-1zM6 9h2v1h-2zM10 9h1v1h-1zM0 10h1v1h-1zM9 10h1v1h-1z"/><path fill="#d4d4d4" d="M4 2h1v1h-1zM6 2h1v1h-1zM6 3h5v1h-5zM4 4h1v1h-1zM11 4h1v1h-1zM5 5h1v1h-1zM6 6h1v1h-1zM9 6h1v1h-1zM11 6h1v1h-1zM0 7h1v1h-1zM6 7h1v1h-1zM10 7h1v1h-1zM12 7h1v1h-1zM0 8h2v1h-2zM3 8h6v1h-6zM0 9h1v1h-1zM8 9h1v1h-1zM11 9h1v1h-1zM3 10h2v1h-2zM6 10h1v1h-1z"/><path fill="#ffa940" d="M3 5h2v1h-2z"/><path fill="#f7931a" d="M8 5h2v1h-2z"/></svg></span>',
    normies: '<span class="kcthumb" title="Normies"><svg aria-hidden="true" viewBox="0 0 36 36" shape-rendering="crispEdges"><path fill="#48494b" d="M0 0h36v36h-36z"/><path fill="#e3e5e4" d="M13 0h4v1h-4zM10 1h1v1h-1zM17 1h1v1h-1zM8 2h2v1h-2zM12 2h1v1h-1zM7 3h1v1h-1zM19 3h1v1h-1zM6 4h1v1h-1zM6 5h1v1h-1zM5 6h1v1h-1zM20 6h10v1h-10zM19 7h2v1h-2zM29 7h2v1h-2zM4 8h1v1h-1zM14 8h1v1h-1zM19 8h1v1h-1zM22 8h6v1h-6zM30 8h1v1h-1zM12 9h1v1h-1zM19 9h1v1h-1zM21 9h8v1h-8zM30 9h1v1h-1zM5 10h1v1h-1zM11 10h1v1h-1zM17 10h1v1h-1zM19 10h1v1h-1zM21 10h8v1h-8zM30 10h1v1h-1zM4 11h1v1h-1zM13 11h1v1h-1zM16 11h1v1h-1zM19 11h1v1h-1zM21 11h8v1h-8zM30 11h1v1h-1zM11 12h2v1h-2zM15 12h1v1h-1zM18 12h2v1h-2zM21 12h8v1h-8zM30 12h1v1h-1zM5 13h1v1h-1zM10 13h1v1h-1zM15 13h2v1h-2zM18 13h1v1h-1zM21 13h1v1h-1zM24 13h3v1h-3zM30 13h1v1h-1zM5 14h1v1h-1zM9 14h1v1h-1zM11 14h3v1h-3zM16 14h1v1h-1zM18 14h1v1h-1zM20 14h2v1h-2zM23 14h4v1h-4zM28 14h1v1h-1zM30 14h1v1h-1zM4 15h1v1h-1zM9 15h1v1h-1zM11 15h1v1h-1zM13 15h4v1h-4zM18 15h1v1h-1zM20 15h9v1h-9zM30 15h1v1h-1zM7 16h1v1h-1zM9 16h1v1h-1zM12 16h5v1h-5zM18 16h1v1h-1zM21 16h8v1h-8zM30 16h1v1h-1zM7 17h9v1h-9zM18 17h2v1h-2zM21 17h4v1h-4zM27 17h2v1h-2zM30 17h1v1h-1zM8 18h1v1h-1zM10 18h5v1h-5zM19 18h1v1h-1zM21 18h8v1h-8zM30 18h1v1h-1zM5 19h1v1h-1zM8 19h1v1h-1zM12 19h3v1h-3zM19 19h1v1h-1zM21 19h2v1h-2zM24 19h5v1h-5zM30 19h1v1h-1zM13 20h3v1h-3zM19 20h1v1h-1zM21 20h3v1h-3zM27 20h2v1h-2zM30 20h1v1h-1zM7 21h1v1h-1zM10 21h1v1h-1zM13 21h1v1h-1zM15 21h1v1h-1zM17 21h1v1h-1zM19 21h1v1h-1zM21 21h8v1h-8zM30 21h1v1h-1zM11 22h1v1h-1zM19 22h1v1h-1zM21 22h7v1h-7zM13 23h1v1h-1zM15 23h1v1h-1zM17 23h1v1h-1zM19 23h1v1h-1zM21 23h3v1h-3zM28 23h3v1h-3zM9 24h1v1h-1zM14 24h3v1h-3zM19 24h1v1h-1zM21 24h3v1h-3zM25 24h3v1h-3zM30 24h2v1h-2zM8 25h1v1h-1zM19 25h1v1h-1zM21 25h3v1h-3zM28 25h2v1h-2zM31 25h1v1h-1zM7 26h1v1h-1zM11 26h1v1h-1zM19 26h1v1h-1zM21 26h3v1h-3zM25 26h3v1h-3zM29 26h1v1h-1zM31 26h1v1h-1zM7 27h1v1h-1zM11 27h2v1h-2zM19 27h1v1h-1zM28 27h1v1h-1zM30 27h1v1h-1zM4 28h2v1h-2zM7 28h1v1h-1zM12 28h1v1h-1zM19 28h4v1h-4zM24 28h3v1h-3zM29 28h2v1h-2zM1 29h3v1h-3zM7 29h2v1h-2zM13 29h1v1h-1zM26 29h3v1h-3zM30 29h1v1h-1zM8 30h2v1h-2zM18 30h1v1h-1zM27 30h1v1h-1zM29 30h1v1h-1zM32 30h2v1h-2zM1 31h1v1h-1zM10 31h1v1h-1zM18 31h1v1h-1zM27 31h2v1h-2zM34 31h1v1h-1zM11 32h1v1h-1zM16 32h1v1h-1zM18 32h1v1h-1zM26 32h2v1h-2zM11 33h1v1h-1zM14 33h1v1h-1zM19 33h1v1h-1zM26 33h1v1h-1zM11 34h1v1h-1zM19 34h1v1h-1zM26 34h1v1h-1zM18 35h1v1h-1z"/></svg></span>',
    milady: '<span class="kcthumb" title="Milady Maker"><img class="art pfp" src="/shop/pfp-milady.jpg" alt="" decoding="async"></span>',
    aeon: '<span class="kcthumb" title="Project AEON"><img class="art pfp" src="/shop/pfp-aeon.jpg" alt="" decoding="async"></span>',
    wns: '<span class="kcthumb" title=".wei names"><svg aria-hidden="true" viewBox="-3 -4 15 15" shape-rendering="crispEdges" fill="currentColor"><path d="M2 0h1v1h-1zM8 0h1v1h-1zM2 1h1v1h-1zM8 1h1v1h-1zM2 2h1v1h-1zM5 2h1v1h-1zM8 2h1v1h-1zM2 3h1v1h-1zM5 3h1v1h-1zM8 3h1v1h-1zM2 4h1v1h-1zM4 4h1v1h-1zM6 4h1v1h-1zM8 4h1v1h-1zM2 5h1v1h-1zM4 5h1v1h-1zM6 5h1v1h-1zM8 5h1v1h-1zM0 6h1v1h-1zM3 6h1v1h-1zM7 6h1v1h-1z"/></svg></span>',
    gns: '<span class="kcthumb" title=".gwei names"><svg aria-hidden="true" viewBox="-4 -4 15 15" shape-rendering="crispEdges" fill="currentColor"><path d="M3 0h1v1h-1zM4 0h1v1h-1zM5 0h1v1h-1zM6 0h1v1h-1zM2 1h1v1h-1zM6 1h1v1h-1zM2 2h1v1h-1zM6 2h1v1h-1zM3 3h1v1h-1zM4 3h1v1h-1zM5 3h1v1h-1zM6 3h1v1h-1zM6 4h1v1h-1zM2 5h1v1h-1zM6 5h1v1h-1zM0 6h1v1h-1zM3 6h1v1h-1zM4 6h1v1h-1zM5 6h1v1h-1z"/></svg></span>',
    vanity: '<span class="kcthumb" title="Vanity addresses"><svg aria-hidden="true" viewBox="-2.5 -4 13 13" shape-rendering="crispEdges"><path fill="#1b160c" d="M-2.5 -4h13v13h-13z"/><path fill="#ffc533" d="M0 0h1v1h-1zM1 0h1v1h-1zM2 0h1v1h-1zM0 1h1v1h-1zM2 1h1v1h-1zM4 1h1v1h-1zM7 1h1v1h-1zM0 2h1v1h-1zM2 2h1v1h-1zM5 2h1v1h-1zM6 2h1v1h-1zM0 3h1v1h-1zM2 3h1v1h-1zM5 3h1v1h-1zM6 3h1v1h-1zM0 4h1v1h-1zM1 4h1v1h-1zM2 4h1v1h-1zM4 4h1v1h-1zM7 4h1v1h-1z"/></svg></span>',
  };
  const chipThumb = (kind) => CHIP_MARK[kind] || CHIP_CARD[kind] || '';

  // What a sale pays out, said as it is: the shop's own rate (it can be changed for a NEW listing, never for one already signed, so this is what a listing made now would pay),
  // and that a collection's creator is paid their royalty from the price as well. Nothing here is worked out by the page: the rate is read off the shop.
  function feeNote() {
    const r = Object.values(C.rates).find((x) => x && x !== 'wait');
    const fee = pctText(SELL_BOARD?.royalties ? (r?.feeBps ?? FEE_BPS_V2_AT_DEPLOY) : FEE_BPS);
    return SELL_BOARD?.royalties
      ? `The shop keeps ${fee} of each sale, and a collection that asks for a royalty is paid it from the price; the rest is the seller's. Both are fixed in the listing the seller signs, so neither can be changed under an NFT already on the shelf.`
      : `Each sale pays the seller ${pctText(10000n - FEE_BPS)} and the shop keeps ${fee}.`;
  }

  // ── dollars ──
  const usdOf = (wei, perUnit) => (perUnit > 0 ? usdText((Number(BigInt(wei)) / 1e18) * perUnit) : '');
  const tacUsd = () => prices()?.tacUsd || null, ethUsd = () => prices()?.ethUsd || null;

  // ── drawing the shelf ──
  // The tab is laid out once (its parts are in the page's own markup, so they are there at the first paint), and each part is drawn again only when what it shows has changed: a
  // press on one card, a price arriving or a picture read does not rebuild the other cards, the search field keeps its caret, and nothing on the page moves.
  const part = (cls) => cardsEl.querySelector(`:scope > .${cls}`) || cardsEl.appendChild(Object.assign(document.createElement('div'), { className: cls }));
  // `sig`: what the part is compared by, when its markup holds something that changes by itself (a picture swapped in for its placeholder)
  function put(el, html, sig = html) {
    if (el._sig === sig) return false;
    const f = el.contains(document.activeElement) ? document.activeElement : null, id = f?.id, caret = f && 'selectionStart' in f ? f.selectionStart : null;
    el._sig = sig; keepArt(el, () => { el.innerHTML = inked(html); });
    if (id) { const n = document.getElementById(id); n?.focus?.({ preventScroll: true }); if (caret !== null) try { n.setSelectionRange(caret, caret); } catch { /* not a text field */ } }
    return true;
  }
  const typing = (sel) => $(sel)?.contains(document.activeElement);
  // the buy panel's heading takes the focus when the panel is new, never from a field someone is in already
  const toBuyForm = () => { if (!typing('#buyform')) $('#buyform h3')?.focus?.({ preventScroll: true }); };
  const kindName = (k) => (KINDS.find(([x]) => x === k) || [0, ''])[1];
  // the collection a filter stands for (a Zorgified Zombi is a Project Zombi token)
  const colOfKind = (k) => { const key = FLOOR_OF[k] || k; return COLLECTIONS.find((c) => c.key === key) || WIDE.find((c) => c.key === key) || null; };
  const shareOf = (x) => { const k = rankOf(x.listing.collection, x.listing.tokenId); return rarityShare(k?.r, k?.n); };
  const attrsOf = (x) => { const m = art.get(keyOf(x.listing.collection, x.listing.tokenId)); return m && m !== 'wait' && !m.partial ? m.attributes : null; };
  const picked = () => Object.values(C.traits).reduce((n, v) => n + v.length, 0) + (C.pay !== 'any' ? 1 : 0);
  // the mix is for every collection together; one collection, or a search, runs from the cheapest up
  const sortNow = () => (C.sort === 'mix' && (C.kind !== 'all' || C.q.trim()) ? 'cheap' : C.sort);
  // the cards the shelf shows: the collection, then the filters, then the search, in the order chosen
  function shelfRows() {
    const ethPerTac = tacUsd() && ethUsd() ? tacUsd() / ethUsd() : null;
    let list = filterCards(sortCards(C.list, { ethPerTac }), C.kind);
    if (C.pay !== 'any') { list = list.filter((x) => askIn(x, C.pay) !== null); if (C.pay === 'eth') list.sort((a, b) => (a.listing.priceEth < b.listing.priceEth ? -1 : a.listing.priceEth > b.listing.priceEth ? 1 : 0)); }
    if (Object.values(C.traits).some((v) => v.length)) list = list.filter((x) => passTraits(attrsOf(x), C.traits));
    if (C.q.trim()) list = list.filter((x) => searchHit(C.q, { name: cardName(x.listing.collection, x.listing.tokenId), id: String(x.listing.tokenId), collection: `${colOf(x.listing.collection)} ${kindName(kindOf(x.listing.collection, x.listing.tokenId))}`, attributes: attrsOf(x) || [] }));
    return sortBy(list, sortNow(), { share: shareOf, kind: (x) => kindOf(x.listing.collection, x.listing.tokenId) });
  }

  // ── the whole of a collection ──
  // Every card of the collection chosen, not only the ones for sale, for the groups whose rank table names every card and whose pictures are on chain (cards.js GALLERY_GROUPS).
  // The table is the list of the cards: until it is read the shelf shows what is for sale. A card for sale is its listing, as always; any other is a bare row that opens the
  // card's own page (who holds it, what it sold for, an offer for it). A filter is about what is for sale (a card's traits come with its picture, and nobody's are read by the
  // thousand), so with one picked only those are shown; what is typed finds a bare card by its number or its name.
  const canWhole = (k = C.kind) => GALLERY_GROUPS.includes(k);
  const wholeNow = () => C.whole && C.pane === 'items' && canWhole() && !!C.ranks[C.kind] && !picked();
  const wholeKeep = {};
  function itemRows() {
    const rows = shelfRows();
    if (!wholeNow()) return rows;
    const g = C.ranks[C.kind], col = colOfKind(C.kind), q = C.q.trim();
    g.ids ||= Object.keys(g.ranks);
    let ids = g.ids;
    if (q) {
      const onSale = new Set(filterCards(C.list, C.kind).map((x) => String(x.listing.tokenId))), label = `${col.name} ${kindName(C.kind)}`;
      ids = ids.filter((n) => !onSale.has(n) && searchHit(q, { name: cardName(col.address, n), id: n, collection: label }));
    }
    return wholeRows(ids, rows, { c: col.address, how: sortNow(), rank: (n) => (g.ranks[n] ? Number(g.ranks[n]) : null), keep: (wholeKeep[C.kind] ||= new Map()) });
  }
  // a row of the shelf, a bare card or one of this wallet's own, as the card it is and by its key
  const rowCard = (r) => (r.bare ? { c: r.c, t: BigInt(r.t) } : r.listing ? { c: r.listing.collection, t: BigInt(r.listing.tokenId) } : { c: r.collection, t: BigInt(r.tokenId) });
  const rowKey = (r) => (r.bare ? r.id : r.listing ? keyOf(r.listing.collection, r.listing.tokenId) : keyOf(r.collection, r.tokenId));
  const listingOf = (c, t) => C.list.find((y) => sameAddress(y.listing.collection, c) && y.listing.tokenId === BigInt(t)) || null;
  let mineOf = null, mineKeys = new Set();
  const isMine = (k) => { if (mineOf !== C.mine) { mineOf = C.mine; mineKeys = new Set(Array.isArray(C.mine) ? C.mine.map((m) => keyOf(m.collection, m.tokenId)) : []); } return mineKeys.has(k); };

  // The collections, on one line to scroll: All, then each with cards for sale (most first), then the empty ones in the page's own order. Nothing is hidden: a collection with none is
  // still there to pick, just not in the way.
  function enableRailDrag(row) {
    // Leave touch scrolling native. Capture on the button until a drag starts, then
    // on the row so releasing over a collection cannot activate it.
    let drag;
    row.addEventListener('dragstart', (e) => e.preventDefault());
    row.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0 || row.scrollWidth <= row.clientWidth) return;
      e.target.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, left: row.scrollLeft };
    });
    row.addEventListener('pointermove', (e) => {
      if (drag?.id !== e.pointerId || !(e.buttons & 1)) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < 6) return;
      if (!drag.moved) row.setPointerCapture(e.pointerId);
      drag.moved = true;
      row.scrollLeft = drag.left - dx;
    });
    const end = (e) => { if (drag?.id === e.pointerId) drag = null; };
    row.addEventListener('pointerup', end);
    row.addEventListener('pointercancel', end);
  }

  function drawRail() {
    const counts = Object.fromEntries(KINDS.map(([k]) => [k, filterCards(C.list, k).length]));
    const shown = KINDS.filter(([k]) => !CHIP_GATE[k] || isOpen(CHIP_GATE[k]));
    const rank = (k, i) => (k === 'all' ? -1e9 : counts[k] > 0 ? -counts[k] * 1000 + i : 1e6 + i);
    const ordered = shown.map(([k, label], i) => ({ k, label, i })).sort((a, b) => rank(a.k, a.i) - rank(b.k, b.i));
    const el = part('crail'), kinds = el.querySelector('.kinds'), at = kinds?.scrollLeft || 0;
    const previous = kinds?.querySelector('[aria-pressed="true"]')?.dataset.kind;
    const focused = kinds?.contains(document.activeElement) ? document.activeElement.dataset.kind : null;
    const sig = ordered.map(({ k }) => `${k}:${counts[k]}:${C.kind === k}`).join();
    if (!put(el, `<div class="kcs kinds" role="group" aria-label="Collection">${ordered.map(({ k, label }) => `<button class="kc" type="button" data-kind="${k}"${counts[k] === 0 && k !== 'all' && C.kind !== k ? ' data-zero="1"' : ''} aria-pressed="${C.kind === k}">${chipThumb(k)}${esc(label)}${counts[k] ? ` <small>${counts[k]}</small>` : ''}</button>`).join('')}</div>`, sig)) return;
    const row = el.querySelector('.kinds'), on = row.querySelector('[aria-pressed="true"]');
    enableRailDrag(row);
    row.scrollLeft = at;
    if (focused) [...row.children].find((button) => button.dataset.kind === focused)?.focus({ preventScroll: true });
    // A shelf refresh can change counts and ordering while someone is browsing.
    if (previous === C.kind) return;
    if (on) { const a = on.getBoundingClientRect(), b = row.getBoundingClientRect(); if (a.left < b.left || a.right > b.right - 32) row.scrollLeft += a.left - b.left - Math.max(0, (b.width - a.width) / 2); }
  }

  // The views of what is chosen (its cards, its order book, what happened) and this wallet's own cards; beside them, how a purchase is paid for by default
  // the mark of what is paid privately: a shield with a tick (the front page's own mark for what is private), which reads as kept safe and working
  const SHIELD_D = '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8-7.5 9.5-4.3-1.5-7.5-4.9-7.5-9.5V6z"/>', SHIELD_TICK = '<path d="M9 12l2.2 2.2L15.5 10"/>';
  const SHIELD_SM = `<svg class="shd" viewBox="0 0 24 24" aria-hidden="true">${SHIELD_D}${SHIELD_TICK}</svg>`;
  function drawNav(n) {
    const mine = W.account && Array.isArray(C.mine) ? C.mine.length : null;
    const tab = (k, t, c) => `<button type="button" role="tab" data-pane="${k}" aria-selected="${C.pane === k}">${t}${!c ? '' : ` <small>${Number(c).toLocaleString('en-US')}</small>`}</button>`;
    const panes = part('cnav').querySelector('.panes');
    if (put(panes, tab('items', 'Items', n) + tab('book', 'Order book', null) + tab('activity', 'Activity', null) + (VAULT_KINDS.includes(C.kind) ? tab('vault', 'Vault', null) : C.kind === 'all' ? tab('vaults', 'Vaults', VAULT_KINDS.length) : '') + tab('yours', 'Your NFTs', mine)) && panes.scrollWidth > panes.clientWidth) { const a = panes.querySelector('[aria-selected="true"]')?.getBoundingClientRect(), b = panes.getBoundingClientRect(); if (a && (a.left < b.left || a.right > b.right - 26)) panes.scrollLeft += a.left < b.left ? a.left - b.left : a.right - b.right + 26; }
    const sw = $('#cpriv'); if (sw) { if (sw.checked !== C.priv) sw.checked = C.priv; sw.closest('.privsw').hidden = C.pane === 'vault' || C.pane === 'vaults'; }       // (nothing on the vault view is paid from a shielded balance)
    receipts.place();
    const tools = part('ctools'), k = picked(), b = $('#cfbtn');
    tools.hidden = C.pane !== 'items' || (C.loaded && !n && !C.q.trim() && !k && !canWhole());
    if (b) { b.setAttribute('aria-expanded', String(C.filt)); const had = b.querySelector('small'); if (k && !had) b.append(Object.assign(document.createElement('small'), { textContent: k })); else if (had) { if (k) had.textContent = k; else had.remove(); } }
    const s = $('#csort'); if (s) { const m = s.querySelector('[value="mix"]'); if (m) m.hidden = m.disabled = C.kind !== 'all'; if (s.value !== sortNow()) s.value = sortNow(); }
    const q = $('#cq'); if (q && q !== document.activeElement && q.value !== C.q) q.value = C.q;
    if (q && cardsEl.clientWidth && (cardsEl.clientWidth <= 560) !== (q.placeholder === 'Search')) q.placeholder = cardsEl.clientWidth <= 560 ? 'Search' : 'Number, name or trait';      // (a phone's field has room for a word)
    // which cards: the ones for sale, or every card of the collection, where the page can show them all (changed in place, so the button pressed keeps the keyboard)
    const sc = $('#cscope');
    if (sc) {
      sc.hidden = !canWhole();
      if (!sc.hidden) {
        if (!sc.firstChild) sc.innerHTML = '<button type="button" data-scope="sale">For sale <small></small></button><button type="button" data-scope="all">All <small></small></button>';
        const g = C.ranks[C.kind], set = (el, on, text) => { el.setAttribute('aria-pressed', String(on)); const n = el.querySelector('small'); if (n.textContent !== text) n.textContent = text; };
        set(sc.children[0], !C.whole, String(filterCards(C.list, C.kind).length)); set(sc.children[1], C.whole, g ? g.n.toLocaleString('en-US') : '');
      }
    }
    for (const x of $('#csize')?.children || []) x.setAttribute('aria-pressed', String(x.dataset.size === C.size));
    const sh = $('#cshow'); if (sh) sh.disabled = !n;
  }

  // The filters: what a card is priced in, and its traits. The traits of a collection are read with its cards' pictures; opening the filters reads the ones not on screen yet.
  function drawFilters() {
    const el = part('cfilt'); el.hidden = C.pane !== 'items' || !C.filt;
    if (el.hidden) return;
    const here = filterCards(C.list, C.kind), seg = `<div class="seg" role="group" aria-label="Priced in">${[['any', 'Any price'], ['tac', 'In TAC'], ['eth', 'In ETH']].map(([k, t]) => `<button type="button" data-pay="${k}" aria-pressed="${C.pay === k}">${t}</button>`).join('')}</div>`;
    let body = '<p class="hint">Pick a collection above to filter by its traits.</p>';
    if (C.kind !== 'all') {
      const cur = C.pay === 'eth' ? 'eth' : 'tac', rows = here.map((x) => ({ x, attributes: attrsOf(x) })), read = rows.filter((r) => r.attributes).length, fs = facetsOf(rows, cur);
      body = `${read < rows.length ? `<p class="hint" role="status">Reading traits: ${read} of ${rows.length}</p>` : ''}${fs.length ? `<div class="facets">${fs.map((f) => { const on = C.traits[f.trait] || []; return `<details class="facet"${on.length || C.facets.has(f.trait) ? ' open' : ''} data-facet="${esc(f.trait)}"><summary>${esc(f.trait)}<small>${on.length ? `${on.length} picked` : f.values.length}</small></summary><div class="kcs">${f.values.slice(0, 40).map((v) => `<button class="kc" type="button" data-trait="${esc(f.trait)}" data-tv="${esc(v.value)}" aria-pressed="${on.includes(v.value)}">${esc(v.value)} <small>${v.n}${v.floor !== null ? ` · from ${esc(amountSafe(v.floor, cur === 'eth' ? 4 : 2))}` : ''}</small></button>`).join('')}</div></details>`; }).join('')}</div>` : read === rows.length ? '<p class="hint">These NFTs have no traits to filter by.</p>' : ''}`;
    }
    put(el, `<div class="cfilt-h">${seg}${picked() ? '<button class="linkbtn" type="button" data-clear="1">Clear all</button>' : ''}</div>${body}`);
  }
  const readTraits = () => { if (C.filt && C.kind !== 'all') for (const x of filterCards(C.list, C.kind)) wantArt(x.listing.collection, x.listing.tokenId); };

  // the tiles: each kept as it is until its own markup changes, moved only when the order does, its picture carried over (never read or decoded twice)
  const tiles = new Map(), STEP = 40;
  const fromHtml = (html) => { const t = document.createElement('template'); t.innerHTML = html; return t.content.firstElementChild; };
  function drawTiles(ul, rows) {
    let at = ul.firstElementChild;
    for (const x of rows) {
      const html = x.bare ? bareTile(x) : tile(x);
      let t = tiles.get(x.id);
      if (!t || t.html !== html) {
        const li = fromHtml(inked(html)), old = t?.li, pic = old?.querySelector('img.art'), slot = li.querySelector('.art');
        if (pic && slot) slot.replaceWith(pic);
        const f = old?.contains(document.activeElement) ? document.activeElement : null, to = f && (f.dataset.pick ? '[data-pick]' : f.dataset.view ? '.artlink' : 'button');
        if (old?.parentNode === ul) { if (at === old) at = li; old.replaceWith(li); }
        if (to) li.querySelector(to)?.focus?.({ preventScroll: true });
        tiles.set(x.id, t = { html, li });
      }
      if (at === t.li) at = at.nextElementSibling; else ul.insertBefore(t.li, at);
    }
    while (at) { const n = at.nextElementSibling; if (at.classList.contains('bare')) tiles.delete(at.dataset.id); at.remove(); at = n; }      // (a bare card's tile is made again if it comes back: thousands are not kept)
  }
  // Forty tiles at a time: the next forty are added as the end of the list comes near the window (or when its button is pressed), so a long shelf costs what is looked at
  // (three times as many of the small ones, which fill a window sooner)
  let moreSeen = null;
  const moreStep = () => (C.size === 's' ? 3 * STEP : STEP), sizeCls = () => `cards${C.size === 'm' ? '' : ` sz-${C.size}`}`;
  function drawItems(el, rows) {
    let ul = el.querySelector(':scope > ul.cards');
    if (!ul || ul.classList.contains('sk')) { el.innerHTML = '<div class="chint"></div><ul class="cards"></ul><div class="cempty"></div><div class="cmore"></div><div class="cn"></div>'; ul = el.querySelector('ul.cards'); }
    if (ul.className !== sizeCls()) ul.className = sizeCls();
    const upTo = rows.slice(0, C.room), left = rows.length - upTo.length, asked = C.whole && canWhole();
    // the whole collection was asked for and is not what is shown: its list is still being read, or a filter is picked
    const wholeSays = !asked || wholeNow() ? '' : !C.ranks[C.kind] ? `<p class="hint" role="status">${C.ranksBad[C.kind] ? 'The whole collection could not be read just now: these are the ones for sale.' : 'Reading the whole collection…'}</p>`
      : '<p class="hint">Filters look at what is for sale. <button class="linkbtn" type="button" data-clear="1">Clear them</button> to see every card.</p>';
    put(el.querySelector('.chint'), wholeSays + floorLine());
    drawTiles(ul, upTo);
    ul.hidden = !rows.length;
    const q = C.q.trim(), num = /^#?(\d{1,9})$/.exec(q)?.[1], col = colOfKind(C.kind);
    put(el.querySelector('.cempty'), rows.length ? '' : `<div class="nothing">${!C.list.length ? '<p><b>Nothing for sale right now.</b></p><p>Holders list from <b>Your NFTs</b>.</p>'
      : q || picked() ? `<p><b>${num && col ? `${esc(col.name)} #${num} is not for sale.` : 'Nothing matches that.'}</b></p>${num && col && scanned(col.address) ? `<button class="btn ghost" type="button" data-any="${esc(col.address)}:${num}">See the NFT, and offer for it</button>` : ''}<button class="linkbtn" type="button" data-clear="1">Clear the search and filters</button>`
      : `<p><b>No ${esc(kindName(C.kind))} for sale right now.</b></p>${col && isOpen(col.address) ? `<p>Say what you would pay, and a holder can sell to you.</p><button class="btn" type="button" data-offer-floor="${esc(col.address)}">Make an offer</button><button class="linkbtn" type="button" data-gomine="1">Have one? Sell it here</button>` : ''}`}</div>`);
    const m = el.querySelector('.cmore');
    if (put(m, left > 0 ? `<button class="btn ghost" type="button" data-more="1">Show more <small>${left.toLocaleString('en-US')} left</small></button>` : '') && left > 0 && 'IntersectionObserver' in window) {
      moreSeen?.disconnect();
      moreSeen = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { moreSeen.disconnect(); C.room += moreStep(); render(); } }, { rootMargin: '900px 0px' });
      moreSeen.observe(m);
    }
    // a note about a card that is not on the page (it just sold, or is further down) is said under the list
    const n = el.querySelector('.cn'), off = C.noteAt && !['sell', 'offer'].includes(C.noteAt) && C.view?.id !== C.noteAt && !upTo.some((x) => x.id === C.noteAt);
    if (put(n, off ? NOTE : '') && off) paintNote();
  }
  const scanned = (c) => COLLECTIONS.some((x) => sameAddress(x.address, c));

  // ── the viewer (shop/viewer.js, loaded when it is first opened): a card's picture as large as the window allows, the others of the shelf a key or a swipe away ──
  let VW = null, viewerP = null;
  // what the viewer's label says of a card: its name and collection, its rank, its traits (null while they are on their way), and its price when it is for sale here
  function viewerWords({ c, t }) {
    const k = keyOf(c, t), kind = kindOf(c, t), r = rankOf(c, t), m = art.get(k), L = listingOf(c, t)?.listing, own = L ? sameAddress(L.seller, W.account) : isMine(k);
    const traits = m === undefined || m === 'wait' || m?.partial ? null : !m ? []
      : m.attributes.filter((a) => (typeof a.value === 'string' || typeof a.value === 'number') && String(a.value).length <= 40).slice(0, 14).map((a) => [String(a.trait_type ?? '').slice(0, 30) || 'Trait', String(a.value)]);
    return { name: cardName(c, t), kind: KIND_LABEL[kind] || collectionOf(c)?.name || '', rank: r ? `Rank ${r.r.toLocaleString('en-US')} of ${r.n.toLocaleString('en-US')}` : '', top: r ? `top ${topShare(r.r, r.n)}` : '', traits,
      price: L ? `${L.priceTac > 0n ? priceLine(L.priceTac, false) : ''}${L.priceEth > 0n ? priceLine(L.priceEth, true) : ''}` : '', status: own ? 'In your wallet, not listed' : 'Not for sale here', buy: !!L && !own && !C.busy,
      link: `${location.origin}${here()}${hashOf({ kind, id: String(t) })}` };
  }
  const viewer = () => (viewerP ||= import('/shop/viewer.js?cb=e08c93c7').then((m) => (VW = m.makeViewer({ esc, words: viewerWords,
    artHtml: (x) => inked(artSlot(x.c, x.t)), want: (x) => { if (x) wantArt(x.c, x.t, { first: true }); }, ready: (x) => { const m = art.get(keyOf(x.c, x.t)); return m !== undefined && m !== 'wait'; },
    onDetails: (x) => openAny(x.c, x.t),
    onBuy: (x) => { const y = listingOf(x.c, x.t); if (y && !C.busy) openView({ id: y.id }, true); else openAny(x.c, x.t); },
    // closed where it stands: a card's page under it becomes the page of the card last looked at; on the shelf, that card's tile is brought into view (when it is not far down)
    onClose: (x, moved) => {
      if (!x || !moved) return;
      const k = keyOf(x.c, x.t);
      if (C.view?.card) { if (keyOf(C.view.card.c, C.view.card.t) !== k) openAny(x.c, x.t, 'replace'); return; }
      const rows = itemRows(), i = rows.findIndex((y) => rowKey(y) === k);
      if (i < 0 || i > 600) return;
      if (i >= C.room) { C.room = i + moreStep(); render(true); }
      cardsEl.querySelector(`.card[data-id="${CSS.escape(rows[i].id)}"]`)?.scrollIntoView({ block: 'center' });
    },
  }))).catch(() => { viewerP = null; return null; }));
  // (its code is a few KB, fetched when a pointer, a finger or the keyboard first comes to something that leads to it: the first open does not wait on the network)
  { const WARM = ['pointerover', 'pointerdown', 'focusin'];
    const near = (e) => { if (!e.target.closest?.('#cshow, .cm-zoom, .artlink')) return; for (const t of WARM) document.removeEventListener(t, near, true); viewer(); };
    for (const t of WARM) document.addEventListener(t, near, { capture: true, passive: true }); }
  // `rows`: the cards to walk through (rows of the shelf, bare cards or this wallet's own); `i`: the one to open on
  async function openViewer(rows, i = 0) {
    if (!rows.length) return;
    const V = VW || await viewer() || await viewer();      // (a load that failed is asked for once more)
    if (V && !V.isOpen()) V.open({ n: rows.length, get: (j) => rowCard(rows[j]) }, i);
  }
  // from a card's page: the cards of the shelf when this one is among them (this wallet's own, for one of those), otherwise the card alone
  function viewHere() {
    const card = C.view?.card;
    if (!card) return;
    const k = keyOf(card.c, card.t);
    let rows = C.pane === 'yours' ? (Array.isArray(C.mine) ? (C.kind === 'all' ? C.mine : C.mine.filter((m) => kindOf(m.collection, m.tokenId) === C.kind)) : []) : C.pane === 'items' ? itemRows() : [];
    let i = rows.findIndex((r) => rowKey(r) === k);
    if (i < 0) { rows = [{ bare: true, id: k, c: card.c, t: String(card.t) }]; i = 0; }
    openViewer(rows, i);
  }
  // from the shelf: opened on the first card in the window
  function viewShelf() {
    const rows = itemRows(), top = [...cardsEl.querySelectorAll('.cview > ul.cards > li')].find((li) => li.getBoundingClientRect().bottom > 90);
    openViewer(rows, Math.max(0, top ? rows.findIndex((r) => r.id === top.dataset.id) : 0));
  }

  // ── the order book (shop/book.js, loaded when it is first looked at) ──
  let BK = null, bookP = null;
  const book = () => (bookP ||= import('/shop/book.js?cb=775ec816').then((m) => {
    BK = m.makeBook({ esc, priceText: (v, cur) => amountSafe(v, cur === 'eth' ? 5 : v >= 100n * 10n ** 18n ? 2 : 4), markOf: (cur) => (cur === 'eth' ? ETH_MARK : TAC_MARK), usd: (v, cur) => usdOf(v, cur === 'eth' ? ethUsd() : tacUsd()), nameOf: (c, id) => cardName(c, id) });
    BK.wire(part('cview')); render(true);
  }).catch(() => { bookP = null; }));
  const floorOffersOf = (c) => (C.bids ? floorOffers(C.bids, c, { now: nowSec(), tac: TAC, sells: sellsHere }) : []);
  // the currency the book opens in: the one picked, otherwise the one with more in it
  const bookCurOf = (list, offers) => { const n = (c) => list.filter((x) => askIn(x, c) !== null).length + offers.filter((o) => o.eth === (c === 'eth')).length; return C.bookCur && n(C.bookCur) ? C.bookCur : n('eth') > n('tac') ? 'eth' : 'tac'; };
  function drawBook(el) {
    const col = colOfKind(C.kind);
    if (!col) { put(el, `<div class="cwide"><h3>Every collection</h3><p class="hint">Pick one to see its listings and offers side by side.</p>${MK.tableHtml(chipThumb, isOpen)}</div>`, `all:${MK._state.data?.at}:${C.bids?.length}:${tacUsd()}`); return; }
    if (!BK) { book(); put(el, '<p class="hint" role="status">Opening the order book…</p>'); return; }
    // Zombis and Zorgified Zombis are one contract. Each has its own listings here, but an offer for any card takes either, so it is worth the cheapest of both: beside the dearer
    // group's listings no such offer is suggested (one near its floor would be filled with a card from the other).
    const whole = C.list.filter((x) => sameAddress(x.listing.collection, col.address)), list = whole.filter((x) => kindOf(x.listing.collection, x.listing.tokenId) === C.kind), offers = floorOffersOf(col.address), cur = bookCurOf(list, offers);
    const low = floorIn(col.address, cur), here = list.map((x) => askIn(x, cur)).filter((p) => p !== null).reduce((a, b) => (a === null || b < a ? b : a), null), apart = whole.length > list.length && low !== null && (here === null || low < here);
    const can = isOpen(col.address) && !!SHOP && !apart, holds = Array.isArray(C.mine) && C.mine.some((m) => sameAddress(m.collection, col.address));
    const solo = apart ? `An offer for any NFT takes every ${esc(col.name)} NFT, so it follows the cheapest one, at ${esc(amountSafe(low, cur === 'eth' ? 5 : 4))} ${cur === 'eth' ? 'ETH' : 'TAC'}. To bid on one of these, open its page.` : '';
    const cards = offers.slice(0, 6).map((o) => offerCard(o)).join('');
    const own = C.offer?.where === 'shelf' && sameAddress(C.offer.collection, col.address) ? offerForm() : '';
    // (a form takes the depth picture's place, so the ladder stays beside what is being typed)
    const form = `${sellToHtml()}${own}`, notes = `${C.offerNote && !C.view ? `<p class="cnote ok" role="status">${C.offerNote}</p>` : ''}${C.noteAt === 'offer' && !own && !C.view ? NOTE : ''}`;
    // (the ladder is offers for any of them; the ones naming one NFT are listed under it, each a way to its page)
    const named = feedOf({ offers: liveNow().filter((o) => !o.anyId && sameAddress(o.collection, col.address) && kindOf(o.collection, o.ids[0]) === C.kind), only: 'offer' });
    const after = (cards ? `<div class="offershelf"><h3>Offers standing</h3>${OF_HOW(offers[0])}${cards}</div>` : '') + (named.length ? `<div class="offershelf"><h3>Offers for one NFT</h3><ul class="feed">${named.map(feedRow).join('')}</ul></div>` : '');
    const pooled = VAULT_KINDS.includes(C.kind), v = pooled ? C.vaults?.[C.kind] : null; if (pooled) readPrices();
    const inVault = v && v.price !== null && cur === 'tac' ? { kind: C.kind, price: v.price, buy: v.buy, sell: v.sell } : null;
    if (put(el, BK.html({ vault: inVault, any: anyFor(col.address, cur)?.price ?? null, name: C.kind === 'zorgified' ? 'Zorgified Zombi' : col.name, list, offers, cur, near: C.bookNear, can, holds, solo, form: form && `<div class="offershelf">${form}</div>`, notes, after }))) { paintNote(); paintPreview(); }
  }

  // ── the vault (shop/vault.js, loaded when it is first looked at): a collection's NFTs for a token and back, and the pool that token trades in ──
  let VM = null, vaultP = null;
  const VT = {}, vault = () => (vaultP ||= (import('/shop/vault-core.js?cb=56ac08d2').catch(() => {}), import('/shop/vault.js?cb=850b467f')).then((m) => { VM = m; render(true); }).catch(() => { vaultP = null; }));
  // the cheapest listing of a collection, whichever it is priced in: { price, eth }
  const cheapest = (c) => { const t = floorIn(c, 'tac'), e = floorIn(c, 'eth'); return t === null && e === null ? null : e === null || (t !== null && !(Number(e) * ethUsd() < Number(t) * tacUsd())) ? { price: t, eth: false } : { price: e, eth: true }; };
  // NFTs that came to this wallet or left it by what it just sent, without reading every collection again
  const moved = (c, ids, here) => { if (!Array.isArray(C.mine)) return; const set = new Set(ids.map((id) => keyOf(c, id))); C.mine = C.mine.filter((m) => !set.has(keyOf(m.collection, m.tokenId))).concat(here ? ids.map((id) => ({ collection: c, tokenId: BigInt(id) })) : []); renderMine(); };
  // The API's last reading of the vaults (worker/src/shop-vault-state.js): one small answer for all their prices, and with `kind` what that one holds too, so its page is drawn before a node has answered.
  // Null when it cannot be had or is old; the contracts are then read from here.
  const VAULTS_API = 'https://api.tacit.finance/shop/vaults', keptOf = {};
  function keptVaults(kind = '') {
    if (Date.now() - (keptOf[kind]?.at || 0) < 20e3) return keptOf[kind].got;
    const got = fetch(`${VAULTS_API}${kind && `?v=${kind}`}`, { signal: AbortSignal.timeout(6000) }).then((r) => r.json()).then((j) => (j?.ok && j.reads && j.age < 180e3 ? j : null)).catch(() => null);
    keptOf[kind] = { at: Date.now(), got }; return got;
  }
  // on the way to a vault its code and that reading are fetched, from the moment a pointer, a finger or the keyboard is on the link
  const toVault = (e) => { const a = e.target.closest?.('a[href*="/vault"], [data-to="vault"], [data-pane^="vault"]'); if (!a) return; import('/shop/vault-core.js?cb=56ac08d2').catch(() => {}); import('/shop/vault.js?cb=850b467f').catch(() => {}); const k = a.dataset.kind || a.getAttribute('href')?.slice(1).split('/')[0] || C.kind; keptVaults(a.dataset.pane !== 'vaults' && VAULT_KINDS.includes(k) ? k : ''); };
  for (const ev of ['pointerover', 'focusin']) cardsEl.addEventListener(ev, toVault, { passive: true });
  // every vault and what one of its NFTs costs at its pool: read twice a minute at most; a node that does not answer leaves what was read last
  let VC = null, vaultsAt = 0;
  async function readPrices() {
    if (Date.now() - vaultsAt < 30e3) return;
    vaultsAt = Date.now();
    try {
      const kept = keptVaults(); VC ||= await import('/shop/vault-core.js?cb=56ac08d2');
      const k = await kept, had = k && await VC.readVaults(VC.answersOf(k.reads)).catch(() => null);
      const got = had && Object.values(had).every(Boolean) ? had : await VC.readVaults(async (calls) => (calls.length ? decodeBatch(await rpc('eth_call', [{ to: MULTICALL3, data: encodeBatch(calls) }, 'latest']), calls.length) : []));
      C.vaults = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v || C.vaults?.[k] || null]));
      render();
    } catch { vaultsAt = 0; setTimeout(readPrices, 5e3); }
  }
  const vaultName = (k) => KINDS.find(([x]) => x === k)[1];
  // one price everywhere: what one costs there and what it sells for, every fee in it. Where the pool is too small to trade a whole one at a fair price, what one is worth in it
  const inTac = (v) => `${esc(VC.sayPrice(v))} TAC`, vaultPrice = (v) => (v?.buy != null ? `${TAC_MARK}${inTac(v.buy)}` : v?.price != null ? `${TAC_MARK}about ${inTac(v.price)}` : v ? 'No pool yet' : '–');
  const vaultUsd = (v) => { const p = v?.buy ?? v?.price; return p != null ? usdOf(p, tacUsd()) : ''; };
  // on the front of the shelf: the collections that trade in a pool, each with its price; one press opens its vault
  function drawStrip() {
    const el = part('cvaults'), own = VAULT_KINDS.includes(C.kind), on = (C.kind === 'all' || own) && C.pane === 'items';
    el.hidden = !on;
    if (!on) return;
    readPrices();
    if (own) { put(el, vaultBar(C.kind)); return; }
    if (!C.vaults) { put(el, `<div class="vl-strip" aria-hidden="true">${'<span class="vl-chip sk"><i></i><span><small>&nbsp;</small><b>&nbsp;</b></span></span>'.repeat(3)}</div>`); return; }      // (as the page is laid out before its code)
    const order = VAULT_KINDS.filter((k) => C.vaults?.[k]?.price != null);
    put(el, `<div class="vl-strip" role="group" aria-label="Vault prices">${order.map((k) => `<button type="button" class="vl-chip" data-kind="${k}" data-to="vault">${chipThumb(k)}<span><small>${esc(vaultName(k))} vault</small><b>${vaultPrice(C.vaults?.[k])}${vaultUsd(C.vaults?.[k]) ? `<em>${esc(vaultUsd(C.vaults[k]))}</em>` : ''}</b></span></button>`).join('')}</div>`);
  }
  // on a collection's own shelf: the vault beside the listings, with what one costs and sells for there right now
  function vaultBar(k) {
    const v = C.vaults?.[k], to = (path, words) => `<a class="btn ghost" href="#${k}/vault${path}"><span>${words}</span></a>`, near = '<span class="lg">for </span>';
    const acts = !v ? '<span class="btn ghost sk" aria-hidden="true">&nbsp;</span>'.repeat(2) : [v.price !== null ? to('/deposit', 'Deposit one') : '', v.buy != null ? to('/buy', `Get one ${near}${inTac(v.buy)}`) : ''].join('') || (v.price === null ? to('', 'Open the first pool') : to('', 'Open the vault') + to('/add/eth', 'Add to the pool'));
    return `<div class="vl-bar">${chipThumb(k)}<span><b><span class="lg">${esc(vaultName(k))} vault</span><span class="sm">Vault</span></b><small>${v ? (v.held ? `${v.held.toLocaleString('en-US')} inside` : 'Nothing inside yet') + (v.price !== null && v.buy == null && v.sell == null ? ' · the pool is still small' : '') : 'Reading…'}</small></span><div>${acts}</div></div>`;
  }
  // in an NFT's own window, to its holder: the vault takes it at once
  function vaultAct(c, t) {
    const k = kindOf(c, t);
    if (!VAULT_KINDS.includes(k)) return '';
    readPrices();
    const v = C.vaults?.[k];
    return !v ? '' : `<p class="vl-now"><a class="linkbtn" href="#${k}/vault/deposit/${esc(String(t))}">Deposit it in the vault</a>${v.sell != null ? ` or <a class="linkbtn" href="#${k}/vault/sell/${esc(String(t))}">sell it there for ${inTac(v.sell)}</a>` : ''}</p>`;
  }
  // where any of the same collection costs less than this listing, the vault's price for one, and the way there
  function vaultLess(L) {
    const k = kindOf(L.collection, L.tokenId); if (!VAULT_KINDS.includes(k)) return '';
    readPrices();
    const v = C.vaults?.[k], asks = L.priceTac > 0n ? Number(L.priceTac) : tacUsd() && ethUsd() ? (Number(L.priceEth) * ethUsd()) / tacUsd() : 0;
    return v?.buy == null || Number(v.buy) >= asks ? '' : `<p class="vl-now"><a class="linkbtn" href="#${k}/vault/buy">${v.held === 1 ? 'Another' : `Any of ${v.held.toLocaleString('en-US')}`} in the vault for ${inTac(v.buy)}</a></p>`;
  }
  // an NFT the vault holds is there for the taking: what it costs, where the pool is deep enough for a whole one, and the way to it with this one picked
  function inVault(c, t, who) {
    const k = kindOf(c, t); if (!VAULT_KINDS.includes(k)) return '';
    readPrices(); const v = C.vaults?.[k];
    if (!v || typeof who !== 'string' || !sameAddress(who, v.address)) return '';
    return `In the ${esc(vaultName(k))} vault, for anyone to ${v.buy != null ? 'buy' : 'take out'}.</p><p class="cm-act"><a class="btn" href="#${k}/vault/take/${esc(String(t))}">${v.buy != null ? `Buy it for ${inTac(v.buy)}` : 'Take it out'}</a>`;
  }
  function drawVaults(el) {
    readVaultActs(); const acts = feedOf({ vaults: vaultActs[''], only: 'vault', max: 12 });
    readPrices();
    const named = (k, small) => `${chipThumb(k)}<span class="vl-name"><b>${esc(vaultName(k))}</b><small>${small}</small></span>`, two = (l) => `<span class="vl-two">${l.map(([t, v, u]) => `<span><i>${t}</i><b>${v}</b>${u ? `<em>${esc(u)}</em>` : ''}</span>`).join('')}</span>`, one = (words) => `<span class="vl-two one">${words}</span>`;
    const card = (k) => { const v = C.vaults?.[k], price = (x) => [`${TAC_MARK}${inTac(x)}`, usdOf(x, tacUsd())];
      const say = !v ? two([['Buy', '<s></s>'], ['Sell', '<s></s>']]) : v.buy != null || v.sell != null ? two([v.buy != null && ['Buy', ...price(v.buy)], v.sell != null && ['Sell', ...price(v.sell)]].filter(Boolean)) : one(v.price != null ? `Worth ${vaultPrice(v)}` : v.held ? 'No pool yet' : 'Put the first one in');
      return `<li><a class="vl-card" href="#${k}/vault">${named(k, v ? (v.held ? `${v.held.toLocaleString('en-US')} inside` : 'Nothing inside yet') : '&nbsp;')}${say}</a></li>`; };
    put(el, `<p class="hint">Deposit yours and hold the vault’s token, or get any one you like. Every NFT in a vault has the same price.</p><ul class="vl-grid">${[...VAULT_KINDS].sort((a, b) => (C.vaults?.[a]?.price == null) - (C.vaults?.[b]?.price == null)).map(card).join('')}<li><div class="vl-card off">${named('normies', 'Not open yet')}${one('Waiting on the Normies owner to allow it')}</div></li></ul>${acts.length ? `<div class="afeed only"><div class="af-h"><h3>Latest in the vaults</h3></div><ul class="feed">${acts.map(vaultRow).join('')}</ul></div>` : ''}`);
  }
  function drawVault(el, force) {
    if (!VM) { vault(); put(el, `<p class="vt-hid" role="status">Opening the vault…</p><div class="vt wait pick" aria-hidden="true">${[['how', 118], ['shelf', 262], ['top', 46], ['end', 82]].map(([x, h]) => `<section class="vt-${x}"><div class="vt-sk" style="height:${h}px"></div></section>`).join('')}</div>`); return; }
    const c = colOfKind(C.kind).address;
    (VT[C.kind] ||= VM.makeVault(C.kind, { address: c, ids: scanIds(c) }, { conn, rpc, esc, put, state: C, NOTE, say, paintNote, sendAll, txLink, artSlot, nameOf: cardName, connect: connectHere, holdings: heldBy, scan: scanMine, moved, redraw: render, face: chipThumb(C.kind), kept: keptVaults, rank: (id) => { const k = rankOf(c, id); return k && [k.r, k.n]; }, more: (list, html) => list.insertAdjacentHTML('beforeend', inked(html)),
      marks: { tac: TAC_MARK, eth: ETH_MARK }, usd: (v, cur) => usdOf(v, cur === 'eth' ? ethUsd() : tacUsd()), floor: () => cheapest(c) })).draw(el, force);
  }

  // every live offer, for one NFT or for any of a collection, and one line of the feed
  const liveNow = () => liveOffers(C.bids, { now: nowSec(), tac: TAC, sells: sellsHere });
  const WORD = { sale: 'Sold', list: 'Listed', offer: 'Offer' };
  const shareText = (x) => amountText(BigInt(x), BigInt(x) >= 10n ** 20n ? 0 : BigInt(x) >= 10n ** 18n ? 2 : 4);
  // a line from a vault opens that vault
  const vaultRow = (e) => {
    const at = colOfKind(e.vault).address, said = vaultSaid(e.row, e.vault, shareText, C.kind === 'all' ? (id) => cardName(at, id) : undefined), tac = said.find((x) => x.tac)?.tac, words = said.map((x) => x.text).join(' · ');
    return `<li><a class="fe vault" href="#${e.vault}/vault"><span class="sale-art">${e.id === null ? chipThumb(e.vault) : artSlot(at, e.id)}</span><span class="fk vault">Vault</span><span class="fn">${esc(words[0].toUpperCase() + words.slice(1))}</span><span class="cprice">${tac ? `${TAC_MARK}${esc(shareText(tac))} TAC` : ''}</span><span class="fw">${esc(agoText(e.at))}</span></a></li>`;
  };
  const feedName = (e) => (e.id === null ? `Any ${esc(colOf(e.c))} NFT` : esc(cardName(e.c, e.id)));
  const feedRow = (e) => e.kind === 'vault' ? vaultRow(e) : `<li><button class="fe" type="button" ${e.id === null ? `data-mk-kind="${esc(collectionOf(e.c)?.key || '')}" data-to="book"` : `data-any="${esc(e.c)}:${esc(e.id)}"`}><span class="sale-art">${e.id === null ? chipThumb(collectionOf(e.c)?.key) : artSlot(e.c, e.id)}</span><span class="fk ${e.kind}">${WORD[e.kind]}</span><span class="fn">${feedName(e)}</span><span class="cprice">${e.eth ? ETH_MARK : TAC_MARK}${esc(amountSafe(e.price, e.eth ? 5 : 4))} ${e.eth ? 'ETH' : 'TAC'}</span><span class="fw">${esc(agoText(e.at))}</span></button></li>`;

  // ── what happened: the floor and the sales on it, what traded, and everything as one feed ──
  function drawActivity(el) {
    if (!el.querySelector(':scope > .afeed')) el.innerHTML = '<div class="achart"></div><div class="astats"></div><div class="afeed"></div>';
    const a = el.querySelector('.achart'), col = colOfKind(C.kind);
    if (col) { if (a.firstChild !== MK.chart()) { a._sig = null; a.replaceChildren(MK.chart()); } }
    else put(a, '');
    put(el.querySelector('.astats'), salesStatsHtml());
    readVaultActs();
    const vk = vaultKey(), only = vk === null && C.feed === 'vault' ? 'all' : C.feed;
    const here = (e) => e.kind === 'vault' || C.kind === 'all' || (e.id === null ? sameAddress(e.c, col.address) : kindOf(e.c, e.id) === C.kind), all = feedOf({ sales: salesHere(), list: C.list, offers: liveNow(), vaults: vk === null ? [] : vaultActs[vk], head: C.head, only, max: 400 }).filter(here);
    const seg = `<div class="seg" role="group" aria-label="Show">${[['all', 'All'], ['sale', 'Sales'], ['list', 'Listings'], ['offer', 'Offers'], ...(vk === null ? [] : [['vault', 'Vaults']])].map(([k, t]) => `<button type="button" data-feed="${k}" aria-pressed="${only === k}">${t}</button>`).join('')}</div>`;
    const rows = all.slice(0, C.feedRoom);
    put(el.querySelector('.afeed'), `<div class="af-h"><h3>Latest</h3>${seg}</div>${rows.length ? `<ul class="feed">${rows.map(feedRow).join('')}</ul>${all.length > rows.length ? `<button class="btn ghost" type="button" data-feedmore="1">Show more <small>${all.length - rows.length}</small></button>` : ''}` : `<p class="hint">${C.sales ? 'Nothing yet.' : 'Reading what sold…'}</p>`}`,
      [C.feed, C.kind, C.feedRoom, all.length, tacUsd(), ...rows.map((e) => (e.kind === 'vault' ? `${e.tx}${agoText(e.at)}` : `${e.kind}${e.c}${e.id}${e.at}${feedName(e)}${agoText(e.at)}`))].join());
  }

  // A redraw between a press and its release takes the button from under the finger, and the click with it: a refresh waits for the press to end (a second and a half at most, for a
  // press whose end is never told, as when a list of choices opens). The click itself redraws at once.
  let held = 0;
  const after = new Set(), hold = (fn) => !!held && !!after.add(fn);
  const release = () => { clearTimeout(held); held = 0; const fns = [...after]; after.clear(); for (const f of fns) f(); };
  document.addEventListener('pointerdown', (e) => { if (e.target.closest?.('#cards, #mine, #cmodal')) { clearTimeout(held); held = setTimeout(release, 1500); } }, true);
  document.addEventListener('click', () => { if (held) { clearTimeout(held); held = 0; setTimeout(release, 0); } }, true);
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { if (held) setTimeout(release, 60); }, true);
  // `force`: a redraw the person asked for. A refresh does not redraw a form under someone typing in it or choosing how to pay.
  function render(force = false) {
    if (C.tab !== 'cards' || (!force && hold(render))) return;
    if (!SHOP) {
      cardsEl.innerHTML = `<h2>NFT listings</h2>
        <p class="empty">Buy and sell Project Zombi NFTs, Zorgified Zombis and zOrgz with TAC or ETH, one transaction for the buyer, the NFT straight from the seller's wallet.</p>
        <p class="note">The shop opens once its contract has had an outside review. Your own NFTs are below already.</p>`;
      return;
    }
    const view = part('cview');
    document.documentElement.dataset.shopOf = C.kind === 'all' ? 'all' : VAULT_KINDS.includes(C.kind) ? 'vault' : 'none'; document.documentElement.dataset.shop = C.pane;      // (what shop/early.js said before the first paint, kept true)
    if (!C.loaded) {
      drawNav(null);
      // (the vault does not wait for the shelf: it is read from its own contracts)
      drawStrip();
      if (C.pane === 'vault' || C.pane === 'vaults') { part('chead').hidden = true; if (view._pane !== C.pane) { view._pane = C.pane; view._sig = null; view.replaceChildren(); view.hidden = false; } if (C.pane === 'vault') drawVault(view, force); else drawVaults(view); }
      else if (C.pane === 'activity' && !C.failed) { if (view._pane !== 'activity') { view._pane = 'activity'; view._sig = null; view.replaceChildren(); view.hidden = false; } drawActivity(view); MK.sync(); }      // (nor do the sales, the floor's history and the vaults' record)
      else if (['vault', 'vaults', 'activity'].includes(view._pane) && !C.failed) { view._pane = null; put(view, '<p class="hint" role="status">Reading the shelf…</p>'); }
      else if (C.failed) { view.innerHTML = '<p class="empty">The shelf could not be read. <button class="linkbtn" type="button" id="cagain">Try again</button></p>'; view._pane = null; }
      renderModal(force);
      return;                                              // (until then the page's own placeholders stand where the cards will be)
    }
    cardsEl.removeAttribute('aria-busy');
    const rows = itemRows();
    put(part('cdone'), purchaseBanner() || (!C.earnOff && C.pane !== 'vault' ? `<p class="hint">Pay in TAC: ${BUY_PERCENT}% back, up to ${asTac(BUY_MAX)} TAC (${asTac(BUY_HABIT)} on Bad Habits).<span class="lg"> List for TAC at a fair price and earn daily.</span></p>` : ''));
    drawRail();
    const head = part('chead'); if (head.firstChild !== MK.strip()) head.replaceChildren(MK.strip());
    head.hidden = C.pane === 'yours' || C.pane === 'vault' || C.pane === 'vaults';
    if (!head.hidden && VAULT_KINDS.includes(C.kind)) readPrices();      // (what its vault pays is the best offer there is, where no one offers more)
    drawStrip();
    drawNav(rows.length); drawFilters();
    if (view._pane !== C.pane) { view._pane = C.pane; view._sig = null; view.replaceChildren(); view.hidden = C.pane === 'yours'; }
    if (C.pane === 'items') drawItems(view, rows);
    else if (C.pane === 'book') { if (force || C.busy || !typing('#offerform')) drawBook(view); }
    else if (C.pane === 'activity') drawActivity(view);
    else if (C.pane === 'vault') drawVault(view, force);
    else if (C.pane === 'vaults') drawVaults(view);
    if (force || C.req.busy || !typing('#reqform')) put(part('cfoot'), C.pane === 'yours' || C.pane === 'vault' || C.pane === 'vaults' ? '' : `<p class="note">${feeNote()} The NFT moves from the seller's wallet in the same transaction as the payment, or nothing moves.</p>${reqHtml()}`);
    MK.sync();
    paintNote();
    renderModal(force);
    VW?.touch();
  }
  // names that come with a picture (a .wei name, a vanity address), traits being read and the feed's own pictures: one redraw for all that arrive together
  let soonT = null;
  const renderSoon = () => { soonT ||= setTimeout(() => { soonT = null; render(); renderMine(); }, 250); };
  // which collection and which view (and, of a collection, whether every card of it), from a press or from the page's address
  function go({ kind = C.kind, pane = C.pane, whole = C.wantWhole } = {}, push = true) {
    const all = whole && canWhole(kind);
    if (pane === 'vault' && !VAULT_KINDS.includes(kind)) pane = kind === 'all' ? 'vaults' : 'items';
    else if (pane === 'vaults' && kind !== 'all') pane = VAULT_KINDS.includes(kind) ? 'vault' : 'items';
    if (all !== C.whole) C.room = STEP;
    C.wantWhole = whole; C.whole = all;
    if (kind !== C.kind) { C.traits = {}; C.facets.clear(); C.sellTo = null; if (C.offer?.where === 'shelf' && !C.busy) C.offer = null; }
    if (kind !== C.kind || pane !== C.pane) { C.room = STEP; C.feedRoom = 24; C.offerNote = ''; if (['offer', 'vault'].includes(C.noteAt) && !C.busy) C.noteAt = null; }
    C.kind = kind; C.pane = pane; C.ask = null;
    if (pane === 'book' && kind !== 'all') book();
    if (pane === 'vault') vault();
    if (push && !C.view) history.replaceState(null, '', here() + hashOf(C));
    wantRanks(); readTraits(); readColSales(); render(true); renderMine();
    if (pane === 'yours' && W.account && !C.mine && !C.scanning) scanMine();
  }

  // a price as a line: the amount, its mark and its dollars
  const full = (wei) => amountText(wei, 8);              // a price is shown whole: a seller can name eight decimals
  const priceLine = (wei, eth) => `<span class="cprice">${eth ? ETH_MARK : TAC_MARK}${esc(full(wei))} ${eth ? 'ETH' : 'TAC'}${usdOf(wei, eth ? ethUsd() : tacUsd()) ? `<em class="usd">${esc(usdOf(wei, eth ? ethUsd() : tacUsd()))}</em>` : ''}</span>`;
  // on a tile there is room for a price a person reads; the whole figure is on hover and on the card's page
  const tilePrice = (wei, eth) => { const u = usdOf(wei, eth ? ethUsd() : tacUsd()); return `<span class="cprice" title="${esc(full(wei))} ${eth ? 'ETH' : 'TAC'}">${eth ? ETH_MARK : TAC_MARK}${esc(amountSafe(wei, eth ? 5 : 2))} ${eth ? 'ETH' : 'TAC'}${u ? `<em class="usd">${esc(u)}</em>` : ''}</span>`; };
  // a tile's rank: a "Top 5%" chip when it is in the rarest tenth of its group, a quiet "#6,721" otherwise (nothing before the ranks are read)
  const tileRank = (collection, id) => {
    const k = rankOf(collection, id);
    if (!k) return '';
    const said = `Rarity rank ${k.r.toLocaleString('en-US')} of ${k.n.toLocaleString('en-US')}, as OpenSea ranks NFTs (OpenRarity): 1 is the rarest`;
    return (100 * k.r) / k.n <= 10 ? `<small class="rank top" title="${said}">Top ${esc(topShare(k.r, k.n))}</small>` : `<small class="rank" title="${said}">Rank ${k.r.toLocaleString('en-US')}</small>`;
  };
  // (the picture's place is a comment no name can hold: every name is escaped)
  function tile(x) {
    const L = x.listing, busy = C.busy === x.id, mine = sameAddress(L.seller, W.account), off = !!C.busy, name = esc(cardName(L.collection, L.tokenId));
    const prices = `${L.priceTac > 0n ? tilePrice(L.priceTac, false) : ''}${L.priceEth > 0n ? tilePrice(L.priceEth, true) : ''}`;
    // the time left is worth saying only when it is close (a day or less); the card's page has it always
    const soon = Number(L.expiry) - Math.floor(Date.now() / 1000) < 86400;
    const flags = `${transmutedBadge(L.collection, L.tokenId)}${mine ? '<small class="own">yours</small>' : ''}${offerPill(L.collection, L.tokenId)}${soon ? `<small class="soon">${esc(untilText(L.expiry))}</small>` : ''}`;
    // (the small tiles are a picture and no more: its price is a tag on it)
    const tag = L.priceTac > 0n ? `${esc(amountSafe(L.priceTac, 2))} TAC` : `${esc(amountSafe(L.priceEth, 5))} ETH`;
    return `<li class="card${busy || C.pick === x.id ? ' busy' : ''}" data-id="${esc(x.id)}">
      <button class="artlink" type="button" data-view="${esc(x.id)}" aria-label="${name}: details" title="${name}">${artSlot(L.collection, L.tokenId)}<span class="ctag" aria-hidden="true">${tag}</span></button>
      <div class="cname"><b><button class="cnamebtn" type="button" data-view="${esc(x.id)}" tabindex="-1">${name}</button></b><span class="cmeta">${tileRank(L.collection, L.tokenId)}</span></div>
      <div class="crow"><div class="cprices">${prices}</div>
        <div class="cbuy">${mine ? `<button class="btn ghost" type="button" data-call="${esc(x.id)}" ${off ? 'disabled' : ''}>Take it off sale</button>` : `<button class="btn ghost" type="button" data-pick="${esc(x.id)}" aria-label="Buy ${name}${C.priv && privateOpen(x.listing) ? ' privately' : ''}" ${off ? 'disabled' : ''}>${C.priv && privateOpen(x.listing) ? SHIELD_SM : ''}Buy</button>`}</div></div>
      ${flags ? `<div class="cflags">${flags}</div>` : ''}${C.noteAt === x.id && C.view?.id !== x.id ? NOTE : ''}
    </li>`;
  }
  // a card nobody has for sale here, in the whole of its collection: its picture, name and rank, and the way to its own page
  function bareTile(r) {
    const name = esc(cardName(r.c, r.t)), any = `${esc(r.c)}:${esc(r.t)}`;
    return `<li class="card bare" data-id="${esc(r.id)}">
      <button class="artlink" type="button" data-any="${any}" aria-label="${name}: details" title="${name}">${artSlot(r.c, r.t)}</button>
      <div class="cname"><b><button class="cnamebtn" type="button" data-any="${any}" tabindex="-1">${name}</button></b><span class="cmeta">${tileRank(r.c, r.t)}</span></div>
      <div class="crow"><div class="cprices"><span class="cprice q">${isMine(r.id) ? 'Yours, not listed' : 'Not listed'}</span></div><div class="cbuy"><button class="btn ghost" type="button" data-any="${any}" aria-label="See ${name}">View</button></div></div>
    </li>`;
  }
  // The ways a card can be paid for: privately from tETH when it has an ETH price (the default), ETH from the wallet, TAC from the wallet.
  const zapOn = (l) => !!zapOf(l);        // the listing's OWN shop's zap: each shop has one, and a card only ever goes through its own
  // a card priced in both, when the swap path is clearly cheaper than its ETH price, offers it first (and so it is the default): the page asks the pool when the panel opens
  const SHIELD = `<svg class="tk xs inl shield" viewBox="0 0 24 24" aria-hidden="true">${SHIELD_D}${SHIELD_TICK}</svg>`;
  const amt = (wei, eth) => `${eth ? ETH_MARK : TAC_MARK}${esc(full(wei))} ${eth ? 'ETH' : 'TAC'}`;
  // TAC, with a small shield beside it: the Tacit chain pays in TAC, privately (the badge is too small for the tick)
  const CHAIN_MARK = `<span class="wico-chain">${TAC_MARK}<svg class="wico-badge" viewBox="0 0 24 24" aria-hidden="true">${SHIELD_D}</svg></span>`;
  // TAC, with a small starfish beside it: paid from TAC held in Starfish
  const STARFISH_MARK = `<span class="wico-chain">${TAC_MARK}<svg class="wico-badge" viewBox="0 0 24 24" aria-hidden="true"><path d="M9.9 9.7 Q12.0 -3.0 14.1 9.7 Q26.8 7.8 15.4 13.7 Q21.2 25.2 12.0 16.2 Q2.8 25.2 8.6 13.7 Q-2.8 7.8 9.9 9.7z"/></svg></span>`;
  // [key, title, what it does, amount, badge]. A card priced in both, when paying ETH through the zap is clearly cheaper than its ETH price, offers that first (and so it
  // is the default): the page asks the pool when the panel opens.
  // For a card priced in TAC alone: which way costs least, in dollars at the page's prices. Paying with ETH adds the swap, so the TAC way is the cheapest unless the swap
  // somehow beats it; nothing is said without both prices and the ETH quote.
  const routeBadges = (L, c) => {
    const t = tacUsd(), e = ethUsd();
    if (!(L.priceTac > 0n) || !(c?.amountIn > 0n) || !t || !e) return {};
    const tacCost = (Number(L.priceTac) / 1e18) * t, ethCost = (Number(c.amountIn) / 1e18) * e;
    if (tacCost <= ethCost) return { tac: 'Cheapest: no swap fee' };
    const pct = Math.round((100 * (tacCost - ethCost)) / tacCost);
    return pct >= 1 ? { ethswap: `Cheapest · saves about ${pct}%` } : {};
  };
  const waysOf = (L, id) => {
    const c = C.cmp[id], hid = privateOpen(L), swap = L.priceEth > 0n && L.priceTac > 0n && c?.saves, badges = L.priceEth === 0n ? routeBadges(L, c) : {};
    return [...(swap ? [['ethswap', 'Pay with ETH', `About ${amountText(c.amountIn, 4)} ETH instead of ${full(L.priceEth)}, swapped to TAC for you in one transaction.`, `~${esc(amountText(c.amountIn, 4))} ETH`, `Best price · saves about ${c.saves}%`]] : []),
      ...(L.priceEth > 0n ? [['eth', swap ? 'ETH at the listed price' : 'Pay with ETH', 'One transaction.', amt(L.priceEth, true), '']] : []),
      ...(hid && L.priceEth > 0n ? [['private', 'Pay privately with tETH', 'From your shielded balance, with a small relay fee. Nobody can tie the NFT to your balance; the proof takes a few minutes.', amt(L.priceEth, true), '']] : []),
      ...(L.priceTac > 0n ? [['tac', 'Pay with TAC', 'One transaction, a permit signed first.', amt(L.priceTac, false), badges.tac || '']] : []),
      // a card priced in TAC alone can still be paid with ETH: the ETH is swapped to the TAC that pays for the card
      ...(L.priceTac > 0n && L.priceEth === 0n && quoteEthToTac ? [['ethswap', 'Pay with ETH', zapOn(L)
        ? 'Your ETH is swapped to TAC and spent on the NFT in one transaction.'
        : 'Your ETH is swapped to TAC, then spent on the card. A permit is signed first; one confirmation in a wallet that sends calls together, two otherwise.',
        c?.amountIn > 0n ? `~${esc(amountText(c.amountIn, 4))} ETH` : '', badges.ethswap || '']] : []),
      // from TAC held in Starfish beta: the Starfish wallet opens here and pays the order's box itself
      ...(hid && L.priceTac > 0n ? [['starfish', 'Pay with Starfish TAC', 'From your shielded TAC in Starfish beta, with its fee on top. Nobody can tie the NFT to your balance. It arrives with the next Starfish block.', amt(L.priceTac, false), '']] : []),
      // from shielded TAC on the Tacit chain: the order is made here and the buyer's Tacit wallet sends the TAC to its box
      ...(hid && L.priceTac > 0n ? [['chain', 'Pay with Tacit chain TAC', 'From your shielded TAC on the Tacit chain: your Tacit wallet sends it, and nobody can tie the NFT to your balance. Takes a couple of minutes.', amt(L.priceTac, false), '']] : [])];
  };
  // The two sides a card is paid from: this wallet, in the open, or a shielded balance (tETH, or TAC in Starfish or on the Tacit chain), where its shop takes private orders (privateOpen). The side a person
  // last chose with "Pay privately" is kept in this browser, and is the one a purchase opens on.
  const PRIVATE_WAYS = ['private', 'starfish', 'chain'];
  const sideNow = () => C.side || (C.priv ? 'private' : 'wallet');
  const waysHere = (L, id) => waysOf(L, id).filter(([k]) => PRIVATE_WAYS.includes(k) === (sideNow() === 'private'));
  const wayNow = (x) => { const ways = waysHere(x.listing, x.id); return ways.some(([k]) => k === C.way) ? C.way : ways[0]?.[0]; };
  function setPriv(on) {
    C.priv = !!on; C.side = null;
    try { localStorage.setItem('tacit-shop-private', on ? '1' : '0'); } catch { /* kept for this visit */ }
    render(true);
  }
  // what a private purchase shows and what it does not, as the money goes
  const PATH = `<ol class="path" aria-label="What anyone can see of a private purchase"><li class="hid"><b>${SHIELD_SM}Your shielded balance</b><small>Hidden: nothing points back to it</small></li><li><b>A one-time order</b><small>Public: the price, and which NFT</small></li><li><b>The seller is paid</b><small>In the same transaction as the NFT moves</small></li><li><b>The address you name</b><small>Public: it holds the NFT</small></li></ol>`;
  const STEPS = { private: ['Open your Tacit wallet', 'Post the order', 'Prove and pay', 'The NFT arrives'], starfish: ['Open your Starfish wallet', 'Make the proof', 'Send the TAC', 'The NFT arrives'] };
  const stepsHtml = () => `<ol class="stepper" id="cstep">${(STEPS[C.stepWay] || STEPS.private).map((t, i) => `<li class="${i < C.step ? 'did' : i === C.step ? 'on' : ''}">${t}</li>`).join('')}</ol>`;
  function buyPanel() {
    const x = C.pick && C.list.find((y) => y.id === C.pick);
    if (!x) return '';
    const L = x.listing, side = sideNow(), ways = waysHere(L, x.id), way = wayNow(x), hid = side === 'private';
    const { go, toHint, ph } = panelWords(L, way, C.cmp[x.id]);
    const head = `<h3 tabindex="-1" class="sr">Pay for ${esc(cardName(L.collection, L.tokenId))}</h3>
      <div class="seg wide" role="group" aria-label="Pay from">${[['wallet', 'From your wallet'], ['private', `${SHIELD_SM}Privately`]].map(([k, t]) => `<button type="button" data-side="${k}" aria-pressed="${side === k}" ${C.busy ? 'disabled' : ''}>${t}</button>`).join('')}</div>`;
    // a listing at a shop that takes no private orders yet: said before anything is typed or opened, with the wallet's side one press away
    if (!ways.length) return `<form class="sellform buyform" id="buyform" novalidate>${head}
      <p class="hint" role="status"><b>This one cannot be bought privately yet.</b> It was listed on the shop's newer contract, which private purchases do not reach yet. You can buy it from your wallet; anyone can then see which address paid.</p>
      <div class="payrow quiet"><button class="linkbtn" type="button" id="buycancel">Not now</button></div></form>`;
    return `<form class="sellform buyform" id="buyform" novalidate>
      ${head}
      <div class="payways" role="radiogroup" aria-label="Pay with">${ways.map(([k, t, sub, a, badge]) => `<label class="way"><input type="radio" name="way" value="${k}" ${k === way ? 'checked' : ''}><span class="wico">${k === 'private' ? SHIELD : k === 'starfish' ? STARFISH_MARK : k === 'chain' ? CHAIN_MARK : k === 'tac' ? TAC_MARK : ETH_MARK}</span><span class="wtx"><b>${esc(t)}</b>${badge ? `<em class="best">${esc(badge)}</em>` : ''}<small>${esc(sub)}</small></span>${a ? `<span class="wamt">${a}</span>` : ''}</label>`).join('')}</div>
      ${hid ? PATH : ''}
      <label class="to"><span>${hid ? 'A new address of yours for the NFT' : 'Send it to'} <small id="ctohint">(${esc(toHint)})</small></span><input id="cto" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" data-1p-ignore data-lpignore="true" placeholder="${esc(ph)}" value="${esc(C.to)}"></label>
      <p class="tonote" id="ctonote" aria-live="polite"></p>
      <p class="hint" id="cearn"${earnBack(L, way) ? '' : ' hidden'}>${earnBack(L, way)}</p>
      ${C.busy === x.id && (way === 'private' || way === 'starfish') ? stepsHtml() + (way === 'private' ? receipts.proofButton() : '') : ''}
      <div class="payrow"><button class="btn" type="submit" id="paygo" ${C.busy ? 'disabled' : ''}>${esc(go)}</button>
      <button class="linkbtn" type="button" id="buycancel">Not now</button></div>
      ${C.noteAt === x.id ? NOTE : ''}
    </form>`;
  }
  // what paying this way brings back, to whichever address the card goes to
  function earnBack(L, way) {
    const pts = buyEarns(L, way === 'eth' || way === 'private');
    return pts ? `Earn up to <b>${asTac(pts)} TAC back</b>, at the address the NFT goes to, once it has held the NFT ${HOLD_DAYS} days.` : '';
  }
  // The address is looked at as it is typed, so a typo or an address already tied to this wallet is said before anything is pressed. Worked out here alone: no node is asked about it.
  let toT = null;
  function checkTo() {
    clearTimeout(toT);
    toT = setTimeout(async () => {
      const el = $('#ctonote'), x = C.pick && C.list.find((y) => y.id === C.pick), to = C.to.trim();
      if (!el || !x) return;
      let bad = null, good = '';
      if (to) {
        const connected = [W.account, ...(W.accounts || [])].filter(Boolean);
        bad = sideNow() === 'private' ? recipientProblem(to, { shop: shopFor(x), collection: x.listing.collection, connected, used: priv.used }) : await badRecipientText(to, x.listing);
        if (!bad && !checksumOk(to, await keccak())) bad = 'That address has a typo: its capital letters do not match its checksum.';
        if (!bad) good = sideNow() === 'private' ? 'Not one of the wallets connected here. Use one with no history of yours.' : sameAddress(to, W.account) ? '' : `The NFT goes to ${shortAddr(to)}.`;
      }
      if (C.to.trim() !== to || !el.isConnected) return;
      el.textContent = bad || good; el.classList.toggle('bad', !!bad);
    }, 250);
  }
  // what the panel says for a way to pay: the button, the recipient hint and its placeholder (a private buy is never defaulted to a wallet of this page's)
  function panelWords(L, way, cmp = null) {
    const price = way === 'tac' || way === 'ethswap' || way === 'chain' || way === 'starfish' ? L.priceTac : L.priceEth, priv = PRIVATE_WAYS.includes(way);
    const go = way === 'starfish' ? `Pay ${full(price)} TAC from Starfish` : way === 'chain' ? `Pay ${full(price)} TAC privately` : priv ? `Pay ${full(price)} ETH privately` : way === 'ethswap' && cmp?.saves && L.priceEth > 0n ? `Pay about ${amountText(cmp.amountIn, 4)} ETH` : way === 'ethswap' ? `Pay with ETH for ${full(price)} TAC` : `Pay ${full(price)} ${way === 'tac' ? 'TAC' : 'ETH'}`;
    const toHint = priv ? 'an address you do not use anywhere else, so the NFT cannot be tied back to you' : 'your wallet if left empty; a fresh address keeps the NFT apart from it';
    return { go, toHint, ph: priv ? '0x…' : W.account || '0x…' };
  }
  // ── presses on the tab ──
  const goMine = async () => { if (!W.account && !(await connectHere())) { go({ pane: 'yours' }); return; } go({ pane: 'yours' }); };
  function pickTrait(trait, value) {
    const on = C.traits[trait] || [];
    C.traits = { ...C.traits, [trait]: on.includes(value) ? on.filter((v) => v !== value) : [...on, value] };
    C.facets.add(trait); C.room = STEP; render(true);
  }
  // the tiles' size, kept in this browser: large (a picture a row on a phone), the usual, or small (a wall of pictures). Where there is room for one button only, it steps through them.
  function setSize(z) { if (!['l', 'm', 's'].includes(z) || z === C.size) return; C.size = z; try { localStorage.setItem('tacit-shop-size', z); } catch { /* not kept */ } render(true); renderMine(); }
  const clearFilters = () => { C.q = ''; C.pay = 'any'; C.traits = {}; const q = $('#cq'); if (q) q.value = ''; C.room = STEP; render(true); };
  cardsEl.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    const d = t.dataset;
    if (onOfferClick(t)) return;
    if (t.id === 'cagain') { C.failed = false; render(); readShelf(); }
    else if (d.gomine) goMine();
    else if (d.pane) { if (d.sortTo) C.sort = d.sortTo; go({ pane: d.pane }); }
    else if (d.kind || d.mkKind) go({ kind: d.kind || d.mkKind, pane: d.to || (C.pane === 'yours' && d.mkKind ? 'items' : C.pane) });
    else if (t.id === 'cfbtn') { C.filt = !C.filt; readTraits(); render(true); }
    else if (d.pay) { C.pay = d.pay; C.room = STEP; render(true); }
    else if (d.clear) clearFilters();
    else if (d.trait) pickTrait(d.trait, d.tv);
    else if (d.more) { C.room += moreStep(); render(true); }
    else if (d.scope) { if ((d.scope === 'all') !== C.wantWhole || (d.scope === 'all') !== C.whole) go({ whole: d.scope === 'all' }); }
    else if (d.size) setSize(d.size === C.size && [...t.parentElement.children].filter((b) => b.offsetParent).length === 1 ? { l: 'm', m: 's', s: 'l' }[C.size] : d.size);
    else if (t.id === 'cshow') viewShelf();
    else if (d.any) { const i = d.any.lastIndexOf(':'); openAny(d.any.slice(0, i), d.any.slice(i + 1)); }
    else if (d.feed) { C.feed = d.feed; C.feedRoom = 24; render(true); }
    else if (d.feedmore) { C.feedRoom += 24; render(true); }
    else if (d.bkCur) { C.bookCur = d.bkCur === 'eth' ? 'eth' : 'tac'; render(true); }
    else if (d.bkNear) { C.bookNear = d.bkNear === '1'; render(true); }
    else if (d.view) openView({ id: d.view });
    else if (d.pick) { if (!C.busy) openView({ id: d.pick }, true); }
    else if (d.call) callBack(d.call);
    else if (d.sfdismiss) sfDrop(d.sfdismiss);
    else if (d.sfswitch !== undefined) sfSwitch();
    else if (t.id === 'reqtoggle') { C.req.open = !C.req.open; if (!C.req.open) { C.req.note = ''; C.req.bad = false; } render(true); if (C.req.open && !C.req.addr) { try { C.req.addr = localStorage.getItem(REQ_KEY) || ''; } catch { /* none */ } if (C.req.addr) checkReqAddr(); } render(true); if (C.req.open) setTimeout(() => $('#reqaddr')?.focus?.(), 0); }
    else if (t.id === 'reqreclaim') reclaimCollectionRequest();
  });
  cardsEl.addEventListener('toggle', (e) => { const f = e.target.dataset?.facet; if (f === undefined) return; if (e.target.open) C.facets.add(f); else C.facets.delete(f); }, true);
  let reqTimer = null, findTimer = null;
  // a word is looked for in the traits too, which come with the pictures: typing one reads the pictures not on screen yet, once the typing stops
  const wordy = () => /[a-z]{2}/i.test(C.q);
  cardsEl.addEventListener('input', (e) => {
    if (e.target.id === 'reqaddr') { C.req.addr = e.target.value; clearTimeout(reqTimer); reqTimer = setTimeout(checkReqAddr, 500); }
    else if (e.target.id === 'reqmemo') C.req.memo = e.target.value;
    else if (e.target.id === 'cq') { C.q = e.target.value; C.room = STEP; render(); clearTimeout(findTimer); findTimer = setTimeout(() => { if (wordy()) for (const x of filterCards(C.list, C.kind)) wantArt(x.listing.collection, x.listing.tokenId); }, 450); }
  });
  cardsEl.addEventListener('change', (e) => {
    if (e.target.id === 'csort') { C.sort = e.target.value; C.room = STEP; wantRanks(); render(true); }
    else if (e.target.id === 'cpriv') setPriv(e.target.checked);
  });
  // Enter on a search that found one card, or named one that is not for sale, opens it
  cardsEl.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.id !== 'cq') return;
    const rows = itemRows();
    if (rows.length === 1) { if (rows[0].bare) openAny(rows[0].c, rows[0].t); else openView({ id: rows[0].id }); } else if (!rows.length) part('cview').querySelector('[data-any]')?.click();
  });
  cardsEl.addEventListener('blur', (e) => { if (e.target.id === 'reqaddr') { clearTimeout(reqTimer); if (C.req.addr.trim() !== reqSeen || !(C.req.status || C.req.checking)) checkReqAddr(); } }, true);
  cardsEl.addEventListener('submit', (e) => { if (e.target.id === 'reqform') { e.preventDefault(); submitCollectionRequest(); } });

  // ── a card's page (the modal) ──
  // which card a view is of: a listing by its id, one of this wallet's by its key, or any card by its collection and number
  const cardOfView = (v) => { if (v.c) return { c: v.c, t: BigInt(v.t) }; const y = v.id ? C.list.find((x) => x.id === v.id)?.listing : Array.isArray(C.mine) ? C.mine.find((m) => keyOf(m.collection, m.tokenId) === v.k) : null; return y ? { c: y.collection, t: BigInt(y.tokenId) } : null; };
  // `buying`: open with the buy panel showing (the shelf's Buy button), where the keyboard goes; otherwise the close button has it. `how`: a card opened from the page is a step
  // the Back button undoes ('push'), one reached from another card's page takes its place ('replace'), one the address already names leaves it be ('keep').
  function openView(view, buying = false, how = 'push') {
    const card = cardOfView(view), first = !C.view;
    C.view = { ...view, card }; C.pick = buying && view.id ? view.id : null; C.way = null; C.to = ''; C.side = null; C.step = 0;
    if (C.sell && C.sell !== view.k && !C.busy) C.sell = null;
    if (C.offer?.where === 'modal' && !C.busy) { C.offer = null; if (C.noteAt === 'offer') C.noteAt = null; }
    if (buying) { C.noteAt = null; C.note = ''; }
    if (card && how !== 'keep') { const to = here() + hashOf({ kind: kindOf(card.c, card.t), id: String(card.t) }); if (how === 'push' && first) history.pushState({ card: true }, '', to); else history.replaceState(history.state, '', to); }
    render(true); renderMine();
    if (!first) modal.scrollTop = 0;
    setTimeout(() => (buying ? toBuyForm() : $('#cmclose')?.focus?.({ preventScroll: true })), 0);
    if (buying && view.id) compare(view.id);
    C.histOf = card ? keyOf(card.c, card.t) : null;                                                        // (whose history a slow read is still asked for)
    if (card) { wantArt(card.c, card.t, { first: true }); readLast(card.c, card.t); readHistory(card.c, card.t); readBids(); }      // the card's own last sale and transfers, for its page
  }
  // For a card priced in both: what its TAC price costs in ETH through the zap, against its ETH price (kept a minute). The panel shows the swap path first only when
  // it saves enough, and only if nobody has chosen a way yet; a quote that fails or does not beat the ETH price changes nothing.
  async function compare(id) {
    const x = C.list.find((y) => y.id === id);
    if (!x || !zapOf(x.listing) || !quoteEthToTac || !(x.listing.priceTac > 0n)) return;
    const both = x.listing.priceEth > 0n;
    if (C.cmp[id] && Date.now() - C.cmp[id].at < 60e3) return;
    C.cmp[id] = { at: Date.now(), saves: null, amountIn: 0n };
    try {
      const q = await quoteEthToTac(x.listing.priceTac, W.account || SHOP, Math.floor(Date.now() / 1000) + 20 * 60, [], zapOf(x.listing) || W.account || SHOP);
      const saves = q && both ? swapSaving(x.listing.priceEth, q.amountIn) : null;
      C.cmp[id] = { at: Date.now(), saves, amountIn: q ? q.amountIn : 0n };
      // redrawn only while nothing has been chosen or typed, and the keyboard stays on the panel's heading
      if ((saves || (!both && q)) && C.pick === id && !C.busy && C.way === null && !C.to && C.view?.id === id) { render(true); toBuyForm(); }
    } catch { /* the ETH price stands */ }
  }
  let modalHtml = '';
  modal.addEventListener('animationend', (e) => { if (e.animationName === 'cmin') modal.classList.remove('opening'); });
  const unCard = () => { if (/^#[^/]+\/\d+$/.test(location.hash)) history.replaceState(null, '', here() + hashOf(C)); };      // the address no longer names a card that is not open
  // Drawn again only when what it shows has changed, and never under someone typing in one of its forms (its traits, which come with the picture, still arrive). A card sold or gone
  // from the wallet closes it.
  function renderModal(force = false) {
    if (!force && hold(renderModal)) return;
    if (!C.view || C.tab !== 'cards') { modalHtml = ''; if (modal.open) { setInert(false); modal.close(); } return; }
    const list = Array.isArray(C.mine) ? C.mine : [], mineOf = (c, t) => list.find((y) => sameAddress(y.collection, c) && BigInt(y.tokenId) === t);
    // a card reached by its number is its listing's page once the shelf is read and it is on it, or this wallet's own once its cards are
    if (C.view.c && C.view.card) {
      const { c, t } = C.view.card, on = C.list.find((y) => sameAddress(y.listing.collection, c) && y.listing.tokenId === t);
      if (on && !sameAddress(on.listing.seller, W.account)) C.view = { id: on.id, card: C.view.card }; else if (mineOf(c, t)) C.view = { k: keyOf(c, t), card: C.view.card }; else if (on) C.view = { id: on.id, card: C.view.card };
    }
    if (!force && !C.busy && (typing('#buyform') || typing('#offerform') || typing('#sellform'))) {
      const a = modal.querySelector('.cm-about'), h = C.view.card ? aboutHtml(C.view.card.c, C.view.card.t) : '';
      if (a && a._sig !== h) { a._sig = h; a.innerHTML = h; }
      return;
    }
    const x = C.view.id ? C.list.find((y) => y.id === C.view.id) : null, m = C.view.k ? list.find((y) => keyOf(y.collection, y.tokenId) === C.view.k) : null;
    if (!x && !m && !C.view.c) { C.view = null; C.pick = null; modalHtml = ''; if (modal.open) { setInert(false); modal.close(); } unCard(); return; }
    const html = x ? viewListing(x) : m ? viewMine(m) : viewAny(C.view);
    if (html !== modalHtml) {
      modalHtml = html;
      const f = modal.contains(document.activeElement) ? document.activeElement : null, id = f?.id, top = modal.scrollTop;
      keepArt(modal, () => { modal.innerHTML = inked(html); });
      if (id) document.getElementById(id)?.focus?.({ preventScroll: true });
      modal.scrollTop = top;
      paintNote(); paintPreview(); checkTo();
    }
    if (!modal.open) { modal.classList.add('opening'); modal.show(); setInert(true); modal.scrollTop = 0; }
  }
  const KIND_LABEL = { zombi: 'Project Zombi', zorgified: 'Zorgified Zombi · Project Zombi', zorgz: 'zOrgz', milady: 'Milady Maker', aeon: 'Project AEON', face: 'FACE Contributors', habit: 'Bad Habits' };
  const shortAddr = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
  const addrLink = (a) => `<a href="https://etherscan.io/address/${esc(a)}" target="_blank" rel="noopener noreferrer" title="${esc(a)}">${esc(shortAddr(a))}</a>`;
  // the card's own words and traits, from its tokenURI (read with its art); a skeleton while they are on their way. A trait is a button: the cards for sale that have it too.
  function aboutHtml(collection, id) {
    const meta = art.get(keyOf(collection, id));
    if (meta === 'wait' || meta === undefined || meta?.partial) return '<div class="cm-traits wait" aria-hidden="true"><div class="tr"></div><div class="tr"></div><div class="tr"></div><div class="tr"></div></div>';
    if (!meta) return '';
    const attrs = meta.attributes.filter((a) => (typeof a.value === 'string' || typeof a.value === 'number') && String(a.value).length <= 80);
    const desc = meta.description ? `<p class="cm-desc">${esc(meta.description)}</p>` : '';
    const one = (a) => { const t = String(a.trait_type ?? ''), v = String(a.value), in2 = `<small>${esc((t || 'Trait').slice(0, 40))}</small><b>${esc(v)}</b>`; return t ? `<button class="tr" type="button" data-trait="${esc(t)}" data-tv="${esc(v)}" title="NFTs for sale with this trait">${in2}</button>` : `<div class="tr">${in2}</div>`; };
    return `${attrs.length ? `<h4>Traits</h4><div class="cm-traits">${attrs.map(one).join('')}</div>` : ''}${desc}`;
  }
  // "Share in chat": the card's picture and number under a post (chat/text.js reads "/zombi/884")
  function chatLink(collection, id) {
    const word = [[ZOMBI, 'zombi'], [ZORGZ, 'zorgz'], [MILADY, 'milady'], [AEON, 'aeon'], [FACE, 'face'], [HABIT, 'habit'], [NORMIES, 'normies']].find(([a]) => sameAddress(a, collection))?.[1];
    return word ? `<p class="cm-meta"><a href="/chat/?share=/${word}/${BigInt(id)}">Share in chat</a></p>` : '';
  }
  function headHtml(collection, id, extra = '') {
    const k = rankOf(collection, id), kind = kindOf(collection, id);
    return `<div class="cm-top"><button class="cm-x" type="button" id="cmclose" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>${extra}
      <div class="cm-art"><button class="cm-zoom" type="button" data-zoom="1" aria-label="See it large" title="See it large">${artSlot(collection, id)}<i aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></i></button></div>
      <div class="cm-body">
        <p class="cm-kind">${esc(KIND_LABEL[kind] || collectionOf(collection)?.name || '')}</p>
        <h3 id="cm-title">${esc(cardName(collection, id))}</h3>${chatLink(collection, id)}
        ${k ? `<p class="cm-rank" title="Rarity rank, as OpenSea ranks NFTs (OpenRarity): 1 is the rarest"><b>Rank ${k.r.toLocaleString('en-US')}</b> of ${k.n.toLocaleString('en-US')}<span>top ${esc(topShare(k.r, k.n))}</span></p>` : ''}
        ${transmutedLine(collection, id)}`;
  }
  const topShare = (r, n) => { const p = (100 * r) / n; return p < 1 ? `${(Math.ceil(p * 10) / 10).toFixed(1).replace(/\.0$/, '')}%` : `${Math.ceil(p)}%`; };      // (rounded up: the rarest card of ten thousand is in the top 0.1%, not the top 0%)
  const openSeaUrl = (collection, id) => `https://opensea.io/assets/ethereum/${String(collection).toLowerCase()}/${BigInt(id)}`;
  const linksHtml = (collection, id) => `<p class="cm-links"><a href="${esc(cardUrl(collection, id))}" target="_blank" rel="noopener noreferrer">See it on Etherscan</a><a href="${esc(openSeaUrl(collection, id))}" target="_blank" rel="noopener noreferrer">See it on OpenSea</a><a href="https://etherscan.io/address/${esc(String(collection).toLowerCase())}#code" target="_blank" rel="noopener noreferrer">${esc(collectionOf(collection)?.name || 'Collection')} contract</a></p>`;
  // where a price stands among the cards of its kind on sale now, in its own currency
  function floorPlace(L, id) {
    const eth = !(L.priceTac > 0n), kind = kindOf(L.collection, L.tokenId), p = eth ? L.priceEth : L.priceTac;
    let floor = null;
    for (const y of C.list) { const M = y.listing, q = eth ? M.priceEth : M.priceTac; if (y.id !== id && q > 0n && kindOf(M.collection, M.tokenId) === kind && (floor === null || q < floor)) floor = q; }
    if (floor === null) return '<span class="place">The only one for sale</span>';
    if (p <= floor) return '<span class="place low">The cheapest listed</span>';
    const times = Number((p * 10n) / floor) / 10;            // ten times the floor or more reads better as a multiple than as thousands of percent
    return `<span class="place">${times >= 10 ? `${Math.round(times).toLocaleString('en-US')}x the floor` : `${esc(pctOver(p, floor) || '+0%').replace('+', '')} over the floor`}</span>`;
  }
  // the cards before and after this one, in the order the shelf shows them (`key`: the card's; in the whole of a collection the ones not for sale are steps too)
  function stepHtml(key) {
    if (C.pane !== 'items' || C.busy) return '';
    const rows = itemRows(), i = rows.findIndex((y) => rowKey(y) === key);
    if (i < 0 || rows.length < 2) return '';
    const b = (y, t, path) => `<button class="cm-s" type="button" ${!y ? 'data-step="" disabled' : y.bare ? `data-step-any="${esc(y.id)}"` : `data-step="${esc(y.id)}"`} aria-label="${t}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg></button>`;
    return `<div class="cm-steps">${b(rows[i - 1], 'The NFT before', 'M15 5l-7 7 7 7')}${b(rows[i + 1], 'The next NFT', 'M9 5l7 7-7 7')}</div>`;
  }
  const buyPair = (id, off, L) => { const hid = privateOpen(L), w = `<button class="btn${C.priv && hid ? ' ghost' : ''}" type="button" data-pick="${esc(id)}" data-with="wallet" ${off ? 'disabled' : ''}>Buy</button>`, p = `<button class="btn${C.priv ? '' : ' ghost'}" type="button" data-pick="${esc(id)}" data-with="private" ${off ? 'disabled' : ''}>${SHIELD_SM}Buy privately</button>`; return hid ? `<div class="pair">${C.priv ? p + w : w + p}</div>` : `<div class="pair one">${w}</div><p class="hint">Sold from a wallet only for now: private purchases do not reach this listing yet.</p>`; };
  function viewListing(x) {
    const L = x.listing, mine = sameAddress(L.seller, W.account), off = !!C.busy;
    const prices = `${L.priceTac > 0n ? priceLine(L.priceTac, false) : ''}${L.priceEth > 0n ? priceLine(L.priceEth, true) : ''}`;
    const paying = !mine && C.sf.find((o) => o.record.listingId === x.id && o.record.sent && (o.state === 'waiting' || o.state === 'landed'));
    const warning = priv.paymentWarning(x.id);
    const act = warning ? `<p class="cnote" role="status">${esc(warning)}</p>`
      : paying ? `<p class="hint" role="status">You are paying for this NFT from Starfish: it goes to <code>${esc(paying.record.to)}</code>.</p>`
      : C.chain?.id === x.id ? chainPanel() : C.pick === x.id ? buyPanel()
      : `${mine ? `<button class="btn ghost" type="button" data-call="${esc(x.id)}" ${off ? 'disabled' : ''}>Take it off sale</button>` : buyPair(x.id, off, L) + vaultLess(L)}${C.noteAt === x.id ? NOTE : ''}`;
    return `<div class="cm">${headHtml(L.collection, L.tokenId, stepHtml(keyOf(L.collection, L.tokenId)))}
        <div class="cm-sale"><div class="cm-pr"><div class="cprices">${prices}</div>${floorPlace(L, x.id)}</div>
          <p class="cm-meta">Sold by ${addrLink(L.seller)}${mine ? ' (you)' : ''} · ${esc(untilText(L.expiry))}</p>${lastLine(L.collection, L.tokenId)}
          ${act}${sfLines(sfOf(L.collection, L.tokenId).filter((o) => o !== paying), 'hint')}</div>
        ${offersHtml(L.collection, L.tokenId, mine, x.id)}
        ${historyHtml(L.collection, L.tokenId)}
        ${linksHtml(L.collection, L.tokenId)}
      </div><div class="cm-about">${aboutHtml(L.collection, L.tokenId)}</div></div>`;
  }
  // A card nobody has for sale here: its picture, who holds it, what it sold for, and the way to offer for it. Reached by its number (the search), from the feed, or by its address.
  function viewAny(v) {
    const k = keyOf(v.c, v.t), who = C.own[k], here = isOpen(v.c) && !!SHOP;
    const said = !C.loaded || who === undefined || who === 'wait' ? 'Looking up who holds it…' : who === null ? 'There is no NFT with this number: not minted yet, or burned.' : who === 'failed' ? 'Who holds it could not be read just now.' : inVault(v.c, v.t, who) || `Not for sale here. Held by ${addrLink(who)}.`;
    return `<div class="cm">${headHtml(v.c, v.t, stepHtml(k))}
        <div class="cm-sale"><p class="cm-meta">${said}</p>${lastLine(v.c, v.t)}${sfLines(sfOf(v.c, v.t), 'hint')}</div>
        ${who === null ? '' : offersHtml(v.c, v.t, false, here && who && who !== 'wait' ? k : null)}
        ${who === null ? '' : historyHtml(v.c, v.t)}
        ${linksHtml(v.c, v.t)}
      </div><div class="cm-about">${who === null ? '' : aboutHtml(v.c, v.t)}</div></div>`;
  }
  async function readOwner(c, t) {
    const k = keyOf(c, t);
    if (C.own[k] && C.own[k] !== 'failed') return;
    C.own[k] = 'wait';
    try { C.own[k] = decodeAddress(await call(c, ownerOfData(t))) || null; } catch (e) { C.own[k] = e?.revert ? null : 'failed'; }
    if (C.view) renderModal(true);
  }
  // a card by its collection and number: its listing when it is for sale, one of this wallet's own, or the card alone
  function openAny(c, t, how = 'push') {
    const x = C.list.find((y) => sameAddress(y.listing.collection, c) && y.listing.tokenId === BigInt(t));
    if (x && !sameAddress(x.listing.seller, W.account)) { openView({ id: x.id }, false, how); return; }
    const k = keyOf(c, t);
    if (Array.isArray(C.mine) && C.mine.some((m) => keyOf(m.collection, m.tokenId) === k)) { openView({ k }, false, how); return; }
    if (x) { openView({ id: x.id }, false, how); return; }
    const col = collectionOf(c); if (!col) return;
    openView({ c: col.address, t: String(BigInt(t)) }, false, how); readOwner(col.address, BigInt(t));
  }
  function viewMine(m) {
    const k = keyOf(m.collection, m.tokenId), l = myListing(m), shut = !isOpen(m.collection), off = !!C.busy || !SHOP || shut;
    const cur = W.account ? pfpChoice(W.account) : null, isPic = !!cur && sameAddress(cur.c, m.collection) && String(cur.id) === String(m.tokenId);
    const status = shut ? '<p class="cm-meta">Selling this collection here opens soon.</p>' : l ? `<div class="cm-pr"><div class="cprices">${l.listing.priceTac > 0n ? priceLine(l.listing.priceTac, false) : ''}${l.listing.priceEth > 0n ? priceLine(l.listing.priceEth, true) : ''}</div>${floorPlace(l.listing, l.id)}</div><p class="cm-meta">On sale · ${esc(untilText(l.listing.expiry))}</p>` : '<p class="cm-meta">In your wallet, not on sale.</p>';
    const pic = ['vanity', 'wns', 'gns'].includes(kindOf(m.collection, m.tokenId)) ? '' : `<button class="linkbtn" type="button" data-usepfp="${esc(k)}" ${isPic || C.busy ? 'disabled' : ''}>${isPic ? 'Your picture ✓' : 'Use as my picture'}</button><p class="cnote" id="pfpnote" role="status"></p>`;
    const act = C.sell === k ? sellForm() : `<div class="${l ? 'pair' : ''}"><button class="btn" type="button" data-sell="${esc(k)}" ${off ? 'disabled' : ''}>${shut ? 'Opens soon' : l ? 'Change price' : 'Sell it'}</button>${l ? `<button class="btn ghost" type="button" data-call="${esc(l.id)}" ${off ? 'disabled' : ''}>Take it off sale</button>` : ''}</div>${C.noteAt === 'sell' || (l && C.noteAt === l.id) ? NOTE : ''}${pic}`;
    return `<div class="cm">${headHtml(m.collection, m.tokenId, stepHtml(k))}
        <div class="cm-sale">${status}${lastLine(m.collection, m.tokenId)}${act}${C.sell === k ? '' : vaultAct(m.collection, m.tokenId)}</div>
        ${offersHtml(m.collection, m.tokenId, true)}
        ${historyHtml(m.collection, m.tokenId)}
        ${linksHtml(m.collection, m.tokenId)}
      </div><div class="cm-about">${aboutHtml(m.collection, m.tokenId)}</div></div>`;
  }
  // Esc, the close button or a press outside: the modal goes, and the keyboard goes back to the card it was opened from. A purchase already sent carries on, and
  // what it says is said under its card on the shelf.
  // Use this card as the wallet's picture (pfp.js): a free signature the first time, none after
  async function usePicture(k) {
    const m = C.mine?.find?.((y) => keyOf(y.collection, y.tokenId) === k);
    if (!m) return;
    if (!W.account) { await connectHere(); return; }
    const note = (text, bad = false) => { const e = modal.querySelector('#pfpnote'); if (e) { e.textContent = text; e.classList.toggle('bad', bad); } };
    note('Confirm in your wallet if it asks: a free signature, no transaction.');
    try {
      const { useCard } = await import('/pfp-ui.js?cb=3525403e');
      const r = await useCard({ account: W.account, collection: m.collection, tokenId: m.tokenId, wallet: conn.wallet });
      if (r?.ok) { renderModal(true); note('Done: this is your picture across tacit.finance.'); }
      else note(r?.error ? r.error[0].toUpperCase() + r.error.slice(1) + '.' : 'It did not go through.', true);
    } catch (e) { note(e?.code === 4001 || /reject|denied|cancel/i.test(e?.message || '') ? 'Not changed: the signature was not given.' : (e?.message || 'It did not go through.'), true); }
  }
  onPfp(() => { if (C.view?.k) renderModal(true); });
  // closed at once (the page made live again before anything is focused on it), then the shop drawn without it. A card opened from the page is left the way Back leaves it.
  function closeModal(focusBack = true) {
    const v = C.view, pushed = !!history.state?.card; C.view = null; C.pick = null; C.side = null; modalHtml = '';
    if (!C.busy) { C.sell = null; if (C.offer?.where === 'modal') { C.offer = null; if (C.noteAt === 'offer') C.noteAt = null; } }
    setInert(false); if (modal.open) modal.close();
    if (pushed && focusBack) history.back(); else unCard();
    render(true); renderMine();
    if (focusBack && v) (v.id ? cardsEl.querySelector(`.artlink[data-view="${v.id}"]`) : v.k ? mineEl.querySelector(`.artlink[data-view-k="${v.k}"]`) : null)?.focus?.({ preventScroll: true });
  }
  modal.addEventListener('close', () => { setInert(false); if (C.view) closeModal(); });
  modal.addEventListener('click', (e) => {
    if (e.target === modal) { closeModal(); return; }
    const t = e.target.closest('button'); if (!t) return;
    const d = t.dataset;
    if (onOfferClick(t) || onSellClick(t)) return;
    if (t.id === 'cmclose') closeModal();
    else if (d.step) openView({ id: d.step }, false, 'replace');
    else if (d.stepAny) { const i = d.stepAny.lastIndexOf(':'); openAny(d.stepAny.slice(0, i), d.stepAny.slice(i + 1), 'replace'); }
    else if (d.zoom) viewHere();
    else if (d.trait) { const c = C.view?.card, k = c && kindOf(c.c, c.t); if (!k || C.busy) return; closeModal(false); C.traits = {}; C.q = ''; C.pay = 'any'; C.filt = true; C.kind = k; C.traits = { [d.trait]: [d.tv] }; C.facets.add(d.trait); C.room = STEP; go({ pane: 'items' }); }
    else if (d.side) { if (C.busy) return; C.side = d.side; C.way = null; C.to = ''; C.noteAt = null; C.note = ''; renderModal(true); $(`#buyform [data-side="${d.side}"]`)?.focus?.({ preventScroll: true }); }
    else if (d.pick) {
      if (!C.busy) { C.pick = d.pick; C.side = d.with || null; C.way = null; C.to = ''; C.noteAt = null; C.note = ''; render(true); setTimeout(() => { $('#buyform')?.scrollIntoView?.({ block: 'nearest' }); toBuyForm(); }, 0); compare(d.pick); }
    }
    else if (t.id === 'buycancel') { if (!C.busy) { C.pick = null; C.side = null; C.noteAt = null; render(true); modal.querySelector('[data-pick]')?.focus?.(); } }
    else if (d.call) callBack(d.call);
    else if (d.usepfp) usePicture(d.usepfp);
    else if (d.proofReceipt !== undefined) receipts.saveProof();
    else if (d.savereceipt !== undefined) receipts.save(C.chain?.box);
    else if (d.copybox !== undefined) navigator.clipboard?.writeText(C.chain?.box || '').then(() => { t.textContent = 'Copied'; }, () => { t.textContent = 'Could not copy'; });
    else if (d.chainclose !== undefined) { C.chain = null; render(true); }
    else if (d.sfswitch !== undefined) sfSwitch();
    else if (d.sfdismiss) sfDrop(d.sfdismiss);
  });
  modal.addEventListener('input', (e) => { if (e.target.id === 'cto') { C.to = e.target.value.trim(); checkTo(); } else onSellInput(e); });
  for (const el of [modal, cardsEl]) {
    el.addEventListener('input', onOfferInput); el.addEventListener('change', onOfferChange);
    el.addEventListener('submit', (e) => { if (e.target.id === 'offerform') { e.preventDefault(); e.stopImmediatePropagation(); makeOffer(); } }, true);
  }
  // A new way to pay starts with an empty address (one typed for a public buy, tied on chain to this wallet, is never carried into a private one). The panel is
  // changed where it stands, so the keyboard stays on the choice.
  modal.addEventListener('change', (e) => {
    if (e.target.name !== 'way') { onSellChange(e); return; }
    C.way = e.target.value; C.to = '';
    const x = C.list.find((y) => y.id === C.pick);
    if (!x) return;
    const w = panelWords(x.listing, C.way, C.cmp[x.id]), to = $('#cto'), back = $('#cearn');
    $('#paygo').textContent = w.go; $('#ctohint').textContent = `(${w.toHint})`;
    if (back) { back.innerHTML = earnBack(x.listing, C.way); back.hidden = !back.innerHTML; }
    if (to) { to.value = ''; to.placeholder = w.ph; }
    checkTo();
  });
  modal.addEventListener('submit', (e) => {
    e.preventDefault();
    if (e.target.id === 'sellform') { list(); return; }
    const x = C.pick && C.list.find((y) => y.id === C.pick);
    if (!x || priv.paymentWarning(x.id)) return;
    const way = wayNow(x);
    if (way === 'private') buyPrivately(x.id); else if (way === 'starfish') buyFromStarfish(x.id); else if (way === 'chain') buyOnChain(x.id); else if (way === 'ethswap') buyWithEthSwap(x.id); else if (way === 'eth' || way === 'tac') buy(x.id, way === 'eth');
  });

  // ── a private buy: from shielded tETH, through an order's box (shop/cards-private.js) ──
  const priv = makePrivateBuy({ conn, rpc, esc });
  // Only an explicit download leaves a local copy. File selection alone never queries a provider.
  function receiptPanel(root) {
    const file = root.querySelector('input'), check = root.querySelector('[data-check]');
    const preview = root.querySelector('[data-preview]'), result = root.querySelector('[data-result]');
    const downloads = root.querySelector('[data-downloads]');
    let current = null, generation = 0, selection = 0, proofBox = null;
    const saves = new Map(), home = document.createComment('receipts');
    root.before(home);
    // it stands with this wallet's own NFTs, and wherever a purchase is set to be paid privately; while there is a receipt to save, at the top of every view
    function settle() {
      const live = saves.size > 0, top = live && document.querySelector('#cards > .crail');
      root.querySelector('[data-save]').hidden = !live;
      root.querySelector('[data-clear]').hidden = !live && !current;
      root.hidden = !live && !root.open && C.pane !== 'yours' && !C.priv;
      const there = live && top ? top.previousElementSibling === root : home.nextSibling === root;
      if (!there) { if (live && top) top.before(root); else home.after(root); }
    }
    function clear() {
      if (C.noteAt && priv.paymentWarning(C.noteAt)) { C.noteAt = null; C.note = ''; }
      priv.forgetPaymentDetails();
      generation++; selection++; current = null; saves.clear();
      proofBox = null;
      file.value = ''; check.disabled = true; preview.textContent = result.textContent = '';
      downloads.replaceChildren(); root.open = false; settle();
    }
    root.querySelector('[data-clear]').onclick = () => { clear(); render(true); renderModal(true); };
    file.value = '';
    file.onchange = async () => {
      const ticket = ++selection, f = file.files[0];
      current = null; check.disabled = true; preview.textContent = result.textContent = '';
      if (!f) return;
      try {
        if (f.size > 1024) throw Error('size');
        const r = openShopReceipt(await f.text(), await keccak());
        if (ticket !== selection) return;
        current = r;
        preview.textContent = `Shop v${r.board.version} · ${amountText(r.order.pay, 18)} ${r.order.eth ? 'ETH' : 'TAC'} · recipient ${r.order.recipient}. Only check your own receipts.`;
        check.disabled = false; settle();
      } catch { if (ticket === selection) result.textContent = 'Invalid or unsupported shop receipt.'; }
    };
    check.onclick = async () => {
      if (!current || check.disabled) return;
      const ticket = ++selection;
      let fullRefund = false;
      check.disabled = true; result.textContent = 'Checking…';
      try {
        const { walletRpcFetch } = await import('/private-route.js?cb=c627dc22');
        if (ticket !== selection) return;
        const sealed = walletRpcFetch(1, { sensitive: () => true, fetchImpl: () => Promise.reject(Error('private route unavailable')) });
        const status = await checkShopReceipt(current, async (method, params) => {
          if (ticket !== selection) throw Error('stale');
          const response = await sealed('https://ethereum-rpc.publicnode.com', { method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
          const j = await response.json();
          if (!response.ok || j.error || j.id !== 1 || j.jsonrpc !== '2.0') throw Error('read');
          return j.result;
        }, () => { fullRefund = true; });
        if (ticket !== selection) return;
        result.textContent = status;
        const release = fullRefund && priv.acknowledgeRefund(current);
        if (release) {
          const button = document.createElement('button');
          button.type = 'button'; button.className = 'linkbtn';
          button.textContent = 'I verified the full refund in my wallet. Clear the payment block';
          button.onclick = () => {
            if (ticket !== selection || C.busy || !release()) return;
            if (C.done?.box === current.box) C.done = null;
            if (C.noteAt === current.order.listing) { C.noteAt = null; C.note = ''; C.pick = null; }
            result.textContent = status + ' Payment block cleared. No payment was sent.';
            render(true); renderModal(true);
          };
          result.append(' ', button);
        }
      } catch {
        if (ticket === selection) result.textContent = 'Status unknown. Check again later. Do not resend payment.';
      } finally { if (ticket === selection) check.disabled = false; }
    };
    function addDownload(shop, order, box, session) {
      const text = shopReceipt(shop, order, box);
      const save = document.createElement('button');
      save.type = 'button'; save.className = 'linkbtn';
      save.textContent = `Save receipt · ${amountText(order.pay, 18)} ${order.eth ? 'ETH' : 'TAC'} · ${box.slice(-6)}`;
      save.onclick = () => {
        if (session !== generation) return;
        const a = document.createElement('a');
        a.download = `shop-${box.slice(-6)}.json`;
        a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      };
      saves.set(box, save); downloads.prepend(save); settle(); root.open = true;
    }
    function capture() {
      const session = generation;
      return (shop, order, box) => {
        if (session !== generation) return;
        // A retry can reuse a box. Only the panel download is deduplicated.
        if (!saves.has(box)) addDownload(shop, order, box, session);
        if (order.eth) {
          proofBox = box;
          renderModal(true);
        }
      };
    }
    const save = box => saves.get(box)?.click();
    return {
      capture, clear, save, place: settle, has: box => saves.has(box),
      proofButton: () => saves.has(proofBox)
        ? '<button type="button" class="linkbtn" data-proof-receipt>Save private receipt (contains recipient and order details)</button>' : '',
      saveProof: () => save(proofBox),
      endProof: () => { proofBox = null; },
    };
  }
  const receipts = receiptPanel(cardsEl.querySelector('#shop-recovery'));
  function purchaseBanner() {
    const d = C.done, waiting = sfLines();
    const banner = (content) => `<div class="bought" id="bought" tabindex="-1" role="status">${content}${waiting}</div>`;
    if (!d) return waiting ? banner('') : '';
    const name = esc(d.name), to = `<code>${esc(d.to)}</code>`;
    let message;
    if (d.late) message = `<b>Delivery unconfirmed for ${name}.</b> We couldn't verify delivery to ${to} before tracking ended. Check the recipient’s NFTs and your tETH payment before trying again.`;
    else if (d.pending) message = `<b>Paid for ${name}</b> from your private tETH. Waiting to confirm delivery to ${to}. Keep this page open to follow the order.`;
    else message = `<b>Yours: ${name}</b>${d.private ? `, paid from your private ${d.via || 'tETH'}` : ''}. It went to ${to}.${txLink(d.hash)}`;
    const back = d.pts ? ` <b>+${asTac(d.pts)} TAC</b> back to that address once it has held the NFT ${HOLD_DAYS} days.` : '';
    return banner(`<p>${message}${back}</p>`);
  }
  async function buyPrivately(id) {
    const x = C.list.find((y) => y.id === id);
    if (!x || C.busy || priv.paymentWarning(id)) return;
    const session = C.orderSession;
    const current = () => session === C.orderSession;
    const report = (...args) => { if (current()) say(...args); };
    pressed(id);
    const to = C.to.trim();
    if (isAddress(to) && !checksumOk(to, await keccak())) { report('That address has a typo: its capital letters do not match its checksum. Paste it again.', true); return; }
    if (!current() || C.busy || priv.paymentWarning(id)) return;
    C.busy = id; C.done = null; C.stepWay = 'private'; render(); renderMine();
    try {
      // the last look at the listing goes through the private route with the rest of the buy (not from this IP to a node, just before the order)
      const r = await priv.buy({ x, onOrder: receipts.capture(), shop: shopFor(x), to, say: report, current, check: (read) => stillGood([x], read).then(([g]) => current() && !!g) });
      if (!current()) return;
      // paid: the tab is free again while the relay hands the card over, and the banner says when it has
      const done = C.done = { name: cardName(x.listing.collection, x.listing.tokenId), to: r.recipient, box: r.box, hash: null, private: true, pending: true, pts: buyEarns(x.listing, true, r.recipient) };
      cheer(done.pts, '#bought');
      C.pick = null; C.noteAt = null; C.to = ''; say('');
      C.list = C.list.filter((y) => y.id !== id);
      r.arrived.then((ok) => { if (C.done === done) { done.pending = false; if (!ok) C.done = { ...done, late: true }; render(true); } });
      setTimeout(() => $('#bought')?.scrollIntoView?.({ block: 'nearest' }), 0);
    } catch (e) {
      report(e?.html ? e.message : esc(e?.message || 'It did not go through.'), !e?.quiet);
    } finally { receipts.endProof(); C.busy = null; render(true); renderMine(); readShelf(); }
  }

  // ── from TAC held in Starfish: the Starfish wallet pays the order's box (shop/cards-private.js), and the page watches until the card is at the address ──
  async function buyFromStarfish(id) {
    const x = C.list.find((y) => y.id === id);
    if (!x || C.busy || priv.paymentWarning(id)) return;
    const session = C.orderSession;
    pressed(id);
    const to = C.to.trim();
    if (isAddress(to) && !checksumOk(to, await keccak())) { say('That address has a typo: its capital letters do not match its checksum. Paste it again.', true); return; }
    if (C.busy || priv.paymentWarning(id)) return;
    C.busy = id; C.done = null; C.stepWay = 'starfish'; C.step = 0; render(true); renderMine();
    try {
      const r = await priv.buyStarfish({ x, shop: shopFor(x), to, tac: TAC, name: cardName(x.listing.collection, x.listing.tokenId), say, check: (read) => stillGood([x], read).then(([g]) => !!g) });
      C.pick = null; C.noteAt = null; C.to = ''; say('');
      sfWatch(r.record);
      r.refused.then((no) => { if (!no) return; sfDrop(r.record.box); C.noteAt = id; C.note = 'The Starfish node refused the payment, so nothing was taken. You can buy the NFT again.'; C.bad = true; render(true); });
      setTimeout(() => $('#bought')?.scrollIntoView?.({ block: 'nearest' }), 0);
    } catch (e) {
      if (e?.record) { C.pick = null; C.to = ''; sfWatch(e.record); }
      // The Starfish wallet can continue after the page account changes.
      C.noteAt = id;
      if (session !== C.orderSession && e?.shortBalance) {
        say('Not enough Starfish TAC in the previous wallet. <button class="linkbtn" type="button" data-sfswitch>Use another account</button>.', true);
        return;
      }
      say(e?.html ? e.message : esc(e?.message || 'It did not go through.'), !e?.quiet);
    } finally { C.busy = null; render(true); renderMine(); readShelf(); }
  }
  // an order paid from Starfish takes a block: it is watched here, and again on a later visit, until it is seen to its end
  function sfWatch(record) {
    if (C.sf.some((o) => o.record.box === record.box)) return;
    const o = { record, state: 'waiting' };
    C.sf = [...C.sf, o];
    priv.watchStarfish(record, (state) => {
      o.state = state;
      if (state === 'arrived') {
        const l = record.entry?.listing, pts = l ? buyEarns({ ...l, tokenId: BigInt(l.tokenId), priceTac: BigInt(l.priceTac) }, false, record.to) : 0;   // from the order itself: the shelf may have dropped the card by now
        C.done = { name: record.name, to: record.to, hash: null, private: true, via: 'Starfish TAC', pts }; cheer(pts, '#bought');
        C.list = C.list.filter((y) => y.id !== record.listingId);
        sfDrop(record.box); renderMine();
      } else if (state === 'closed') sfDrop(record.box);
      else { render(); if (state === 'gone' || state === 'returning') readShelf(); }   // the card is off the shelf, or cannot leave it
    }, () => !C.sf.includes(o));
  }
  function sfDrop(box) { C.sf = C.sf.filter((o) => o.record.box !== box); priv.forgetStarfish(box); render(true); }
  const switchHint = 'Switch your wallet to the account your Starfish TAC is under, then press Pay again.';
  const sfSwitch = () => {
    const id = C.noteAt;
    return priv.anotherStarfish().then(() => {
      if (C.noteAt && C.noteAt !== id) return;
      C.noteAt = id;
      say(switchHint);
    }, () => {});
  };
  const SF_SAY = {
    waiting: (n, a, r) => (r.unsure || !r.sent ? `<b>Looking for your payment for ${n}.</b> Check your activity on <a href="/starfish/?asset=tac">Starfish</a>: if the payment is there, the NFT goes to ${a} once it lands.`
      : `<b>Paying for ${n}</b> from your private Starfish TAC. It goes to ${a} after the next Starfish block, usually within a few minutes. You can leave this page.`),
    landed: (n, a) => `<b>Paid for ${n}</b> from your private Starfish TAC. The relay is handing it over to ${a}; you can leave this page.`,
    gone: (n, a) => `<b>${n} is no longer for sale.</b> Your TAC is paid back to ${a} after your payment lands.`,
    returning: (n, a) => `<b>${n} could not be handed over.</b> Your TAC is paid back to ${a}, within a day at the latest.`,
    returned: (n, a) => `<b>${n} was not handed over.</b> Your TAC was paid back to ${a}.`,
    expired: (n) => `<b>The order for ${n} ran out</b> before a payment landed. Check your activity on <a href="/starfish/?asset=tac">Starfish</a>.`,
  };
  // (the card view takes the lines of its own card: the banner behind it is out of reach while the view is open)
  const sfOf = (collection, tokenId) => C.sf.filter((o) => sameAddress(o.record.entry.listing.collection, collection) && BigInt(o.record.entry.listing.tokenId) === BigInt(tokenId));
  const sfLines = (list = C.sf, cls = '') => list.map((o) => `<p${cls && ` class="${cls}"`}>${SF_SAY[o.state]?.(esc(o.record.name), `<code>${esc(o.record.to)}</code>`, o.record) || ''}${o.state === 'returned' || o.state === 'expired' ? ` <button class="linkbtn" type="button" data-sfdismiss="${esc(o.record.box)}">Dismiss</button>` : ''}</p>`).join('');

  // ── a private buy from the Tacit chain: the order is made here, the buyer pays it from their Tacit wallet on the page the link opens, and this page watches ──
  async function buyOnChain(id) {
    const x = C.list.find((y) => y.id === id);
    if (!x || C.busy || priv.paymentWarning(id)) return;
    const session = C.orderSession;
    const current = () => session === C.orderSession;
    const report = (...args) => { if (current()) say(...args); };
    pressed(id);
    const to = C.to.trim();
    if (isAddress(to) && !checksumOk(to, await keccak())) { report('That address has a typo: its capital letters do not match its checksum. Paste it again.', true); return; }
    if (!current() || C.busy || priv.paymentWarning(id)) return;
    C.busy = id; C.done = null; render(true); renderMine();
    try {
      const r = await priv.prepareChain({ x, onOrder: receipts.capture(), shop: shopFor(x), to, tac: TAC, say: report, check: (read) => stillGood([x], read).then(([g]) => current() && !!g) });
      if (!current()) return;
      const chain = C.chain = { id, pts: buyEarns(x.listing, false, r.recipient), name: cardName(x.listing.collection, x.listing.tokenId), to: r.recipient, box: r.box, link: r.link, price: x.listing.priceTac, coll: x.listing.collection, tokenId: x.listing.tokenId, state: 'waiting', stop: false };
      C.pick = null; C.noteAt = null; C.to = ''; say('');
      r.watch((state) => {
        if (C.chain !== chain) return;
        if (state === 'arrived') return chainArrived(chain);
        // A later empty box cannot tell us whether the payment was spent or refunded.
        if (state === 'landed') chain.sawPayment = true;
        chain.state = chain.sawPayment ? 'landed' : state;
        render(true);
      }, () => C.chain !== chain)
        .then((end) => { if (C.chain === chain && end === 'expired') { chain.state = 'expired'; render(true); } });
    } catch (e) {
      report(e?.html ? e.message : esc(e?.message || 'It did not go through.'), !e?.quiet);
    } finally { C.busy = null; render(true); renderMine(); }
  }
  // the card is at the address the buyer named: the order is done, and the shelf says so
  function chainArrived(chain) {
    if (C.chain !== chain) return;
    const { pts = 0 } = chain;
    C.chain = null; C.done = { name: chain.name, to: chain.to, hash: null, private: true, via: 'Tacit chain TAC', pts }; cheer(pts, '#bought');
    C.list = C.list.filter((y) => y.id !== chain.id);
    render(true); renderMine();
    setTimeout(() => $('#bought')?.scrollIntoView?.({ block: 'nearest' }), 0);
  }
  // a card that leaves the shelf while an order for it waits was sold, perhaps to this order: ask the card's own contract who holds it
  async function chainCheck() {
    const chain = C.chain;
    if (!chain || C.list.some((y) => y.id === chain.id)) return;
    const owner = decodeAddress(await call(chain.coll, ownerOfData(chain.tokenId)).catch(() => null));
    if (sameAddress(owner, chain.to)) chainArrived(chain);
  }
  function chainPanel() {
    const c = C.chain;
    const close = '<button class="linkbtn" type="button" data-chainclose>Stop tracking</button>';
    const hint = '<p class="hint">Stopping tracking only closes this panel. It does not cancel the order or reverse a payment.</p>';
    if (c.state !== 'waiting') {
      const expired = c.state === 'expired';
      const payment = c.sawPayment ? 'Your payment landed on Ethereum.' : 'We could not confirm payment.';
      return `<div class="sellform buyform chainpay" id="chainpay"><h3 tabindex="-1">${esc(c.name)} · ${esc(full(c.price))} TAC</h3>
        <p>Recipient <code>${esc(c.to)}</code></p>
        <p class="cnote chainstate" role="status">${payment} ${expired
          ? 'The order expired. Neither delivery nor a refund has been confirmed. Check the recipient’s NFTs and your payment history.'
          : 'Waiting to confirm delivery.'} Do not send more TAC to this order.</p>
        ${expired ? '<button class="linkbtn" type="button" data-chainclose>Close</button>' : hint + close}
      </div>`;
    }
    return `<div class="sellform buyform chainpay" id="chainpay"><h3 tabindex="-1">Pay ${esc(full(c.price))} TAC from your Tacit wallet</h3>
      <ol class="steps"><li class="done"><b>Order made.</b> ${esc(c.name)} is for <code>${esc(c.to)}</code>.</li>
        <li><b>Send exactly ${esc(full(c.price))} TAC</b> from your Tacit chain balance to <code class="boxaddr">${esc(c.box)}</code> <button class="linkbtn" type="button" data-copybox>Copy</button></li></ol>
      ${receipts.has(c.box)
        ? '<p class="hint"><button class="linkbtn" type="button" data-savereceipt>Save order receipt</button> before paying. Keep it private. It links this order to the recipient.</p>'
        : '<p class="hint">This page no longer has a receipt for this order. Open your saved file under Your NFTs to check its status.</p>'}
      <a class="btn" href="${esc(c.link)}" target="_blank" rel="noopener noreferrer">${TAC_MARK}Open my Tacit wallet</a>
      <p class="hint">It opens tacit.finance's Send with the address and amount filled in: sign in with the wallet that holds your shielded TAC, check they match, and press Send. Fees come on top, from your balance. If your TAC is spread over many small notes, your Tacit wallet combines them first, about a minute each. Keep this page open to follow the order.</p>
      <p class="cnote chainstate" role="status">Waiting for your payment. If you already sent TAC, wait for confirmation. Do not send it again.</p>
      ${hint}${close}
    </div>`;
  }

  // ── buying ──
  async function buy(id, eth) {
    const x = C.list.find((y) => y.id === id);
    if (!x || C.busy) return;
    pressed(id);
    if (!W.account) { await connectHere(); return; }
    const to = (C.to || W.account).trim(), L = x.listing, price = eth ? L.priceEth : L.priceTac, pts = buyEarns(L, eth, to);
    { const why = await badRecipientText(to, L); if (why) { say(why, true); return; } }
    C.busy = id; C.done = null; render(); renderMine(); say('Checking it is still for sale.');
    let hash = null;
    try {
      const [good] = await stillGood([x]);
      if (!good) { say('That one is gone: sold, called back, or no longer in the seller\'s wallet. The shelf is updated.', true); C.list = C.list.filter((y) => y.id !== id); return; }
      const who = W.account, shop = shopFor(x);
      let data, value = 0n;
      if (eth) {
        const bal = BigInt(await rpc('eth_getBalance', [who, 'latest']));
        if (bal <= price) { say(`You hold ${esc(full(bal))} ETH. This one costs ${esc(full(price))} ETH, and the network fee comes on top.`, true); return; }
        data = buyData(L, x.sig, to); value = price;
      } else {
        const bal = decodeWord(await call(TAC, balanceOfData(who)));
        if (bal === null || bal < price) { say(`You hold ${bal === null ? 'no readable' : esc(full(bal))} TAC. This one costs ${esc(full(price))} TAC. <a href="/?from=ETH&amp;to=TAC">Buy TAC</a>`, true); return; }
        if ((decodeWord(await call(TAC, allowanceData(who, shop))) ?? 0n) >= price) data = buyWithTacData(L, x.sig, to);
        else {
          const nonce = decodeWord(await call(TAC, noncesData(who))), deadline = Math.floor(Date.now() / 1000) + 20 * 60;
          if (nonce === null) throw new Error('TAC did not answer. Try again in a moment.');
          say('Sign the TAC permit in your wallet. It lets the shop take this price and nothing more.');
          try { data = buyWithTacData(L, x.sig, to, { deadline, ...await conn.wallet.signPermit({ token: TAC, name: TAC_NAME, spender: shop, value: price, deadline, nonce, owner: who }) }); }
          catch (e) {
            if (e?.userStopped || e?.code === 4001 || /account changed/i.test(e?.message || '')) throw e;
            say('Your wallet cannot sign a permit. Approve this price for the shop in your wallet.');
            const r = await conn.wallet.receipt(await conn.wallet.sendTx({ to: TAC, data: approveData(shop, price), from: who }));
            if (r.status !== '0x1') throw new Error('The approval did not go through.');
            data = buyWithTacData(L, x.sig, to);
          }
        }
      }
      say('Checking the purchase before it is sent.');
      try { await rpc('eth_call', [{ from: who, to: shop, data, ...(value ? { value: hex(value) } : {}) }, 'latest']); }
      catch (e) {
        if (!e?.revert) throw new Error('Could not reach the network to check this. Nothing was sent.');
        say(`${esc(cardRefusal(e.data) || 'The shop would refuse this.')} Nothing was sent.`, true); readShelf(); return;
      }
      say('Confirm the purchase in your wallet.');
      hash = await conn.wallet.sendTx({ to: shop, data, value, from: who });
      say('Sent. Waiting for it to be confirmed.');
      const r = await conn.wallet.receipt(hash);
      if (r.status !== '0x1') { say(`It did not go through, and nothing was taken.${txLink(hash)}`, true); return; }
      C.done = { name: cardName(L.collection, L.tokenId), to, hash, pts }; C.pick = null; C.noteAt = null; C.to = ''; say(''); cheer(pts, '#bought');
      C.list = C.list.filter((y) => y.id !== id);
      if (sameAddress(to, who) && Array.isArray(C.mine)) C.mine = [{ collection: L.collection, tokenId: L.tokenId }, ...C.mine];
      setTimeout(() => $('#bought')?.scrollIntoView?.({ block: 'nearest' }), 0);
    } catch (e) {
      if (hash && !e?.replaced) say(`Sent, not confirmed yet.${txLink(hash)} Check it there before buying again.`, true);
      else say(esc(e?.message || 'It did not go through.'), true);
    } finally { C.busy = null; render(); renderMine(); readShelf(); }
  }

  // ── ETH for a TAC price. With CardZap deployed: one transaction, the swap and the buy together (anything left comes back). Until then: zRouter swaps the ETH into
  // the buyer's own wallet and buyWithTac spends it with a permit signed first; a wallet that sends calls together does both as one, any other sends the swap, then
  // the buy (if the card is sold in between, the TAC stays in the wallet and the page says so). ──
  async function buyWithEthSwap(id) {
    const x = C.list.find((y) => y.id === id);
    if (!x || C.busy || !quoteEthToTac) return;
    pressed(id);
    if (!W.account) { await connectHere(); return; }
    const L = x.listing, price = L.priceTac, who = W.account, to = (C.to || who).trim(), pts = buyEarns(L, false, to);
    { const why = await badRecipientText(to, L); if (why) { say(why, true); return; } }
    C.busy = id; C.done = null; render(true); renderMine(); say('Checking it is still for sale.');
    let hash = null, swapped = false;
    try {
      const [good] = await stillGood([x]);
      if (!good) { say('That one is gone: sold, taken off sale, or no longer in the seller\'s wallet. The shelf is updated.', true); C.list = C.list.filter((y) => y.id !== id); return; }
      // Each shop has its own zap, holding that shop's address and listing shape for good; `zapOf` picks the listing's. Without one (a shop whose zap is not deployed)
      // the page takes two steps instead: swap the ETH into the buyer's own wallet, then buy with the TAC -- one confirmation from a wallet that sends calls together.
      const deadline = Math.floor(Date.now() / 1000) + 20 * 60, shop = shopFor(x), zap = zapOf(L);
      // the swap first, as a read (with the zap: the whole purchase as a read): the pool the front page's swap would choose, the other if that one refuses
      let q = null, zapData = null;
      const tried = [];
      while (tried.length < 2) {
        say(tried.length ? 'Trying the other pool.' : 'Getting a price for the ETH.');
        q = await quoteEthToTac(price, who, deadline, tried, zap || who);
        if (!q) break;
        const eth = BigInt(await rpc('eth_getBalance', [who, 'latest']));
        if (eth <= q.amountIn) { say(`This takes about ${esc(amountText(q.amountIn, 6))} ETH and the network fee, and the wallet holds ${esc(amountText(eth, 6))} ETH.`, true); return; }
        const probe = zap ? { from: who, to: zap, data: (zapData = zapBuyData(q.tx.data, L, x.sig, to)), value: hex(q.amountIn) } : { from: who, to: q.tx.to, data: q.tx.data, value: hex(q.amountIn) };
        try { await rpc('eth_call', [probe, 'latest']); break; }
        catch (e) {
          if (!e?.revert) throw new Error('Could not reach the network to check this. Nothing was sent.');
          if (zap && cardRefusal(e.data)) { say(`${esc(cardRefusal(e.data))} Nothing was sent.`, true); readShelf(); return; }   // the shop's own refusal: another pool changes nothing
          tried.push(q.venue); q = null;
        }
      }
      if (!q) { say('No pool would swap that ETH for the TAC just now. Nothing was sent; try again in a moment.', true); return; }
      const dollars = ethUsd() ? ` (≈ ${usdText((Number(q.amountIn) / 1e18) * ethUsd())})` : '';
      if (zap) {
        say(`Confirm in your wallet: about ${esc(amountText(q.amountIn, 6))} ETH${esc(dollars)}, swapped into ${esc(full(price))} TAC and spent on this NFT in one transaction. Anything left comes back.`);
        hash = await conn.wallet.sendTx({ to: zap, data: zapData, value: q.amountIn, from: who });
        say('Sent. Waiting for it to be confirmed.');
        const r = await conn.wallet.receipt(hash);
        if (r.status !== '0x1') { say(`It did not go through, and nothing was taken.${txLink(hash)}`, true); return; }
      } else {
        // the permit for exactly the price (the shop takes nothing more); a wallet that cannot sign one approves the price instead
        const nonce = decodeWord(await call(TAC, noncesData(who)));
        if (nonce === null) throw new Error('TAC did not answer. Try again in a moment.');
        let permit = null;
        say('Sign the TAC permit in your wallet. It lets the shop take this price and nothing more.');
        try { permit = { deadline, ...await conn.wallet.signPermit({ token: TAC, name: TAC_NAME, spender: shop, value: price, deadline, nonce, owner: who }) }; }
        catch (e) { if (e?.userStopped || e?.code === 4001 || /account changed/i.test(e?.message || '')) throw e; permit = null; }
        const buyCall = { to: shop, data: permit ? buyWithTacData(L, x.sig, to, permit) : buyWithTacData(L, x.sig, to) };
        const swapCall = { to: q.tx.to, data: q.tx.data, value: q.amountIn };
        if (await conn.wallet.canBatch().catch(() => false)) {
          const calls = permit ? [swapCall, buyCall] : [swapCall, { to: TAC, data: approveData(shop, price) }, buyCall];
          say(`Confirm in your wallet: about ${esc(amountText(q.amountIn, 6))} ETH${esc(dollars)} swapped into ${esc(full(price))} TAC and spent on this NFT, as one.`);
          try { hash = await conn.wallet.sendCalls(calls, { from: who, sent: () => say('Sent. Waiting for it to be confirmed.') }); }
          catch (e) { if (!e?.noBatch) throw e; hash = null; }
        }
        if (!hash) {
          const steps = permit ? 2 : 3;
          say(`Confirm the swap in your wallet (1 of ${steps}): about ${esc(amountText(q.amountIn, 6))} ETH${esc(dollars)} for ${esc(full(price))} TAC, into your wallet.`);
          hash = await conn.wallet.sendTx({ to: swapCall.to, data: swapCall.data, value: swapCall.value, from: who });
          let r = await conn.wallet.receipt(hash);
          if (r.status !== '0x1') { say(`The swap did not go through, and nothing was taken.${txLink(hash)}`, true); return; }
          swapped = true; hash = null;
          if (!permit) {
            say('Your wallet cannot sign a permit. Approve this price for the shop in your wallet (2 of 3).');
            r = await conn.wallet.receipt(await conn.wallet.sendTx({ to: TAC, data: approveData(shop, price), from: who }));
            if (r.status !== '0x1') throw new Error('The approval did not go through.');
          }
          try { await rpc('eth_call', [{ from: who, to: shop, data: buyCall.data }, 'latest']); }
          catch (e) { if (e?.revert) { say(`${esc(cardRefusal(e.data) || 'The shop would refuse this now.')} The swap went through: the TAC is in your wallet.`, true); readShelf(); return; } }
          say(`Confirm the purchase in your wallet (${steps} of ${steps}).`);
          hash = await conn.wallet.sendTx({ to: shop, data: buyCall.data, from: who });
          r = await conn.wallet.receipt(hash);
          if (r.status !== '0x1') { say(`The purchase did not go through. The swap did: the TAC is in your wallet, and you can buy with it.${txLink(hash)}`, true); return; }
        }
      }
      C.done = { name: cardName(L.collection, L.tokenId), to, hash, pts }; C.pick = null; C.noteAt = null; C.to = ''; say(''); cheer(pts, '#bought');
      C.list = C.list.filter((y) => y.id !== id);
      if (sameAddress(to, who) && Array.isArray(C.mine)) C.mine = [{ collection: L.collection, tokenId: L.tokenId }, ...C.mine];
      setTimeout(() => $('#bought')?.scrollIntoView?.({ block: 'nearest' }), 0);
    } catch (e) {
      // what actually happened: sent and not yet confirmed, or the swap done and the buy not
      if (hash && !e?.replaced) say(`Sent, not confirmed yet.${txLink(hash)} Check it there before buying again.`, true);
      else if (swapped) say(`${esc(e?.message || 'The purchase was not sent.')} The swap went through: the TAC is in your wallet, and you can buy with it.`, true);
      else say(esc(e?.message || 'It did not go through.'), true);
    } finally { C.busy = null; render(true); renderMine(); readShelf(); }
  }

  async function callBack(id) {
    const x = C.list.find((y) => y.id === id);
    if (!x || C.busy) return;
    pressed(id);
    if (!W.account || !sameAddress(W.account, x.listing.seller)) { say('Only the wallet that listed it can take it off sale.', true); return; }
    C.busy = id; render(); renderMine();
    let hash = null;
    try {
      say('Confirm in your wallet. This takes the listing off sale for good; the NFT never left your wallet.');
      hash = await conn.wallet.sendTx({ to: shopFor(x), data: cancelData(x.listing), from: W.account });
      const r = await conn.wallet.receipt(hash);
      if (r.status !== '0x1') { say(`It did not go through.${txLink(hash)}`, true); return; }
      C.list = C.list.filter((y) => y.id !== id); C.noteAt = null; say('');
    } catch (e) { say(hash && !e?.replaced ? `Sent, not confirmed yet.${txLink(hash)}` : esc(e?.message || 'It did not go through.'), true); }
    finally { C.busy = null; render(); renderMine(); readShelf(); }
  }

  // ── asking for a collection to be added (contracts/src/CollectionRequests.sol) ──
  const REQ_KEY = 'tacit-shop-request-v1';
  const reqSay = (text, bad = false) => { C.req.note = text; C.req.bad = bad; };
  let reqGen = 0, reqSeen = '';
  // Reads, never the wallet: whether the address is a contract, whether it already has an open request, whether a shop already sells it, and whether it says it is an
  // ERC-721. Every open shop is asked: the request contract refuses what the first shop sells, and new listings go to the newest. The multisig that decides owns them all, and allows
  // an accepted collection in the newest itself. `reqGen` drops the answer to a check an address typed over before it came back.
  async function checkReqAddr() {
    const addr = C.req.addr.trim();
    const gen = ++reqGen;
    reqSeen = addr;
    if (!isAddress(addr)) { C.req.status = addr ? { kind: 'invalid', msg: 'That is not a valid Ethereum address.' } : null; C.req.checking = false; render(true); return; }
    C.req.checking = true; C.req.status = null; render(true);
    try {
      const [code, reqRaw, feeRaw, ...sold] = await Promise.all([rpc('eth_getCode', [addr, 'latest']), call(COLLECTION_REQUESTS, requestsData(addr)), call(COLLECTION_REQUESTS, feeData()), ...SHOPS.flatMap((s) => [call(s, shopAllowedData(addr)), call(s, shopOpenData())])]);
      if (gen !== reqGen) return;
      if (!code || code === '0x') { C.req.status = { kind: 'invalid', msg: 'That address has no contract on it.' }; return; }
      const req = decodeRequest(reqRaw);
      if (req && (req.state === 'pending' || req.state === 'accepted')) { C.req.status = { kind: 'open', state: req.state, at: req.at, paid: req.paid, mine: !!W.account && sameAddress(W.account, req.requester) }; return; }
      if (sold.some((x) => decodeBool(x) === true)) { C.req.status = { kind: 'alreadySold' }; return; }
      let is721 = false;
      try { is721 = decodeBool(await call(addr, supportsErc721Data())) === true; } catch { /* not an ERC-721 (or asks nothing back): the same refusal */ }
      if (gen !== reqGen) return;
      if (!is721) { C.req.status = { kind: 'notErc721' }; return; }
      C.req.status = { kind: 'ready', fee: decodeWord(feeRaw) ?? 1000n * 10n ** 18n };
    } catch { if (gen === reqGen) C.req.status = { kind: 'invalid', msg: 'Could not check that address just now. Try again.' }; }
    finally { if (gen === reqGen) { C.req.checking = false; render(true); } }
  }
  // The fee, with a permit signed first (falling back to a plain approval), the same way a TAC buy pays the shop.
  async function submitCollectionRequest() {
    if (C.req.busy) return;
    if (!W.account) { await connectHere(); return; }
    if (!C.req.status || C.req.status.kind !== 'ready') { reqSay('Check the address first.', true); render(true); return; }
    const addr = C.req.addr.trim(), memo = C.req.memo.trim();
    if (memoTooLong(memo)) { reqSay('That note is too long.', true); render(true); return; }
    C.req.busy = true; reqSay('Checking your TAC.'); render(true);
    let hash = null;
    try {
      const who = W.account, fee = C.req.status.fee;
      const bal = decodeWord(await call(TAC, balanceOfData(who)));
      if (bal === null || bal < fee) { reqSay(`You hold ${bal === null ? 'no readable' : esc(amountText(bal))} TAC. This costs ${esc(amountText(fee))} TAC. <a href="/?from=ETH&amp;to=TAC">Buy TAC</a>`, true); return; }
      const memoHex = memoBytes(memo);
      let data;
      if ((decodeWord(await call(TAC, allowanceData(who, COLLECTION_REQUESTS))) ?? 0n) >= fee) data = requestData(addr, memoHex);
      else {
        const nonce = decodeWord(await call(TAC, noncesData(who))), deadline = Math.floor(Date.now() / 1000) + 20 * 60;
        if (nonce === null) throw new Error('TAC did not answer. Try again in a moment.');
        reqSay('Sign the TAC permit in your wallet. It lets this contract take the fee and nothing more.'); render(true);
        try { data = requestWithPermitData(addr, memoHex, { deadline, ...await conn.wallet.signPermit({ token: TAC, name: TAC_NAME, spender: COLLECTION_REQUESTS, value: fee, deadline, nonce, owner: who }) }); }
        catch (e) {
          if (e?.userStopped || e?.code === 4001 || /account changed/i.test(e?.message || '')) throw e;
          reqSay('Your wallet cannot sign a permit. Approve the fee for this contract in your wallet.'); render(true);
          const r = await conn.wallet.receipt(await conn.wallet.sendTx({ to: TAC, data: approveData(COLLECTION_REQUESTS, fee), from: who }));
          if (r.status !== '0x1') throw new Error('The approval did not go through.');
          data = requestData(addr, memoHex);
        }
      }
      reqSay('Checking the request before it is sent.'); render(true);
      try { await rpc('eth_call', [{ from: who, to: COLLECTION_REQUESTS, data }, 'latest']); }
      catch (e) {
        if (!e?.revert) throw new Error('Could not reach the network to check this. Nothing was sent.');
        reqSay(`${esc(requestRefusal(e.data) || 'The contract would refuse this.')} Nothing was sent.`, true); return;
      }
      reqSay('Confirm in your wallet.'); render(true);
      hash = await conn.wallet.sendTx({ to: COLLECTION_REQUESTS, data, from: who });
      reqSay('Sent. Waiting for it to be confirmed.'); render(true);
      const r = await conn.wallet.receipt(hash);
      if (r.status !== '0x1') { reqSay(`It did not go through, and nothing was taken.${txLink(hash)}`, true); return; }
      C.req.status = { kind: 'open', state: 'pending', at: Math.floor(Date.now() / 1000), paid: fee, mine: true }; C.req.memo = '';
      try { localStorage.setItem(REQ_KEY, addr); } catch { /* not kept */ }
      reqSay(`Asked. The shop's owner has 90 days to decide; if nothing happens by then, you can take the ${esc(amountText(fee))} TAC back yourself.${txLink(hash)}`);
    } catch (e) {
      reqSay(hash && !e?.replaced ? `Sent, not confirmed yet.${txLink(hash)} Check it there before asking again.` : esc(e?.message || 'It did not go through.'), true);
    } finally { C.req.busy = false; render(true); }
  }
  // Once the 90-day review window has passed with nothing decided: the fee comes back whole, to whoever asked.
  async function reclaimCollectionRequest() {
    if (C.req.busy || !W.account) return;
    const addr = C.req.addr.trim();
    C.req.busy = true; reqSay('Confirm in your wallet.'); render(true);
    let hash = null;
    try {
      const data = reclaimData(addr);
      try { await rpc('eth_call', [{ from: W.account, to: COLLECTION_REQUESTS, data }, 'latest']); }
      catch (e) { if (!e?.revert) throw new Error('Could not reach the network to check this. Nothing was sent.'); reqSay(`${esc(requestRefusal(e.data) || 'The contract would refuse this.')} Nothing was sent.`, true); return; }
      hash = await conn.wallet.sendTx({ to: COLLECTION_REQUESTS, data, from: W.account });
      const r = await conn.wallet.receipt(hash);
      if (r.status !== '0x1') { reqSay(`It did not go through.${txLink(hash)}`, true); return; }
      C.req.status = { ...C.req.status, state: 'reclaimed' };
      reqSay(`Reclaimed.${txLink(hash)}`);
    } catch (e) { reqSay(hash && !e?.replaced ? `Sent, not confirmed yet.${txLink(hash)}` : esc(e?.message || 'It did not go through.'), true); }
    finally { C.req.busy = false; render(true); }
  }
  function reqHtml() {
    const R = C.req;
    if (!R.open) return `<p class="note"><button class="linkbtn" type="button" id="reqtoggle">Don't see a collection? Ask for it to be added</button></p>`;
    const st = R.status;
    let body = '';
    if (R.checking) body = '<p class="cnote">Checking…</p>';
    else if (st?.kind === 'invalid') body = `<p class="cnote bad">${esc(st.msg)}</p>`;
    else if (st?.kind === 'notErc721') body = '<p class="cnote bad">That contract does not say it is an ERC-721 (NFT) collection.</p>';
    else if (st?.kind === 'alreadySold') body = '<p class="cnote bad">The shop already sells that collection.</p>';
    else if (st?.kind === 'open') {
      const when = new Date(st.at * 1000).toLocaleDateString();
      const left = st.state === 'pending' ? reclaimableIn(st.at) : 0;
      const label = { pending: 'Pending review', accepted: 'Accepted: it should be in the shop soon', declined: 'Declined (you can ask again)', reclaimed: 'Reclaimed (you can ask again)' }[st.state] || st.state;
      const tail = st.state === 'pending' && st.mine
        ? (left > 0 ? ` You can reclaim your ${esc(amountText(st.paid))} TAC once the review window passes, in ${untilText(BigInt(Math.floor(Date.now() / 1000) + left))}.`
          : ` The review window has passed: <button class="linkbtn" type="button" id="reqreclaim" ${R.busy ? 'disabled' : ''}>reclaim your ${esc(amountText(st.paid))} TAC</button>.`) : '';
      body = `<p class="cnote">${esc(label)}, asked ${esc(when)}.${tail}</p>`;
    } else if (st?.kind === 'ready') {
      body = `<label class="to"><span>A short note for whoever reviews it (optional)</span><textarea id="reqmemo" maxlength="512" rows="2" placeholder="A link, a contact…">${esc(R.memo)}</textarea></label>
        <button class="btn" type="submit" id="reqgo" ${R.busy ? 'disabled' : ''}>${R.busy ? 'Asking…' : `Ask for it · ${esc(amountText(st.fee))} TAC`}</button>`;
    }
    return `<form class="sellform" id="reqform" novalidate>
      <h3 tabindex="-1">Don't see a collection?</h3>
      <p class="note">Ask for it to be added here. The fee pays for the review, and goes to the TAC reserve if the answer is yes. It comes back if the answer is no (unless the request is spam), or after 90 days with no answer.</p>
      <label class="to"><span>Collection contract address</span><input id="reqaddr" inputmode="text" autocomplete="off" spellcheck="false" placeholder="0x…" value="${esc(R.addr)}"></label>
      ${body}
      ${R.note ? `<p class="cnote${R.bad ? ' bad' : ''}">${R.note}</p>` : ''}
      <button class="linkbtn" type="button" id="reqtoggle">Close</button>
    </form>`;
  }

  // ── your cards ──
  // Our API's list of them, every collection the shop sells in one read, names the wallet: it goes by the private route alone (own-nfts.js). Beside it the chain is asked how many of each collection
  // the wallet holds, and each one listed is checked with its collection now (the list is a few blocks behind). Where a collection holds more for it than the list does, which is everywhere when no
  // list came, its ids are asked of their owners 250 at a time through Multicall3 (a burned Zombi answers nothing), stopping once as many are found as it says, the Zorgified ids (from the
  // transmutations) first. Names, addresses and Normies cannot be looked through so: the page says how many could not be listed.
  const batch = async (calls, size = 250) => (await Promise.all(Array.from({ length: Math.ceil(calls.length / size) }, async (_, i) => { const part = calls.slice(i * size, (i + 1) * size); return decodeBatch(await call(MULTICALL3, encodeBatch(part)), part.length); }))).flat();
  const heldNow = async (cards, who) => { const at = await batch(cards.map((c) => ({ to: c.collection, data: ownerOfData(c.tokenId) }))); return cards.filter((_, i) => sameAddress(decodeAddress(at[i]), who)); };
  async function scanMine() {
    const who = W.account;
    if (!who) return;
    // a newer scan (another account) makes this one stop where it is
    const gen = ++C.scanGen;
    const stale = () => gen !== C.scanGen || !sameAddress(W.account, who);
    C.scanning = true; C.scanFor = who; C.mine = null; C.unlisted = 0; C.scanDone = 0; C.scanAll = 0; renderMine();
    try {
      const sets = [...COLLECTIONS, ...WIDE.filter((c) => C.open[lcAddr(c.address)] !== false)], list = ownList(who, { signal: AbortSignal.timeout(15000) }).then((j) => j.cards, () => []);
      const want = (await batch(sets.map((c) => ({ to: c.address, data: nftBalanceData(who) })))).map(decodeWord);
      if (want.some((n, i) => n === null && i < COLLECTIONS.length)) throw new Error('unread');
      // (a wallet with none of any is told so without waiting for the list)
      const cards = want.every((n) => n === 0n) ? [] : await heldNow((await list).filter((c) => /^\d{1,78}$/.test(String(c?.tokenId)) && sets.some((s) => sameAddress(s.address, c.collection))).slice(0, 2000).map((c) => ({ collection: c.collection, tokenId: BigInt(c.tokenId) })), who);
      if (stale()) return;
      const held = sets.map((s) => cards.filter((c) => sameAddress(c.collection, s.address))), look = COLLECTIONS.map((_, i) => i).filter((i) => BigInt(held[i].length) < want[i]);
      if (look.length) {
        const head = look.some((i) => COLLECTIONS[i].address === ZOMBI) ? Number(BigInt(await rpc('eth_blockNumber', []))) : 0;
        // the Zorgified ids (from the transmutations); a node that cannot give the log only makes the scan longer: every hybrid id is then asked for
        const hy = head ? await logsBetween(ZOMBI, [TRANSMUTED], ZOMBI_FROM_BLOCK, head).then(hybridIds, () => Array.from({ length: 10000 }, (_, i) => 1000000n + BigInt(i))) : [];
        const ids = look.map((i) => { const had = new Set(held[i].map((c) => c.tokenId)); return scanIds(COLLECTIONS[i].address, hy).filter((id) => !had.has(id)); });
        C.scanAll = ids.reduce((s, x) => s + x.length, 0);
        for (const [n, i] of look.entries()) for (let k = 0; k < ids[n].length && BigInt(held[i].length) < want[i]; k += 250) {
          if (stale()) return;
          const part = ids[n].slice(k, k + 250).map((id) => ({ collection: COLLECTIONS[i].address, tokenId: id }));
          held[i].push(...await heldNow(part, who));
          C.scanDone += part.length; renderMine();
        }
        if (stale()) return;
      }
      C.mine = held.flat(); C.unlisted = held.reduce((n, h, i) => n + Math.max(0, Number(want[i] ?? 0n) - h.length), 0); wantRanks();
      readHybrids(C.mine.filter((m) => kindOf(m.collection, m.tokenId) === 'zorgz').map((m) => m.tokenId));
    } catch { if (!stale()) C.mine = 'failed'; }
    finally { if (gen === C.scanGen) { C.scanning = false; renderMine(); } }
  }
  // Which NFTs of its collection a vault holds, by our node's index, each checked with the collection: a vault's address is its own and nobody's wallet, so it is asked in the open, as the shelf is.
  // null when there is no answer (the vault's page then looks through its ids).
  async function heldBy(vault, collection) {
    try {
      const r = await fetch(`${HOLDINGS_API}?owner=${vault.toLowerCase()}`, { signal: AbortSignal.timeout(8000) }), j = r.ok ? await r.json() : null;
      return Array.isArray(j?.cards) ? await heldNow(j.cards.filter((c) => sameAddress(c.collection, collection) && /^\d{1,9}$/.test(String(c.tokenId))).slice(0, 500).map((c) => ({ collection: c.collection, tokenId: BigInt(c.tokenId) })), vault) : null;
    } catch { return null; }
  }
  function myListing(m) { return C.list.find((x) => sameAddress(x.listing.seller, W.account) && sameAddress(x.listing.collection, m.collection) && x.listing.tokenId === BigInt(m.tokenId)) || null; }
  // How to sell, under Your cards in every state: the steps as the page does them (a signature, then one transaction that posts the listing, with the collection's approval the first time)
  const HOWTO = '<p class="hint howto"><b>How to sell:</b> connect the wallet that holds the NFT, press <b>Sell</b> on it, and set a price in TAC, ETH or both. You sign the listing and send one transaction to post it (the first time for a collection it also approves the shop). The NFT stays in your wallet until someone buys it, and you can take it off sale at any time.</p>' + `<details class="privnote"><summary>What is private here</summary>
    <p><b>Hidden:</b> who paid. A private buy pays from shielded tETH or Tacit-chain TAC, so nothing ties the NFT to the buyer's balance, and the seller is paid into the shielded pool the same way.</p>
    <p><b>Public:</b> the price, and that the NFT moved from the seller to the buyer's receiving address. Who holds an NFT is public on Ethereum.</p>${NEW_LISTINGS_PRIVATE ? `
    <p><b>Keeping your own NFT?</b> Shield some TAC or tETH first, list the NFT at a price you are happy with, then buy it with that shielded balance, to a new address. You pay yourself (less the shop\'s fee and any royalty), and if someone else buys first you have simply sold it. The move from this wallet to the new address stays public.</p>` : ''}</details>`;
  // signed listings for cards that have left this wallet: harmless now, but they would sell again if a card came back (a buy-back, a move from another wallet) while the
  // shop is approved, so the wallet can call them back (each is one `cancel`, in one confirmation where the wallet batches)
  // (never one the shelf shows as good: the shop still sees that card with its seller, so an index that is late cannot make a live listing look old)
  const stale = () => (W.account ? staleListings(C.allLive, W.account, C.mine).filter((y) => !C.list.some((x) => x.id === y.id)) : []);
  const staleHtml = () => {
    const n = stale().length;
    return n ? `<p class="note stale">${n} earlier ${n === 1 ? 'listing' : 'listings'} signed by this wallet ${n === 1 ? 'is' : 'are'} still good, for ${n === 1 ? 'an NFT' : 'NFTs'} that ${n === 1 ? 'has' : 'have'} left it. If one came back here it would sell at that old price. <button class="linkbtn" type="button" id="mstale" ${C.busy ? 'disabled' : ''}>Call ${n === 1 ? 'it' : 'them'} back</button></p>` : '';
  };
  async function callStale() {
    const who = W.account, old = stale();
    if (!who || !old.length || C.busy) return;
    pressed('sell'); C.busy = 'sell'; renderMine(true); render(true);
    const calls = old.slice(0, 25).map((o) => ({ to: shopFor(o), data: cancelData(o.listing) }));
    let hash = null, pending = false;
    try {
      say(`Confirm in your wallet: call back ${calls.length} earlier ${calls.length === 1 ? 'listing' : 'listings'}. The NFTs are not in this wallet, so nothing moves.`);
      if (calls.length > 1 && await conn.wallet.canBatch().catch(() => false)) {
        try { pending = true; hash = await conn.wallet.sendCalls(calls, { from: who, sent: () => say('Sent. Waiting for it to be confirmed.') }); pending = false; }
        catch (e) { pending = false; if (!e?.noBatch) throw e; hash = null; }
      }
      if (!hash) {
        for (const [i, c] of calls.entries()) {
          say(`Confirm in your wallet (${i + 1} of ${calls.length}): call back an earlier listing.`);
          hash = await conn.wallet.sendTx({ ...c, from: who });
          pending = true; const r = await conn.wallet.receipt(hash); pending = false;
          if (r.status !== '0x1') { say(`That did not go through.${txLink(hash)}`, true); return; }
        }
      }
      say(`Called back.${txLink(hash)}`);
    } catch (e) {
      if (pending && hash && !e?.replaced) say(`Sent, not confirmed yet.${txLink(hash)}`, true); else say(esc(e?.message || 'It did not go through.'), true);
    } finally { C.busy = null; await readShelf(); renderMine(true); render(true); }
  }
  // the cheapest listing of each kind that is not this wallet's own, in each currency: what its cards are measured against
  function floorsByKind() {
    const f = {};
    for (const x of C.list) {
      if (sameAddress(x.listing.seller, W.account)) continue;
      const k = kindOf(x.listing.collection, x.listing.tokenId), at = (f[k] ||= { tac: null, eth: null });
      for (const c of ['tac', 'eth']) { const p = askIn(x, c); if (p !== null && (at[c] === null || p < at[c])) at[c] = p; }
    }
    return (kind) => f[kind] || { tac: null, eth: null };
  }
  function mineTile(m, floors) {
    const k = keyOf(m.collection, m.tokenId), l = myListing(m), shut = !isOpen(m.collection), off = !!C.busy || !SHOP || shut, name = esc(cardName(m.collection, m.tokenId)), f = floors(kindOf(m.collection, m.tokenId));
    const o = shut ? null : offersOfCard(m.collection, m.tokenId)[0], eth = l ? !(l.listing.priceTac > 0n) : false, p = l ? (eth ? l.listing.priceEth : l.listing.priceTac) : null, over = l ? pctOver(p, eth ? f.eth : f.tac) : '';
    const price = l ? `${l.listing.priceTac > 0n ? tilePrice(l.listing.priceTac, false) : ''}${l.listing.priceEth > 0n ? tilePrice(l.listing.priceEth, true) : ''}`
      : `<span class="cprice q">${shut ? 'Selling opens soon' : 'Not listed'}</span>${!shut && (f.tac || f.eth) ? `<em class="usd">Floor ${esc(amountSafe(f.tac || f.eth, f.tac ? 2 : 5))} ${f.tac ? 'TAC' : 'ETH'}</em>` : ''}`;
    const flags = `${transmutedBadge(m.collection, m.tokenId)}${l ? `<small>${esc(untilText(l.listing.expiry))}${over ? ` · ${esc(over)} to the floor` : (eth ? f.eth : f.tac) ? ' · at the floor' : ''}</small>` : ''}${o ? `<button class="offerpill" type="button" data-view-k="${esc(k)}">Offer ${esc(amountSafe(o.pays, o.eth ? 5 : 2))} ${o.eth ? 'ETH' : 'TAC'}</button>` : ''}`;
    return `<li class="card" data-k="${esc(k)}">
      <button class="artlink" type="button" data-view-k="${esc(k)}" aria-label="${name}: details" title="${name}">${artSlot(m.collection, m.tokenId)}</button>
      <div class="cname"><b>${name}</b><span class="cmeta">${tileRank(m.collection, m.tokenId)}</span></div>
      <div class="crow"><div class="cprices">${price}</div><div class="cbuy"><button class="btn ghost" type="button" data-sell="${esc(k)}" ${off ? 'disabled' : ''}>${shut ? 'Soon' : l ? 'Change' : 'Sell'}</button></div></div>
      ${flags ? `<div class="cflags">${flags}</div>` : ''}
    </li>`;
  }
  // what this wallet holds, in figures: how many, how many on sale, what they come to at the floor (each in its own currency's dollars), and what the best offers would pay
  function mineSummary(rows, floors) {
    const one = (wei, eth) => { const u = eth ? ethUsd() : tacUsd(); return wei && u ? (Number(wei) / 1e18) * u : null; };
    let worth = 0, priced = 0, offered = 0;
    for (const m of rows) { const f = floors(kindOf(m.collection, m.tokenId)), v = f.tac ? one(f.tac, false) : one(f.eth, true); if (v !== null) { worth += v; priced++; } if (offersOfCard(m.collection, m.tokenId).length) offered++; }
    const cell = (l, b, s) => `<div><dt>${l}</dt><dd>${b}</dd><dd class="s">${s || '&nbsp;'}</dd></div>`, on = rows.filter((m) => myListing(m)).length;
    return `<dl class="mk-stats">${cell('Held', rows.length, C.kind === 'all' ? '' : esc(kindName(C.kind)))}${cell('On sale', on, on < rows.length ? `${rows.length - on} not listed` : '')}${cell('At the floor', priced ? esc(usdText(worth)) : '–', priced && priced < rows.length ? `${priced} of them have one` : '')}${offered ? cell('With an offer', offered, '') : ''}</dl>`;
  }
  function renderMine() {
    if (hold(renderMine)) return;
    mineEl.hidden = C.tab !== 'cards' || C.pane !== 'yours';
    if (!mineEl.hidden) {
      const title = '<h2 class="sr">Your NFTs</h2>', note = C.noteAt === 'sell' && !C.view ? NOTE : '';
      let html;
      if (!W.account) html = `${title}<div class="nothing"><p><b>See your NFTs and what they would sell for</b></p><p>Connect the wallet that holds them.</p><button class="btn" type="button" id="mconnect">Connect a wallet</button></div>${HOWTO}`;
      else if (C.scanning || !C.mine) html = `${title}<p class="hint" role="status">Finding your NFTs… ${C.scanAll ? `${Math.floor((100 * C.scanDone) / C.scanAll)}%` : ''}</p>${note}${yourOffersHtml()}${HOWTO}`;
      else if (C.mine === 'failed') html = `${title}<p class="empty">Your NFTs could not be read. <button class="linkbtn" type="button" id="mscan">Try again</button></p>${yourOffersHtml()}`;
      else {
        const rows = C.kind === 'all' ? C.mine : C.mine.filter((m) => kindOf(m.collection, m.tokenId) === C.kind), floors = floorsByKind();
        const few = C.unlisted ? `<p class="note" role="status">${C.unlisted.toLocaleString('en-US')} ${C.mine.length ? 'more ' : ''}of your NFTs could not be listed just now. <button class="linkbtn" type="button" id="mscan">Try again</button></p>` : '';
        const none = !rows.length && !few ? `<div class="nothing"><p><b>${C.mine.length ? `No ${esc(kindName(C.kind))} in this wallet.` : 'This wallet holds none of the NFTs sold here.'}</b></p>${C.mine.length ? '<button class="linkbtn" type="button" data-kind="all">Show all your NFTs</button>' : '<button class="btn ghost" type="button" data-pane="items">See what is for sale</button>'}</div>` : '';
        html = `${title}${rows.length ? mineSummary(rows, floors) : none}${few}${note}${rows.length ? `<ul class="${sizeCls()}">${rows.map((m) => mineTile(m, floors)).join('')}</ul>` : ''}${yourOffersHtml()}${staleHtml()}${!SHOP ? '<p class="note">Selling opens with the shop.</p>' : ''}${HOWTO}`;
      }
      if (put(mineEl, html)) paintNote();
    }
    if (C.view?.k) renderModal();
  }
  // A price in one currency, worth in the other and in dollars, at the prices the page reads (the Precision pool and Chainlink): -> { text, fill } or null.
  // `fill` is the other currency's amount, rounded to what a price can say, to put in its field.
  function convert(field, wei) {
    const t = tacUsd(), e = ethUsd();
    if (!wei || !(t > 0) || !(e > 0)) return null;
    const amount = Number(wei) / 1e18, usd = amount * (field === 'tac' ? t : e);
    const other = field === 'tac' ? usd / e : usd / t;
    const dp = field === 'tac' ? (other >= 1 ? 4 : 6) : (other >= 100 ? 0 : other >= 1 ? 2 : 4);
    const fill = dp ? other.toFixed(dp).replace(/\.?0+$/, '') : other.toFixed(0);
    return { text: `≈ ${Number(fill).toLocaleString('en-US', { maximumFractionDigits: dp })} ${field === 'tac' ? 'ETH' : 'TAC'} · ${usdText(usd)}`, fill };
  }
  const convHtml = (field, wei, withFill = true) => { const c = convert(field, wei); return c ? `${esc(c.text)}${withFill ? ` <button class="linkbtn" type="button" data-fill="${field === 'tac' ? 'eth' : 'tac'}" data-value="${esc(c.fill)}">use it for ${field === 'tac' ? 'ETH' : 'TAC'}</button>` : ''}` : ''; };
  // what the seller receives, as the buyer's payment lands: a chip per price, with its dollars
  const recvHtml = (tac, eth) => {
    // less the shop's fee and, at the royalty shop, the share the collection's creator is paid: the same arithmetic the shop does, at the rates it just gave
    const r = ratesNow(), net = (w) => BigInt(w) - shareOn(w, r ? r.feeBps : FEE_BPS) - shareOn(w, r ? r.royaltyBps : 0n);
    const one = (w, isEth) => `<span class="rv">${isEth ? ETH_MARK : TAC_MARK}<b>${esc(full(net(w)))}</b> ${isEth ? 'ETH' : 'TAC'}${usdOf(net(w), isEth ? ethUsd() : tacUsd()) ? `<em class="usd">${esc(usdOf(net(w), isEth ? ethUsd() : tacUsd()))}</em>` : ''}</span>`;
    return tac || eth ? `<span class="rl">You receive</span>${tac ? one(tac, false) : ''}${eth ? one(eth, true) : ''}` : '';
  };
  // what the seller is told while typing: a price that cannot be read says so, otherwise where the money goes
  function sumText(tac, eth, bad, both = false) {
    if (bad) return 'A price is a positive amount with at most eight decimals (write 1000, or 1,000.00, for a thousand).';
    if (!tac && !eth) return 'Enter a price in TAC or ETH.';
    // (this line is set as text, not HTML, so it carries no markup; every name here is one of the page's own)
    const r = ratesNow(), fee = pctText(r ? r.feeBps : FEE_BPS);
    const maker = collectionOf(C.sell ? C.sell.split(':')[0] : '')?.name || 'the collection';
    const roy = r && r.royaltyBps > 0n ? ` and ${maker} is paid a ${pctText(r.royaltyBps)} royalty` : '';
    return `Paid to this wallet when it sells; the shop keeps ${fee}${roy}. The NFT stays in your wallet until then.${both ? ' With both prices, a buyer pays whichever suits them, so keep the two close in value.' : ''}`;
  }
  // Price guidance under the price fields: what the same kind of card is on sale for, what it last sold for, and one-tap prices from them
  function guideHtml(m, l, cur, both) {
    const eth = cur === 'eth' && !both;
    const g = priceGuide({ list: C.list, sales: C.sales?.sales || [], collection: m.collection, tokenId: m.tokenId, eth, own: l?.id || null });
    if (!g) return '';
    const label = (KINDS.find(([k]) => k === g.kind) || [0, 'these'])[1], sym = eth ? 'ETH' : 'TAC', f = eth ? 'eth' : 'tac';
    const bits = [g.floor !== null ? `On sale in ${esc(label)} from <b>${esc(full(g.floor))} ${sym}</b>` : `No ${esc(label)} on sale right now`, g.last ? `last sold for <b>${esc(full(g.last.price))} ${sym}</b>, ${esc(agoText(g.last.at))}` : ''].filter(Boolean).join(' · ');
    return `<p class="hint guide">${bits}</p><div class="kcs guidefill" role="group" aria-label="Fill a price">${g.fills.map(([t, v]) => `<button class="kc" type="button" data-fill="${f}:${v}">${esc(t)} · ${esc(full(v))}</button>`).join('')}</div>`;
  }
  // what a TAC price earns, and how dear it may be and still earn
  function earnHint(m) {
    const fair = fairOf(kindOf(m.collection, m.tokenId)), pts = fair ? listEarns(m.collection, m.tokenId, topPrice(fair)) : 0;
    if (!pts) return '';
    return `<p class="hint">List it for TAC at <b>${esc(amountText(topPrice(fair), 2))} TAC or less</b> and it earns up to <b>${asTac(pts)} TAC</b> for each full day it is on sale. ${LIST_PER_WALLET} of your NFTs can earn at once.</p>`;
  }
  function sellForm() {
    if (!C.sell) return '';
    const m = C.mine?.find((y) => keyOf(y.collection, y.tokenId) === C.sell);
    if (!m) return '';
    const F = C.form, both = !!F.both, cur = F.cur === 'eth' ? 'eth' : 'tac';
    const tac = parsePrice(F.tac), eth = parsePrice(F.eth), l = myListing(m);
    const bad = (F.tac && !tac) || (F.eth && !eth);
    const field = (f, label, ph) => `<label class="pricein"><span class="pfx">${f === 'tac' ? TAC_MARK : ETH_MARK}</span><input name="${f}" inputmode="decimal" autocomplete="off" placeholder="${ph}" aria-label="${label}" value="${esc(F[f])}"><span class="sfx">${f === 'tac' ? 'TAC' : 'ETH'}</span></label>
      <p class="conv" id="conv-${f}" aria-live="polite">${convHtml(f, f === 'tac' ? tac : eth, both)}</p>`;
    const fields = both ? field('tac', 'Price in TAC', 'e.g. 50') + field('eth', 'Price in ETH', 'e.g. 0.02')
      : `<div class="cur" role="radiogroup" aria-label="Sell for">${['tac', 'eth'].map((c) => `<label class="curopt"><input type="radio" name="cur" value="${c}" ${cur === c ? 'checked' : ''}>${c === 'tac' ? TAC_MARK : ETH_MARK}<span>${c === 'tac' ? 'TAC' : 'ETH'}</span></label>`).join('')}</div>${field(cur, cur === 'tac' ? 'Price in TAC' : 'Price in ETH', cur === 'tac' ? 'e.g. 50' : 'e.g. 0.02')}`;
    const who = both ? '' : !NEW_LISTINGS_PRIVATE ? (cur === 'tac' ? 'Buyers pay in TAC, or in ETH (swapped to TAC for them).' : 'Buyers pay in ETH, from their wallet.')
      : cur === 'tac' ? 'Buyers pay in TAC, in ETH (swapped to TAC for them), or privately from shielded TAC. With an ETH price too, they can also pay from shielded ETH.' : 'Buyers pay in ETH, from their wallet or privately from shielded ETH.';
    return `<form class="sellform" id="sellform" novalidate>
      <div class="sf-head"><div class="sfart">${artSlot(m.collection, m.tokenId)}</div><div><h3>Sell ${esc(cardName(m.collection, m.tokenId))}</h3>${rankLine(m.collection, m.tokenId)}</div></div>
      <p class="sf-label">${both ? 'Prices' : 'Sell for'}</p>
      ${fields}
      ${guideHtml(m, l, cur, both)}
      ${earnHint(m)}
      <div class="sellrecv" id="sellrecv" aria-live="polite">${recvHtml(tac, eth)}</div>
      ${who ? `<p class="hint">${who}</p>` : ''}
      <button class="linkbtn" type="button" id="sellmore">${both ? 'One price only' : 'Price in both TAC and ETH'}</button>
      <label class="to"><span>On the shelf for</span><span class="sel"><select name="days">${LASTS.map(([d, t]) => `<option value="${d}" ${Number(F.days) === d ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></span></label>
      <p class="hint" id="sellsum">${sumText(tac, eth, bad, both)}</p>
      <p class="hint">${l ? 'The old price is taken off sale in the same step: one more transaction, unless your wallet sends calls together. The time chosen starts again from now.' : 'The first listing from a collection also asks for one approval, for the whole collection, so the shop can move an NFT when it sells. Your wallet can withdraw it at any time.'}</p>
      <button class="btn" type="submit" ${C.busy || bad || !(tac || eth) ? 'disabled' : ''}>${l ? 'List at the new price' : 'List it'}</button>
      <button class="linkbtn" type="button" id="sellcancel">Not now</button>
      ${C.noteAt === 'sell' ? NOTE : ''}
    </form>`;
  }
  // the figures under the prices follow the typing (and the shop's rates, when they arrive); the field keeps its focus and caret
  function sellTyped() {
    const f = $('#sellform'); if (!f) return;
    const tac = parsePrice(C.form.tac), eth = parsePrice(C.form.eth), bad = !!((C.form.tac && !tac) || (C.form.eth && !eth));
    $('#sellsum').textContent = sumText(tac, eth, bad, !!C.form.both);
    const ct = $('#conv-tac'), ce = $('#conv-eth');
    if (ct) ct.innerHTML = convHtml('tac', tac, !!C.form.both); if (ce) ce.innerHTML = convHtml('eth', eth, !!C.form.both);
    $('#sellrecv').innerHTML = recvHtml(tac, eth);
    f.querySelector('button[type=submit]').disabled = !!C.busy || bad || !(tac || eth);
  }
  // a press in the sell form (it is on the card's page): true when it was one
  function onSellClick(t) {
    const d = t.dataset;
    if (d.fill) {
      // a price from the guide ('tac:<wei>'), or the converted amount into the other field
      const [f, v] = d.fill.split(':'), text = v ? (/^\d+$/.test(v) ? amountText(BigInt(v), 8).replace(/,/g, '') : '') : d.value;
      if (!/^(tac|eth)$/.test(f) || !text) return true;
      C.form[f] = text; const el = $(`#sellform [name=${f}]`); if (el) { el.value = text; sellTyped(); } else renderModal(true);
      return true;
    }
    if (t.id === 'sellcancel') { if (!C.busy) { C.sell = null; C.noteAt = null; renderModal(true); renderMine(); } return true; }
    if (t.id === 'sellmore') {
      // one price -> both (the other filled with what the first is worth), or back to one (the TAC price if there is one)
      const F = C.form;
      if (!F.both) { const f = F.cur === 'eth' ? 'eth' : 'tac', o = f === 'tac' ? 'eth' : 'tac', w = parsePrice(F[f]), c = w ? convert(f, w) : null; F.both = true; F[o] = c ? c.fill : ''; }
      else { F.both = false; F.cur = F.tac ? 'tac' : F.eth ? 'eth' : 'tac'; F[F.cur === 'tac' ? 'eth' : 'tac'] = ''; }
      renderModal(true); $('#sellform .pricein input')?.focus?.();
      return true;
    }
    if (d.sell) { openSell(d.sell); return true; }
    return false;
  }
  mineEl.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (onOfferClick(t) || onSellClick(t)) return;
    if (t.id === 'mconnect') connectHere();
    else if (t.id === 'mscan') scanMine();
    else if (t.id === 'mstale') callStale();
    else if (t.dataset.viewK) openView({ k: t.dataset.viewK });
    else if (t.dataset.kind) go({ kind: t.dataset.kind });
    else if (t.dataset.pane) go({ pane: t.dataset.pane });
  });
  // the sell form for one of this wallet's cards, on the card's own page (its picture, its rank and its offers beside the price), its prices filled from a listing it already has
  function openSell(k) {
    const m = C.mine?.find?.((y) => keyOf(y.collection, y.tokenId) === k), l = m && myListing(m);
    if (!m || C.busy || !isOpen(m.collection)) return;
    C.sell = k; C.noteAt = null; C.note = '';
    const lt = l?.listing.priceTac > 0n, le = l?.listing.priceEth > 0n;
    C.form = { tac: lt ? amountText(l.listing.priceTac, 8).replace(/,/g, '') : '', eth: le ? amountText(l.listing.priceEth, 8).replace(/,/g, '') : '', days: C.form.days || DEFAULT_DAYS, both: lt && le, cur: le && !lt ? 'eth' : 'tac' };
    readRates(m.collection, m.tokenId);
    if (C.view?.k === k) renderModal(true); else openView({ k }, false, C.view ? 'replace' : 'push');
    setTimeout(() => { $('#sellform')?.scrollIntoView?.({ block: 'nearest' }); $('#sellform .pricein input')?.focus?.({ preventScroll: true }); }, 0);
  }
  // What the selling shop asks of a new listing of this card: its fee rate, and the share the collection's creator is paid. Read off the shop itself and only to show the
  // seller what they will be left with -- the listing they sign reads them again at the moment of signing, and is held to what it signed.
  const rateKey = (collection, tokenId) => keyOf(collection, tokenId);
  async function readRates(collection, tokenId) {
    const k = rateKey(collection, tokenId);
    if (!SHOP || C.rates[k]) return;
    C.rates[k] = 'wait';
    try {
      const ref = 10n ** 18n;      // a reference price: the rate a collection asks is a share, so it is the same at any price
      const [feeNow, ask] = await Promise.all([
        SELL_BOARD?.royalties ? call(SHOP, feeBpsData()).then(decodeWord) : Promise.resolve(FEE_BPS),
        SELL_BOARD?.royalties ? call(SHOP, royaltyOnData(collection, tokenId, ref)).then(decodeRoyalty) : Promise.resolve(null),
      ]);
      const royaltyBps = ask?.amount > 0n ? royaltyBpsFor([{ price: ref, asked: ask.amount }]) : 0n;
      C.rates[k] = { feeBps: feeNow ?? FEE_BPS, royaltyBps: royaltyBps ?? 0n, to: ask?.to || null };
    } catch { C.rates[k] = null; }
    if (C.sell === k) sellTyped();
  }
  const ratesNow = () => { const r = C.sell ? C.rates[C.sell] : null; return r && r !== 'wait' ? r : null; };
  function onSellInput(e) {
    if (!e.target.closest?.('#sellform') || e.target.name === 'cur') return;
    C.form[e.target.name] = e.target.value;
    sellTyped();
  }
  function onSellChange(e) {
    if (e.target.name === 'days') C.form.days = Number(e.target.value);
    else if (e.target.name === 'cur') {
      // the other currency: the price carries over as what it is worth (empty when no price is known)
      const v = e.target.value, o = v === 'tac' ? 'eth' : 'tac', w = parsePrice(C.form[o]), c = w ? convert(o, w) : null;
      C.form.cur = v; C.form[o] = ''; C.form[v] = c ? c.fill : '';
      renderModal(true); $('#sellform .pricein input')?.focus?.();
    }
  }

  async function list() {
    const m = C.mine?.find((y) => keyOf(y.collection, y.tokenId) === C.sell);
    if (!m || C.busy || !SHOP || !isOpen(m.collection)) return;
    const priceTac = parsePrice(C.form.tac) || 0n, priceEth = parsePrice(C.form.eth) || 0n;
    if (!priceTac && !priceEth) return;
    pressed('sell');
    if (!C.chainDone) { say('Reading the shelf first, to call back any earlier listing of this card.'); await readShelf(); if (!C.chainDone) { say('The shelf could not be read, so nothing was listed. Try again in a moment.', true); return; } }
    const who = W.account, old = myListing(m);
    // every earlier listing of this card by this wallet that could still sell (one hidden from the shelf because the shop lost its approval would come back
    // with the new approval): all are called back with the new listing
    const olds = C.allLive.filter((y) => sameAddress(y.listing.seller, who) && sameAddress(y.listing.collection, m.collection) && y.listing.tokenId === BigInt(m.tokenId));
    if (old && !olds.some((y) => y.id === old.id)) olds.push(old);
    C.busy = 'sell'; renderMine(); render(true);
    let hash = null, pending = false, calledBack = false, L = null, sig = null;
    try {
      say('Checking the NFT and the shop.');
      if (!sameAddress(decodeAddress(await call(m.collection, ownerOfData(m.tokenId))), who)) { say('This NFT is no longer in this wallet.', true); if (Array.isArray(C.mine)) C.mine = C.mine.filter((y) => y !== m); C.sell = null; return; }
      const [approved, minNonce] = await Promise.all([call(m.collection, isApprovedForAllData(who, SHOP)).then(decodeBool), call(SHOP, minNonceData(who)).then(decodeWord)]);
      // The royalty shop holds a listing to two rates it signs: the fee it pays and the share the collection's creator is paid. Both come from the shop and the collection
      // themselves, never from arithmetic here, and both are fixed in the signature -- so what the seller is left with cannot be moved afterwards by the shop's owner or by
      // the creator. A creator who later asks for more than this listing signed stops it selling (the page says so and offers to list it again); one who asks for less is
      // still paid what it signed.
      let rates = null;
      if (SELL_BOARD?.royalties) {
        const [feeNow, askTac, askEth] = await Promise.all([
          call(SHOP, feeBpsData()).then(decodeWord),
          priceTac > 0n ? call(SHOP, royaltyOnData(m.collection, m.tokenId, priceTac)).then(decodeRoyalty) : null,
          priceEth > 0n ? call(SHOP, royaltyOnData(m.collection, m.tokenId, priceEth)).then(decodeRoyalty) : null,
        ]);
        if (feeNow === null) throw new Error('The shop did not answer with its fee. Nothing was signed.');
        const royaltyBps = royaltyBpsFor([{ price: priceTac, asked: askTac?.amount || 0n }, { price: priceEth, asked: askEth?.amount || 0n }]);
        if (royaltyBps === null) { say(`${esc(collectionOf(m.collection)?.name || 'This collection')} asks a royalty above what the shop pays. It cannot be listed here.`, true); return; }
        rates = { feeBps: feeNow, royaltyBps, to: askTac?.to || askEth?.to || null };
      }
      L = { collection: m.collection, tokenId: BigInt(m.tokenId), seller: who, priceTac, priceEth, tacCommit: '0x' + '0'.repeat(64), ethCommit: '0x' + '0'.repeat(64), payTo: who,
        expiry: expiryIn(C.form.days || DEFAULT_DAYS), nonce: minNonce ?? 0n, ...(rates ? { feeBps: rates.feeBps, royaltyBps: rates.royaltyBps } : {}) };
      const royalty = royaltyOnListing(L, priceEth || priceTac);
      say(royalty > 0n
        ? `Sign the listing in your wallet. It costs nothing: it says the price, the ${esc(pctText(L.royaltyBps))} royalty ${esc(collectionOf(m.collection)?.name || 'the collection')} is paid from it, and how long it is on the shelf.`
        : 'Sign the listing in your wallet. It costs nothing: it says the price and how long it is on the shelf.');
      sig = await conn.wallet.signTyped(listingTyped(L, SHOP, 1), who);
      const calls = [];
      if (!approved) calls.push({ to: m.collection, data: setApprovalForAllData(SHOP), what: `let the shop move your ${collectionOf(m.collection)?.name || 'cards'} when one sells (once for the collection)` });
      for (const o of olds) calls.push({ to: shopFor(o), data: cancelData(o.listing), what: olds.length > 1 ? 'take an earlier price off sale' : 'take the old price off sale', old: true });
      calls.push({ to: SHOP, data: postData(L, sig), what: 'put it on the shelf' });
      // the post, made as a read: a refusal is said before anything is sent (an old listing being called back in the same batch does not change it)
      try { await rpc('eth_call', [{ from: who, to: SHOP, data: postData(L, sig) }, 'latest']); }
      catch (e) {
        if (!e?.revert) throw new Error('Could not reach the network to check this. Nothing was sent.');
        say(`${esc(cardRefusal(e.data) || 'The shop would refuse this listing.')} Nothing was sent.`, true); return;
      }
      if (calls.length > 1 && await conn.wallet.canBatch().catch(() => false)) {
        say(`Confirm in your wallet: one confirmation to ${calls.map((c) => c.what).join(', then ')}.`);
        try { pending = true; hash = await conn.wallet.sendCalls(calls.map(({ to, data }) => ({ to, data })), { from: who, sent: () => say('Sent. Waiting for it to be confirmed.') }); pending = false; }
        catch (e) { pending = false; if (!e?.noBatch) throw e; hash = null; }
      }
      if (!hash) {
        for (const [i, c] of calls.entries()) {
          say(`Confirm in your wallet (${i + 1} of ${calls.length}): ${c.what}.`);
          hash = await conn.wallet.sendTx({ to: c.to, data: c.data, from: who });
          pending = true;
          const r = await conn.wallet.receipt(hash);
          pending = false;
          if (r.status !== '0x1') { say(`That did not go through.${txLink(hash)}${calledBack ? ' The old price is already off sale: press List again to post the new one.' : ''}`, true); return; }
          if (c.old) calledBack = true;
        }
      }
      const earns = listEarns(m.collection, m.tokenId, priceTac);
      say(`Listed. ${esc(cardName(m.collection, m.tokenId))} is on the shelf.${earns ? ` It earns <b>+${asTac(earns)} TAC</b> for each full day it stays there.` : ''}${txLink(hash)}`); cheer(earns, '#cnote', 'TAC a day');
      // shown at once, before a node has the new listing (the shelf keeps it until one does)
      try {
        const id = '0x' + String(await call(SHOP, listingIdData(L))).replace(/^0x/, '').slice(0, 64).toLowerCase();
        if (isId(id)) C.list = [...C.list.filter((y) => !olds.some((o) => o.id === y.id) && !(old && y.id === old.id)), { id, listing: L, sig, block: Number.MAX_SAFE_INTEGER, local: true, version: listingVersion(L), shop: SHOP }];
      } catch { /* the next shelf read shows it */ }
      C.sell = null;
    } catch (e) {
      if (pending && hash && !e?.replaced) say(`Sent, not confirmed yet.${txLink(hash)} Check it there before listing again.`, true);
      else if (calledBack) say(`${esc(e?.message || 'The new price was not posted.')} The old price is already off sale: press List again to post the new one.`, true);
      else say(esc(e?.message || 'It did not go through.'), true);
    }
    finally { C.busy = null; await readShelf(); render(true); renderMine(); }
  }

  // ── the wallet changing, and the first look ──
  // A new account starts the tab over (its cards, no form open); a chain switch alone (the wallet moving to Ethereum for a signature) changes nothing here.
  C.account = W.account ? W.account.toLowerCase() : null;
  conn.wallet.onChange?.(() => {
    const now = W.account ? W.account.toLowerCase() : null;
    if (now === C.account) { if (C.tab === 'cards') { render(); renderMine(); } return; }
    // connecting for the first time keeps what was open (the buy panel the press came from); moving to another account, or away, starts over
    const first = !C.account && !!now;
    if (!first) {
      C.orderSession = {};
      modal.replaceChildren();
      C.chain = null;
      C.to = ''; C.step = 0;
      if (C.note !== switchHint) { C.noteAt = null; C.note = ''; }
      receipts.clear();
    }
    C.account = now; C.mine = null; C.sell = null; C.bidsAt = 0; if (C.tab === 'cards') readBids();
    if (!first) { C.done = null; C.pick = null; C.view = null; }
    if (C.tab === 'cards') { render(true); renderMine(); if (W.account) scanMine(); }
  });
  setInterval(() => { if (C.tab === 'cards' && !document.hidden && !C.busy) { readShelf(); readSales(); readEarn(); readBids(); readColSales(); readVaultActs(); } }, 60e3);
  // an offer that rises pays more every second: what is said of it is worked out again while one is on the page
  setInterval(() => { if (C.tab === 'cards' && !document.hidden && !C.busy && (C.pane === 'book' || C.view) && (C.bids || []).some((b) => b.endPrice > b.startPrice && nowSec() < b.startTime + b.duration)) render(); }, 15e3);
  route();
  for (const record of priv.pendingStarfish()) sfWatch(record);
  // the dollar figures need the page's prices, which arrive after the first draw: one redraw when they are in (or give up after 40 s)
  let priceTries = 0;
  const priceWatch = setInterval(() => { if ((tacUsd() && ethUsd()) || ++priceTries > 40) { clearInterval(priceWatch); if (C.tab === 'cards') { render(); renderMine(); } } }, 1000);
  return { show, readShelf, state: C };
}
