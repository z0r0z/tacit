// The shop's second tab: Zombi, Zorgified Zombis and zOrgz, sold by their holders for TAC or ETH through TacitShop (contracts/src/TacitShop.sol). The shelf is
// read from the shop's events and every card on it is checked against its collection (still the seller's, still approved, not sold) before it is shown; a buy is one
// transaction (ETH as its value, or TAC with a permit signed first), and the card moves from the seller in that same transaction. A holder's own cards are found by
// asking each collection who holds every id, and a listing is a signature and the transaction that posts it, sent together with the collection's one approval when
// the wallet can send calls together. Until the shop is deployed the tab says when it opens and lets a holder see their cards.
import { CARDS_SHOP, CARDS_FROM_BLOCK, CARD_TOPICS, ZOMBI, ZOMBI_FROM_BLOCK, TRANSMUTED, COLLECTIONS, KINDS, foldCards, sortCards, filterCards, cardName, cardUrl, kindOf, listingTyped, postData,
  buyData, buyWithTacData, cancelData, doneData, minNonceData, ownerOfData, isApprovedForAllData, setApprovalForAllData, tokenURIData, decodeWord, decodeAddress, decodeBool, decodeString,
  parseTokenUri, feeOn, sellerGets, parsePrice, amountText, LASTS, expiryIn, untilText, scanIds, hybridIds, cardRefusal, isAddress, sameAddress, collectionOf, nftBalanceData } from '/shop/cards.js?cb=3e6243ad';

import { makePrivateBuy } from '/shop/cards-private.js?cb=63ab6fe7';

// deps come from the page (app.js): its wallet connection, its node, its helpers and the dollar prices it reads
export function mountCards({ conn, rpc, $, esc, prices, TAC, TAC_NAME, balanceOfData, allowanceData, noncesData, approveData, MULTICALL3, encodeBatch, decodeBatch, usdText }) {
  const W = conn.W, SHOP = CARDS_SHOP;
  const hex = (n) => '0x' + BigInt(n).toString(16);
  const TAC_MARK = '<svg class="tk xs inl" aria-hidden="true"><use href="#tk-tac"/></svg>';
  const ETH_MARK = '<svg class="tk xs inl" aria-hidden="true"><use href="#tk-eth"/></svg>';
  const txLink = (h) => (/^0x[0-9a-fA-F]{64}$/.test(String(h)) ? ` <a href="https://etherscan.io/tx/${h}" target="_blank" rel="noopener noreferrer">See it on Etherscan</a>.` : '');
  const C = { tab: 'addresses', list: [], loaded: false, failed: false, kind: 'all', busy: null, note: '', bad: false, noteAt: null, to: '', done: null, pick: null, way: null,
    mine: null, scanning: false, scanFor: null, scanDone: 0, scanAll: 0, sell: null, form: { tac: '', eth: '', days: 7 } };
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
    if (push) history.replaceState(null, '', C.tab === 'cards' ? '#zombis' : location.pathname + location.search);
    if (C.tab === 'cards') { if (!C.loaded && !C.failed) readShelf(); render(); renderMine(); if (W.account && !C.mine && !C.scanning) scanMine(); }
  }
  tabs.hidden = false;
  tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); });
  addEventListener('hashchange', () => show(/^#zombis?$/i.test(location.hash) ? 'cards' : 'addresses', false));

  // ── saying things ──
  const say = (text, bad = false) => { C.note = text; C.bad = bad; paintNote(); };
  const pressed = (id) => { if (C.noteAt !== id) { C.noteAt = id; C.note = ''; C.bad = false; render(); renderMine(); } };
  function paintNote() {
    const el = $('#cnote');
    // every drawing of the tab puts the note's place where the press was (or at the foot when that card is gone); none here means nothing to say it in
    if (el) { el.innerHTML = C.note; el.classList.toggle('bad', C.bad); if (C.note) el.scrollIntoView?.({ block: 'nearest' }); }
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
  const SETTLE = 12, kept = { to: CARDS_FROM_BLOCK - 1, logs: [] };
  async function readShelf() {
    if (!SHOP) { C.loaded = true; render(); return; }
    try {
      const head = Number(BigInt(await rpc('eth_blockNumber', []))), settled = head - SETTLE, at = (l) => Number(BigInt(l.blockNumber));
      const fresh = kept.to < head ? await logsBetween(SHOP, [Object.values(CARD_TOPICS)], kept.to + 1, head) : [];
      if (settled > kept.to) { kept.logs.push(...fresh.filter((l) => at(l) <= settled)); kept.to = settled; }
      const folded = foldCards([...kept.logs, ...fresh.filter((l) => at(l) > kept.to)]);
      C.list = await stillGood(folded);
      C.loaded = true; C.failed = false;
    } catch { C.failed = !C.loaded; }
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
      call(collection, tokenURIData(id)).then((r) => parseTokenUri(decodeString(r)), () => null).then((m) => {
        art.set(k, m); artBusy--; paintArt(k); pumpArt();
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
  function render() {
    if (!SHOP) {
      cardsEl.innerHTML = `<h2>Zombis and zOrgz</h2>
        <p class="empty">Buy and sell Project Zombi cards, Zorgified Zombis and zOrgz with TAC or ETH, one transaction for the buyer, the card straight from the seller's wallet.</p>
        <p class="note">The shop opens once its contract has had an outside review. Your own cards are below already.</p>`;
      return;
    }
    if (!C.loaded) { cardsEl.innerHTML = `<h2>Zombis and zOrgz</h2><p class="empty">${C.failed ? 'The shelf could not be read. <button class="linkbtn" type="button" id="cagain">Try again</button>' : 'Reading the shelf…'}</p>`; return; }
    const ethPerTac = tacUsd() && ethUsd() ? tacUsd() / ethUsd() : null;
    const list = filterCards(sortCards(C.list, { ethPerTac }), C.kind);
    const counts = Object.fromEntries(KINDS.map(([k]) => [k, filterCards(C.list, k).length]));
    const chips = KINDS.map(([k, label]) => `<button class="kc" type="button" data-kind="${k}" aria-pressed="${C.kind === k}">${esc(label)} <small>${counts[k]}</small></button>`).join('');
    const done = C.done ? `<div class="bought"><p><b>Yours: ${esc(C.done.name)}</b>${C.done.private ? ', paid from your private tETH' : ''}. It went to <code>${esc(C.done.to)}</code>.${txLink(C.done.hash)}</p></div>` : '';
    const tiles = list.map((x) => tile(x)).join('');
    const panel = buyPanel();
    cardsEl.innerHTML = `<h2>Zombis and zOrgz</h2>${done}
      <div class="filters"><div class="kcs" role="group" aria-label="Show">${chips}</div></div>
      ${C.list.length ? `<ul class="cards">${tiles || '<li class="empty">None of these for sale right now.</li>'}</ul>` : '<p class="empty">Nothing for sale right now. Holders list from <b>Your cards</b> below.</p>'}
      ${panel}
      ${!panel && C.noteAt && C.noteAt !== 'sell' ? `<p class="cnote" id="cnote"></p>` : ''}
      <p class="note">Each sale pays the seller 99% and the shop keeps 1%. The card moves from the seller's wallet in the same transaction as the payment, or nothing moves.</p>`;
    paintNote();
  }
  // a price as a line: the amount, its mark and its dollars
  const priceLine = (wei, eth) => `<span class="cprice">${eth ? ETH_MARK : TAC_MARK}${esc(amountText(wei, eth ? 4 : 2))} ${eth ? 'ETH' : 'TAC'}${usdOf(wei, eth ? ethUsd() : tacUsd()) ? `<em class="usd">${esc(usdOf(wei, eth ? ethUsd() : tacUsd()))}</em>` : ''}</span>`;
  function tile(x) {
    const L = x.listing, busy = C.busy === x.id, mine = sameAddress(L.seller, W.account), off = !!C.busy;
    const prices = `${L.priceTac > 0n ? priceLine(L.priceTac, false) : ''}${L.priceEth > 0n ? priceLine(L.priceEth, true) : ''}`;
    return `<li class="card${busy || C.pick === x.id ? ' busy' : ''}" data-id="${x.id}">
      <a class="artlink" href="${esc(cardUrl(L.collection, L.tokenId))}" target="_blank" rel="noopener noreferrer">${artTag(L.collection, L.tokenId)}</a>
      <div class="cname"><b>${esc(cardName(L.collection, L.tokenId))}</b><small>${esc(untilText(L.expiry))}${mine ? ' · yours' : ''}</small></div>
      <div class="cprices">${prices}</div>
      <div class="cbuy">${mine ? `<button class="btn ghost" type="button" data-call="${x.id}" ${off ? 'disabled' : ''}>Call it back</button>` : `<button class="btn ghost" type="button" data-pick="${x.id}" ${off ? 'disabled' : ''}>Buy</button>`}</div>
      ${C.noteAt === x.id && !C.pick ? `<p class="cnote" id="cnote"></p>` : ''}
    </li>`;
  }
  // The ways a card can be paid for: privately from tETH when it has an ETH price (the default), ETH from the wallet, TAC from the wallet.
  const waysOf = (L) => [...(L.priceEth > 0n ? [['private', 'Privately, from your tETH', 'Nobody can tie the card to your balance. The proof takes a few minutes.'], ['eth', 'ETH from your wallet', 'One transaction.']] : []),
    ...(L.priceTac > 0n ? [['tac', 'TAC from your wallet', 'One transaction, a permit signed first.']] : [])];
  function buyPanel() {
    const x = C.pick && C.list.find((y) => y.id === C.pick);
    if (!x) return '';
    const L = x.listing, ways = waysOf(L), way = ways.some(([k]) => k === C.way) ? C.way : ways[0]?.[0];
    const price = way === 'tac' ? L.priceTac : L.priceEth, priv = way === 'private';
    const go = priv ? `Pay ${amountText(price, 4)} ETH privately` : `Pay ${amountText(price, way === 'tac' ? 2 : 4)} ${way === 'tac' ? 'TAC' : 'ETH'}`;
    const toHint = priv ? 'an address you do not use anywhere else, so the card cannot be tied back to you' : 'your wallet if left empty; a fresh address keeps the card apart from it';
    return `<form class="sellform buyform" id="buyform" novalidate>
      <h3>Buy ${esc(cardName(L.collection, L.tokenId))}</h3>
      <div class="payways" role="radiogroup" aria-label="Pay with">${ways.map(([k, t, sub]) => `<label class="way"><input type="radio" name="way" value="${k}" ${k === way ? 'checked' : ''}><span><b>${esc(t)}</b><small>${esc(sub)}</small></span></label>`).join('')}</div>
      <label class="to"><span>Send it to <small>(${esc(toHint)})</small></span><input id="cto" inputmode="text" autocomplete="off" spellcheck="false" placeholder="${priv ? '0x…' : esc(W.account || '0x…')}" value="${esc(C.to)}"></label>
      <button class="btn" type="submit" id="paygo" ${C.busy ? 'disabled' : ''}>${esc(go)}</button>
      <button class="linkbtn" type="button" id="buycancel">Not now</button>
      ${C.noteAt === x.id ? '<p class="cnote" id="cnote"></p>' : ''}
    </form>`;
  }
  cardsEl.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.id === 'cagain') { C.failed = false; render(); readShelf(); }
    else if (t.dataset.kind) { C.kind = t.dataset.kind; render(); }
    else if (t.dataset.pick) { if (!C.busy) { C.pick = C.pick === t.dataset.pick ? null : t.dataset.pick; C.way = null; C.to = ''; C.noteAt = null; C.note = ''; render(); setTimeout(() => $('#buyform')?.scrollIntoView?.({ block: 'nearest' }), 0); } }
    else if (t.id === 'buycancel') { if (!C.busy) { C.pick = null; C.noteAt = null; render(); } }
    else if (t.dataset.call) callBack(t.dataset.call);
  });
  cardsEl.addEventListener('input', (e) => { if (e.target.id === 'cto') C.to = e.target.value.trim(); });
  // a new way to pay starts with an empty address: one typed for a public buy (tied on chain to this wallet) is never carried into a private one
  cardsEl.addEventListener('change', (e) => { if (e.target.name === 'way') { C.way = e.target.value; C.to = ''; render(); } });
  cardsEl.addEventListener('submit', (e) => {
    e.preventDefault();
    const x = C.pick && C.list.find((y) => y.id === C.pick);
    if (!x) return;
    const ways = waysOf(x.listing), way = ways.some(([k]) => k === C.way) ? C.way : ways[0]?.[0];
    if (way === 'private') buyPrivately(x.id); else buy(x.id, way === 'eth');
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
      C.done = { name: cardName(x.listing.collection, x.listing.tokenId), to: r.recipient, hash: null, private: true };
      C.pick = null; C.noteAt = null; C.to = ''; say('');
      C.list = C.list.filter((y) => y.id !== id);
    } catch (e) {
      say(e?.html ? e.message : esc(e?.message || 'It did not go through.'), !e?.quiet);
    } finally { C.busy = null; render(); renderMine(); readShelf(); }
  }

  // ── buying ──
  async function buy(id, eth) {
    const x = C.list.find((y) => y.id === id);
    if (!x || C.busy) return;
    pressed(id);
    if (!W.account) { await conn.connect(); return; }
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
        if (bal < price) { say(`You hold ${esc(amountText(bal, 4))} ETH. This one costs ${esc(amountText(price, 4))} ETH.`, true); return; }
        data = buyData(L, x.sig, to); value = price;
      } else {
        const bal = decodeWord(await call(TAC, balanceOfData(who)));
        if (bal === null || bal < price) { say(`You hold ${bal === null ? 'no readable' : esc(amountText(bal, 2))} TAC. This one costs ${esc(amountText(price, 2))} TAC. <a href="/?from=ETH&amp;to=TAC">Buy TAC</a>`, true); return; }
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
      if (sameAddress(to, who) && C.mine) C.mine = [{ collection: L.collection, tokenId: L.tokenId }, ...C.mine];
    } catch (e) {
      if (hash) say(`Sent, not confirmed yet.${txLink(hash)} Check it there before buying again.`, true);
      else say(esc(e?.message || 'It did not go through.'), true);
    } finally { C.busy = null; render(); renderMine(); readShelf(); }
  }

  async function callBack(id) {
    const x = C.list.find((y) => y.id === id);
    if (!x || C.busy) return;
    pressed(id);
    if (!W.account || !sameAddress(W.account, x.listing.seller)) { say('Only the wallet that listed it can call it back.', true); return; }
    C.busy = id; render(); renderMine();
    let hash = null;
    try {
      say('Confirm in your wallet. Calling it back takes it off the shelf for good; the card never left your wallet.');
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
  async function scanMine() {
    const who = W.account;
    if (!who || C.scanning) return;
    C.scanning = true; C.scanFor = who; C.mine = null; C.scanDone = 0; C.scanAll = 0; renderMine();
    try {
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
          if (W.account !== who) return;
          const part = ids.slice(i, i + 250);
          const out = decodeBatch(await call(MULTICALL3, encodeBatch(part.map((id) => ({ to: c.address, data: ownerOfData(id) })))), part.length);
          part.forEach((id, k) => { if (sameAddress(decodeAddress(out[k]), who)) { found.push({ collection: c.address, tokenId: id }); mineHere++; } });
          C.scanDone += part.length; renderMine();
        }
      }
      if (W.account !== who) return;
      C.mine = found;
      for (const m of found) wantArt(m.collection, m.tokenId);
    } catch { if (W.account === who) C.mine = 'failed'; }
    finally { if (C.scanFor === who) C.scanning = false; renderMine(); }
  }
  function myListing(m) { return C.list.find((x) => sameAddress(x.listing.seller, W.account) && sameAddress(x.listing.collection, m.collection) && x.listing.tokenId === BigInt(m.tokenId)) || null; }
  function renderMine() {
    if (C.tab !== 'cards') return;
    // a refresh never redraws the sell form under someone typing in it (the field would lose its focus and caret)
    if (C.sell && !C.busy && $('#sellform')?.contains(document.activeElement)) return;
    if (!W.account) { mineEl.innerHTML = `<h2>Your cards</h2><p class="empty">Connect a wallet to see the Zombis and zOrgz it holds and sell them here.</p><button class="btn ghost" type="button" id="mconnect">Connect a wallet</button>`; return; }
    if (C.scanning || !C.mine) { mineEl.innerHTML = `<h2>Your cards</h2><p class="empty">Looking through every Zombi and zOrg for yours… ${C.scanAll ? `${Math.floor((100 * C.scanDone) / C.scanAll)}%` : ''}</p>`; return; }
    if (C.mine === 'failed') { mineEl.innerHTML = `<h2>Your cards</h2><p class="empty">Your cards could not be read. <button class="linkbtn" type="button" id="mscan">Try again</button></p>`; return; }
    if (!C.mine.length) { mineEl.innerHTML = `<h2>Your cards</h2><p class="empty">This wallet holds no Zombi or zOrg.${C.list.length ? ' The shelf above has some.' : ''}</p>`; return; }
    const tiles = C.mine.map((m) => {
      const k = keyOf(m.collection, m.tokenId), l = myListing(m), off = !!C.busy || !SHOP;
      const status = l ? `${l.listing.priceTac > 0n ? `${esc(amountText(l.listing.priceTac, 2))} TAC` : ''}${l.listing.priceTac > 0n && l.listing.priceEth > 0n ? ' or ' : ''}${l.listing.priceEth > 0n ? `${esc(amountText(l.listing.priceEth, 4))} ETH` : ''} · ${esc(untilText(l.listing.expiry))}` : 'Not listed';
      return `<li class="card${C.sell === k ? ' open' : ''}" data-k="${esc(k)}">
        ${artTag(m.collection, m.tokenId)}
        <div class="cname"><b>${esc(cardName(m.collection, m.tokenId))}</b><small>${status}</small></div>
        <div class="cbuy"><button class="btn ghost" type="button" data-sell="${esc(k)}" ${off ? 'disabled' : ''}>${l ? 'Change price' : 'Sell'}</button></div>
      </li>`;
    }).join('');
    // what a listing ended with stays said under the cards once its form has closed
    const after = C.noteAt === 'sell' && !sellForm() ? '<p class="cnote" id="cnote"></p>' : '';
    mineEl.innerHTML = `<h2>Your cards</h2><ul class="cards">${tiles}</ul>${sellForm()}${after}${!SHOP ? '<p class="note">Selling opens with the shop.</p>' : ''}`;
    paintNote();
  }
  function sellForm() {
    if (!C.sell) return '';
    const m = C.mine?.find((y) => keyOf(y.collection, y.tokenId) === C.sell);
    if (!m) return '';
    const tac = parsePrice(C.form.tac), eth = parsePrice(C.form.eth), l = myListing(m);
    const gets = [tac ? `${esc(amountText(sellerGets(tac), 4))} TAC` : '', eth ? `${esc(amountText(sellerGets(eth), 6))} ETH` : ''].filter(Boolean).join(' or ');
    const bad = (C.form.tac && !tac) || (C.form.eth && !eth);
    return `<form class="sellform" id="sellform" novalidate>
      <h3>Sell ${esc(cardName(m.collection, m.tokenId))}</h3>
      <label class="to"><span>Price in TAC</span><input name="tac" inputmode="decimal" autocomplete="off" placeholder="e.g. 50" value="${esc(C.form.tac)}"></label>
      <label class="to"><span>Price in ETH <small>(either or both)</small></span><input name="eth" inputmode="decimal" autocomplete="off" placeholder="e.g. 0.02" value="${esc(C.form.eth)}"></label>
      <label class="to"><span>On the shelf for</span><span class="sel"><select name="days">${LASTS.map(([d, t]) => `<option value="${d}" ${Number(C.form.days) === d ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></span></label>
      <p class="hint" id="sellsum">${bad ? 'A price is a positive amount with at most eight decimals.' : gets ? `You get ${gets} when it sells, paid to this wallet (the shop keeps 1%). The card stays in your wallet until then.` : 'Name a price in TAC, ETH or both.'}</p>
      <button class="btn" type="submit" ${C.busy || bad || !(tac || eth) ? 'disabled' : ''}>${l ? 'List at the new price' : 'List it'}</button>
      <button class="linkbtn" type="button" id="sellcancel">Not now</button>
      ${C.noteAt === 'sell' ? '<p class="cnote" id="cnote"></p>' : ''}
    </form>`;
  }
  mineEl.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.id === 'mconnect') conn.connect();
    else if (t.id === 'mscan') scanMine();
    else if (t.id === 'sellcancel') { C.sell = null; C.noteAt = null; renderMine(); }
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
    const gets = [tac ? `${amountText(sellerGets(tac), 4)} TAC` : '', eth ? `${amountText(sellerGets(eth), 6)} ETH` : ''].filter(Boolean).join(' or ');
    $('#sellsum').textContent = bad ? 'A price is a positive amount with at most eight decimals.' : gets ? `You get ${gets} when it sells, paid to this wallet (the shop keeps 1%). The card stays in your wallet until then.` : 'Name a price in TAC, ETH or both.';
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
    C.busy = 'sell'; renderMine(); render();
    let hash = null;
    try {
      say('Checking the card and the shop.');
      if (!sameAddress(decodeAddress(await call(m.collection, ownerOfData(m.tokenId))), who)) { say('This card is no longer in this wallet.', true); C.mine = C.mine.filter((y) => y !== m); C.sell = null; return; }
      const [approved, minNonce] = await Promise.all([call(m.collection, isApprovedForAllData(who, SHOP)).then(decodeBool), call(SHOP, minNonceData(who)).then(decodeWord)]);
      const L = { collection: m.collection, tokenId: BigInt(m.tokenId), seller: who, priceTac, priceEth, tacCommit: '0x' + '0'.repeat(64), ethCommit: '0x' + '0'.repeat(64), payTo: who,
        expiry: expiryIn(C.form.days || 7), nonce: minNonce ?? 0n };
      say('Sign the listing in your wallet. It costs nothing: it says the price and how long it is on the shelf.');
      const sig = await conn.wallet.signTyped(listingTyped(L, SHOP, 1), who);
      const calls = [];
      if (!approved) calls.push({ to: m.collection, data: setApprovalForAllData(SHOP), what: `let the shop move your ${collectionOf(m.collection)?.name || 'cards'} when one sells (once for the collection)` });
      if (old) calls.push({ to: SHOP, data: cancelData(old.listing), what: 'call back the old price' });
      calls.push({ to: SHOP, data: postData(L, sig), what: 'put it on the shelf' });
      // the post, made as a read: a refusal is said before anything is sent (an old listing being called back in the same batch does not change it)
      try { await rpc('eth_call', [{ from: who, to: SHOP, data: postData(L, sig) }, 'latest']); }
      catch (e) {
        if (!e?.revert) throw new Error('Could not reach the network to check this. Nothing was sent.');
        say(`${esc(cardRefusal(e.data) || 'The shop would refuse this listing.')} Nothing was sent.`, true); return;
      }
      if (calls.length > 1 && await conn.wallet.canBatch().catch(() => false)) {
        say(`Confirm in your wallet: one confirmation to ${calls.map((c) => c.what).join(', then ')}.`);
        try { hash = await conn.wallet.sendCalls(calls.map(({ to, data }) => ({ to, data })), { from: who, sent: () => say('Sent. Waiting for it to be confirmed.') }); }
        catch (e) { if (!e?.noBatch) throw e; hash = null; }
      }
      if (!hash) {
        for (const [i, c] of calls.entries()) {
          say(`Confirm in your wallet (${i + 1} of ${calls.length}): ${c.what}.`);
          hash = await conn.wallet.sendTx({ to: c.to, data: c.data, from: who });
          const r = await conn.wallet.receipt(hash);
          if (r.status !== '0x1') { say(`That did not go through.${txLink(hash)}`, true); return; }
        }
      }
      say(`Listed. ${esc(cardName(m.collection, m.tokenId))} is on the shelf.${txLink(hash)}`);
      C.sell = null;
    } catch (e) { say(hash ? `Sent, not confirmed yet.${txLink(hash)}` : esc(e?.message || 'It did not go through.'), true); }
    finally { C.busy = null; await readShelf(); renderMine(); }
  }

  // ── the wallet changing, and the first look ──
  conn.wallet.onChange?.(() => { C.mine = null; C.sell = null; C.done = null; if (C.tab === 'cards') { render(); renderMine(); if (W.account) scanMine(); } });
  setInterval(() => { if (C.tab === 'cards' && !document.hidden && !C.busy) readShelf(); }, 60e3);
  show(/^#zombis?$/i.test(location.hash) ? 'cards' : 'addresses', false);
  return { show, readShelf, state: C };
}
