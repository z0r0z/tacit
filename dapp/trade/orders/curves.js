// The order curves, drawn: price against time, with the pool's price as the line everything is measured from. One renderer for the three places
// they appear: the map of the whole book, the preview of the order being placed, and the little sparkline on each card.
//
// A series is { key, kind: 'sell'|'buy', fixed: bool, p0, p1, t0, t1 }: its price (ETH per TAC, plain numbers) now and where it ends up, and the
// time (seconds from now) it gets there. A fixed order is the same price all the way (p0 = p1). A bid's price in ETH per TAC does not climb in a
// straight line (the TAC it asks for falls in one), so a series may carry `fn(t)`, its price at t seconds from now, and is drawn from samples of it.
// Prices are drawn as a percentage from the pool's price, so a sell sits above the line and a bid below it, whatever TAC costs today.
// A series with `mark` (the id of a symbol on the page) starts with that picture instead of a dot: an order that rests somewhere else than the others do.
// `tag` is the few words written at the end of a line (its size); a line that is off the scale is drawn on its edge and says `far` instead (its price).
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, kids = []) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, String(v));
  for (const c of kids) n.append(c);
  return n;
};

// ±percent shown on the price axis, a round number that holds every series; `pad` keeps the lines off the edge.
export function niceSpan(values, floor = 5) {
  const m = Math.max(floor, ...values.filter(Number.isFinite).map(Math.abs));
  for (const s of [5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200, 300]) if (m * 1.12 <= s) return s;
  return Math.ceil((m * 1.12) / 100) * 100;
}
// A crowded book has a few far-off prices; scale to where most orders sit and let the rest ride the edge (they are clamped when drawn).
export function robustSpan(values, floor = 5, q = 0.85) {
  const a = values.filter(Number.isFinite).map(Math.abs).sort((x, y) => x - y);
  return niceSpan(a.length > 6 ? [a[Math.min(a.length - 1, Math.floor(a.length * q))]] : a, floor);
}
export const pctFrom = (p, amm) => (amm > 0 && Number.isFinite(p) ? (p / amm - 1) * 100 : 0);

export function durText(s) {
  if (!Number.isFinite(s)) return '';
  if (s < 90) return `${Math.max(1, Math.round(s))}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  if (s < 172800) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

// The ticks on the time axis: round steps from now (15m, 2h, 1d, ...) with at most four gaps, so each label is a number a person would say. Quarters of a
// 6 h axis would be 1h 30m and 4h 30m, which a rounded label turns into "2h" and "5h": the wrong time under the right tick.
const STEPS = [300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800];
export function axisTicks(horizon) {
  const step = STEPS.find((x) => horizon / x <= 4) || STEPS[STEPS.length - 1], out = [];
  for (let t = 0; t <= horizon + 1e-6; t += step) out.push(t);
  return out;
}
export const axisText = (t) => (t <= 0 ? 'now' : t % 86400 === 0 ? `+${t / 86400}d` : t % 3600 === 0 ? `+${t / 3600}h` : t % 60 === 0 ? `+${t / 60}m` : `+${durText(t)}`);

// The time axis: a round horizon past the latest end that matters, so a one-hour curve and a month-long one are both readable.
export function horizonFor(series, min = 3600, max = 30 * 86400) {
  const ends = series.map((s) => (s.fixed ? 0 : s.t1)).filter((t) => t > 0);
  const want = Math.max(min, ...ends) * 1.15;
  for (const h of [2 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400, 4 * 86400, 8 * 86400, 14 * 86400, 30 * 86400]) if (want <= h) return Math.min(h, max);
  return max;
}

// Where the words at the end of each line go: at the line's height, moved apart where two would touch and kept inside top..bottom. `items` is [{ y, size }];
// with more of them than fit, the largest keep theirs. Returns the height for each item, in the same order, or null for one that gets none.
export function tagLayout(items, top, bottom, gap = 13) {
  const room = Math.max(0, Math.floor((bottom - top) / gap) + 1), out = items.map(() => null);
  const kept = items.map((it, i) => ({ i, y: it.y, size: it.size || 0 })).sort((a, b) => b.size - a.size).slice(0, room).sort((a, b) => a.y - b.y);
  let prev = -Infinity;
  for (const k of kept) { k.at = Math.max(k.y, prev + gap, top); prev = k.at; }
  let next = bottom + gap;
  for (const k of kept.reverse()) { k.at = Math.min(k.at, next - gap); next = k.at; out[k.i] = k.at; }
  return out;
}

// Draw into `host`. opts: { width, height, amm, series, horizon, span, mini, focus, onPick, label }.
//   mini: a sparkline (no axes, no labels). focus: a series key drawn bold while the rest recede.
// Returns the scale it drew on (`x(seconds)`, `y(percent)`, `pctAt(y)`), for what the page lays over it.
export function drawCurves(host, opts) {
  const { series = [], amm = 0, mini = false, focus = null, onPick = null } = opts;
  const W = opts.width || host.clientWidth || (mini ? 120 : 640), H = opts.height || host.clientHeight || (mini ? 36 : 300);
  // the time axis is there only when a price moves with time: flat lines are the same at every hour
  const timed = !mini && series.some((s) => !s.fixed), tags = !mini && series.some((s) => s.tag);
  const L = mini ? 2 : 54, R = mini ? 2 : tags ? 78 : 14, T = mini ? 3 : 14, B = mini ? 3 : timed ? 28 : 14;
  const horizon = opts.horizon || horizonFor(series);
  const pts = series.flatMap((s) => [pctFrom(s.p0, amm), pctFrom(s.p1, amm)]);
  const span = opts.span || (mini ? niceSpan(pts, 2) : robustSpan(pts, 10));
  const x = (t) => L + (Math.min(Math.max(t, 0), horizon) / horizon) * (W - L - R);
  const y = (pc) => T + ((span - Math.max(-span, Math.min(span, pc))) / (2 * span)) * (H - T - B);
  const pctAt = (py) => span - ((py - T) / (H - T - B)) * 2 * span;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', height: '100%', role: mini ? 'img' : 'group', 'aria-label': opts.label || 'Order curves against the pool price', preserveAspectRatio: 'none' });
  svg.classList.add('cv');

  if (!mini) {
    // the pool's price: the line everything hangs from
    const grid = el('g', { class: 'cv-grid' });
    const step = span <= 10 ? 5 : span <= 30 ? 10 : span <= 100 ? 25 : 100;
    for (let v = -Math.floor(span / step) * step; v <= span; v += step) {
      grid.append(el('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v === 0 ? 'cv-amm' : 'cv-g' }));
      // dollars first (what a price is), then how far from the pool it sits
      const pctLbl = v === 0 ? 'pool' : `${v > 0 ? '+' : '−'}${Math.abs(v)}%`;
      if (opts.usd && opts.fmtUsd) {
        grid.append(el('text', { x: L - 8, y: y(v) + 0, class: v === 0 ? 'cv-t cv-t0' : 'cv-t', 'text-anchor': 'end' }, [document.createTextNode(opts.fmtUsd(opts.usd * (1 + v / 100)))]));
        grid.append(el('text', { x: L - 8, y: y(v) + 11, class: 'cv-t2', 'text-anchor': 'end' }, [document.createTextNode(pctLbl)]));
      } else grid.append(el('text', { x: L - 8, y: y(v) + 4, class: 'cv-t', 'text-anchor': 'end' }, [document.createTextNode(pctLbl)]));
    }
    for (const t of timed ? axisTicks(horizon) : []) {
      grid.append(el('text', { x: x(t), y: H - 8, class: 'cv-t', 'text-anchor': t === 0 ? 'start' : t >= horizon ? 'end' : 'middle' }, [document.createTextNode(axisText(t))]));
    }
    svg.append(grid);
    svg.append(el('rect', { x: L, y: y(0), width: W - L - R, height: H - B - y(0), class: 'cv-below' }));
    svg.append(el('text', { x: L + 10, y: T + 14, class: 'cv-z sell' }, [document.createTextNode('Selling TAC')]));
    svg.append(el('text', { x: L + 10, y: H - B - 8, class: 'cv-z buy' }, [document.createTextNode('Buying TAC')]));
  } else {
    svg.append(el('line', { x1: L, x2: W - L, y1: y(0), y2: y(0), class: 'cv-amm' }));
  }

  // the words at the end of each line: its size, or for one that is off the scale, the price it really has
  const last = (s) => pctFrom(s.fixed ? s.p0 : s.p1, amm), off = (s) => Math.abs(pctFrom(s.p0, amm)) > span;
  const named = series.filter((s) => s.tag), ats = tags ? tagLayout(named.map((s) => ({ y: y(last(s)), size: s.size })), T, H - B) : [], at = new Map(named.map((s, i) => [s, ats[i]]));
  const layer = el('g', { class: 'cv-lines' });
  for (const s of series) {
    const c0 = pctFrom(s.p0, amm), c1 = pctFrom(s.p1, amm);
    const tEnd = s.fixed ? horizon : Math.min(s.t1, horizon);
    let d;
    if (s.fixed) d = `M${x(0)} ${y(c0)}H${x(horizon)}`;
    else if (s.fn) { const n = mini ? 12 : 32; d = 'M' + Array.from({ length: n + 1 }, (_, i) => { const t = (tEnd * i) / n; return `${x(t).toFixed(1)} ${y(pctFrom(s.fn(t), amm)).toFixed(1)}`; }).join('L') + (tEnd < horizon ? `H${x(horizon)}` : ''); }
    else d = `M${x(0)} ${y(c0)}L${x(tEnd)} ${y(c1)}${tEnd < horizon ? `H${x(horizon)}` : ''}`;
    const cls = ['cv-s', s.kind === 'sell' ? 'sell' : 'buy', s.fixed ? 'fixed' : 'slide', s.mine ? 'mine' : '', s.ghost ? 'ghost' : '', focus && focus !== s.key ? 'dim' : '', focus === s.key ? 'on' : ''].filter(Boolean).join(' ');
    const g = el('g', { class: cls, 'data-key': s.key });
    if (s.label) g.append(el('title', {}, [document.createTextNode(s.label)]));
    g.append(el('path', { d, class: 'cv-p' }));
    if (!mini) {
      if (onPick) g.append(el('path', { d, class: 'cv-hit' }));
      const r = s.mark ? (focus === s.key ? 8 : 6.5) : focus === s.key ? 4.5 : 3.2;
      g.append(s.mark ? el('use', { href: `#${s.mark}`, x: x(0) - r, y: (y(c0) - r).toFixed(1), width: 2 * r, height: 2 * r, class: 'cv-m' }) : el('circle', { cx: x(0), cy: y(c0), r, class: 'cv-d' }));
      if (!s.fixed && s.t1 <= horizon) g.append(el('circle', { cx: x(tEnd), cy: y(c1), r: 2.6, class: 'cv-e' }));
      const txt = off(s) ? s.far || s.tag : s.tag;
      const ty = at.get(s);
      if (txt && ty != null) {
        const y1 = y(last(s)), x1 = x(horizon);
        if (Math.abs(ty - y1) > 2) g.append(el('path', { d: `M${x1} ${y1.toFixed(1)}L${x1 + 8} ${ty.toFixed(1)}`, class: 'cv-l' }));
        g.append(el('text', { x: x1 + 11, y: (ty + 3.6).toFixed(1), class: 'cv-n' }, [document.createTextNode(off(s) && s.far ? `${s.far} ${pctFrom(s.p0, amm) > 0 ? '↑' : '↓'}` : txt)]));
      }
    } else {
      g.append(el('circle', { cx: x(0), cy: y(c0), r: 2.4, class: 'cv-d' }));
    }
    layer.append(g);
  }
  svg.append(layer);
  host.replaceChildren(svg);
  if (onPick && !mini) {
    svg.addEventListener('click', (e) => { const g = e.target.closest?.('[data-key]'); if (g) onPick(g.dataset.key); });
    svg.addEventListener('pointerover', (e) => { const g = e.target.closest?.('[data-key]'); opts.onHover?.(g ? g.dataset.key : null); });
    svg.addEventListener('pointerleave', () => opts.onHover?.(null));
  }
  return { svg, span, horizon, x, y, pctAt, width: W, height: H };
}
