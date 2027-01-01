// The shop's order book, the page's side: the listings and the standing offers of one collection as a ladder with the gap between them, how many cards there are at each price as a
// picture, the rising offers as lines climbing towards the cheapest listing, and the same picture under the offer form while a price is typed. Loaded when it is first looked at
// (shop/cards-app.js). What it shows is worked out in shop/book-core.js (pure, tested); it reads nothing and sends nothing: every press goes back to the page.
import { askLevels, bidLevels, spreadOf, isLow, underText, pctOver, paysAt, meetsAt, placeOf, depthOf, depthAt, timelineOf, spanText } from '/shop/book-core.js?cb=63ef79e1';

const CSS = `
.bk { display: grid; gap: 18px; }
.bk-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 14px; }
.bk-top h3 { margin: 0; font: 600 16px/1.3 var(--sans); }
.bk-top > div { display: flex; flex-wrap: wrap; gap: 8px; }
.bk-two { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr); gap: 28px; align-items: start; }
@media (max-width: 900px) { .bk-two { grid-template-columns: minmax(0, 1fr); gap: 20px; } }
/* the ladder: listings from the top down to the cheapest, the gap, then offers from the best down */
.bk-l { display: grid; font-size: 13.5px; }
.bk-r { position: relative; display: grid; grid-template-columns: minmax(0, 1.25fr) 64px 52px 88px; align-items: center; gap: 8px; width: 100%; min-height: 36px; padding: 0 8px; border: 0; border-radius: 8px; background: none; color: inherit; font: inherit; text-align: left; isolation: isolate; }
button.bk-r { cursor: pointer; }
.bk-r.h { min-height: 26px; font-size: 12px; color: var(--mute); }
.bk-r > :nth-child(n+2) { text-align: right; }
.bk-r::before { content: ''; position: absolute; z-index: -1; inset: 2px 0 2px auto; width: var(--d, 0%); border-radius: 6px; background: color-mix(in srgb, var(--side) 13%, transparent); }
.bk-r.ask { --side: var(--err); } .bk-r.bid { --side: var(--ok); }
.bk-r .p { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .bk-r.ask .p { color: var(--err); } .bk-r.bid .p { color: var(--ok); }
.bk-r .v { color: var(--mute); font-size: 12.5px; }
.bk-r .go { justify-self: end; padding: 4px 12px; border: 1px solid var(--hair-2); border-radius: 999px; background: var(--card); font: 500 12.5px/1.3 var(--sans); white-space: nowrap; }
a.go { color: inherit; text-decoration: none; }
.bk-r a.go, .bk-r button.go { cursor: pointer; color: inherit; min-height: 30px; }
@media (hover: hover) { button.bk-r:hover { background: color-mix(in srgb, var(--ink) 5%, transparent); } button.bk-r:hover .go, .bk-r button.go:hover { border-color: var(--ink); } }
@media (pointer: coarse) { .bk-r { min-height: 44px; } .bk-r button.go { min-height: 38px; } .bk-r a.go { padding-block: 10px; } }
.bk-r:focus-visible { outline: 2px solid var(--ink); outline-offset: -1px; }
.bk-r.idea .p { color: var(--mute); font-weight: 400; } .bk-r.idea { --d: 0%; } .bk-r.idea::after { content: ''; position: absolute; inset: 2px 0; border: 1px dashed var(--hair-2); border-radius: 8px; pointer-events: none; }
.bk-more { justify-self: start; margin: 0 0 4px 8px; font-size: 13px; color: var(--mute); }
.bk-gap { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 2px 12px; margin: 6px 0; padding: 9px 8px; border-block: 1px solid var(--hair); font-size: 13px; color: var(--mute); }
.bk-gap b { color: var(--ink); font-weight: 600; }
.bk-pic h4 { margin: 0; font: 500 13px/1.4 var(--sans); color: var(--mute); }
.bk-pic + .bk-pic { margin-top: 22px; }
.bk-pic svg { display: block; width: 100%; height: 190px; margin-top: 8px; overflow: visible; touch-action: pan-y; }
.bk-pic svg:focus-visible { outline: 2px solid var(--ink); outline-offset: 3px; border-radius: 6px; }
.bk-pic .ba { fill: var(--err); opacity: .12; } .bk-pic .bl { fill: none; stroke: var(--err); stroke-width: 2; vector-effect: non-scaling-stroke; } .bk-pic .bid.ba { fill: var(--ok); } .bk-pic .bid.bl { stroke: var(--ok); }
.bk-pic .ax { stroke: var(--hair-2); stroke-width: 1; vector-effect: non-scaling-stroke; } .bk-pic .cur { stroke: var(--ink); stroke-opacity: .5; stroke-width: 1; vector-effect: non-scaling-stroke; }
.bk-x { display: flex; justify-content: space-between; margin: 5px 0 0; font-size: 11.5px; color: var(--mute); }
.bk-say { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 14px; min-height: 20px; margin: 6px 0 0; font-size: 12.5px; color: var(--mute); } .bk-say b { color: var(--ink); font-weight: 500; }
/* price over time */
.tlp { position: relative; } .bk-pic .tl svg, .tl svg { display: block; width: 100%; height: 150px; overflow: visible; }
.tl .floor { stroke: var(--err); stroke-width: 1.5; stroke-dasharray: 5 4; vector-effect: non-scaling-stroke; } .tl .o { fill: none; stroke: var(--ok); stroke-width: 2.5; stroke-linecap: round; vector-effect: non-scaling-stroke; } .tl .o.you { stroke: var(--orange); stroke-width: 3; }
.tl .dot { fill: none; stroke: var(--ok); stroke-width: 9; stroke-linecap: round; vector-effect: non-scaling-stroke; } .tl .dot.you { stroke: var(--orange); } .tl .meet { fill: none; stroke: var(--card); stroke-width: 6; stroke-linecap: round; vector-effect: non-scaling-stroke; } .tl .ring { fill: none; stroke: var(--ink); stroke-width: 12; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.tl .fl { position: absolute; right: 0; transform: translateY(-115%); padding: 0 4px; font-size: 11.5px; color: var(--err); background: color-mix(in srgb, var(--card) 80%, transparent); border-radius: 4px; }
.tl .fl.under { transform: translateY(15%); }
.ofprev { display: grid; gap: 4px; padding: 12px 14px 10px; border: 1px solid var(--hair); border-radius: 12px; } .ofprev .tl svg { height: 96px; } .ofprev .tlp { margin-top: 8px; } .ofprev p { margin: 0; font-size: 13px; color: var(--mute); } .ofprev p b { color: var(--ink); font-weight: 600; }
.ofprev:empty { display: none; }
`;

export function makeBook({ esc, priceText, markOf, usd, nameOf, nowSec = () => Math.floor(Date.now() / 1000) }) {
  try { const st = document.createElement('style'); st.textContent = CSS; document.head.append(st); } catch { /* unstyled, still readable */ }
  const sym = (cur) => (cur === 'eth' ? 'ETH' : 'TAC');
  const short = (v) => (v >= 1000 ? Math.round(v).toLocaleString('en-US') : v >= 100 ? String(Math.round(v)) : v >= 1 ? String(Math.round(v * 100) / 100) : v >= 0.001 ? String(Math.round(v * 1e4) / 1e4) : v.toPrecision(2));
  const ROWS = 7;                                            // rungs of each side drawn: the ones a trade happens at; the rest are counted

  const row = (side, { price, vs, n, depth, act, attrs = '', idea = false, tag = 'div', label = '' }) => `<${tag} class="bk-r ${side}${idea ? ' idea' : ''}" style="--d:${depth}%"${tag === 'button' ? ' type="button"' : ''}${attrs}${label ? ` aria-label="${esc(label)}"` : ''}><span class="p">${price}</span><span class="v">${vs}</span><span>${n}</span>${act}</${tag}>`;

  // the listings above, the offers under them; with no offer standing, three prices to start from (each opens the offer form filled in)
  function ladder(asks, bids, cur, { floor, any, can, holds, vault }) {
    const near = asks.slice(0, ROWS), top = Math.max(1, near[near.length - 1]?.total || 0, bids[Math.min(ROWS, bids.length) - 1]?.total || 0), S = sym(cur), wide = (n) => Math.round((n / top) * 100);
    const over = asks.slice(ROWS).reduce((s, l) => s + l.n, 0), under = bids.slice(ROWS).reduce((s, l) => s + l.n, 0);
    const up = near.map((l) => {
      const one = l.n === 1 ? l.rows[0] : null, name = one ? nameOf(one.listing.collection, one.listing.tokenId) : `${l.n} NFTs`;
      return [l.price, row('ask', { tag: 'button', price: `${esc(priceText(l.price, cur))}`, vs: esc(pctOver(l.price, floor)) || 'floor', n: l.n, depth: wide(l.total), attrs: ` data-view="${esc(l.rows[0].id)}"`, act: `<span class="go">${one ? 'Buy' : 'Look'}</span>`, label: `${name} listed at ${priceText(l.price, cur)} ${S}` })];
    });
    // the vault's pool stands in the book too, in its place by price, where it takes or gives a whole NFT for a price worth quoting
    const low = !bids.length || isLow(bids[0].price, any ?? floor);
    const pool = (side, v) => (v == null || (side === 'ask' && over && v > near[near.length - 1].price) ? [] : [[v, row(`${side} pool`, { price: `${esc(priceText(v, cur))}<small> vault</small>`, vs: esc(pctOver(v, floor)) || 'floor', n: '', depth: 0, act: `<a class="go" href="#${vault.kind}/vault/${side === 'ask' ? 'buy' : 'sell'}">${side === 'ask' ? 'Buy' : 'Sell'}</a>` })]]), stack = (...rows) => rows.flat().sort((x, y) => (x[0] === y[0] ? 0 : x[0] < y[0] ? 1 : -1)).map((x) => x[1]).join('');
    const down = bids.slice(0, ROWS).map((l) => {
      const o = l.rows[0], left = o.climbs ? ` ▲ to ${esc(priceText(o.endEach, cur))}` : '';
      return [l.price, row('bid', { price: `${esc(priceText(l.price, cur))}<small>${left}</small>`, vs: esc(pctOver(l.price, floor)), n: l.n, depth: wide(l.total), act: `<button class="go" type="button" data-sellto="${o.id}">${holds ? 'Sell' : 'Sell to it'}</button>` })];
    });
    const pays = vault?.sell ?? null, first = pays !== null && (!bids.length || pays > bids[0].price);      // (what the vault gives for any one of them: where that is more than every offer, it is what a holder takes)
    const from = any ?? floor;                                // (suggested under the cheapest way to get one, which can be well under the floor)
    const ideas = low && from && can ? [90, 80, 70].map((pc) => { const v = (from * BigInt(pc)) / 100n, p = v - (v % 10n ** (cur === 'eth' ? 12n : 16n)); return p > (pays ?? 0n) ? [[p, row('bid', { idea: true, tag: 'button', price: esc(priceText(p, cur)), vs: esc(pctOver(p, floor)), n: '', depth: 0, attrs: ` data-offer-at="${p}" data-offer-cur="${cur}"`, act: '<span class="go">Offer</span>', label: `Offer ${priceText(p, cur)} ${S} for any NFT` })]] : []; }).flat() : [];
    const gap = spreadOf(asks[0]?.price, bids[0]?.price);
    const mid = gap && bids[0].price >= asks[0].price ? `<span><b>${bids[0].price > asks[0].price ? `The best offer is ${esc(priceText(bids[0].price - asks[0].price, cur))} ${S} over the floor.` : 'The best offer pays the floor price.'}</b></span>`
      : first ? `<span>The vault pays <b>${esc(priceText(pays, cur))} ${S}</b> right now.${ideas.length ? ' Pick a price to better it.' : ''}</span>`
      : gap && low ? `<span>The best offer is <b>${esc(underText(bids[0].price, floor))}</b>.${ideas.length ? ' Pick a price to better it.' : ''}</span>`
      : gap ? `<span>Spread <b>${esc(priceText(gap.wei, cur))} ${S}</b></span><span>${gap.pct}% of the floor</span>`
      : !asks.length && !bids.length ? '<span>Nothing listed and no offers yet.</span>' : !bids.length ? `<span><b>No offers yet.</b>${ideas.length ? ' Pick a price to be the first.' : ''}</span>` : '<span>None listed.</span>';
    return `<div class="bk-l"><div class="bk-r h"><span>Price in ${S}</span><span>vs floor</span><span>NFTs</span><span></span></div>
      ${over ? `<button class="linkbtn bk-more" type="button" data-pane="items" data-sort-to="dear">${over.toLocaleString('en-US')} more listed higher</button>` : ''}${stack(up, pool('ask', vault?.buy))}<div class="bk-gap">${mid}</div>${stack(pool('bid', vault?.sell), ideas, down)}${under ? `<p class="bk-more">${under.toLocaleString('en-US')} more offered lower</p>` : ''}</div>`;
  }

  let depthNow = null;                                       // the picture on the page, for the pointer and the arrow keys
  function depthHtml(asks, bids, cur, near) {
    const g = depthNow = depthOf(asks, bids, { near, h: 180 });
    if (!g) return '';
    depthNow.cur = cur;
    const S = sym(cur), nA = asks.reduce((s, l) => s + l.n, 0), nB = bids.reduce((s, l) => s + l.n, 0);
    const said = `${nA} listed${asks.length ? ` from ${priceText(asks[0].price, cur)} ${S}` : ''}, ${nB} offered${bids.length ? ` up to ${priceText(bids[0].price, cur)} ${S}` : ''}. Use the left and right arrow keys to read the depth.`;
    const rest = [g.moreAsks ? `${g.moreAsks} listed higher` : '', g.moreBids ? `${g.moreBids} offered lower` : ''].filter(Boolean).join(', ');
    return `<div class="bk-pic"><h4>NFTs at each price</h4>
      <svg class="dp" viewBox="0 0 600 180" preserveAspectRatio="none" role="img" tabindex="0" aria-label="${esc(said)}"><line class="ax" x1="0" x2="600" y1="180" y2="180"/>
        ${g.bids.d ? `<path class="ba bid" d="${g.bids.area}"/><path class="bl bid" d="${g.bids.d}"/>` : ''}${g.asks.d ? `<path class="ba" d="${g.asks.area}"/><path class="bl" d="${g.asks.d}"/>` : ''}<line class="cur" x1="0" x2="0" y1="0" y2="180" visibility="hidden"/></svg>
      <div class="bk-x" aria-hidden="true">${g.ticks.map((t) => `<span>${esc(short(t.v))}</span>`).join('')}</div>
      <div class="bk-say"><span data-dp-say aria-live="polite">${near ? 'Near the floor' : 'The whole book'}</span><span>${esc(rest ? `${rest}, not drawn` : '')}</span></div></div>`;
  }

  // the offers climbing towards the cheapest listing (or towards one card's price): `you` is the offer being written, drawn over the others
  function timeHtml(offers, ask, cur, { you = null, forCard = false, by = 'floor' } = {}) {
    const now = nowSec(), all = you ? [...offers, you] : offers, g = timelineOf(all, ask, now, { h: 150 });
    if (!g) return '';
    const S = sym(cur), line = (l) => { const c = you && l.id === you.id ? ' you' : ''; return `<path class="o${c}" d="M${l.x1} ${l.y1}L${l.x2} ${l.y2}"/><path class="dot${c}" d="M${l.x1} ${l.y1}h0"/>${l.meet ? `<path class="ring" d="M${l.meet.x} ${l.meet.y}h0"/><path class="meet" d="M${l.meet.x} ${l.meet.y}h0"/>` : ''}`; };
    const said = all.map((o) => { const at = meetsAt(o, ask, now); return `${you && o.id === you.id ? 'Your offer' : 'An offer'} pays ${priceText(paysAt(o, now), cur)} ${S} now${o.endEach > o.startEach ? `, rising to ${priceText(o.endEach, cur)}` : ''}${at !== null && o.endEach > o.startEach ? `, and reaches the listing in ${spanText(at - now)}` : ''}`; }).join('. ');
    return `<div class="tl"><div class="tlp"><svg viewBox="0 0 600 150" preserveAspectRatio="none" role="img" aria-label="${esc(said)}"><line class="ax" x1="0" x2="600" y1="150" y2="150"/>${g.askY !== null ? `<line class="floor" x1="0" x2="600" y1="${g.askY}" y2="${g.askY}"/>` : ''}${g.lines.map(line).join('')}</svg>
      ${g.askY !== null ? `<span class="fl${g.askY < 24 ? ' under' : ''}" style="top:${((g.askY / 150) * 100).toFixed(1)}%" aria-hidden="true">${forCard ? 'asking' : by === 'floor' ? 'floor' : by === 'vault' ? 'vault' : 'cheapest'} ${esc(priceText(ask, cur))} ${S}</span>` : ''}</div><div class="bk-x" aria-hidden="true"><span>now</span><span>${esc(spanText((g.end - now) / 2))}</span><span>${esc(spanText(g.end - now))}</span></div></div>`;
  }

  // the whole view for one collection. `list` its listings, `offers` its floor offers, `cur` the currency, `near` the part of the book drawn; `solo` says why no offer for any card is
  // suggested here
  function html({ name, list, offers, cur, near, can = true, holds = false, vault = null, any = null, solo = '', form = '', notes = '', after = '' }) {
    const asks = askLevels(list, cur), bids = bidLevels(offers, cur), floor = asks[0]?.price ?? null, S = sym(cur), now = nowSec();
    const count = (c) => askLevels(list, c).reduce((s, l) => s + l.n, 0) + offers.filter((o) => o.eth === (c === 'eth')).length;
    const seg = (attr, on, opts, label) => `<div class="seg" role="group" aria-label="${label}">${opts.map(([k, t]) => `<button type="button" ${attr}="${k}" aria-pressed="${on === k}">${t}</button>`).join('')}</div>`;
    const mine = offers.filter((o) => o.eth === (cur === 'eth')), rising = mine.filter((o) => o.climbs), first = rising.map((o) => meetsAt(o, floor, now)).filter((t) => t !== null).sort((a, b) => a - b)[0];
    const best = bids[0]?.rows[0];
    const pooled = vault?.buy != null && (floor === null || vault.buy < floor);
    const acts = `<div class="bk-acts">${pooled ? `<a class="btn" href="#${vault.kind}/vault/buy">Buy from the vault <small>${markOf(cur)}${esc(priceText(vault.buy, cur))} ${S}${usd(vault.buy, cur) ? ` · ${esc(usd(vault.buy, cur))}` : ''}</small></a>` : ''}${asks[0] ? `<button class="btn${pooled ? ' ghost' : ''}" type="button" data-pick="${esc(asks[0].rows[0].id)}">Buy the floor <small>${markOf(cur)}${esc(priceText(floor, cur))} ${S}${usd(floor, cur) ? ` · ${esc(usd(floor, cur))}` : ''}</small></button>` : ''}
      ${can ? `<button class="btn ghost" type="button" data-offer-open="1">Make an offer</button>` : ''}${vault && (vault.sell == null || !best || vault.sell > best.pays) ? `<a class="btn ghost" href="#${vault.kind}/vault${vault.sell == null ? '' : '/sell'}">${vault.sell == null ? 'Trade in the vault' : 'Sell to the vault'} <small>${markOf(cur)}${esc(priceText(vault.sell ?? vault.price, cur))} ${S}${vault.sell == null ? ' each' : ''}</small></a>` : ''}${best && !isLow(best.pays, any ?? floor) ? `<button class="btn ghost" type="button" data-sellto="${best.id}">Sell to the best offer <small>${esc(priceText(best.pays, cur))} ${S}</small></button>` : ''}</div>`;
    return `<section class="bk" aria-label="Order book for ${esc(name)}"><div class="bk-top"><h3>${esc(name)} order book</h3><div>${count('tac') && count('eth') ? seg('data-bk-cur', cur, [['tac', 'TAC'], ['eth', 'ETH']], 'Currency') : ''}${seg('data-bk-near', near ? '1' : '0', [['1', 'Near floor'], ['0', 'Whole book']], 'Range')}</div></div>
      <div class="bk-two"><div>${ladder(asks, bids, cur, { floor, any, can, holds, vault })}${solo ? `<p class="hint">${solo} <button class="linkbtn" type="button" data-pane="items">See the NFTs</button></p>` : ''}</div>
        <div>${form || `${depthHtml(asks, bids, cur, near)}${rising.length ? `<div class="bk-pic"><h4>Rising offers against the floor</h4>${timeHtml(mine, floor, cur)}<p class="bk-say"><span>${first === undefined ? 'None of them reaches the floor before it ends.' : first <= now ? 'The best one already pays the floor price.' : `The first reaches the floor in <b>${esc(spanText(first - now))}</b>, if both still stand.`}</span></p></div>` : ''}${acts}`}${notes}</div></div>${after}</section>`;
  }

  // what the offer being typed would be: where it stands among the others, how far under the price it is, and when it gets there if it climbs
  const nth = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
  function preview({ offers, ask, cur, start, end, seconds, forCard = false, by = 'floor' }) {
    if (!(start > 0n) || !(end >= start)) return '';
    const now = nowSec(), S = sym(cur), same = offers.filter((o) => o.eth === (cur === 'eth')), you = { id: 'you', start: now, expiry: now + seconds, startEach: start, endEach: end };
    const at = placeOf(same, start, cur), gap = pctOver(start, ask), goal = forCard ? 'the asking price' : by === 'vault' ? 'what the vault sells one for' : by === 'other' ? 'the cheapest listing' : 'the floor', t = end > start ? meetsAt(you, ask, now) : null;
    const bits = [at.best ? (at.of > 1 ? '<b>The best offer</b> standing' : '<b>The only offer</b> standing') : `<b>${nth(at.place)} of ${at.of}</b> offers`, ask ? (start >= ask ? `at or over ${goal}: buying it now is quicker` : `${esc(gap.replace('-', ''))} under ${goal}`) : ''].filter(Boolean).join(', ');
    const climb = end > start && ask ? (t === null ? (end >= ask ? `It gets to ${goal} only as it ends.` : `It stops short of ${goal} (${esc(priceText(ask, cur))} ${S}).`) : t <= now ? '' : `It reaches ${goal} in <b>${esc(spanText(t - now))}</b>.`) : '';
    return `<p>${bits}.${climb ? ` ${climb}` : ''}</p>${timeHtml(same, ask, cur, { you, forCard, by })}`;
  }

  // the pointer and the arrow keys on the depth picture
  function wire(root) {
    const show = (svg, px) => {
      const g = depthNow, say = svg.closest('.bk-pic')?.querySelector('[data-dp-say]'), line = svg.querySelector('.cur');
      if (!g || !say) return;
      const x = Math.max(0, Math.min(600, px)), at = depthAt(g, x), S = sym(g.cur);
      g.at = x; line.setAttribute('x1', x); line.setAttribute('x2', x); line.setAttribute('visibility', 'visible');
      say.innerHTML = at.side === 'gap' ? 'Between the best offer and the floor' : at.side === 'ask' ? `<b>${at.total}</b> listed at <b>${esc(priceText(at.price, g.cur))} ${S}</b> or less` : `<b>${at.total}</b> offered at <b>${esc(priceText(at.price, g.cur))} ${S}</b> or more`;
    };
    const over = (e) => { const svg = e.target.closest?.('svg.dp'), r = svg?.getBoundingClientRect(); if (r?.width) show(svg, ((e.clientX - r.left) / r.width) * 600); };
    root.addEventListener('pointermove', over); root.addEventListener('pointerdown', over);
    root.addEventListener('keydown', (e) => { const svg = e.target.closest?.('svg.dp'); if (!svg || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return; e.preventDefault(); show(svg, (depthNow?.at ?? 0) + (e.key === 'ArrowLeft' ? -12 : 12)); });
  }
  return { html, preview, wire };
}
