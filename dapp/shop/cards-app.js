// The shop's second tab: Zombi, Zorgified Zombis and zOrgz, sold by their holders for TAC or ETH through TacitShop (contracts/src/TacitShop.sol). The shelf is
// read from the shop's events and every card on it is checked against its collection (still the seller's, still approved, not sold) before it is shown; a buy is one
// transaction (ETH as its value, or TAC with a permit signed first), and the card moves from the seller in that same transaction. A holder's own cards are found by
// asking each collection who holds every id, and a listing is a signature and the transaction that posts it, sent together with the collection's one approval when
// the wallet can send calls together. Until the shop is deployed the tab says when it opens and lets a holder see their cards.
import { CARDS_SHOP, CARDS_FROM_BLOCK, CARD_TOPICS, ZOMBI, ZOMBI_FROM_BLOCK, TRANSMUTED, COLLECTIONS, KINDS, foldCards, sortCards, filterCards, cardName, cardUrl, kindOf, listingTyped, postData,
  buyData, buyWithTacData, cancelData, doneData, minNonceData, ownerOfData, isApprovedForAllData, setApprovalForAllData, tokenURIData, decodeWord, decodeAddress, decodeBool, decodeString,
  parseTokenUri, feeOn, sellerGets, parsePrice, amountText, LASTS, expiryIn, untilText, scanIds, hybridIds, cardRefusal, isAddress, sameAddress, collectionOf, nftBalanceData, listingIdData, CARD_ZAP, HOLDINGS_API, zapBuyData, RARITY_API, RARITY_GROUPS, rarityShare } from '/shop/cards.js?cb=be40bbec';

import { makePrivateBuy } from '/shop/cards-private.js?cb=8efd8bab';

// deps come from the page (app.js): its wallet connection, its node, its helpers and the dollar prices it reads
export function mountCards({ conn, rpc, $, esc, prices, quoteEthToTac = null, TAC, TAC_NAME, balanceOfData, allowanceData, noncesData, approveData, MULTICALL3, encodeBatch, decodeBatch, usdText }) {
  const W = conn.W, SHOP = CARDS_SHOP;
  const hex = (n) => '0x' + BigInt(n).toString(16);
  const TAC_MARK = '<svg class="tk xs inl" aria-hidden="true"><use href="#tk-tac"/></svg>';
  const ETH_MARK = '<svg class="tk xs inl" aria-hidden="true"><use href="#tk-eth"/></svg>';
  const txLink = (h) => (/^0x[0-9a-fA-F]{64}$/.test(String(h)) ? ` <a href="https://etherscan.io/tx/${h}" target="_blank" rel="noopener noreferrer">See it on Etherscan</a>.` : '');
  const C = { tab: 'addresses', list: [], loaded: false, failed: false, kind: 'all', busy: null, note: '', bad: false, noteAt: null, to: '', done: null, pick: null, way: null,
    ranks: {}, ranksAt: 0, sort: 'cheap', mine: null, scanning: false, scanFor: null, scanDone: 0, scanAll: 0, scanGen: 0, sell: null, form: { tac: '', eth: '', days: 7 }, account: null };
  const SUB = { addresses: null, cards: 'Zombi, Zorgified and zOrgz cards, sold by their holders for TAC or ETH, or bought privately from your tETH.' };
  const art = new Map();          // `${collection}:${id}` -> { image, name } | 'wait' | null
  const keyOf = (collection, id) => `${String(collection).toLowerCase()}:${BigInt(id)}`;
  const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);

  // ── the tabs ──
  const tabs = $('#tabs'), addresses = $('#tab-addresses'), cardsEl = $('#cards'), mineEl = $('#mine');
  function show(tab, push = true) {
    C.tab = tab === 'cards' ? 'cards' : 'addresses';
    addresses.hidden = C.tab !== 'addresses';
    cardsEl.hidden = mineEl.hidden = C.tab !== 'cards';
    for (const b of tabs.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === C.tab));
    const sub = document.querySelector('.hero .sub');
    if (sub) { SUB.addresses ??= sub.textContent; sub.textContent = C.tab === 'cards' ? SUB.cards : SUB.addresses; }
    if (push) history.replaceState(null, '', C.tab === 'cards' ? '#zombis' : location.pathname + location.search);
    if (C.tab === 'cards') { if (!C.loaded && !C.failed) readShelf(); readRanks(); render(); renderMine(); if (W.account && !C.mine && !C.scanning) scanMine(); }
  }
  tabs.hidden = false;
  tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); });
  addEventListener('hashchange', () => show(/^#zombis?$/i.test(location.hash) ? 'cards' : 'addresses', false));

  // ── saying things ──
  // a new note is brought into view; a redraw only puts the note back where it was, without moving the page
  const say = (text, bad = false) => { C.note = text; C.bad = bad; paintNote(!!text); };
  // a press elsewhere closes a buy panel open for another card, so what that press says has its place
  const pressed = (id) => { if (C.pick && C.pick !== id) C.pick = null; if (C.noteAt !== id) { C.noteAt = id; C.note = ''; C.bad = false; render(true); renderMine(); } };
  function paintNote(scroll = false) {
    const el = $('#cnote');
    if (el) { el.innerHTML = C.note; el.classList.toggle('bad', C.bad); if (scroll && C.note) el.scrollIntoView?.({ block: 'nearest' }); }
  }
  const NOTE = '<p class="cnote" id="cnote" role="status"></p>';
  // a connect that did not connect says so here (the page's own note is on the other tab)
  async function connectHere() { await conn.connect(); if (!W.account) say('No wallet connected. Open your wallet, or pick one in the sheet, and try again.', true); return !!W.account; }

  // ── reading the shelf ──
  async function logsBetween(address, topics, from, to) {
    try { return await rpc('eth_getLogs', [{ address, fromBlock: hex(from), toBlock: hex(to), topics }]); }
    catch (e) {
      if (to - from < 100) throw e;                        // a node that will not give a long range gives a short one (some cap ranges at 100 blocks)
      const mid = Math.floor((from + to) / 2);
      return [...await logsBetween(address, topics, from, mid), ...await logsBetween(address, topics, mid + 1, to)];
    }
  }
  const SETTLE = 12, kept = { to: CARDS_FROM_BLOCK - 1, logs: [] };
  let shelfGen = 0;
  async function readShelf() {
    if (!SHOP) { C.loaded = true; render(); return; }
    const gen = ++shelfGen;                               // one shelf at a time: a read that started earlier and ends later is dropped
    try {
      const head = Number(BigInt(await rpc('eth_blockNumber', []))), settled = head - SETTLE, at = (l) => Number(BigInt(l.blockNumber));
      const fresh = kept.to < head ? await logsBetween(SHOP, [Object.values(CARD_TOPICS)], kept.to + 1, head) : [];
      if (settled > kept.to) { kept.logs.push(...fresh.filter((l) => at(l) <= settled)); kept.to = settled; }
      const folded = foldCards([...kept.logs, ...fresh.filter((l) => at(l) > kept.to)]);
      const good = await stillGood(folded);
      if (gen !== shelfGen) return;
      // listings this page just posted stay shown until a node has them
      const local = C.list.filter((x) => x.local && !good.some((y) => y.id === x.id) && x.listing.expiry >= BigInt(Math.floor(Date.now() / 1000)));
      C.list = [...good, ...local];
      C.loaded = true; C.failed = false;
      if (C.pick && !C.list.some((x) => x.id === C.pick) && !C.busy) { C.pick = null; C.noteAt = 'shelf'; C.note = 'That card just sold or was taken off sale.'; C.bad = true; }
    } catch { if (gen !== shelfGen) return; C.failed = !C.loaded; }
    render(); renderMine();
    for (const x of C.list) wantArt(x.listing.collection, x.listing.tokenId);
  }
  // each listing against its collection and the shop, in one read: still the seller's card, the shop still approved, not sold or called back
  async function stillGood(list) {
    if (!list.length) return [];
    const calls = list.flatMap((x) => [{ to: x.listing.collection, data: ownerOfData(x.listing.tokenId) }, { to: x.listing.collection, data: isApprovedForAllData(x.listing.seller, SHOP) }, { to: SHOP, data: doneData(x.id) }]);
    const out = [];
    for (let i = 0; i < calls.length; i += 300) out.push(...decodeBatch(await call(MULTICALL3, encodeBatch(calls.slice(i, i + 300))), Math.min(300, calls.length - i)));
    return list.filter((x, i) => sameAddress(decodeAddress(out[3 * i]), x.listing.seller) && decodeBool(out[3 * i + 1]) === true && decodeBool(out[3 * i + 2]) === false);
  }

  // ── rarity: each group's OpenRarity ranks, read once (and again after ten minutes) ──
  async function readRanks() {
    if (Date.now() - C.ranksAt < 10 * 60e3) return;
    C.ranksAt = Date.now();
    await Promise.all(RARITY_GROUPS.map(async (g) => {
      try { const j = await (await fetch(`${RARITY_API}?group=${g}`, { signal: AbortSignal.timeout(10000) })).json(); if (j?.ok && j.ranks) C.ranks[g] = { n: Number(j.n), ranks: j.ranks }; } catch { /* the shelf shows without ranks */ }
    }));
    render(); renderMine();
  }
  const rankOf = (collection, id) => { const g = C.ranks[kindOf(collection, id)]; const r = g?.ranks?.[String(BigInt(id))]; return r ? { r: Number(r), n: g.n } : null; };
  const rankLine = (collection, id) => { const k = rankOf(collection, id); return k ? `<small class="rank" title="Rarity rank, as OpenSea ranks cards (OpenRarity): 1 is the rarest">Rank ${k.r.toLocaleString('en-US')} of ${k.n.toLocaleString('en-US')}</small>` : ''; };

  // ── art: each card's own tokenURI, read once and kept ──
  const artQueue = []; let artBusy = 0;
  function wantArt(collection, id) {
    const k = keyOf(collection, id);
    if (art.has(k)) return;
    art.set(k, 'wait'); artQueue.push({ collection, id, k }); pumpArt();
  }
  function pumpArt() {
    while (artBusy < 4 && artQueue.length) {
      const { collection, id, k } = artQueue.shift(); artBusy++;
      call(collection, tokenURIData(id)).then((r) => parseTokenUri(decodeString(r)), () => undefined).then((m) => {
        // a read that failed is forgotten, so the next drawing asks again; a card with no art is kept as none
        if (m === undefined) art.delete(k); else art.set(k, m);
        artBusy--; paintArt(k); pumpArt();
      });
    }
  }
  function paintArt(k) {
    const m = art.get(k);
    for (const img of document.querySelectorAll(`[data-art="${k}"]`)) {
      if (m && m.image && img.tagName === 'IMG') { img.src = m.image; img.classList.remove('wait'); }
      else if (m !== 'wait') img.classList.remove('wait');
    }
  }
  const artTag = (collection, id) => {
    const k = keyOf(collection, id), m = art.get(k), name = esc(cardName(collection, id));
    return m && m !== 'wait' && m.image ? `<img class="art" data-art="${esc(k)}" alt="${name}" src="${esc(m.image)}" loading="lazy" decoding="async">`
      : `<img class="art wait" data-art="${esc(k)}" alt="${name}">`;
  };

  // ── dollars ──
  const usdOf = (wei, perUnit) => (perUnit > 0 ? usdText((Number(BigInt(wei)) / 1e18) * perUnit) : '');
  const tacUsd = () => prices()?.tacUsd || null, ethUsd = () => prices()?.ethUsd || null;

  // ── drawing the shelf ──
  // `force`: a redraw the person asked for. A refresh does not redraw the buy panel under someone typing in it or choosing how to pay.
  function render(force = false) {
    if (!force && C.pick && !C.busy && $('#buyform')?.contains(document.activeElement)) return;
    if (!SHOP) {
      cardsEl.innerHTML = `<h2>Zombis and zOrgz</h2>
        <p class="empty">Buy and sell Project Zombi cards, Zorgified Zombis and zOrgz with TAC or ETH, one transaction for the buyer, the card straight from the seller's wallet.</p>
        <p class="note">The shop opens once its contract has had an outside review. Your own cards are below already.</p>`;
      return;
    }
    if (!C.loaded) { cardsEl.innerHTML = `<h2>Zombis and zOrgz</h2><p class="empty">${C.failed ? 'The shelf could not be read. <button class="linkbtn" type="button" id="cagain">Try again</button>' : 'Reading the shelf…'}</p>`; return; }
    const ethPerTac = tacUsd() && ethUsd() ? tacUsd() / ethUsd() : null;
    const byPrice = sortCards(C.list, { ethPerTac });
    // rarest first: by rank as a share of its group (Zombis, Zorgified and zOrgz are ranked apart), the cheaper first among equals
    const sorted = C.sort === 'rare' ? [...byPrice].sort((a, b) => { const x = rankOf(a.listing.collection, a.listing.tokenId), y = rankOf(b.listing.collection, b.listing.tokenId); return rarityShare(x?.r, x?.n) - rarityShare(y?.r, y?.n); }) : byPrice;
    const list = filterCards(sorted, C.kind);
    const counts = Object.fromEntries(KINDS.map(([k]) => [k, filterCards(C.list, k).length]));
    const chips = KINDS.map(([k, label]) => `<button class="kc" type="button" data-kind="${k}" aria-pressed="${C.kind === k}">${esc(label)} <small>${counts[k]}</small></button>`).join('');
    const done = C.done ? `<div class="bought" id="bought" tabindex="-1"><p>${C.done.pending
      ? `<b>Paid for ${esc(C.done.name)}</b> from your private tETH. The relay is handing it over to <code>${esc(C.done.to)}</code>; you can leave this page.`
      : `<b>Yours: ${esc(C.done.name)}</b>${C.done.private ? ', paid from your private tETH' : ''}. It went to <code>${esc(C.done.to)}</code>.${txLink(C.done.hash)}`}</p></div>` : '';
    const tiles = list.map((x) => tile(x)).join('');
    const panel = buyPanel();
    cardsEl.innerHTML = `<h2>Zombis and zOrgz</h2>${done}
      <div class="filters"><div class="kcs" role="group" aria-label="Show">${chips}</div>
        <div class="kcs" role="group" aria-label="Sort">${[['cheap', 'Cheapest first'], ['rare', 'Rarest first']].map(([k, t]) => `<button class="kc" type="button" data-sort="${k}" aria-pressed="${C.sort === k}">${t}</button>`).join('')}</div></div>
      ${C.list.length ? `<ul class="cards">${tiles || '<li class="empty">None of these for sale right now.</li>'}</ul>` : '<p class="empty">Nothing for sale right now. Holders list from <b>Your cards</b> below.</p>'}
      ${panel}
      ${!panel && C.noteAt && C.noteAt !== 'sell' && !list.some((x) => x.id === C.noteAt) ? NOTE : ''}
      <p class="note">Each sale pays the seller 99% and the shop keeps 1%. The card moves from the seller's wallet in the same transaction as the payment, or nothing moves.</p>`;
    paintNote();
  }
  // a price as a line: the amount, its mark and its dollars
  const full = (wei) => amountText(wei, 8);              // a price is shown whole: a seller can name eight decimals
  const priceLine = (wei, eth) => `<span class="cprice">${eth ? ETH_MARK : TAC_MARK}${esc(full(wei))} ${eth ? 'ETH' : 'TAC'}${usdOf(wei, eth ? ethUsd() : tacUsd()) ? `<em class="usd">${esc(usdOf(wei, eth ? ethUsd() : tacUsd()))}</em>` : ''}</span>`;
  function tile(x) {
    const L = x.listing, busy = C.busy === x.id, mine = sameAddress(L.seller, W.account), off = !!C.busy;
    const prices = `${L.priceTac > 0n ? priceLine(L.priceTac, false) : ''}${L.priceEth > 0n ? priceLine(L.priceEth, true) : ''}`;
    return `<li class="card${busy || C.pick === x.id ? ' busy' : ''}" data-id="${x.id}">
      <a class="artlink" href="${esc(cardUrl(L.collection, L.tokenId))}" target="_blank" rel="noopener noreferrer">${artTag(L.collection, L.tokenId)}</a>
      <div class="cname"><b>${esc(cardName(L.collection, L.tokenId))}</b>${rankLine(L.collection, L.tokenId)}<small>${esc(untilText(L.expiry))}${mine ? ' · yours' : ''}</small></div>
      <div class="cprices">${prices}</div>
      <div class="cbuy">${mine ? `<button class="btn ghost" type="button" data-call="${x.id}" ${off ? 'disabled' : ''}>Take it off sale</button>` : `<button class="btn ghost" type="button" data-pick="${x.id}" aria-expanded="${C.pick === x.id}" ${off ? 'disabled' : ''}>Buy</button>`}</div>
      ${C.noteAt === x.id && C.pick !== x.id ? NOTE : ''}
    </li>`;
  }
  // The ways a card can be paid for: privately from tETH when it has an ETH price (the default), ETH from the wallet, TAC from the wallet.
  const zapOn = () => !!CARD_ZAP;
  const waysOf = (L) => [...(L.priceEth > 0n ? [['eth', 'ETH from your wallet', 'One transaction.'],
      ['private', 'Privately, from your tETH', 'Needs tETH in your Tacit wallet and a small relay fee. Nobody can tie the card to your balance; the proof takes a few minutes.']] : []),
    ...(L.priceTac > 0n ? [['tac', 'TAC from your wallet', 'One transaction, a permit signed first.']] : []),
    // a card priced in TAC alone can still be paid with ETH: the ETH buys the TAC on the pool and the TAC pays for the card
    ...(L.priceTac > 0n && L.priceEth === 0n && quoteEthToTac ? [['ethswap', 'ETH, swapped to TAC', zapOn()
      ? 'Your ETH buys the TAC on the pool and pays for the card in one transaction.'
      : 'Your ETH buys the TAC on the pool, then pays for the card. A permit is signed first; one confirmation in a wallet that sends calls together, two otherwise.']] : [])];
  function buyPanel() {
    const x = C.pick && C.list.find((y) => y.id === C.pick);
    if (!x) return '';
    const L = x.listing, ways = waysOf(L), way = ways.some(([k]) => k === C.way) ? C.way : ways[0]?.[0];
    const price = way === 'tac' || way === 'ethswap' ? L.priceTac : L.priceEth, priv = way === 'private';
    const { go, toHint, ph } = panelWords(L, way);
    void priv; void price;
    return `<form class="sellform buyform" id="buyform" novalidate>
      <h3 tabindex="-1">Buy ${esc(cardName(L.collection, L.tokenId))}</h3>
      <div class="payways" role="radiogroup" aria-label="Pay with">${ways.map(([k, t, sub]) => `<label class="way"><input type="radio" name="way" value="${k}" ${k === way ? 'checked' : ''}><span><b>${esc(t)}</b><small>${esc(sub)}</small></span></label>`).join('')}</div>
      <label class="to"><span>Send it to <small id="ctohint">(${esc(toHint)})</small></span><input id="cto" inputmode="text" autocomplete="off" spellcheck="false" placeholder="${esc(ph)}" value="${esc(C.to)}"></label>
      <button class="btn" type="submit" id="paygo" ${C.busy ? 'disabled' : ''}>${esc(go)}</button>
      <button class="linkbtn" type="button" id="buycancel">Not now</button>
      ${C.noteAt === x.id ? NOTE : ''}
    </form>`;
  }
  // what the panel says for a way to pay: the button, the recipient hint and its placeholder (a private buy is never defaulted to a wallet of this page's)
  function panelWords(L, way) {
    const price = way === 'tac' || way === 'ethswap' ? L.priceTac : L.priceEth, priv = way === 'private';
    const go = priv ? `Pay ${full(price)} ETH privately` : way === 'ethswap' ? `Pay with ETH for ${full(price)} TAC` : `Pay ${full(price)} ${way === 'tac' ? 'TAC' : 'ETH'}`;
    const toHint = priv ? 'an address you do not use anywhere else, so the card cannot be tied back to you' : 'your wallet if left empty; a fresh address keeps the card apart from it';
    return { go, toHint, ph: priv ? '0x…' : W.account || '0x…' };
  }
  cardsEl.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.id === 'cagain') { C.failed = false; render(); readShelf(); }
    else if (t.dataset.kind) { C.kind = t.dataset.kind; render(true); }
    else if (t.dataset.sort) { C.sort = t.dataset.sort; render(true); }
    else if (t.dataset.pick) {
      if (!C.busy) {
        C.pick = C.pick === t.dataset.pick ? null : t.dataset.pick; C.way = null; C.to = ''; C.noteAt = null; C.note = '';
        render(true);
        // the panel opened is where the keyboard goes
        setTimeout(() => { const h = $('#buyform h3'); h?.scrollIntoView?.({ block: 'nearest' }); h?.focus?.({ preventScroll: true }); }, 0);
      }
    }
    else if (t.id === 'buycancel') { if (!C.busy) { const id = C.pick; C.pick = null; C.noteAt = null; render(true); $(`[data-pick="${id}"]`)?.focus?.(); } }
    else if (t.dataset.call) callBack(t.dataset.call);
  });
  cardsEl.addEventListener('input', (e) => { if (e.target.id === 'cto') C.to = e.target.value.trim(); });
  // A new way to pay starts with an empty address (one typed for a public buy, tied on chain to this wallet, is never carried into a private one). The panel is
  // changed where it stands, so the keyboard stays on the choice.
  cardsEl.addEventListener('change', (e) => {
    if (e.target.name !== 'way') return;
    C.way = e.target.value; C.to = '';
    const x = C.list.find((y) => y.id === C.pick);
    if (!x) return;
    const w = panelWords(x.listing, C.way), to = $('#cto');
    $('#paygo').textContent = w.go; $('#ctohint').textContent = `(${w.toHint})`;
    if (to) { to.value = ''; to.placeholder = w.ph; }
  });
  cardsEl.addEventListener('submit', (e) => {
    e.preventDefault();
    const x = C.pick && C.list.find((y) => y.id === C.pick);
    if (!x) return;
    const ways = waysOf(x.listing), way = ways.some(([k]) => k === C.way) ? C.way : ways[0]?.[0];
    if (way === 'private') buyPrivately(x.id); else if (way === 'ethswap') buyWithEthSwap(x.id); else buy(x.id, way === 'eth');
  });

  // ── a private buy: from shielded tETH, through an order's box (shop/cards-private.js) ──
  const priv = makePrivateBuy({ conn, rpc, esc });
  async function buyPrivately(id) {
    const x = C.list.find((y) => y.id === id);
    if (!x || C.busy) return;
    pressed(id);
    const to = C.to.trim();
    C.busy = id; C.done = null; render(); renderMine();
    try {
      const [good] = SHOP ? await stillGood([x]) : [null];
      if (!good) { say('That one is gone: sold, called back, or no longer in the seller\'s wallet. The shelf is updated.', true); C.list = C.list.filter((y) => y.id !== id); return; }
      const r = await priv.buy({ x, shop: SHOP, to, say });
      // paid: the tab is free again while the relay hands the card over, and the banner says when it has
      const done = C.done = { name: cardName(x.listing.collection, x.listing.tokenId), to: r.recipient, hash: null, private: true, pending: true };
      C.pick = null; C.noteAt = null; C.to = ''; say('');
      C.list = C.list.filter((y) => y.id !== id);
      r.arrived.then((ok) => { if (C.done === done) { done.pending = false; if (!ok) C.done = { ...done, late: true }; render(true); } });
      setTimeout(() => $('#bought')?.scrollIntoView?.({ block: 'nearest' }), 0);
    } catch (e) {
      say(e?.html ? e.message : esc(e?.message || 'It did not go through.'), !e?.quiet);
    } finally { C.busy = null; render(); renderMine(); readShelf(); }
  }

  // ── buying ──
  async function buy(id, eth) {
    const x = C.list.find((y) => y.id === id);
    if (!x || C.busy) return;
    pressed(id);
    if (!W.account) { await connectHere(); return; }
    const to = (C.to || W.account).trim(), L = x.listing, price = eth ? L.priceEth : L.priceTac;
    if (!isAddress(to) || sameAddress(to, SHOP) || sameAddress(to, L.collection) || sameAddress(to, TAC)) { say('Name an address for the card: a wallet, not the shop, the collection or TAC.', true); return; }
    C.busy = id; C.done = null; render(); renderMine(); say('Checking it is still for sale.');
    let hash = null;
    try {
      const [good] = await stillGood([x]);
      if (!good) { say('That one is gone: sold, called back, or no longer in the seller\'s wallet. The shelf is updated.', true); C.list = C.list.filter((y) => y.id !== id); return; }
      const who = W.account;
      let data, value = 0n;
      if (eth) {
        const bal = BigInt(await rpc('eth_getBalance', [who, 'latest']));
        if (bal <= price) { say(`You hold ${esc(full(bal))} ETH. This one costs ${esc(full(price))} ETH, and the network fee comes on top.`, true); return; }
        data = buyData(L, x.sig, to); value = price;
      } else {
        const bal = decodeWord(await call(TAC, balanceOfData(who)));
        if (bal === null || bal < price) { say(`You hold ${bal === null ? 'no readable' : esc(full(bal))} TAC. This one costs ${esc(full(price))} TAC. <a href="/?from=ETH&amp;to=TAC">Buy TAC</a>`, true); return; }
        if ((decodeWord(await call(TAC, allowanceData(who, SHOP))) ?? 0n) >= price) data = buyWithTacData(L, x.sig, to);
        else {
          const nonce = decodeWord(await call(TAC, noncesData(who))), deadline = Math.floor(Date.now() / 1000) + 20 * 60;
          if (nonce === null) throw new Error('TAC did not answer. Try again in a moment.');
          say('Sign the TAC permit in your wallet. It lets the shop take this price and nothing more.');
          try { data = buyWithTacData(L, x.sig, to, { deadline, ...await conn.wallet.signPermit({ token: TAC, name: TAC_NAME, spender: SHOP, value: price, deadline, nonce, owner: who }) }); }
          catch (e) {
            if (e?.userStopped || e?.code === 4001 || /account changed/i.test(e?.message || '')) throw e;
            say('Your wallet cannot sign a permit. Approve this price for the shop in your wallet.');
            const r = await conn.wallet.receipt(await conn.wallet.sendTx({ to: TAC, data: approveData(SHOP, price), from: who }));
            if (r.status !== '0x1') throw new Error('The approval did not go through.');
            data = buyWithTacData(L, x.sig, to);
          }
        }
      }
      say('Checking the purchase before it is sent.');
      try { await rpc('eth_call', [{ from: who, to: SHOP, data, ...(value ? { value: hex(value) } : {}) }, 'latest']); }
      catch (e) {
        if (!e?.revert) throw new Error('Could not reach the network to check this. Nothing was sent.');
        say(`${esc(cardRefusal(e.data) || 'The shop would refuse this.')} Nothing was sent.`, true); readShelf(); return;
      }
      say('Confirm the purchase in your wallet.');
      hash = await conn.wallet.sendTx({ to: SHOP, data, value, from: who });
      say('Sent. Waiting for it to be confirmed.');
      const r = await conn.wallet.receipt(hash);
      if (r.status !== '0x1') { say(`It did not go through, and nothing was taken.${txLink(hash)}`, true); return; }
      C.done = { name: cardName(L.collection, L.tokenId), to, hash }; C.pick = null; C.noteAt = null; C.to = ''; say('');
      C.list = C.list.filter((y) => y.id !== id);
      if (sameAddress(to, who) && Array.isArray(C.mine)) C.mine = [{ collection: L.collection, tokenId: L.tokenId }, ...C.mine];
      setTimeout(() => $('#bought')?.scrollIntoView?.({ block: 'nearest' }), 0);
    } catch (e) {
      if (hash) say(`Sent, not confirmed yet.${txLink(hash)} Check it there before buying again.`, true);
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
    const L = x.listing, price = L.priceTac, who = W.account, to = (C.to || who).trim();
    if (!isAddress(to) || sameAddress(to, SHOP) || sameAddress(to, L.collection) || sameAddress(to, TAC) || (CARD_ZAP && sameAddress(to, CARD_ZAP))) { say('Name an address for the card: a wallet, not the shop, the collection or TAC.', true); return; }
    C.busy = id; C.done = null; render(true); renderMine(); say('Checking it is still for sale.');
    let hash = null, swapped = false;
    try {
      const [good] = await stillGood([x]);
      if (!good) { say('That one is gone: sold, taken off sale, or no longer in the seller\'s wallet. The shelf is updated.', true); C.list = C.list.filter((y) => y.id !== id); return; }
      const deadline = Math.floor(Date.now() / 1000) + 20 * 60, zap = CARD_ZAP;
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
        say(`Confirm in your wallet: about ${esc(amountText(q.amountIn, 6))} ETH${esc(dollars)}, swapped into ${esc(full(price))} TAC and spent on this card in one transaction. Anything left comes back.`);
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
        try { permit = { deadline, ...await conn.wallet.signPermit({ token: TAC, name: TAC_NAME, spender: SHOP, value: price, deadline, nonce, owner: who }) }; }
        catch (e) { if (e?.userStopped || e?.code === 4001 || /account changed/i.test(e?.message || '')) throw e; permit = null; }
        const buyCall = { to: SHOP, data: permit ? buyWithTacData(L, x.sig, to, permit) : buyWithTacData(L, x.sig, to) };
        const swapCall = { to: q.tx.to, data: q.tx.data, value: q.amountIn };
        if (await conn.wallet.canBatch().catch(() => false)) {
          const calls = permit ? [swapCall, buyCall] : [swapCall, { to: TAC, data: approveData(SHOP, price) }, buyCall];
          say(`Confirm in your wallet: about ${esc(amountText(q.amountIn, 6))} ETH${esc(dollars)} swapped into ${esc(full(price))} TAC and spent on this card, as one.`);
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
            r = await conn.wallet.receipt(await conn.wallet.sendTx({ to: TAC, data: approveData(SHOP, price), from: who }));
            if (r.status !== '0x1') throw new Error('The approval did not go through.');
          }
          try { await rpc('eth_call', [{ from: who, to: SHOP, data: buyCall.data }, 'latest']); }
          catch (e) { if (e?.revert) { say(`${esc(cardRefusal(e.data) || 'The shop would refuse this now.')} The swap went through: the TAC is in your wallet.`, true); readShelf(); return; } }
          say(`Confirm the purchase in your wallet (${steps} of ${steps}).`);
          hash = await conn.wallet.sendTx({ to: SHOP, data: buyCall.data, from: who });
          r = await conn.wallet.receipt(hash);
          if (r.status !== '0x1') { say(`The purchase did not go through. The swap did: the TAC is in your wallet, and you can buy with it.${txLink(hash)}`, true); return; }
        }
      }
      C.done = { name: cardName(L.collection, L.tokenId), to, hash }; C.pick = null; C.noteAt = null; C.to = ''; say('');
      C.list = C.list.filter((y) => y.id !== id);
      if (sameAddress(to, who) && Array.isArray(C.mine)) C.mine = [{ collection: L.collection, tokenId: L.tokenId }, ...C.mine];
      setTimeout(() => $('#bought')?.scrollIntoView?.({ block: 'nearest' }), 0);
    } catch (e) {
      // what actually happened: sent and not yet confirmed, or the swap done and the buy not
      if (hash) say(`Sent, not confirmed yet.${txLink(hash)} Check it there before buying again.`, true);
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
      say('Confirm in your wallet. This takes the listing off sale for good; the card never left your wallet.');
      hash = await conn.wallet.sendTx({ to: SHOP, data: cancelData(x.listing), from: W.account });
      const r = await conn.wallet.receipt(hash);
      if (r.status !== '0x1') { say(`It did not go through.${txLink(hash)}`, true); return; }
      C.list = C.list.filter((y) => y.id !== id); C.noteAt = null; say('');
    } catch (e) { say(hash ? `Sent, not confirmed yet.${txLink(hash)}` : esc(e?.message || 'It did not go through.'), true); }
    finally { C.busy = null; render(); renderMine(); readShelf(); }
  }

  // ── your cards ──
  // Each collection's balanceOf first (a wallet with none of a collection costs nothing more); then its ids, asked of their owners 250 at a time through Multicall3 (a
  // burned Zombi answers nothing), stopping once as many are found as the balance says. Zorgified ids (from the transmutations) are asked first.
  // our node's index first (tacit-api /nft/holdings): one read for the wallet's cards, checked against the collections in one more; the scan below only when it does not answer
  async function fromIndex(who) {
    try {
      const r = await fetch(`${HOLDINGS_API}?owner=${who.toLowerCase()}`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const j = await r.json();
      if (!Array.isArray(j?.cards)) return null;
      const cards = j.cards.filter((c) => collectionOf(c.collection) && /^\d+$/.test(String(c.tokenId))).map((c) => ({ collection: c.collection, tokenId: BigInt(c.tokenId) }));
      if (!cards.length) return [];
      // the index is a few blocks behind the chain: each card is checked against its collection now
      const out = decodeBatch(await call(MULTICALL3, encodeBatch(cards.map((c) => ({ to: c.collection, data: ownerOfData(c.tokenId) })))), cards.length);
      return cards.filter((c, i) => sameAddress(decodeAddress(out[i]), who));
    } catch { return null; }
  }
  async function scanMine() {
    const who = W.account;
    if (!who) return;
    // a newer scan (another account) makes this one stop where it is
    const gen = ++C.scanGen;
    const stale = () => gen !== C.scanGen || !sameAddress(W.account, who);
    C.scanning = true; C.scanFor = who; C.mine = null; C.scanDone = 0; C.scanAll = 0; renderMine();
    try {
      const indexed = await fromIndex(who);
      if (stale()) return;
      if (indexed) { C.mine = indexed; for (const m of indexed) wantArt(m.collection, m.tokenId); return; }
      const want = await Promise.all(COLLECTIONS.map((c) => call(c.address, nftBalanceData(who)).then(decodeWord)));
      if (want.some((n) => n === null)) throw new Error('unread');
      const head = want[COLLECTIONS.findIndex((c) => c.address === ZOMBI)] > 0n ? Number(BigInt(await rpc('eth_blockNumber', []))) : 0;
      // the Zorgified ids (from the transmutations); a node that cannot give the log only makes the scan longer: every hybrid id is then asked for
      const hy = head ? await logsBetween(ZOMBI, [TRANSMUTED], ZOMBI_FROM_BLOCK, head).then(hybridIds, () => Array.from({ length: 10000 }, (_, i) => 1000000n + BigInt(i))) : [];
      const found = [];
      C.scanAll = COLLECTIONS.reduce((s, c, i) => s + (want[i] > 0n ? scanIds(c.address, hy).length : 0), 0);
      for (const [ci, c] of COLLECTIONS.entries()) {
        if (!(want[ci] > 0n)) continue;
        const ids = scanIds(c.address, hy);
        let mineHere = 0n;
        for (let i = 0; i < ids.length && mineHere < want[ci]; i += 250) {
          if (stale()) return;
          const part = ids.slice(i, i + 250);
          const out = decodeBatch(await call(MULTICALL3, encodeBatch(part.map((id) => ({ to: c.address, data: ownerOfData(id) })))), part.length);
          part.forEach((id, k) => { if (sameAddress(decodeAddress(out[k]), who)) { found.push({ collection: c.address, tokenId: id }); mineHere++; } });
          C.scanDone += part.length; renderMine();
        }
      }
      if (stale()) return;
      C.mine = found;
      for (const m of found) wantArt(m.collection, m.tokenId);
    } catch { if (!stale()) C.mine = 'failed'; }
    finally { if (gen === C.scanGen) { C.scanning = false; renderMine(); } }
  }
  function myListing(m) { return C.list.find((x) => sameAddress(x.listing.seller, W.account) && sameAddress(x.listing.collection, m.collection) && x.listing.tokenId === BigInt(m.tokenId)) || null; }
  function renderMine() {
    if (C.tab !== 'cards') return;
    // a refresh never redraws the sell form under someone typing in it (the field would lose its focus and caret)
    if (C.sell && !C.busy && $('#sellform')?.contains(document.activeElement)) return;
    if (!W.account) { mineEl.innerHTML = `<h2>Your cards</h2><p class="empty">Connect a wallet to see the Zombis and zOrgz it holds and sell them here.</p><button class="btn ghost" type="button" id="mconnect">Connect a wallet</button>`; return; }
    if (C.scanning || !C.mine) { mineEl.innerHTML = `<h2>Your cards</h2><p class="empty">Finding your Zombis and zOrgz… ${C.scanAll ? `${Math.floor((100 * C.scanDone) / C.scanAll)}%` : ''}</p>${C.noteAt === 'sell' ? NOTE : ''}`; paintNote(); return; }
    if (C.mine === 'failed') { mineEl.innerHTML = `<h2>Your cards</h2><p class="empty">Your cards could not be read. <button class="linkbtn" type="button" id="mscan">Try again</button></p>`; return; }
    if (!C.mine.length) { mineEl.innerHTML = `<h2>Your cards</h2><p class="empty">This wallet holds no Zombi or zOrg.${C.list.length ? ' The shelf above has some.' : ''}</p>`; return; }
    const tiles = C.mine.map((m) => {
      const k = keyOf(m.collection, m.tokenId), l = myListing(m), off = !!C.busy || !SHOP;
      const status = l ? `${l.listing.priceTac > 0n ? `${esc(full(l.listing.priceTac))} TAC` : ''}${l.listing.priceTac > 0n && l.listing.priceEth > 0n ? ' or ' : ''}${l.listing.priceEth > 0n ? `${esc(full(l.listing.priceEth))} ETH` : ''} · ${esc(untilText(l.listing.expiry))}` : 'Not listed';
      return `<li class="card${C.sell === k ? ' open' : ''}" data-k="${esc(k)}">
        ${artTag(m.collection, m.tokenId)}
        <div class="cname"><b>${esc(cardName(m.collection, m.tokenId))}</b>${rankLine(m.collection, m.tokenId)}<small>${status}</small></div>
        <div class="cbuy"><button class="btn ghost" type="button" data-sell="${esc(k)}" ${off ? 'disabled' : ''}>${l ? 'Change price' : 'Sell'}</button></div>
      </li>`;
    }).join('');
    // what a listing ended with stays said under the cards once its form has closed
    const after = C.noteAt === 'sell' && !sellForm() ? NOTE : '';
    mineEl.innerHTML = `<h2>Your cards</h2><ul class="cards">${tiles}</ul>${sellForm()}${after}${!SHOP ? '<p class="note">Selling opens with the shop.</p>' : ''}`;
    paintNote();
  }
  // A price in one currency, worth in the other and in dollars, at the prices the page reads (the Precision pool and Chainlink): -> { text, fill } or null.
  // `fill` is the other currency's amount, rounded to what a price can say, to put in its field.
  function convert(field, wei) {
    const t = tacUsd(), e = ethUsd();
    if (!wei || !(t > 0) || !(e > 0)) return null;
    const amount = Number(wei) / 1e18, usd = amount * (field === 'tac' ? t : e);
    const other = field === 'tac' ? usd / e : usd / t;
    const dp = field === 'tac' ? (other >= 1 ? 4 : 6) : (other >= 100 ? 0 : other >= 1 ? 2 : 4);
    const fill = other.toFixed(dp).replace(/\.?0+$/, '');
    return { text: `≈ ${Number(fill).toLocaleString('en-US', { maximumFractionDigits: dp })} ${field === 'tac' ? 'ETH' : 'TAC'} · ${usdText(usd)}`, fill };
  }
  const convHtml = (field, wei) => { const c = convert(field, wei); return c ? `${esc(c.text)} <button class="linkbtn" type="button" data-fill="${field === 'tac' ? 'eth' : 'tac'}" data-value="${esc(c.fill)}">use it for ${field === 'tac' ? 'ETH' : 'TAC'}</button>` : ''; };
  // what the seller is told while typing: the price as read, in full, and what they get after the fee
  function sumText(tac, eth, bad) {
    if (bad) return 'A price is a positive amount with at most eight decimals (write 1000, or 1,000.00, for a thousand).';
    const asRead = [tac ? `${full(tac)} TAC` : '', eth ? `${full(eth)} ETH` : ''].filter(Boolean).join(' or ');
    const gets = [tac ? `${full(sellerGets(tac))} TAC` : '', eth ? `${full(sellerGets(eth))} ETH` : ''].filter(Boolean).join(' or ');
    return asRead ? `Listed at ${asRead}. You get ${gets} when it sells, paid to this wallet (the shop keeps 1%). The card stays in your wallet until then.` : 'Name a price in TAC, ETH or both.';
  }
  function sellForm() {
    if (!C.sell) return '';
    const m = C.mine?.find((y) => keyOf(y.collection, y.tokenId) === C.sell);
    if (!m) return '';
    const tac = parsePrice(C.form.tac), eth = parsePrice(C.form.eth), l = myListing(m);
    const bad = (C.form.tac && !tac) || (C.form.eth && !eth);
    return `<form class="sellform" id="sellform" novalidate>
      <h3>Sell ${esc(cardName(m.collection, m.tokenId))}</h3>
      <label class="to"><span>Price in TAC</span><input name="tac" inputmode="decimal" autocomplete="off" placeholder="e.g. 50" value="${esc(C.form.tac)}"></label>
      <p class="conv" id="conv-tac" aria-live="polite">${convHtml('tac', tac)}</p>
      <label class="to"><span>Price in ETH <small>(either or both)</small></span><input name="eth" inputmode="decimal" autocomplete="off" placeholder="e.g. 0.02" value="${esc(C.form.eth)}"></label>
      <p class="conv" id="conv-eth" aria-live="polite">${convHtml('eth', eth)}</p>
      <label class="to"><span>On the shelf for</span><span class="sel"><select name="days">${LASTS.map(([d, t]) => `<option value="${d}" ${Number(C.form.days) === d ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></span></label>
      <p class="hint" id="sellsum">${sumText(tac, eth, bad)}</p>
      ${l ? '<p class="hint">The old price is taken off sale in the same step (one more transaction, unless your wallet sends calls together), and the new one is on the shelf for the time chosen, from now.</p>' : ''}
      <button class="btn" type="submit" ${C.busy || bad || !(tac || eth) ? 'disabled' : ''}>${l ? 'List at the new price' : 'List it'}</button>
      <button class="linkbtn" type="button" id="sellcancel">Not now</button>
      ${C.noteAt === 'sell' ? NOTE : ''}
    </form>`;
  }
  mineEl.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.id === 'mconnect') connectHere();
    else if (t.id === 'mscan') scanMine();
    else if (t.id === 'sellcancel') { C.sell = null; C.noteAt = null; renderMine(); }
    else if (t.dataset.fill) {
      // the converted amount into the other field, as if typed there
      const f = $(`#sellform [name=${t.dataset.fill}]`);
      if (f) { f.value = t.dataset.value; f.dispatchEvent(new Event('input', { bubbles: true })); f.focus(); }
    }
    else if (t.dataset.sell) {
      C.sell = C.sell === t.dataset.sell ? null : t.dataset.sell; C.noteAt = null; C.note = '';
      const m = C.mine?.find((y) => keyOf(y.collection, y.tokenId) === C.sell), l = m && myListing(m);
      C.form = { tac: l?.listing.priceTac ? amountText(l.listing.priceTac, 8).replace(/,/g, '') : '', eth: l?.listing.priceEth ? amountText(l.listing.priceEth, 8).replace(/,/g, '') : '', days: C.form.days || 7 };
      renderMine();
      setTimeout(() => $('#sellform')?.scrollIntoView?.({ block: 'nearest' }), 0);
    }
  });
  mineEl.addEventListener('input', (e) => {
    const f = e.target.closest('#sellform'); if (!f) return;
    C.form[e.target.name] = e.target.value;
    // only the summary and the button follow the typing: the field keeps its focus and caret
    const tac = parsePrice(C.form.tac), eth = parsePrice(C.form.eth), bad = (C.form.tac && !tac) || (C.form.eth && !eth);
    $('#sellsum').textContent = sumText(tac, eth, bad);
    $('#conv-tac').innerHTML = convHtml('tac', tac); $('#conv-eth').innerHTML = convHtml('eth', eth);
    f.querySelector('button[type=submit]').disabled = !!C.busy || bad || !(tac || eth);
  });
  mineEl.addEventListener('change', (e) => { if (e.target.name === 'days') C.form.days = Number(e.target.value); });
  mineEl.addEventListener('submit', (e) => { e.preventDefault(); list(); });

  async function list() {
    const m = C.mine?.find((y) => keyOf(y.collection, y.tokenId) === C.sell);
    if (!m || C.busy || !SHOP) return;
    const priceTac = parsePrice(C.form.tac) || 0n, priceEth = parsePrice(C.form.eth) || 0n;
    if (!priceTac && !priceEth) return;
    pressed('sell');
    const who = W.account, old = myListing(m);
    C.busy = 'sell'; renderMine(); render(true);
    let hash = null, pending = false, calledBack = false, L = null, sig = null;
    try {
      say('Checking the card and the shop.');
      if (!sameAddress(decodeAddress(await call(m.collection, ownerOfData(m.tokenId))), who)) { say('This card is no longer in this wallet.', true); if (Array.isArray(C.mine)) C.mine = C.mine.filter((y) => y !== m); C.sell = null; return; }
      const [approved, minNonce] = await Promise.all([call(m.collection, isApprovedForAllData(who, SHOP)).then(decodeBool), call(SHOP, minNonceData(who)).then(decodeWord)]);
      L = { collection: m.collection, tokenId: BigInt(m.tokenId), seller: who, priceTac, priceEth, tacCommit: '0x' + '0'.repeat(64), ethCommit: '0x' + '0'.repeat(64), payTo: who,
        expiry: expiryIn(C.form.days || 7), nonce: minNonce ?? 0n };
      say('Sign the listing in your wallet. It costs nothing: it says the price and how long it is on the shelf.');
      sig = await conn.wallet.signTyped(listingTyped(L, SHOP, 1), who);
      const calls = [];
      if (!approved) calls.push({ to: m.collection, data: setApprovalForAllData(SHOP), what: `let the shop move your ${collectionOf(m.collection)?.name || 'cards'} when one sells (once for the collection)` });
      if (old) calls.push({ to: SHOP, data: cancelData(old.listing), what: 'take the old price off sale', old: true });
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
      say(`Listed. ${esc(cardName(m.collection, m.tokenId))} is on the shelf.${txLink(hash)}`);
      // shown at once, before a node has the new listing (the shelf keeps it until one does)
      try {
        const id = '0x' + String(await call(SHOP, listingIdData(L))).replace(/^0x/, '').slice(0, 64);
        C.list = [...C.list.filter((y) => !(old && y.id === old.id)), { id, listing: L, sig, block: Number.MAX_SAFE_INTEGER, local: true }];
      } catch { /* the next shelf read shows it */ }
      C.sell = null;
    } catch (e) {
      if (pending && hash) say(`Sent, not confirmed yet.${txLink(hash)} Check it there before listing again.`, true);
      else if (calledBack) say(`${esc(e?.message || 'The new price was not posted.')} The old price is already off sale: press List again to post the new one.`, true);
      else say(esc(e?.message || 'It did not go through.'), true);
    }
    finally { C.busy = null; await readShelf(); renderMine(); }
  }

  // ── the wallet changing, and the first look ──
  // A new account starts the tab over (its cards, no form open); a chain switch alone (the wallet moving to Ethereum for a signature) changes nothing here.
  C.account = W.account ? W.account.toLowerCase() : null;
  conn.wallet.onChange?.(() => {
    const now = W.account ? W.account.toLowerCase() : null;
    if (now === C.account) { if (C.tab === 'cards') { render(); renderMine(); } return; }
    // connecting for the first time keeps what was open (the buy panel the press came from); moving to another account, or away, starts over
    const first = !C.account && !!now;
    C.account = now; C.mine = null; C.sell = null;
    if (!first) { C.done = null; C.pick = null; }
    if (C.tab === 'cards') { render(true); renderMine(); if (W.account) scanMine(); }
  });
  setInterval(() => { if (C.tab === 'cards' && !document.hidden && !C.busy) readShelf(); }, 60e3);
  show(/^#zombis?$/i.test(location.hash) ? 'cards' : 'addresses', false);
  return { show, readShelf, state: C };
}
