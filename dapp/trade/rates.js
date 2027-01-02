// What one ETH (or one BTC) was worth in dollars at a past moment, from Chainlink's own rounds on chain. A past price of TAC in dollars is the market's price then at the rate
// then, not at today's. A round never changes once it is written, so the ones read are kept in this browser and a later visit asks only for the new ones.
const ROUND = '0x9a6fc8f5';                              // getRoundData(uint80)
const LOW = (1n << 64n) - 1n, NEAR = 18, STEP = 20, MAX_KEPT = 1200;
const FINE = 6, GAP = 3 * 3600;                          // the one read asks for more of them than round by round does; a stretch with no round in it longer than this is filled in
const hex64 = (v) => BigInt(v).toString(16).padStart(64, '0');

// An answer of latestRoundData or getRoundData as { phase, pt: [round, time, price] }, or null when it is not a round with a price.
export function roundOf(hex) {
  const h = String(hex || '').replace(/^0x/, '');
  if (!/^[0-9a-f]{320,}$/i.test(h)) return null;
  const w = (i) => BigInt(`0x${h.slice(i * 64, (i + 1) * 64)}`), px = w(1), t = w(3);
  if (px <= 0n || px >> 100n || t <= 0n || t >> 40n) return null;
  return { phase: String(w(0) >> 64n), pt: [Number(w(0) & LOW), Number(t), Number(px) / 1e8] };
}

// The whole history in one small read, which needs to know nothing first: a call with no address runs the bytes it is sent, and these ask the feed for its newest round and then
// back, every one of the last hours and then further and further apart (up to `step` rounds, a few hours), until one is older than `days`. They only read, and each round comes back as one
// word: its number, its time, its price. tests/trade-rates.test.mjs has them written out instruction by instruction, checks these are those bytes, and runs them.
const wide = (v, bytes) => v.toString(16).padStart(bytes * 2, '0');
export const historyRead = (feed, days, step = FINE) => `0x73${feed.replace(/^0x/, '').toLowerCase()}63feaf968c60e01b5f5260a05f60045f845afa50639a6fc8f560e01b60a05263${wide(days * 86400, 4)}42035f515f6101005b6060515f51608c1b8160641b1760205117825290602001908411608d5790601281048015018061${wide(step, 2)}106072576077565b5061${wide(step, 2)}5b019081830360a45260a05f602460a0885afa6041575b6101009003610100f3`;
// The rounds of such an answer, oldest first, or null when it is not one: a node that runs no call of this kind, an empty answer, rounds out of order.
export function historyOf(hex) {
  const h = String(hex || '').replace(/^0x/, '');
  if (h.length < 128 || !/^(?:0{9}[0-9a-f]{55})+$/i.test(h)) return null;
  const words = h.match(/.{64}/g), phase = parseInt(words[0].slice(9, 13), 16), pts = [];
  for (const w of words) {
    const p = [parseInt(w.slice(13, 29), 16), parseInt(w.slice(29, 39), 16), parseInt(w.slice(39), 16) / 1e8], next = pts[0];
    if (parseInt(w.slice(9, 13), 16) !== phase || !(p[0] > 0 && p[1] > 0 && p[2] > 0) || (next && !(p[0] < next[0] && p[1] <= next[1]))) return null;
    pts.unshift(p);
  }
  return { phase: String(phase), pts };
}

// How far apart the rounds asked for are, `i` rounds back from the newest: every one of the last hours, then further and further apart, up to `step`.
const gapAt = (i, step) => Math.min(step, Math.max(1, Math.round(i / NEAR)));
const nearest = (rounds, id) => { let lo = 0, hi = rounds.length; while (lo < hi) { const m = (lo + hi) >> 1; if (rounds[m] < id) lo = m + 1; else hi = m; } return Math.min(Math.abs((rounds[lo] ?? Infinity) - id), Math.abs((rounds[lo - 1] ?? -Infinity) - id)); };
// The rounds to ask for, as far back as `back`, leaving out the ones with a kept round beside them.
export function roundsToAsk(newest, back, pts = [], step = Math.max(STEP, Math.ceil(back / 180))) {
  const have = pts.map((p) => p[0]).filter((r) => r > 0).sort((a, b) => a - b), out = [];
  for (let i = 0; i <= back && newest - i >= 1;) { const g = gapAt(i, step); if (nearest(have, newest - i) > (g > 1 ? g * 0.75 : 0)) out.push(newest - i); i += g; }
  return out;
}
// How many rounds back `since` is: as the kept ones say, else at `perHour`.
export function backTo(pts, since, perHour = 2.6) {
  const end = pts[pts.length - 1], reach = pts.filter((p) => p[0] > 0);
  const at = [...reach].reverse().find((p) => p[1] <= since);
  if (at) return end[0] - at[0];
  const old = reach[0], span = end[1] - old[1], rate = span > 86400 ? ((end[0] - old[0]) / span) * 3600 * 1.1 : perHour;
  return Math.ceil(Math.max(0, (end[1] - since) / 3600) * rate);
}
// What is kept: about as many as would be asked for again, so a browser that has visited all year keeps a few hundred.
export function thin(pts) {
  const out = [], end = pts[pts.length - 1];
  let last = null;
  for (let k = pts.length - 1; k >= 0; k--) { const p = pts[k]; if (!last || p[0] <= 0 || last[0] - p[0] >= gapAt(end[0] - p[0], STEP) / 2) { out.push(p); last = p[0] > 0 ? p : last; } }
  return out.slice(0, MAX_KEPT).reverse();
}
// The rate at `t`: on the line between the rounds on either side of it; before the first, the first; after the last, or with no time given, the last.
export function rateAt(pts, t) {
  if (!pts?.length) return null;
  const end = pts[pts.length - 1];
  if (t <= pts[0][1]) return pts[0][2];
  if (!(t < end[1])) return end[2];
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m][1] <= t) lo = m; else hi = m; }
  const [, a, p] = pts[lo], [, b, q] = pts[hi];
  return b > a ? p + ((q - p) * (t - a)) / (b - a) : q;
}

// One feed's history. `load(since)` reads it, with `run` in the one read above, and round by round with `batch` where no node takes that; `add(hex)` takes each latestRoundData the
// page reads anyway; `at(t)` is the rate then; `reaches(since)` says the history goes back that far without a hole of more than two days at its end, and `whole()` that it has no
// hole of even a few hours (a browser that was last here yesterday has one until it has loaded: a rate in it is a guess, and a change over the day made with it is wrong).
export function makeRates({ feed, key, batch, run = null, store = null, perHour = 2.6 }) {
  let phase = null, pts = [], loading = null, loadingFrom = 0;
  try {
    const v = JSON.parse(store?.getItem(key) || 'null');
    if (v?.v === 1 && v.feed === feed && Array.isArray(v.pts)) { phase = String(v.phase); pts = v.pts.filter((p) => Array.isArray(p) && p.length === 3 && p.every((x) => Number.isFinite(x)) && p[1] > 0 && p[2] > 0).sort((a, b) => a[1] - b[1]); }
  } catch { }
  const merge = (more) => { const by = new Map(pts.map((p) => [p[1], p])); for (const p of more) by.set(p[1], p); pts = [...by.values()].sort((a, b) => a[1] - b[1]); };
  const keep = () => { try { store?.setItem(key, JSON.stringify({ v: 1, feed, phase, pts: thin(pts) })); } catch { } };
  let hole = Infinity;
  // (a feed that moved to a new aggregator counts its rounds from one again: the old ones keep their times and prices and lose their numbers)
  const turn = (to) => { if (phase !== to) { pts = pts.map((p) => [0, p[1], p[2]]); phase = to; } };
  async function fill(since) {
    const days = Math.max(1, Math.round((Date.now() / 1000 - since) / 86400));
    const all = run ? historyOf(await run(historyRead(feed, days, Math.max(FINE, Math.ceil((days * 24 * perHour) / 450)))).catch(() => null)) : null;
    if (all) { turn(all.phase); merge(all.pts); hole = 0; keep(); return; }
    run = null;
    // (two or three passes the first time, when the feed wrote more often than reckoned)
    for (let pass = 0; pass < 3 && phase != null && pts.length; pass++) {
      const end = pts[pts.length - 1], ask = roundsToAsk(end[0], backTo(pts, since, perHour), pts);
      if (!ask.length) break;
      const got = (await batch(ask.map((id) => ({ to: feed, data: ROUND + hex64((BigInt(phase) << 64n) | BigInt(id)) })))).map((x, i) => { const r = roundOf(x); return r && r.phase === phase && r.pt[0] === ask[i] && r.pt[1] <= end[1] ? r.pt : null; }).filter(Boolean);
      if (!got.length) break;
      merge(got); hole = 0;
      if (pts[0][1] <= since || ask[ask.length - 1] <= 1) break;
    }
    if (pts.length > 1) keep();
  }
  return {
    add(hex) {
      const r = roundOf(hex);
      if (!r) return false;
      turn(r.phase);
      const last = pts[pts.length - 1];
      if (last && r.pt[1] < last[1]) return true;
      if (last) hole = Math.max(hole === Infinity ? 0 : hole, r.pt[1] - last[1]);
      merge([r.pt]);
      return true;
    },
    at: (t) => rateAt(pts, t),
    reaches: (since) => pts.length > 1 && pts[0][1] <= since + 43200 && hole < 2 * 86400,
    whole: () => hole < GAP,
    size: () => pts.length,
    // Two that ask at once share one read, unless the second needs more of the past than the first is reading: it is read after it.
    load(since) {
      if (loading && loadingFrom <= since + 43200) return loading;
      const mine = (loading || Promise.resolve()).catch(() => {}).then(() => fill(since)).finally(() => { if (loading === mine) loading = null; });
      loadingFrom = since;
      return (loading = mine);
    },
  };
}
