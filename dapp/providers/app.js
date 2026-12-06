// The providers page (/providers/): everyone who swaps across the chains for a fee, one list per pair (TAC, tETH, BTC and ETH), with each
// one's fee and room, and where to run one. It only reads: a swap is made on the pair's own card, and a provider is run from its own page.
import { discoverProviders, TAC_PAIR } from '/fast/discover.js?cb=6873210f';
import { readMarket } from '/swap/atomic-market.js?cb=23805e8b';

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

// one direction of one provider: its range, what it can take now, its fee
function way(label, t, places, unit, mark) {
  const head = `<b><svg class="tk" aria-hidden="true"><use href="#tk-${mark}"/></svg>${esc(label)}</b>`;
  // (a side switched off reads as one with no range)
  if (!t || BigInt(t.max) <= 0n) return `<div class="d">${head}<span class="off">not offered</span></div>`;
  const room = roomOf(t.min, t.max, t.available);
  return `<div class="d">${head}<span class="num">${esc(fmtUnits(t.min, places))} to ${esc(fmtUnits(t.max, places))} ${esc(unit)}</span>`
    + `<span class="num${room >= t.min ? '' : ' off'}">${room >= t.min ? `${esc(fmtUnits(room, places))} ${esc(unit)} free now` : 'full right now'}</span>`
    + `<span>fee ${esc(feeText(t.feeBps, t.flatFee, places, unit))}</span></div>`;
}
const fromTerms = (t) => (t ? { min: t.minAmount, max: t.maxAmount, available: t.available, feeBps: t.feeBps, flatFee: t.flatFee } : null);

// a pair's list: its rows, and the line its heading carries
function paint(key, rows, { unreached = false, none }) {
  const list = $(`${key}-list`), sum = $(`${key}-at`);
  list.innerHTML = rows.length ? rows.join('') : `<li class="none">${unreached ? 'Not reached just now: this page tries again by itself.' : esc(none)}</li>`;
  sum.textContent = rows.length ? `${rows.length} online` : unreached ? 'not reached just now' : 'none online';
}
const row = (p, ways) => `<li><span class="nm"><b>${esc(p.name || 'Provider')}</b><span class="num">${esc(String(p.id).replace(/^0x/, '').slice(0, 10))}…</span></span>${ways}</li>`;

async function lists() {
  try {
    const r = await fetch('/fast/lp.json', { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
    const j = r.ok ? await r.json() : null;
    return { providers: Array.isArray(j?.providers) ? j.providers : [], boards: Array.isArray(j?.boards) ? j.boards : [] };
  } catch { return { providers: [], boards: [] }; }
}

async function read() {
  const l = await lists();
  const tac = discoverProviders(l).then((ps) => paint('tac', ps.map((p) => row(p, way('Bitcoin → Ethereum', fromTerms(p.terms), 8, 'TAC', 'tac') + way('Ethereum → Bitcoin', p.reverse ? fromTerms(p.reverse) : null, 8, 'TAC', 'tac'))), { unreached: ps.reached === false, none: 'No provider is online: bridging without one takes longer, with no provider fee.' }));
  const teth = discoverProviders({ ...l, assets: TETH_PAIR }).then((ps) => paint('teth', ps.map((p) => row(p, way('Bitcoin → Ethereum', fromTerms(p.terms), 8, 'tETH', 'teth'))), { unreached: ps.reached === false, none: 'No provider is online: tETH comes back the slower way, with no provider fee.' }));
  const pair = readMarket({ lists: l }).then((m) => {
    paint('pair', (m.providers || []).map((p) => row(p, way('BTC → ETH', p.b2e, 8, 'BTC', 'btc') + way('ETH → BTC', p.e2b, 8, 'ETH', 'eth'))), { unreached: !!m.unreached, none: 'No provider is online: swaps wait for one.' });
    if (m.rate) $('pair-rate').textContent = `1 BTC = ${m.rate.toLocaleString('en-US', { maximumFractionDigits: m.rate >= 100 ? 1 : 3 })} ETH`;
  });
  // (a list that cannot be read says so, and is read again with the rest)
  const failed = (key) => () => paint(key, [], { unreached: true, none: '' });
  await Promise.allSettled([tac.catch(failed('tac')), teth.catch(failed('teth')), pair.catch(failed('pair'))]);
}

if (typeof document !== 'undefined' && $('tac-list')) {
  read();
  // read again each minute while the page is in view
  setInterval(() => { if (!document.hidden) read(); }, REFRESH_MS);
}
