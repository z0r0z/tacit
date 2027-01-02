// The shop's order book and its shelf tools, the pure half (tests/shop-book.test.mjs): the listings and the standing offers as price levels, the gap between them, when a rising
// offer reaches the cheapest listing, the two pictures of that (depth by price, price over time), and how the shelf is searched, narrowed, sorted, linked to and told as a feed.
// No imports, so node can test it; shop/cards-app.js and shop/book.js are the page's side. Amounts are BigInt wei throughout: a JS number is made of one only to place it in a picture.
// TAC and ETH are two books: nothing here compares or adds one with the other.
const UNIT = 10n ** 10n;
const lc = (a) => String(a || '').toLowerCase();
const num = (wei) => Number(BigInt(wei) / UNIT) / 1e8;
const r1 = (n) => Math.round(n * 10) / 10;

// ── the two sides ──
export const askIn = (x, cur) => { const v = cur === 'eth' ? x.listing.priceEth : x.listing.priceTac; return v > 0n ? v : null; };
// the listings with a price in `cur`, as levels: [{ price, n, total, rows }], cheapest first; `total` counts every card at that price or under it
export function askLevels(list, cur = 'tac') {
  const by = new Map();
  for (const x of list || []) { const p = askIn(x, cur); if (p !== null) (by.get(p) || by.set(p, []).get(p)).push(x); }
  let total = 0;
  return [...by.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([price, rows]) => ({ price, n: rows.length, total: (total += rows.length), rows }));
}
// the offers for any card of a collection, as levels, the one that pays most first; an offer that wants several cards counts for each card it still wants
export function bidLevels(offers, cur = 'tac') {
  const by = new Map();
  for (const o of offers || []) if (o.eth === (cur === 'eth') && o.pays > 0n) (by.get(o.pays) || by.set(o.pays, []).get(o.pays)).push(o);
  let total = 0;
  return [...by.entries()].sort((a, b) => (a[0] > b[0] ? -1 : a[0] < b[0] ? 1 : 0)).map(([price, rows]) => {
    const n = rows.reduce((s, o) => s + Math.max(1, Number(o.remaining ?? 1n)), 0);
    return { price, n, total: (total += n), rows };
  });
}
// the gap between the cheapest listing and the best offer: { wei, pct } (pct of the listing, one decimal); null while either side is empty. An offer at or over the listing is a gap of 0.
export function spreadOf(ask, bid) {
  if (ask == null || bid == null || ask <= 0n) return null;
  const wei = ask > bid ? ask - bid : 0n;
  return { wei, pct: Number((wei * 1000n) / ask) / 10 };
}
// an offer under half the cheapest listing is one no holder should be steered to; and how far under it is, in words
export const isLow = (pays, floor) => floor != null && floor > 0n && pays * 2n < floor;
export const underText = (pays, floor) => { const t = pctOver(pays, floor); return !t ? 'at the floor' : `${t.replace(/^[-+]/, '')} ${t.startsWith('-') ? 'under' : 'over'} the floor`; };
// What any one of a collection can be had for right now, in the currency asked for: its cheapest listing in that currency, its cheapest in the other, or the vault (priced in TAC),
// whichever is least. An offer for any card is measured against this: one above it would be filled at once with an NFT bought for less. `rate`: ETH for one TAC, null while unknown.
export function cheapestWay({ tac = null, eth = null, vault = null, cur = 'tac', rate = null }) {
  const own = cur === 'eth' ? eth : tac, other = cur === 'eth' ? tac : eth, e9 = 10n ** 9n, r = rate > 0 ? BigInt(Math.round(rate * 1e18)) : 0n;
  const over = (v) => (v == null || r === 0n ? null : cur === 'eth' ? (v * r) / (e9 * e9) : (v * e9 * e9) / r);
  let best = own == null ? null : { price: own, by: 'floor' };
  for (const [v, by] of [[over(other), 'other'], [cur === 'eth' ? over(vault) : vault, 'vault']]) if (v != null && v > 0n && (!best || v < best.price)) best = { price: v, by };
  return best;
}
// a price against another, in whole percent (one decimal under ten): '+12%', '-4.5%', or '' when they are the same or there is nothing to compare with
export function pctOver(price, ref) {
  if (price == null || ref == null || ref <= 0n) return '';
  const bp = Number(((BigInt(price) - BigInt(ref)) * 10000n) / BigInt(ref)), abs = Math.abs(bp);
  if (abs < 5) return '';
  const t = abs >= 1000 ? Math.round(abs / 100).toLocaleString('en-US') : String(Math.round(abs / 10) / 10);
  return `${bp > 0 ? '+' : '-'}${t}%`;
}

// ── a rising offer over time ──
// what one card is paid by offer `o` ({ start, expiry, startEach, endEach }) at time `t`: a straight climb, as the board works it out
export function paysAt(o, t) {
  if (t <= o.start) return o.startEach;
  if (t >= o.expiry) return o.endEach;
  return o.startEach + ((o.endEach - o.startEach) * BigInt(Math.floor(t) - o.start)) / BigInt(o.expiry - o.start);
}
// the first second at which the offer pays `ask` or more: `now` when it already does, null when it ends first
export function meetsAt(o, ask, now) {
  if (ask == null || o.expiry <= now) return null;
  if (paysAt(o, now) >= ask) return now;
  if (o.endEach < ask || o.endEach <= o.startEach) return null;
  const up = o.endEach - o.startEach, need = (ask - o.startEach) * BigInt(o.expiry - o.start), t = o.start + Number((need + up - 1n) / up);
  return t < o.expiry ? Math.max(t, now) : null;            // (at its last second an offer has ended: it is not one a holder can take)
}
// where an offer of `price` would stand among the offers there are: { place: 1.., of, best }
export function placeOf(offers, price, cur = 'tac') {
  const same = (offers || []).filter((o) => o.eth === (cur === 'eth')), over = same.filter((o) => o.pays >= price).length;
  return { place: over + 1, of: same.length + 1, best: over === 0 };
}

// ── depth: how many cards at each price ──
// `near`: the part of the book a trade happens in (half the best price to three times it) on a straight scale; otherwise all of it, on a logarithmic one, since a shelf can run from a
// few TAC to fifty thousand. -> { asks, bids: { d, area }, lo, hi, max, x(price), price(x), ticks, moreAsks, moreBids } or null with nothing on either side
export function depthOf(asks, bids, { w = 600, h = 180, top = 14, near = true } = {}) {
  const ref = asks[0]?.price ?? bids[0]?.price;
  if (ref == null) return null;
  const R = num(ref), aHi = asks.length ? num(asks[asks.length - 1].price) : R, bLo = bids.length ? num(bids[bids.length - 1].price) : R;
  let lo = near ? Math.max(R * 0.5, Math.min(bLo * 0.95, R * 0.9)) : Math.min(bLo, R) * 0.8, hi = near ? Math.min(R * 3, Math.max(aHi * 1.05, R * 1.25)) : aHi * 1.15;
  if (!(lo > 0)) lo = R * 0.5 || 1e-8;
  if (!(hi > lo)) hi = lo * 2;
  const f = near ? (p) => p : Math.log, g = near ? (v) => v : Math.exp, a = f(lo), z = f(hi);
  const x = (p) => ((f(Math.max(p, 1e-9)) - a) / (z - a)) * w, price = (px) => g(a + (px / w) * (z - a));
  const inA = asks.filter((l) => num(l.price) <= hi), inB = bids.filter((l) => num(l.price) >= lo);
  const max = Math.max(1, inA.length ? inA[inA.length - 1].total : 0, inB.length ? inB[inB.length - 1].total : 0), y = (n) => h - (n / max) * (h - top);
  const steps = (ls, end) => {
    if (!ls.length) return { d: '', area: '' };
    const x0 = r1(x(num(ls[0].price)));
    let d = `M${x0} ${h}`;
    ls.forEach((l, i) => { const nx = i + 1 < ls.length ? x(num(ls[i + 1].price)) : end; d += `V${r1(y(l.total))}H${r1(nx)}`; });
    return { d, area: `${d}V${h}Z` };
  };
  const ticks = near ? [0, 0.25, 0.5, 0.75, 1].map((k) => lo + k * (hi - lo)) : [0, 0.25, 0.5, 0.75, 1].map((k) => g(a + k * (z - a)));
  return { asks: steps(inA, w), bids: steps(inB, 0), lo, hi, max, w, h, x, y, price, ticks: ticks.map((v) => ({ v, x: r1(x(v)) })), inA, inB,
    moreAsks: asks.reduce((s, l) => s + l.n, 0) - inA.reduce((s, l) => s + l.n, 0), moreBids: bids.reduce((s, l) => s + l.n, 0) - inB.reduce((s, l) => s + l.n, 0) };
}
// what the picture says at a place across it: which side, the price there, and how many cards stand between it and the middle
export function depthAt(geo, px) {
  const p = geo.price(Math.max(0, Math.min(geo.w, px))), a0 = geo.inA[0] ? num(geo.inA[0].price) : Infinity, b0 = geo.inB[0] ? num(geo.inB[0].price) : -Infinity;
  if (p >= a0) { let hit = geo.inA[0]; for (const l of geo.inA) if (num(l.price) <= p) hit = l; return { side: 'ask', price: hit.price, total: hit.total }; }
  if (p <= b0) { let hit = geo.inB[0]; for (const l of geo.inB) if (num(l.price) >= p) hit = l; return { side: 'bid', price: hit.price, total: hit.total }; }
  return { side: 'gap', price: null, total: 0 };
}

// ── price over time: the offers climbing towards the cheapest listing ──
// `offers`: those standing, each { id, start, expiry, startEach, endEach }; `ask` the price they climb towards. -> { lines: [{ id, x1, y1, x2, y2, climbs, meet: { x, y, at } | null }], askY, lo, hi, end }
// or null with nothing to draw. The picture runs from now to the last offer's end.
export function timelineOf(offers, ask, now, { w = 600, h = 180, pad = 16 } = {}) {
  const live = (offers || []).filter((o) => o.expiry > now);
  if (!live.length) return null;
  const end = live.reduce((m, o) => Math.max(m, o.expiry), now + 60), all = live.flatMap((o) => [num(paysAt(o, now)), num(o.endEach)]).concat(ask != null ? [num(ask)] : []);
  let lo = Math.min(...all), hi = Math.max(...all);
  if (!(hi > lo)) { lo *= 0.9; hi = hi * 1.1 || 1; }
  const X = (t) => r1(((t - now) / (end - now)) * w), Y = (p) => r1(h - pad - ((p - lo) / (hi - lo)) * (h - 2 * pad));
  const lines = live.map((o) => {
    const m = ask != null && o.endEach > o.startEach ? meetsAt(o, ask, now) : null, at = m !== null && m > now ? m : null;      // (one already over the price has nothing left to meet)
    return { id: o.id, x1: X(now), y1: Y(num(paysAt(o, now))), x2: X(o.expiry), y2: Y(num(o.endEach)), climbs: o.endEach > o.startEach, meet: at === null ? null : { x: X(at), y: Y(num(ask)), at } };
  });
  return { lines, askY: ask != null ? Y(num(ask)) : null, lo, hi, end, w, h };
}
// seconds as the page says them: '45 min', '5 h 20 min', '3 days'
export function spanText(secs) {
  const m = Math.max(1, Math.round(secs / 60)), h = Math.floor(m / 60);
  if (m < 60) return `${m} min`;
  if (h < 48) return m % 60 && h < 10 ? `${h} h ${m % 60} min` : `${h} h`;
  return `${Math.round(secs / 86400)} days`;
}

// ── the shelf: found, narrowed, sorted ──
// every word typed has to be somewhere: the id (a number, with or without #, from its first digit), the name, the collection or a trait
export function searchHit(q, { name = '', id = '', collection = '', attributes = [] } = {}) {
  const words = lc(q).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = lc(`${name} ${collection} ${(attributes || []).map((a) => `${a.trait_type ?? ''} ${a.value ?? ''}`).join(' ')}`);
  return words.every((word) => { const n = word.replace(/^#/, ''); return /^\d+$/.test(n) ? String(id).startsWith(n) || (!word.startsWith('#') && hay.split(/[^a-z0-9.]+/).includes(n)) : hay.includes(word); });
}
// the traits of the cards on the shelf, each value with how many carry it and the cheapest of them in `cur`: [{ trait, values: [{ value, n, floor }] }]; a trait every card has a value
// of its own for (a number of its own) is no way to narrow anything and is left out
export function facetsOf(rows, cur = 'tac') {
  const by = new Map();
  let cards = 0;
  for (const { x, attributes } of rows || []) {
    if (!Array.isArray(attributes)) continue;
    cards++;
    for (const a of attributes) {
      if (a?.trait_type == null || !['string', 'number'].includes(typeof a.value) || String(a.value).length > 60) continue;
      const t = String(a.trait_type), v = String(a.value), vs = by.get(t) || by.set(t, new Map()).get(t), at = vs.get(v) || vs.set(v, { value: v, n: 0, floor: null }).get(v), p = askIn(x, cur);
      at.n++; if (p !== null && (at.floor === null || p < at.floor)) at.floor = p;
    }
  }
  return [...by.entries()].map(([trait, vs]) => ({ trait, values: [...vs.values()].sort((a, b) => b.n - a.n || (a.value < b.value ? -1 : 1)) }))
    .filter((f) => f.values.length > 1 && !(cards > 4 && f.values.length > 0.8 * cards));
}
// `picked`: { trait: [values] }: one of the values of each trait picked
export const passTraits = (attributes, picked) => Object.entries(picked || {}).every(([t, vs]) => !vs.length || (attributes || []).some((a) => String(a.trait_type) === t && vs.includes(String(a.value))));

export const SORTS = [['mix', 'A mix of collections'], ['cheap', 'Price: low to high'], ['dear', 'Price: high to low'], ['rare', 'Rarest first'], ['num', 'Number'], ['new', 'Newest first'], ['soon', 'Ending soon']];
// `list` arrives cheapest first (cards.js sortCards, which knows how a TAC price and an ETH price compare); each order keeps that among equals
export function sortBy(list, how, { share = () => Infinity, kind = () => '' } = {}) {
  const a = [...list];
  if (how === 'mix') {                                       // one of each collection in turn, each from its cheapest up; the collection with most for sale begins
    const by = new Map(); for (const x of a) { const k = kind(x); by.set(k, [...(by.get(k) || []), x]); }
    const rows = [...by.values()].sort((x, y) => y.length - x.length), out = [];
    for (let i = 0; out.length < a.length; i++) for (const r of rows) if (i < r.length) out.push(r[i]);
    return out;
  }
  if (how === 'dear') return a.reverse();
  if (how === 'rare') return a.sort((x, y) => { const p = share(x), q = share(y); return p === q ? 0 : p - q; });
  if (how === 'new') return a.sort((x, y) => (y.block || 0) - (x.block || 0));
  if (how === 'soon') return a.sort((x, y) => (x.listing.expiry < y.listing.expiry ? -1 : x.listing.expiry > y.listing.expiry ? 1 : 0));
  if (how === 'num') return a.sort((x, y) => (x.listing.tokenId < y.listing.tokenId ? -1 : x.listing.tokenId > y.listing.tokenId ? 1 : 0));
  return a;
}

// ── a whole collection, not only what is for sale ──
// Every card of one group as the rows the shelf draws. `ids`: the numbers the group has (its rank table's, as strings); `listed`: its cards for sale, already in the order the
// shelf shows them. A card for sale is its listing's own row; any other is a bare one, { id: `${c}:${n}`, bare: true, c, t: n }, kept in `keep` so the same card is the same
// row at every drawing. By rarity and by number every card stands in its own place; a price or a time is something only a listing has, so in those orders the cards for sale
// come first, as they were, and the rest follow rarest first. `rank(n)`: the card's rank, or null before the ranks are read.
export function wholeRows(ids, listed, { c, how = 'cheap', rank = () => null, keep = new Map() } = {}) {
  const on = new Map((listed || []).map((x) => [String(x.listing.tokenId), x])), col = String(c).toLowerCase();
  const bare = (n) => { let r = keep.get(n); if (!r) keep.set(n, r = { id: `${col}:${n}`, bare: true, c: col, t: n }); return r; };
  const byNum = (a, b) => (a.length - b.length) || (a < b ? -1 : a > b ? 1 : 0);                 // (numbers as text: the shorter is the smaller)
  const byRank = (a, b) => { const p = rank(a) ?? Infinity, q = rank(b) ?? Infinity; return p === q ? byNum(a, b) : p - q; };
  const all = [...new Set([...(ids || []).map(String), ...on.keys()])];
  if (how === 'rare' || how === 'num') return all.sort(how === 'num' ? byNum : byRank).map((n) => on.get(n) || bare(n));
  return [...(listed || []), ...all.filter((n) => !on.has(n)).sort(byRank).map(bare)];
}

// ── what happened, newest first ──
// The sales (the API's feed), the listings on the shelf (their block, told as a time from the chain's head: `head` { block, at }) and the offers standing now, as one feed:
// [{ kind: 'sale' | 'list' | 'offer', at, c, id, price, eth, ... }]. A listing whose block is not known yet is left out rather than given a time it did not have.
export function feedOf({ sales = [], list = [], offers = [], vaults = [], head = null, only = 'all', max = 40 } = {}) {
  const out = [];
  if (only === 'all' || only === 'vault') for (const r of vaults || []) out.push({ kind: 'vault', at: Number(r.ts), vault: r.v, id: (r.in || r.out)?.[0] ?? null, row: r, tx: r.tx });
  if (only === 'all' || only === 'sale') for (const s of sales || []) out.push({ kind: 'sale', at: Number(s.at), c: lc(s.c), id: String(s.id), price: BigInt(s.price), eth: !!s.eth });
  if ((only === 'all' || only === 'list') && head) for (const x of list || []) {
    if (!(x.block > 0) || x.block > head.block + 5) continue;
    const L = x.listing, eth = !(L.priceTac > 0n);
    out.push({ kind: 'list', at: head.at - Math.max(0, head.block - x.block) * 12, c: lc(L.collection), id: String(L.tokenId), price: eth ? L.priceEth : L.priceTac, eth, listing: x.id });
  }
  if (only === 'all' || only === 'offer') for (const o of offers || []) out.push({ kind: 'offer', at: o.start, c: lc(o.collection), id: o.anyId ? null : String(o.ids[0]), price: o.pays, eth: o.eth, climbs: o.climbs });
  return out.filter((e) => Number.isFinite(e.at)).sort((a, b) => b.at - a.at).slice(0, max);
}
// One transaction in a vault (the API's record, worker/src/shop-vault-activity.js) in words: [{ text, tac? }], the TAC a trade was for apart from what was traded.
export const VAULT_SAY = { habit: ['vHABIT', 'nuns'], zombi: ['vZOMBI', 'zombis'], milady: ['vMIL', 'Miladys'], aeon: ['vAEON', 'AEONs'], zorgz: ['vzzz', 'zOrgz'] };      // (held to vault-core.js VAULTS by its test)
export function vaultSaid(r, kind, amount, nameOf = (id) => `#${id}`) {
  const [symbol, many] = VAULT_SAY[kind], of = (ids) => (ids.length === 1 ? nameOf(ids[0]) : `${ids.length} ${many}`), pair = (x) => `${amount(x[0])} ${symbol} + ${amount(x[1])} TAC`, out = [];
  const pool = r.add || r.rem;      // (a trade made on the way into the pool or out of it is part of that, not a purchase of its own)
  // an NFT sold to the vault or bought from it in one transaction is said as that: the token in between is how it was done. (One for which more or less than about its token changed hands says both.)
  const whole = (ids, x) => ids && x && !pool && 4n * BigInt(x[0]) >= BigInt(ids.length) * 10n ** 18n && BigInt(x[0]) <= 2n * BigInt(ids.length) * 10n ** 18n;
  if (!r.out && !r.buy && whole(r.in, r.sell)) return [{ text: `${of(r.in)} sold`, tac: r.sell[1] }];
  if (!r.in && !r.sell && whole(r.out, r.buy)) return [{ text: `${of(r.out)} bought`, tac: r.buy[1] }];
  if (r.in) out.push({ text: `${of(r.in)} deposited` });
  if (r.out) out.push({ text: `${of(r.out)} taken out` });
  if (r.buy && !pool) out.push({ text: `${amount(r.buy[0])} ${symbol} bought`, tac: r.buy[1] });
  if (r.sell && !pool) out.push({ text: `${amount(r.sell[0])} ${symbol} sold`, tac: r.sell[1] });
  if (r.add) out.push({ text: `${pair(r.add)} to the pool` });
  if (r.rem) out.push({ text: `${pair(r.rem)} from the pool` });
  return out;
}
// what the sales in a window came to, one currency at a time: { n, volume, lo, hi, median } or null
export function salesIn(sales, { from = 0, eth = false } = {}) {
  const p = (sales || []).filter((s) => Number(s.at) >= from && !!s.eth === eth && BigInt(s.price) > 0n).map((s) => BigInt(s.price)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (!p.length) return null;
  const m = p.length >> 1;
  return { n: p.length, volume: p.reduce((a, b) => a + b, 0n), lo: p[0], hi: p[p.length - 1], median: p.length % 2 ? p[m] : (p[m - 1] + p[m]) / 2n };
}
// a window's hourly points as at most `max` bars of what traded: [{ t0, t1, n, vol }]
export function barsOf(points, key = 'volTac', max = 40) {
  const ps = points || [];
  if (ps.length < 2) return [];
  const t0 = ps[0].t, span = ps[ps.length - 1].t - t0 + 3600, n = Math.min(max, Math.max(1, Math.ceil(span / 3600))), size = span / n;
  const out = Array.from({ length: n }, (_, i) => ({ t0: t0 + i * size, t1: t0 + (i + 1) * size, n: 0, vol: 0n }));
  for (const p of ps) { const b = out[Math.min(n - 1, Math.floor((p.t - t0) / size))]; b.n += Number(p.sales) || 0; b.vol += /^\d+$/.test(String(p[key])) ? BigInt(p[key]) : 0n; }
  return out;
}

// ── where the page is, in its address: `#zombi`, `#zombi/book`, `#yours`, `#zombi/884` (a card's page), `#zombi/all` (every card of the collection, not only those for sale) ──
export const PANES = ['items', 'book', 'activity', 'vault', 'yours'];                      // (and `#vaults`, the page of every vault)
export const VAULT_KINDS = ['habit', 'zombi', 'milady', 'aeon', 'zorgz'];                  // the collections with a vault (shop/vault-core.js VAULTS): only these have that view
// `#habit/vault/add/nuns/10`: the vault on its way into the pool, with what goes in and how much of it filled in. Only a form is filled: nothing in an address can send anything.
const ADDED = { eth: 'eth', tac: 'tac', vhabit: 'token', token: 'token', nuns: 'nft', nfts: 'nft' };
function askOf([what, add, n]) {
  if (what === 'buy' || what === 'sell' || what === 'deposit') return { mode: what, n: what !== 'buy' && /^\d{1,78}$/.test(add || '') ? add : '' };
  if (what === 'take') return /^\d{1,78}$/.test(add || '') ? { mode: what, n: add } : null;
  if (what !== 'add') return null;
  const key = Object.hasOwn(ADDED, add || '') ? ADDED[add] : null, ok = key && (key === 'nft' ? /^[1-9]\d{0,3}$/ : /^(?=.*[1-9])\d{1,9}(\.\d{1,18})?$/).test(n || '');
  return { add: key || 'eth', n: ok ? n : '' };
}
export function routeOf(hash, kinds) {
  const parts = String(hash || '').replace(/^#/, '').split('/').map((s) => { try { return decodeURIComponent(s); } catch { return ''; } }), out = { kind: 'all', pane: 'items', id: null, whole: false };
  if (parts[0] === 'yours' || parts[0] === 'vaults') return { ...out, pane: parts[0] };
  if (kinds.includes(parts[0])) out.kind = parts[0]; else if (parts[0] && parts[0] !== 'cards') return out;
  if (PANES.includes(parts[1]) && (parts[1] !== 'vault' || VAULT_KINDS.includes(out.kind))) { out.pane = parts[1]; const ask = out.pane === 'vault' && askOf(parts.slice(2)); if (ask) out.ask = ask; } else if (/^\d{1,78}$/.test(parts[1] || '') && out.kind !== 'all') out.id = parts[1]; else if (parts[1] === 'all' && out.kind !== 'all') out.whole = true;
  return out;
}
export function hashOf({ kind = 'all', pane = 'items', id = null, whole = false } = {}) {
  if (id !== null && kind !== 'all') return `#${kind}/${id}`;
  if (pane === 'yours' || pane === 'vaults') return `#${pane}`;
  if (kind === 'all') return pane === 'items' ? '' : `#all/${pane}`;
  if (whole && pane === 'items') return `#${kind}/all`;
  return pane === 'items' && kind !== 'vanity' ? `#${kind}` : `#${kind}/${pane}`;            // (#vanity alone is the shop's other tab, from before there were these)
}
