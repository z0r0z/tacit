// The shop's market view, the pure half (tests/shop-market-view.test.mjs): the numbers of /shop/market and /shop/market/history as text, the chart's lines, and a card's sale.
// No imports, so node can test it; shop/market.js is the page's side. Nothing is converted between TAC and ETH or added across them, and a missing number is a dash, never
// a zero that is not true.
// wei as text: grouped whole part and up to `dp` decimals with trailing zeros dropped (the same as cards.js's amountText, which a test holds it to)
export function amountText(wei, dp = 4) {
  const n = BigInt(wei), whole = n / 10n ** 18n, frac = (n % 10n ** 18n).toString().padStart(18, '0').slice(0, dp).replace(/0+$/, '');
  const g = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac ? `${g}.${frac}` : g;
}
export const MARKET_API = 'https://api.tacit.finance/shop/market';
export const DASH = '–';
const lc = (a) => String(a || '').toLowerCase();
const isWei = (v) => typeof v === 'string' && /^\d{1,78}$/.test(v) || typeof v === 'bigint' && v >= 0n;

// ---- numbers ----
// wei text -> BigInt, or null for anything that is not a whole non-negative number (null, '', 'abc', negatives, fractions)
export const weiOf = (v) => (isWei(v) ? BigInt(v) : null);
// a price as text: dash for none; `dp` decimals, grouped whole part (a BigInt all the way: a huge string never goes through Number)
// (an amount that would show as nothing, a tiny ETH price at four decimals, shows its digits: 0.00001, not 0)
export function amountSafe(wei, dp = 4) {
  const t = amountText(wei, dp);
  if (BigInt(wei) <= 0n || /[1-9]/.test(t)) return t;
  const f = amountText(wei, 8);
  return /[1-9]/.test(f) ? f : '<0.00000001';
}
export const priceText = (v, dp = 2) => { const w = weiOf(v); return w === null ? DASH : amountSafe(w, dp); };
// a volume: a dash for none, "0" only when the API says a window has sales and its sum is zero (it never does for a real sale)
export const volText = (v, eth = false) => { const w = weiOf(v); return w === null ? DASH : amountSafe(w, eth ? 3 : 2); };
// wei -> a JS number in whole units, for drawing and for dollars only (never for what is shown as an amount). BigInt first, so a 10^30-wei string stays finite and exact to 1e-8.
export const unitsOf = (v) => { const w = weiOf(v); return w === null ? null : Number(w / 10n ** 10n) / 1e8; };
export const dollars = (v, perUnit) => { const n = unitsOf(v); return n === null || !(perUnit > 0) ? null : n * perUnit; };
// a collection's sales window as the cell says it: { main: '3 sales', tac, eth } with each currency apart; 'No sales yet' for none (null window: dashes)
export function windowText(win) {
  if (!win || !Number.isFinite(Number(win.count))) return { count: DASH, tac: DASH, eth: DASH, none: false };
  const n = Number(win.count);
  if (n <= 0) return { count: '0', tac: DASH, eth: DASH, none: true };
  const tac = weiOf(win.tac), eth = weiOf(win.eth);
  return { count: String(n), tac: tac !== null && tac > 0n ? volText(win.tac) : DASH, eth: eth !== null && eth > 0n ? volText(win.eth, true) : DASH, none: false };
}
// The market's headline, from `totals`: what sold in the last 24 h or, when nothing did, in the last 7 d, with the volume of each currency that traded; null when nothing sold in either
// (the page then says nothing about sales: a count of zero is not news).
export function marketLine(t) {
  const w24 = windowText(t?.sales24h), w7 = windowText(t?.sales7d);
  const day = !w24.none && w24.count !== DASH;
  const w = day ? w24 : !w7.none && w7.count !== DASH ? w7 : null;
  if (!w) return null;
  return { count: Number(w.count), when: day ? 'in the last 24 h' : 'this week', volume: [w.tac !== DASH ? `${w.tac} TAC` : '', w.eth !== DASH ? `${w.eth} ETH` : ''].filter(Boolean).join(' + ') };
}
// The collections that sold something in the last 7 d: the only rows worth a line in the market table.
export const activeRows = (rows) => (Array.isArray(rows) ? rows : []).filter((r) => Number(r?.sales24h?.count) > 0 || Number(r?.sales7d?.count) > 0);
// the last sale against today's floor in the same currency: +3.2% / -10% / 'at the floor' (null when there is no floor, no sale, or the currencies differ)
export function vsFloor(last, floor) {
  if (!last || !floor) return null;
  const eth = !!last.eth, f = weiOf(eth ? floor.eth : floor.tac), p = weiOf(last.price);
  if (f === null || p === null || f === 0n) return null;
  const bp = Number(((p - f) * 10000n) / f);                // basis points, BigInt maths
  const abs = Math.abs(bp), tenths = Math.round(abs / 10);     // percent to one decimal (two below ten percent would be noise), half up, integers only
  if (tenths === 0) return { eth, text: 'at the floor' };
  const pct = abs >= 1000 ? String(Math.round(abs / 100)) : (tenths / 10).toString();
  return { eth, text: `${bp > 0 ? '+' : '-'}${pct}% vs floor` };
}

// ---- which row ----
// A Zorgified Zombi is a Project Zombi token, sold at prices of its own: the API counts each group of a collection apart (`groups`), and the row of a group carries that group's figures.
// `part`: a group that is not the collection's main one, so the collection's own floor history is not this group's (it has one of its own).
export const KIND_KEY = { zorgified: 'zombi' };
export const keyOfKind = (kind) => (kind === 'all' ? null : KIND_KEY[kind] || kind);
export const rowFor = (market, kind) => {
  const k = keyOfKind(kind), r = (k && market?.collections?.find((x) => x.key === k)) || null, g = r?.groups?.find((x) => x.key === kind);
  return g ? { ...r, ...g, group: g.key, part: g.key !== r.key } : r;
};
// the rows of a table of every collection: one for each group where a collection has them
export const tableRows = (rows) => (rows || []).flatMap((r) => (r.groups?.length ? r.groups.map((g) => ({ ...r, ...g, group: g.key, part: g.key !== r.key })) : [r]));
// the cheapest listing of each currency, from the shelf the page already holds (the API's numbers, when they have not arrived yet): { [address]: { tac, eth, listed } }
export function floorsFromList(list) {
  const out = {};
  for (const x of list || []) {
    const L = x.listing, o = (out[lc(L.collection)] ||= { tac: null, eth: null, listed: 0 });
    o.listed++;
    if (L.priceTac > 0n && (o.tac === null || L.priceTac < o.tac)) o.tac = L.priceTac;
    if (L.priceEth > 0n && (o.eth === null || L.priceEth < o.eth)) o.eth = L.priceEth;
  }
  return out;
}
// a /shop/market answer with its rows checked: a row with a bad address or key is dropped, a bad number becomes null
export function cleanMarket(j) {
  if (!j || j.ok === false || !Array.isArray(j.collections)) return null;
  const win = (w) => (w && Number.isFinite(Number(w.count)) ? { count: Number(w.count), tac: weiOf(w.tac) === null ? '0' : String(w.tac), eth: weiOf(w.eth) === null ? '0' : String(w.eth) } : null);
  const nums = (r) => ({
    key: r.key, name: String(r.name || r.key), listed: Number.isFinite(Number(r.listed)) ? Number(r.listed) : null,
    floor: { tac: weiOf(r.floor?.tac) > 0n ? String(r.floor.tac) : null, eth: weiOf(r.floor?.eth) > 0n ? String(r.floor.eth) : null },
    sales24h: win(r.sales24h), sales7d: win(r.sales7d), salesAll: win(r.salesAll),
    last: r.last && weiOf(r.last.price) !== null && Number.isFinite(Number(r.last.at)) ? { price: String(r.last.price), eth: !!r.last.eth, at: Number(r.last.at), id: String(r.last.id) } : null,
  });
  const rows = j.collections.filter((r) => r && /^0x[0-9a-f]{40}$/.test(lc(r.c)) && typeof r.key === 'string').map((r) => {
    const groups = (Array.isArray(r.groups) ? r.groups : []).filter((g) => g && typeof g.key === 'string').map(nums);
    return { c: lc(r.c), ...nums(r), ...(groups.length ? { groups } : {}) };
  });
  return { block: Number(j.block) || 0, at: Number(j.at) || 0, truncated: !!j.salesTruncated, collections: rows };
}
// all rows together, for "all collections": counts add, and so does a volume within one currency (TAC with TAC, ETH with ETH), never across
export function totals(rows) {
  const t = { listed: 0, s24: { count: 0, tac: 0n, eth: 0n }, s7: { count: 0, tac: 0n, eth: 0n } };
  for (const r of rows || []) {
    t.listed += r.listed || 0;
    for (const [k, w] of [['s24', r.sales24h], ['s7', r.sales7d]]) if (w) { t[k].count += w.count || 0; t[k].tac += weiOf(w.tac) || 0n; t[k].eth += weiOf(w.eth) || 0n; }
  }
  const out = (w) => ({ count: w.count, tac: w.tac.toString(), eth: w.eth.toString() });
  return { listed: t.listed, sales24h: out(t.s24), sales7d: out(t.s7) };
}

// ---- the history chart ----
export const RANGES = [[1, '1 d'], [7, '7 d'], [30, '30 d']];
export const rangeDays = (d) => (RANGES.some(([n]) => n === Number(d)) ? Number(d) : 7);
// the answer's points, valid ones only (a time and numbers or nulls), oldest first
export function cleanPoints(points) {
  return (Array.isArray(points) ? points : []).filter((p) => p && Number.isFinite(Number(p.t))).map((p) => ({
    t: Number(p.t), floorTac: weiOf(p.floorTac) > 0n ? String(p.floorTac) : null, floorEth: weiOf(p.floorEth) > 0n ? String(p.floorEth) : null,
    listed: Number.isFinite(Number(p.listed)) ? Number(p.listed) : null, sales: Number.isFinite(Number(p.sales)) ? Number(p.sales) : 0,
  })).sort((a, b) => a.t - b.t);
}
// the points of the last `days` days up to `now`, and no more than `max` of them (the last of each bucket is kept: a floor is a level, the newest in an hour is its level)
export function pickPoints(points, days, now = Math.floor(Date.now() / 1000), max = 240) {
  const from = now - rangeDays(days) * 86400, in_ = cleanPoints(points).filter((p) => p.t >= from && p.t <= now + 3600);
  if (in_.length <= max || max < 2) return in_.length <= max ? in_ : in_.slice(-1);
  const size = in_.length / max, out = [];
  for (let b = 0; b < max; b++) out.push(in_[Math.min(in_.length - 1, Math.floor((b + 1) * size) - 1)]);
  return out;
}
// The points from the first to the last one that has a floor (in either currency): the hours before anything was listed, and the quiet ones after the last listing went, are not part of
// the picture (they stretch the time axis and leave the line crowded into one corner). When no point has a floor the points come back whole, so the caller can say nothing was listed.
export function withFloors(points) {
  const ps = points || [], has = (p) => weiOf(p.floorTac) !== null || weiOf(p.floorEth) !== null;
  const a = ps.findIndex(has);
  if (a < 0) return ps;
  let b = ps.length - 1;
  while (!has(ps[b])) b--;
  return ps.slice(a, b + 1);
}
// the line for one currency: x spread over time (a lone point sits in the middle), y over that currency's own range (a flat line sits in the middle: nothing divides by zero),
// a gap wherever the floor was null. Returns { d, area, dots: [{ i, x, y }], lo, hi } (lo/hi as BigInt wei, null when no point has a floor)
// `range`: a scale to draw it in when it shares the picture with something else (the sales): [lo, hi] as BigInt wei
export function lineFor(points, key, { w = 600, h = 140, px = 6, py = 12, flatAt = 0.5, range = null } = {}) {
  const ps = points || [], vals = ps.map((p) => weiOf(p[key]));
  const have = vals.filter((v) => v !== null);
  if (!have.length) return { d: '', area: '', dots: [], lo: null, hi: null };
  const lo = range ? range[0] : have.reduce((a, b) => (b < a ? b : a)), hi = range ? range[1] : have.reduce((a, b) => (b > a ? b : a));
  const t0 = ps[0].t, t1 = ps[ps.length - 1].t, span = t1 - t0;
  const X = (i) => (ps.length === 1 || span <= 0 ? w / 2 : px + ((ps[i].t - t0) / span) * (w - 2 * px));
  const Y = (v) => (hi === lo ? h * flatAt : h - py - Number(((v - lo) * 10000n) / (hi - lo)) / 10000 * (h - 2 * py));
  const r = (n) => Math.round(n * 10) / 10;
  const dots = [];
  let d = '', area = '', run = [];
  const flush = () => { if (run.length > 1) { d += `M${run.map((q) => `${q.x} ${q.y}`).join('L')}`; if (hi !== lo) area += `M${run[0].x} ${h}L${run.map((q) => `${q.x} ${q.y}`).join('L')}L${run[run.length - 1].x} ${h}Z`; } run = []; };
  vals.forEach((v, i) => { if (v === null) { flush(); return; } const q = { i, x: r(X(i)), y: r(Y(v)) }; dots.push(q); run.push(q); });
  flush();
  return { d, area, dots, lo, hi };
}
// the point under a pointer: the index whose x is nearest (xs ascending), -1 for none
export function nearest(xs, x) {
  if (!xs.length || !Number.isFinite(x)) return -1;
  let best = 0;
  for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
  return best;
}
// the two ends of the time axis, for the labels under the chart: 'Dec 21 04:00' and 'Dec 21 11:00' (UTC, like every time the page shows); [] with no points
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function axisEnds(points) {
  const ps = points || [];
  if (!ps.length) return [];
  const at = (t) => { const d = new Date(t * 1000); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
  return [at(ps[0].t), at(ps[ps.length - 1].t)];
}
const clock = (t) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
// what the hover says of one point
// `cur` is the currency the chart is showing ('tac' or 'eth'); the other is left out, since the chart's scale is not its own.
export function pointText(p, cur = 'tac') {
  if (!p) return '';
  const eth = cur === 'eth', v = eth ? p.floorEth : p.floorTac;
  const bits = [clock(p.t), `${eth ? 'ETH' : 'TAC'} floor ${v ? priceText(v, eth ? 4 : 2) + (eth ? ' ETH' : ' TAC') : DASH}`];
  if (p.listed !== null) bits.push(`${p.listed} listed`);
  return bits.join(' \u00b7 ');
}
// the chart in a sentence, for a screen reader and for anyone who wants the figures
export function summaryText(points, days) {
  const ps = points || [], label = RANGES.find(([n]) => n === Number(days))?.[1] || `${days} d`;
  const one = (key, sym, dp) => {
    const v = ps.map((p) => weiOf(p[key])).filter((x) => x !== null);
    if (!v.length) return '';
    const lo = v.reduce((a, b) => (b < a ? b : a)), hi = v.reduce((a, b) => (b > a ? b : a));
    return `${sym} floor ${amountText(v[0], dp)} then ${amountText(v[v.length - 1], dp)}, low ${amountText(lo, dp)}, high ${amountText(hi, dp)}`;
  };
  const a = one('floorTac', 'TAC', 2), b = one('floorEth', 'ETH', 4);
  if (!a && !b) return ps.length ? `Nothing was listed in the last ${label}.` : '';
  return `Floor over the last ${label}: ${[a, b].filter(Boolean).join('; ')}.`;
}
// The sales of a window as places on the floor's chart, and the one scale both are drawn in. A sale far over the floor (a rare card) would press the floor line flat, so the scale
// stops at two and a half times the highest floor and such a sale sits on its top edge, marked (`over`). -> { range: [lo, hi], dots: [{ x, y, price, at, id, over }] }
export function salesOn(points, sales, key, { w = 600, h = 140, px = 6, py = 12 } = {}) {
  const ps = points || [], floors = ps.map((p) => weiOf(p[key])).filter((v) => v !== null);
  if (!floors.length) return { range: null, dots: [] };
  const eth = key === 'floorEth', t0 = ps[0].t, span = ps[ps.length - 1].t - t0;
  const fl = floors.reduce((a, b) => (b < a ? b : a)), fh = floors.reduce((a, b) => (b > a ? b : a)), cap = (fh * 3n) / 2n;      // a sale far over the floor is drawn at the top of the range, marked, so it does not press the floor's line flat
  const mine = (sales || []).filter((s) => !!s.eth === eth && weiOf(s.price) > 0n && Number(s.at) >= t0 - 3600 && Number(s.at) <= t0 + span + 7200);
  let lo = fl, hi = fh;
  for (const s of mine) { const p = BigInt(s.price), q = p > cap ? cap : p; if (q < lo) lo = q; if (q > hi) hi = q; }
  const r = (n) => Math.round(n * 10) / 10;
  const dots = mine.map((s) => {
    const p = BigInt(s.price), over = p > hi, f = Math.max(0, Math.min(1, span > 0 ? (Number(s.at) - t0) / span : 0.5));
    return { x: r(px + f * (w - 2 * px)), y: r(hi === lo ? h / 2 : h - py - (Number((((over ? hi : p) - lo) * 10000n) / (hi - lo)) / 10000) * (h - 2 * py)), price: p, at: Number(s.at), id: String(s.id), over };
  });
  return { range: [lo, hi], dots };
}
// how much history there is, for the "builds up hour by hour" note: the whole hours covered by the points
export const hoursCovered = (points) => (points && points.length > 1 ? Math.round((points[points.length - 1].t - points[0].t) / 3600) : 0);
export const FEW = 6;                                       // fewer points than this: the chart says it is still filling

// ---- a card's sale ----
// a transfer's sale (price in the card's currency, via the shop), or null; never a buyer
export function saleOf(x) {
  const s = x && x.sale;
  if (!s || s.via !== 'shop') return null;
  const price = weiOf(s.price);
  return price !== null && price > 0n ? { price, eth: !!s.eth } : null;
}
export const saleText = (s) => `Sold for ${amountText(s.price, 8)} ${s.eth ? 'ETH' : 'TAC'}`;

// ---- art that is on screen first ----
// which waiting picture to read next: the first in the queue that is on screen (`visible` is a Set of keys), otherwise the first
export const nextIndex = (queue, visible) => { const i = (queue || []).findIndex((e) => visible.has(e.k)); return i < 0 ? 0 : i; };
