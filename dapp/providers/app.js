// The providers page (/providers/): everyone who swaps across the chains for a fee, one list per pair (TAC, tETH, BTC and ETH), with each
// one's fee and room, and where to run one. It only reads: a swap is made on the pair's own card, and a provider is run from its own page.
import { discoverProviders, TAC_PAIR } from '/fast/discover.js?cb=c5f9d05e';
import { readMarket } from '/swap/atomic-market.js?cb=5b0150ce';
import { invaderSvg } from '/prove/invader.js';
import { addrView } from '/address-view.js?cb=58dd4914';

// tETH's asset id (fastbridge-teth.js TETH_ASSET, which loads the bridge's proving code with it: tests/providers-page.test.mjs keeps the two the same)
export const TETH_ASSET = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';
const TETH_PAIR = { btcAsset: TETH_ASSET, evmAsset: TETH_ASSET, named: true };
const REFRESH_MS = 60_000;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// an amount in base units, to at most `most` places, trailing zeros dropped
export function fmtUnits(v, places, most = 4) {
  const n = BigInt(v), neg = n < 0n, a = neg ? -n : n, one = 10n ** BigInt(places);
  const whole = a / one, frac = (a % one).toString().padStart(places, '0').slice(0, most).replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole.toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
}
// a fee as its share and its flat part, in the paying side's unit
export const feeText = (feeBps, flat, places, unit) => {
  const pct = `${(Number(feeBps) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
  return BigInt(flat) > 0n ? `${pct} + ${fmtUnits(flat, places, 6)} ${unit}` : pct;
};
// what one swap can take now: what is free, when the provider says, else its most
export const roomOf = (min, max, available) => (available != null && available < max ? available : max);

// what sending `ref` through a provider costs, in the paying side's units: its share of it and its flat part (the one number that ranks providers whose fees are shaped differently)
export const costOf = (t, ref) => (BigInt(ref) * BigInt(t.feeBps || 0)) / 10000n + BigInt(t.flatFee || 0);
const big = (v) => BigInt(v ?? 0);
// a side that is offered and has room for its least
const roomNow = (t) => { const max = big(t.max), min = big(t.min); return roomOf(min, max, t.available == null ? null : big(t.available)); };
const takes = (t) => !!t && big(t.max) > 0n && roomNow(t) >= big(t.min);

// a provider's mark: the zOrgz invader its key picks (the same face the bridge page gives it), drawn once and kept
const faces = new Map();
const face = (id) => {
  try {
    if (!faces.has(id)) faces.set(id, `data:image/svg+xml;base64,${btoa(invaderSvg(BigInt('0x' + String(id).replace(/^0x/, '')), 64))}`);
    return `<img class="inv" src="${faces.get(id)}" width="28" height="28" alt="">`;
  } catch { return ''; }
};

// one direction of one provider: what it charges, a thin gauge of the room it has now, and its range
function way(side, t, best) {
  const { label, unit, mark } = side, places = 8;
  const head = `<b class="dir"><svg class="tk" aria-hidden="true"><use href="#tk-${mark}"/></svg>${esc(label)}</b>`;
  // (a side switched off reads as one with no range)
  if (!t || big(t.max) <= 0n) return `<div class="d off">${head}<span class="fee">&mdash;</span><span class="rng">not offered</span></div>`;
  const min = big(t.min), max = big(t.max), room = roomNow(t), open = room >= min;
  const share = open ? Math.max(2, Math.min(100, Number((room * 1000n) / max) / 10)) : 0;
  return `<div class="d${open ? '' : ' full'}">${head}<span class="fee num">${esc(feeText(t.feeBps, t.flatFee, places, unit))}${best ? '<span class="best">cheapest</span>' : ''}</span>`
    + `<span class="gauge" aria-hidden="true"><i style="width:${share}%"></i></span>`
    + `<span class="room num${open ? '' : ' off'}">${open ? `${esc(fmtUnits(room, places))} ${esc(unit)} free now` : 'full right now'}</span>`
    + `<span class="rng num">${esc(fmtUnits(min, places))} to ${esc(fmtUnits(max, places))} ${esc(unit)}</span></div>`;
}
const fromTerms = (t) => (t ? { min: t.minAmount, max: t.maxAmount, available: t.available, feeBps: t.feeBps, flatFee: t.flatFee } : null);

// A pair's list, as a table: a head naming each direction, then one row for each provider, the cheapest first for the first direction (what a swap costs on
// `side.ref`, so a provider with a high flat part and a low share ranks as it costs); a provider with no room for a direction comes after those that have it, and the
// cheapest of each direction, when more than one offers it, is said.
const seen = {};
function paint(key, items, { sides, unreached = false, none }) {
  const list = $(`${key}-list`), sum = $(`${key}-at`);
  seen[key] = items;
  list.className = `pv${sides.length === 1 ? ' c1' : ''}`;
  if (!items.length) {
    list.innerHTML = `<li class="none">${unreached ? 'Not reached just now: this page tries again by itself.' : esc(none)}</li>`;
  } else {
    const cost = (it, i) => (takes(it.t[i]) ? costOf(it.t[i], sides[i].ref) : null);
    const lowest = sides.map((_, i) => { const cs = items.map((it) => cost(it, i)).filter((c) => c != null); return cs.length > 1 ? cs.reduce((a, b) => (b < a ? b : a)) : null; });
    const rank = [...items].sort((x, y) => { const a = cost(x, 0), b = cost(y, 0); if (a == null || b == null) return a == null && b == null ? 0 : a == null ? 1 : -1; return a < b ? -1 : a > b ? 1 : 0; });
    const head = `<li class="hd"><span>Provider</span>${sides.map((s) => `<span><svg class="tk" aria-hidden="true"><use href="#tk-${s.mark}"/></svg>${esc(s.label)}</span>`).join('')}</li>`;
    list.innerHTML = head + rank.map((it) => {
      const full = !sides.some((_, i) => takes(it.t[i]));
      const cells = sides.map((s, i) => way(s, it.t[i], lowest[i] != null && cost(it, i) === lowest[i])).join('');
      return `<li${full ? ' class="idle"' : ''}><span class="nm">${face(it.p.id)}<span class="who"><b>${esc(it.p.name || 'Provider')}</b><span class="num">${addrView(String(it.p.id).replace(/^0x/, ''), 0, 10)}</span></span></span>${cells}</li>`;
    }).join('');
  }
  sum.textContent = items.length ? `${items.length} online` : unreached ? 'not reached just now' : 'none online';
  figures();
}

// the three figures over the lists: who is online, the least a TAC bridge costs, and what the TAC providers can take now
function figures() {
  const ids = new Set(Object.values(seen).flat().map((it) => String(it.p.id)));
  const tac = seen.tac || [];
  $('st-n').textContent = ids.size ? String(ids.size) : '–';
  const costs = tac.filter((it) => takes(it.t[0])).map((it) => costOf(it.t[0], TAC_REF));
  $('st-fee').textContent = costs.length ? `${fmtUnits(costs.reduce((a, b) => (b < a ? b : a)), 8, 2)} TAC` : '–';
  const room = tac.reduce((n, it) => n + (takes(it.t[0]) ? roomNow(it.t[0]) : 0n), 0n);
  $('st-room').textContent = room > 0n ? `${fmtUnits(room, 8, 0)} TAC` : '–';
}

const TAC_REF = 100n * 10n ** 8n;
const TAC_SIDES = [{ label: 'Bitcoin → Ethereum', unit: 'TAC', mark: 'tac', ref: TAC_REF }, { label: 'Ethereum → Bitcoin', unit: 'TAC', mark: 'tac', ref: TAC_REF }];
const TETH_SIDES = [{ label: 'Bitcoin → Ethereum', unit: 'tETH', mark: 'teth', ref: 10n ** 6n }];
const PAIR_SIDES = [{ label: 'BTC → ETH', unit: 'BTC', mark: 'btc', ref: 10n ** 6n }, { label: 'ETH → BTC', unit: 'ETH', mark: 'eth', ref: 10n ** 7n }];

async function lists() {
  try {
    const r = await fetch('/fast/lp.json', { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
    const j = r.ok ? await r.json() : null;
    return { providers: Array.isArray(j?.providers) ? j.providers : [], boards: Array.isArray(j?.boards) ? j.boards : [] };
  } catch { return { providers: [], boards: [] }; }
}

async function read() {
  const l = await lists();
  const tac = discoverProviders(l).then((ps) => paint('tac', ps.map((p) => ({ p, t: [fromTerms(p.terms), p.reverse ? fromTerms(p.reverse) : null] })), { sides: TAC_SIDES, unreached: ps.reached === false, none: 'No provider is online: bridging without one takes longer, with no provider fee.' }));
  const teth = discoverProviders({ ...l, assets: TETH_PAIR }).then((ps) => paint('teth', ps.map((p) => ({ p, t: [fromTerms(p.terms)] })), { sides: TETH_SIDES, unreached: ps.reached === false, none: 'No provider is online: tETH comes back the slower way, with no provider fee.' }));
  const pair = readMarket({ lists: l }).then((m) => {
    paint('pair', (m.providers || []).map((p) => ({ p, t: [p.b2e, p.e2b] })), { sides: PAIR_SIDES, unreached: !!m.unreached, none: 'No provider is online: swaps wait for one.' });
    if (m.rate) $('pair-rate').textContent = `1 BTC = ${m.rate.toLocaleString('en-US', { maximumFractionDigits: m.rate >= 100 ? 1 : 3 })} ETH`;
  });
  // (a list that cannot be read says so, and is read again with the rest)
  const failed = (key, sides) => () => paint(key, [], { sides, unreached: true, none: '' });
  await Promise.allSettled([tac.catch(failed('tac', TAC_SIDES)), teth.catch(failed('teth', TETH_SIDES)), pair.catch(failed('pair', PAIR_SIDES))]);
}

if (typeof document !== 'undefined' && $('tac-list')) {
  read();
  // read again each minute while the page is in view
  setInterval(() => { if (!document.hidden) read(); }, REFRESH_MS);
}
