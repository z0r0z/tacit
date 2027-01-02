// The shop's market view, the page's side: the strip over the shelf (floor, best offer, last sale, what is listed and what sold, with the floor's week as a line), the floor's history
// as a chart with the sales on it and what traded under it, every collection side by side, and a card's sale price in its history. What it shows is worked out in shop/market-core.js
// and shop/book-core.js (pure, tested); the data is the API's /shop/market and /shop/market/history, and the sales feed the page already reads.
import { COLLECTIONS, WIDE, agoText, filterCards, kindOf } from '/shop/cards.js?cb=9ec80362';
import { floorBest, liveOffers } from '/shop/offers.js?cb=3f9d83af';
import { MARKET_API, DASH, weiOf, priceText, amountText, dollars, windowText, vsFloor, keyOfKind, rowFor, tableRows, floorsFromList, cleanMarket, totals, RANGES, rangeDays, cleanPoints, pickPoints, withFloors, axisEnds, lineFor, salesOn, nearest, pointText, summaryText, FEW, saleOf, saleText, nextIndex } from '/shop/market-core.js?cb=246c468f';
import { barsOf, pctOver, underText } from '/shop/book-core.js?cb=a354b19f';
const lc = (a) => String(a || '').toLowerCase();

// ============================ the page ============================
const SS_KEY = 'tacit-shop-market-v1';
const CSS = `
.mk-tab { width: 100%; border-collapse: collapse; font-size: 13.5px; }
.mk-tab th { text-align: right; font-weight: 400; font-size: 12px; color: var(--mute); padding: 0 10px 8px; white-space: nowrap; }
.mk-tab td { white-space: nowrap; padding: 0 10px; height: 54px; border-top: 1px solid var(--hair); text-align: right; }
.mk-tab th:first-child, .mk-tab td:first-child { text-align: left; padding-left: 0; } .mk-tab th:last-child, .mk-tab td:last-child { padding-right: 0; }
.mk-tab td:first-child { white-space: normal; } .mk-tab button { display: inline-flex; align-items: center; gap: 10px; min-height: 44px; padding: 0; border: 0; background: none; color: inherit; font: 500 14px/1.2 var(--sans); cursor: pointer; text-align: left; }
.mk-tab .kcthumb { width: 28px; height: 28px; }
.mk-tab button:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; border-radius: 6px; }
.mk-tab small { display: block; color: var(--mute); font-size: 12px; } .mk-tab .none { color: var(--mute); }
@media (hover: hover) { .mk-tab tbody tr:hover td { background: color-mix(in srgb, var(--ink) 3%, transparent); } .mk-tab tbody tr:hover button { text-decoration: underline; text-underline-offset: 3px; } }
@media (max-width: 720px) { .mk-tab .opt { display: none; } .mk-tab { font-size: 13px; } .mk-tab th, .mk-tab td { padding-inline: 5px; } .mk-tab td:nth-last-child(2) small { display: none; } }
.mk-chart { --mk-cl: #a8730a; } .mk-chart.mk-eth { --mk-cl: #4d63b0; }
@media (prefers-color-scheme: dark) { .mk-chart { --mk-cl: #e3b341; } .mk-chart.mk-eth { --mk-cl: #93a6ee; } }
.mk-ct { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; }
.mk-ctr { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.mk-now { margin: 0; font-size: 13px; color: var(--mute); }
.mk-now b { font-size: 20px; font-weight: 600; color: var(--ink); margin-right: 6px; }
.mk-now .up { color: var(--ok); } .mk-now .dn { color: var(--err); }
.mk-plot { position: relative; margin: 12px 0 0; padding-left: 48px; }
.mk-y { position: absolute; left: 0; top: 0; width: 42px; height: 180px; pointer-events: none; }
.mk-y span { position: absolute; right: 0; transform: translateY(-50%); font-size: 11px; line-height: 1; color: var(--mute); white-space: nowrap; }
.mk-plot svg { display: block; width: 100%; height: 180px; touch-action: pan-y; }
.mk-chart.wait .mk-plot { min-height: 267px; } .mk-plot svg.bars { height: 34px; margin-top: 4px; }
.mk-plot .g { stroke: var(--ink); stroke-opacity: .09; stroke-width: 1; vector-effect: non-scaling-stroke; }
.mk-plot svg:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; border-radius: 6px; }
.mk-plot .l { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; stroke: var(--mk-cl); }
.mk-plot .a { fill: var(--mk-cl); opacity: .1; }
.mk-plot .b { fill: var(--ink); opacity: .22; }
/* the plot fills its width (preserveAspectRatio none), so a point is a zero-length line with round caps: a circle would be stretched into an oval */
.mk-plot .sd, .mk-plot .hv { fill: none; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.mk-plot .sd { stroke: var(--card); stroke-width: 11; } .mk-plot .sd.c { stroke: var(--ok); stroke-width: 7; } .mk-plot .sd.c.over { stroke: var(--mute); }
.mk-plot .x { stroke: var(--ink); stroke-opacity: .5; stroke-width: 1; vector-effect: non-scaling-stroke; }
.mk-plot .hv { stroke-width: 11; stroke: var(--mk-cl); } .mk-plot .hv.core { stroke: var(--card); stroke-width: 6; }
.mk-ax { display: flex; justify-content: space-between; margin: 4px 0 0; font-size: 11.5px; color: var(--mute); }
.mk-leg { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 2px 16px; min-height: 20px; margin: 8px 0 0 48px; font-size: 12.5px; color: var(--mute); }
.mk-leg i { display: inline-block; width: 8px; height: 8px; margin: 0 6px 0 0; border-radius: 50%; background: var(--ok); } .mk-leg i.ln { width: 14px; height: 2px; border-radius: 1px; vertical-align: 3px; background: var(--mk-cl); } .mk-leg i.ov { background: var(--mute); } .mk-leg i.br { border-radius: 2px; background: color-mix(in srgb, var(--ink) 30%, transparent); }
.mk-leg span + span { margin-left: 14px; } .mk-tip { color: var(--ink); }
@media (max-width: 480px) { .mk-plot { padding-left: 40px; } .mk-y { width: 35px; } .mk-leg { margin-left: 0; } }
.mk-note { margin: 8px 0 0; font-size: 13px; color: var(--mute); }
.h-sale { display: block; color: var(--ink); font-weight: 500; cursor: help; }
.h-sale .tk { width: 13px; height: 13px; display: inline-block; vertical-align: -2px; margin-right: 4px; }
`;

export function mountMarket({ state: C, esc, prices, usdText, tac, sells = () => true, nameOf = (c, id) => `#${id}`, nowSec = () => Math.floor(Date.now() / 1000), sayVault = (v) => priceText(v, 2), fetchJson = null, onData = () => {} }) {
  const get = fetchJson || (async (url) => (await fetch(url, { signal: AbortSignal.timeout(8000) })).json());
  const TAC_MARK = '<svg class="tk" aria-hidden="true"><use href="#tk-tac"/></svg>', ETH_MARK = '<svg class="tk" aria-hidden="true"><use href="#tk-eth"/></svg>';
  const M = { data: null, at: 0, busy: false, hist: {}, days: 7, strip: null, chart: null, sig: '', csig: '', hover: null, cur: null };
  try { const st = document.createElement('style'); st.textContent = CSS; document.head.append(st); } catch { /* unstyled, still readable */ }
  try { const c = JSON.parse(sessionStorage.getItem(SS_KEY) || 'null'); if (c && nowSec() - c.saved < 600) M.data = cleanMarket(c.j); } catch { /* none */ }
  const tacUsd = () => prices()?.tacUsd || null, ethUsd = () => prices()?.ethUsd || null;
  const usd = (wei, eth) => { const v = dollars(wei, eth ? ethUsd() : tacUsd()); return v === null ? '' : usdText(v); };
  const make = (cls) => Object.assign(document.createElement('div'), { className: cls });
  const redraw = () => { M.sig = M.csig = ''; sync(); onData(); };

  async function readMarket() {
    if (M.busy || nowSec() - M.at < 30) return;
    M.busy = true; M.at = nowSec();
    try {
      const j = await get(MARKET_API), d = cleanMarket(j);
      if (d) { M.data = d; try { sessionStorage.setItem(SS_KEY, JSON.stringify({ saved: nowSec(), j })); } catch { /* no room */ } }
    } catch { M.at = nowSec() - 15; /* asked again in fifteen seconds; the strip keeps what it has (the shelf's own numbers, or nothing) */ }
    M.busy = false; redraw();
  }
  const histKey = (row, days) => `${row?.c}${row?.part ? `:${row.group}` : ''}:${days}`;
  async function readHistory(row, days) {
    const k = histKey(row, days), h = M.hist[k];
    if (h && (h.state === 'wait' || nowSec() - h.at < 300)) return;
    M.hist[k] = { state: 'wait', at: nowSec(), points: h?.points || null };
    try {
      const j = await get(`${MARKET_API}/history?c=${row.c}&days=${days}${row.part ? `&g=${row.group}` : ''}`);
      M.hist[k] = j?.ok && (!row.part || j.g === row.group) ? { state: 'ok', at: nowSec(), points: cleanPoints(j.points) } : { state: 'building', at: nowSec() - 240, points: null };
    } catch { M.hist[k] = { state: 'building', at: nowSec() - 240, points: h?.points || null }; }     // asked again within a minute
    redraw();
  }

  // ---- the strip over the shelf ----
  // Every cell is a label, a figure and one line under it, there from the first drawing (a dash until its number is known), so the shelf below it never moves.
  const mark = (eth) => (eth ? ETH_MARK : TAC_MARK), sym = (eth) => (eth ? 'ETH' : 'TAC');
  const cell = (label, big, small = '', title = '') => `<div${title ? ` title="${esc(title)}"` : ''}><dt>${label}</dt><dd>${big}</dd><dd class="s">${small || '&nbsp;'}</dd></div>`;
  const NONE = `<span class="q">${DASH}</span>`;
  const money = (wei, eth) => `${mark(eth)}${esc(priceText(wei, eth ? 4 : 2))} ${sym(eth)}`;
  const offersOf = (addr) => (C.bids ? floorBest(C.bids, { now: nowSec(), tac, sells })[lc(addr)] || { tac: null, eth: null } : null);
  // the best offer naming one NFT of a collection (of one of its groups, where it has them): shown where no offer for any of them stands
  const namedOf = (addr, part) => liveOffers(C.bids, { now: nowSec(), tac, sells }).find((o) => !o.anyId && lc(o.collection) === lc(addr) && (!part || kindOf(o.collection, o.ids[0]) === part)) || null;
  const forOne = (o) => `<button class="linkbtn" type="button" data-any="${esc(o.collection)}:${esc(String(o.ids[0]))}">for ${esc(nameOf(o.collection, String(o.ids[0])))}</button>`;
  function floorCell(f) {
    const eth = !weiOf(f?.tac) && !!weiOf(f?.eth), v = eth ? f.eth : f?.tac;
    if (!weiOf(v)) return cell('Floor', NONE, 'none listed');
    return cell('Floor', money(v, eth), [usd(v, eth) && esc(usd(v, eth)), !eth && weiOf(f.eth) ? `or ${esc(priceText(f.eth, 4))} ETH` : ''].filter(Boolean).join(' · '));
  }
  // what the collection's vault pays for any one of them at this moment, when no offer pays more
  function vaultPays(kind, b) {
    const pays = C.vaults?.[kind]?.sell ?? null;
    if (pays === null || (b?.eth && !(tacUsd() && ethUsd()))) return null;
    return !b || Number(pays) > Number(b.pays) * (b.eth ? ethUsd() / tacUsd() : 1) ? pays : null;
  }
  function offerCell(addr, f, part, kind) {
    const o = offersOf(addr), b = o && (o.tac || o.eth), pays = vaultPays(kind, b);
    if (pays !== null) return cell('Best offer', `${mark(false)}${esc(sayVault(pays))} ${sym(false)}`, `<a class="linkbtn" href="#${esc(kind)}/vault/sell">from the vault</a>`, 'What the vault pays for any one of them right now, after every fee');
    if (!o) return cell('Best offer', NONE);
    const one = b ? null : namedOf(addr, part);
    if (one) return cell('Best offer', money(one.pays, one.eth), forOne(one));
    if (!b) return cell('Best offer', '<span class="q">None yet</span>', '<button class="linkbtn" type="button" data-pane="book">Be the first</button>');
    const gap = pctOver(b.pays, weiOf(b.eth ? f?.eth : f?.tac));
    return cell('Best offer', money(b.pays, b.eth), [b.climbs ? 'rising' : '', gap ? esc(underText(b.pays, weiOf(b.eth ? f?.eth : f?.tac))) : ''].filter(Boolean).join(' · ') || (usd(b.pays, b.eth) ? esc(usd(b.pays, b.eth)) : ''));
  }
  function lastCell(row) {
    if (!row.last) return cell('Last sale', NONE, 'none yet');
    const v = vsFloor(row.last, row.floor);
    return cell('Last sale', money(row.last.price, row.last.eth), `${esc(agoText(row.last.at))}${v ? ` · ${esc(v.text.replace(' vs floor', ''))}` : ''}`, v ? 'The last sale against the cheapest listing now, in the same currency' : '');
  }
  const volOf = (t) => [t.tac !== DASH ? `${t.tac} TAC` : '', t.eth !== DASH ? `${t.eth} ETH` : ''].filter(Boolean).join(' + ');
  // a window of time is a figure when something sold in it: a count of zero is not news (the last sale says when the last one was), so its cell is left out and the strip closes up
  const winCell = (label, win) => { const t = windowText(win); return t.none || t.count === DASH ? '' : cell(label, `${esc(t.count)} sold`, esc(volOf(t))); };
  // the floor's week as a small line beside the figures: a way into the chart
  function sparkFor(row) {
    const h = M.hist[histKey(row, 7)], ps = h?.points ? withFloors(pickPoints(h.points, 7, nowSec())) : [];
    const cur = hasCur(ps, 'tac') ? 'tac' : 'eth', g = ps.length >= FEW ? lineFor(ps, KEYOF[cur], { w: 120, h: 34, px: 2, py: 4 }) : null;
    const said = g?.d ? `Floor over 7 days: ${summaryText(ps, 7)} Open the activity view` : 'Open the activity view';
    return `<button class="mk-spark" type="button" data-pane="activity" aria-label="${esc(said)}">${g?.d ? `<svg viewBox="0 0 120 34" preserveAspectRatio="none" aria-hidden="true"><path class="a" d="${g.area}"/><path class="l" d="${g.d}"/></svg><small>7 d floor</small>` : ''}</button>`;
  }
  function stripFor(kind) {
    const d = M.data;
    if (kind === 'all') {
      const t = d ? totals(d.collections) : null, all = (d?.collections || []).reduce((n, r) => ({ count: n.count + (r.salesAll?.count || 0), tac: n.tac + (weiOf(r.salesAll?.tac) || 0n), eth: n.eth + (weiOf(r.salesAll?.eth) || 0n) }), { count: 0, tac: 0n, eth: 0n });
      const on = (d?.collections || []).filter((r) => r.listed > 0).length;
      return `<dl class="mk-stats">${cell('For sale', esc(String(C.list?.length || t?.listed || DASH)), on ? `in ${on} collections` : '')}${winCell('Last 24 h', t?.sales24h)}${winCell('Last 7 days', t?.sales7d)}${winCell('All time', d ? { count: all.count, tac: all.tac, eth: all.eth } : null)}</dl>
        <button class="mk-spark txt" type="button" data-pane="book">Compare collections</button>`;
    }
    const row = d ? rowFor(d, kind) : null;
    if (!row) {
      // not arrived yet: the shelf's own numbers, the rest in its place as a dash
      const col = COLLECTIONS.concat(WIDE).find((c) => c.key === keyOfKind(kind));
      if (!col) return '';
      const fl = floorsFromList(filterCards(C.list || [], kind))[lc(col.address)] || { tac: null, eth: null, listed: 0 };
      return `<dl class="mk-stats">${floorCell(fl)}${offerCell(col.address, fl, kind === 'zombi' || kind === 'zorgified' ? kind : null, kind)}${cell('Last sale', NONE)}${cell('Listed', String(fl.listed))}${winCell('24 h', null)}${winCell('7 days', null)}</dl><span class="mk-spark"></span>`;
    }
    // the floor and the count are this shelf's own, once it is read
    const mine = C.list ? floorsFromList(filterCards(C.list, kind))[lc(row.c)] || { tac: null, eth: null, listed: 0 } : { ...row.floor, listed: row.listed }, all = windowText(row.salesAll);
    if (C.list && !mine.listed && !row.last && !offersOf(row.c)?.tac && !offersOf(row.c)?.eth && !namedOf(row.c, row.group)) return '';      // nothing listed, sold or offered: the page says that once, below
    return `<dl class="mk-stats"${row.key === 'zombi' && !row.group ? ' title="Sales are counted for all of Project Zombi: Zombis and Zorgified together"' : ''}>${floorCell(mine)}${offerCell(row.c, mine, row.group, kind)}${lastCell({ ...row, floor: mine })}${cell('Listed', mine.listed === null ? NONE : esc(String(mine.listed)), all.none || all.count === DASH ? '' : `${esc(all.count)} ever sold`)}${winCell('24 h', row.sales24h)}${winCell('7 days', row.sales7d)}</dl>${sparkFor(row)}`;
  }

  // ---- every collection side by side ----
  function tableHtml(thumb = () => '', open = () => true) {
    const d = M.data;
    if (!d) return '<p class="mk-note" role="status">Reading the market…</p>';
    const vol = (w) => { const x = windowText(w); return x.none || x.count === DASH ? `<span class="none">${DASH}</span>` : `${esc(x.count)}<small>${esc(volOf(x))}</small>`; };
    const rows = tableRows(d.collections).filter((r) => open(r.c)).sort((a, b) => (b.sales7d?.count || 0) - (a.sales7d?.count || 0) || (b.listed || 0) - (a.listed || 0));
    return `<table class="mk-tab"><caption class="sr">Every collection the shop sells</caption><thead><tr><th scope="col">Collection</th><th scope="col">Floor</th><th scope="col">Best offer</th><th scope="col">Listed</th><th scope="col" class="opt">Last sale</th><th scope="col">Sold, 7 d</th><th scope="col" class="opt">Sold in all</th></tr></thead><tbody>${rows.map((r) => {
      const eth = !r.floor.tac && !!r.floor.eth, f = eth ? r.floor.eth : r.floor.tac, o = offersOf(r.c), b = o && (o.tac || o.eth), one = o && !b ? namedOf(r.c, r.group) : null, none = `<span class="none">${DASH}</span>`;
      return `<tr><td><button type="button" data-mk-kind="${esc(r.key)}">${thumb(r.key)}<span>${esc(r.name)}</span></button></td><td>${f ? `${esc(priceText(f, eth ? 4 : 2))} ${sym(eth)}${usd(f, eth) ? `<small>${esc(usd(f, eth))}</small>` : ''}` : none}</td>
        <td>${b ? `${esc(priceText(b.pays, b.eth ? 4 : 2))} ${sym(b.eth)}${b.climbs ? '<small>rising</small>' : ''}` : one ? `${esc(priceText(one.pays, one.eth ? 4 : 2))} ${sym(one.eth)}<small>${forOne(one)}</small>` : none}</td><td>${r.listed ? esc(String(r.listed)) : none}</td><td class="opt">${r.last ? `${esc(priceText(r.last.price, r.last.eth ? 4 : 2))} ${sym(r.last.eth)}<small>${esc(agoText(r.last.at))}</small>` : none}</td><td>${vol(r.sales7d)}</td><td class="opt">${vol(r.salesAll)}</td></tr>`;
    }).join('')}</tbody></table>`;
  }

  // ---- the floor's chart ----
  // One currency at a time. Two floors in different units cannot share a vertical scale: drawn together each is squeezed into its own range and the two lines appear to cross
  // and diverge when nothing of the sort happened. So the chart shows one, with its own scale written down the side, and a switch when a collection has both.
  const KEYOF = { tac: 'floorTac', eth: 'floorEth' };
  const hasCur = (ps, c) => (ps || []).some((p) => weiOf(p[KEYOF[c]]) !== null);
  function curFor(ps) {
    if (M.cur && hasCur(ps, M.cur)) return M.cur;
    return hasCur(ps, 'tac') ? 'tac' : hasCur(ps, 'eth') ? 'eth' : 'tac';
  }
  const salesOf = (row) => (C.colSales?.[row.c] || C.sales?.sales || []).filter((s) => lc(s.c) === row.c && (!row.group || kindOf(s.c, s.id) === row.group));
  // the line and the sales on one scale
  function geoFor(ps, row) {
    const cur = curFor(ps), on = salesOn(ps, salesOf(row), KEYOF[cur]);
    return { cur, g: lineFor(ps, KEYOF[cur], { range: on.range }), sales: on.dots };
  }
  // the scale down the left of the plot: the high, the middle and the low of what is drawn, placed where the line's own padding puts them
  function axisY(g, cur) {
    if (g.lo === null) return '';
    const dp = cur === 'eth' ? 4 : 2, mid = g.lo + (g.hi - g.lo) / 2n, seen = new Set();
    return [[8.6, g.hi], [50, mid], [91.4, g.lo]].map(([pc, v]) => {
      const t = amountText(v, dp);
      if (seen.has(t) && g.hi !== g.lo) return '';                        // two ticks that read the same say nothing twice
      seen.add(t);
      return `<span style="top:${pc}%">${esc(t)}</span>`;
    }).join('');
  }
  const gridY = () => [12, 70, 128].map((y) => `<line class="g" x1="0" x2="600" y1="${y}" y2="${y}"/>`).join('');
  // what the window did, in the chosen currency: where the floor stands now and how far it moved
  function moveText(ps, cur) {
    const dp = cur === 'eth' ? 4 : 2, v = ps.map((p) => weiOf(p[KEYOF[cur]])).filter((x) => x !== null);
    if (!v.length) return '';
    const a = v[0], b = v[v.length - 1], label = RANGES.find(([n]) => n === Number(M.days))?.[1] || `${M.days} d`;
    if (a === b) return `<b>${esc(amountText(b, dp))} ${sym(cur === 'eth')}</b> <span>floor, level over ${esc(label)}</span>`;
    return `<b>${esc(amountText(b, dp))} ${sym(cur === 'eth')}</b> <span class="${b > a ? 'up' : 'dn'}">${b > a ? '\u25B2' : '\u25BC'} ${esc(pctOver(b, a) || '0%')}</span> <span>floor, over ${esc(label)}</span>`;
  }
  function chartFor(row) {
    const h = M.hist[histKey(row, M.days)], ranges = `<div class="seg" role="group" aria-label="Chart range">${RANGES.map(([n, t]) => `<button type="button" data-mk-days="${n}" aria-pressed="${M.days === n}">${t}</button>`).join('')}</div>`;
    const head = (left, extra = '') => `<div class="mk-ct"><p class="mk-now">${left}</p><div class="mk-ctr">${extra}${ranges}</div></div>`;
    const quiet = (text) => `<div class="mk-chart">${head('Floor price')}<p class="mk-note" role="status">${text}</p></div>`;
    if (!h || h.state === 'wait' && !h.points) return `<div class="mk-chart wait">${head('Reading the history…')}<div class="mk-plot"><svg viewBox="0 0 600 140" aria-hidden="true">${gridY()}</svg></div></div>`;
    if (h.state === 'building') return quiet('The price history builds up hour by hour: it starts here.');
    const ps = withFloors(pickPoints(h.points, M.days, nowSec()));
    if (!ps.length) return quiet('Nothing in this window yet.');
    // a few points make a line that says nothing: until there are enough, one quiet line instead of a chart that takes half the screen
    if (ps.length < FEW) return quiet(`The price history builds up hour by hour (${ps.length} ${ps.length === 1 ? 'point' : 'points'} so far); the chart appears once there is enough.`);
    const { cur, g, sales } = geoFor(ps, row), both = hasCur(ps, 'tac') && hasCur(ps, 'eth'), sum = summaryText(ps, M.days);
    const pick = both ? `<div class="seg" role="group" aria-label="Currency">${[['tac', 'TAC'], ['eth', 'ETH']].map(([k, t]) => `<button type="button" data-mk-cur="${k}" aria-pressed="${cur === k}">${t}</button>`).join('')}</div>` : '';
    if (!g.dots.length) return quiet(esc(sum));
    const bars = barsOf(cleanPoints(h.points).filter((p) => p.t >= ps[0].t && p.t <= ps[ps.length - 1].t), 'sales', 48), top = Math.max(1, ...bars.map((b) => b.n)), bw = 588 / (bars.length || 1);
    const said = `${moveText(ps, cur).replace(/<[^>]*>/g, '')}. ${sum} ${sales.length} ${sales.length === 1 ? 'sale' : 'sales'} on the chart. Use the left and right arrow keys to read each point.`;
    return `<div class="mk-chart mk-${cur}">${head(moveText(ps, cur), pick)}
      <div class="mk-plot"><div class="mk-y" aria-hidden="true">${axisY(g, cur)}</div>
        <svg class="plot" viewBox="0 0 600 140" preserveAspectRatio="none" role="img" tabindex="0" aria-label="${esc(said)}" data-mk-n="${ps.length}">${gridY()}${g.area ? `<path class="a" d="${g.area}"/>` : ''}${g.d ? `<path class="l" d="${g.d}"/>` : ''}${sales.map((q) => `<path class="sd" d="M${q.x} ${q.y}h0"/><path class="sd c${q.over ? ' over' : ''}" d="M${q.x} ${q.y}h0"/>`).join('')}<line class="x" x1="0" x2="0" y1="0" y2="140" visibility="hidden"/></svg>
        ${bars.some((b) => b.n) ? `<svg class="bars" viewBox="0 0 600 34" preserveAspectRatio="none" aria-hidden="true">${bars.map((b, i) => (b.n ? `<rect class="b" x="${(6 + i * bw).toFixed(1)}" width="${Math.max(2, bw - 2).toFixed(1)}" y="${(34 - (b.n / top) * 34).toFixed(1)}" height="${((b.n / top) * 34).toFixed(1)}"/>` : '')).join('')}</svg>` : ''}
        <div class="mk-ax" aria-hidden="true">${axisEnds(ps).map((t, i) => `<span>${t}${i ? ' UTC' : ''}</span>`).join('')}</div></div>
      <div class="mk-leg"><span><span><i class="ln"></i>Floor</span>${sales.some((q) => !q.over) ? '<span><i></i>A sale</span>' : ''}${sales.some((q) => q.over) ? '<span><i class="ov"></i>A sale above this range</span>' : ''}${bars.some((b) => b.n) ? '<span><i class="br"></i>NFTs sold</span>' : ''}</span><span class="mk-tip" aria-live="polite" data-mk-tip></span></div></div>`;
  }

  // ---- hover / keys on the chart ----
  // the drawn points of the chart now showing: their indexes and x positions (a point is on the chart when either currency has a floor in it)
  function plot() {
    const h = M.hist[histKey(M.row, M.days)], ps = h?.points ? withFloors(pickPoints(h.points, M.days, nowSec())) : [];
    if (!ps.length) return { ps, g: { dots: [] }, cur: 'tac', xs: [] };
    const { cur, g } = geoFor(ps, M.row);
    const xs = g.dots.map((q) => [q.i, q.x]).sort((a, b) => a[0] - b[0]);
    return { ps, g, cur, xs };
  }
  function showPoint(svg, i) {
    const { ps, g, cur, xs } = plot(), p = ps[i], tip = svg.closest('.mk-chart').querySelector('[data-mk-tip]'), line = svg.querySelector('.x');
    if (!p) return;
    M.hover = i;
    svg.querySelectorAll('.hv').forEach((e) => e.remove());
    const x = xs.find((q) => q[0] === i)?.[1];
    if (x === undefined) line.setAttribute('visibility', 'hidden');
    else { line.setAttribute('x1', x); line.setAttribute('x2', x); line.setAttribute('visibility', 'visible'); }
    const q = g.dots.find((z) => z.i === i);
    if (q) {
      for (const k of ['hv', 'hv core']) {      // a ring: the currency's colour, then the paper over its middle
        const c = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        c.setAttribute('class', k); c.setAttribute('d', `M${q.x} ${q.y}h0`);
        svg.append(c);
      }
    }
    if (tip) tip.textContent = pointText(p, cur) + (p.sales ? ` · ${p.sales} sold` : '');
  }
  function wire(el) {
    el.addEventListener('click', (e) => {
      const day = e.target.closest?.('[data-mk-days]'), cu = e.target.closest?.('[data-mk-cur]');
      if (day) { M.days = rangeDays(day.dataset.mkDays); redraw(); }
      else if (cu) { M.cur = cu.dataset.mkCur === 'eth' ? 'eth' : 'tac'; redraw(); }
    });
    const move = (e) => {
      const svg = e.target.closest?.('.mk-plot svg.plot'), r = svg?.getBoundingClientRect();
      if (!svg || !r.width) return;
      const { xs } = plot(), j = nearest(xs.map((q) => q[1]), ((e.clientX - r.left) / r.width) * 600);
      if (j >= 0) showPoint(svg, xs[j][0]);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerdown', move);
    el.addEventListener('pointerleave', () => { const svg = el.querySelector('.mk-plot svg.plot'); svg?.querySelector('.x')?.setAttribute('visibility', 'hidden'); svg?.querySelectorAll('.hv').forEach((n) => n.remove()); });
    el.addEventListener('keydown', (e) => {
      const svg = e.target.closest?.('.mk-plot svg.plot');
      if (!svg || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      const { xs } = plot();
      if (!xs.length) return;
      e.preventDefault();
      const at = xs.findIndex((q) => q[0] === M.hover), step = e.key === 'Home' ? 0 : e.key === 'End' ? xs.length - 1 : at < 0 ? (e.key === 'ArrowLeft' ? xs.length - 1 : 0) : Math.max(0, Math.min(xs.length - 1, at + (e.key === 'ArrowLeft' ? -1 : 1)));
      showPoint(svg, xs[step][0]);
    });
  }

  // ---- the hooks ----
  // strip() and chart() are the two parts as elements, made once and put where the page lays them; sync() brings both up to date, and draws one again only when what it shows changed.
  const strip = () => (M.strip ||= make('mk-host'));
  const chart = () => { if (!M.chart) { M.chart = make('mk-chart-host'); wire(M.chart); } return M.chart; };
  function sync() {
    if (!C.loaded && C.pane !== 'activity') return;
    readMarket();
    const kind = C.kind || 'all', row = M.data && kind !== 'all' ? rowFor(M.data, kind) : null;
    M.row = row;
    if (row) { readHistory(row, 7); if (M.days !== 7 && C.pane === 'activity') readHistory(row, M.days); }
    const histSig = (d) => (row ? JSON.stringify(M.hist[histKey(row, d)]?.points?.length ?? M.hist[histKey(row, d)]?.state) : '');
    const bid = C.bids ? JSON.stringify(row ? offersOf(row.c) : C.bids.length, (k, v) => (typeof v === 'bigint' ? v.toString() : k === 'bidder' || k === 'ids' ? undefined : v)) : '';
    const base = [kind, M.data?.at, M.data?.collections.length, C.list?.length, prices()?.tacUsd, prices()?.ethUsd, Math.floor(nowSec() / 60)];
    const one = C.bids && row && !offersOf(row.c).tac && !offersOf(row.c).eth ? namedOf(row.c, row.group) : null, named = one ? `${one.id}:${one.pays}:${nameOf(one.collection, String(one.ids[0]))}` : '';
    const sig = [...base, bid, named, C.vaults?.[kind]?.sell ?? '', histSig(7)].join('|'), csig = [...base, M.days, M.cur, histSig(M.days), C.sales?.sales?.length, row ? C.colSales?.[row.c]?.length : 0].join('|');
    if (sig !== M.sig) { M.sig = sig; strip().innerHTML = stripFor(kind); }
    if (C.pane === 'activity' && csig !== M.csig) { M.csig = csig; M.hover = null; chart().innerHTML = row ? chartFor(row) : M.data || kind === 'all' ? '' : chartFor({ c: '', group: '' }); }
  }
  // a card's history row: what it sold for, when the shop sold it (empty for any other row)
  function saleTag(x) {
    const s = saleOf(x);
    if (!s) return '';
    const u = usd(s.price, s.eth);
    return `<span class="h-sale"${u ? ` title="Worth about ${esc(u)} at today's price, not at the price of the day"` : ''}>${s.eth ? ETH_MARK : TAC_MARK}${esc(saleText(s))}</span>`;
  }
  // the next picture to read: one that is on screen (or close below it) before the ones further down the shelf, which the queue would otherwise take in the order they were found
  function nextArt(queue) {
    if (queue.length > 1) {
      const vis = new Set(), h = window.innerHeight || 800;
      for (const el of document.querySelectorAll('#cards [data-art]')) { const r = el.getBoundingClientRect(); if (r.width && r.bottom > -200 && r.top < h + 400) vis.add(el.dataset.art); }
      return queue.splice(nextIndex(queue, vis), 1)[0];
    }
    return queue.shift();
  }
  return { strip, chart, sync, tableHtml, floorOf: (kind) => (M.data ? rowFor(M.data, kind)?.floor || null : null), saleTag, nextArt, _state: M, _redraw: redraw };
}
