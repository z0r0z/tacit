// The shop's market view, the page's side: a collection header (floor, listed, best offer, sales, last sale), the floor's history as a small drawn chart, and a card's sale price in
// its history. What it shows is worked out in shop/market-core.js (pure, tested); the data is the API's /shop/market and /shop/market/history.
import { COLLECTIONS, WIDE, agoText } from '/shop/cards.js?cb=6223144b';
import { floorBest } from '/shop/offers.js?cb=3c93be10';
import { MARKET_API, DASH, weiOf, priceText, amountText, dollars, windowText, vsFloor, keyOfKind, rowFor, floorsFromList, cleanMarket, totals, marketLine, activeRows, RANGES, rangeDays, cleanPoints, pickPoints, withFloors, axisEnds, lineFor, nearest, pointText, summaryText, FEW, saleOf, saleText, nextIndex } from '/shop/market-core.js?cb=40676cda';
const lc = (a) => String(a || '').toLowerCase();

// ============================ the page ============================
const SS_KEY = 'tacit-shop-market-v1';
const CSS = `
.mk { margin: 12px 0 0; padding: 14px 14px 12px; border: 1px solid var(--hair); border-radius: 14px; background: color-mix(in srgb, var(--card) 70%, transparent); --mk-tac: #a8730a; --mk-eth: #4d63b0; }
@media (prefers-color-scheme: dark) { .mk { --mk-tac: #e3b341; --mk-eth: #93a6ee; } }
.mk-h { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 2px 12px; }
.mk-h h3 { margin: 0; font: 400 22px/1.15 var(--serif); }
.mk-h span { font-size: 11.5px; color: var(--mute); }
.mk-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 10px 0 0; padding: 0; }
.mk-stats > div { display: grid; gap: 1px; align-content: start; padding: 8px 10px; border: 1px solid var(--hair); border-radius: 10px; min-width: 0; }
.mk-stats dt { font-size: 11px; color: var(--mute); }
.mk-stats dd { margin: 0; font-size: 14px; font-weight: 500; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.mk-stats dd .tk { width: 14px; height: 14px; display: inline-block; vertical-align: -2px; margin-right: 5px; }
.mk-stats dd.q { font-weight: 400; color: var(--mute); font-size: 12.5px; }
.mk-stats dd small, .mk-stats dd em { display: block; font-style: normal; font-weight: 400; font-size: 11.5px; color: var(--mute); }
.mk-stats dd + dd { margin-top: 2px; }
@media (max-width: 640px) { .mk-stats { grid-template-columns: 1fr 1fr; } .mk { padding: 12px 10px 10px; } }
.mk.compact .mk-stats > div { padding: 6px 9px; }
.mk.quiet { padding: 4px 2px 2px; border: 0; background: none; margin: 10px 0 2px; }
.mk-line { margin: 0; font-size: 13px; color: var(--mute); display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; }
.mk-line b { color: var(--ink); font-weight: 500; }
.mk-up { color: #2f9e5b; font-size: 10px; margin-right: -2px; }
.mk-fold > summary { list-style: none; cursor: pointer; }
.mk-fold > summary::-webkit-details-marker { display: none; }
.mk-fold > summary:focus-visible { outline: 2px solid var(--ink); outline-offset: 3px; border-radius: 4px; }
.mk-more { margin-left: 4px; font-size: 11.5px; color: var(--mute); opacity: .8; }
.mk-more::after { content: ' \\25BE'; }
.mk-fold[open] .mk-more::after { content: ' \\25B4'; }
.mk-tab { width: 100%; margin: 12px 0 0; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
.mk-tab th { text-align: left; font-weight: 400; font-size: 11px; color: var(--mute); padding: 0 6px 4px 0; }
.mk-tab td { padding: 6px 6px 6px 0; border-top: 1px solid var(--hair); vertical-align: top; }
.mk-tab td:first-child { font-weight: 500; }
.mk-tab button { all: unset; cursor: pointer; border-bottom: 1px solid var(--hair-2); }
.mk-tab button:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.mk-tab td small { display: block; color: var(--mute); font-size: 11.5px; }
@media (max-width: 520px) { .mk-tab .opt { display: none; } }
.mk-chart { margin: 14px 0 0; }
.mk-ct { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; }
.mk-ct h4 { margin: 0; font-size: 13px; font-weight: 500; color: var(--mute); }
.mk-r { display: flex; gap: 4px; }
.mk-r button { min-height: 30px; padding: 3px 10px; background: transparent; border: 1px solid var(--hair-2); border-radius: 999px; font-size: 12px; cursor: pointer; color: inherit; }
.mk-r button[aria-pressed="true"] { background: var(--ink); color: var(--paper); border-color: var(--ink); }
@media (pointer: coarse) { .mk-r button { min-height: 40px; padding: 6px 14px; } }
.mk-leg { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 8px 0 0; font-size: 11.5px; color: var(--mute); font-variant-numeric: tabular-nums; }
.mk-leg i { display: inline-block; width: 18px; height: 0; border-top: 2px solid var(--mk-tac); vertical-align: 3px; margin-right: 5px; }
.mk-leg i.e { border-top: 2px dashed var(--mk-eth); }
.mk-plot { position: relative; margin: 6px 0 0; }
.mk-plot svg { display: block; width: 100%; height: 150px; touch-action: pan-y; border-radius: 8px; background: color-mix(in srgb, var(--ink) 3%, transparent); }
.mk-plot svg:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.mk-plot .l { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.mk-plot .l.t { stroke: var(--mk-tac); } .mk-plot .l.e { stroke: var(--mk-eth); stroke-dasharray: 5 4; }
.mk-plot .a { fill: var(--mk-tac); opacity: .13; }
/* the plot fills its width (preserveAspectRatio none), so a point is a zero-length line with round caps: a circle would be stretched into an oval */
.mk-plot .dt, .mk-plot .de, .mk-plot .hv { fill: none; stroke-linecap: round; stroke-width: 5; vector-effect: non-scaling-stroke; }
.mk-plot svg.few .dt, .mk-plot svg.few .de { stroke-width: 7; }
.mk-plot .dt { stroke: var(--mk-tac); } .mk-plot .de { stroke: var(--mk-eth); }
.mk-plot .x { stroke: var(--ink); stroke-opacity: .5; stroke-width: 1; vector-effect: non-scaling-stroke; }
.mk-plot .hv { stroke-width: 11; } .mk-plot .hv.core { stroke: var(--paper); stroke-width: 6; }
.mk-ax { display: flex; justify-content: space-between; margin: 4px 2px 0; font-size: 11px; color: var(--mute); font-variant-numeric: tabular-nums; }
.mk-tip { min-height: 18px; margin: 6px 0 0; font-size: 12px; color: var(--ink); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.mk-sum { margin: 4px 0 0; font-size: 12px; color: var(--mute); }
.mk-note { margin: 8px 0 0; font-size: 12.5px; color: var(--mute); }
.h-sale { display: block; color: var(--ink); font-weight: 500; cursor: help; }
.h-sale .tk { width: 13px; height: 13px; display: inline-block; vertical-align: -2px; margin-right: 4px; }
@media (prefers-reduced-motion: no-preference) { .mk-plot .l { animation: mkdraw .5s ease-out both; } @keyframes mkdraw { from { opacity: 0; } to { opacity: 1; } } }
`;

export function mountMarket({ state: C, esc, prices, usdText, tac, sells = () => true, rootEl = document, nowSec = () => Math.floor(Date.now() / 1000), fetchJson = null, setTimer = setTimeout }) {
  const get = fetchJson || (async (url) => (await fetch(url, { signal: AbortSignal.timeout(8000) })).json());
  const TAC_MARK = '<svg class="tk" aria-hidden="true"><use href="#tk-tac"/></svg>', ETH_MARK = '<svg class="tk" aria-hidden="true"><use href="#tk-eth"/></svg>';
  const M = { data: null, at: 0, busy: false, hist: {}, days: 7, host: null, sig: '', hover: null, open: false };
  try { const st = document.createElement('style'); st.textContent = CSS; document.head.append(st); } catch { /* unstyled, still readable */ }
  try { const c = JSON.parse(sessionStorage.getItem(SS_KEY) || 'null'); if (c && nowSec() - c.saved < 600) M.data = cleanMarket(c.j); } catch { /* none */ }
  const tacUsd = () => prices()?.tacUsd || null, ethUsd = () => prices()?.ethUsd || null;
  const usd = (wei, eth) => { const v = dollars(wei, eth ? ethUsd() : tacUsd()); return v === null ? '' : usdText(v); };
  const host = () => (M.host ||= Object.assign(document.createElement('div'), { className: 'mk-host' }));
  const redraw = () => { M.sig = ''; sync(); };

  async function readMarket() {
    if (M.busy || nowSec() - M.at < 30) return;
    M.busy = true; M.at = nowSec();
    try {
      const j = await get(MARKET_API), d = cleanMarket(j);
      if (d) { M.data = d; try { sessionStorage.setItem(SS_KEY, JSON.stringify({ saved: nowSec(), j })); } catch { /* no room */ } }
    } catch { M.at = 0; /* the strip keeps what it has (the shelf's own numbers, or nothing) */ }
    M.busy = false; redraw();
  }
  async function readHistory(row) {
    const k = `${row.c}:${M.days}`, h = M.hist[k];
    if (h && (h.state === 'wait' || nowSec() - h.at < 300)) return;
    M.hist[k] = { state: 'wait', at: nowSec(), points: h?.points || null };
    try {
      const j = await get(`${MARKET_API}/history?c=${row.c}&days=${M.days}`);
      M.hist[k] = j?.ok ? { state: 'ok', at: nowSec(), points: cleanPoints(j.points) } : { state: 'building', at: nowSec() - 240, points: null };
    } catch { M.hist[k] = { state: 'building', at: nowSec() - 240, points: null }; }     // asked again within a minute
    redraw();
  }

  // ---- markup ----
  const priceCell = (wei, eth) => (weiOf(wei) ? `<dd>${eth ? ETH_MARK : TAC_MARK}${esc(priceText(wei, eth ? 4 : 2))} ${eth ? 'ETH' : 'TAC'}${usd(wei, eth) ? `<em>≈ ${esc(usd(wei, eth))}</em>` : ''}</dd>` : `<dd class="q">${DASH} ${eth ? 'ETH' : 'TAC'}</dd>`);
  const winCell = (label, win) => {
    const t = windowText(win);
    if (t.none) return '';                                              // nothing sold in the window: nothing to say
    return `<div><dt>${label}</dt><dd>${esc(t.count)} ${t.count === '1' ? 'sale' : 'sales'}</dd>${t.tac !== DASH ? `<dd>${TAC_MARK}${esc(t.tac)} TAC</dd>` : ''}${t.eth !== DASH ? `<dd>${ETH_MARK}${esc(t.eth)} ETH</dd>` : ''}${t.count === DASH ? `<dd class="q">${DASH}</dd>` : ''}</div>`;
  };
  function offersFor(addr) {
    if (!C.bids) return null;
    return floorBest(C.bids, { now: nowSec(), tac, sells })[lc(addr)] || { tac: null, eth: null };
  }
  const offerCell = (addr) => {
    const o = offersFor(addr);
    if (!o) return `<div><dt>Best offer</dt><dd class="q">${DASH}</dd></div>`;
    const bits = [o.tac && priceCell(o.tac.pays, false), o.eth && priceCell(o.eth.pays, true)].filter(Boolean);
    return `<div><dt>Best offer</dt>${bits.length ? bits.join('') : '<dd class="q">None yet</dd>'}</div>`;
  };
  function lastCell(row) {
    if (!row.last) return '';
    const v = vsFloor(row.last, row.floor);
    return `<div><dt>Last sale</dt>${priceCell(row.last.price, row.last.eth)}<dd><small${v ? ' title="The last sale price against the cheapest listing now, in the same currency"' : ''}>${esc(agoText(row.last.at))}${v ? ` · ${esc(v.text)}` : ''}</small></dd></div>`;
  }
  function stripFor(row, kind) {
    const floor = row.floor, listed = row.listed;
    const note = kind === 'zorgified' ? 'Zorgified Zombis are Project Zombi tokens: these are the collection\'s numbers' : '';
    return `<div class="mk-h"><h3>${esc(row.name)}</h3>${note ? `<span>${esc(note)}</span>` : ''}</div>
      <dl class="mk-stats"><div><dt>Floor</dt>${priceCell(floor.tac, false)}${priceCell(floor.eth, true)}</div>
        <div><dt>Listed</dt><dd>${listed === null ? DASH : esc(String(listed))}</dd></div>${offerCell(row.c)}${lastCell(row)}
        ${winCell('24 h', row.sales24h)}${winCell('7 d', row.sales7d)}</dl>`;
  }
  // The all-collections view: one quiet line of what sold (the last 24 h, else the week) with a breakdown that opens on a tap, and only the collections that sold. A collection with
  // nothing sold has no row (its chip is above), and a window with no sales is a dash, not a sentence about what has not happened. Nothing sold in a week: no section at all.
  const cellWin = (w) => { const x = windowText(w); return x.none || x.count === DASH ? DASH : `${esc(x.count)}${x.tac !== DASH ? `<small>${esc(x.tac)} TAC</small>` : ''}${x.eth !== DASH ? `<small>${esc(x.eth)} ETH</small>` : ''}`; };
  function tableFor(d) {
    const line = marketLine(totals(d.collections)), rows = activeRows(d.collections);
    if (!line) return '';
    const head = `<span class="mk-up" aria-hidden="true">&#9650;</span><b>${esc(String(line.count))} sold</b> ${esc(line.when)}${line.volume ? ` · ${esc(line.volume)} traded` : ''}`;
    if (!rows.length) return `<p class="mk-line">${head}</p>`;
    const body = rows.map((r) => {
      const tacF = r.floor.tac, ethF = r.floor.eth;
      return `<tr><td><button type="button" data-mk-kind="${esc(r.key)}" aria-label="Show ${esc(r.name)}">${esc(r.name)}</button></td>
        <td>${tacF ? `${esc(priceText(tacF))} TAC` : DASH}${ethF ? `<small>${esc(priceText(ethF, 4))} ETH</small>` : ''}</td>
        <td>${r.listed ?? DASH}</td><td>${cellWin(r.sales24h)}</td><td class="opt">${cellWin(r.sales7d)}</td></tr>`;
    }).join('');
    return `<details class="mk-fold" data-mk-fold${M.open ? ' open' : ''}><summary class="mk-line">${head}<span class="mk-more">By collection</span></summary>
      <table class="mk-tab"><caption class="sr" hidden>Collections that sold</caption><thead><tr><th scope="col">Collection</th><th scope="col">Floor</th><th scope="col">Listed</th><th scope="col">24 h</th><th scope="col" class="opt">7 d</th></tr></thead><tbody>${body}</tbody></table></details>`;
  }
  // both currencies' lines; a currency whose floor never moved is a level line, and when both are level they sit apart (each has its own scale: one on the other would hide it)
  function geoFor(ps) {
    const tac = lineFor(ps, 'floorTac'), eth = lineFor(ps, 'floorEth');
    if (tac.dots.length && eth.dots.length && tac.lo === tac.hi && eth.lo === eth.hi) return { tac: lineFor(ps, 'floorTac', { flatAt: 0.62 }), eth: lineFor(ps, 'floorEth', { flatAt: 0.38 }) };
    return { tac, eth };
  }
  function chartFor(row) {
    const h = M.hist[`${row.c}:${M.days}`], ranges = `<div class="mk-r" role="group" aria-label="Chart range">${RANGES.map(([n, t]) => `<button type="button" data-mk-days="${n}" aria-pressed="${M.days === n}">${t}</button>`).join('')}</div>`;
    const head = `<div class="mk-ct"><h4>Floor price</h4>${ranges}</div>`;
    if (!h || h.state === 'wait' && !h.points) return `<div class="mk-chart">${head}<p class="mk-note" role="status">Reading the history…</p></div>`;
    if (h.state === 'building') return `<div class="mk-chart">${head}<p class="mk-note">The price history builds up hour by hour: it starts here.</p></div>`;
    const ps = withFloors(pickPoints(h.points, M.days, nowSec()));
    if (!ps.length) return `<div class="mk-chart">${head}<p class="mk-note">The price history builds up hour by hour: nothing in this window yet.</p></div>`;
    // a few points make a line that says nothing: until there are enough, one quiet line instead of a chart that takes half the screen
    if (ps.length < FEW) return `<div class="mk-chart mk-few"><p class="mk-note">Floor price history builds up hour by hour (${ps.length} ${ps.length === 1 ? 'point' : 'points'} so far); the chart appears once there is enough.</p></div>`;
    const geo = geoFor(ps);
    if (!geo.tac.dots.length && !geo.eth.dots.length) return `<div class="mk-chart">${head}<p class="mk-note">${esc(summaryText(ps, M.days))}</p></div>`;
    const sum = summaryText(ps, M.days), few = ps.length < FEW;
    const lay = (g, cls, dc) => `${cls === 't' && g.area ? `<path class="a" d="${g.area}"/>` : ''}${g.d ? `<path class="l ${cls}" d="${g.d}"/>` : ''}${g.dots.length <= 60 ? g.dots.map((q) => `<path class="${dc}" d="M${q.x} ${q.y}h0"/>`).join('') : ''}`;
    const rng = (g, sym, dp) => (g.lo === null ? '' : g.lo === g.hi ? `${esc(amountText(g.lo, dp))} ${sym}` : `${esc(amountText(g.lo, dp))} – ${esc(amountText(g.hi, dp))} ${sym}`);
    return `<div class="mk-chart">${head}
      <div class="mk-leg">${geo.tac.dots.length ? `<span><i></i>TAC floor ${rng(geo.tac, 'TAC', 2)}</span>` : ''}${geo.eth.dots.length ? `<span><i class="e"></i>ETH floor ${rng(geo.eth, 'ETH', 4)}</span>` : ''}</div>
      <div class="mk-plot"><svg viewBox="0 0 600 140" preserveAspectRatio="none" class="${few ? 'few' : ''}" role="img" tabindex="0" aria-label="${esc(sum)} Use the left and right arrow keys to read each point." data-mk-n="${ps.length}">${lay(geo.eth, 'e', 'de')}${lay(geo.tac, 't', 'dt')}<line class="x" x1="0" x2="0" y1="0" y2="140" visibility="hidden"/></svg>
        <div class="mk-ax" aria-hidden="true">${axisEnds(ps).map((t, i) => `<span>${t}${i ? ' UTC' : ''}</span>`).join('')}</div></div>
      <div class="mk-tip" aria-live="polite" data-mk-tip>${few ? '' : 'Point at the chart to read a time and its floor.'}</div>
      <p class="mk-sum">${esc(sum)}</p>${few ? `<p class="mk-note">The price history builds up hour by hour: ${ps.length} ${ps.length === 1 ? 'point' : 'points'} so far.</p>` : ''}</div>`;
  }
  function markup(kind) {
    const d = M.data;
    if (!d) {
      // not arrived yet: the shelf's own numbers for a chosen collection, otherwise nothing (no skeleton: the shelf is what the person came for)
      const col = kind === 'all' ? null : COLLECTIONS.concat(WIDE).find((c) => c.key === (keyOfKind(kind)));
      if (!col || !C.list?.length) return '';
      const fl = floorsFromList(C.list)[lc(col.address)] || { tac: null, eth: null, listed: 0 };
      return `<div class="mk-h"><h3>${esc(col.name)}</h3></div><dl class="mk-stats"><div><dt>Floor</dt>${priceCell(fl.tac && String(fl.tac), false)}${priceCell(fl.eth && String(fl.eth), true)}</div><div><dt>Listed</dt><dd>${fl.listed}</dd></div>${offerCell(col.address)}</dl>`;
    }
    if (kind === 'all') return tableFor(d);
    const row = rowFor(d, kind);
    return row ? stripFor(row, kind) + chartFor(row) : '';
  }

  // ---- hover / keys on the chart ----
  // the drawn points of the chart now showing: their indexes and x positions (a point is on the chart when either currency has a floor in it)
  function plot() {
    const h = M.hist[`${M.rowC}:${M.days}`], ps = h?.points ? withFloors(pickPoints(h.points, M.days, nowSec())) : [];
    const { tac: g, eth: ge } = geoFor(ps), at = new Map();
    for (const q of [...ge.dots, ...g.dots]) at.set(q.i, q.x);
    const xs = [...at.entries()].sort((a, b) => a[0] - b[0]);
    return { ps, g, ge, xs };
  }
  function showPoint(svg, i) {
    const { ps, g, ge, xs } = plot(), p = ps[i], tip = svg.parentNode.nextElementSibling, cur = svg.querySelector('.x');
    if (!p) return;
    M.hover = i;
    svg.querySelectorAll('.hv').forEach((e) => e.remove());
    const x = xs.find((q) => q[0] === i)?.[1];
    if (x === undefined) cur.setAttribute('visibility', 'hidden');
    else { cur.setAttribute('x1', x); cur.setAttribute('x2', x); cur.setAttribute('visibility', 'visible'); }
    for (const [geo, cls] of [[g, 'tac'], [ge, 'eth']]) {
      const q = geo.dots.find((z) => z.i === i);
      if (!q) continue;
      for (const k of ['hv', 'hv core']) {      // a ring: the currency's colour, then the paper over its middle
        const c = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        c.setAttribute('class', k); c.setAttribute('d', `M${q.x} ${q.y}h0`); if (k === 'hv') c.style.stroke = `var(--mk-${cls})`;
        svg.append(c);
      }
    }
    tip.textContent = pointText(p);
  }
  function wire(el) {
    el.addEventListener('toggle', (e) => { if (e.target?.matches?.('[data-mk-fold]')) M.open = e.target.open; }, true);       // kept open across a redraw
    el.addEventListener('click', (e) => {
      const day = e.target.closest?.('[data-mk-days]'), kb = e.target.closest?.('[data-mk-kind]');
      if (day) { M.days = rangeDays(day.dataset.mkDays); redraw(); }
      else if (kb) document.querySelector(`#cards [data-kind="${kb.dataset.mkKind}"]`)?.click();         // the shelf's own chip does the choosing
    });
    const move = (e) => {
      const svg = e.target.closest?.('.mk-plot svg'), r = svg?.getBoundingClientRect();
      if (!svg || !r.width) return;
      const { xs } = plot(), j = nearest(xs.map((q) => q[1]), ((e.clientX - r.left) / r.width) * 600);
      if (j >= 0) showPoint(svg, xs[j][0]);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerdown', move);
    el.addEventListener('pointerleave', () => { const svg = el.querySelector('.mk-plot svg'); svg?.querySelector('.x')?.setAttribute('visibility', 'hidden'); svg?.querySelectorAll('.hv').forEach((n) => n.remove()); });
    el.addEventListener('keydown', (e) => {
      const svg = e.target.closest?.('.mk-plot svg');
      if (!svg || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      const { xs } = plot();
      if (!xs.length) return;
      e.preventDefault();
      const at = xs.findIndex((q) => q[0] === M.hover), step = e.key === 'Home' ? 0 : e.key === 'End' ? xs.length - 1 : at < 0 ? (e.key === 'ArrowLeft' ? xs.length - 1 : 0) : Math.max(0, Math.min(xs.length - 1, at + (e.key === 'ArrowLeft' ? -1 : 1)));
      showPoint(svg, xs[step][0]);
    });
  }

  // ---- the hooks ----
  // slot(): where the strip goes in the shelf's markup. sync(): after the shelf is drawn, put the (kept) strip in its slot and bring it up to date; it redraws only when what it shows changed.
  const slot = () => '<div data-mk-slot></div>';
  function sync() {
    const el = host(), s = document.querySelector('#cards [data-mk-slot]');
    if (!M.wired) { wire(el); M.wired = true; }
    if (s) s.replaceWith(el);
    if (!C.loaded) return;
    readMarket();
    const kind = C.kind || 'all', row = M.data && kind !== 'all' ? rowFor(M.data, kind) : null;
    M.rowC = row?.c || null;
    if (row) readHistory(row);
    const bid = C.bids ? JSON.stringify(row ? offersFor(row.c) : C.bids.length, (k, v) => (typeof v === 'bigint' ? v.toString() : k === 'bidder' || k === 'ids' ? undefined : v)) : '';
    const sig = [kind, M.days, M.data?.at, M.data?.collections.length, C.list?.length, bid, prices()?.tacUsd, prices()?.ethUsd, row ? JSON.stringify(M.hist[`${row.c}:${M.days}`]?.points?.length ?? M.hist[`${row.c}:${M.days}`]?.state) : '', Math.floor(nowSec() / 60)].join('|');
    if (sig === M.sig) return;
    M.sig = sig; M.hover = null;
    const html = markup(kind);
    el.innerHTML = html ? `<section class="mk${kind === 'all' ? ' quiet' : ' compact'}" aria-label="Market${row ? ` for ${esc(row.name)}` : ''}">${html}</section>` : '';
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
  return { slot, sync, saleTag, nextArt, _state: M, _redraw: redraw };
}
