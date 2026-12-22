// The shop's market view, the page's side: a collection header (floor, listed, best offer, sales, last sale), the floor's history as a small drawn chart, and a card's sale price in
// its history. What it shows is worked out in shop/market-core.js (pure, tested); the data is the API's /shop/market and /shop/market/history.
import { COLLECTIONS, WIDE, agoText } from '/shop/cards.js?cb=fd6d3364';
import { floorBest } from '/shop/offers.js?cb=3c93be10';
import { MARKET_API, DASH, weiOf, priceText, amountText, dollars, windowText, vsFloor, keyOfKind, rowFor, floorsFromList, cleanMarket, totals, marketLine, activeRows, RANGES, rangeDays, cleanPoints, pickPoints, withFloors, axisEnds, lineFor, nearest, pointText, summaryText, FEW, saleOf, saleText, nextIndex } from '/shop/market-core.js?cb=50746fec';
const lc = (a) => String(a || '').toLowerCase();

// ============================ the page ============================
const SS_KEY = 'tacit-shop-market-v1';
const CSS = `
.mk { margin: 12px 0 0; padding: 14px 14px 12px; border: 1px solid var(--hair); border-radius: 14px; background: color-mix(in srgb, var(--card) 70%, transparent); --mk-tac: #a8730a; --mk-eth: #4d63b0; }
@media (prefers-color-scheme: dark) { .mk { --mk-tac: #e3b341; --mk-eth: #93a6ee; } }
.mk-h { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 2px 12px; }
.mk-h h3 { margin: 0; font: 400 22px/1.15 var(--serif); }
.mk-h span { font-size: 11.5px; color: var(--mute); }
.mk-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(118px, 1fr)); gap: 8px; margin: 10px 0 0; padding: 0; }
.mk-stats > div { display: grid; gap: 1px; align-content: start; padding: 8px 10px; border: 1px solid var(--hair); border-radius: 10px; min-width: 0; }
.mk-stats dt { margin-bottom: 1px; }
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
.mk-ctr { display: flex; align-items: center; gap: 10px; }
.mk-cur { display: flex; gap: 2px; padding: 2px; border: 1px solid var(--hair-2); border-radius: 999px; }
.mk-cur button { min-height: 26px; padding: 2px 10px; background: transparent; border: 0; border-radius: 999px; font: inherit; font-size: 11.5px; cursor: pointer; color: var(--mute); }
.mk-cur button[aria-pressed="true"] { background: color-mix(in srgb, var(--ink) 10%, transparent); color: var(--ink); }
@media (pointer: coarse) { .mk-cur button { min-height: 36px; padding: 4px 14px; } }
.mk-now { margin: 8px 0 0; font-size: 12px; color: var(--mute); font-variant-numeric: tabular-nums; }
.mk-now b { font-size: 16px; font-weight: 500; color: var(--ink); margin-right: 4px; }
.mk-now .up { color: #2f9e5b; } .mk-now .dn { color: #c2492f; }
.mk-plot { position: relative; margin: 6px 0 0; padding-left: 44px; }
/* the scale down the side: the plot's own padding is 12 of its 140 units, so a label sits at that fraction of the drawn height */
.mk-y { position: absolute; left: 0; top: 0; width: 40px; height: 150px; pointer-events: none; }
.mk-y span { position: absolute; right: 0; transform: translateY(-50%); font-size: 10.5px; line-height: 1; color: var(--mute); font-variant-numeric: tabular-nums; white-space: nowrap; }
.mk-plot svg { display: block; width: 100%; height: 150px; touch-action: pan-y; border-radius: 8px; background: color-mix(in srgb, var(--ink) 3%, transparent); }
.mk-plot .g { stroke: var(--ink); stroke-opacity: .09; stroke-width: 1; vector-effect: non-scaling-stroke; }
.mk-plot svg:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.mk-plot .l { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; stroke: var(--mk-cl); }
.mk-plot .a { fill: var(--mk-cl); opacity: .12; }
.mk-chart { --mk-cl: var(--mk-tac); } .mk-chart.mk-eth { --mk-cl: var(--mk-eth); }
/* the plot fills its width (preserveAspectRatio none), so a point is a zero-length line with round caps: a circle would be stretched into an oval */
.mk-plot .dt, .mk-plot .hv { fill: none; stroke-linecap: round; stroke-width: 5; vector-effect: non-scaling-stroke; }
.mk-plot .dt { stroke: var(--mk-cl); }
.mk-plot .x { stroke: var(--ink); stroke-opacity: .5; stroke-width: 1; vector-effect: non-scaling-stroke; }
.mk-plot .hv { stroke-width: 11; } .mk-plot .hv.core { stroke: var(--paper); stroke-width: 6; }
.mk-ax { display: flex; justify-content: space-between; margin: 4px 2px 0; font-size: 11px; color: var(--mute); font-variant-numeric: tabular-nums; }
@media (max-width: 480px) { .mk-plot { padding-left: 38px; } .mk-y { width: 34px; } }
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
  const M = { data: null, at: 0, busy: false, hist: {}, days: 7, host: null, sig: '', hover: null, open: false, cur: null };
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
    if (t.none) return `<div><dt>${label}</dt><dd class="q">No sales</dd></div>`;   // it keeps its place: an even row reads faster than a ragged one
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
    if (!row.last) return `<div><dt>Last sale</dt><dd class="q">None yet</dd></div>`;
    const v = vsFloor(row.last, row.floor);
    return `<div><dt>Last sale</dt>${priceCell(row.last.price, row.last.eth)}<dd><small${v ? ' title="The last sale price against the cheapest listing now, in the same currency"' : ''}>${esc(agoText(row.last.at))}${v ? ` · ${esc(v.text.replace(' vs floor', ''))}` : ''}</small></dd></div>`;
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
  // One currency at a time. Two floors in different units cannot share a vertical scale: drawn together each is squeezed into its own range and the two lines appear to cross
  // and diverge when nothing of the sort happened. So the chart shows one, with its own scale written down the side, and a switch when a collection has both.
  const KEYOF = { tac: 'floorTac', eth: 'floorEth' };
  const hasCur = (ps, c) => (ps || []).some((p) => weiOf(p[KEYOF[c]]) !== null);
  function curFor(ps) {
    if (M.cur && hasCur(ps, M.cur)) return M.cur;
    return hasCur(ps, 'tac') ? 'tac' : hasCur(ps, 'eth') ? 'eth' : 'tac';
  }
  function geoFor(ps) { const c = curFor(ps); return { cur: c, g: lineFor(ps, KEYOF[c]) }; }
  // the scale down the left of the plot: the high, the middle and the low of what is drawn, placed where the line's own padding puts them
  function axisY(g, cur) {
    if (g.lo === null) return '';
    const dp = cur === 'eth' ? 4 : 2, mid = g.lo + (g.hi - g.lo) / 2n;
    const at = [[8.6, g.hi], [50, mid], [91.4, g.lo]];
    const seen = new Set();
    return at.map(([pc, v]) => {
      const t = amountText(v, dp);
      if (seen.has(t) && g.hi !== g.lo) return '';                        // two ticks that read the same say nothing twice
      seen.add(t);
      return `<span style="top:${pc}%">${esc(t)}</span>`;
    }).join('');
  }
  const gridY = () => [12, 70, 128].map((y) => `<line class="g" x1="0" x2="600" y1="${y}" y2="${y}"/>`).join('');
  // what the window did, in the chosen currency: where the floor stands now and how far it moved
  function moveText(ps, cur) {
    const dp = cur === 'eth' ? 4 : 2, sym = cur === 'eth' ? 'ETH' : 'TAC';
    const v = ps.map((p) => weiOf(p[KEYOF[cur]])).filter((x) => x !== null);
    if (!v.length) return '';
    const a = v[0], b = v[v.length - 1];
    const label = RANGES.find(([n]) => n === Number(M.days))?.[1] || `${M.days} d`;
    if (a === b) return `<b>${esc(amountText(b, dp))} ${sym}</b> <span>level over ${esc(label)}</span>`;
    const up = b > a, pc = a > 0n ? Number(((b - a) * 1000n) / a) / 10 : null;
    const by = pc === null ? '' : `${up ? '+' : ''}${pc.toFixed(Math.abs(pc) < 10 ? 1 : 0)}%`;
    return `<b>${esc(amountText(b, dp))} ${sym}</b> <span class="${up ? 'up' : 'dn'}">${up ? '\u25B2' : '\u25BC'} ${esc(by)}</span> <span>over ${esc(label)}</span>`;
  }
  function chartFor(row) {
    const h = M.hist[`${row.c}:${M.days}`], ranges = `<div class="mk-r" role="group" aria-label="Chart range">${RANGES.map(([n, t]) => `<button type="button" data-mk-days="${n}" aria-pressed="${M.days === n}">${t}</button>`).join('')}</div>`;
    const head = (extra = '') => `<div class="mk-ct"><h4>Floor price</h4><div class="mk-ctr">${extra}${ranges}</div></div>`;
    if (!h || h.state === 'wait' && !h.points) return `<div class="mk-chart">${head()}<p class="mk-note" role="status">Reading the history…</p></div>`;
    if (h.state === 'building') return `<div class="mk-chart">${head()}<p class="mk-note">The price history builds up hour by hour: it starts here.</p></div>`;
    const ps = withFloors(pickPoints(h.points, M.days, nowSec()));
    if (!ps.length) return `<div class="mk-chart">${head()}<p class="mk-note">The price history builds up hour by hour: nothing in this window yet.</p></div>`;
    // a few points make a line that says nothing: until there are enough, one quiet line instead of a chart that takes half the screen
    if (ps.length < FEW) return `<div class="mk-chart mk-few"><p class="mk-note">Floor price history builds up hour by hour (${ps.length} ${ps.length === 1 ? 'point' : 'points'} so far); the chart appears once there is enough.</p></div>`;
    const { cur, g } = geoFor(ps);
    const both = hasCur(ps, 'tac') && hasCur(ps, 'eth');
    const pick = both ? `<div class="mk-cur" role="group" aria-label="Currency">${[['tac', 'TAC'], ['eth', 'ETH']].map(([k, t]) => `<button type="button" data-mk-cur="${k}" aria-pressed="${cur === k}">${t}</button>`).join('')}</div>` : '';
    const sum = summaryText(ps, M.days);
    if (!g.dots.length) return `<div class="mk-chart">${head(pick)}<p class="mk-note">${esc(sum)}</p></div>`;
    const said = `${moveText(ps, cur).replace(/<[^>]*>/g, '')} ${sum} Use the left and right arrow keys to read each point.`;
    return `<div class="mk-chart mk-${cur}">${head(pick)}
      <p class="mk-now">${moveText(ps, cur)}</p>
      <div class="mk-plot"><div class="mk-y" aria-hidden="true">${axisY(g, cur)}</div>
        <svg viewBox="0 0 600 140" preserveAspectRatio="none" role="img" tabindex="0" aria-label="${esc(said)}" data-mk-n="${ps.length}">${gridY()}${g.area ? `<path class="a" d="${g.area}"/>` : ''}${g.d ? `<path class="l" d="${g.d}"/>` : ''}${g.dots.length <= 60 ? g.dots.map((q) => `<path class="dt" d="M${q.x} ${q.y}h0"/>`).join('') : ''}<line class="x" x1="0" x2="0" y1="0" y2="140" visibility="hidden"/></svg>
        <div class="mk-ax" aria-hidden="true">${axisEnds(ps).map((t, i) => `<span>${t}${i ? ' UTC' : ''}</span>`).join('')}</div></div>
      <div class="mk-tip" aria-live="polite" data-mk-tip></div></div>`;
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
    const { cur, g } = geoFor(ps);
    const xs = g.dots.map((q) => [q.i, q.x]).sort((a, b) => a[0] - b[0]);
    return { ps, g, cur, xs };
  }
  function showPoint(svg, i) {
    const { ps, g, cur, xs } = plot(), p = ps[i], tip = svg.parentNode.parentNode.querySelector('[data-mk-tip]'), line = svg.querySelector('.x');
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
        c.setAttribute('class', k); c.setAttribute('d', `M${q.x} ${q.y}h0`); if (k === 'hv') c.style.stroke = `var(--mk-${cur})`;
        svg.append(c);
      }
    }
    if (tip) tip.textContent = pointText(p, cur);
  }
  function wire(el) {
    el.addEventListener('toggle', (e) => { if (e.target?.matches?.('[data-mk-fold]')) M.open = e.target.open; }, true);       // kept open across a redraw
    el.addEventListener('click', (e) => {
      const day = e.target.closest?.('[data-mk-days]'), kb = e.target.closest?.('[data-mk-kind]');
      const cu = e.target.closest?.('[data-mk-cur]');
      if (day) { M.days = rangeDays(day.dataset.mkDays); redraw(); }
      else if (cu) { M.cur = cu.dataset.mkCur === 'eth' ? 'eth' : 'tac'; redraw(); }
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
    const sig = [kind, M.days, M.cur, M.data?.at, M.data?.collections.length, C.list?.length, bid, prices()?.tacUsd, prices()?.ethUsd, row ? JSON.stringify(M.hist[`${row.c}:${M.days}`]?.points?.length ?? M.hist[`${row.c}:${M.days}`]?.state) : '', Math.floor(nowSec() / 60)].join('|');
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
