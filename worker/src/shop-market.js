// Market data per collection the shop sells: the floor (cheapest validated listing, per currency), how many are listed, the sales volume over 24 h, 7 d and all kept sales, the
// last sale, and an hourly history of those numbers. Everything is derived from what the shop backend already keeps: the validated shelf of shop-listings.js (the same list GET
// /shop/listings serves, not a second chain read) and the sales index of shop-sales.js (which never holds who bought). TAC and ETH are never added together.
//
//   KV: shop:market:hist = { v: 1, c: { "<collection>": [[t, floorTac, floorEth, listed, sales, volTac, volEth], ...] } }  oldest first, one row per hour (t = unix s on the hour),
//       prices and volumes as wei decimal strings (floor null when nothing is listed in that currency). Written only when a row changed or an hour rolled.
// A collection may hold groups that sell at prices of their own (Zombis and the Zorgified are one contract): each group is read like a collection, its history under "<collection>:<group>".
const HOUR = 3600, DAY = 86400;
const A = /^0x[0-9a-fA-F]{40}$/;
export const HIST_KEY = 'shop:market:hist';

// the cheapest price of `listings` (validated rows with priceTac / priceEth as wei strings; "0" = not priced in that currency) per collection:
// { [collection]: { tac: bigint|null, eth: bigint|null, listed } }
export function floors(listings, addresses) {
  const out = {};
  for (const a of addresses) out[a] = { tac: null, eth: null, listed: 0 };
  for (const x of listings || []) {
    const o = out[String(x.collection).toLowerCase()];
    if (!o) continue;
    o.listed++;
    const t = BigInt(x.priceTac), e = BigInt(x.priceEth);
    if (t > 0n && (o.tac === null || t < o.tac)) o.tac = t;
    if (e > 0n && (o.eth === null || e < o.eth)) o.eth = e;
  }
  return out;
}

// sales rows (oldest first, [block, logIndex, ts, collection, tokenId, eth, price, fee, tx]) -> per collection { d1, d7, all: { count, tac, eth }, last } at `now` (unix s).
// A sale is in a window when its time is at or after now - window (a sale exactly 24 h old is still in the 24 h window).
export function salesStats(rows, addresses, now) {
  const z = () => ({ count: 0, tac: 0n, eth: 0n });
  const out = {};
  for (const a of addresses) out[a] = { d1: z(), d7: z(), all: z(), last: null };
  for (let i = rows.length - 1; i >= 0; i--) {
    const s = rows[i], o = out[s[3]];
    if (!o) continue;
    const p = BigInt(s[6]), k = s[5] ? 'eth' : 'tac';
    if (!o.last) o.last = { price: s[6], eth: s[5] === 1, at: s[2], id: s[4] };
    o.all.count++; o.all[k] += p;
    if (s[2] >= now - 7 * DAY) { o.d7.count++; o.d7[k] += p; }
    if (s[2] >= now - DAY) { o.d1.count++; o.d1[k] += p; }
  }
  return out;
}
const win = (w) => ({ count: w.count, tac: w.tac.toString(), eth: w.eth.toString() });

// the sales of one collection inside [t, t + HOUR)
function hourSales(rows, c, t) {
  let n = 0, tac = 0n, eth = 0n;
  for (let i = rows.length - 1; i >= 0 && rows[i][2] >= t; i--) {
    const s = rows[i];
    if (s[3] !== c || s[2] >= t + HOUR) continue;
    n++; if (s[5]) eth += BigInt(s[6]); else tac += BigInt(s[6]);
  }
  return [n, tac.toString(), eth.toString()];
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const asPoint = (r) => ({ t: r[0], floorTac: r[1], floorEth: r[2], listed: r[3], sales: r[4], volTac: r[5], volEth: r[6] });

// sales: makeShopSales(...), listings: makeShopListings(...), collections: [{ address, key, name, groups? }] (`groups`: [{ key, name, has(tokenId) }]), maxKeep: the sales index's size
export function makeShopMarket({ kv, sales, listings, collections, maxKeep = 20000, keepDays = 90, ttl = 30000, now = () => Date.now(), log = () => {} }) {
  const cols = collections.map((c) => ({ c: String(c.address).toLowerCase(), key: c.key, name: c.name }));
  const addrs = cols.map((c) => c.c);
  const parts = collections.flatMap((c) => (c.groups || []).map((g) => ({ of: String(c.address).toLowerCase(), c: `${String(c.address).toLowerCase()}:${g.key}`, key: g.key, name: g.name, has: g.has })));
  const all = [...addrs, ...parts.map((p) => p.c)];
  // each sale and each listing once more under the group it is in, beside its own place in the order (the readers stop at the first row too old for them)
  const grouped = (rows, at, id, under) => (parts.length ? rows.flatMap((r) => [r, ...parts.filter((p) => p.of === at(r) && p.has(id(r))).map((p) => under(r, p.c))]) : rows);
  let memo = null, hist = null, histAt = -Infinity, running = null;
  const sec = () => Math.floor(now() / 1000);

  async function inputs() {
    const [sr, lv] = await Promise.all([sales.rows(), listings.validated()]);
    return sr && lv ? { sr, lv, rows: grouped(sr.rows, (s) => s[3], (s) => s[4], (s, c) => [...s.slice(0, 3), c, ...s.slice(4)]),
      listings: grouped(lv.listings, (x) => String(x.collection).toLowerCase(), (x) => x.tokenId, (x, c) => ({ ...x, collection: c })) } : null;
  }

  async function readHist() {
    const raw = await kv.get(HIST_KEY);
    if (raw == null) return { v: 1, c: {} };
    const j = JSON.parse(raw);
    if (!j || typeof j !== 'object' || typeof j.c !== 'object') throw new Error('market history is not readable');
    return j;
  }

  // one hour's row for a collection from the current shelf and sales
  const rowFor = (c, t, fl, rows) => [t, fl.tac === null ? null : fl.tac.toString(), fl.eth === null ? null : fl.eth.toString(), fl.listed, ...hourSales(rows, c, t)];

  async function pass() {
    const inp = await inputs();
    if (!inp) return false;
    let h;
    try { h = await readHist(); } catch (e) { log(`shop market: history not read (${String(e.message || e).slice(0, 100)}); next tick`); return false; }
    const n = sec(), t = n - (n % HOUR), fl = floors(inp.listings, all), rows = inp.rows;
    let dirty = false;
    for (const c of all) {
      const arr = Array.isArray(h.c[c]) ? h.c[c] : (h.c[c] = []);
      const last = arr[arr.length - 1];
      if (last && last[0] > t) continue;                      // the clock went back: leave the hours written alone
      const cur = rowFor(c, t, fl[c], rows);
      if (last && last[0] === t) { if (!same(last, cur)) { arr[arr.length - 1] = cur; dirty = true; } continue; }
      if (last) {                                             // the hour rolled: the hour before is given its final sales
        const [cnt, tac, eth] = hourSales(rows, c, last[0]);
        if (last[4] !== cnt || last[5] !== tac || last[6] !== eth) { arr[arr.length - 1] = [...last.slice(0, 4), cnt, tac, eth]; }
      }
      arr.push(cur); dirty = true;
    }
    for (const c of Object.keys(h.c)) {
      const arr = h.c[c], from = n - keepDays * DAY, cap = keepDays * 24 + 2;
      let k = 0; while (k < arr.length && arr[k][0] < from) k++;
      if (k > 0 || arr.length > cap) { h.c[c] = arr.slice(Math.max(k, arr.length - cap)); dirty = true; }
    }
    if (dirty) { await kv.put(HIST_KEY, JSON.stringify(h)); hist = h; histAt = now(); }
    return dirty;
  }

  return {
    // the hourly snapshot; a pass already running is joined
    tick() { return (running ||= pass().finally(() => { running = null; })); },
    // -> the /shop/market body, or null before the first pass of the sales and the shelf
    async view() {
      const inp = await inputs();
      if (!inp) return null;
      const n = sec();
      const key = `${inp.sr.ver}:${inp.lv.block}:${inp.lv.at}:${Math.floor(n / 20)}`;
      if (memo?.key === key) return memo.v;
      const fl = floors(inp.listings, all), st = salesStats(inp.rows, all, n);
      const nums = (c) => ({
        floor: { tac: fl[c].tac === null ? null : fl[c].tac.toString(), eth: fl[c].eth === null ? null : fl[c].eth.toString() },
        listed: fl[c].listed,
        sales24h: win(st[c].d1), sales7d: win(st[c].d7), salesAll: win(st[c].all), last: st[c].last,
      });
      const v = {
        block: inp.lv.block, at: n,
        salesTruncated: inp.sr.rows.length >= maxKeep,
        collections: cols.map((c) => {
          const g = parts.filter((p) => p.of === c.c);
          return { c: c.c, key: c.key, name: c.name, ...nums(c.c), ...(g.length ? { groups: g.map((p) => ({ key: p.key, name: p.name, ...nums(p.c) })) } : {}) };
        }),
      };
      memo = { key, v };
      return v;
    },
    // -> { c, points: oldest first } for the last `days` (1..90) or null before the first snapshot was written; with `g`, one group's own ({ c, g, points })
    async history(c, days = 7, g = null) {
      const lc = String(c || '').toLowerCase();
      if (!A.test(lc) || !addrs.includes(lc)) return { error: 'not a collection the shop sells' };
      const at = g ? `${lc}:${g}` : lc, of = g ? { c: lc, g } : { c: lc };
      if (!all.includes(at)) return { error: 'not a group of that collection' };
      if (now() - histAt >= ttl || !hist) {
        try { hist = await readHist(); histAt = now(); } catch { if (!hist) return null; }
      }
      const arr = hist.c[at];
      if (!Array.isArray(arr) || !arr.length) return hist && Object.keys(hist.c).length ? { ...of, points: [] } : null;
      const d = Math.max(1, Math.min(keepDays, Math.floor(Number(days)) || 7)), from = sec() - d * DAY;
      return { ...of, points: arr.filter((r) => r[0] >= from).map(asPoint) };
    },
  };
}
