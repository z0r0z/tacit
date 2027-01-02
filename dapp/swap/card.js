import { mountMobilePicker } from '/sheet.js?cb=243e0ad1';
import { keccak_256 } from '/vendor/tacit-deps.min.js';
import { DEPOSITS_PAUSED, v1DepositsOpen } from '/deposit-pause.js';
import { makeEvmTradeVenues, _internal as V, MULTICALL3, SPLIT_EXTRA_GAS } from '/evm-trade-venues.js?cb=a71bcd61';
import { UserStopped } from '/trade/wallet.js?cb=de572451';
import { declinedWords } from '/wallet-prompts.js';
import * as WP from '/wallet-prompts.js';
import { rpc as rpcRaw, API, api, esc, fmtUnits, parseUnits, plain, usd, sig, E10, E18, ago } from '/trade/util.js?cb=d4b2bf29';
import { nodeHealth, hedgeDelay } from '/trade/rpc.js';
import * as R from '/swap/route.js?cb=dcef7280';
import { poolSlipBps, netOfFees, floorOf } from '/swap/slip.js?cb=b2233769';
import * as A from '/swap/aggregate.js?cb=5d1deeeb';
import * as SV from '/swap/solvers.js?cb=402d2784';
import { linkName, linkSides } from '/swap/link.js?cb=00bf0557';
import { routeLine } from '/swap/route-name.js?cb=2a0317f3';
import { calmText } from '/relay-outcome.js?cb=ad7c898d';
import * as GR from '/gas-relay.js?cb=0dc734de';
import { checkSnwapCall, SNWAP_EXECUTORS, SAFE_EXECUTOR } from '/zrouter-guard.js';
import { rewardPop } from '/reward-pop.js?cb=6b58b3f5';
import { makePointsNote } from '/points-note.js?cb=a3be3f7f';
import { aprText, readPrecision, readSpot, privateFarms } from '/trade/farm-read.js?cb=e6c499d7';
import { SERVED } from '/evm-pool-tokens.js?cb=16e0e196';
import { netPicker } from '/net-pick.js?cb=9229f173';
import { addrView, addrFlat } from '/address-view.js?cb=58dd4914';
// A yes or no in the page's own sheet (/ask.js), in place of the browser's "tacit.finance says" box. A `confirm` that is not the browser's own (a test's) or a
// place with no page is asked as before and answers at once; in a page the answer is a promise, so callers await it (`whenYes` for a handler that cannot).
const askYes = (text, opts) => {
  const c = globalThis.confirm, native = () => (typeof c === 'function' ? !!c(text) : false);
  if (!globalThis.document?.body || typeof c !== 'function' || !/\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(c))) return native();
  return import('/ask.js?cb=34b00aa3').then((m) => m.ask(text, opts), native);
};
const whenYes = (answer, fn) => { if (answer === true) fn(); else if (answer && typeof answer.then === 'function') answer.then((yes) => { if (yes) fn(); }, () => {}); };

const CHAINLINK = { eth: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419', btc: '0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c' };
const PRECISION_POOL = '0x0155358241411dB868BA714aE7c83A27087e3D6E';
const CETH_ID = R.POOL_ID[R.ZERO];
const now = () => Math.floor(Date.now() / 1000);
const strip = (h) => String(h).replace(/^0x/, '');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const wordAt = (h, i) => BigInt('0x' + (strip(h).slice(i * 64, (i + 1) * 64) || '0'));
const addrWord = (a) => strip(a).toLowerCase().padStart(64, '0');
const lc = (a) => String(a).toLowerCase();

const NODES = ['https://tacit-node-gw.onrender.com/eth', 'https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://1.rpc.thirdweb.com', 'https://eth-mainnet.nodereal.io/v1/1659dfb40aa24bbb8153a677b98064d7'];
// (zQuoter's whole-market scan: our own node refuses it and the keyed public one is over its quota, so the two that run it natively at any gas. The second leaves
// about one scan in six unanswered, so it is the one that backs up the first.)
const SCAN_NODES = ['https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'];
// What a browser says of a read nobody answered ("signal is aborted without reason", "Failed to fetch") is not for a person to read: a read of this card fails in plain words, with those kept beside them. What a
// node answers stays as it came, for the quotes go by some of it, and is put into words where it is shown (`wordsOf`).
const notRead = (cause) => Object.assign(new Error('The chain could not be read just now.'), { unread: true, cause });
let lost = 0;   // (reads no node answered, counted: an empty quote that came with one of them is not an answer of no, and is never said as one)
const rpc = (...a) => rpcRaw(...a).catch((e) => { if (readFail(e) && !/out of gas|gas required/i.test(e.message)) lost++; throw !e?.rpc && readFail(e) ? notRead(e) : e; });
const memory = (() => { try { return localStorage; } catch { return null; } })();
const health = nodeHealth({ store: memory }), scanHealth = nodeHealth({ store: memory, key: 'tacit-rpc-rest-scan-v1', strict: true });
const WALLET_READS = new Set(['eth_call', 'eth_getBalance', 'eth_gasPrice', 'eth_blockNumber', 'eth_getCode', 'eth_getTransactionReceipt']);
const walletNode = {
  id: 'wallet',
  usable: (m, p) => !WP.promptOpen?.() && WALLET_READS.has(m) && typeof W?.prov?.request === 'function' && !W.prov.isWalletConnect && W.prov.chainId === '0x1' && !(m === 'eth_call' && (p[0]?.gas || p[2])),
  send: (m, p) => W.prov.request({ method: m, params: p }),
};
const light = (method, params) => rpc(method, params, [...NODES, walletNode], { health, hedgeMs: hedgeDelay(1000) });
// A balance of nothing lets a record of money go, so two nodes have to say it: one that is far behind says it of what has only just come in.
const surelyNone = (method, params) => Promise.all(NODES.slice(0, 2).map((n) => rpcRaw(method, params, [n]))).then((v) => v.every((x) => BigInt(x) === 0n), () => false);
const heavy = (method, params) => rpc(method, params, SCAN_NODES, { health: scanHealth, hedgeMs: hedgeDelay(800), timeoutMs: 6e3, lastTimeoutMs: 9e3 });
export const ethCall = (to, data, block = 'latest', o = {}) => (o.gas ? heavy : light)('eth_call', [{ to, data, ...(o.from ? { from: o.from } : {}), ...(o.value ? { value: '0x' + BigInt(o.value).toString(16) } : {}), ...(o.gas ? { gas: o.gas } : {}) }, block, ...(o.state ? [o.state] : [])]);
export const batch = async (calls) => V.decAggregate3(await ethCall(MULTICALL3, V.encAggregate3(calls)), calls.length);
const venues = makeEvmTradeVenues({ ethCall, keccak256: keccak_256 });
const standIn = () => '0x' + Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => b.toString(16).padStart(2, '0')).join('');
async function buyQuote(o) {
  const q = await R.quoteEthToToken({ ethCall, ...o });
  if (q) return q;
  try {
    const amt = BigInt(o.amount), b = await A.bestRoute({ ethCall, to: o.to, refundTo: o.to, tokenIn: R.ZERO, tokenOut: o.tokenOut, amountIn: amt, slippageBps: o.slippageBps ?? 50, deadline: o.deadline });
    if (!b || !(b.out > 0n) || !(b.min > 0n) || BigInt(b.value) !== amt) return null;
    return { source: null, feeBps: 0n, amountIn: amt, amountOut: b.out, amountLimit: b.min, callData: b.callData, msgValue: BigInt(b.value), name: b.name, to: o.to, tokenOut: o.tokenOut, deadline: o.deadline, curvePools: b.curvePools || [] };
  } catch { return null; }
}
const within = (p, ms, why) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(why)), ms))]);
const PN = makePointsNote({ read: () => (H.today ? H.today() : fetch('https://api.tacit.finance/leaderboard?day=today&limit=1', { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null))) });
const noteOf = (x, q) => [x.note, ptsTag(rowPts(x, q))].filter(Boolean).join(/class="splitbar"/.test(x.note || '') ? '' : ' · ');
const ghostNote = (k, buy, wei) => {
  const pts = (w) => (buy && ptsFor('zswap', w) ? `<span style="visibility:hidden">${ptsTag({ pts: 100, floor: true })}</span>` : '');
  const note = k === 'split' ? `<span class="splitbar ghost" aria-hidden="true"><span></span></span>${pts((wei || 0n) / 2n)}` : k === 'precision' ? pts(wei || 0n) : '';
  return note ? `<small aria-hidden="true">${note}</small>` : '';
};
// (a gap that reads as nothing at two places says so, not "0.00% less")
const lessOf = (out, top) => { const d = Number(top - out) * 100 / Number(top); return d < 0.005 ? 'about the same' : `${d.toFixed(2)}% less`; };
const PTS_SRC = new Set([0, 1, 3, 4, 8]);
function ptsFor(act, wei) {
  if (!(wei > 0n)) return null;
  const p = H.points?.(act, Number(wei) / 1e18);
  if (p !== undefined) return p?.pts >= 1 ? p : null;
  const n = PN.est(wei, act === 'zswap' ? 'zswapeth' : act === 'wrap' ? 'wrap' : 'evmpooldeposit');
  return n >= 1 ? { pts: n, floor: true } : null;
}
function rowPts(x, q) {
  if (!x || !q) return null;
  if (q.dir === 'ETH_TO_TAC') return ptsFor('zswap', x.k === 'precision' ? q.wei : x.k === 'split' ? x.split?.legs?.[0]?.amountIn : 0n);
  if (x.agg && isEth(lc(x.agg.tokenIn))) return ptsFor('zswap', (x.agg.kind === 'twohop' ? x.agg.legs.slice(0, 1) : x.agg.legs || []).reduce((t, l) => t + (PTS_SRC.has(l.source) ? l.amountIn : 0n), 0n));
  if (x.pin) return ptsFor('wrap', q.ethIn);
  if (x.priv && !x.pout && q.kind === 'private' && isEth(S.pay)) return ptsFor('wrap', q.wei);
  return null;
}
const laterPts = (q, r) => (!q || r?.hop ? null : ptsFor('dev', laterDeposit(q)));
const ptsSaid = (p, word = true) => (p ? `${p.floor ? '' : '≈ '}${Math.round(p.pts).toLocaleString('en-US')}${p.floor ? '+' : ''}${word ? ' points' : ''}` : '');
// An aggregator whose route for a pair would fail is left out of that pair for a while (five minutes, unless said), and of no other.
const AVOID = new Map(), pairOf = (id, pay = S.pay, get = S.get) => `${id} ${lc(pay)}>${lc(get)}`;
const shun = (id, pay, get, ms = 5 * 60e3) => AVOID.set(pairOf(id, pay, get), Date.now() + ms), shunned = (id, pay, get) => AVOID.get(pairOf(id, pay, get)) > Date.now();
// A used-up allowance. KyberSwap gives a browser 4 requests a minute, and its refusal of the next one reaches the page as a dropped connection: three are spent on prices and runs,
// and the fourth is left for the press, which asks it for the transaction. It rests for a minute when it drops one, as any aggregator does that says it is busy (429):
// asked again at once it would only refuse again.
const ASKS = { kyber: 3 }, ASK_LOG = new Map(), RESTS = new Map();
function askable(v) {
  const t = Date.now();
  if (shunned(v.id) || RESTS.get(v.id) > t) return false;
  if (!ASKS[v.id]) return true;
  const recent = (ASK_LOG.get(v.id) || []).filter((x) => t - x < 60e3), room = recent.length < ASKS[v.id];
  ASK_LOG.set(v.id, room ? [...recent, t] : recent);
  return room;
}
const watched = (v) => ({ ...v, price: async (q, signal) => {
  if (RESTS.get(v.id) > Date.now()) return null;
  try { return await v.price(q, signal); }
  catch (e) { if (!signal?.aborted && (ASKS[v.id] || /^busy 429/.test(e?.message))) RESTS.set(v.id, Date.now() + 60e3); throw e; }
} });
// ── what the best routes pay, tried before the press (swap/tried.js) ──
// An aggregator names what it expects, and its route can pay less or not run at all. So those that name more than the best sure route are run against the chain as soon as they are in, as nobody's
// swap, and the list goes by what they paid. What a route paid for each unit it named is kept for its pair (TRIED): the next amount typed starts from an honest figure, and is not run again for
// three minutes.
const TRIES = 3, TRIED = new Map();   // (TRIES: how many at once)
// A figure is sure when it was read from the chain (our own route) or its route was run. `trust`: it could not be run, so what it names is all there is.
const sure = (r) => !r.sv || !!(r.ran || r.trust);
// The best first. One that only names its price does not take the first place from a sure one, unless it names over 1% more: the figure on the card does not jump to a price nobody can have.
function inOrder(rows) {
  rows.sort((a, b) => netOf(b) - netOf(a));
  const i = rows.findIndex(sure);
  if (i > 0 && rows[0].out * 100n <= rows[i].out * 101n) rows.unshift(...rows.splice(i, 1));
  rows.forEach((x, j) => { x.best = j === 0; });
  return rows;
}
let TR = null;
const trialsLoad = () => (TR ||= import('/swap/tried.js?cb=7b2f3c95').then((m) => m.makeTrials({ ethCall, batch: async (calls, o) => V.decAggregate3(await ethCall(MULTICALL3, V.encAggregate3(calls), 'latest', o), calls.length), keccak: keccak_256, spender: R.ZROUTER })).catch((e) => { TR = null; throw e; }));
// An aggregator's figure, taken to what its routes for this pair paid when one was last run (for an amount like this one).
function honest(r, sq) {
  const t = r.sv && TRIED.get(pairOf(r.sv.id, sq.tokenIn, sq.tokenOut)), near = (n) => sq.amountIn <= t.wei * n && t.wei <= sq.amountIn * n, age = t ? Date.now() - t.at : 0;
  if (!t || age > 30 * 60e3 || !near(4n)) return r;
  const ran = age < 3 * 60e3 && near(2n);
  return Object.assign(r, { named: r.out, out: (r.out * t.ppm) / 1000000n, ran, note: ran ? 'tested' : '' });
}
// Runs the aggregators of one quote that could be the best: `rows` is that quote's own list, put in order again by `show`. A route that would fail leaves it once another of the same quote has run: a node or a connection in
// trouble fails them all, and says nothing of any. `look()` is called as prices come in; `busy()` is how many runs are still to come back, the first one counted before it starts.
function tryRoutes(rows, sq, { live, show }) {
  const slip = S.slip, asked = new Set(), bad = [], { tokenIn, tokenOut, amountIn } = sq;
  let ready = false, runs = false, control = false, out = 0;
  const one = async (r) => {
    const t = await trialsLoad(), v = SV.solverOf(r.sv.id), f = await SV.firm(v.id, { ...sq, slippageBps: slip }, r.sv.ctx, 6000);
    if (!f) return { fails: 60e3 };
    const said = f.out ?? r.named ?? r.out, minOut = (said * 9n) / 10n;   // (low, to see what it pays: the press holds it to the least shown)
    let why = '';
    const x = await t.run({ tokenIn, amountIn, make: (me) => {
      const c = SV.snwapCall({ tokenIn, tokenOut, amountIn, to: me, minOut, fwd: v.fwd, router: f.router, data: f.data });
      why = checkSnwapCall(c.data, { to: me, tokenIn, tokenOut, amount: amountIn, minOut, executor: v.fwd });
      return why ? null : c;
    } });
    return why || x?.fails ? { fails: 5 * 60e3 } : x?.paid ? { paid: x.paid, said, f } : null;
  };
  const clear = () => { for (const r of bad.splice(0)) { shun(r.sv.id, tokenIn, tokenOut, r.fails); const i = rows.indexOf(r); if (i >= 0 && rows.length > 1 && !(S.hold && S.want === r.k)) rows.splice(i, 1); } };
  // (no aggregator's route has run: our own, read from the chain, says whether any can)
  async function check() {
    const own = rows.find((x) => x.agg);
    if (control || !own) return;
    control = true;
    const x = await trialsLoad().then((t) => t.run({ tokenIn, amountIn, make: () => ({ to: R.ZROUTER, data: own.agg.callData, value: own.agg.value }) })).catch(() => null);
    if (x && !x.fails && live()) { runs = true; clear(); show(); look(); }
  }
  const took = (r, t) => {
    if (t?.paid) TRIED.set(pairOf(r.sv.id, tokenIn, tokenOut), { at: Date.now(), wei: amountIn, ppm: (t.paid * 1000000n) / t.said });
    if (!live()) return;
    if (t?.paid) { runs = true; Object.assign(r, { named: t.said, out: t.paid, ran: true, note: 'tested', firm: { f: t.f, at: now(), slip } }); }
    else if (t) bad.push(Object.assign(r, { fails: t.fails, note: '' }));
    else Object.assign(r, { trust: true, note: '' });
    if (runs) clear();
    show(); look();
  };
  function look() {
    if (!ready || !live()) return;
    const byNet = rows.slice().sort((a, b) => netOf(b) - netOf(a)), best = byNet.find(sure), was = out;
    for (const r of byNet) {
      if (out >= TRIES || (best && netOf(r) <= netOf(best))) break;   // (one that names less than a sure route pays cannot be the best)
      if (sure(r) || asked.has(r.k)) continue;
      asked.add(r.k);
      if (!askable(SV.solverOf(r.sv.id))) continue;   // (KyberSwap's few requests a minute: the press keeps one)
      out++; r.note = 'checking…';
      one(r).catch(() => null).then((t) => { out--; took(r, t); });
    }
    if (out > was) show();
    if (bad.length && !runs) check();
  }
  setTimeout(() => { ready = true; look(); if (!out && live() && rows[0] && !sure(rows[0])) show(); }, 600);   // (an amount still being typed is not worth a run)
  if (!isEth(tokenIn)) trialsLoad().then((t) => t.ready(tokenIn)).catch(() => {});
  return { look, busy: () => out + (!ready && rows[0] && !sure(rows[0]) ? 1 : 0) };
}
const poolNet = (q) => netOfFees(q?.impact, q?.pools);
const poolFloor = (x, slip = S.slip, net = 0) => floorOf(x, Math.max(Number(slip) || 0, poolSlipBps(net)));
const BOTH = 'Both pools';
const splitBar = (legs, from) => {
  const [p, t] = legs, sh = Math.round(Number((p.amountIn * 1000n) / (p.amountIn + t.amountIn)) / 10), [a, b] = from === 'TAC' ? ['TAC', 'ETH'] : ['ETH', 'TAC'];
  const seg = (l, cls, name, pct) => `<span class="${cls}" style="flex:${Math.max(pct, 8)}" title="${esc(`${tidy(amtFmt(l.amountIn, 18))} ${a} → ${tidy(amtFmt(l.amountOut, 18))} ${b}`)}"><i><span>${name}</span> ${pct}%</i></span>`;
  return `<span class="splitbar" role="img" aria-label="${sh}% Precision pool, ${100 - sh}% Tacit pool">${seg(p, 'pp', 'Precision', sh)}${seg(t, 'tp', 'Tacit', 100 - sh)}</span>`;
};
// each outside venue's own mark, by the name its quote starts with; a venue with none here shows its name alone
const VENUE_MARK = { '0x': '0x', '1inch': '1inch', ParaSwap: 'paraswap', KyberSwap: 'kyber', OKX: 'okx', Enso: 'enso', Uniswap: 'uniswap', Sushi: 'sushi', Curve: 'curve', Lido: 'lido' };
const venueMark = (name) => { const f = VENUE_MARK[String(name).split(' ')[0]]; return f ? `<img class="vm" src="/swap/logos/venues/${f}.png" alt="" width="16" height="16" decoding="async">` : ''; };
const routeCell = (text, r) => (r?.legs && text.includes(BOTH) ? htmlVal(esc(text).replace(BOTH, splitBar(r.legs, r.legsFrom))) : venueMark(text) ? htmlVal(venueMark(text) + esc(text)) : text);
const TAC_MARK = '<svg class="tk xs" aria-hidden="true"><use href="#tk-tac"/></svg>';
const ptsTag = (p, word = true) => (p ? `<span class="pt">${TAC_MARK}${ptsSaid(p, word)}</span>` : '');
const reward = (p) => { if (p?.pts >= 1) rewardPop($('#go'), { pts: p.pts }); return true; };
const txLink = (h) => `<a href="https://etherscan.io/tx/${esc(h)}" target="_blank" rel="noopener noreferrer">${esc(h.slice(0, 10))}…↗</a>`;

const TETH = { sym: 'tETH', name: 'Ether, private', addr: 'teth', dec: 18, icon: 'teth', priv: true };
const CUSTOM_KEY = 'tacit-swap-tokens-v1';
const S = {
  toTacit: null, toTacitBad: '', toTacitBusy: false, toName: null, toBusy: false,
  inP: false, outP: false, btc: false, atomic: false, at: { pay: null, get: null }, mk: null, mq: null, pay: lc(R.ZERO), get: lc(R.TAC), amt: '', slip: 50, pick: null, hold: false, q: null, seq: 0, busy: false, ack: false,
  custom: [], bal: {}, px: {}, gasPrice: null, chainT: 0, chainAt: 0, farms: null, lastBuy: null, note: '', ackKey: '', to: null, toOpen: false, toBad: '', ammRoute: null,
};
let ROOT = null, H = {}, wallet = null, W = {};
const paced = (k) => { try { H.pace?.(k); } catch { } };
const $ = (s) => ROOT.querySelector(s);
const setHtml = (el, h) => { if (el.__h !== h) { el.__h = h; el.innerHTML = h; } };
const changed = () => H.onChange?.();
const RECENT_KEY = 'tacit-swap-recent-v1';
let RECENT = [];
try { RECENT = (JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') || []).filter((r) => /^0x[0-9a-f]{64}$/.test(r?.h) && Number.isFinite(r.t) && typeof r.s === 'string').slice(0, 8); } catch { }
function remember(h, s) {
  RECENT = [{ h, s: s.slice(0, 120), t: now() }, ...RECENT.filter((r) => r.h !== h)].slice(0, 8);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(RECENT)); } catch { }
}
function paintRecent() {
  if (!$('#recent')) return;
  $('#recent').hidden = !RECENT.length;
  $('#recent-l').innerHTML = RECENT.map((r) => `<li><a href="https://etherscan.io/tx/${esc(r.h)}" target="_blank" rel="noopener noreferrer">${esc(r.s)}</a><time>${esc(ago(r.t))}</time></li>`).join('');
}
const SLIP_KEY = 'tacit-swap-slip-v1';
try { const v = Number(localStorage.getItem(SLIP_KEY)); if ([10, 50, 100, 300].includes(v)) S.slip = v; } catch { }
try { S.custom = (JSON.parse(localStorage.getItem(CUSTOM_KEY) || '[]') || []).filter((t) => /^0x[0-9a-f]{40}$/.test(t?.addr) && Number.isInteger(t.dec)).slice(0, 20); } catch { }
const SPX_SEED = document.documentElement.dataset.page === 'spx' ? { sym: 'SPX', name: 'SPX6900', addr: '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c', dec: 8 } : null;
const TL = { rows: SPX_SEED ? [SPX_SEED] : [], at: 0, p: null };
const SKIP = new Set(['0xae7ab96520de3a18e5e111b5eaab095312d7fe84']);
const LOGO = SPX_SEED ? { [SPX_SEED.addr]: `/swap/logos/${SPX_SEED.addr}.webp` } : {};
const okLogo = (l) => (typeof l === 'string' && /^data:image\/(svg\+xml|png);base64,[A-Za-z0-9+/=]+$/.test(l) && l.length < 40000 ? l : null);
function takeList(rows, uni = [], extra = []) {
  const out = [], have = new Set();
  for (const o of rows || []) {
    const a = lc(o?.a || ''), logo = okLogo(o?.l);
    if (!/^0x[0-9a-f]{40}$/.test(a)) continue;
    if (logo && (o.c === 1 || o.c === 0)) LOGO[a] ||= logo;
    if (o.c !== 1 || o.p !== 'ERC-20' || !o.v || SKIP.has(a) || !Number.isInteger(o.d) || o.d > 36) continue;
    out.push({ sym: String(o.s || '?').slice(0, 12), name: String(o.n || '').slice(0, 40), addr: a, dec: o.d }); have.add(a);
  }
  for (const o of uni || []) {
    const a = lc(o?.a || '');
    if (!/^0x[0-9a-f]{40}$/.test(a) || have.has(a) || SKIP.has(a) || !Number.isInteger(o.d) || o.d > 36) continue;
    if (o.l === 1) LOGO[a] ||= `/swap/logos/${a}.webp`;
    out.push({ sym: String(o.s || '?').slice(0, 12), name: String(o.n || '').slice(0, 40), addr: a, dec: o.d, uni: true }); have.add(a);
  }
  for (const o of extra || []) {
    const a = lc(o?.a || ''), logo = okLogo(o?.l);
    if (!/^0x[0-9a-f]{40}$/.test(a) || SKIP.has(a) || !Number.isInteger(o.d) || o.d > 36) continue;
    if (logo) LOGO[a] = logo;
    if (have.has(a)) continue;
    out.push({ sym: String(o.s || '?').slice(0, 12), name: String(o.n || '').slice(0, 40), addr: a, dec: o.d, extra: true }); have.add(a);
  }
  if (SPX_SEED && !have.has(SPX_SEED.addr)) out.push(SPX_SEED);
  TL.rows = out;
}
try { localStorage.removeItem('tacit-swap-list-v1'); } catch { }
async function checkAmmRoute() {
  const v = await R.ammRouteLive({ ethCall }).catch(() => null);
  if (v == null || v === S.ammRoute) return;
  const was = `${S.pay}>${S.get}:${kindOf(S.pay, S.get)}`;
  S.ammRoute = v;
  if (S.busy) return;
  fit('pay'); paint();
  if ((S.q || HOP.on) && `${S.pay}>${S.get}:${kindOf(S.pay, S.get)}` !== was) requote(true);
}
const listFiles = () => Promise.all([import('/swap/tokens.js?cb=73f33d2c'), import('/swap/uni-tokens.js?cb=866feaad'), import('/swap/extra-tokens.js?cb=733edd29')]);
function loadList() {
  if (TL.at) return Promise.resolve();
  return (TL.p ||= (async () => {
    const [{ LIST }, { UNI }, { EXTRA }] = await listFiles();
    takeList(LIST, UNI, EXTRA); TL.at = Date.now();
    paintSides(); if (W.account) readBalances(false).then(paintSides);
  })().catch(() => {}).finally(() => { TL.p = null; }));
}
let LOGOS = null;
export const tokenLogos = () => (LOGOS ||= listFiles().then(([{ LIST }, { UNI }, { EXTRA }]) => { if (!TL.at) takeList(LIST, UNI, EXTRA); return (a) => LOGO[lc(String(a || ''))] || null; }).catch((e) => { LOGOS = null; throw e; }));
// A token this page does not list, read at its address: null is Ethereum's own answer that none is there. A read no node answered is made again for as long as it is wanted, a minute at most,
// and then fails as a read: it is never taken for that answer.
async function tokenAt(address, wanted) {
  for (let i = 0, end = Date.now() + 60e3; ; i++) {
    try { return await R.readToken({ ethCall, keccak256: keccak_256, address }); } catch (e) { if (Date.now() > end || !wanted()) throw e; }
    await new Promise((ok) => setTimeout(ok, Math.min(4000, 500 * 2 ** i)));
  }
}
const pooled = (k) => !!SERVED[k];
const tacitPooled = (k) => isEth(k) || tacitKey(k) || pooled(k);
let LISTED = { rows: null, custom: null, list: [], by: new Map() };
const listed = () => {
  if (LISTED.rows !== TL.rows || LISTED.custom !== S.custom) {
    const known = R.TOKENS.map((t) => ({ ...t, addr: lc(t.addr) })), have = new Set(known.map((t) => t.addr));
    const list = [...known, ...TL.rows.filter((t) => !have.has(t.addr) && (have.add(t.addr), true)), ...S.custom.filter((t) => !have.has(t.addr))];
    LISTED = { rows: TL.rows, custom: S.custom, list, by: new Map(list.map((t) => [t.addr, t])) };
  }
  return LISTED.list;
};
const listedAt = (k) => (listed(), LISTED.by.get(k)) || null;
const BALQ = new Set();
const sidePriv = (k) => (k === S.pay ? S.inP : k === S.get ? S.outP : false);
const tokenOf = (k, priv = sidePriv(k)) => { const t = k === 'teth' ? TETH : listedAt(k); return t?.psym && priv ? { ...t, sym: t.psym } : t; };
const nameIs = (t, x) => lc(t.sym) === x || (t.psym && lc(t.psym) === x);
const linkIdOf = (k) => {
  const a = lc(String(k || '')), t = tokenOf(a);
  return t && !t.custom && /^[A-Za-z0-9._-]{1,12}$/.test(t.sym || '') && listed().filter((q) => nameIs(q, lc(t.sym))).length === 1 ? lc(t.sym) : a;
};
const isEth = (k) => k === lc(R.ZERO);
const tacitKey = (k) => R.tacitToken(k);
// Tokens outside the list are named by address. One that a link put on the card is confirmed once before it can be swapped.
const LINKED = new Set(), CONFIRMED = new Set();
const unlisted = (k) => k !== 'teth' && !!listedAt(k)?.custom;
const linkedUnlisted = () => [...new Set([S.pay, S.get])].filter((k) => unlisted(k) && (LINKED.has(k) || LINKED.has(lc(listedAt(k).sym))));
const unconfirmed = () => linkedUnlisted().some((k) => !CONFIRMED.has(k));
const POOLID = (k) => (k === 'teth' ? CETH_ID : R.POOL_ID[Object.keys(R.POOL_ID).find((a) => lc(a) === k)]);

const LT_POOL = '0x000000c2A20657CE25f2Ba99737933D031AFBEE9', LT_ROUTER = '0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5', LT_ZAP = '0x0000008EbBF2323f95c4fBc18254f3D65C53998c';
const NOT_A_WALLET = new Set([LT_POOL, LT_ROUTER, LT_ZAP, R.ZERO, R.TAC, R.CUSD, R.CBTC, R.WETH, R.ZROUTER, R.ZQUOTER, R.PERMIT2, R.PRECISION_ROUTE, R.PRECISION_GUARD, R.TACIT_AMM, R.TACIT_AMM_ROUTE, R.CONF_ROUTER, PRECISION_POOL, MULTICALL3, SAFE_EXECUTOR, ...Object.keys(SNWAP_EXECUTORS)].map(lc));
const checksum = (a) => {
  const body = lc(a).slice(2), h = Array.from(keccak_256(new TextEncoder().encode(body)), (x) => x.toString(16).padStart(2, '0')).join('');
  return '0x' + [...body].map((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
};
function recipientOf(text) {
  const t = String(text || '').trim();
  if (!t) return { addr: null, bad: '' };
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) return { addr: null, bad: 'Paste a full 0x address.' };
  if (/[a-f]/.test(t.slice(2)) && /[A-F]/.test(t.slice(2)) && t !== checksum(t)) return { addr: null, bad: 'The capitals do not match this address’s checksum. Check it.' };
  if (NOT_A_WALLET.has(lc(t)) || listed().some((x) => lc(x.addr) === lc(t))) return { addr: null, bad: 'That is a contract this swap uses. Send to a wallet.' };
  return { addr: lc(t), bad: '' };
}
const shortAddr = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const tokenAddrShort = (a) => { const c = checksum(a); return `${c.slice(0, 8)}…${c.slice(-6)}`; };
const who = (a) => (a && S.toName && S.toName.addr === lc(a) ? S.toName.name : shortAddr(a));
const shortAddrH = (a) => addrView(a, 4, 6);
const whoH = (a) => (a && S.toName && S.toName.addr === lc(a) ? esc(S.toName.name) : shortAddrH(a));
const htmlVal = (html) => ({ html });
const cell = (v) => (v && v.html != null ? v.html : esc(v));
const isName = (t) => /^[^\s/@]+\.(eth|wei|gwei)$/i.test(t);
// A name typed is looked up over the private route, as a wallet's other reads are: the nodes that read this wallet's balance are not told where its money may go.
// Each of the three readers is answered from nodes of its own (`voice`), and two have to agree. A route that is down fails the lookup, which is made afresh when asked again:
// the name is never given to a node in the open (`sensitive`).
let namesP = null;
const names = () => (namesP ||= Promise.all([import('/confidential-names.js?cb=5a3ba07b'), import('/vendor/tacit-deps.min.js'), import('/private-route.js?cb=53826a94')]).then(([n, d, p]) => {
  const rpcs = n.MAINNET_RPCS.slice(0, 3), by = rpcs.map((_, i) => p.walletRpcFetch(1, { voice: i + 1, sensitive: () => true }));
  return n.makeConfidentialNames({ call: n.makeMainnetCall({ rpcs, fetchImpl: (u, i) => by[rpcs.indexOf(u)](u, i) }), secp: d.secp, keccak256: d.keccak_256 });
}).catch((e) => { namesP = null; throw e; }));
const tacitName = (t) => t.name || `tacit1…${String(t.pubHex).slice(-6)}`;
const recipient = () => (S.to && !S.inP && !S.outP && lc(S.to) !== lc(W.account || '') ? S.to : null);
const outTo = () => (kindOf(S.pay, S.get) === 'pout' ? S.to || (W.account ? lc(W.account) : null) : null);

const POOL_COINS = ['teth', lc(R.TAC), lc(R.CUSD), lc(R.CBTC)];
const ownPool = (k) => (typeof k === 'string' && /^0x[0-9a-f]{40}$/.test(k) && !POOL_COINS.includes(k) && H.moves?.poolCoin ? H.moves.poolCoin(k) : null);
const inPool = (k) => POOL_COINS.includes(k) || !!ownPool(k);
const scOf = (k) => { const o = ownPool(k); return o ? BigInt(o.scale) : E10; };
const pdOf = (k) => ownPool(k)?.tdec ?? 8;
const isListed = (k) => !!listedAt(k);
function kindOf(pay, get, inP = S.inP, outP = S.outP) {
  if (arguments.length < 3 && (S.at.pay || S.at.get)) return null;
  if (inP && outP) return inPool(pay) && inPool(get) && pay !== get ? 'private' : null;
  if (outP) {
    if (v1Shut()) return null;
    if (FLOW === 'shield' && isEth(pay) && get !== 'teth' && zapAble(get)) return 'zap';
    if (!inPool(get)) return null;
    if (isEth(pay)) return 'private';
    return isListed(pay) && !tacitKey(pay) && pay !== lc(R.WETH) && FLOW !== 'shield' ? 'pin' : null;
  }
  if (inP) return inPool(pay) && (isEth(get) || (isListed(get) && !tacitKey(get) && get !== lc(R.WETH))) ? 'pout' : null;
  if (pay === get || get === 'teth' || pay === 'teth') return null;
  if ((isEth(pay) && get === lc(R.TAC)) || (isEth(get) && pay === lc(R.TAC))) return 'tac';
  if ((isEth(pay) && (get === lc(R.CUSD) || get === lc(R.CBTC))) || (isEth(get) && (pay === lc(R.CUSD) || pay === lc(R.CBTC)))) return 'amm';
  const tin = tacitKey(pay), tout = tacitKey(get);
  if (get === lc(R.TAC) && !tin) return 'any';
  if (tin && !tout) return isListed(get) ? 'out' : null;
  if (!tin && tout) return pay !== lc(R.WETH) && (get === lc(R.CUSD) || get === lc(R.CBTC)) && S.ammRoute === true ? 'in' : null;
  const wrapPair = [pay, get].every((k) => isEth(k) || k === lc(R.WETH));
  return isListed(pay) && isListed(get) && !wrapPair && !(tin && tout) ? 'agg' : null;
}
const outRoute = (k) => (inPool(k) ? 'pool' : S.inP ? (kindOf(S.pay, k, true, false) === 'pout' ? 'out' : null) : !isEth(k) && laterPair(kindOf(S.pay, k, false, false), S.pay, k) ? 'later' : null);
const hidden = () => LATER.on && !S.inP && !S.outP && !inPool(S.get) && outRoute(S.get) === 'later';
const getPriv = () => S.outP || hidden();

const moving = () => !!H.moves;
const v1Shut = () => !v1DepositsOpen() && !H.moves?.zapTo?.();
let ZAP = null;
const zapAble = (k) => {
  if (!k || isEth(k) || k === 'teth') return false;
  if (H.moves?.zapTo?.() === k) return true;
  const o = H.moves?.only?.(FLOW, 'get');
  return FLOW === 'shield' && ownForm(k) && (!o || o.has(k));
};
const toPick = () => FLOW === 'shield' && moving() && isEth(S.pay) && atOf('pay') === 'wallet';
const payOk = (k) => { const o = H.moves?.only?.(FLOW, 'pay'); return !o || o.has(k); };
const atOf = (side) => S.at[side] || ((side === 'pay' ? S.inP : S.outP) ? 'defi' : 'wallet');
const isPrivAt = (at) => at === 'defi' || at === 'pay' || at === 'chain';
const onChain = () => moving() && !!H.moves.onChain?.();
const sameCoin = (a, b) => a === b || [a, b].every((k) => isEth(k) || k === 'teth');
const native = (pay, pa, get, ga) => ((pa === 'wallet' || pa === 'defi') && (ga === 'wallet' || ga === 'defi') ? kindOf(pay, get, pa === 'defi', ga === 'defi') : null);
const sameMoney = (a, b) => sameCoin(a, b) || (a === lc(R.TAC) && b === lc(R.TAC));
function moveOf(pay = S.pay, pa = atOf('pay'), get = S.get, ga = atOf('get')) {
  if (!moving()) return null;
  const k = H.moves.key(pay, pa, get, ga);
  return k && (sameMoney(pay, get) || !native(pay, pa, get, ga)) ? k : null;
}
const lanePair = (pay, pa, get, ga) => moving() && !!$('#btc') && pa === 'btc' && ga === 'btc' && !sameMoney(pay, get);
const pairOk = (pay, pa, get, ga) => !!(native(pay, pa, get, ga) || moveOf(pay, pa, get, ga) || lanePair(pay, pa, get, ga) || exitOf(pay, pa, get, ga));
const USDC_K = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', USDT_K = '0xdac17f958d2ee523a2206206994597c13d831ec7';
const PAY_COINS = [lc(R.ZERO), USDC_K, USDT_K, lc(R.TAC)];
const WALLET_MARK = '<svg class="pl" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.2h9.6a1.4 1.4 0 0 1 1.4 1.4v6.6a1.4 1.4 0 0 1-1.4 1.4H3.9a1.4 1.4 0 0 1-1.4-1.4V3.6a1.4 1.4 0 0 1 1.4-1.4h7.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="10.6" cy="9" r=".95" fill="currentColor"/></svg>';
const POOL_MARK = '<svg class="pl" viewBox="0 0 16 16" aria-hidden="true"><ellipse cx="8" cy="4.4" rx="5" ry="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3 4.4v3.6c0 1.1 2.2 2 5 2s5-.9 5-2V4.4M3 8v3.6c0 1.1 2.2 2 5 2s5-.9 5-2V8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
const MARK_USE = { pay: 'tk-peth', btc: 'c-btc', chain: 'tk-tac' };
const placeMark = (at) => (at === 'wallet' ? WALLET_MARK : at === 'defi' ? POOL_MARK : MARK_USE[at] ? `<svg class="tk xs" aria-hidden="true"><use href="#${MARK_USE[at]}"/></svg>` : '');
const KIND = { wallet: 'wallet', defi: 'private', pay: 'private', chain: 'private', btc: 'bitcoin' };
const KIND_NAME = { wallet: 'Wallet', private: 'Private', bitcoin: 'Bitcoin' };
const KIND_NOTE = { wallet: 'Public, in your wallet. Swaps use the best public liquidity.', bitcoin: 'TAC and tETH at your Bitcoin address.' };
const KIND_TIP = { wallet: 'Your wallet: public, on Ethereum', bitcoin: 'Bitcoin: TAC and tETH at your Bitcoin address', private: 'Private: tETH, TAC, cUSD and cBTC to swap, farm and borrow with (the DeFi pool), and ETH, USDC, USDT and TAC to pay anyone with (the Pay pool)' };
const PLACE_TIP = { wallet: 'Your wallet: public, on Ethereum', pay: 'Pay pool: ETH, USDC, USDT and TAC held privately, proved on this device and paid out to any address',
  defi: 'DeFi pool: tETH, TAC, cUSD and cBTC held privately, to swap, farm and borrow with', btc: 'Bitcoin: TAC and tETH at your Bitcoin address',
  chain: 'Tacit chain: TAC held privately on its own chain, paid to anyone there' };
const payPool = (k) => PAY_COINS.includes(k);
const exitOut = (pay, get) => (get === pay ? !isEth(pay) : isEth(get) || get === lc(R.TAC) || (isListed(get) && !tacitKey(get) && get !== lc(R.WETH)));
// The Pay pool takes nothing new: what is held there goes out to a wallet, and no swap ends in it.
const payShut = () => !!H.moves?.payShut?.();
const exitOf = (pay = S.pay, pa = atOf('pay'), get = S.get, ga = atOf('get')) => {
  if (ga === 'pay' && payShut()) return null;
  if (moving() && pa === 'wallet' && ga === 'pay' && payPool(get) && !isEth(get) && (isEth(pay) || (isListed(pay) && !tacitKey(pay) && pay !== lc(R.WETH) && pay !== get && (get === USDC_K || get === USDT_K)))) return { pay, get, into: true, wallet: true };
  if (!moving() || pa !== 'pay' || !payPool(pay) || (isEth(pay) && (H.moves.chain ?? 1) !== 1)) return null;
  if (ga === 'pay') return payPool(get) && get !== pay && (!isEth(get) || (H.moves.chain ?? 1) === 1) ? { pay, get, into: true } : null;
  return ga === 'wallet' && exitOut(pay, get) && !moveOf(pay, pa, get, ga) ? { pay, get } : null;
};
const intoPool = () => !!exitOf()?.into;
const exiting = () => !!exitOf();
const PLACES = ['defi', 'wallet', 'pay', 'btc', 'chain'];
const goes = (side, k, at) => PLACES.some((oa) => placeCoins(side === 'pay' ? 'get' : 'pay', oa).some((o) => (side === 'pay' ? pairOk(k, at, o, oa) : pairOk(o, oa, k, at))));
const placed = () => moving() && !!(S.at.pay || S.at.get || moveOf());
const LADDER = { wallet: 0, btc: 0, pay: 1, defi: 1, chain: 2 };
let FLOW = null;
function flowGet(k, at) {
  if (FLOW === 'shield' && at === 'wallet' && isEth(k)) { const z = ZAP && zapAble(ZAP) && tokenOf(ZAP) ? ZAP : H.moves?.zapTo?.(); if (z && tokenOf(z)) return [z, 'defi']; }
  if (FLOW === 'withdraw') {
    if (at === 'chain' && atOf('get') === 'defi' && pairOk(k, at, k, 'defi')) return [k, 'defi'];
    const w = coinAt(k, 'wallet'); return isPrivAt(at) && pairOk(k, at, w, 'wallet') ? [w, 'wallet'] : null;
  }
  if (at === 'defi') return pairOk(k, at, coinAt(k, 'chain'), 'chain') ? [coinAt(k, 'chain'), 'chain'] : null;
  if (at !== 'wallet') return null;
  const cur = isPrivAt(atOf('get')) ? atOf('get') : 'defi';
  for (const h of [cur, ...['defi', 'pay', 'chain'].filter((x) => x !== cur)]) { const g = coinAt(k, h); if (sameMoney(k, g) && pairOk(k, 'wallet', g, h)) return [g, h]; }
  return null;
}
const ownForm = (k) => moving() && isListed(k) && !isEth(k) && !tacitKey(k) && k !== lc(R.WETH) && k !== lc(R.TAC) && !PAY_COINS.includes(k);
const ownHeld = () => (moving() ? (H.moves.poolCoins?.() || []).filter((k) => !POOL_COINS.includes(k)) : []);
function flowFit() { const g = flowGet(S.pay, atOf('pay')); if (!g) return false; setAt('get', g[1]); S.get = g[0]; return true; }
const FLOW_PAIR = { shield: { from: 'ETH', to: 'tETH', private: 'to' }, withdraw: { from: 'tETH', to: 'ETH', private: 'from' } };
function coinAt(k, at) {
  if (at === 'defi') return isEth(k) ? 'teth' : inPool(k) || ownForm(k) ? k : 'teth';
  if (at === 'wallet') return k === 'teth' ? lc(R.ZERO) : k;
  if (at === 'pay') return payPool(k) ? k : lc(R.ZERO);
  if (at === 'chain') return lc(R.TAC);
  return isEth(k) || k === 'teth' ? 'teth' : lc(R.TAC);
}
const chainLive = () => !!H.moves?.chainLive?.();
const placeCoins = (side, at) => (at === 'chain' ? (onChain() ? [lc(R.TAC)] : []) : at === 'pay' ? (side === 'get' && payShut() ? [] : side === 'get' && chainLive() ? PAY_COINS.filter((k) => k !== lc(R.TAC)) : PAY_COINS) : at === 'btc' ? [lc(R.TAC), 'teth'] : at === 'defi' ? POOL_COINS : [lc(R.ZERO), lc(R.TAC)]);
function setAt(side, at) {
  S.at[side] = at === 'pay' || at === 'btc' || at === 'chain' ? at : null;
  if (side === 'pay') S.inP = at === 'defi';
  else { S.outP = at === 'defi'; if (at !== 'wallet') LATER.on = false; }
}
function mend(changed) {
  if (pairOk(S.pay, atOf('pay'), S.get, atOf('get'))) return true;
  const o = changed === 'pay' ? 'get' : 'pay', at = atOf(o), cur = o === 'pay' ? S.pay : S.get, places = [at, ...PLACES.filter((x) => x !== at)];
  const take = (k, a) => { if (!(o === 'pay' ? pairOk(k, a, S.get, atOf('get')) : pairOk(S.pay, atOf('pay'), k, a))) return false; setAt(o, a); if (o === 'pay') S.pay = k; else S.get = k; return true; };
  // On the Swap tab the other side keeps its coin, moved if need be, before it becomes another coin: private ETH picked to buy TAC buys private TAC, not "Withdraw ETH".
  if (!FLOW && places.some((a) => take(coinAt(cur, a), a))) return true;
  return places.some((a) => [coinAt(cur, a), ...placeCoins(o, a)].some((k) => take(k, a)));
}
function setHome(home) {
  if (S.busy || atOf('get') === home) return;
  const was = S.get, wasAt = atOf('get');
  setAt('get', home); S.get = coinAt(was, home);
  if (!pairOk(S.pay, atOf('pay'), S.get, home)) { setAt('get', home === 'pay' ? 'defi' : home === 'defi' ? 'pay' : wasAt); S.get = coinAt(was, atOf('get')); }
  const way = FLOW && (LADDER[atOf('get')] > LADDER[atOf('pay')] ? 'shield' : 'withdraw');
  if (way && way !== FLOW && !((DEPOSITS_PAUSED || v1Shut()) && way === 'shield')) { setFlowNow(way); H.onFlow?.(way); }
  S.amt = fitAmt(S.amt);
  S.q = null; S.mq = null; changed(); paint(); requote(true);
}
const CHAIN_MARK = { 1: 'c-eth', 8453: 'c-base', 4663: 'c-rh' }, CHAIN_NAME = { 4663: 'Robinhood Chain' };
function chainMarks(cs) {
  if (!cs.every((c) => CHAIN_MARK[c.id])) return `${cs.length} chains`;
  const names = esc(cs.map((c) => CHAIN_NAME[c.id] || c.name).join(', '));
  return `<span class="cm" role="img" aria-label="${names}" title="${names}">${cs.map((c) => `<svg class="tk" aria-hidden="true"><use href="#${CHAIN_MARK[c.id]}"/></svg>`).join('')}</span>`;
}
let HOMES_OPEN = false;
function homesHtml() {
  if (takesOut()) return outHtml(atOf('pay'));
  if (!moving() || !isPrivAt(atOf('get'))) return '';
  const pa = atOf('pay'), eth = isEth(S.get) || S.get === 'teth', tac = S.get === lc(R.TAC);
  if (!eth && !tac) return '';
  const dk = eth ? 'teth' : lc(R.TAC), pk = eth ? lc(R.ZERO) : lc(R.TAC);
  const ch = tac && pairOk(S.pay, pa, lc(R.TAC), 'chain');
  const noPay = payShut() || (tac && chainLive());
  if (!pairOk(S.pay, pa, dk, 'defi') || (!noPay && !pairOk(S.pay, pa, pk, 'pay')) || (noPay && !ch)) return '';
  const at = atOf('get'), cs = eth ? H.moves.chains?.() || [] : [], where = cs.length > 1 ? chainMarks(cs) : 'Ethereum';
  const wei = isEth(S.pay) && pa === 'wallet' ? parseUnits(S.amt, 18) || 0n : null;
  const cue = (act) => { const p = wei == null ? null : ptsFor(act, wei > 0n ? wei : 10n ** 18n); return `<span class="ra">${p ? `<span>${ptsTag(p, false)}</span><small>${wei > 0n ? 'points' : 'points/ETH'}</small>` : ''}</span>`; };
  const open = HOMES_OPEN || ch;
  const row = (home, t, sub, icon, act) => `<button type="button" role="radio" class="c${open ? '' : ' one'}" data-home="${home}" aria-checked="${String(at === home)}" tabindex="${at === home ? 0 : -1}"><svg class="tk" aria-hidden="true"><use href="#tk-${icon}"/></svg><span class="rt"><b>${t}</b><small>${sub}</small></span>${cue(act)}${open ? '<span class="rd" aria-hidden="true"></span>' : ''}</button>`;
  const defi = row('defi', 'Swap, farm, borrow', 'DeFi pool', eth ? 'teth' : 'tac', 'wrap'), pay = noPay ? '' : row('pay', 'Pay anyone', `Pay pool · ${where}`, eth ? 'peth' : 'tac', 'dev');
  const chain = ch ? row('chain', 'Fast private TAC', 'Tacit chain · earns from fees, sends about a cent', 'tac', null) : '';
  if (!open) return `<div class="rows-h"><span>Use it to</span><span class="chg" aria-hidden="true">Change</span></div>${at === 'pay' && pay ? pay : at === 'chain' ? chain : defi}`;
  return `<div class="rows-h"${HOMES_OPEN ? '' : ' data-open="1"'}><span>Use it to</span></div>${defi}${chain}${pay}`;
}
const takesOut = () => {
  if (!moving() || !FLOW) return false;
  const at = atOf('pay'), k = S.pay;
  if (at === 'chain') return FLOW === 'withdraw' && pairOk(k, 'chain', k, 'defi');
  return at === 'defi' && k === lc(R.TAC) && pairOk(k, 'defi', k, 'chain') && pairOk(k, 'defi', k, 'wallet');
};
function outHtml(from) {
  const at = atOf('get');
  const row = (home, t, sub) => `<button type="button" role="radio" class="c" data-home="${home}" aria-checked="${String(at === home)}" tabindex="${at === home ? 0 : -1}"><svg class="tk" aria-hidden="true"><use href="#tk-tac"/></svg><span class="rt"><b>${t}</b><small>${sub}</small></span><span class="ra"></span><span class="rd" aria-hidden="true"></span></button>`;
  const wallet = row('wallet', 'To your wallet', 'public TAC on Ethereum');
  const other = from === 'chain' ? row('defi', 'Swap, farm, borrow', 'DeFi pool') : row('chain', 'Fast private TAC', 'Tacit chain · earns from fees, sends about a cent');
  return `<div class="rows-h" data-open="1"><span>Take it to</span></div>${wallet}${other}`;
}
function chainHtml() {
  if (!moving() || !((atOf('pay') === 'pay' && isEth(S.pay)) || (atOf('get') === 'pay' && isEth(S.get))) || !H.moves.chains) return '';
  const cs = H.moves.chains();
  return cs.length > 1 ? `Pay pool on <select id="chain-sel" aria-label="The Pay pool’s chain">${cs.map((c) => `<option value="${c.id}" data-mark="${CHAIN_MARK[c.id] || 'c-eth'}"${c.id === H.moves.chain ? ' selected' : ''}>${esc(CHAIN_NAME[c.id] || c.name)}</option>`).join('')}</select>` : '';
}
function paintMove() {
  const q = S.mq || {}, out = $('#out'), rc = $('#rcpt'), go = $('#go');
  if (!q.busy && (!!q.fixed !== $('#amt').readOnly || (q.fixed && $('#amt').placeholder !== (q.all ? 'All' : '—')))) paintSides();
  out.classList.toggle('busy', !!q.busy);
  if (!q.busy) { const v = q.out == null ? null : String(q.out); out.textContent = v ?? '0'; out.classList.toggle('ph', v == null || v === '—'); out.classList.toggle('word', v != null && v !== '—' && !/^[\d.,]+$/.test(v)); }
  fitSize(out);
  const n = !q.busy && /^[\d.,]+$/.test(String(q.out ?? '')) ? parseUnits(String(q.out).replace(/,/g, ''), tokenOf(S.get)?.dec ?? 18) : null, v = n ? usdOf(S.get, n) : null;
  $('#get-usd').textContent = v != null ? `≈ ${usd(v)}` : '';
  $('#rows').hidden = true; $('#later').hidden = true; $('#ackbox').innerHTML = ''; $('#ackbox').dataset.k = '';
  const lines = (q.rc || []).filter(Boolean);
  rc.hidden = !lines.length || (!S.amt && !q.fixed); rc.classList.toggle('stale', !!q.busy);
  rc.innerHTML = lines.map(([k, v, c, t]) => `<div${t ? ` title="${esc(t)}"` : ''}><dt>${k === 'TAC points' ? TAC_MARK : ''}${esc(k)}</dt><dd class="${c || ''}">${cell(v)}</dd></div>`).join('');
  const need = !q.free && !parseUnits(S.amt, S.inP ? pdOf(S.pay) : Math.min(8, tokenOf(S.pay)?.dec ?? 8));
  go.textContent = S.busy ? 'Working…' : need ? 'Enter an amount' : q.busy && !q.go ? 'Reading…' : q.go || 'Continue';
  go.disabled = S.busy || need || !!q.busy || !!q.failed || !!q.early;
  go.className = `go${isPrivAt(atOf('get')) ? ' priv' : ''}`;
  if (!S.busy) say(q.line ? `<span class="${q.warn ? 'warn' : ''}">${esc(q.line)}</span>` : '');
}
function clearTo() { S.toAsked = false; S.to = null; S.toBad = ''; S.toName = null; S.toBusy = false; S.toTacit = null; S.toTacitBad = ''; S.toTacitBusy = false; S.toOpen = false; $('#to-in').value = ''; HOP.to = ''; }
function fit(changed) {
  if (kindOf(S.pay, S.get)) return;
  if (placed()) { mend(changed); return; }
  if (changed === 'pay') S.get = S.outP ? (S.pay === 'teth' || isEth(S.pay) ? lc(R.TAC) : 'teth') : S.inP ? lc(R.ZERO) : isEth(S.pay) ? lc(R.TAC) : tacitKey(S.pay) ? lc(R.ZERO) : lc(R.TAC);
  else S.pay = S.inP ? (S.get === 'teth' ? lc(R.TAC) : 'teth') : S.outP ? lc(R.ZERO) : isEth(S.get) || !tacitKey(S.get) ? lc(R.TAC) : lc(R.ZERO);
  if (!kindOf(S.pay, S.get)) { S.pay = S.inP ? 'teth' : lc(R.ZERO); S.get = S.outP ? (S.pay === 'teth' ? lc(R.TAC) : 'teth') : S.inP ? lc(R.ZERO) : lc(R.TAC); }
}
function pickAt(side, at, k) {
  if (S.busy) return;
  if (moving()) { choose(side, `@${at}:${k}`); return; }
  if (at === atOf(side)) { choose(side, k); return; }
  const was = side === 'pay' ? S.pay : S.get, amt = S.amt;
  if (side === 'get') clearTo();
  keepAmt(() => { setAt(side, at); if (side === 'pay') S.pay = k; else S.get = k; fit(side === 'pay' ? 'get' : 'pay'); });
  if (side === 'pay' && sameCoin(was, k)) S.amt = amt;
  if (at === 'defi') { warmPrivate(); farmsSoon(); privUp(); }
  S.amt = fitAmt(S.amt); S.q = null; S.pick = null; S.hold = false; S.ack = false; changed(); paint(); requote(true);
}

const SPRITE = new Set(['tac', 'teth', 'cbtc', 'cusd', 'btc', 'eth', 'peth']);
function coin(t, cls = '', later = false) {
  if (!t) return '';
  if (t.pvt) cls += ' pvt';
  return SPRITE.has(t.icon) ? `<svg class="tk ${cls}" aria-hidden="true"><use href="#tk-${t.icon}"/></svg>` : !t.custom && LOGO[t.addr] ? `<img class="tk ${cls}" ${later && LOGO[t.addr][0] === '/' ? 'data-src' : 'src'}="${LOGO[t.addr]}" alt="" aria-hidden="true" decoding="async">` : letter(t, cls);
}
const TINT = { USDC: '#2775CA', USDT: '#26A17B', DAI: '#F5AC37', wstETH: '#00A3FF', WETH: '#627EEA' };
function letter(t, cls) { return `<span class="tk letter ${cls}" style="--c:${(!t.custom && TINT[t.sym]) || '#8F8979'}" aria-hidden="true">${t.custom ? '?' : esc((t.sym || '?').replace(/^w(?=[A-Z])/, '').slice(0, 1).toUpperCase())}</span>`; }
const placesOf = (v, dec) => { const n = Number(v) / 10 ** dec; return Math.min(n >= 1000 ? 2 : n >= 1 ? 4 : n >= 0.01 ? 6 : 8, dec); };   // (the decimals an amount is written with)
function amtFmt(v, dec) { return fmtUnits(v, dec, placesOf(v, dec)); }
const tidy = (s) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
// Amounts one under the other (the routes of a swap): as many decimals in each as in the longest, so that their points line up. A zero is put back only where the amount was read that far.
function amtCol(vs, dec) {
  const figs = vs.map((v) => tidy(amtFmt(v, dec))), len = (t) => (t.split('.')[1] || '').length, most = Math.max(0, ...figs.map(len));
  return figs.map((t, i) => { const add = Math.min(most, placesOf(vs[i], dec)) - len(t); return add > 0 ? `${t}${t.includes('.') ? '' : '.'}${'0'.repeat(add)}` : t; });
}
function balFmt(v, dec) {
  const n = Number(v) / 10 ** dec;
  return n > 0 && n < 1 ? tidy(fmtUnits(v, dec, Math.min(Math.max(4, Math.ceil(-Math.log10(n)) + 3), 8, dec))) : amtFmt(v, dec);
}
const poolUnits = () => S.inP || (S.outP && isEth(S.pay));
const tacSwap = () => isEth(S.pay) && S.get === lc(R.TAC);
const tacUnits = () => tacSwap() && (exiting() || laterOn(kindOf(S.pay, S.get)));
const alignTac = (w) => w - (w % R.UNIT);
const fitAmt = (s, on = poolUnits() || tacUnits()) => (on ? String(s).replace(/([.,]\d{8})\d+$/, '$1') : s);
const gasKeep = () => (S.gasPrice || 3n * 10n ** 9n) * 400000n;
const tipKeep = () => (S.q?.tip != null ? S.q.tip * 2n : 10n ** 15n);
function usdOf(k, wei) {
  const t = tokenOf(k), p = S.px;
  if (!t || wei == null) return null;
  const n = Number(wei) / 10 ** t.dec, is = (sym) => R.TOKENS.some((x) => x.sym === sym && lc(x.addr) === lc(k));
  if (isEth(k) || k === 'teth' || lc(k) === lc(R.WETH)) return p.ethUsd ? n * p.ethUsd : null;
  if (is('wstETH')) return p.ethUsd && p.wstEth ? n * p.wstEth * p.ethUsd : null;
  if (lc(k) === lc(R.CBTC) || is('WBTC')) return p.btcUsd ? n * p.btcUsd : null;
  if (lc(k) === lc(R.CUSD) || is('USDC') || is('USDT') || is('DAI')) return n;
  if (k === lc(R.TAC)) return p.ethUsd && p.perEth ? (n / p.perEth) * p.ethUsd : null;
  return null;
}

async function readPrices() {
  const r = await batch([
    { to: PRECISION_POOL, data: '0x2af1f249' }, { to: CHAINLINK.eth, data: '0xfeaf968c' }, { to: CHAINLINK.btc, data: '0xfeaf968c' }, { to: MULTICALL3, data: '0x0f28c97d' },
    { to: '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', data: '0x035faf82' },
  ]);
  const fresh = (x) => (x && wordAt(x, 3) > BigInt(now() - 6 * 3600) && wordAt(x, 1) > 0n ? Number(wordAt(x, 1)) / 1e8 : null);
  if (r[0]) { const root = Number(wordAt(r[0], 0)) / 1e18; S.px.perEth = root > 0 ? root * root : null; }
  S.px.ethUsd = fresh(r[1]) ?? S.px.ethUsd; S.px.btcUsd = fresh(r[2]) ?? S.px.btcUsd;
  if (r[3]) { S.chainT = Number(wordAt(r[3], 0)); S.chainAt = now(); }
  if (r[4]) S.px.wstEth = Number(wordAt(r[4], 0)) / 1e18;
  if (S.px.ethUsd) H.onPrices?.(S.px);
}
const chainDeadline = (s = 1200) => BigInt(Math.ceil(((S.chainT ? S.chainT + (now() - S.chainAt) : now()) + s) / 60) * 60);
const chainNow = () => Number(chainDeadline(0)) - 60;
let chainP = null;
const chainTime = () => (S.chainT ? Promise.resolve() : (chainP ||= readPrices().catch(() => {}).finally(() => { chainP = null; })));
const gasPrice = (() => { let at = 0, out = null; return () => (S.gasPrice != null && now() - at < 20 ? Promise.resolve(S.gasPrice) : (out ||= (async () => { try { S.gasPrice = BigInt(await light('eth_gasPrice', [])); at = now(); } catch { } return S.gasPrice; })().finally(() => { out = null; }))); })();
const netOf = (r) => { const v = usdOf(S.get, r.out), f = S.gasPrice && S.px.ethUsd ? (Number(r.gas * S.gasPrice) / 1e18) * S.px.ethUsd : null; return v != null && f != null ? v - f : Number(r.out); };
// The best route is the one picked, unless one was picked by hand (`S.want`). The routes come in one after another: until that one is in, the best so far stands in for it, and is not kept for having
// been first.
const pickFrom = (rows) => { S.pick = S.hold && rows?.some((r) => r.k === S.want) ? S.want : rows?.find((r) => r.best)?.k || rows?.[0]?.k || null; };
function rerank(q = S.q) {
  if (q?.kind !== 'agg' || !q.rows || q.rows.length < 2) return;
  inOrder(q.rows);
  pickFrom(q.rows);
}
async function readBalances(fresh = true) {
  const who = W.account;
  if (!who) { S.bal = {}; return; }
  const had = (k) => !fresh && S.balFor === who && k in S.bal;
  const toks = listed().filter((t) => !isEth(t.addr) && (!t.uni || t.addr === S.pay || t.addr === S.get) && !had(t.addr));
  const [eth, r] = await Promise.all([had(lc(R.ZERO)) ? S.bal[lc(R.ZERO)] : light('eth_getBalance', [who, 'latest']).then(BigInt, () => null), toks.length ? batch(toks.map((t) => ({ to: t.addr, data: '0x70a08231' + addrWord(who) }))).catch(() => []) : []]);
  const bal = {};
  if (eth != null) bal[lc(R.ZERO)] = eth;
  toks.forEach((t, i) => { if (r[i]) bal[t.addr] = wordAt(r[i], 0); });
  if (W.account !== who) return;
  if (S.balFor === who) for (const [k, v] of Object.entries(S.bal)) if (!(k in bal) && (!fresh || listedAt(k)?.uni)) bal[k] = v;
  S.bal = bal; S.balFor = who;
  relayLiveCheck();
}

const live = (t) => { $('#sw-live').textContent = t; };
const say = (h, cls = '', stick = false) => {
  if (stick) S.note = { h, cls };
  const q = $('#q'); q.className = `q${cls ? ` ${cls}` : ''}`; q.innerHTML = h;
  if (stick || S.busy) try { const r = q.getBoundingClientRect(); if (r.height && r.bottom + 56 > innerHeight && r.top < innerHeight + 300) q.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); } catch { }
};
function walletChanged() { S.bal = {}; LATER.p2 = {}; LATER.dgas = null; LATER.dgasTok = null; if (hopKept()) { paintHopRows(); hopTick(); } hopReady(); paint(); readBalances().then(paint); if (S.q) requote(true); }
let prompts = 0;   // (what a press asked the wallet for before its swap, signatures and approvals: counted)
async function signTyped(typed, from) {
  if (lc(W.account || '') !== lc(from)) throw new Error('The wallet’s account changed. Nothing was signed; review it again.');
  await wallet.ensureMainnet();
  prompts++;
  try { return await W.prov.request({ method: 'eth_signTypedData_v4', params: [from, JSON.stringify(typed)] }); } catch (e) {
    if (e?.code === 4001 || /user (rejected|denied)|rejected the request|denied/i.test(e?.message || '')) throw new UserStopped(!!e?.quick);
    throw e;
  }
}

const PREVIEW = '0x0000000000000000000000000000000000000001';
const GAS = { single: 160000n, twohop: 260000n, hybrid: 480000n, tac: 160000n, tacSell: 210000n, split: 290000n, bothSell: 400000n, any: 320000n, amm: 150000n, ammIn: 200000n, out: 340000n, in: 290000n, zap: 700000n, snwap: 380000n };
const picked = (q = S.q) => (q?.rows || []).find((r) => r.k === S.pick) || q?.rows?.find((r) => r.best) || q?.rows?.[0] || null;

function syncMove() {
  const mk = moveOf();
  if (moving() && mk !== S.mk) {
    S.mk = mk; S.mq = null;
    clearTimeout(qTimer);
    for (const el of ROOT.querySelectorAll('#hx-pts, #hx-have')) { el.hidden = true; el.__h = ''; el.textContent = ''; }
    if (mk) clearTo(); else H.moves.idle?.();
  }
  return mk;
}
let qTimer = 0;
// what a node or a network failing looks like: said plainly, never passed on as it came
const readFail = (e) => !!e?.unread || (e?.rpc && !e?.revert) || /answered \d|no result|no RPC|failed to fetch|load failed|network ?error|abort/i.test(String(e?.message || ''));
const wordsOf = (e) => (readFail(e) && !e?.unread ? 'The network gave no answer just now.' : e?.message || String(e));
// (said where the browser itself knows that there is no connection: nothing else needs looking into, and the price is read as it comes back, see `online`)
const offline = () => globalThis.navigator?.onLine === false, OFFLINE = 'You are offline. The price comes back with your connection.';
const errWords = (e) => (!readFail(e) ? wordsOf(e) : offline() ? OFFLINE : 'Could not read the price just now. Trying again shortly.');
function requote(now_ = false, quiet = false) {
  clearTimeout(qTimer);
  if (S.btc || S.atomic) return;
  if (hopDefault()) { changed(); paint(); }
  const mk = syncMove();
  if (mk) {
    const my = ++S.seq;
    S.mq = { ...(S.mq || {}), busy: true }; paintQuote();
    qTimer = setTimeout(() => H.moves.quote(mk, S.amt, (q) => { if (S.mk === mk && my === S.seq) { S.mq = q || {}; paintQuote(); } }), now_ ? 0 : 150);
    return;
  }
  const my = ++S.seq;
  // (the aggregators still being asked about the last amount are let go: their answers are for nobody, and they count against a rate)
  quoteCut.abort(); quoteCut = new AbortController();
  // (a private swap has its own price, paintHop: the public routes are not asked, so no node or aggregator is told this wallet, the address it pays and the amount together)
  if (hopActive()) { S.q = null; paint(); if (now_) hopPrice(true); return; }
  const t = tokenOf(S.pay), wei = parseUnits(S.amt, t?.dec ?? 18);
  if (!wei) { S.q = null; paint(); return; }
  if (exiting()) {
    S.q = { ...(S.q || {}), kind: 'exit', busy: true }; paintQuote();
    qTimer = setTimeout(() => quoteExit(my, wei).catch((e) => { if (my === S.seq) { S.q = { kind: 'exit', err: wordsOf(e), at: now(), fails: (S.q?.fails || 0) + 1 }; paint(); } }), now_ ? 0 : 200);
    return;
  }
  // the same swap read again on its own: what is on screen stays, and stays pressable (a press reads the price again before it sends)
  const held = quiet && S.q && !S.q.err && !S.q.busy && S.q.wei === wei && S.q.rows?.length && (S.q.fails || 0) < 3 ? S.q : null;
  if (held) { qTimer = setTimeout(() => quote(my, wei, held).catch(() => { if (my === S.seq) S.q = { ...held, at: now(), fails: (held.fails || 0) + 1 }; }), 0); return; }
  const was = S.q && !S.q.err && !S.q.busy && S.q.wei ? picked(S.q) : null;
  // (what stands in until the price is in, taken to this amount: the last one, what stood in for it, or what this pair paid a while ago)
  const rate = RATES.get(`${S.pay}>${S.get}`), stand = was?.out ? [was.out, S.q.wei] : S.q?.est != null ? [S.q.est, S.q.estWei] : rate && Date.now() - rate[2] < 600e3 ? rate : null;
  S.q = { ...(S.q || {}), busy: true, est: stand && (stand[0] * wei) / stand[1], estWei: wei }; paintQuote();
  qTimer = setTimeout(() => quote(my, wei).catch((e) => { if (my === S.seq) { S.q = { err: errWords(e), at: now(), fails: (S.q?.fails || 0) + 1 }; paint(); } }), now_ ? 0 : 200);
}
let quoteCut = new AbortController();
const RATES = new Map();   // pair -> [what it paid, for how much, when]
async function quote(my, wei, held = null) {
  const kind = kindOf(S.pay, S.get), pay = tokenOf(S.pay), get = tokenOf(S.get);
  const miss = lost;
  const done = (q) => { if (my !== S.seq) return;
    if (!q.rows?.length && q.why && !q.tiny && lost !== miss) throw notRead();
    // (a quiet refresh waits for every quote and every run, and an empty answer in place of a price is read twice more before it is believed)
    if (held) { if (q.part || q.more) return; if (!q.rows?.length) { S.q = { ...held, at: now(), fails: (held.fails || 0) + 1 }; return; } }
    S.q = { ...q, kind, wei, at: now() }; pickFrom(S.q.rows); const top = picked(S.q); if (top?.out > 0n) RATES.set(`${S.pay}>${S.get}`, [top.out, wei, Date.now()]); const ak = `${S.pay}>${S.get}:${S.amt}:${S.pick}`; if (ak !== S.ackKey) { S.ack = false; S.ackKey = ak; } if (q.part) paintQuote(); else paint(); aheadSoon(); modsSoon(); };
  if (!kind) return done({ none: true });
  const account = W.account || undefined;
  if (laterOn(kind) && !isEth(S.pay) && viaToken()) {
    const lt = await ltLoad(), stand = '0x' + Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => b.toString(16).padStart(2, '0')).join('');
    const r = await within(lt.mod.routeFrom({ ethCall, venues, tokenIn: S.pay, token: isEth(S.get) ? R.ZERO : S.get, amount: wei, to: stand, slippageBps: S.slip, deadline: chainDeadline(1200), gasPrice: gasPrice() }), 25e3, 'zQuoter did not answer in time. Try again.');
    if (!r) return done({ rows: [], why: `No onchain route sells ${pay.sym} for ${get.sym} right now.`, lt: 'hop' });
    return done({ rows: [{ k: 'later', name: `${pay.sym} pool → ${r.name}`, note: '', out: r.out, min: r.min, hop: true, legs: r.legs, legsFrom: 'TAC', gas: GAS.zap, best: true }], lt: 'hop' });
  }
  if (laterOn(kind) && !isEth(S.pay)) {
    const lt = await ltLoad(), v = await within(lt.mod.quoteThrough({ ethCall, venues, pay: S.pay, get: S.get, amountIn: wei, slippageBps: S.slip, deadline: chainDeadline(1200), gasPrice: gasPrice() }), 25e3, 'zQuoter did not answer in time. Try again.');
    if (!v) return done({ rows: [], why: `No onchain route takes ${pay.sym} through the private pool to ${get.sym} right now.`, lt: 'zap' });
    return done({ rows: [{ k: 'later', name: `${v.r0.name} → ETH pool → ${v.r1.name}`, note: '', out: v.r1.out, min: v.r1.min, via: { ...v, spend: (wei * v.ethWei) / v.r0.out }, legs: v.r0.legs || v.r1.legs, legsFrom: v.r0.legs ? 'TAC' : 'ETH', gas: GAS.zap, best: true }], lt: 'zap' });
  }
  if (kind === 'tac' && isEth(S.pay) && laterOn(kind)) {
    const lt = await ltLoad(), w = alignTac(wei);
    const r = w > 0n ? await within(lt.mod.routeOutTac({ venues, amount: w, to: standIn(), slippageBps: S.slip, deadline: chainDeadline(1200), gasPrice: gasPrice() }), 25e3, 'The pools did not answer in time. Try again.') : null;
    if (!r) return done({ rows: [], why: 'No pool can fill this right now.' });
    return done({ rows: [{ k: r.legs ? 'both' : r.name === 'Precision pool' ? 'precision' : 'tacit-amm', name: r.name, note: '', out: r.out, min: r.min, legs: r.legs, legsFrom: 'ETH', gas: r.legs ? GAS.split : GAS.tac, best: true }], dir: 'ETH_TO_TAC' });
  }
  if (kind === 'tac') {
    const dir = isEth(S.pay) ? 'ETH_TO_TAC' : 'TAC_TO_ETH';
    const rt = await venues.route({ dir, amountIn: wei, account, gasPrice: gasPrice() });
    if (!rt.single) return done({ rows: [], why: 'No pool can fill this right now.' });
    const rows = [];
    const ranked = rt.r.ranked || [];
    for (const k of ['precision', 'tacit-amm']) { const v = ranked.find((x) => x.venue === k); if (v) rows.push({ k, name: k === 'precision' ? 'Precision pool' : 'Tacit pool', note: '', out: BigInt(v.amountOut), venue: v, gas: dir === 'ETH_TO_TAC' ? GAS.tac : GAS.tacSell }); }
    if (rt.split) rows.push({ k: 'split', name: BOTH, note: splitBar(rt.split.legs, isEth(S.pay) ? 'ETH' : 'TAC'), out: BigInt(rt.split.amountOut), split: rt.split, gas: dir === 'ETH_TO_TAC' ? GAS.split : GAS.bothSell });
    const best = rt.pick === 'split' ? rows.find((r) => r.k === 'split') : rows.find((r) => r.k === rt.single.venue);
    if (best) best.best = true;
    return done({ rows, dir });
  }
  if (kind === 'amm') {
    const q = await R.quoteAmm({ ethCall, tokenIn: isEth(S.pay) ? R.ZERO : S.pay, tokenOut: isEth(S.get) ? R.ZERO : S.get, amountIn: wei });
    if (!q) return done({ rows: [], why: wei < R.UNIT ? 'Enter a larger amount.' : 'The Tacit pool has no price for this pair right now.', tiny: wei < R.UNIT });
    return done({ rows: [{ k: 'amm', name: 'Tacit pool', note: '', out: q.amountOut, amm: q, gas: isEth(S.pay) ? GAS.amm : GAS.ammIn, best: true }], dust: wei - q.amountIn });
  }
  if (kind === 'any') {
    const q = await within(R.quoteAnyToTac({ ethCall, venues, token: S.pay, amountIn: wei, account: account || '0x0000000000000000000000000000000000000001', slippageBps: S.slip, deadline: chainDeadline(1800), reuse: true }), 15e3, 'zQuoter did not answer in time. Try again.');
    if (!q) return done({ rows: [], why: `No pool trades ${pay.sym} against WETH deeply enough. Swap it for ETH elsewhere first.` });
    const hop = q.hop ? `${q.hop.name}${q.hop.feeBps ? ` ${Number(q.hop.feeBps) / 100}%` : ''}` : null;
    return done({ rows: [{ k: 'any', name: hop ? `${hop} → Precision pool` : 'Precision pool', note: '', out: q.tacOut, any: q, gas: GAS.any, best: true }] });
  }
  if (kind === 'out' || kind === 'in') {
    const who = account || '0x0000000000000000000000000000000000000001', args = { ethCall, amountIn: wei, account: who, to: who, slippageBps: S.slip, deadline: chainDeadline(1800), reuse: true };
    if (kind === 'out') {
      const q = await within(R.quoteTacitToToken({ ...args, venues, tokenIn: S.pay, tokenOut: S.get }), 20e3, 'zQuoter did not answer in time. Try again.');
      if (!q) return done({ rows: [], why: `No pool trades WETH for ${get.sym} deeply enough. Sell ${pay.sym} for ETH, then swap it elsewhere.` });
      const via = q.leg.venue === 'precision' ? 'Precision pool' : 'Tacit pool', hop = q.hop ? `${q.hop.name}${q.hop.feeBps ? ` ${Number(q.hop.feeBps) / 100}%` : ''}` : null;
      return done({ rows: [{ k: 'out', name: hop ? `${via} → ${hop}` : via, note: '', out: q.out, val: q.val, min: q.min, sell: q, gas: GAS.out, best: true }] });
    }
    const q = await within(R.quoteTokenToTacit({ ...args, token: S.pay, tokenOut: S.get }), 20e3, 'zQuoter did not answer in time. Try again.');
    if (!q) return done({ rows: [], why: `No pool trades ${pay.sym} against WETH deeply enough. Swap it for ETH elsewhere first.` });
    const hop = `${q.hop.name}${q.hop.feeBps ? ` ${Number(q.hop.feeBps) / 100}%` : ''}`;
    return done({ rows: [{ k: 'in', name: `${hop} → Tacit pool`, note: '', out: q.out, buy: q, gas: GAS.in, best: true }] });
  }
  if (kind === 'agg') {
    // (a quote names nobody but this wallet: another address to pay goes in at the press, which reads the route again, so the nodes are not told of it while it is typed)
    const cut = quoteCut.signal, hide = laterOn(kind), who = hide || recipient() ? PREVIEW : account || PREVIEW, rows = [], sq = { tokenIn: S.pay, tokenOut: S.get, amountIn: wei, decIn: pay.dec, decOut: get.dec };
    const sols = hide ? [] : SV.SOLVERS.filter(askable).map(watched);
    let left = 1 + sols.length, zerr = null, own = true;
    const since = Date.now();
    gasPrice();
    const put = (r) => { const i = rows.findIndex((x) => x.k === r.k); if (i < 0) rows.push(r); else rows[i] = r; };
    const trial = sols.length ? tryRoutes(rows, sq, { live: () => my === S.seq && !S.busy && !document.hidden, show: () => show() }) : null;
    const show = () => { if (!rows.length || my !== S.seq) return; inOrder(rows);
      // (a nearly empty pool can answer first, far under the market: it is not shown while a better one may still come)
      if (left > 0 && (vsMarket({ wei }, rows[0]) ?? 0) <= GATE) return;
      // (a price nobody has run waits a moment for our own, which is read from the chain: the figure would only fall to it. It stands in meanwhile when nothing else does)
      if (own && !rows.some(sure) && Date.now() - since < 1200) { if (S.q?.busy && S.q.est == null) { Object.assign(S.q, { est: rows[0].out, estWei: wei }); paintQuote(); } return; }
      done({ rows: rows.slice(), more: sols.length ? left + trial.busy() : 0, part: left > 0 }); };
    const settle = (r) => { left--; if (r) put(honest(r, sq)); show(); trial?.look(); };
    if (trial) setTimeout(() => { if (own) show(); }, 1200);
    const zRow = (zq) => ({ k: 'agg', name: zq.name, note: 'onchain', out: zq.out, min: zq.min, agg: zq, gas: GAS[zq.kind] || GAS.split, at: now() });
    await Promise.all([
      within(A.bestRoute({ ethCall, to: who, refundTo: hide ? PREVIEW : account || who, tokenIn: S.pay, tokenOut: S.get, amountIn: wei, slippageBps: S.slip, deadline: chainDeadline(1200), onRoute: (zq) => { put(zRow(zq)); show(); }, quick: true, patience: 2500 }), 20e3, 'zQuoter did not answer in time. Try again.')
        .then((zq) => { own = false; settle(zq ? zRow(zq) : null); }, (e) => { own = false; zerr = e; settle(null); }),
      ...(sols.map((v) => SV.priceOf(v, sq, 3500, cut).then((p) => settle(p ? { k: `sv:${p.id}`, name: p.name, note: '', out: p.out, sv: { id: p.id, ctx: p.ctx }, gas: GAS.snwap } : null)))),
    ]);
    if (rows.length) return;
    if (zerr) throw zerr;
    return done({ rows: [], why: 'No route trades this pair deeply enough right now.' });
  }
  if (kind === 'zap') {
    const who = account || PREVIEW, zq = await within(buyQuote({ to: who, tokenOut: S.get, amount: wei, slippageBps: S.slip, deadline: chainDeadline(1200) }), 20e3, 'zQuoter did not answer in time. Try again.');
    if (!zq) return done({ rows: [], why: `No pool trades ETH for ${get.sym} deeply enough right now.` });
    return done({ rows: [{ k: 'zap', name: `${zq.name} → private ${esc(get.sym)}`, note: '', out: zq.amountOut, min: zq.amountLimit, zap: zq, gas: GAS.split, best: true, at: now() }] });
  }
  if (kind === 'pin') {
    const who = account || PREVIEW, r1 = await within(A.bestRoute({ ethCall, to: who, refundTo: who, tokenIn: S.pay, tokenOut: R.ZERO, amountIn: wei, slippageBps: S.slip, deadline: chainDeadline(1200) }), 20e3, 'zQuoter did not answer in time. Try again.');
    if (!r1) return done({ rows: [], why: `No pool trades ${pay.sym} for ETH deeply enough.` });
    const units = r1.min / E10;
    if (!units) return done({ rows: [], why: 'Enter a larger amount.', tiny: true });
    const q = await privQuote(units, 'eth', 'ETH');
    return done(q.rows?.length ? { ...q, pin: r1, ethIn: units * E10, rows: q.rows.map((x) => ({ ...x, name: `${r1.name} → ${x.name === 'Made private' ? 'private' : x.name}`, pin: true })) } : q);
  }
  const pd = S.inP ? pdOf(S.pay) : 8, units = parseUnits(S.amt, pd);
  if (!units) return done({ rows: [], why: `Enter an amount with at most ${pd} decimal places.` });
  if (kind === 'pout') return done(await quoteOut(units, pay, get));
  return done(await privQuote(units, isEth(S.pay) ? 'eth' : PK[S.pay], pay.sym));
}
const TIERS = [30, 5, 100, 1], TIERS_OF = new Map();
async function bestTier(t, cur, next, amountIn) {
  const known = TIERS_OF.get(`${cur}>${next}`), ask = known && Date.now() - known.at < 600e3 ? known.tiers : TIERS;
  const got = await Promise.all(ask.map((feeBps) => t.quoteRoute({ asset0: cur, amountIn, path: [{ assetNext: next, feeBps }] }).then((r) => r || null, () => undefined)));
  if (ask === TIERS && !got.includes(undefined) && got.some(Boolean)) TIERS_OF.set(`${cur}>${next}`, { at: Date.now(), tiers: TIERS.filter((_, i) => got[i]) });
  return got.filter((r) => r && r.amountOut > 0n).reduce((a, c) => (!a || c.amountOut > a.amountOut ? c : a), null);
}
const OUTR = new Map();
async function outsideRate(k) {
  const had = OUTR.get(k), o = ownPool(k);
  if (had && Date.now() - had.at < 60e3) return had.rate;
  let rate = null;
  try {
    const q = o ? await within(buyQuote({ to: R.CONF_ROUTER, tokenOut: k, amount: 10n ** 16n, slippageBps: 50, deadline: chainDeadline(1800) }), 8e3, 'the market price did not answer') : null;
    if (q?.amountOut > 0n) rate = Number(q.amountOut) / 10 ** o.tdec / 0.01;
  } catch { }
  OUTR.set(k, { at: Date.now(), rate });
  return rate;
}
async function marketGap(inK, outK, spent, out) {
  const ext = [inK, outK].find((k) => k !== 'teth' && ownPool(k));
  if (!ext || ![inK, outK].includes('teth')) return null;
  const rate = await outsideRate(ext);
  if (!(rate > 0)) return null;
  const eth = (k, u) => (k === 'teth' ? Number(u) / 1e8 : Number(u) / 10 ** pdOf(k) / rate), vin = eth(inK, spent), vout = eth(outK, out);
  return vin > 0 && vout > 0 ? { gap: vout / vin - 1, rate } : null;
}
const selfPossible = () => !!H.key?.selfSettle && kindOf(S.pay, S.get) === 'private' && !S.toTacit && !isEth(S.pay) && S.inP;
async function privQuote(units, from, sym) {
  const wallet = from === 'eth' && !S.inP, tipP = wallet ? tipFor(units) : null;
  if (wallet && S.get === 'teth') return { rows: [{ k: 'private', name: 'Made private', note: '', out: units * E10, best: true, priv: true }], fee: null, tip: await tipP };
  const t = await getUx(), to = PK[S.get];
  idsOf(t);
  const id = (k) => (k === 'cbtc' ? String(t.pool.CBTC_ZK_ASSET_ID) : String(t.assetByTicker[POOL_TK[k]]?.assetId || '')).toLowerCase();
  const stops = from === 'eth' || to === 'eth' ? [to] : ['eth', to];
  const selfOk = selfPossible(), f0 = S.self && selfOk ? 0n : await opFee(t, POOL_TK[from], 'route'), fee = stops.length > 1 ? twoDigits((f0 * 14n) / 10n) : f0;
  if (units <= fee * 2n) return { rows: [], why: `Swap more than ${fmtUnits(fee * 2n, pdOf(from), 6)} ${sym}: the relay’s fee is ${fmtUnits(fee, pdOf(from), 6)}.`, whyHtml: selfOk ? ' Or <button class="link" type="button" id="pv-self-on">send it from your own account</button>: no relay fee, and the network fee is yours.' : '', tiny: true };
  const hub = await (async () => {
    let cur = id(from), amt = units - fee, at = from;
    const pools = [];
    for (const k of stops) {
      const next = id(k);
      const best = await bestTier(t, cur, next, amt);
      if (!best) return null;
      const h = best.hops[0], lo = BigInt(cur) <= BigInt(next);
      pools.push({ a: at, b: k, feeBps: Number(h.feeBps), ra: BigInt(lo ? h.reserveAPre : h.reserveBPre), rb: BigInt(lo ? h.reserveBPre : h.reserveAPre) });
      cur = next; amt = best.amountOut; at = k;
    }
    return { pools, amt, fee };
  })();
  let use = hub;
  if (stops.length > 1 && (ownPool(S.pay) || ownPool(S.get)) && units > f0 * 2n) {
    const dbest = await bestTier(t, id(from), id(to), units - f0).catch(() => null);
    if (dbest && (!hub || dbest.amountOut > hub.amt)) {
      const h = dbest.hops[0], lo = BigInt(id(from)) <= BigInt(id(to));
      use = { pools: [{ a: from, b: to, feeBps: Number(h.feeBps), ra: BigInt(lo ? h.reserveAPre : h.reserveBPre), rb: BigInt(lo ? h.reserveBPre : h.reserveAPre) }], amt: dbest.amountOut, fee: f0 };
    }
  }
  if (!use) return stops.length === 1 && from === 'eth' && ownPool(to) ? { rows: [], why: `No pool trades tETH for ${PSYM[to] || 'it'} yet.`, start: to } : { rows: [], why: 'The Tacit pool has no price for this pair right now.' };
  const spent = units - use.fee, hit = R.poolImpact?.(use.pools, spent), mkt = await marketGap(from === 'eth' ? 'teth' : S.pay, S.get, spent, use.amt).catch(() => null);
  return { rows: [{ k: 'private', name: 'Tacit pool', note: '', out: use.amt * scOf(S.get), best: true, priv: true }], fee: use.fee, feeTick: from, pools: use.pools, impact: hit?.impact ?? null, mkt, tip: tipP ? await tipP : null };
}
const ACT_GAS = 450000n;
async function quoteOut(units, pay, get) {
  const t = await getUx(), from = PK[S.pay], eth = isEth(S.get);
  idsOf(t);
  let tUnits = units, fee = null;
  const pools = [];
  if (from !== 'eth') {
    fee = await opFee(t, POOL_TK[from], 'route');
    if (units <= fee * 2n) return { rows: [], why: `Swap more than ${fmtUnits(fee * 2n, pdOf(from), 6)} ${pay.sym}: the relay’s fee is ${fmtUnits(fee, pdOf(from), 6)}.`, tiny: true };
    const cur = IDS[from], next = IDS.eth;
    const best = await bestTier(t, cur, next, units - fee);
    if (!best) return { rows: [], why: 'The Tacit pool has no price for this pair right now.' };
    const h = best.hops[0], lo = BigInt(cur) <= BigInt(next);
    pools.push({ a: from, b: 'eth', feeBps: Number(h.feeBps), ra: BigInt(lo ? h.reserveAPre : h.reserveBPre), rb: BigInt(lo ? h.reserveBPre : h.reserveAPre) });
    tUnits = best.amountOut;
  }
  const gp = eth ? 0n : (await gasPrice()) || 3n * 10n ** 9n;
  const xmin = (await opFee(t, 'cETH', 'unwrap')) + (eth ? 0n : (ACT_GAS * gp * 4n / 3n + E10 - 1n) / E10);
  const { fee: xfee, net } = t.quoteUnwrapFee(tUnits, 'cETH', { minFee: xmin });
  if (net <= 0n) return { rows: [], why: 'Too small to leave the pool: the relay’s fee is more than it.', tiny: true };
  const wei = net * E10, via = from === 'eth' ? '' : 'Tacit pool → ';
  const base = { fee, xfee, xmin, pools, tUnits };
  if (eth) return { ...base, rows: [{ k: 'pout', name: `${via}out of the pool`, out: wei, min: wei, wei, best: true, priv: true, pout: true }] };
  // (a price needs no recipient, so the address being paid is not handed to a public node while it is only being quoted)
  const sale = await within(buyQuote({ to: '0x0000000000000000000000000000000000000001', tokenOut: S.get, amount: wei, slippageBps: S.slip, deadline: chainDeadline(1800) }), 20e3, 'zQuoter did not answer in time. Try again.');
  if (!sale) return { rows: [], why: `No pool trades ETH for ${get.sym} deeply enough.` };
  const venue = `${sale.name}${sale.feeBps ? ` ${Number(sale.feeBps) / 100}%` : ''}`;
  return { ...base, rows: [{ k: 'pout', name: `${via}${venue}`, sale: venue, out: sale.amountOut, min: sale.amountLimit, wei, best: true, priv: true, pout: true }] };
}
const PK = new Proxy({ teth: 'eth', [lc(R.TAC)]: 'tac', [lc(R.CUSD)]: 'cusd', [lc(R.CBTC)]: 'cbtc' }, { get: (o, k) => (k in o ? o[k] : ownPool(k) ? k : undefined) });
const POOL_TK = new Proxy({ eth: 'cETH', tac: 'cTAC', cbtc: 'cBTC', cusd: 'cUSD' }, { get: (o, k) => (k in o ? o[k] : ownPool(k)?.ticker) });
let uxP = null;
const getUx = () => (H.getUx ? H.getUx() : uxP ||= (async () => {
  const [{ makeConfidentialPoolUx }, dep, d] = await Promise.all([import('/confidential-pool-ux.js?cb=d47880b9'), import('/confidential-deployments.js'), import('/vendor/tacit-deps.min.js')]);
  dep.setActiveNetwork('mainnet');
  return makeConfidentialPoolUx({ secp: d.secp, keccak256: d.keccak_256, sha256: d.sha256, network: 'mainnet' });
})().catch((e) => { uxP = null; throw e; }));
const IDS = new Proxy({}, { get: (o, k) => (k in o ? o[k] : ownPool(k)?.id) });
const idsOf = (t) => { for (const k of ['eth', 'tac', 'cusd']) IDS[k] = String(t.assetByTicker[POOL_TK[k]]?.assetId || '').toLowerCase(); IDS.cbtc = String(t.pool.CBTC_ZK_ASSET_ID).toLowerCase(); return IDS; };
const TIPS = new Map();
const tipFor = (units) => {
  const k = String(units), c = TIPS.get(k);
  if (c && Date.now() - c.at < 30e3) return c.p;
  for (const [x, v] of TIPS) if (Date.now() - v.at >= 30e3) TIPS.delete(x);
  const p = import('/teth/read.js?cb=1a651a6e').then((m) => m.wrapQuote(units * E10)).then((x) => x.tip, () => { if (TIPS.get(k)?.p === p) TIPS.delete(k); return null; });
  TIPS.set(k, { p, at: Date.now() });
  return p;
};
const OPFEE = new Map();
const opFee = (t, ticker, op) => {
  const k = `${ticker}:${op}`, c = OPFEE.get(k);
  if (c && Date.now() - c.at < 30e3) return c.p;
  const p = t.quoteOpFee(ticker, op).then(BigInt);
  p.catch(() => { if (OPFEE.get(k)?.p === p) OPFEE.delete(k); });
  OPFEE.set(k, { p, at: Date.now() });
  return p;
};
let warmed = false;
function warmPrivate() {
  if (warmed) return;
  warmed = true;
  H.warm?.();
  document.head.append(Object.assign(document.createElement('link'), { rel: 'preconnect', href: 'https://rpc.mevblocker.io', crossOrigin: '' }));
  getUx().then((t) => opFee(t, 'cETH', 'route')).catch(() => {});
}
const twoDigits = (v) => { if (v <= 0n) return 0n; const d = BigInt(String(v).length); if (d <= 2n) return v; const m = 10n ** (d - 2n); return ((v + m - 1n) / m) * m; };

const spentOf = (q, r) => (r?.via ? r.via.spend : r?.pin ? q.wei : r?.any ? r.any.spend : r?.buy ? r.buy.spend : r?.sell ? r.sell.amountIn : r?.priv && q.fee != null ? q.wei - q.fee * scOf(S.pay) : q.wei);
function vsMarket(q = S.q, r = picked(q)) {
  if (!q || !r) return null;
  const vin = usdOf(S.pay, spentOf(q, r)) ?? (r.any ? usdOf(lc(R.ZERO), r.any.weth) : null), vout = usdOf(S.get, r.val ?? r.out);
  return vin && vout ? vout / vin - 1 : (r.priv && q.mkt?.gap != null ? q.mkt.gap : null);
}
const BAD = -0.03, GATE = -0.1, IMPACT_WARN = 0.03;
const pctText = (f) => `${(f * 100).toFixed(f >= 0.1 ? 1 : 2)}%`;
const CKEY = (pk) => ({ eth: 'teth', tac: lc(R.TAC), cusd: lc(R.CUSD), cbtc: lc(R.CBTC) }[pk] ?? pk);
function poolText(pools) {
  return pools.map((p) => {
    const ka = CKEY(p.a), kb = CKEY(p.b), va = usdOf(ka, BigInt(p.ra) * scOf(ka)), vb = usdOf(kb, BigInt(p.rb) * scOf(kb)), worth = va != null && vb != null ? va + vb : va != null || vb != null ? 2 * (va ?? vb) : null;
    return `${tidy(amtFmt(p.ra, 8))} ${PSYM[p.a]} · ${tidy(amtFmt(p.rb, 8))} ${PSYM[p.b]}${worth != null ? ` · about ${usd(worth)}` : ''}`;
  }).join(' and ');
}

function paint() {
  paintMode(); paintSides(); paintQuote(); paintRecent(); paintNudge(); syncLane();
}
function syncLane() {
  if (!moving() || !$('#btc')) return;
  const on = lanePair(S.pay, atOf('pay'), S.get, atOf('get'));
  if (on === S.btc) return;
  setBtc(on);
  if (on) lane?.pair(S.pay === 'teth' ? 'teth' : 'tac');
  if (on && POOLASK && lane) { POOLASK = false; lane.view('pool'); }
}
const BRIDGED_KEY = 'tacit-bridged-v1';
let BRIDGED = { raw: null, out: [] };
function bridgedWaiting() {
  try {
    const raw = localStorage.getItem(BRIDGED_KEY) || '{}';
    if (raw === BRIDGED.raw) return BRIDGED.out;
    const all = JSON.parse(raw) || {}, out = [];
    for (const held of Object.values(all)) {
      for (const [a, sym] of [['teth', 'tETH'], ['tac', 'TAC']]) {
        const e = held && held[a];
        if (e && Number(e.n) > 0 && /^\d+$/.test(String(e.v)) && BigInt(e.v) > 0n && !out.includes(sym)) out.push(sym);
      }
    }
    BRIDGED = { raw, out };
    return out;
  } catch { return []; }
}
function paintNudge() {
  const b = $('.mode [data-mode="bitcoin"]');
  if (!b) return;
  const w = S.btc ? [] : bridgedWaiting(), t = w.length ? `On Bitcoin: your bridged ${w.join(' and ')} waits there to be moved, then swapped` : 'On Bitcoin';
  b.toggleAttribute('data-nudge', w.length > 0);
  b.title = t; b.setAttribute('aria-label', t);
}
function paintMode() {
  const k = kindOf(S.pay, S.get), slips = (k && k !== 'private' && !(k === 'pout' && isEth(S.get))) || (exiting() && S.pay !== S.get);
  ROOT.classList.toggle('btc', S.btc); if ($('#btc')) $('#btc').hidden = !S.btc; $('.sw-foot').hidden = !slips;
  ROOT.classList.toggle('atom', S.atomic); if ($('#atomic')) $('#atomic').hidden = !S.atomic;
  ROOT.classList.toggle('lane-wait', !!ATOM.waitP);
  ROOT.querySelectorAll('.mode [data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === 'bitcoin' ? S.btc : b.dataset.mode === 'atomic' ? S.atomic : !S.btc && !S.atomic)));
}
const shownAt = (k, at) => { const t = tokenOf(k, at === 'defi'); return at === 'chain' && t ? { ...t, pvt: true } : at === 'pay' && t ? (isEth(k) ? { ...t, icon: 'peth' } : { ...t, pvt: true }) : at === 'defi' && t && (k === lc(R.TAC) || ownForm(k)) ? { ...t, pvt: true } : t; };
let PAYWARM = 0;
// What a running action holds of the balance shown (8 decimals): said beside it, so it does not read as gone.
const goingSay = (k, at) => { const v = H.moves?.inUse?.(k, at) || 0n; return v > 0n ? ` · ${esc(balFmt(v, 8))} in use` : ''; };

function paintSides() {
  ROOT.classList.toggle('buy', toPick());
  let pay = shownAt(S.pay, atOf('pay')), get = shownAt(S.get, atOf('get'));
  if (FLOW === 'shield' && get && pay) get = { ...get, sym: S.get === 'teth' ? 'ETH' : isEth(S.pay) ? get.sym : pay.sym };
  if (FLOW === 'withdraw' && get && pay) pay = { ...pay, sym: get.sym };
  setHtml($('#pay-coin'), `${coin(pay)}${esc(pay.sym)}<span class="car" aria-hidden="true">▾</span>`);
  $('#pay-coin').setAttribute('aria-label', `Pay with ${pay.sym}. Choose another`);
  setHtml($('#get-coin'), `${coin(get)}${esc(get.sym)}<span class="car" aria-hidden="true">▾</span>`);
  $('#get-coin').setAttribute('aria-label', `Get ${get.sym}. Choose another`);
  for (const s of ['pay', 'get']) {
    const el = $(`#${s}-unl`), k = S[s], on = unlisted(k);
    el.hidden = !on;
    setHtml(el, on ? `Unlisted token · <a href="https://etherscan.io/token/${esc(k)}" target="_blank" rel="noopener noreferrer">${esc(tokenAddrShort(k))}↗</a>` : '');
  }
  const payPriv = S.inP, out = (!moveOf() && kindOf(S.pay, S.get) === 'pout') || exiting(), inPriv = S.outP;
  if (out && !S.toAsked && ((exiting() && !intoPool()) || (!S.to && !S.toBad && !W.account && !intoPool()))) { S.toOpen = true; S.toAsked = true; }
  if (!out) S.toAsked = false;
  $('#f-pay').classList.toggle('priv', payPriv || atOf('pay') === 'pay'); $('#f-get').classList.toggle('priv', inPriv || atOf('get') === 'pay');
  for (const s of ['pay', 'get']) {
    const a = atOf(s), el = $(`#${s}-at`), mk = moving() ? placeMark(a) : '';
    if (!el) continue;
    el.className = `where${isPrivAt(a) ? ' priv' : ''}${mk && a !== 'wallet' ? ' pool' : ''}${moving() ? ' go-pick' : ''}`;
    const text = a === 'btc' ? 'Bitcoin' : a === 'chain' ? 'Tacit chain' : a === 'defi' && moving() ? 'DeFi pool' : a === 'pay' && moving() ? 'Pay pool' : isPrivAt(a) ? 'Private' : 'Wallet';
    if (el.dataset.k !== `${a}`) { el.dataset.k = `${a}`; el.innerHTML = `${mk}${text}`; }
    if (moving()) { el.title = `${PLACE_TIP[a] || ''}. Press to choose another`; el.setAttribute('role', 'button'); el.tabIndex = 0; }
  }
  const to = S.inP ? outTo() : recipient(), gw = $('#get-where');
  const pool = laterPool();
  gw.className = `where${inPriv || (pool && !S.to) ? ' priv' : ''}`; gw.textContent = inPriv || (pool && !S.to) ? (S.toTacit ? `to ${tacitName(S.toTacit)}` : 'to your private balance') : S.to && to ? `to ${who(to)}` : (out && !W.account) || laterOn(kindOf(S.pay, S.get)) ? 'to an address' : 'to your wallet';
  gw.disabled = false; gw.setAttribute('aria-expanded', String(S.toOpen)); gw.hidden = placed() && (!exiting() || intoPool());
  $('#to').hidden = !S.toOpen || (placed() && (!exiting() || intoPool())); $('#to-in').setAttribute('aria-invalid', String(inPriv ? !!S.toTacitBad : !!S.toBad));
  $('#to-in').placeholder = inPriv ? 'Send to a Tacit address: tacit1… or name.wei' : pool ? 'Your private balance, or tacit1…, name.wei or 0x…' : exiting() && W.account ? 'Your wallet, or a new address: 0x… or name.eth' : LATER.on ? 'Address it goes to: a new 0x… or name.eth' : (out && !W.account) ? 'Address it goes to: 0x… or name.eth' : 'Send to: 0x… or name.eth';
  if (inPriv) {
    $('#to-note').textContent = S.toTacitBad || (S.toTacitBusy ? 'Looking it up…' : S.toTacit ? (S.toTacit.name ? `Sent to ${S.toTacit.name}: they claim it in their Tacit wallet` : 'They claim it in their Tacit wallet') : '');
    $('#to-note').className = S.toTacitBad ? 'err' : '';
  } else {
    // (an address half typed is not yet wrong: it is said once the box is left, or it can no longer become one)
    const typing = document.activeElement === $('#to-in') && /^0(x[0-9a-fA-F]{0,39})?$/i.test($('#to-in').value.trim()), bad = typing ? '' : S.toBad;
    if (typing) $('#to-in').setAttribute('aria-invalid', 'false');
    $('#to-note').textContent = bad || (S.toBusy ? 'Looking it up…' : to && $('#to-in').value.trim() !== checksum(to) ? checksum(to) : ''); $('#to-note').className = bad ? 'err' : '';
  }
  const a = $('#amt'), fixed = !!(moveOf() && S.mq?.fixed), shown = fixed ? '' : S.amt; if (a.value !== shown) a.value = shown;
  const ph = fixed ? (S.mq?.all ? 'All' : '—') : '0';
  if (a.readOnly !== fixed || a.placeholder !== ph) { a.readOnly = fixed; a.placeholder = ph; }
  fitSize(a);
  $('#flip').disabled = (placed() ? !pairOk(S.get, atOf('get'), S.pay, atOf('pay')) : !kindOf(S.get, S.pay)) || !payOk(S.get);
  const bal = moveOf() || S.at.pay ? H.moves?.held?.(S.pay, atOf('pay'), moveOf()) ?? null : payPriv ? privBal(S.pay) : W.account ? S.bal[S.pay] : null, wei = parseUnits(S.amt, pay.dec);
  for (const k of [S.pay, S.get]) if (W.account && listedAt(k)?.uni && S.bal[k] === undefined && !BALQ.has(`${W.account}:${k}`)) { BALQ.add(`${W.account}:${k}`); readBalances().then(paintSides, () => {}); }
  const homes = $('#homes'), chain = $('#chain');
  if (homes) { const h = homesHtml(); homes.hidden = !h; if (h !== homes.dataset.h) { homes.innerHTML = h; homes.dataset.h = h; } }
  if (chain) { const c = chainHtml(); chain.hidden = !c; if (c !== chain.dataset.h) { chain.innerHTML = c; chain.dataset.h = c; netPicker($('#chain-sel')); } }
  const side = $('#pay-side'), mk = !S.amt && !fixed ? moveOf() : null, sizes = mk ? H.moves?.sizes?.(mk) || null : !S.amt && !fixed ? keptChips() : null;
  if (payPriv && bal == null && !S.at.pay && !moveOf()) setHtml(side, PV?.unlocked ? `<span>Reading your private balance…${PV.readFailed ? ' <button type="button" id="pv-read">Read again</button>' : ''}</span>` : '<button type="button" id="pv-open">Sign in to see your private balance</button>');
  else if (moving() && isPrivAt(atOf('pay')) && bal == null && !fixed && !H.key?.session?.unlocked) setHtml(side, '<button type="button" id="pv-sign">Sign in to see your private balance</button>');
  else if (bal != null && bal > 0n) setHtml(side, fixed ? `<span>Balance ${esc(balFmt(bal, pay.dec))}</span>` : `<button type="button" id="max" class="${wei && wei > bal ? 'over' : ''}">Balance ${esc(balFmt(bal, pay.dec))}${goingSay(S.pay, atOf('pay'))}${bal > 0n ? ' <span class="mx">Max</span>' : ''}</button>`);
  else if (!S.amt && !fixed && !sizes) setHtml(side, `<span class="quick">${((poolUnits() ? QUICK_PRIV : QUICK)[pay.sym] || []).map((v) => `<button type="button" data-quick="${v}">${v}</button>`).join('')}</span>`);
  else setHtml(side, '');
  if (moving() && atOf('pay') === 'pay' && Date.now() - PAYWARM > 30e3) { PAYWARM = Date.now(); H.moves.warm?.(); }
  const getBal = !S.outP && !S.at.get && !S.to && W.account ? S.bal[S.get] : null;
  $('#get-side').textContent = getBal ? `Balance ${balFmt(getBal, get.dec)}` : '';
  const v = wei && !fixed ? usdOf(S.pay, wei) : null, pu = $('#pay-usd');
  const h = sizes ? `<span class="quick">${sizes.map((x) => x.act ? `<button type="button" data-stage${x.off ? ' disabled' : ''}>${esc(x.v)}</button>` : `<button type="button" data-quick="${esc(x.v)}"${x.rd ? ` class="rd" title="${esc(x.t || 'Proved already: one transaction')}" aria-label="${esc(x.v)}, ready now: one transaction"` : ''}>${esc(x.v)}</button>`).join('')}${sizes.some((x) => x.rd) ? '<span class="rdn" aria-hidden="true"><svg><use href="#i-bolt"/></svg>ready now</span>' : ''}</span>` : '';
  if (h) { if (pu.dataset.h !== h) { pu.innerHTML = h; pu.dataset.h = h; } }
  else { pu.dataset.h = ''; pu.textContent = v != null ? `≈ ${usd(v)}` : ''; }
}
const QUICK = { ETH: ['0.1', '0.5', '1'], TAC: ['500', '1000'], USDC: ['100', '500'], USDT: ['100', '500'], DAI: ['100', '500'], cUSD: ['100', '500'], tacUSD: ['100', '500'], cBTC: ['0.001', '0.01'], tacBTC: ['0.001', '0.01'], WBTC: ['0.005', '0.01'], WETH: ['0.1', '0.5'], wstETH: ['0.1', '0.5'], tETH: ['0.1', '0.5'] };
const QUICK_PRIV = { ETH: ['0.02', '0.05', '0.1'], tETH: ['0.02', '0.05', '0.1'], TAC: ['500', '2000'], cUSD: ['50', '100'], cBTC: ['0.0005', '0.001'] };
const PSYM = new Proxy({ eth: 'tETH', tac: 'TAC', cusd: 'cUSD', cbtc: 'cBTC' }, { get: (o, k) => (k in o ? o[k] : ownPool(k)?.sym) }), PICON = { eth: 'teth', tac: 'tac', cusd: 'cusd', cbtc: 'cbtc' };
const farmOn = (p) => (S.farms || []).find((f) => f.pid != null && [PICON[p.a], PICON[p.b]].every((i) => f.icons.includes(i))) || null;
// (the two classes step the figure down as it gets longer; what still does not fit its field, on a narrow screen, is sized until it does: a figure is never cut)
const fitSize = (el) => {
  const n = (el.value || el.textContent || '').length;
  el.style.fontSize = ''; el.classList.toggle('long', n > 8); el.classList.toggle('longer', n > 11);
  for (let i = 0; i < 3 && el.clientWidth && el.scrollWidth > el.clientWidth; i++) el.style.fontSize = `${Math.max(16, Math.floor(parseFloat(getComputedStyle(el).fontSize) * el.clientWidth / el.scrollWidth))}px`;
};

function feeLines(q, r) {
  const coin = isEth(S.pay) || S.pay === 'teth' || r.pin ? 'teth' : S.pay;
  const parts = [];
  if (q.fee != null && !(S.self && q.fee === 0n)) parts.push(['Relay fee', `${fmtUnits(q.fee, pdOf(coin), 6)} ${tokenOf(coin, true).sym}`, usdOf(coin, q.fee * scOf(coin))]);
  if (q.xfee != null) parts.push(['Exit fee', `${fmtUnits(q.xfee, 8, 6)} tETH`, usdOf('teth', q.xfee * E10)]);
  if (q.tip != null) parts.push(['Deposit tip', `${fmtUnits(q.tip, 18, 6)} ETH`, usdOf(lc(R.ZERO), q.tip)]);
  if (!parts.length) return [];
  const share = q.fee != null ? Number(q.fee * scOf(coin)) / Number(r.pin ? q.ethIn : q.wei) : 0, said = share >= 0.02 ? ` · ${(share * 100).toFixed(share >= 0.1 ? 0 : 1)}% of the swap` : '';
  if (parts.every((x) => x[2] != null)) {
    const t = parts.reduce((a, x) => a + x[2], 0);
    return [['Fees', `about ${t < 1 ? `$${t.toFixed(2)}` : usd(t)}${said}`, share >= 0.05 ? 'warn' : '', parts.map((x) => `${x[0]} ${x[1]}`).join(' + ')]];
  }
  return parts.map(([k, v], i) => [k, `${v}${i === 0 ? said : ''}`]);
}
function shareLink() {
  const mk = moveOf(), amt = String(S.amt || '').trim(), has = /^\d{0,12}(?:\.\d{1,18})?$/.test(amt) && Number(amt) > 0;
  if (!H.copy) return null;
  if (mk) return has ? `${location.origin}/#card=shield:${mk.replace('>', ':')}&amt=${amt}` : null;
  if (FLOW === 'shield' && kindOf(S.pay, S.get) === 'zap' && !H.moves?.zapTo?.()) return has ? `${location.origin}/#shield/eth/${linkIdOf(S.get)}?amt=${amt}` : null;
  if (!kindOf(S.pay, S.get) || S.btc) return null;
  // the swap's own address, naming both coins whatever the card would take by default, with the amount when one is typed
  const q = params(), spx = /^\/spx\//.test(location.pathname);
  if (!has) q.delete('amt');
  if (!S.atomic) { if (!q.has('from')) q.set('from', 'ETH'); if (!q.has('to')) q.set('to', 'TAC'); }
  return `${location.origin}${spx ? '/spx/' : '/swap'}?${q}`;
}
const shareSync = () => {
  const b = $('#copy'), u = shareLink();
  if (b) b.hidden = !u || (!!FLOW && !(FLOW === 'shield' && kindOf(S.pay, S.get) === 'zap'));
  try {
    const zh = u && FLOW === 'shield' && kindOf(S.pay, S.get) === 'zap' && !H.moves?.zapTo?.() ? new URL(u).hash : '';
    if (zh) { if (location.hash !== zh) history.replaceState(null, '', location.pathname + location.search + zh); }
    else if (FLOW && /^#(card=shield:ether:0x|shield\/eth\/)/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
  } catch { }
  if (!b || !history.replaceState || FLOW) return;
  try {
    const at = location.pathname + location.search + location.hash, cur = new URL(location.href);
    let want;
    if (u && (/[?&]amt=|#/.test(u) || /[?&](from|to|private)=/.test(cur.search))) { const w = new URL(u); want = w.pathname + (w.hash ? cur.search : w.search || cur.search) + w.hash; if (!w.hash) { const q = new URLSearchParams(cur.search); const now = new URLSearchParams(w.search); for (const k of ['amt', 'from-at', 'to-at', 'pool']) if (!now.has(k)) q.delete(k); if (!now.has('private') && !(HOP.on && q.get('private') === 'swap')) q.delete('private'); for (const [k, v] of now) q.set(k, v); want = cur.pathname + (q.toString() ? `?${q}` : '') + cur.hash; } }
    else { const q = new URLSearchParams(cur.search); q.delete('amt'); if (!HOP.on && q.get('private') === 'swap') q.delete('private'); want = cur.pathname + (q.toString() ? `?${q}` : '') + (/^#card=(?:shield|earn|send):/.test(cur.hash) ? '' : cur.hash); }
    if (S.inP || S.outP || placed() || hopActive() || laterOn(kindOf(S.pay, S.get))) { const w2 = new URL(want, location.origin); w2.searchParams.delete('amt'); w2.hash = w2.hash.replace(/&amt=[^&]*/, ''); want = w2.pathname + w2.search + w2.hash; }
    if (want !== at) history.replaceState(null, '', want);
  } catch { }
};
function paintQuote() { quotePaint(); flowGo(); confirmGo(); }
function confirmGo() {
  const box = $('#unlbox'), keys = linkedUnlisted();
  setHtml(box, keys.length ? `<label class="ack"><input type="checkbox" id="unl-ok"><span>Unlisted token: ${keys.map((k) => `<b>${esc(listedAt(k).sym)}</b> at ${esc(tokenAddrShort(k))}`).join(' and ')}. Anyone can make a token with any name. I have checked the address.</span></label>` : '');
  if (!keys.length) return;
  box.querySelector('input').checked = !unconfirmed();
  const go = $('#go');
  if (unconfirmed() && !go.disabled && !go.dataset.ask && go.textContent !== 'Connect wallet') { go.textContent = 'Confirm the token above'; go.disabled = true; }
}
function flowGo() {
  const tip = $('#flow-tip');
  if (tip) { tip.hidden = !(FLOW === 'withdraw' && S.amt && !S.busy); if (!tip.hidden) tip.textContent = exiting() ? 'For more privacy, use a new address, wait a while after shielding and take out a different amount.' : 'For more privacy, wait a while after shielding and take out a different amount.'; }
  const go = $('#go'), ask = !!FLOW && !S.busy && !S.amt && !(moveOf() && S.mq?.fixed);
  go.dataset.ask = ask ? '1' : '';
  if (!ask && FLOW === 'shield' && !go.disabled && /^(Deposit privately|Make it private)$/.test(go.textContent)) go.textContent = `Shield ${shownAt(S.pay, atOf('pay'))?.sym || ''}`.trim();
  if (!ask) return;
  const t = FLOW === 'shield' ? shownAt(S.pay, atOf('pay')) : shownAt(S.get, atOf('get'));
  go.textContent = `${FLOW === 'shield' ? 'Shield' : 'Withdraw'} ${t?.sym || ''}`.trim(); go.disabled = false; go.className = 'go';
}
function quotePaint() {
  shareSync();
  if (moveOf()) { paintMove(); return; }
  if (exiting()) { paintExit(); return; }
  const q = S.q, out = $('#out'), get = FLOW === 'shield' && S.get === 'teth' ? { ...tokenOf(S.get), sym: 'ETH' } : tokenOf(S.get), pay = tokenOf(S.pay), rows = $('#rows'), rc = $('#rcpt'), go = $('#go'), ackbox = $('#ackbox');
  const r = picked(q), kind = kindOf(S.pay, S.get);
  const shape = laterOn(kind) && !isEth(S.pay) ? (viaToken() ? 'hop' : 'zap') : false;
  if (q && !q.busy && !q.err && !q.none && (q.lt || false) !== shape) { requote(true); return; }
  out.classList.toggle('busy', !!q?.busy || (!!r?.sv && q.more > 0 && !sure(r))); out.classList.remove('word');   // (dim, too, is an aggregator's price nobody has run while a run or our own route is still to come)
  if (hopActive()) { }   // (the private swap's own figure: paintHop)
  else if (r && !q.busy) { out.textContent = tidy(amtFmt(r.out, get.dec)); out.classList.remove('ph'); }
  else if (q?.busy && q.est != null) { out.textContent = tidy(amtFmt(q.est, get.dec)); out.classList.remove('ph'); }
  else if (!q?.busy) { out.textContent = '0'; out.classList.add('ph'); }
  fitSize(out);
  const vo = r && !q.busy ? usdOf(S.get, r.out) : null;
  const m = q && !q.busy ? vsMarket(q, r) : null;
  // Beside what is received: against everything paid, the relay's fee too. `m` (the gate and the rows below) leaves the fee out.
  const paid = r?.priv && !r.pin && !r.via && !r.any && !r.buy && !r.sell && q?.fee != null ? usdOf(S.pay, q.wei) : null, all = paid && vo != null ? vo / paid - 1 : m;
  $('#get-usd').innerHTML = vo != null ? `≈ ${usd(vo)}${all != null && Math.abs(all) >= 0.0005 ? ` <span class="${all <= BAD ? 'warn' : all > 0.02 ? 'ok' : 'mute'}"${paid ? ' title="Against all you put in, fees included"' : ''}>(${all > 0 ? '+' : '−'}${Math.abs(all * 100).toFixed(Math.abs(all) >= 0.1 ? 0 : 2)}%)</span>` : ''}` : '';
  const busy = !!q?.busy, first = busy && !r;
  rows.classList.toggle('stale', busy); rc.classList.toggle('stale', busy);
  const list = first && kind === 'tac' && !laterOn(kind) ? [{ k: 'precision', name: 'Precision pool' }, { k: 'tacit-amm', name: 'Tacit pool' }, { k: 'split', name: 'Both pools' }] : (q?.rows || []);
  rows.hidden = !(list.length > 1);
  rows.toggleAttribute('data-more', q?.more > 0);
  if (rows.hidden && rows.innerHTML) rows.innerHTML = '';
  if (first && !rows.hidden) rows.innerHTML = `<div class="rows-h"><span>Route</span><span>${esc(get.sym)} out</span></div>${list.map((x) => `<button type="button" role="radio" aria-checked="false" disabled><span class="rt"><b>${esc(x.name)}</b>${ghostNote(x.k, isEth(S.pay), parseUnits(S.amt, pay.dec))}</span><span class="ra"><span>…</span><small>&nbsp;</small></span><span class="rd" aria-hidden="true"></span></button>`).join('')}`;
  else if (!rows.hidden) {
    const top = list.find((x) => x.best) || list.reduce((a, b) => (b.out > a.out ? b : a));
    let shown = list;
    if (list.length > 4 && S.routesAll !== `${S.pay}>${S.get}`) { shown = list.slice(0, 3); if (r && !shown.includes(r)) shown = [...shown.slice(0, 2), r]; }
    const more = list.length - shown.length, figs = amtCol(shown.map((x) => x.out), get.dec);
    rows.innerHTML = `<div class="rows-h"><span>Route</span><span>${q.more > 0 ? '<i class="more-q" aria-label="more quotes coming"></i>' : ''}${esc(get.sym)} out</span></div>${shown.map((x, i) => `<button type="button" role="radio" aria-checked="${x.k === r?.k}" data-route="${esc(x.k)}"><span class="rt"><b>${venueMark(x.name)}${esc(x.name)}</b>${noteOf(x, q) ? `<small>${noteOf(x, q)}</small>` : ''}</span><span class="ra"><span>${esc(figs[i])}</span>${x === top && list.length > 1 ? '<em>best</em>' : x.sv && !sure(x) && x.out > top.out ? `<small title="Not run against the chain yet, so the marked route goes first">${x.note === 'checking…' ? '&nbsp;' : 'untested'}</small>` : x.out < top.out ? `<small>${lessOf(x.out, top.out)}</small>` : x.out > top.out ? `<small title="The marked route is preferred when it pays within 1% of the best">${(Number(x.out - top.out) * 100 / Number(top.out)).toFixed(2)}% more</small>` : ''}</span><span class="rd" aria-hidden="true"></span></button>`).join('')}${more ? `<button type="button" class="more" data-routes-all>${more} more quote${more > 1 ? 's' : ''}</button>` : ''}`;
  }
  const lines = first ? (kind === 'private' || kind === 'pout' ? ['Price', 'Price impact', 'Relay fee'] : ['Price', 'At least', 'Price impact', 'Network fee']).map((k) => [k, '…']) : [];
  if (r) {
    const inAmt = Number(spentOf(q, r)) / 10 ** pay.dec, outAmt = Number(r.val ?? r.out) / 10 ** get.dec;
    const depth = r.priv && q.pools?.length ? `Pool depth: ${q.pools.map((p) => `${tidy(amtFmt(p.ra, 8))} ${PSYM[p.a]} · ${tidy(amtFmt(p.rb, 8))} ${PSYM[p.b]}`).join(' and ')}` : '';
    if (inAmt > 0 && outAmt > 0) lines.push(['Price', (outAmt >= inAmt) !== !!S.pxFlip ? `1 ${pay.sym} = ${sig(outAmt / inAmt)} ${get.sym}` : `1 ${get.sym} = ${sig(inAmt / outAmt)} ${pay.sym}`, '', depth, null, 'px-flip']);
    const one = r.zap ? zapOneOf(r) : null;
    if (laterOn(kind)) { }
    else if (!r.priv || (r.pout && !isEth(S.get))) lines.push(['At least', `${tidy(amtFmt(one ? one.wrap : r.min ?? (r.out * BigInt(10000 - S.slip)) / 10000n, get.dec))} ${get.sym}`]);
    else if (r.priv && !r.pout) lines.push(['At least', `${tidy(amtFmt(poolFloor(r.out / scOf(S.get), S.slip, poolNet(q)) * scOf(S.get), get.dec))} ${get.sym}`]);
    if (r.sell?.rest > 0n) lines.push(['Plus', `about ${tidy(amtFmt(r.sell.rest, 18))} WETH`]);
    if (one?.back > 0n) lines.push(['Back to wallet', `about ${tidy(amtFmt(one.back, get.dec))} ${get.sym}, public`, '', `Exactly the “At least” amount goes into the pool as your private note. What the swap pays above it comes back to your wallet in the same transaction, not private, and so does any ETH it does not spend.`]);
    const routed = r.agg || r.sv ? (q.rows || []).length < 2 : r.any?.hop || r.sell || r.buy || r.pin || r.zap || r.via || r.hop;
    const hopEth = laterOn(kind) && isEth(S.pay) && !r.hop && !r.via && rows.hidden;
    const named = hopEth || !routed ? routeLine({ r, pools: q.pools, hop: hopEth }, (k) => PSYM[k]) : null;
    const compared = r.agg?.quotes?.length ? `Compared with ${r.agg.quotes.length} pool${r.agg.quotes.length > 1 ? 's' : ''}` : r.sv ? `An outside solver, settled through zRouter: it pays at least the least shown, or nothing is swapped.${r.ran ? ' The figure is what its route paid when it was run against the chain, not what it names.' : ''}` : '';
    if (named) lines.push(['Route', routeCell(named.text, r), '', [named.tip, compared].filter(Boolean).join(' ')]);
    else if (routed) lines.push(['Route', routeCell(r.name, r), '', compared]);
    if (r.agg?.quotes?.length) {
      const gain = Number(r.out - r.agg.quotes[0].out) / Number(r.agg.quotes[0].out);
      if (gain >= 0.001) lines.push(['Over best pool', `+${(gain * 100).toFixed(2)}%`, 'ok', r.agg.quotes[0].name]);
    }
    const tacSide = S.pay === lc(R.TAC) || S.get === lc(R.TAC);
    if (r.priv && q.pools?.length) {
      if (q.impact != null && !tacSide) lines.push(['Price impact', pctText(q.impact), q.impact >= IMPACT_WARN ? 'warn' : '', `How far this swap moves the pool's price, its fee included. ${q.pools.length > 1 ? 'The pools hold' : 'The pool holds'} what is shown under Pool, so a bigger swap moves ${q.pools.length > 1 ? 'them' : 'it'} more.`]);
      lines.push([q.pools.length > 1 ? 'Pools' : 'Pool', poolText(q.pools), '', 'What the pool holds now. A swap trades against it alone: the deeper it is, the less one swap moves its price.']);
    }
    if (m != null && tacSide && m < -0.00005) lines.push(['Price impact', `${(Math.max(0, -m) * 100).toFixed(2)}%`, m <= GATE ? 'warn' : '']);
    else if (m != null && (!(r.agg || r.pin) || Math.abs(m) >= 0.01)) lines.push(['Against the market', m <= BAD ? `${(Math.abs(m) * 100).toFixed(1)}% below` : m >= 0.02 ? `${(m * 100).toFixed(1)}% above` : `${m >= 0 ? '+' : '−'}${(Math.abs(m) * 100).toFixed(2)}%`, m <= BAD ? 'warn' : m >= 0.02 ? 'ok' : '']);
    if (r.zap && FLOW === 'shield') { const pr = H.moves?.anonRow?.(S.get); if (pr) lines.push(pr); }
    if (r.zap && FLOW === 'shield' && H.moves?.noPool?.(S.get)) lines.push(['Pool', htmlVal(`none for tETH / ${esc(get.sym)} yet · <a href="#" data-hx="earn:ether:${esc(S.get)}">start one</a>`), '', `The Tacit pool trades no tETH / ${get.sym} pair yet, so a private swap of it has no route. Starting one takes ETH alone: half buys the ${get.sym}, both go in.`]);
    if (m == null && (r.agg || r.sv || r.zap) && !tacSide) lines.push(['Against the market', 'not checked', '', 'There is no reference price for this pair here, so a thin pool could give a poor rate. Compare the routes before sending, and use a small amount first.']);
    if (r.priv) lines.push(...feeLines(q, r));
    if (r.priv && selfPossible()) {
      if (S.self) lines.push(['Settle', htmlVal('from your account: no relay fee, the network fee is yours · <button class="link" type="button" id="pv-self-off">Use the relay</button>'), '', 'The relay proves it, free, and your account sends the settle itself. You pay the network fee (a few cents at today\u2019s gas) instead of the relay\u2019s fee.']);
      else if (q.fee != null && Number(q.fee * scOf(isEth(S.pay) ? 'teth' : S.pay)) / Number(q.wei) >= 0.05) lines.push(['Settle', htmlVal('the relay\u2019s fee is a big share of this · <button class="link" type="button" id="pv-self-on">send it from your own account</button>'), 'warn', 'Skip the relay\u2019s fee: the relay proves it, free, and your account sends the settle. You pay the network fee (a few cents at today\u2019s gas) instead.']);
    }
    { const a = r.priv && aheadArgs(q), ra = r.priv && !a && routeAheadArgs(q), st = a ? PV?.aheadOf?.(a) : ra ? PV?.routeAheadOf?.(ra) : null;
      if (st) lines.push(['Proof', st === 'ready' ? (a ? 'made: one transaction' : 'made: the relay only sends it') : 'being made, about a minute', st === 'ready' ? 'ok' : '']); }
    { const nudge = r.priv && privRow(q, r); if (nudge) lines.push(nudge); }
    if (r.pout) lines.push(['Chain sees', htmlVal(`${esc(get.sym)} to ${S.to ? whoH(S.to) : W.account ? 'your wallet' : 'the address'}, not from whom`)]);
    else if (r.zap) lines.push(['Steps', `swap, then shield and prove it`, '', one ? 'One transaction from your wallet: the swap is a public trade on the open market, and what it buys goes into the pool in the same transaction, so it never rests in your wallet. The proof that makes it private takes about a minute.' : 'The swap is a public trade on the open market. Then the token goes into the pool from your wallet, and the proof that makes it private takes about a minute.'], ['Chain sees', `your ${tidy(amtFmt(q.wei, pay.dec))} ETH bought ${get.sym}, then a deposit`]);
    else if (r.pin) lines.push(['Chain sees', `your ${tidy(amtFmt(q.wei, pay.dec))} ${pay.sym} for ETH, then a deposit`]);
    else if (r.priv) lines.push(['Chain sees', isEth(S.pay) ? `your ${tidy(amtFmt(q.wei, 18))} ETH deposited` : 'a swap, not whose']);
    else if (laterOn(kind)) { const dep = isEth(S.pay) ? laterDeposit(q) : laterIn(q); lines.push(['Chain sees', `your ${dep != null ? `${tidy(amtFmt(dep, pay.dec))} ` : ''}${pay.sym} going in, not where it goes`]); }
    if (laterOn(kind)) {
      const hopFee = r.hop ? laterFee(q) : null, fee = r.hop ? hopFee : LATER.fee, fu = fee != null ? (r.hop ? usdOf(S.pay, fee) : usdOf(lc(R.ZERO), fee)) : null;
      const text = fee == null ? (LATER.err && !r.hop ? 'could not be read' : '…') : `${r.hop ? `${tidy(amtFmt(fee, pay.dec))} ${pay.sym}` : `${eth2(fee)} ETH`}${fu != null ? ` · about ${fu < 1 ? `$${fu.toFixed(2)}` : usd(fu)}` : ''}`;
      lines.push(depGasLine());
      lines.push(['Relay fee', text, '', 'What the relay charges to send the swap out of the pool, paid from the deposit (set aside twice, for a fee that rises while it waits). The deposit itself pays the wallet’s network fee.']);
      lines.push(['Time', 'within minutes', '', 'Your deposit lands first, then the relay completes the swap out of the pool.']);
    }
    else if (!r.priv && S.gasPrice && S.px.ethUsd && relayNoEth(kind)) {
      const f = Number(GR.GAS_UNITS * S.gasPrice) / 1e18 * S.px.ethUsd * 1.5, sym = lc(S.pay) === lc(R.TAC) ? 'TAC' : tokenOf(S.pay)?.sym;
      lines.push(['Network fee', `about ${f < 1 ? `$${f.toFixed(2)}` : usd(f)}, paid in ${lc(sym) === 'tac' ? 'TAC' : `TAC or ${esc(sym)}`}`, 'ok', 'You hold no ETH for gas, so the relay sends this swap and takes its cost from your balance. TAC pays it when you hold enough, otherwise the token you swap. You sign once and nothing leaves your wallet unless the swap lands.']);
    }
    else if (!r.priv && r.gas && S.gasPrice && S.px.ethUsd) { const f = Number(r.gas * S.gasPrice) / 1e18 * S.px.ethUsd; lines.push(['Network fee', `about ${f < 1 ? `$${f.toFixed(2)}` : usd(f)}`]); }
    if (rows.hidden && q.more > 0) lines.push(['Price', `checking ${q.more} more route${q.more > 1 ? 's' : ''}…`, '', 'A better price may still arrive. Wait a moment before sending.']);
    { const p = !rows.hidden ? null : laterOn(kind) ? laterPts(q, r) : rowPts(r, q); if (p) lines.push(['TAC points', ptsSaid(p, false), 'ok', p.why ? `${p.why}. An estimate: the program counts it from its own records.` : 'An estimate: the program counts it from its own records.']); }
  }
  if (!r && q?.start && !q.busy && isEth(S.pay) && !S.inP) lines.push(['Starts', `the tETH/${get.sym} pool, at the market’s price`], ['How', `half the ETH buys ${get.sym}, then both go in`], ['Yours', 'the pool’s share, as a private note'], ['Sent', 'in one transaction, once your share is proved']);
  rc.hidden = !lines.length;
  rc.innerHTML = lines.map(([k, v, c, t, href, act]) => `<div${t ? ` title="${esc(t)}"` : ''}><dt>${k === 'TAC points' ? TAC_MARK : ''}${esc(k)}</dt><dd class="${c || ''}">${href ? `<a href="${esc(href)}">${esc(v)}</a>` : act ? `<button type="button" class="flip-px" data-${act} aria-label="${esc(v)}. Turn it around">${esc(v)}</button>` : cell(v)}</dd></div>`).join('');
  paintLater(q, r, kind);
  paintHop();
  const imp = r && !q.busy && r.priv && q.pools?.length && !(S.pay === lc(R.TAC) || S.get === lc(R.TAC)) ? q.impact : null, moves = imp != null && imp >= -GATE && imp >= -(m ?? 0);
  const gate = r && !q.busy && ((m != null && m <= GATE) || (imp != null && imp >= -GATE));
  const gapShown = moves ? imp : Math.abs(m ?? 0);
  if (gate) { S.gapNow = gapShown; if (S.ack && S.gapNow > (S.ackGap ?? 0) + 0.02) S.ack = false; }
  if (busy) { } else if (gate) {
    const pub = r.priv ? '.' : ', then make it public.';
    const alt = S.get === lc(R.CBTC) ? ` <a href="/vault/#btc">Mint cBTC 1:1</a>${pub}` : '';
    if (!ackbox.querySelector('input') || ackbox.dataset.k !== `${S.pay}>${S.get}${moves ? ':m' : ''}`) {
      ackbox.dataset.k = `${S.pay}>${S.get}${moves ? ':m' : ''}`;
      const tac = S.pay === lc(R.TAC) || S.get === lc(R.TAC) || moves;
      ackbox.innerHTML = tac
        ? `<label class="ack"><input type="checkbox" id="ack"><span>Moves the price <b>${(gapShown * 100).toFixed(0)}%</b>. Swap anyway</span></label>`
        : `<label class="ack"><input type="checkbox" id="ack"><span><b>${(gapShown * 100).toFixed(0)}% under</b> market.${alt} Swap anyway</span></label>`;
      $('#ack').checked = S.ack;
    } else { ackbox.querySelector('input').checked = S.ack; ackbox.querySelector('b').textContent = `${(gapShown * 100).toFixed(0)}%${S.pay === lc(R.TAC) || S.get === lc(R.TAC) || moves ? '' : ' under'}`; }
  } else { ackbox.innerHTML = ''; ackbox.dataset.k = ''; }
  const [label, can, cls, deposit] = button(q, r, kind, gate);
  go.textContent = label; go.disabled = !can; go.className = `go${cls ? ` ${cls}` : ''}`;
  if (deposit) depositSoon(q);
  if (!S.busy) { if (S.note) say(S.note.h, S.note.cls); else say(lineFor(q, r, kind)); }
}
const mintAlt = () => (S.get === lc(R.CBTC) ? ['Mint cBTC 1:1 instead', '/vault/#btc'] : null);
const gateButton = () => { const a = mintAlt(); return a ? [a[0], true, 'priv'] : ['Accept the price above to swap', false]; };
function button(q, r, kind, gate) {
  const pay = tokenOf(S.pay), get = tokenOf(S.get);
  if (S.busy) return ['Working…', false];
  if (!kind) return ['Choose another pair', false];
  if (!S.amt || !parseUnits(S.amt, pay.dec)) return [amountWord(S.amt, pay.dec), false];
  if (hopActive()) {
    if (S.toBad) return ['Check the address', false];
    if (S.toBusy) return ['Finding the address…', false];
    if (!W.account) return ['Connect wallet', true];
    const bal = S.bal[lc(S.pay)], need = hopUnits() * 10n ** 10n + (isEth(S.pay) ? 2n * gasKeep() : 0n);
    if (bal != null && need > bal) return [`Not enough ${pay.sym}`, false];
    const hq = hopNow();
    if (!hq) return ['Reading the terms…', false];
    if (hq.err) return hq.again ? ['Try again', true] : hq.fits ? [`Use ${hopFits(hq)}`, true, 'priv'] : [hq.fits === 0n ? 'Try another coin' : 'Try another amount or coin', false];
    return [S.to ? `Swap privately → ${who(S.to)}` : 'Swap privately to your wallet', true, 'priv'];
  }
  if (S.toBad && !S.outP) return ['Check the address', false];
  if (q?.busy) return ['Finding the best price…', false];
  if (!q) return ['Finding the best price…', false];
  if (!r && q?.start && isEth(S.pay) && !S.inP) return W.account ? [`Start the ${get.sym} pool`, true, 'priv'] : ['Connect wallet', true];
  if (!r) return [q?.err ? 'Try again' : q?.tiny ? 'Amount too small' : 'No route', !!q?.err];
  if (S.toBusy && !S.outP) return ['Finding the address…', false];
  const tTyped = S.outP && S.toOpen && $('#to-in').value.trim() !== '', tLabel = S.toTacit ? ` → ${esc(tacitName(S.toTacit))}` : '';
  if (kind === 'zap') {
    if (!W.account) return ['Connect wallet', true];
    const eth = S.bal[lc(R.ZERO)];
    if (eth != null && q.wei > eth) return ['Not enough ETH', false];
    if (eth != null && q.wei + 2n * gasKeep() > eth) return ['Leave some ETH for the network fee', false];
    if (gate && !S.ack) return gateButton();
    return [`Buy and shield ${get.sym}`, true, 'priv'];
  }
  if (kind === 'pin') {
    if (!W.account) return ['Connect wallet', true];
    if (tTyped && S.toTacitBad) return ['Check the address', false];
    if (tTyped && !S.toTacit) return ['Finding their address…', false];
    const bal = S.bal[S.pay], eth = S.bal[lc(R.ZERO)], tip = q.tip || 0n;
    if (bal != null && q.wei > bal) return [`Not enough ${pay.sym}`, false];
    if (eth != null && tip + 2n * gasKeep() > eth) return ['Leave some ETH for the network fee', false];
    if (gate && !S.ack) return gateButton();
    return [FLOW === 'shield' && !S.toTacit ? `Shield ${pay.sym}` : `Swap privately${tLabel}`, true, 'priv'];
  }
  if (kind === 'pout') {
    const pb = privBal(S.pay);
    if (S.toBad) return ['Check the address', false];
    const dest = outTo();
    if (!dest) return ['Add the address it goes to', false];
    if (pb != null && q.wei > pb && !stagedFits(S.pay, q.wei)) return [`Not enough private ${pay.sym}`, false];
    if (gate && !S.ack) return gateButton();
    return [S.to ? `Swap privately → ${who(dest)}` : 'Swap privately to your wallet', true, 'priv'];
  }
  if (kind === 'private') {
    const bal = isEth(S.pay) && W.account ? S.bal[S.pay] : null, tip = q.tip || 0n, pb = isEth(S.pay) ? null : privBal(S.pay);
    if (bal != null && q.wei > bal) return [`Not enough ${pay.sym}`, false];
    if (bal != null && q.wei + tip + gasKeep() > bal) return ['Leave some ETH for the network fee', false];
    if (pb != null && q.wei > pb && !stagedFits(S.pay, q.wei)) return [`Not enough private ${pay.sym}`, false];
    if (gate && !S.ack) return gateButton();
    if (tTyped && S.toTacitBad) return ['Check the address', false];
    if (tTyped && !S.toTacit) return ['Finding their address…', false];
    return [S.get === 'teth' && isEth(S.pay) ? (S.toTacit ? `Send privately${tLabel}` : FLOW === 'shield' ? `Shield ${pay.sym}` : 'Make it private') : `Swap privately${tLabel}`, true, 'priv'];
  }
  if (S.toBad) return ['Check the address', false];
  if (!W.account) return ['Connect wallet', true];
  if (laterOn(kind)) {
    const dep = laterDeposit(q), eth = S.bal[lc(R.ZERO)], typed = $('#to-in').value.trim(), pool = laterPool(), tok = !isEth(S.pay), tin = tok ? laterIn(q) : null, held = tok ? S.bal[S.pay] : null;
    if (pool && typed && !/^0x/i.test(typed)) { if (S.toTacitBad) return ['Check the address', false]; if (!S.toTacit) return ['Finding their address…', false]; }
    else if (!pool && !S.to) return ['Add the address it goes to', false];
    else if (typed && S.toBad) return ['Check the address', false];
    if (S.to && lc(S.to) === lc(W.account)) return ['Use another address than this wallet', false];
    if (dep == null) return [LATER.err ? 'Try again' : 'Reading the relay’s fee…', !!LATER.err];
    const payer = tok ? depPayer() : 'eth';
    if (tok && payer !== 'eth' && LATER.boxFee == null) return ['Reading the relay’s fee…', false];
    if (tok && tin == null) return ['Finding the best price…', false];
    if (tok && held != null && tin > held) return [`Not enough ${pay.sym} for the deposit`, false];
    if (payer === 'token') { const f = relayWei() != null ? tokenWei(S.pay, relayWei()) : null; if (held != null && f != null && tin + f > held) return [`Leave about ${tidy(amtFmt(f, pay.dec))} ${pay.sym} for the network fee`, false]; }
    if (payer === 'eth' && (tok ? eth != null && 2n * gasKeep() > eth : eth != null && dep + gasKeep() > eth)) return [tok ? 'Leave some ETH for the network fee' : 'Not enough ETH for the deposit', false];
    if (payer !== 'eth' && plans().some((p) => p.boxed && (p.state === 'depositing' || p.state === 'unsure') && p.from === lc(W.account) && Date.now() - p.at < 2400e3)) return ['A deposit is on its way: see below', false];
    if (gate && !S.ack) return gateButton();
    const d = laterDest(), tail = d.kind === 'me' ? ' → private' : d.kind === 'tacit' ? ` → ${tacitName(S.toTacit)}` : '';
    return [`Deposit ${tok ? `${tidy(amtFmt(tin, pay.dec))} ${pay.sym}` : `${tidy(amtFmt(dep, 18))} ETH`}${tail}`, true, 'priv', true];
  }
  const bal = S.bal[S.pay], wei = q.wei;
  if (bal != null && wei > bal) return [`Not enough ${pay.sym}`, false];
  if (bal != null && isEth(S.pay) && S.gasPrice && wei + r.gas * S.gasPrice > bal) return ['Leave some ETH for the network fee', false];
  if (gate && !S.ack) return gateButton();
  const to = recipient(), tail = to ? ` → ${who(to)}` : '';
  return [(isEth(S.get) || kind === 'out' ? `Sell ${pay.sym}` : isEth(S.pay) || kind === 'any' || kind === 'in' ? `Buy ${get.sym}` : `Swap ${pay.sym} for ${get.sym}`) + tail, true];
}
function lineFor(q, r, kind) {
  if (!kind) return S.inP && S.outP && S.pay === S.get ? 'Pick another coin to get.' : S.inP && tacitKey(S.get) && !S.outP ? `To take it out as ${esc(tokenOf(S.get).sym)}, <a href="/">use the Tacit app</a>.` : !S.inP && S.outP && tacitKey(S.pay) ? `To make ${esc(tokenOf(S.pay).sym)} private, <a href="/">use the Tacit app</a>.` : 'No route for this pair.';
  if (q?.err && !q.busy) return `<span class="err">${esc(q.err)}</span>`;
  if (!q?.busy && S.amt && (q?.none || !r) && q?.why) return esc(q.why) + (q.whyHtml || '');
  return '';
}
function privRow(q, r) {
  const m = vsMarket(q, r);
  if (m != null && m <= BAD && S.get === lc(R.CBTC)) return ['Cheaper', 'mint cBTC 1:1 →', '', 'The vault makes cBTC against bitcoin', '/vault/#btc'];
  const p = q.pools?.[q.pools.length - 1], f = p && farmOn(p);
  return f ? ['Earn', `${f.apr != null ? `${aprText(f.apr)} on ` : ''}${f.name} →`, '', `Deepen ${f.name} privately: add liquidity and farm it`, `/#farm/private-${Number(f.pid)}`] : null;
}

let PENDING = null;
async function pendingState(h, seen) {
  let t;
  try { t = await wallet.trace?.(h, seen, { read: rpc }); } catch { return {}; }
  if (t?.landed) return { rc: t.landed };
  return t?.replaced ? { gone: true } : {};
}
async function landed(h, from, what) {
  const t0 = Date.now();
  let seen = null;
  try { return await wallet.receipt(h); }
  catch (e) {
    if (e?.replaced) throw Object.assign(new Error(`${txLink(h)} was cancelled or replaced in your wallet before it was mined, so nothing was swapped.`), { html: true });
    seen = e?.seen || null;
  }
  PENDING = { h, from, s: what, seen }; remember(h, `${what} · not confirmed yet`); paintRecent();
  for (let gone = 0; Date.now() - t0 < 30 * 60e3; ) {
    say(`Sent ${txLink(h)}. Not confirmed yet, ${Math.round((Date.now() - t0) / 60e3)} minutes on: still waiting for it to land. Do not send it again.`);
    await new Promise((r) => setTimeout(r, 15e3));
    const st = await pendingState(h, seen);
    if (st.rc) { PENDING = null; return st.rc; }
    if (st.gone && ++gone > 1) { PENDING = null; throw Object.assign(new Error(`${txLink(h)} was cancelled or replaced in your wallet before it was mined, so it never ran and nothing was swapped.`), { html: true }); }
    if (!st.gone) gone = 0;
  }
  throw Object.assign(new Error(`${txLink(h)} is still not confirmed. Check it on Etherscan before sending anything again; this card looks for it before its next swap.`), { html: true });
}
async function pendingHolds() {
  if (!PENDING) return false;
  const { h, s, seen } = PENDING, st = await pendingState(h, seen);
  if (st.rc) { PENDING = null; remember(h, st.rc.status === '0x1' ? s : `${s} · failed`); paintRecent(); H.onDone?.(); readBalances().then(paintSides, () => {}); return false; }
  if (st.gone) { PENDING = null; say(`Your last swap ${txLink(h)} was cancelled or replaced in your wallet before it was mined, so it never ran. Nothing was swapped: press again to swap.`, '', true); return true; }
  say(`Your last swap ${txLink(h)} is not confirmed yet. Check it on Etherscan before sending another.`, '', true);
  return true;
}
async function go() {
  if ($('#go').dataset.ask) { $('#amt').focus(); return; }
  if (unconfirmed()) { if ($('#go').textContent === 'Connect wallet') await H.connect(); return; }
  const mk = moveOf();
  if (mk) { if (!S.busy && !S.mq?.busy) H.moves.go(mk, S.amt); return; }
  if (exiting()) { if (S.q?.err) requote(true); else await exitGo(); return; }
  if (!picked() && S.q?.start && !S.q.busy && isEth(S.pay) && !S.inP && !S.busy) { if (!W.account) { await H.connect(); return; } H.moves?.startPool?.(S.q.start, parseUnits(S.amt, 18)); return; }
  const kind = kindOf(S.pay, S.get), r = picked();
  if (S.busy) return;
  if (hopActive()) {
    if (!W.account) { await H.connect(); return; }
    await hopGo(); return;
  }
  if (!r) { if (S.q?.err) requote(true); return; }
  if (mintAlt() && $('#go').textContent === mintAlt()[0]) { location.href = mintAlt()[1]; return; }   // (the press does what its button says)
  if (S.q.wei !== parseUnits(S.amt, tokenOf(S.pay)?.dec ?? 18)) { requote(true); return; }   // (the price is for another amount than the one on the card: that one is read first)
  S.note = '';
  if (kind === 'private' || kind === 'pout' || kind === 'pin') { await privateGo(r, kind); return; }
  if (laterOn(kind)) {
    if (!W.account) { await H.connect(); return; }
    if (!picked()?.hop && LATER.fee == null) { await readFee(); return; }
    await laterGo(); return;
  }
  if (!W.account) { await H.connect(); return; }
  if (kind === 'zap' && !H.key?.session?.unlocked) { await H.connect({ key: true }); return; }
  if (PENDING) { S.busy = true; paintQuote(); const held = await pendingHolds().catch(() => true); S.busy = false; paintQuote(); if (held) return; }
  const from = W.account, P = { kind, r, q: S.q, wei: S.q.wei, slip: S.slip, floor: (r.out * BigInt(10000 - S.slip)) / 10000n, pay: S.pay, get: S.get, to: recipient(), hold: S.hold && r.k === S.want };
  if (S.toBad) return;
  if (['tac', 'any', 'in', 'out', 'agg'].includes(P.kind) && !isEth(P.pay)) { S.busy = true; paintQuote(); say('Reading the price again…'); const plan = await relayPlan(from).catch(() => null); S.busy = false; if (plan) { await relayGo(P, from, plan); return; } }
  S.busy = true; approved = ''; zeroed = ''; paintQuote();
  if (P.kind === 'zap' && H.moves?.zapShield && await zapOne(P)) { S.busy = false; paintQuote(); return; }
  const beforeP = P.to ? null : balanceNow(P.get, from).catch(() => null);
  let before = null, out = false;   // (`out`: the wallet has the swap, so whether it was sent is the wallet's to say)
  try {
    say('Reading the price again…');
    const tx = await preparing(P, from);
    if (!tx) return;
    before = await beforeP;
    say((P.said || '') + (P.to ? `Confirm the swap in your wallet. It sends the ${esc(tokenOf(P.get).sym)} to ${whoH(P.to)}.` : 'Confirm the swap in your wallet.'));
    out = true;
    const h = await wallet.sendTx({ to: tx.to, data: tx.data, value: tx.value || 0n, from, label: 'Swap' });
    say(`Sent ${txLink(h)}. Waiting for it to land…`);
    live('Swap sent');
    const rc = await landed(h, from, `${tidy(amtFmt(P.wei, tokenOf(P.pay).dec))} ${tokenOf(P.pay).sym} → ${tidy(amtFmt(P.r.out, tokenOf(P.get).dec))} ${tokenOf(P.get).sym}${P.to ? ` · to ${who(P.to)}` : ''}`);
    if (rc.status !== '0x1') { remember(h, `${tidy(amtFmt(P.wei, tokenOf(P.pay).dec))} ${tokenOf(P.pay).sym} → ${tokenOf(P.get).sym} · failed`); paintRecent(); throw Object.assign(new Error(`The transaction failed (${txLink(h)}). Nothing was swapped.`), { html: true }); }
    reward(rowPts(P.r, P.q));
    const after = P.to ? null : await balanceNow(P.get, from).catch(() => null), got = before != null && after != null ? after - before : null;
    if (P.kind === 'zap') { await zapOn(P, got, h); live('Swap done'); readBalances().then(() => paintSides()); return; }
    const g = tokenOf(P.get), where = P.to ? whoH(P.to) : 'your wallet';
    S.lastBuy = P.get === lc(R.TAC) && got > 0n ? got : null;
    if (P.to) { S.to = null; S.toOpen = false; S.toBad = ''; $('#to-in').value = ''; }
    S.amt = ''; S.q = null; S.seq++; S.busy = false; changed(); paint();
    say(`Done ${txLink(h)}: ${isEth(P.get) ? `about ${tidy(amtFmt(P.r.out, g.dec))} ETH to ${where}` : P.to ? `about ${tidy(amtFmt(P.r.out, g.dec))} ${esc(g.sym)} sent to ${where}` : got != null && got > 0n ? `${tidy(amtFmt(got, g.dec))} ${esc(g.sym)} in your wallet` : `${esc(g.sym)} sent to your wallet`}.${!isEth(P.get) && !P.to ? ` <button type="button" class="link" data-watch="${esc(g.addr)}">Add ${esc(g.sym)} to your wallet</button>` : ''}${S.lastBuy && H.farmIt ? ` · <button type="button" class="link" data-farm-it>Farm it</button>` : ''}`, 'ok', true);
    remember(h, `${tidy(amtFmt(P.wei, tokenOf(P.pay).dec))} ${tokenOf(P.pay).sym} → ${tidy(amtFmt(got != null && got > 0n && !isEth(P.get) ? got : P.r.out, g.dec))} ${g.sym}${P.to ? ` · to ${who(P.to)}` : ''}`); paintRecent();
    live('Swap done'); H.onDone?.();
    readBalances().then(() => paintSides());
    readPrices().catch(() => {});
  } catch (e) {
    S.busy = false; paintQuote();
    say(e instanceof UserStopped || e?.userStopped ? declinedWords(e, unsent()) : `<span class="err">${e?.html ? e.message : readFail(e) ? cutOff(out) : esc(wordsOf(e)).slice(0, 300)}</span>`, '', true);
  } finally { S.busy = false; }
}
const zapOneOf = (r) => {
  const coin = r?.zap && H.moves?.zapShield ? H.moves.poolCoin?.(S.get) || H.moves.zapCoinNow?.(S.get) : null, wrap = coin ? R.zapWrapAmount(r.zap.amountLimit, coin.scale) : 0n;
  return wrap > 0n ? { wrap, back: r.zap.amountOut > wrap ? r.zap.amountOut - wrap : 0n } : null;
};
async function zapOne(P) {
  const coin = H.moves.poolCoin?.(P.get) || await H.moves.zapCoin?.(P.get);
  if (!coin) return false;
  let plan;
  try {
    await chainTime();
    if (!S.chainT) return false;
    const dl = chainDeadline(1200);
    say('Reading the price again…');
    const q = await atMin((slippageBps) => within(buyQuote({ to: R.CONF_ROUTER, tokenOut: P.get, amount: P.wei, slippageBps, deadline: dl }), 20e3, 'zQuoter did not answer in time.'), (x) => x.amountOut, (x) => x.amountLimit, P.r?.min, P.slip);
    if (!q) return false;
    if (q.amountOut < P.floor || q.amountLimit < (P.r?.min ?? P.floor)) { say('The price moved below the least you accept. Nothing was sent; the quote above is the new one.', '', true); S.busy = false; requote(true); return true; }
    plan = R.zapShieldPlan({ quote: q, tokenOut: P.get, wei: P.wei, scale: coin.scale, deadline: dl });
    if (plan.why) return false;
  } catch { return false; }
  say('');
  try { return (await H.moves.zapShield(P.get, plan)) !== false; }
  catch (e) { say(`<span class="err">${esc(wordsOf(e)).slice(0, 300)}</span>`, '', true); return true; }
}
async function zapOn(P, got, h) {
  const g = tokenOf(P.get);
  S.amt = ''; S.q = null; S.seq++; S.busy = false; changed(); paint();
  if (!(got > 0n)) { say(`The swap landed (${txLink(h)}), but how much ${esc(g.sym)} it brought could not be read. It is in your wallet: pick ${esc(g.sym)} and press Shield to make it private.`, '', true); return; }
  say(`Bought ${txLink(h)}: ${tidy(amtFmt(got, g.dec))} ${esc(g.sym)} in your wallet. Making it private…`);
  try { await H.moves.shield(P.get, got); }
  catch (e) { say(`<span class="err">${txLink(h)} bought ${tidy(amtFmt(got, g.dec))} ${esc(g.sym)}, which is in your wallet and not private yet. Pick ${esc(g.sym)} and press Shield to finish. ${esc(e?.message || '')}</span>`, '', true); }
}
let GR_LIVE = null;
const RELAY_KINDS = ['tac', 'any', 'in', 'out', 'agg'];
const relayNoEth = (kind) => !!(GR_LIVE && W.account && RELAY_KINDS.includes(kind) && !isEth(S.pay) && S.bal[lc(R.ZERO)] != null && S.gasPrice && GR.needsRelay({ ethWei: S.bal[lc(R.ZERO)], gasPriceWei: S.gasPrice }));
const relayLiveCheck = () => { if (GR_LIVE == null) light('eth_getCode', [GR.GAS_RELAY[1], 'latest']).then((c) => { GR_LIVE = String(c).length > 2; if (GR_LIVE) paintQuote(); }, () => {}); };
async function relayPlan(from) {
  const relay = GR.GAS_RELAY[1];
  if (GR_LIVE == null) GR_LIVE = String(await rpc('eth_getCode', [relay, 'latest']).catch(() => '0x')).length > 2;
  if (!GR_LIVE) return null;
  const [ethWei, gasPrice] = await Promise.all([rpc('eth_getBalance', [from, 'latest']).then(BigInt), rpc('eth_gasPrice', []).then(BigInt)]);
  return GR.needsRelay({ ethWei, gasPriceWei: gasPrice }) ? { gasPrice } : null;
}
const kyberEthTo = async (token, wei) => {
  const r = await fetch(`https://aggregator-api.kyberswap.com/ethereum/api/v1/routes?${new URLSearchParams({ tokenIn: '0xEeeeeEeeeEeEeeEeEeeEeEEEeeeeEeeeeeeeEEeE', tokenOut: token, amountIn: String(wei) })}`, { signal: AbortSignal.timeout(8000) }).then((q) => (q.ok ? q.json() : null)).catch(() => null);
  const o = r?.data?.routeSummary?.amountOut;
  return /^\d+$/.test(String(o ?? '')) ? BigInt(o) : null;
};
let RELAY_MODE = null;
async function relayGo(P, from, plan) {
  S.busy = true; paintQuote();
  let out = false;   // (the relay may have the order)
  try {
    const relay = GR.GAS_RELAY[1], pt = tokenOf(P.pay), gt = tokenOf(P.get), dest = P.to || from, tac = lc(R.TAC);
    say('No ETH needed: reading the price and the fee…');
    RELAY_MODE = { amountIn: P.wei };
    let tx, amt;
    const sent = { ...P, to: dest };
    try { tx = await preparing(sent, relay); amt = RELAY_MODE.amountIn; } finally { RELAY_MODE = null; }
    if (!tx) return;
    P.r = sent.r;
    if (tx.value && BigInt(tx.value) !== 0n) throw new Error('This route sends ETH, so it cannot be paid for in TAC. Nothing was sent.');
    const call = { to: tx.to, data: tx.data }, min = P.floor;
    const permitTok = !!GR.PERMIT_TOKENS[lc(P.pay)], bal = (k) => S.bal[k] ?? 0n;
    // (a fee in the coin paid is held against the amount itself, below, price or none; one in TAC is only taken where both have a price to be held to)
    const feeOk = (k, f) => { const fu = usdOf(lc(k), f), su = usdOf(lc(P.pay), amt); return lc(k) !== lc(P.pay) && (fu == null || su == null) ? false : !(fu > 25) && !(su != null && fu * 4 > su); };
    let feeToken = P.pay, fee = await GR.feeFor({ gasPriceWei: plan.gasPrice, ethToToken: (w) => kyberEthTo(P.pay, w) });
    if (permitTok && lc(P.pay) !== tac) { const ft = await GR.feeFor({ gasPriceWei: plan.gasPrice, ethToToken: (w) => kyberEthTo(R.TAC, w) }); if (ft != null && bal(tac) >= ft && feeOk(tac, ft)) { feeToken = R.TAC; fee = ft; } }
    if (fee == null) throw new Error('Could not price the network fee. Nothing was sent.');
    if (!feeOk(feeToken, fee)) throw new Error(`The network fee is too high for this swap right now (${tidy(amtFmt(fee, lc(feeToken) === tac ? 18 : pt.dec))} ${lc(feeToken) === tac ? 'TAC' : esc(pt.sym)}). Swap more, add a little ETH, or try when gas is lower. Nothing was sent.`);
    if (lc(feeToken) === lc(P.pay) && fee * 4n > amt) throw new Error(`The network fee (${tidy(amtFmt(fee, pt.dec))} ${esc(pt.sym)}) is more than a quarter of this swap. Swap more, or add a little ETH. Nothing was sent.`);
    const total = lc(feeToken) === lc(P.pay) ? amt + fee : amt;
    if (bal(lc(P.pay)) < total) throw new Error(`Not enough ${esc(pt.sym)}: the swap and the network fee need ${tidy(amtFmt(total, pt.dec))}.`);
    const { order, data } = GR.buildOrder({ payer: from, tokenIn: P.pay, amountIn: amt, feeToken, fee, tokenOut: isEth(P.get) ? R.ZERO : P.get, minOut: min, recipient: dest, target: call.to, data: call.data, now: chainNow() });
    const feeTxt = `${tidy(amtFmt(fee, lc(feeToken) === tac ? 18 : pt.dec))} ${lc(feeToken) === tac ? 'TAC' : esc(pt.sym)}`;
    let inPermit = GR.NO_PERMIT, feePermit = GR.NO_PERMIT, p2 = GR.NO_P2;
    const dl = chainNow() + 900;
    const beforeP = P.to ? null : balanceNow(P.get, from).catch(() => null);
    say(`${sent.said || ''}Sign the swap in your wallet. ${feeTxt} pays the network fee: no ETH is needed.`);
    if (permitTok) {
      const nonceOf = async (t) => wordAt(await ethCall(t, '0x7ecebe00' + addrWord(from)), 0);
      const sp = async (t, value) => { const td = GR.permitTypedData({ token: t, owner: from, value, nonce: await nonceOf(t), deadline: dl }); return { value: String(value), deadline: String(dl), ...GR.splitSig(await signTyped(td, from)) }; };
      inPermit = await sp(P.pay, total);
      if (lc(feeToken) !== lc(P.pay)) feePermit = await sp(feeToken, fee);
    } else {
      const allow = wordAt(await ethCall(P.pay, '0xdd62ed3e' + addrWord(from) + addrWord(GR.PERMIT2)), 0);
      if (allow < total) throw new Error(`${esc(pt.sym)} has not been approved for Permit2 from this wallet yet, which takes one transaction with a little ETH. Nothing was sent.`);
      const pn = wordAt(await ethCall(GR.PERMIT2, '0x927da105' + addrWord(from) + addrWord(P.pay) + addrWord(relay)), 2);
      const b = GR.permit2TypedData({ details: [{ token: P.pay, amount: total, expiration: dl, nonce: pn }], owner: from, deadline: dl });
      p2 = { use: true, batch: b.batch, sig: await signTyped(b.typed, from) };
    }
    const signature = await signTyped(GR.orderTypedData(order), from);
    say('Sending it to the relay…');
    const before = await beforeP;
    const r = await fetch(`${API}/gas/order`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order: { order, data, signature, inPermit, feePermit, p2 } }), signal: AbortSignal.timeout(15e3) }).then((q) => q.json()).catch(() => null);
    if (r && !r.ok) throw new Error(GR.orderRefusal(r, calmText));
    out = true;
    if (!r) say('The relay did not answer. Checking whether it took the order…');
    const usedSel = '0xad04dc3f' + addrWord(from) + BigInt(order.nonce).toString(16).padStart(64, '0');
    say('Waiting for the relay to send it. Nothing leaves your wallet unless the swap lands.');
    let done = false, read = false;
    const t0 = Date.now(), end = t0 + Math.max(0, Number(order.deadline) - chainNow() + 15) * 1000;
    while (Date.now() < end && !done) {
      await new Promise((q) => setTimeout(q, 3000)); done = wordAt(await ethCall(relay, usedSel).then((x) => { read = true; return x; }, () => { read = false; return '0x'; }), 0) === 1n;
      if (!done) say(`Waiting for the relay to send it (${Math.round((Date.now() - t0) / 1000)} s). Nothing leaves your wallet unless the swap lands.`);
    }
    const ran = done ? await rpc('eth_blockNumber', []).then((h) => rpc('eth_getLogs', [{ address: relay, topics: ['0x533053a5fad9470861fb5df750d47e5f011faa03daba05299fe4bdc65f52d519', '0x' + addrWord(from), null, '0x' + BigInt(order.nonce).toString(16).padStart(64, '0')], fromBlock: '0x' + (BigInt(h) > 200n ? BigInt(h) - 200n : 0n).toString(16), toBlock: 'latest' }])).then((l) => l?.[0]?.transactionHash || null, () => null) : null;
    if (!done && !read) throw new Error('The relay’s answer could not be read, so it may have sent the order. Check your wallet before sending anything more.');
    if (!done) throw new Error('The relay did not send it before the order expired. Nothing was spent. Try again.');
    const after = P.to ? null : await balanceNow(P.get, from).catch(() => null), got = before != null && after != null ? after - before : null;
    if (P.to) { S.to = null; S.toOpen = false; S.toBad = ''; $('#to-in').value = ''; }
    S.amt = ''; S.q = null; S.seq++; S.busy = false; changed(); paint();
    say(`Done: ${got != null && got > 0n ? `${tidy(amtFmt(got, gt.dec))} ${esc(gt.sym)} in your wallet` : `about ${tidy(amtFmt(P.r.out, gt.dec))} ${esc(gt.sym)} to ${whoH(dest)}`}. The network fee was ${feeTxt}.${ran ? ` ${txLink(ran)}` : ''}`, 'ok', true);
    if (ran) { remember(ran, `${tidy(amtFmt(P.wei, pt.dec))} ${pt.sym} → ${tidy(amtFmt(got != null && got > 0n ? got : P.r.out, gt.dec))} ${gt.sym}${P.to ? ` · to ${who(P.to)}` : ''}`); paintRecent(); }
    live('Swap done'); H.onDone?.();
    readBalances().then(() => paintSides());
    readPrices().catch(() => {});
  } catch (e) {
    S.busy = false; paintQuote();
    say(e instanceof UserStopped || e?.userStopped ? declinedWords(e, 'Nothing was sent.') : `<span class="err">${e?.html ? e.message : readFail(e) ? cutOff(out, 'The chain could not be read just now, so nothing was sent.') : esc(wordsOf(e)).slice(0, 300)}</span>`, '', true);
  } finally { S.busy = false; }
}
const balanceNow = async (k, who) => (isEth(k) ? BigInt(await rpc('eth_getBalance', [who, 'latest'])) : wordAt(await ethCall(k, '0x70a08231' + addrWord(who)), 0));

// A press whose reading failed in passing makes it once more by itself, as long as the wallet has been asked for nothing: nothing can happen twice.
async function preparing(P, from) {
  const was = prompts;
  try { return await prepare(P, from); } catch (e) {
    if (e?.html || prompts !== was || !unread(e)) throw e;
    say('That read got no answer. Reading the price once more…');
    await new Promise((r) => setTimeout(r, 800));
    return prepare(P, from);
  }
}
async function prepare(P, from) {
  const floorFor = (out) => { const f = (out * BigInt(10000 - P.slip)) / 10000n; return f > P.floor ? f : P.floor; };
  await chainTime();
  if (!S.chainT) throw new Error('Could not read the chain’s clock, which the swap’s deadline counts from. Nothing was sent; try again.');
  const dl = chainDeadline(1200), dest = P.to || from;
  const miss = lost, moved = (q) => { if (!q && lost !== miss) throw notRead(); say('The price moved below the least you accept. Nothing was sent; the quote above is the new one.', '', true); S.busy = false; requote(true); return null; };
  let tx;
  if (P.kind === 'tac') {
    const dir = isEth(P.pay) ? 'ETH_TO_TAC' : 'TAC_TO_ETH';
    const rt = await venues.route({ dir, amountIn: P.wei, account: from, gasPrice: gasPrice() });
    const pick = P.r.split ? rt.split : (rt.r.ranked || []).find((v) => v.venue === P.r.venue.venue);
    if (!pick && lost !== miss) throw notRead();
    if (!pick) { say('That route is no longer offered. Nothing was sent; press again for the new quote.', '', true); S.busy = false; requote(true); return null; }
    if (BigInt(pick.amountOut) < P.floor) return moved(pick);
    const floor = floorFor(BigInt(pick.amountOut)), isSplit = !!P.r.split;
    const make = (permit) => (isSplit ? venues.buildSplit({ split: pick, account: from, to: dest, minOut: floor, deadline: dl, permit }) : venues.build({ quote: pick, dir, account: from, to: dest, minOut: floor, deadline: dl, permit }));
    tx = make();
    if (tx.approval && RELAY_MODE) { if (lc(tx.approval.spender) !== lc(tx.to)) throw new Error('This route needs a different spender, so it cannot be paid for in TAC. Pick another route or add a little ETH.'); RELAY_MODE.amountIn = P.wei; }
    else if (tx.approval) tx = await withAccess({ tx, make, from, dl, permit: pick.venue === 'precision' || pick.venue === 'tacit-amm' || isSplit });
  } else if (P.kind === 'amm') {
    const q = await R.quoteAmm({ ethCall, tokenIn: isEth(P.pay) ? R.ZERO : P.pay, tokenOut: isEth(P.get) ? R.ZERO : P.get, amountIn: P.wei });
    if (!q || q.amountOut < P.floor) return moved(q);
    const floor = floorFor(q.amountOut);
    let permit = null;
    if (!isEth(P.pay)) {
      const acc = await R.readAccess({ ethCall, token: P.pay, owner: from, spender: R.TACIT_AMM });
      if (acc.allowed < q.amountIn) {
        say(`Sign the permit for your ${esc(tokenOf(P.pay).sym)} in your wallet. The signature costs nothing.`);
        const accR = await R.readAccess({ ethCall, token: P.pay, owner: from, spender: R.CONF_ROUTER });
        permit = await signedOr(async () => R.splitSig(await signTyped(R.permitTyped({ token: P.pay, name: 'Tacit Token', version: '1', owner: from, spender: R.CONF_ROUTER, value: q.amountIn, nonce: accR.nonce, deadline: dl }), from)),
          async () => { await approve(P.pay, R.TACIT_AMM, q.amountIn, from, acc.allowed); return null; });
      }
    }
    tx = R.buildAmm({ quote: q, account: from, to: dest, minOut: floor, deadline: dl, permit });
  } else if (P.kind === 'any') {
    const q = await within(R.quoteAnyToTac({ ethCall, venues, token: P.pay, amountIn: P.wei, account: from, slippageBps: P.slip, deadline: dl }), 15e3, 'zQuoter did not answer in time. Nothing was sent; try again.');
    if (!q || q.tacOut < P.floor) return moved(q);
    const floor = floorFor(q.tacOut), access = await anyAccess(q, from);
    tx = R.buildAnyToTac({ quote: q, account: from, to: dest, minOut: floor, keccak256: keccak_256, access });
  } else if (P.kind === 'out') {
    const q = await atMin((slippageBps) => within(R.quoteTacitToToken({ ethCall, venues, tokenIn: P.pay, tokenOut: P.get, amountIn: P.wei, account: from, to: dest, slippageBps, deadline: dl }), 20e3, 'zQuoter did not answer in time. Nothing was sent; try again.'), (x) => x.out, (x) => x.min, P.r.min, P.slip);
    if (!q || q.out < P.floor || q.min < (P.r.min ?? P.floor)) return moved(q);
    tx = R.buildTacitToToken({ quote: q, account: from, to: dest, venues, access: await tacitAccess(P.pay, q.amountIn, from, dl) });
  } else if (P.kind === 'in') {
    { const live = await R.ammRouteLive({ ethCall }); if (live !== true) { if (live === false) S.ammRoute = false; say(live === false ? 'That swap is not available right now. Nothing was sent.' : 'Could not check that swap right now. Nothing was sent; try again.', '', true); S.busy = false; paint(); return null; } }
    const q = await within(R.quoteTokenToTacit({ ethCall, token: P.pay, tokenOut: P.get, amountIn: P.wei, account: from, to: dest, slippageBps: P.slip, deadline: dl }), 20e3, 'zQuoter did not answer in time. Nothing was sent; try again.');
    if (!q || q.out < P.floor) return moved(q);
    tx = R.buildTokenToTacit({ quote: q, account: from, to: dest, minOut: floorFor(q.out), access: await anyAccess(q, from) });
  } else if (P.kind === 'agg') {
    return prepareAgg(P, from, dl, dest);
  } else if (P.kind === 'zap') {
    const q = await atMin((slippageBps) => within(buyQuote({ to: from, tokenOut: P.get, amount: P.wei, slippageBps, deadline: dl }), 20e3, 'zQuoter did not answer in time. Nothing was sent; try again.'), (x) => x.amountOut, (x) => x.amountLimit, P.r.min, P.slip);
    if (!q || q.amountOut < P.floor || q.amountLimit < (P.r.min ?? P.floor)) return moved(q);
    tx = { to: R.ZROUTER, data: q.callData, value: q.msgValue };
  } else throw new Error('Nothing to do for this pair.');
  if (RELAY_MODE) return tx;
  say('Checking it first…');
  await runsFirst(tx, from);
  return tx;
}
const unread = (e) => readFail(e) || /timed out|did not answer/i.test(String(e?.message || ''));
// What a refused run says. `notTaken`: the token could not be taken from the wallet (zRouter's error, Solady's and OpenZeppelin's, or in words). `notPaid`: what was bought could not be handed
// over (zRouter and the forwarders, for a token and for ETH; a Uniswap v4 pool, which wraps the token's own error; v2 and v3 pools, in words). A wallet asked as a node puts the error inside its own.
const saysOf = (e) => /0x[0-9a-f]{8,}/i.exec(String(e?.data?.originalError?.data || e?.data?.data || e?.data || ''))?.[0].toLowerCase() || '', wordsIn = (e) => String(e?.message || '');
const notTaken = (e) => /^0x(7939f424|13be252b|fb8f41b2)/.test(saysOf(e)) || /allowance|transfer.?from.?failed/i.test(wordsIn(e));
const notPaid = (e) => /^0x(90b8ec18|b12d13eb|90bfb865[0-9a-f]*(f27f64e4|f4b3b1bc)0*$)/.test(saysOf(e)) || /\bTF\b|TRANSFER_FAILED/.test(wordsIn(e));
// A transaction is run against the chain before the wallet is asked for it; a run no node answered is asked for once more, and is never taken for one that failed.
// (The nodes learn of a block up to a few seconds apart. For a block after an approval is mined one of them can still be behind it, and says the token may not be taken: that is not the
// route's doing, so the same run is made again until the approval is known.)
const BEHIND_MS = 12e3;
const dryRun = async (tx, from) => {
  const run = async () => { const sim = await venues.simulate({ tx, from }); return !sim.ok && unread(sim.error) ? venues.simulate({ tx, from }) : sim; };
  let sim = await run();
  while (!sim.ok && notTaken(sim.error) && Date.now() - approvedAt < BEHIND_MS) { say('Waiting for the network to see your approval…'); await new Promise((r) => setTimeout(r, 1000)); sim = await run(); }
  return sim;
};
async function runsFirst(tx, from, lead = 'This swap would fail') {
  const sim = await dryRun(tx, from);
  if (!sim.ok) throw Object.assign(new Error(unread(sim.error) ? `${unsent('The swap could not be checked just now')} Try again in a moment.` : `${unsent(lead)} Try a smaller amount or try again.`), { html: true });
}
// The public swap at the press: the route on screen, read again, held to the least the card showed, checked, and run against the chain before the wallet is asked. When it cannot be filled
// after all, the next best one that still pays that least takes its place (AGG_TRIES routes at most), so nobody presses again over one aggregator's bad minute. A route picked by hand is not
// exchanged for another. One signature or approval serves them all: each takes the same amount through the same router.
const AGG_TRIES = 3;
async function prepareAgg(P, from, dl, dest) {
  const first = P.r, least = first.min ?? P.floor, pt = tokenOf(P.pay), gt = tokenOf(P.get), avoid = (r) => shun(r.sv.id, P.pay, P.get);
  const line = [first, ...(P.hold ? [] : P.q?.rows || []).filter((r) => r.k !== first.k && (r.sv || r.agg) && r.out >= P.floor && !(r.sv && shunned(r.sv.id, P.pay, P.get))).sort((a, b) => netOf(b) - netOf(a))]
    .slice(0, AGG_TRIES).map((r) => ({ r }));
  const alone = line.length === 1;
  // one route, read again: what it pays and how to send it, or why not (`no`)
  const solver = async (r, again) => {
    // (the route that was run for this quote moments ago is sent as it was: it is run again below, as this wallet's)
    const v = SV.solverOf(r.sv.id), had = !again && !RELAY_MODE && r.firm?.slip === P.slip && now() - r.firm.at <= 30 ? r.firm.f : null;
    const f = had || await SV.firm(v.id, { tokenIn: P.pay, tokenOut: P.get, amountIn: P.wei, decIn: pt.dec, decOut: gt.dec, slippageBps: P.slip }, r.sv.ctx, line.length ? 6000 : 10000);
    if (!f) return { no: 'has no route for this right now' };
    const pays = f.out == null ? null : r.named ? (f.out * r.out) / r.named : f.out;   // (what it names, taken to what its route paid when it was run)
    if (pays != null && pays < P.floor) return { no: 'moved below the least you accept', moved: true };
    const cut = ((pays ?? P.floor) * BigInt(10000 - P.slip)) / 10000n, min = cut > P.floor ? cut : P.floor;
    const call = SV.snwapCall({ tokenIn: P.pay, tokenOut: P.get, amountIn: P.wei, to: dest, minOut: min, fwd: v.fwd, router: f.router, data: f.data });
    const why = checkSnwapCall(call.data, { to: dest, tokenIn: P.pay, tokenOut: P.get, amount: P.wei, minOut: min, executor: v.fwd });
    if (why) { avoid(r); return { no: `was refused (${why})`, refused: why }; }
    return { out: pays ?? r.out, still: !!had, make: async (access) => snwapTx(call, P, access) };
  };
  const pools = async (r, again) => {
    const shown = r.agg;
    const still = !again && !!shown && now() - (r.at || 0) <= 90 && lc(shown.to) === lc(dest) && lc(shown.refundTo) === lc(from) && shown.amountIn === P.wei && lc(shown.tokenIn) === lc(P.pay) && lc(shown.tokenOut) === lc(P.get) && shown.slippageBps === P.slip && shown.min >= least;
    const q = still ? shown : await atMin((slippageBps) => within(A.bestRoute({ ethCall, to: dest, refundTo: from, tokenIn: P.pay, tokenOut: P.get, amountIn: P.wei, slippageBps, deadline: dl, quick: true, patience: 4000 }), 20e3, 'zQuoter did not answer in time. Nothing was sent; try again.'), (x) => x.out, (x) => x.min, least, P.slip);
    if (!q || q.out < P.floor || q.min < least) return { no: 'moved below the least you accept', moved: true };
    return { out: q.out, still, make: (access) => aggTx(q, from, access) };
  };
  let access = null, last = null, why = '', moved = true, unpaid = true;
  const failed = [];   // (set aside for a while, unless the token itself turned every one of them down)
  while (line.length) {
    const { r, again } = line.shift();
    let t;
    try { t = r.sv ? await solver(r, again) : await pools(r, again); } catch (e) { t = { no: 'did not answer', err: e }; }
    if (!t.no) {
      if (!isEth(P.pay)) access ||= await anyAccess({ token: P.pay, maxIn: P.wei, deadline: dl }, from, { permit2: false });
      const tx = await t.make(access);
      if (!RELAY_MODE) {
        say('Checking it first…');
        const sim = await dryRun(tx, from);
        if (!sim.ok && unread(sim.error)) throw Object.assign(new Error(`${unsent('The swap could not be checked just now')} Try again in a moment.`), { html: true });
        if (!sim.ok && t.still) { line.unshift({ r, again: true }); continue; }   // (a route kept from the quote was sent as it was: read again before another is looked for)
        if (!sim.ok) { if (r.sv) failed.push(r); t = { no: 'would fail', fails: true, unpaid: notPaid(sim.error) }; }
      }
      if (!t.no) {
        failed.forEach(avoid);
        if (r !== first) {
          P.r = { ...r, out: t.out }; P.said = `${esc(first.name)} ${esc(why)}, so this goes through ${esc(r.name)}: about ${tidy(amtFmt(t.out, gt.dec))} ${esc(gt.sym)}. `;
          const row = S.q?.rows?.find((x) => x.k === r.k); if (row) { row.out = t.out; S.pick = r.k; paintQuote(); }
        }
        return tx;
      }
    }
    if (r === first) why = t.no;
    last = { ...t, r }; moved &&= !!t.moved; unpaid &&= !!t.unpaid;
    if (line.length) say(`${esc(r.name)} ${esc(t.no)}. Trying ${esc(line[0].r.name)}…`);
  }
  const over = (m) => { say(m, '', true); S.busy = false; S.hold = false; requote(true); return null; };
  if (moved) return over(`${unsent('The price moved below the least you accept')} The quote above is the new one.`);
  // (routes that share nothing but the token they pay out, all stopped at handing it over: it is the token, or the address, and no other route or later press changes that)
  if (!alone && unpaid) return over(`${unsent(`${esc(gt.sym)} could not be paid to ${P.to ? whoH(P.to) : 'your address'} by any route`)} ${isEth(P.get) ? 'The address does not accept ETH.' : 'The token itself refuses it: it may limit who can hold it, or how much.'}`);
  failed.forEach(avoid);
  if (!alone) return over(`${unsent('None of the routes for this swap would go through just now')} The prices are read again.`);
  if (last.refused) return over(`${esc(first.name)}’s route was refused (${esc(last.refused)}). ${unsent()} The next best route is shown.`);
  if (last.fails && first.sv) return over(`${unsent(`${esc(gt.sym)} through ${esc(first.name)} would fail`)} The next best route is shown.`);
  if (last.fails) throw Object.assign(new Error(`${unsent('This swap would fail')} Try a smaller amount or try again.`), { html: true });
  if (last.err) throw last.err;
  return over(`${esc(first.name)} ${esc(last.no)}. ${unsent()} The quote above is the new one.`);
}
async function withAccess({ tx, make, from, dl, permit }) {
  const acc = await R.readAccess({ ethCall, token: R.TAC, owner: from, spender: tx.approval.spender });
  if (acc.allowed >= tx.approval.amount) return tx;
  if (permit) {
    say('Sign the permit for your TAC in your wallet. The signature costs nothing.');
    try {
      const sig = R.splitSig(await signTyped(R.permitTyped({ token: R.TAC, name: 'Tacit Token', version: '1', owner: from, spender: tx.approval.permitSpender || tx.approval.spender, value: tx.approval.amount, nonce: acc.nonce, deadline: dl }), from));
      return make({ value: tx.approval.amount, deadline: dl, ...sig });
    } catch (e) {
      if (e instanceof UserStopped || e?.userStopped || /account changed/i.test(e?.message || '') || !cantSign(e)) throw e;
      say('Your wallet cannot sign a permit. Approve the TAC for this pool in your wallet.');
    }
  }
  await approve(R.TAC, tx.approval.spender, tx.approval.amount, from, acc.allowed);
  return tx;
}
const cantSign = (e) => [-32601, 4200].includes(e?.code) || /wrong length|not supported|unsupported|does not support|method .*not (found|available|implemented)/i.test(String(e?.message || e || ''));
async function signedOr(sign, instead) {
  try { return await sign(); }
  catch (e) {
    if (e instanceof UserStopped || e?.userStopped || /account changed/i.test(e?.message || '') || !cantSign(e)) throw e;
    say('Your wallet cannot sign a permit. Approve the token in your wallet instead.');
    return instead();
  }
}
async function tacitAccess(token, amount, from, dl) {
  if (RELAY_MODE) { RELAY_MODE.amountIn = amount; return { kind: 'approved' }; }
  const t = tokenOf(lc(token)), acc = await R.readAccess({ ethCall, token, owner: from });
  if (acc.balance < amount) throw new Error(`Not enough ${t.sym}.`);
  if (acc.allowed >= amount) return { kind: 'approved' };
  say(`Sign the permit for your ${esc(t.sym)} in your wallet. The signature costs nothing.`);
  return signedOr(async () => ({ kind: 'permit', value: amount, deadline: dl, ...R.splitSig(await signTyped(R.permitTyped({ token, name: 'Tacit Token', version: '1', owner: from, spender: R.ZROUTER, value: amount, nonce: acc.nonce, deadline: dl }), from)) }),
    async () => { await approve(token, R.ZROUTER, amount, from, acc.allowed); return { kind: 'approved' }; });
}
async function aggTx(q, from, access = null) {
  if (isEth(q.tokenIn)) return { to: R.ZROUTER, data: q.callData, value: q.value };
  access ||= await anyAccess({ token: q.tokenIn, maxIn: q.amountIn, deadline: q.deadline }, from, { permit2: false });
  const legs = R.accessLegs(access, q.tokenIn, q.amountIn, 'aggTx');
  return { to: R.ZROUTER, data: legs.length ? R.encMulticall([...legs, ...A.legsOf(q.callData)]) : q.callData, value: q.value };
}
function snwapTx(call, P, access) {
  if (!access) return call;
  const legs = R.accessLegs(access, P.pay, P.wei, 'snwapTx');
  return { to: call.to, data: legs.length ? R.encMulticall([...legs, call.data]) : call.data, value: 0n };
}
async function anyAccess(q, from, { permit2 = true } = {}) {
  if (RELAY_MODE) { RELAY_MODE.amountIn = q.maxIn ?? q.amountIn; return { kind: 'approved' }; }
  const t = tokenOf(lc(q.token)), acc = await R.readAccess({ ethCall, token: q.token, owner: from });
  if (acc.balance < q.maxIn) throw new Error(`Not enough ${t.sym}: the swap may spend up to ${tidy(amtFmt(q.maxIn, t.dec))}.`);
  if (acc.allowed >= q.maxIn) return { kind: 'approved' };
  // (a read no node answered is not "this token has no permit": that would be remembered, and each press would pay for an approval)
  if (t.permit === undefined) { const till = Date.now() + 3000; t.permit = (await tokenAt(q.token, () => Date.now() < till).catch((e) => { if (e?.unread) throw e; return null; }))?.permit ?? null; }
  // (not DAI's permit: it can only grant an allowance without limit, and one that lasts)
  if (t.permit && t.permit !== 'dai' && acc.nonce != null) {
    say(`Sign the permit for your ${esc(t.sym)} in your wallet. The signature costs nothing.`);
    const name = await tokenName(q.token);
    return signedOr(async () => ({ kind: 'permit', value: q.maxIn, deadline: q.deadline, ...R.splitSig(await signTyped(R.permitTyped({ token: q.token, name, version: t.permit, owner: from, spender: R.ZROUTER, value: q.maxIn, nonce: acc.nonce, deadline: q.deadline }), from)) }),
      async () => { await approve(q.token, R.ZROUTER, q.maxIn, from, acc.allowed); return { kind: 'approved' }; });
  }
  if (permit2 && acc.permit2 >= q.maxIn) {
    say(`Sign a Permit2 transfer of your ${esc(t.sym)} in your wallet. The signature costs nothing.`);
    const nonce = R.randomNonce();
    return { kind: 'permit2', nonce, deadline: q.deadline, signature: await signTyped(R.permit2Typed({ token: q.token, amount: q.maxIn, nonce, deadline: q.deadline }), from) };
  }
  await approve(q.token, R.ZROUTER, q.maxIn, from, acc.allowed);
  return { kind: 'approved' };
}
const NAMES = new Map();
async function tokenName(token) {
  if (NAMES.has(lc(token))) return NAMES.get(lc(token));
  const t = await R.readToken({ ethCall, keccak256: keccak_256, address: token });
  NAMES.set(lc(token), t?.name || '');
  return t?.name || '';
}
// A quote read again at the press carries its own minimum, the chosen slippage under its own output, so any dip at all would fall under the minimum on screen.
// While the fresh output still clears that minimum with room to spare, it is asked for again at the slippage that leaves the minimum where it was shown.
async function atMin(ask, outOf, minOf, least, slip) {
  const q = await ask(slip);
  if (!q || least == null || minOf(q) >= least || outOf(q) <= least) return q;
  const room = Number(((outOf(q) - least) * 10000n) / outOf(q));
  return room >= Math.max(5, Math.ceil(slip / 4)) ? (await ask(room)) || q : q;
}
let approved = '', zeroed = '', approvedAt = 0;
const unsent = (lead = '') => (approved ? `${lead ? `${lead}. ` : ''}Your approval of ${esc(approved)} went through; the swap was not sent.`
  : zeroed ? `${lead ? `${lead}. ` : ''}Your ${esc(zeroed)} allowance was set to zero; nothing else was sent.` : lead ? `${lead}, so nothing was sent.` : 'Nothing was sent.');
// A press cut short by the network: nothing went out before the wallet (or the relay) had it, and after that a missing answer is not a no.
const cutOff = (out, lead = unsent('The chain could not be read just now')) => (out ? 'The network gave no answer while this was being sent, so this page cannot tell whether it went out. Check your wallet’s activity before you press again.' : `${lead} Try again in a moment.`);
async function approve(token, spender, amount, from, had) {
  const t = tokenOf(lc(token));
  prompts++;
  if (had > 0n && (t?.sym === 'USDT' || lc(token) === '0xdac17f958d2ee523a2206206994597c13d831ec7')) {
    say('Your USDT allowance is reset to zero first (USDT asks for this).');
    const h0 = await wallet.sendTx({ to: token, data: R.encApprove(spender, 0n), from, label: 'Reset an allowance' });
    if ((await wallet.receipt(h0)).status !== '0x1') throw new Error('The reset did not go through.');
    zeroed = t?.sym || 'USDT';
  }
  say(`Approve exactly this much ${esc(t?.sym || 'of the token')} in your wallet, once.`);
  const h = await wallet.sendTx({ to: token, data: R.encApprove(spender, amount), from, label: `Approve ${t?.sym || 'a token'}` });
  say(`Waiting for the approval ${txLink(h)}…`);
  if ((await wallet.receipt(h)).status !== '0x1') throw new Error('The approval did not go through.');
  approved = `${tidy(amtFmt(amount, t?.dec ?? 18))} ${t?.sym || 'tokens'}`; zeroed = ''; approvedAt = Date.now();
}
const LATER = { on: false, auto: false, pct: 25, rand: Math.random(), fee: null, feeAt: 0, err: null, offers: {}, via: null, tp: {}, ethLeaves: null, dgas: null, dgasTok: null, boxFee: null, boxFeeAt: 0, boxFeeTry: 0, p2: {}, step: {}, depStep: '' };
const PLANS_KEY = 'tacit-swap-later-v1';
const plans = () => { try { return (JSON.parse(localStorage.getItem(PLANS_KEY) || '[]') || []).filter((p) => p?.id); } catch { return []; } };
let LTP = null, LT = null;
const pageSigner = { pin: null, get address() { return pageSigner.pin || W.account; }, ready: async () => { if (!W.account) await H.connect(); await wallet.ensureMainnet(); },
  send: ({ to, data, value }) => { if (pageSigner.pin && lc(W.account || '') !== lc(pageSigner.pin)) throw new Error('The wallet switched account since you pressed. Nothing was sent.'); return wallet.sendTx({ to, data, value: BigInt(value || 0), from: pageSigner.pin || W.account, label: 'Swap privately' }); }, rpc: (m, p) => rpc(m, p),
  signTyped: (typed) => signTyped(typed, pageSigner.pin || W.account), receipt: (h) => wallet.receipt(h), trace: async (h, seen) => wallet.trace?.(h, seen),
  canBatch: () => (wallet.canBatch ? wallet.canBatch() : false),
  get batch() { return wallet.sendCalls ? (calls, sent) => wallet.sendCalls(calls, { from: pageSigner.pin || W.account, sent, label: 'Swap privately' }) : null; } };
let proverAsked = 0;
function proverSoon(force = false) {
  const net = navigator.connection;
  if (proverAsked || net?.saveData || /^(slow-)?2g$/.test(net?.effectiveType || '') || !(force || exiting() || laterOn(kindOf(S.pay, S.get)))) return;
  proverAsked = Date.now();
  ltLoad().then((lt) => lt.warm()).catch(() => { setTimeout(() => { proverAsked = 0; }, 60e3); });
}
let modsAsked = false;
function modsSoon() {
  if (modsAsked || !laterOn(kindOf(S.pay, S.get))) return;
  modsAsked = true;
  ltLoad().then((lt) => lt.modules()).catch(() => { modsAsked = false; });
}
let depAsked = '', depTimer = 0, depDeclined = false, depTouched = 0;
const depKeyed = () => !!(PV?.unlocked || H.key?.session?.unlocked);
const sheetOpen = () => !!document.querySelector('dialog[open], .bsheet, .bm-modal') || $('#pk')?.hidden === false;
function depositSoon(q) {
  const net = navigator.connection, hop = picked(q)?.hop ? tokHop()?.hop : null, dep = laterDeposit(q), k = `${hop?.pool || ''}:${dep}`;
  if (net?.saveData || /^(slow-)?2g$/.test(net?.effectiveType || '') || dep == null || k === depAsked || (depDeclined && !depKeyed()) || (!isEth(S.pay) && !hop && depPayer() !== 'eth')) return;
  depAsked = k;
  const ask = () => {
    if (!ROOT?.isConnected) { depAsked = ''; return; }
    if (document.hidden) { depAsked = ''; document.addEventListener('visibilitychange', () => { if (!document.hidden && S.q) paintQuote(); }, { once: true }); return; }
    const left = depTouched + 2000 - Date.now();
    if (left > 0) { depTimer = setTimeout(ask, left); return; }
    if (!depKeyed() && sheetOpen()) { depTimer = setTimeout(ask, 2000); return; }
    ltLoad().then((lt) => lt.ahead({ depositWei: dep, hop })).catch((e) => {
      if (e?.unlockCancelled) depDeclined = true;
      else setTimeout(() => { if (depAsked === k) depAsked = ''; }, 60e3);
    });
  };
  clearTimeout(depTimer);
  depTimer = setTimeout(ask, 0);
}
const ltLoad = () => (LTP ||= import('/swap/later.js?cb=b31f70b7').then((m) => { LT = m.makeLater({ keyHex: async () => (await pvLoad()).keyHex(), signer: pageSigner, ethCall, venues, ux: getUx, sendPrivate: async (o) => (await pvLoad()).sendPrivate(o), gasPrice, now: () => (S.chainT ? (S.chainT + (now() - S.chainAt)) * 1000 : Date.now()) }); LT.mod = m; return LT; }).catch((e) => { LTP = null; throw e; }));
const laterPay = (k) => isEth(k) || k === lc(R.TAC) || (isListed(k) && !tacitKey(k) && k !== lc(R.WETH));
// New private swaps go through Starfish (swap/hop.js). The older way, through the V1 pool, takes no new ones; a swap already started through it keeps
// its row and its buttons. (A test of that older flow sets globalThis.__TACIT_V1_PRIVATE_SWAPS__ = 'on' before the card is mounted.)
const v1New = () => globalThis.__TACIT_V1_PRIVATE_SWAPS__ === 'on';
const laterPair = (kind, pay = S.pay, get = S.get) => v1New() && laterPay(pay)
  && (isEth(pay) ? kind === 'agg' || (kind === 'tac' && get === lc(R.TAC)) : (kind === 'agg' && get !== lc(R.WETH)) || kind === 'any' || kind === 'out' || kind === 'tac');
const laterFits = (kind) => !S.inP && !S.outP && laterPair(kind);
const laterOn = (kind) => !hopActive() && LATER.on && laterFits(kind);
// The private hop through Starfish (swap/hop.js): ETH, DAI or wstETH in from the wallet, out again from the private balance to the address typed, as the coin
// picked. It is the page's "Swap privately", off until turned on here.
const HOP = { on: false, auto: false, q: null, asked: '', at: 0, lib: null, mod: null, all: null, timer: 0, due: null, tries: 0, to: '' };
const HOP_TRIES = 3;
const hopAble = () => !S.inP && !S.outP && !FLOW && !moveOf() && !exiting() && S.pay !== S.get && !!HOP_COINS[lc(S.pay)] && (HOP_COINS[lc(S.get)] !== 1);
const hopActive = () => HOP.on && hopAble();
// An address typed for a private swap (`HOP.to`) is not one to pay in the open, from this wallet: it leaves the box when the switch goes off and when the pair stops fitting, and is put back
// if the pair fits again. One typed for a public swap is left alone.
function hopTo(on = HOP.on) {
  const box = $('#to-in'), typed = box.value.trim();
  if (on && hopAble()) { if (HOP.to && !typed) { S.toOpen = true; box.value = HOP.to; box.dispatchEvent(new Event('input', { bubbles: true })); } return; }
  if (typed && typed === HOP.to) { clearTo(); if (on) HOP.to = typed; }
}
const HOP_COINS = { '0x0000000000000000000000000000000000000000': 1, '0xa1313eb9f3a445606d9583bcac3ebeb56a858279': 2, '0x6b175474e89094c44da98b954eedeac495271d0f': 3, '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0': 4 };
const hopLoad = () => (HOP.lib ||= import('/swap/hop.js?cb=980170f9').then((m) => { HOP.mod = m; return (HOP.all = m.makeHops({ wallet, provider: () => W.prov, account: () => W.account || '', askYes, onChange: paintHopRows })); }).catch((e) => { HOP.lib = null; throw e; }));
const hopOut = () => { const g = tokenOf(S.get); return { symbol: g.sym, token: lc(S.get), decimals: g.dec }; };
const hopUnits = () => { const w = parseUnits(S.amt || '0', tokenOf(S.pay).dec); return w ? BigInt(w) / 10n ** 10n : 0n; };
const hopKey = () => `${S.pay}:${S.get}:${hopUnits()}`;
// The answer for what the card holds now. A read that failed in passing counts as one still being made, until it has failed HOP_TRIES times.
const hopNow = () => { const q = HOP.q?.k === hopKey() ? HOP.q : null; return q?.again && HOP.tries < HOP_TRIES ? null : q; };
// Asked a moment after the last key, or at once (`now_`) when nothing is being typed.
function hopPrice(now_ = false) {
  const units = hopUnits(), k = hopKey();
  if (!units) return;
  if (HOP.asked === k && Date.now() - HOP.at < 60_000) { if (now_) HOP.due?.(); return; }
  if (HOP.asked !== k) { HOP.q = null; HOP.tries = 0; }   // (the same figures asked again keep the old answer on screen until the new one is in)
  HOP.asked = k; HOP.at = Date.now();
  clearTimeout(HOP.timer);
  const from = HOP_COINS[lc(S.pay)], out = hopOut(), passing = (e) => { throw Object.assign(e, { again: true }); };
  const due = HOP.due = () => {
    if (HOP.due !== due) return;
    HOP.due = null; clearTimeout(HOP.timer);
    // (a read that hangs is let go and asked again, as one that fails is)
    const late = new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('The terms did not arrive in time. Try again in a minute.'), { again: true })), 20_000));
    Promise.race([hopLoad().catch(passing).then((h) => h.quote(from, units, out, { recent: true })), late])
      .then((q) => ({ k, t: Date.now(), ...q }), (e) => ({ k, err: e?.again && offline() ? OFFLINE : wordsOf(e), again: !!e?.again, why: e })).then((q) => {
        if (HOP.asked !== k) return;
        if (!q.again) HOP.tries = 0;
        else if ((HOP.tries = offline() ? HOP_TRIES : HOP.tries + 1) < HOP_TRIES) HOP.timer = setTimeout(() => { if (HOP.asked === k && hopActive()) { HOP.at = 0; hopPrice(true); } }, 1500 * HOP.tries);
        // (a figure read minutes ago is better than a word about a node: the press reads it all again before anything is sent)
        if (q.again && HOP.q?.t && Date.now() - HOP.q.t < 300_000) return;
        if (q.err && HOP.q?.err === q.err) q.fits = HOP.q.fits;   // (refused again a minute on, in the same words: what was offered stays while it is looked at again)
        HOP.q = q; paintQuote(); setTimeout(hopReady, 800);
        // refused for its size: an amount that does go through is looked for, and offered (0n: there is none worth its fees)
        if (q.why?.worth || q.why?.pools) hopLoad().then((h) => h.fits(from, units, out, q.why, q.fits)).then((u) => { if (HOP.q === q && q.fits !== u) { q.fits = u; paintQuote(); } }, () => {});
      });
  };
  if (now_) due(); else HOP.timer = setTimeout(due, 250);
}
// What a press would wait for besides the price is read once there is one to press for (hop.js `ready`): a moment after it shows, and not while another amount is being typed, as opening the balance can
// hold the page for a part of a second. Nothing is asked of the wallet by it.
const hopReady = () => { if (hopActive() && W.account && HOP.q?.k === hopKey() && !HOP.q.err) HOP.all?.ready(); };
// The amount offered in place of one refused for its size, as the button names it.
const hopFits = (q) => (q?.err && q.fits ? `${plain(q.fits, 8)} ${tokenOf(S.pay).sym}` : '');
// What a private swap should come to until its own price is in, shown dimmed: the last private figure for the pair, carried over by what is left of each amount after the fees; as the switch is
// turned on, the public figure that was on the card (`hopSetOn`); and for a pair with neither, what is left after the last fees known, at what the two coins are worth.
const hopPair = () => `${S.pay}:${S.get}`;
function hopGuess(units) {
  const l = HOP.last, net = units - (l?.pair.startsWith(`${S.pay}:`) ? l.fees : 0n);
  if (units <= 0n || net <= 0n) return 0n;
  if (l?.pair === hopPair()) return l.net > 0n ? (l.about * net) / l.net : 0n;
  const one = 10n ** BigInt(tokenOf(S.get).dec), worth = usdOf(S.pay, net * 10n ** 10n), each = usdOf(S.get, one);
  return worth > 0 && each > 0 ? (BigInt(Math.floor((worth / each) * 1e6)) * one) / 1_000_000n : 0n;
}
// Starfish's own mark (the header's shape), not one coin's: the private way takes ETH, TAC, wstETH and DAI.
const STARFISH_MARK = '<svg class="tk sm" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#0d0e10"/><path transform="translate(12 12.2) scale(.72) translate(-12 -12)" fill="#fff" d="M9.9 9.7 Q12 -3 14.1 9.7 Q26.8 7.8 15.4 13.7 Q21.2 25.2 12 16.2 Q2.8 25.2 8.6 13.7 Q-2.8 7.8 9.9 9.7z"/></svg>';
function paintHop() {
  const el = $('#hop'), able = hopAble();
  // (the switch left on over a pair it cannot carry: said where the switch was, so a swap meant to be private never turns public without a word)
  const shut = HOP.on && !able && !LATER.on && !S.inP && !S.outP && !FLOW && !moveOf() && !exiting() && S.pay !== S.get;
  el.hidden = !able && !shut;
  ROOT.classList.toggle('hopping', hopActive());
  hopIdle();
  if (shut && el.dataset.k !== 'shut') {
    el.dataset.k = 'shut'; el.classList.remove('on');
    el.innerHTML = '<p class="hop-shut" role="status"><b>This pair swaps in public.</b> To swap privately, pay with ETH, DAI, wstETH or TAC and receive a different token, not ETH.</p>';
  }
  if (!able) return;
  const on = HOP.on, pay = tokenOf(S.pay).sym, get = tokenOf(S.get).sym;
  if (on) hopPrice();
  const q = on ? hopNow() : null, sum = (u) => tidy(amtFmt(u, tokenOf(S.get).dec)), fig = (u) => esc(sum(u));
  if (on) {
    const out = $('#out');
    if (q && !q.err) { const fees = q.depositFee + q.sendFee + q.bounty; HOP.last = { pair: hopPair(), about: q.about, fees, net: hopUnits() - fees }; }
    const guess = q?.err ? 0n : q ? q.about : hopGuess(hopUnits()), at = guess > 0n ? sum(guess) : '';
    out.textContent = at || '0'; out.classList.toggle('ph', !at); out.classList.toggle('busy', !q && !!at); out.classList.remove('word');
    // (and its worth is the worth of what this way delivers, not of the public quote beneath it)
    const worth = at ? usdOf(S.get, parseUnits(String(at).replace(/,/g, ''), tokenOf(S.get).dec)) : null;
    const paid = q && worth != null ? usdOf(S.pay, hopUnits() * 10n ** 10n) : null, gap = paid ? worth / paid - 1 : null;
    $('#get-usd').innerHTML = worth != null ? `≈ ${usd(worth)}${gap != null && Math.abs(gap) >= 0.0005 ? ` <span class="${gap <= BAD ? 'warn' : 'mute'}" title="Against all you put in, fees included">(${gap > 0 ? '+' : '−'}${Math.abs(gap * 100).toFixed(Math.abs(gap) >= 0.1 ? 0 : 2)}%)</span>` : ''}` : '';
    fitSize(out);
  }
  const line = !on ? 'Through Starfish: deposit first, send on later.'
    : !hopUnits() ? 'Enter an amount.' : !q ? 'Reading the terms…' : q.err ? esc(q.err) + (q.fits === 0n ? ' No amount worth its fees goes through: swap to it publicly, or receive another coin.' : !q.fits ? '' : q.why.pools ? ` Up to <b>${esc(hopFits(q))}</b> goes through.` : ` From <b>${esc(hopFits(q))}</b> up, the fees are under a tenth.`)
      // (the send pays the fee of that day, so the figure is not a promise: by itself it goes down to 2% under it, by a press it is asked again)
      : `About <b>${fig(q.about)} ${esc(get)}</b> at current fees. ${HOP.auto ? `At least <b>${fig(q.floor * 98n / 100n)} ${esc(get)}</b>, or it waits for you to confirm.`
        : `At least <b>${fig(q.floor)}</b> as things stand: both can change while you wait, and you confirm the final minimum before it’s sent.`} ${!recipient() ? ' Add another address above, or what arrives is tied to this wallet.' : ''}`;
  const k = `${on}:${pay}:${get}`;
  if (el.dataset.k !== k) {
    el.dataset.k = k;
    el.classList.toggle('on', on);
    el.innerHTML = `<button type="button" class="tgl" id="hop-on" role="switch" aria-checked="${on}" aria-labelledby="hop-name" aria-describedby="hop-line">${STARFISH_MARK}<span class="tg-t"><b id="hop-name">Swap privately</b><small id="hop-line"></small></span><span class="pill" aria-hidden="true"></span></button>`
      + (on ? `<div class="hop-high" id="hop-high" role="status" hidden><p></p><button type="button" id="hop-off">Swap publicly instead</button></div>` : '')
      + (on ? `<details class="hop-fee" id="hop-fee" hidden><summary></summary><span></span></details><ol class="st" aria-label="How it goes"><li><i class="mk" aria-hidden="true">1</i><span>Deposit your ${esc(pay)} into your private balance</span></li><li><i class="mk" aria-hidden="true">2</i><span>Wait for a Starfish block, usually 20 to 60 minutes</span></li><li><i class="mk" aria-hidden="true">3</i><span>Send it on as ${esc(get)} to the address above. When it’s sent, the relay takes the best of six aggregators and our onchain quoter.</span></li></ol>`
        + `<label class="hop-auto"><input type="checkbox" id="hop-auto"${HOP.auto ? ' checked' : ''}> Send it on as soon as it lands, while this page is open. Waiting longer is harder to link.</label>` : '');
  }
  setHtml($('#hop-line'), line);
  const auto = el.querySelector('.hop-auto'); if (auto) auto.hidden = !hopUnits();
  // Fees of a tenth or more are called out where they are seen: the figure above is what arrives after them, which reads like a bad price.
  const high = $('#hop-high');
  if (high) {
    const all = q && !q.err ? q.depositFee + q.sendFee + q.bounty : 0n, units = hopUnits();
    high.hidden = !units || all * 10n < units;
    if (!high.hidden) {
      const worth = usdOf(S.pay, all * 10n ** 10n);
      setHtml(high.querySelector('p'), `<b>Fees are mostly flat: ${all * 100n / units}% of this amount.</b> The private way costs ${worth >= 0.01 ? `about ${usd(worth)}` : 'a set fee'} whatever you swap, so a small swap receives much less. This is not price slippage.`);
    }
  }
  // the fees in one figure, each part of it a press away
  const fee = $('#hop-fee');
  if (fee) {
    fee.hidden = !q || !!q.err || !hopUnits();
    if (!fee.hidden) {
      const two = (u) => String(Number((Number(u) / 1e8).toPrecision(2)));
      const all = q.depositFee + q.sendFee + q.bounty, worth = usdOf(S.pay, all * 10n ** 10n);
      setHtml(fee.querySelector('summary'), `Fees about <b>${two(all)} ${esc(pay)}</b>${worth >= 0.01 ? ` (${usd(worth)})` : ''}`);
      setHtml(fee.querySelector('span'), `${two(q.depositFee)} to deposit, ${two(q.sendFee)} to send, ${two(q.bounty)} to swap.`);
    }
  }
}
function paintHopRows() {
  const el = $('#hop-rows');
  hopLoad().then((h) => { const html = W.account ? h.html() : ''; el.hidden = !html; setHtml(el, html); hopIdle(); });
}
// With a swap under way and nothing typed for another, its row says the steps: the switch does not repeat them above it.
const hopIdle = () => ROOT.classList.toggle('hop-idle', hopActive() && !hopUnits() && !$('#hop-rows').hidden);
// The wallet's code and the coin's terms are fetched as the switch is reached for, so the figures are there when it is pressed.
let hopWarmedAt = 0;
function hopWarm() {
  if (!hopAble() || Date.now() - hopWarmedAt < 30_000) return;
  hopWarmedAt = Date.now();
  const from = HOP_COINS[lc(S.pay)];
  hopLoad().then((h) => h.warm(from)).catch(() => {});
}
function hopSetOn(on) {
  const r = on && hopAble() && S.q?.wei && !S.q.busy ? picked(S.q) : null;
  if (r?.out > 0n && HOP.last?.pair !== hopPair()) HOP.last = { pair: hopPair(), about: r.out, fees: 0n, net: BigInt(S.q.wei) / 10n ** 10n };
  HOP.on = on;
  hopTo();
  if (HOP.q?.err) { HOP.asked = ''; HOP.tries = 0; }   // (a figure read within the minute is shown again; a refusal is asked again)
  if (on) S.toOpen = true;   // where it goes is what the private hop is for: the address box is shown
  if (on && LATER.on) { LATER.on = false; LATER.auto = false; }
  const full = isEth(S.pay) && !!S.amt && S.amt === S.maxed;   // (a Max stays one: the private way keeps more back for the network fee)
  changed(); paint();
  if (full) $('#max')?.click();
  if (S.amt) requote(true);
}
const hopKept = () => { try { return !!localStorage.getItem('tacit-swap-hops'); } catch { return false; } };
function hopTick(sign = false) {
  if (!W.account || !(HOP.lib || hopKept())) return;
  let said = false;   // (the signature that "Sign in to carry on" asks for)
  hopLoad().then((h) => h.tick(sign, (step) => { said = true; hopStep(step); })).then(() => { if (said) say(''); paintHopRows(); }).catch((e) => say(`<span class="err">${esc(wordsOf(e)).slice(0, 300)}</span>`, '', true));
}
const HOP_SIGN = 'Sign the Starfish message in your wallet. It opens your private balance and moves nothing.', HOP_STEPS = {
  sign: HOP_SIGN, sign1: `${HOP_SIGN} Step 1 of 2.`, sign2: 'Sign the same message once more. The first time asks twice, so the same private balance opens every time. Step 2 of 2.', read: 'Reading your private balance. The first time takes some seconds.', prove: 'Proving the deposit on this device. Your wallet asks for it next.',
  approve: 'Approve the coin in your wallet.', permit: 'Sign the permit in your wallet.', wallet: 'Confirm the deposit in your wallet.',
};
const hopStep = (step) => { if (HOP_STEPS[step]) say(HOP_STEPS[step]); };
async function hopGo() {
  const units = hopUnits(), q = HOP.q;
  if (S.toBusy || S.toBad) return;
  if (q?.err && !q.again && q.fits && q.k === hopKey()) { S.amt = plain(q.fits, 8); changed(); paint(); hopPrice(true); return; }   // (the press does what its button says)
  if (!units || !q || q.err || q.k !== hopKey()) { HOP.asked = ''; HOP.tries = 0; paint(); return; }
  const pay = S.pay, to = recipient() || W.account, out = hopOut();
  S.busy = true; paintQuote();
  try {
    await wallet.ensureMainnet();
    const h = await hopLoad();
    say('Checking the price once more…');
    await h.start({ pay, units, out, to, auto: HOP.auto, shown: q.floor, onStep: hopStep });
    clearTo(); S.toOpen = true;   // (the next one, private or not, is asked where it goes)
    S.amt = ''; S.q = null; S.seq++; S.busy = false; HOP.asked = ''; changed(); paint();
    say('<span class="ok">Deposit sent.</span> Follow it above; you can leave and come back.', '', true);
    paintHopRows();
  } catch (e) {
    say(`<span class="err">${esc(/reject|denied|cancel/i.test(e?.message || '') ? 'Cancelled. Nothing was sent.' : readFail(e) && !e?.unsure ? 'The chain could not be read just now. Nothing was deposited; try again in a moment.' : wordsOf(e)).slice(0, 300)}</span>`, '', true);
  } finally { S.busy = false; paintQuote(); }
}
const HOP_KEY = 'tacit-swap-hop';
const hopPref = () => { try { return localStorage.getItem(HOP_KEY); } catch { return null; } };
const hopSave = (v) => { S.hopPublic = v === 'public'; LATER.auto = false; try { localStorage.setItem(HOP_KEY, v); } catch { } };
function hopDefault() {
  if (hopActive()) { LATER.on = false; return false; }
  if (LATER.on && LATER.auto && !S.busy && !isEth(S.pay)) { LATER.on = false; LATER.auto = false; return true; }
  if (LATER.on || S.hopPublic || hopPref() === 'public' || S.busy || !isEth(S.pay) || S.inP || S.outP || placed() || inPool(S.get) || outRoute(S.get) !== 'later') return false;
  LATER.on = true; LATER.auto = true; laterUp();
  if (S.amt) S.amt = fitAmt(S.amt);
  return true;
}
function hopSet(on) {
  LATER.on = on; hopSave(on ? 'private' : 'public');
  if (on && S.amt) S.amt = fitAmt(S.amt);
  if (on) laterUp(); else clearTo();
  changed(); paint();
  if (S.q && ['agg', 'tac'].includes(kindOf(S.pay, S.get))) requote(true);
}
const laterPool = () => LATER.on && S.get === lc(R.TAC) && laterFits(kindOf(S.pay, S.get)) && !(!isEth(S.pay) && viaToken());
const laterDest = () => (!laterPool() || S.to ? { kind: 'address' } : S.toTacit ? { kind: 'tacit', pubHex: S.toTacit.pubHex, name: S.toTacit.name || null } : { kind: 'me' });
const laterGas = () => { if (laterDest().kind === 'address') return 0n; const g = S.gasPrice ? 350_000n * BigInt(S.gasPrice) * 2n : 15n * 10n ** 14n; return g < 5n * 10n ** 14n ? 5n * 10n ** 14n : g > 3n * 10n ** 15n ? 3n * 10n ** 15n : g; };
const laterSwapWei = (q) => (isEth(S.pay) || picked(q)?.hop ? (tacSwap() && q?.wei ? alignTac(q.wei) : q?.wei) : picked(q)?.via?.ethWei);
const laterFee = (q) => (picked(q)?.hop ? tokHop()?.fee ?? null : LATER.fee);
const laterAmounts = (q) => (laterSwapWei(q) && laterFee(q) != null && LT ? LT.mod.depositFor({ swapWei: laterSwapWei(q), feeWei: laterFee(q), pct: LATER.pct, rand: () => LATER.rand, gasWei: picked(q)?.hop ? 0n : laterGas() }) : null);
const laterExtra = (q) => laterAmounts(q)?.extraWei ?? 0n;
const laterDeposit = (q) => laterAmounts(q)?.depositWei ?? null;
const laterIn = (q) => {
  if (picked(q)?.hop) return laterDeposit(q);
  const v = picked(q)?.via, dep = laterDeposit(q);
  if (v && dep != null && depPayer() !== 'eth') {
    if (LATER.boxFee == null || v.r0.out <= 0n) return null;
    const keep = 10000n - (LT?.mod?.BOXED_MARGIN_BPS ?? 40n), want = ((dep + LATER.boxFee) * 10000n + keep - 1n) / keep;
    return (q.wei * want * 10005n + v.r0.out * 10000n - 1n) / (v.r0.out * 10000n);
  }
  return v && dep != null && v.r0.min > 0n ? (q.wei * dep * 10020n + v.r0.min * 10000n - 1n) / (v.r0.min * 10000n) : null;
};
const tokHop = () => (!isEth(S.pay) && LATER.tp[S.pay]) || null;
const hopOpen = (t = tokHop()) => !!(t?.hop?.state?.pool && t?.hop?.state?.router);
const viaToken = () => LATER.via !== 'eth' && hopOpen() && tokHop().fee != null && depPayer() === 'eth';
const tokenWei = (k, wei) => { const t = tokenOf(k), u = usdOf(lc(R.ZERO), wei), one = t ? usdOf(k, 10n ** BigInt(t.dec)) : null; return u != null && one ? BigInt(Math.ceil((u / one) * 10 ** t.dec)) : null; };
const relayTok = (k) => !!(GR_LIVE && W.account && !isEth(k) && (GR.PERMIT_TOKENS[lc(k)] || LATER.p2[lc(k)] === true) && tokenWei(k, 10n ** 15n) != null);
const depWei = () => (S.gasPrice ? (isEth(S.pay) ? GR.GAS_UNITS : GAS.zap) * S.gasPrice : null);
const relayWei = () => (S.gasPrice ? ((GR.GAS_UNITS + (picked(S.q)?.via?.r0?.legs ? SPLIT_EXTRA_GAS.TAC_TO_ETH : 0n)) * S.gasPrice * 15n) / 10n : null);
function depWays() {
  if (!LATER.on || isEth(S.pay) || !relayTok(S.pay) || (S.get === lc(R.TAC) && !S.to)) return { token: false, tac: false };
  const tac = lc(R.TAC), held = S.bal[tac], need = relayWei() != null ? tokenWei(tac, relayWei()) : null;
  return { token: true, tac: lc(S.pay) !== tac && !!GR.PERMIT_TOKENS[lc(S.pay)] && held != null && need != null && held >= (need * 12n) / 10n };
}
function depGasLine() {
  const money = (u) => (u == null ? '' : `about ${u < 1 ? `$${u.toFixed(2)}` : usd(u)}`), payer = depPayer(), sym = tokenOf(S.pay)?.sym;
  if (payer === 'eth') {
    const w = depWei(), u = w != null ? usdOf(lc(R.ZERO), w) : null;
    return ['Deposit gas', w != null ? `${eth2(w)} ETH${u != null ? ` · ${money(u)}` : ''}` : 'ETH, from your wallet', '', 'Your wallet sends the deposit itself, so its gas is ETH from the wallet. Everything after the deposit is sent by the relay and costs you no gas.'];
  }
  const w = relayWei(), bf = LATER.boxFee, u = w != null && bf != null ? usdOf(lc(R.ZERO), w + bf) : null, unit = payer === 'tac' ? `TAC and ${esc(sym)}` : esc(sym);
  return ['Deposit gas', `${u != null ? `${money(u)} in ${unit}` : `paid in ${unit}`}, no ETH needed`, 'ok', `No ETH leaves your wallet: the relay sends the swap that makes the deposit and is paid in ${payer === 'tac' ? 'TAC' : esc(sym)}, and the pool’s keeper completes the deposit for a fee out of the ${esc(sym)} sold. Your wallet signs and sends nothing, and nothing leaves it unless the swap lands.`];
}
function depPayer() {
  if (isEth(S.pay) || !LATER.on) return 'eth';
  const w = depWays(), eth = S.bal[lc(R.ZERO)], pick = LATER.dgasTok === S.pay ? LATER.dgas : null;
  if ((pick === 'eth' && !(eth != null && 2n * gasKeep() > eth)) || (pick === 'token' && w.token) || (pick === 'tac' && w.tac)) return pick;
  if (eth == null || 2n * gasKeep() <= eth) return 'eth';
  return w.tac ? 'tac' : w.token ? 'token' : 'eth';
}
const viaShown = (th = tokHop()) => !!th?.hop;
const NEXT_INDEX = '0xfc7e9c6f';
function readBoxFee(force = false) {
  if (!force && ((LATER.boxFee != null && Date.now() - LATER.boxFeeAt < 120e3) || Date.now() - LATER.boxFeeTry < 15e3)) return Promise.resolve();
  LATER.boxFeeTry = Date.now();
  return ltLoad().then((m) => m.mod.depositFee().then((f) => { LATER.boxFee = m.mod.boxFeeOf(f); LATER.boxFeeAt = Date.now(); paintQuote(); })).catch(() => {});
}
function readP2(token) {
  const k = lc(token);
  if (!W.account || GR.PERMIT_TOKENS[k] || LATER.p2[k] !== undefined) return;
  LATER.p2[k] = null;
  ethCall(token, '0xdd62ed3e' + addrWord(W.account) + addrWord(GR.PERMIT2)).then((h) => { LATER.p2[k] = wordAt(h, 0) >= (S.bal[k] || 1n); paintQuote(); }, () => { LATER.p2[k] = false; setTimeout(() => { if (LATER.p2[k] === false) delete LATER.p2[k]; }, 30e3); });
}
function readHop(token = S.pay, force = false) {
  if (isEth(token) || !LATER.on) return;
  readBoxFee(); readP2(token);
  const t = LATER.tp[token];
  if (!force && t && (t.busy || Date.now() - (t.tried || 0) < 60e3)) return;
  LATER.tp[token] = { ...(t || {}), busy: true };
  if (LATER.ethLeaves == null) ethCall(LT_POOL, NEXT_INDEX).then((h) => { LATER.ethLeaves = Number(BigInt(h)); paintQuote(); }, () => {});
  ltLoad().then(async (lt) => {
    const hop = await lt.hopOf(token), open = hopOpen({ hop });
    const [leaves, fee] = open ? await Promise.all([ethCall(hop.pool, NEXT_INDEX).then((h) => Number(BigInt(h)), () => null), lt.mod.relayFee(Number(lt.mod.HOP_GAS), undefined, hop.keeper, hop.pool).catch(() => null)]) : [0, null];
    LATER.tp[token] = { hop, leaves, fee, served: !!lt.mod.SERVED[token], told: t?.told, at: Date.now(), tried: Date.now(), busy: false };
    if (open && fee == null && !t?.told) { LATER.tp[token].told = true; lt.mod.notifyPool(token).catch(() => {}); }
    if (token === S.pay) paint();
  }).catch(() => { LATER.tp[token] = { ...(LATER.tp[token] || {}), busy: false, tried: Date.now() }; });
}
async function openPoolGo() {
  const token = S.pay, t = tokenOf(token);
  if (S.busy || isEth(token)) return;
  if (!W.account) { await H.connect(); return; }
  S.busy = true; paintQuote();
  try {
    const lt = await ltLoad();
    const r = await lt.openPool(token, { onStep: (st) => say(esc(st === 'open the pool' ? `Confirm in your wallet: it opens the private ${t.sym} pool for everyone…` : laterStep(st))) });
    say(r ? `<span class="ok">The private ${esc(t.sym)} pool is open.</span> The relay serves it within minutes.` : `The private ${esc(t.sym)} pool is open already.`, 'ok', true);
    LATER.via = null; readHop(token, true);
  } catch (e) { say(e instanceof UserStopped || e?.userStopped ? 'Nothing was sent.' : esc(wordsOf(e)), e instanceof UserStopped || e?.userStopped ? '' : 'err', true); }
  finally { S.busy = false; paint(); }
}
function laterUp() { S.toOpen = true; if (LATER.fee == null) readFee(); if (laterPool()) warmPrivate(); readHop(); }
function readFee() {
  LATER.err = null;
  return ltLoad().then((m) => m.mod.relayFee()).then((f) => { LATER.fee = f; LATER.feeAt = Date.now(); paintQuote(); }, (e) => { LATER.err = wordsOf(e); paintQuote(); });
}
const amountWord = (amt, dec) => { const s = String(amt || '').trim();
  if (/^\d*[.,]\d+$/.test(s) && s.split(/[.,]/)[1].length > dec) return `At most ${dec} decimals`;
  return /[1-9]/.test(s) && parseUnits(s, dec) == null ? 'Write a plain number, like 1000 or 0.5' : 'Enter an amount'; };
const eth2 = (wei) => { const n = Number(wei) / 1e18; return tidy(n >= 1 || !(n > 0) ? n.toFixed(2) : n.toFixed(Math.min(18, 1 - Math.floor(Math.log10(n))))); };
const LATER_TIP = 'Deposit now into a private pool and swap out later, so nothing onchain links your wallet to where the tokens go.';
function paintLater(q, r, kind) {
  const pre = laterFits(kind) && !(Number(S.amt) > 0) && !q;
  const el = $('#later'), fits = !hopActive() && laterFits(kind) && (!!r || !!q?.busy || (LATER.on && !!q?.lt) || pre);
  el.hidden = !fits;
  if (fits && LATER.on && Number(S.amt) > 0) proverSoon();
  if (!fits) return;
  if (LATER.on) readHop();
  const th = tokHop(), viaRow = LATER.on && !isEth(S.pay) && viaShown(th), hopOn = viaToken(), dw = depWays(), gasRow = LATER.on && !isEth(S.pay) && (dw.token || dw.tac);
  const k = `${pre}:${LATER.on}:${laterPool() && laterDest().kind !== 'address'}:${viaRow ? `${S.pay}:${hopOpen(th)}` : ''}:${gasRow ? `${S.pay}:${dw.tac}` : ''}`;
  if (el.dataset.k !== k) {
    el.dataset.k = k;
    el.classList.toggle('on', LATER.on);
    el.innerHTML = `<button type="button" class="tgl" id="later-on" role="switch" aria-checked="${LATER.on}" title="${esc(LATER_TIP)}"><svg class="tk sm" aria-hidden="true"><use href="#tk-peth"/></svg><span class="tg-t"><b>Swap privately</b><small>${LATER.on ? 'your wallet and the address are not linked' : 'hides where it goes'}</small></span><span class="pill" aria-hidden="true"></span></button>`
      + (LATER.on && !pre ? (viaRow ? viaHtml(th) : '') + (gasRow ? gasHtml(dw) : '')
        + `<div class="buf" title="Deposit more than you swap, so the deposit and the swap do not match. What is not swapped stays yours, private in the pool."><span>Blur the amount<small> · the extra stays yours</small></span><input type="range" id="later-x" min="5" max="100" step="5" value="${LATER.pct}" aria-label="How much more to deposit than you swap, so the two do not match; the extra stays yours, private"><b id="later-xv"></b></div>`
        + `<ol class="st pre" aria-label="How it goes"><li><i class="mk" aria-hidden="true">1</i><span>Deposit <b id="later-dep"></b></span></li><li><i class="mk" aria-hidden="true">2</i><span>Wait</span></li><li><i class="mk" aria-hidden="true">3</i><span>Swap</span></li>${laterPool() && laterDest().kind !== 'address' ? '<li><i class="mk" aria-hidden="true">4</i><span>Private</span></li>' : ''}</ol><p class="later-note" id="later-note"></p>` : '');
  }
  if (!LATER.on || pre) return;
  if (viaRow) viaPaint(th, hopOn);
  if (gasRow) gasPaint(dw);
  const shape = laterOn(kind) && !isEth(S.pay) ? (hopOn ? 'hop' : 'zap') : false;
  el.classList.toggle('stale', !!q?.busy || !!(q && (q.lt || false) !== shape));
  const dep = laterDeposit(q), pay = tokenOf(S.pay), hopQ = !!picked(q)?.hop, tin = isEth(S.pay) ? null : laterIn(q);
  const inTok = (v) => `${tidy(amtFmt(v, pay.dec))} ${pay.sym}`;
  $('#later-xv').textContent = hopQ ? `+${inTok(laterExtra(q))}` : tin != null && dep ? `+${inTok((laterExtra(q) * tin) / dep)}` : `+${eth2(laterExtra(q))} ETH`;
  $('#later-dep').textContent = dep == null ? (LATER.err ? '(fee unavailable)' : '…') : isEth(S.pay) ? `${eth2(dep)} ETH` : tin != null ? inTok(tin) : '…';
  $('#later-dep').title = dep == null ? '' : hopQ
    ? `${inTok(dep)} into the private ${pay.sym} pool as it is: the swap (${inTok(laterSwapWei(q))}), the relay’s fee for the swap out set aside twice (${inTok(2n * laterFee(q))}) and the buffer (${inTok(laterExtra(q))}), rounded up. What is not swapped stays private in that pool.`
    : `${tin != null ? (depPayer() !== 'eth' ? `${inTok(tin)} sold by the relay for ${eth2(dep + (LATER.boxFee ?? 0n))} ETH, the deposit and the keeper’s fee for completing it: ` : `${inTok(tin)} sold for ${eth2(dep)} ETH in the same transaction: `) : ''}The swap (${eth2(laterSwapWei(q))} ETH), the relay’s fee for the swap out set aside twice (${eth2(2n * LATER.fee)} ETH) and the buffer (${eth2(laterExtra(q))} ETH), rounded up. What is not swapped stays in your private balance.`;
  $('#later-note').textContent = dep != null && isEth(S.pay) ? `${eth2(laterSwapWei(q))} ETH is swapped; the rest stays yours, private.` : hopQ && dep != null ? `${inTok(laterSwapWei(q))} is swapped; the rest stays yours, private.` : '';
}
function viaHtml(th) {
  const sym = esc(tokenOf(S.pay).sym);
  if (!hopOpen(th)) return `<div class="via"><span>No private ${sym} pool yet</span><button type="button" class="link" data-open-pool title="One transaction from your wallet (about 4.4M gas) opens a private ${sym} pool for everyone, served by the relay${th.served ? '' : ' on a daily allowance of gas'}. Its first deposits have little company; until it is open, the swap goes through the ETH pool.">Open one</button></div>`;
  return `<div class="via" role="group" aria-label="Pool"><span>Pool</span><button type="button" class="vp" data-via="token"></button><button type="button" class="vp" data-via="eth"></button></div>`;
}
function gasHtml(w) {
  const sym = esc(tokenOf(S.pay).sym);
  return `<div class="via" role="group" aria-label="Deposit gas"><span title="Who pays the network fee of the deposit. Your wallet sends it with ETH, or the relay sends it and is paid in the token or TAC, so no ETH is needed.">Deposit gas</span><button type="button" class="vp" data-dg="eth">ETH</button>${w.token ? `<button type="button" class="vp" data-dg="token">${sym}</button>` : ''}${w.tac ? '<button type="button" class="vp" data-dg="tac">TAC</button>' : ''}</div>`;
}
function gasPaint(w) {
  const p = depPayer(), eth = S.bal[lc(R.ZERO)], short = eth != null && 2n * gasKeep() > eth, sym = tokenOf(S.pay).sym;
  const cost = (wei) => { const u = wei != null ? usdOf(lc(R.ZERO), wei) : null; return u == null ? '' : u < 1 ? `$${u.toFixed(2)}` : usd(u); };
  const relay = relayWei() != null && LATER.boxFee != null ? cost(relayWei() + LATER.boxFee) : '';
  const set = (key, text, tip, on, off = false) => { const b = $(`#later [data-dg="${key}"]`); if (!b) return; b.textContent = text; b.title = tip; b.setAttribute('aria-pressed', String(on)); b.disabled = off; };
  set('eth', `ETH${cost(depWei()) ? ` · ${cost(depWei())}` : ''}`, short ? 'This wallet holds too little ETH for the deposit’s gas.' : 'Your wallet sends the deposit with its own ETH. The cheapest way.', p === 'eth', short);
  set('token', `${sym}${relay ? ` · ${relay}` : ''}`, `The relay sends the deposit and is paid in ${sym}, so no ETH is needed. It costs more than sending it yourself: two transactions are paid for.`, p === 'token');
  set('tac', `TAC${relay ? ` · ${relay}` : ''}`, 'The relay sends the deposit and is paid in TAC, so no ETH is needed. It costs more than sending it yourself: two transactions are paid for.', p === 'tac');
}
function viaPaint(th, hopOn) {
  const sym = tokenOf(S.pay).sym, n = (x) => (x == null ? '' : ` · ${x.toLocaleString('en-US')}`), notes = (x, of) => (x == null ? `The private ${of} pool` : `${x.toLocaleString('en-US')} notes in the private ${of} pool`);
  const t = $('#later [data-via="token"]'), e = $('#later [data-via="eth"]');
  const relayed = depPayer() !== 'eth';
  if (t) { t.textContent = `${sym}${n(th.leaves)}`; t.title = relayed ? `With the deposit’s gas paid in a token the swap goes through the ETH pool. Pay it in ETH to use the ${sym} pool.` : th.fee == null ? `${notes(th.leaves, sym)}. The relay is picking it up.` : notes(th.leaves, sym); t.disabled = th.fee == null || relayed; t.setAttribute('aria-pressed', String(hopOn)); }
  if (e) { e.textContent = `ETH${n(LATER.ethLeaves)}`; e.title = notes(LATER.ethLeaves, 'ETH'); e.setAttribute('aria-pressed', String(!hopOn)); }
}
const mbOf = (b) => (b / 1e6).toFixed(b >= 1e7 ? 0 : 1);
function provingWord() {
  const st = LT?.proverState?.();
  if (st?.busy && !st.ready && st.total) return `Getting the prover ready, ${mbOf(st.got)} of ${mbOf(st.total)} MB (the first time only)…`;
  if (st?.busy && !st.ready) return 'Getting the prover ready (the first time only)…';
  const was = st?.ms || LT?.proveMs, so = st?.runningMs ? Math.round(st.runningMs / 1000) : 0;
  return `Proving on this device${so ? `, ${so} s` : ''}${was ? `${so ? ' of' : ','} about ${Math.max(5, Math.round(was / 1000))} s` : ''}…`;
}
let STEP_T = 0;
const stepper = (apply) => (s) => {
  clearInterval(STEP_T); STEP_T = 0;
  apply(s);
  if (s === 'proving on this device') STEP_T = setInterval(() => { if (!LT?.proverState?.().busy) { clearInterval(STEP_T); STEP_T = 0; return; } apply(s); }, 500);
};
const laterStep = (s) => ({ 'proving on this device': provingWord(), 'confirm in your wallet': 'Confirm the deposit in your wallet…', 'waiting for it to be mined': 'Waiting for it to land…',
  'sending through the relayer': 'The relay is sending it…', 'reading the price again': 'Reading the price again…', 'waiting for the TAC': 'Swapped. Waiting for the TAC to reach this key’s address…',
  'making it private': 'Making it private, from this key’s address…', 'sending it on': 'Private. Sending it on…',
  'sign the permit': 'Sign the permit in your wallet. The signature costs nothing…', 'approve': 'Approve exactly the deposit’s amount in your wallet, once…', 'reset the allowance': 'Your USDT allowance is reset to zero first (USDT asks for this)…' }[s] || `${s.charAt(0).toUpperCase()}${s.slice(1)}…`);
async function laterGo() {
  const q = S.q, to = S.to, get = tokenOf(S.get), dest = laterDest(), slip = S.slip;
  if (!q || (!to && dest.kind === 'address') || laterDeposit(q) == null || S.busy) return;
  if (!isEth(S.pay) && !picked(q)?.hop && now() - (q.at || 0) > 60) { say('The price was read again. Check it and press once more.', '', true); requote(true); return; }
  if (picked(q)?.hop ? Date.now() - (tokHop()?.at || 0) > 120e3 : Date.now() - LATER.feeAt > 120e3) {
    const was = laterDeposit(q);
    S.busy = true; paintQuote(); say('Reading the relay’s fee again…');
    try { if (picked(q)?.hop) { readHop(S.pay, true); for (let i = 0; i < 40 && tokHop()?.busy; i++) await new Promise((r) => setTimeout(r, 250)); } else await readFee(); } finally { S.busy = false; }
    if (picked(q)?.hop && (Date.now() - (tokHop()?.at || 0) > 120e3 || tokHop()?.fee == null)) { say('The relay could not quote its fee right now. Try again in a moment.', 'err', true); paint(); return; }
    if (!picked(q)?.hop && Date.now() - LATER.feeAt > 120e3) { say('The relay could not quote its fee right now. Try again in a moment.', 'err', true); paint(); return; }
    if (laterDeposit(q) !== was) { say('The relay’s fee moved, so the deposit is shown again. Check it and press once more.', '', true); paint(); return; }
  }
  const payer = !isEth(S.pay) && !picked(q)?.hop ? depPayer() : 'eth';
  if (payer !== 'eth' && Date.now() - LATER.boxFeeAt > 120e3) {
    const was = laterIn(q);
    S.busy = true; paintQuote(); say('Reading the relay’s fee again…');
    try { await readBoxFee(true); } finally { S.busy = false; }
    if (LATER.boxFee == null || Date.now() - LATER.boxFeeAt > 120e3) { say('The relay could not quote its fee right now. Try again in a moment.', 'err', true); paint(); return; }
    if (laterIn(q) !== was) { say('The relay’s fee moved, so the deposit is shown again. Check it and press once more.', '', true); paint(); return; }
  }
  const dep = laterDeposit(q), extra = laterExtra(q), hopQ = !!picked(q)?.hop, v = isEth(S.pay) || hopQ ? null : picked(q)?.via, tin = v ? laterIn(q) : null, pt = tokenOf(S.pay);
  if (!isEth(S.pay) && !hopQ && tin == null) return;
  const hop = hopQ ? tokHop()?.hop : null;
  if (hopQ && !hopOpen(tokHop())) { say('The private pool is not open yet.', 'err', true); return; }
  const pay = v ? { token: S.pay, sym: pt.sym, dec: pt.dec, amountIn: q.wei, min: v.r0.min, most: (tin * BigInt(10000 + slip)) / 10000n, slippageBps: slip } : null;
  clearTimeout(depTimer);
  S.busy = true; S.note = ''; pageSigner.pin = W.account || null; paintQuote();
  let moved = false, popped = false;
  const earned = laterPts(q, picked(q));
  try {
    const lt = await ltLoad(), toName = to && S.toName?.addr === lc(to) ? S.toName.name : null, onStep = stepper((s) => { LATER.depStep = laterStep(s); say(esc(laterStep(s))); paintSteps(); });
    if (payer !== 'eth') await relayStart(lt, { q, to, toName, get, dep, extra, v, tin, pt, payer, slip, onStep });
    else await lt.start({ swapWei: laterSwapWei(q), extraWei: extra, token: S.get, sym: get.sym, dec: get.dec, to, toName, depositWei: dep,
      dest: hop ? { kind: 'address' } : dest, gasWei: hop ? 0n : laterGas(), pay: hop ? { token: S.pay, sym: pt.sym, dec: pt.dec } : pay, hop, onStep });
    popped = true; reward(earned);
    LATER.rand = Math.random();
    LATER.on = false; S.amt = ''; S.q = null; S.seq++; S.to = null; S.toTacit = null; S.toTacitBad = ''; S.toOpen = false; $('#to-in').value = '';
    say('<span class="ok">Deposited.</span> The swap waits below.', 'ok', true);
  } catch (e) {
    moved = !!e?.moved;
    const stopped = e instanceof UserStopped || e?.userStopped || e?.unlockCancelled;
    const unsure = !stopped && plans().some((x) => x.state === 'unsure' && Date.now() - x.at < 10 * 60e3);
    say(stopped ? (e?.zeroed ? `Your ${esc(e.zeroed)} allowance was set to zero; nothing else was sent.` : 'Nothing was sent.') : `${esc(wordsOf(e))}${unsure ? ' It may have been sent: check the steps below before depositing again.' : ''}`, stopped ? '' : 'err', true);
  }
  finally { S.busy = false; pageSigner.pin = null; LATER.depStep = ''; depAsked = ''; changed(); paint(); paintSteps(); H.onDone?.(); readBalances().then(paintSides, () => {}); }
  if (moved) requote(true);
}
async function relayStart(lt, { q, to, toName, get, dep, extra, v, tin, pt, payer, slip, onStep }) {
  const from = W.account;
  LATER.depStep = 'No ETH needed: reading the price and the fee…'; say(LATER.depStep); paintSteps();
  const fees = await priceRelayFee({ payer, tin, pt });
  return lt.startBoxed({ swapWei: laterSwapWei(q), extraWei: extra, token: S.get, sym: get.sym, dec: get.dec, to, toName, depositWei: dep,
    pay: { token: S.pay, sym: pt.sym, dec: pt.dec, amountIn: tin, typed: q.wei, route: v.r0.name }, onStep, fund: (box) => relayFund(lt, box, { from, q, v, tin, pt, fees, slip }) });
}
async function priceRelayFee({ payer, tin, pt }) {
  const tac = lc(R.TAC), nothing = (m) => Object.assign(new Error(m), { nothingSpent: true });
  const gasPrice = BigInt(await rpc('eth_gasPrice', []));
  const price = (k) => GR.feeFor({ gasPriceWei: gasPrice, ethToToken: (w) => kyberEthTo(k, w) });
  let feeToken = payer === 'tac' ? R.TAC : S.pay, fee = await price(feeToken);
  if (fee == null && payer === 'tac') { feeToken = S.pay; fee = await price(feeToken); }
  if (fee == null) throw nothing('Could not price the network fee. Nothing was sent.');
  const isTac = lc(feeToken) === tac, fu = usdOf(lc(feeToken), fee), su = usdOf(lc(S.pay), tin), feeTxt = `${tidy(amtFmt(fee, isTac ? 18 : pt.dec))} ${isTac ? 'TAC' : esc(pt.sym)}`;
  if ((fu != null && fu > 25) || (fu != null && su != null && fu * 4 > su)) throw nothing(`The network fee is too high for this swap right now (${feeTxt}). Swap more, add a little ETH, or try when gas is lower. Nothing was sent.`);
  return { feeToken, fee, feeTxt, gasPrice };
}
async function relayFund(lt, box, ctx) {
  const posted = { at: false };
  try { return await relayFundRun(lt, box, ctx, posted); }
  catch (e) { if (e && !posted.at && !e.nothingSpent) e.nothingSpent = true; throw e; }
}
async function relayFundRun(lt, { box, amount }, { from, q, v, tin, pt, fees, slip }, posted) {
  const relay = GR.GAS_RELAY[1], tac = lc(R.TAC), { feeToken } = fees, ft = tokenOf(lc(feeToken));
  let { fee, feeTxt } = fees;
  const nothing = (m, more = {}) => Object.assign(new Error(m), { nothingSpent: true, ...more });
  const note = (h) => { LATER.depStep = h.replace(/<[^>]+>/g, ''); say(h); paintSteps(); };
  const dl = chainDeadline(1200), stand = '0x' + Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => b.toString(16).padStart(2, '0')).join('');
  const tacRoute = (a, who) => lt.mod.sellTac({ venues, amount: a, account: relay, to: who, slippageBps: slip, deadline: dl, gasPrice: fees.gasPrice });
  const route = (a, who) => (lc(S.pay) === tac ? tacRoute(a, who) : A.bestRoute({ ethCall, to: who, refundTo: relay, tokenIn: S.pay, tokenOut: R.ZERO, amountIn: a, slippageBps: slip, deadline: dl }));
  note('Reading the price again…');
  const sized = await within(lt.mod.sizeBoxed({ route: (a) => route(a, stand), amountIn: q.wei, out: v.r0.out, needWei: amount }), 25e3, 'zQuoter did not answer in time. Nothing was sent; try again.');
  if (!sized) throw nothing(`No onchain route sells ${pt.sym} for the deposit right now. Nothing was sent.`);
  if (sized.amountIn > (tin * BigInt(10000 + slip)) / 10000n) throw nothing(`The price moved: the deposit takes more ${pt.sym} than was shown. Nothing was sent; check it and press again.`, { moved: true });
  const rb = await within(route(sized.amountIn, box), 20e3, 'zQuoter did not answer in time. Nothing was sent; try again.');
  if (!rb || rb.out < amount) throw nothing('The price moved while the deposit box was made. Nothing was sent; press again.', { moved: true });
  if (rb.legs) { fee = (fee * (GR.GAS_UNITS + SPLIT_EXTRA_GAS.TAC_TO_ETH)) / GR.GAS_UNITS; feeTxt = `${tidy(amtFmt(fee, lc(feeToken) === tac ? 18 : pt.dec))} ${lc(feeToken) === tac ? 'TAC' : esc(pt.sym)}`; }
  const held = await balanceNow(S.pay, from), total = lc(feeToken) === lc(S.pay) ? sized.amountIn + fee : sized.amountIn;
  if (held < total) throw nothing(`Not enough ${esc(pt.sym)}: the deposit and the network fee need ${tidy(amtFmt(total, pt.dec))}. Nothing was sent.`);
  if (lc(feeToken) !== lc(S.pay) && (await balanceNow(feeToken, from)) < fee) throw nothing(`Not enough ${esc(ft.sym)} for the network fee. Nothing was sent.`);
  const { order, data } = GR.buildOrder({ payer: from, tokenIn: S.pay, amountIn: sized.amountIn, feeToken, fee, tokenOut: R.ZERO, minOut: amount, recipient: box, target: R.ZROUTER, data: rb.callData, ttlSecs: 240, now: Number(chainDeadline(0)) - 60 });
  note(`Sign the deposit in your wallet. ${feeTxt} pays the network fee: no ETH is needed.`);
  posted.at = true;
  const hash = await GR.placeOrder({ order, data, from, symbol: esc(pt.sym), sign: { typed: (td) => signTyped(td, from) }, rpc, step: (t) => note(`${esc(t)}…`), api: API, now: () => Number(chainDeadline(0)) - 60,
    guard: () => { if (lc(W.account || '') !== lc(from)) throw nothing('The wallet’s account changed, so nothing was sent.'); } });
  return { hash, amountIn: sized.amountIn, route: rb.name };
}
const BLEND = {};
const ago_ = (t, to = Date.now()) => { const m = Math.max(0, Math.floor((to - t) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const stepLi = (state, n, title, detail = '', action = '') => `<li class="${state}"${state === 'now' ? ' aria-current="step"' : ''}><i class="mk" aria-hidden="true">${state === 'done' ? '✓' : state === 'fail' ? '!' : state === 'now' ? '' : n}</i><div class="t"><span>${title}</span>${detail ? `<small>${detail}</small>` : ''}</div>${action ? `<div class="a">${action}</div>` : ''}</li>`;
let STEPS_HTML = null;
function paintSteps() {
  const all = plans().filter((p) => p.state !== 'done' || Date.now() - (p.doneAt || 0) < 864e5);
  let room = Math.max(0, 6 - all.filter((p) => p.state !== 'done').length);
  const el = $('#steps'), ps = all.filter((p) => p.state !== 'done' || room-- > 0), into = intoRows() + exitRows();
  el.hidden = !ps.length && !into;
  if (LT) for (const p of ps) if (p.state === 'done' && !p.got && p.swapTx && !GOT.has(p.id)) { GOT.add(p.id); learnGot(p.id).catch(() => {}); }
  const bw = ps.find(boxOpen);
  if (bw && !BOXW.t && !S.busy && depKeyed()) BOXW.t = setTimeout(boxWatch, Date.now() - bw.at < 60e3 ? 12e3 : 30e3);
  for (const p of ps) if (p.state === 'stopped' && p.boxed && p.box && p.boxIntent && !p.reclaimedAt && !BOXES[p.id]?.busy && Date.now() - (BOXES[p.id]?.at || 0) > 60e3) readBox(p);
  const html = ps.map((p) => {
    const b = BLEND[p.id], o = LATER.offers[p.id], id = esc(p.id), hd = p.hop ? Number(p.hop.dec) : 18, unit = p.hop ? p.hop.sym : 'ETH', amt = tidy(amtFmt(BigInt(p.swapWei), hd));
    const link = (h) => `<a href="https://etherscan.io/tx/${esc(h)}" target="_blank" rel="noopener noreferrer" aria-label="Transaction ${esc(h.slice(0, 10))}">${esc(h.slice(0, 8))}…↗</a>`;
    const pool = !!p.dest && p.dest.kind !== 'address', shielding = p.state === 'shielding', held = p.state === 'held';
    const deposited = !!p.depositedAt, done = p.state === 'done', swapping = p.state === 'swapping', stopped = p.state === 'stopped', waiting = p.state === 'waiting', swapped = done || shielding || held;
    const depDoubt = !deposited && !stopped && (p.state === 'unsure' || Date.now() - p.at > (p.boxed ? 20 : 3) * 60e3);
    const swapDoubt = deposited && !done && (p.state === 'unsure' || (swapping && Date.now() - (p.swapAt || p.at) > 10 * 60e3));
    const marks = b ? Math.min(5, Math.ceil(b.since / 2)) : 0;
    const meter = b ? ` <span class="mix" role="img" aria-label="Mixed with ${Math.ceil(b.since / 2)} other transactions since yours">${[0, 1, 2, 3, 4].map((i) => `<i${i < marks ? ' class="on"' : ''}></i>`).join('')}</span>` : '';
    const left = p.swapAt || p.doneAt, inFor = left ? ago_(p.depositedAt || p.at, left) : ago_(p.depositedAt || p.at);
    const mix = b ? `${b.since ? `mixed with ${b.since} since yours` : 'nothing new in the pool yet'} · ${inFor}${meter}` : p.mixed != null ? `${p.mixed ? `mixed with ${p.mixed} since yours` : 'nothing new in the pool yet'} · ${inFor}` : left ? inFor : `${inFor} so far`;
    const check = `<button type="button" class="btn sm ghost" data-later-check="${id}">Check it</button>`;
    const s1 = p.held ? stepLi('done', 1, 'In the pool', `${amt} ${esc(unit)}${b ? ` · ${b.since ? `mixed with ${b.since} since your latest deposit` : 'nothing deposited since your latest yet'}${meter}` : ', yours and hidden'}`, 'held privately')
      : stopped ? stepLi('fail', 1, 'Deposit', 'did not go through') : depDoubt ? stepLi('fail', 1, 'Deposit', 'not confirmed', check)
      : deposited ? stepLi('done', 1, 'Deposit', p.pay ? `${tidy(amtFmt(BigInt(p.pay.amountWei), Number(p.pay.dec)))} ${esc(p.pay.sym)} in` : '', p.depositTx ? link(p.depositTx) : 'in the pool')
        : stepLi('now', 1, 'Deposit', LATER.depStep && p.id === ps[0]?.id ? esc(LATER.depStep) : p.boxed ? (p.depositTx || p.soldAt ? 'the pool’s keeper is making it private…' : p.box ? 'the relay is sending it…' : 'opening your deposit box…') : 'sending…');
    const s2 = p.held ? '' : !deposited ? stepLi('todo', 2, 'Hidden in the pool') : swapped || swapping || swapDoubt || (waiting && o) ? stepLi('done', 2, 'Hidden in the pool', mix) : stepLi('now', 2, 'Hidden in the pool', mix);
    const got = p.got ? `${tidy(amtFmt(BigInt(p.got), Number(p.dec)))} ${esc(p.sym)} received` : p.min ? `${tidy(amtFmt(BigInt(p.min), Number(p.dec)))} ${esc(p.sym)} or more` : '';
    const n3 = p.held ? 2 : 3, out3 = p.hop ? lc(p.token) === lc(p.hop.token) : p.token === lc(R.ZERO), tt = out3 ? 'Pay out' : 'Swap out';
    const s3 = swapped ? stepLi('done', n3, tt, got, p.swapTx ? link(p.swapTx) : 'done') : swapDoubt ? stepLi('fail', n3, tt, 'not confirmed', check)
      : swapping ? stepLi('now', n3, tt, esc(LATER.step[p.id] || 'sending…')) : waiting && o ? stepLi('now', n3, tt, 'confirm the price')
      : waiting ? stepLi('todo', n3, tt) : stepLi('todo', n3, tt);
    const s4 = !pool ? '' : done ? stepLi('done', 4, 'Private', p.sendTx ? `sent to ${esc(p.dest.name || 'the Tacit address')}` : '', (p.sendTx || p.shieldTx) ? link(p.sendTx || p.shieldTx) : 'done')
      : held ? stepLi('fail', 4, 'Private', p.shieldTx ? 'private; not sent on' : 'not yet', `<button type="button" class="btn sm" data-later-shield="${id}">${p.shieldTx ? 'Send it on' : 'Make private'}</button>`)
      : shielding ? stepLi(S.busy ? 'now' : 'todo', 4, 'Private', S.busy ? 'making it private…' : 'the TAC is in this key’s address', S.busy ? '' : `<button type="button" class="btn sm" data-later-shield="${id}">Make private</button>`)
      : stepLi('todo', 4, 'Private');
    const dec = Number(p.dec), self = o?.via === 'self';
    const offer = waiting && o ? `<div class="offer"><div><small>You get at least</small><b>${esc(tidy(amtFmt(o.min, dec)))} ${esc(p.sym)}</b>${o.ks ? `<small>KyberSwap ${esc(tidy(amtFmt(o.ks, dec)))}</small>` : ''}</div>`
      + `<div class="acts"><button type="button" class="btn" data-later-ok="${id}" data-via="${self ? 'self' : 'relay'}">${self ? 'Confirm from this wallet' : 'Confirm swap'}</button><button type="button" class="btn ghost" data-later-no="${id}">Not now</button></div></div>` : '';
    const cta = waiting && !o ? `<div class="cta"><button type="button" class="btn" data-later-go="${id}">${out3 ? 'Pay out now' : 'Swap now'}</button><small>${p.held ? 'You see the price and confirm it before anything is sent.' : b?.since ? `Mixed with ${Math.ceil(b.since / 2)} other transaction${b.since > 2 ? 's' : ''} in the pool since yours. Swap now, or wait for more. You confirm the price first.` : 'The longer it waits, the more deposits mix with it. You confirm the price before anything is sent.'}</small></div>` : '';
    const chip = stopped || depDoubt || swapDoubt ? LATER_CHIP.unsure : waiting && !deposited ? LATER_CHIP.depositing : waiting && o ? ['Confirm price', ''] : LATER_CHIP[p.state] || null;
    const selfOk = p.refused && waiting && W.account && lc(W.account) !== p.from;
    const bx = BOXES[p.id], back = stopped && p.boxed && p.boxIntent && !p.reclaimedAt && bx?.wei > 0n && chainNow() > Number(p.boxIntent.deadline)
      ? `<div class="cta"><button type="button" class="btn" data-later-reclaim="${id}">Send ${esc(tidy(amtFmt(bx.wei, 18)))} ETH back</button><small>It goes to ${shortAddrH(String(p.boxIntent.refund))}, an address only your key controls, where the pool’s keeper turns it into private ETH. Your wallet pays the gas.</small></div>` : '';
    const note = p.err && !done ? `<p class="note ${stopped || depDoubt || swapDoubt ? 'err' : 'warn'}" role="status">${esc(p.err)}${selfOk ? ` <button type="button" class="link" data-later-self="${id}">Send it from this wallet</button>` : ''}</p>` : '';
    const x = done ? `<button type="button" class="x" data-later-forget="${id}" aria-label="Hide">×</button>` : stopped || held ? `<button type="button" class="x" data-later-forget="${id}"${held || (stopped && p.boxed && p.boxIntent && !p.reclaimedAt) ? ' data-ask="1"' : ''} aria-label="Remove">×</button>`
      : waiting ? `<button type="button" class="x" data-later-forget="${id}" data-ask="1" aria-label="Remove this swap">×</button>` : '';
    const where = p.into ? `into your private ${esc(p.sym)}` : !pool ? `to ${p.toName ? esc(p.toName) : shortAddrH(p.to)}` : p.dest.kind === 'tacit' ? `to ${esc(p.dest.name || `tacit1…${String(p.dest.pubHex).slice(-6)}`)}, privately` : 'to your private balance';
    const held_ = BigInt(p.depositWei || 0);
    const poolName = p.hop ? `the private ${esc(p.hop.sym)} pool` : 'the private ETH pool', seeIt = p.hop ? `/#device/${esc(String(p.hop.id).replace(/^1-/, ''))}` : '/pay/eth/';
    const now = stopped || depDoubt || swapDoubt ? '' : !deposited ? (p.boxed ? 'The relay is making your deposit: no ETH needed.' : `Depositing into ${poolName}.`)
      : waiting && p.held ? `${amt} ${esc(unit)} out of ${poolName}: confirm the price below.`
      : waiting ? `${tidy(amtFmt(held_, hd))} ${esc(unit)} is in ${poolName}, yours and hidden. Swap it out when you like.`
      : swapping ? 'Swapping it out of the pool.'
      : done ? `Done. The rest of the deposit stays private in the pool. <a href="${seeIt}">See it →</a>` : '';
    const head = p.pay?.typed ? `${tidy(amtFmt(BigInt(p.pay.typed), Number(p.pay.dec)))} ${esc(p.pay.sym)}` : `${esc(amt)} ${esc(unit)}`;
    return `<section class="plan" aria-label="Private swap of ${head} to ${esc(p.sym)}"><header><svg class="tk sm" aria-hidden="true"><use href="#tk-peth"/></svg><b>${head} → ${esc(p.sym)}</b><small>${where}</small>${chip ? `<em class="chip ${chip[1]}">${chip[0]}</em>` : ''}${x}</header>${now ? `<p class="now">${now}</p>` : ''}<ol class="st">${s1}${s2}${s3}${s4}</ol>${offer}${cta}${note}${back}</section>`;
  }).join('') + into;
  if (html !== STEPS_HTML || el.innerHTML === '') { el.innerHTML = html; STEPS_HTML = html; }
}
const INTOB = {};
const intoWorth = (x, v) => { try { return v > 0n && v * 1000n >= BigInt(x.intent.amount) * 25n; } catch { return v > 0n; } };
const intoBoxes = () => { try { return JSON.parse(localStorage.getItem(INTO_BOXES) || '[]').filter((x) => x && x.box && x.intent && x.router && !x.reclaimedAt && !x.empty && !x.small); } catch { return []; } };
function intoRows() {
  const due = intoBoxes().filter((x) => chainNow() > Number(x.intent.deadline));
  for (const x of due) { const k = lc(x.box), r = INTOB[k]; if (!r?.busy && Date.now() - (r?.at || 0) > 60e3) intoRead(x); }
  return due.filter((x) => intoWorth(x, INTOB[lc(x.box)]?.held)).map((x) => {
    const t = tokenOf(lc(x.token)) || { sym: 'tokens', dec: 18 }, v = INTOB[lc(x.box)].held, b = esc(x.box), sent = !!x.reclaimTx && Date.now() - (x.reclaimAt || 0) < 30 * 60e3;
    return `<section class="plan" aria-label="A deposit box to send back"><header><svg class="tk sm" aria-hidden="true"><use href="#tk-peth"/></svg><b>${esc(tidy(amtFmt(v, t.dec)))} ${esc(t.sym)} left in a deposit box</b><small>from a swap into your private ${esc(t.sym)}</small></header>`
      + `<div class="cta"><button type="button" class="btn" data-into-reclaim="${b}"${sent ? ' disabled' : ''}>${sent ? 'Being sent back…' : 'Send it back'}</button><small>It goes to ${shortAddrH(String(x.intent.refund))}, an address only your key controls.</small></div></section>`;
  }).join('');
}
function intoRead(x) {
  const k = lc(x.box), token = lc(x.token || R.ZERO);
  INTOB[k] = { ...INTOB[k], busy: true };
  const ask = isEth(token) ? ['eth_getBalance', [x.box, 'latest']] : ['eth_call', [{ to: token, data: '0x70a08231' + k.replace(/^0x/, '').padStart(64, '0') }, 'latest']];
  light(...ask)
    .then(async (h) => {
      const held = BigInt(h), none = held === 0n && !x.reclaimTx && await surelyNone(...ask); INTOB[k] = { held, at: Date.now() };
      if (none) keepIntoBox({ ...x, empty: Date.now() });
      else if (held === 0n) return;
      else if (!x.reclaimTx && !intoWorth(x, held)) keepIntoBox({ ...x, small: String(held) });
    }, () => { INTOB[k] = { held: null, at: Date.now() }; })
    .then(paintSteps);
}
async function intoReclaim(box) {
  const rec = intoBoxes().find((x) => lc(x.box) === lc(box));
  if (!rec || S.busy) return;
  if (!W.account) { await H.connect(); return; }
  S.busy = true; pageSigner.pin = W.account || null; paintQuote(); say('Checking the deposit box…');
  const steps = { 'confirm in your wallet': 'Confirm sending it back in your wallet…', 'waiting for the block': 'Waiting for the block…' }, t = tokenOf(lc(rec.token)) || { sym: 'tokens', dec: 18 };
  try {
    const r = await (await ltLoad()).reclaimIntoBox(rec, { onStep: (s) => say(steps[s] || esc(s)), onSent: (h, held) => keepIntoBox({ ...rec, reclaimTx: h, reclaimAt: h ? Date.now() : null, reclaimHeld: held }) });
    keepIntoBox({ ...rec, reclaimTx: r.hash, reclaimHeld: r.held, reclaimedAt: Date.now() });
    remember(r.hash, `${tidy(amtFmt(r.held, t.dec))} ${t.sym} sent back from a deposit box`);
    say(`<span class="ok">Sent back.</span> ${esc(tidy(amtFmt(r.held, t.dec)))} ${esc(t.sym)} went to ${shortAddrH(r.to)}, an address only your key controls. ${txLink(r.hash)}`, 'ok', true);
  } catch (e) { say(e instanceof UserStopped || e?.userStopped ? declinedWords(e, 'Nothing was sent.') : esc(wordsOf(e)), e instanceof UserStopped || e?.userStopped ? '' : 'err', true); }
  finally { S.busy = false; pageSigner.pin = null; delete INTOB[lc(box)]; paint(); paintSteps(); H.onDone?.(); }
}
const BOXW = { t: 0 };
const BOXES = {};
function readBox(p) {
  const id = p.id;
  BOXES[id] = { ...BOXES[id], busy: true };
  ltLoad().then((lt) => lt.boxHolds(p)).then((wei) => { BOXES[id] = { wei, at: Date.now() }; }, () => { BOXES[id] = { wei: null, at: Date.now() }; }).then(paintSteps);
}
const boxOpen = (p) => p.boxed && p.box && (p.state === 'depositing' || p.state === 'unsure') && Date.now() - p.at < 2400e3;
async function boxWatch() {
  BOXW.t = 0;
  const p = plans().find(boxOpen);
  if (!p || S.busy || !depKeyed()) return;
  try { await (await ltLoad()).check(p); } catch { }
  paintSteps();
}
const GOT = new Set(), TRANSFER_T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
async function learnGot(id) {
  const p = plans().find((x) => x.id === id);
  if (!p?.swapTx || p.got || p.token === lc(R.ZERO) || p.into || (p.dest && p.dest.kind !== 'address')) return;
  for (let i = 0; i < 8; i++) {
    const rc = await LT.receiptOf(p.swapTx);      // (by the private route: the nodes that are asked for this wallet's balances are not told which payout is its own)
    if (rc) {
      const got = (rc.logs || []).filter((l) => lc(l.address) === lc(p.token) && l.topics?.[0] === TRANSFER_T && lc('0x' + String(l.topics[2] || '').slice(26)) === lc(p.to)).reduce((a, l) => a + BigInt(l.data), 0n);
      if (got > 0n) { try { localStorage.setItem(PLANS_KEY, JSON.stringify(plans().map((x) => (x.id === id ? { ...x, got: String(got) } : x)))); } catch { } paintSteps(); }
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}
async function laterOffer(id, via = 'relay', again = false) {
  const p = plans().find((x) => x.id === id);
  if (!p || S.busy) return;
  if (p.state !== 'waiting') { paintSteps(); return; }
  proverSoon(true);
  S.busy = true; if (!again) S.note = ''; paintQuote(); say('Reading the price…');
  try {
    const lt = await ltLoad(), o = await lt.offer(p, { slippageBps: S.slip });
    LATER.offers[id] = { ...o, via };
    say('');
  } catch (e) { say(esc(wordsOf(e)), 'err', true); }
  finally { S.busy = false; paint(); paintSteps(); }
}
// The word a kept swap wears for each state swap/later.js writes (held to that list by tests/flow-states.test.mjs).
const LATER_CHIP = {
  depositing: ['Depositing', ''], waiting: ['Ready', 'ok'], swapping: ['Swapping', ''], unsure: ['Needs a look', 'err'], stopped: ['Needs a look', 'err'],
  shielding: ['Making private', ''], held: ['Needs a look', 'err'], done: ['Done', 'ok'],
};
async function laterCheck(id) {
  const p = plans().find((x) => x.id === id);
  if (!p || S.busy) return;
  S.busy = true; paintQuote(); say('Checking it against the pool…');
  const had = p.err;
  try { const q = await (await ltLoad()).check(p); say(q.err && q.err !== had ? esc(q.err) : q.state === 'done' ? 'Its swap went through.' : q.state === 'shielding' ? 'Its swap went through. Making it private is the step that is left.' : q.state === 'waiting' ? 'It is in the pool and waits to be swapped.' : q.state === 'depositing' ? 'The relay has sent it. The pool’s keeper has not completed the deposit yet: it is looked for again.' : esc(q.err || 'It did not go through.'), '', true); }
  catch (e) { say(esc(wordsOf(e)), 'err', true); }
  finally { S.busy = false; paint(); paintSteps(); }
}
async function laterSwap(id, via = 'relay') {
  const p = plans().find((x) => x.id === id);
  let shown = LATER.offers[id];
  if (!p || S.busy || !shown) return;
  if (p.state !== 'waiting') { delete LATER.offers[id]; paintSteps(); return; }
  if (via === 'self') {
    if (!(await askYes('This wallet pays for the swap out and is seen sending it. Send it from this wallet?', { ok: 'Send from this wallet' }))) return;
    if (S.busy || !LATER.offers[id]) return;   // the sheet does not hold the page still as the browser's box did: what was true when it opened is checked again
  }
  const slip = S.slip;
  S.busy = true; S.note = ''; pageSigner.pin = via === 'self' ? W.account || null : null; paintQuote();
  let again = false;
  try {
    const lt = await ltLoad();
    try { await (await pvLoad()).open(); } catch (e) { if (!e?.unlockCancelled) throw e; return; }
    readBlend().catch(() => {});
    if (p.token !== lc(R.ZERO) && Date.now() - shown.at > 60e3) {
      say('Reading the price again…');
      const again = await lt.offer(p, { slippageBps: slip });
      if (again.min < shown.min) { LATER.offers[id] = { ...again, ks: shown.ks, via }; say('The price moved while you signed in. Check it and confirm again; nothing was sent.', '', true); return; }
      shown = LATER.offers[id] = { ...again, ks: shown.ks, via };
    }
    if (BLEND[id]) p.mixed = BLEND[id].since;
    const done = await lt.swapOut(p, { shown, slippageBps: slip, via, onBox: (b) => keepIntoBox({ ...b, pay: p.hop ? lc(p.hop.token) : lc(R.ZERO), hash: null }), onStep: stepper((s) => { LATER.step[id] = laterStep(s); say(esc(laterStep(s))); paintSteps(); }) });
    delete LATER.offers[id];
    if (done.state === 'shielding') { paintSteps(); await lt.shield(done, { onStep: stepper((s) => say(esc(laterStep(s)))) }); }
    const where = done.into ? `is on its way into your private ${esc(p.sym)} pool: its relay completes it within minutes` : done.dest?.kind === 'tacit' ? `was sent privately to ${esc(done.dest.name || 'the Tacit address')}` : done.dest?.kind === 'me' ? 'is in your private balance' : `went to ${shortAddrH(p.to)}`;
    remember(done.swapTx, `${tidy(amtFmt(BigInt(p.swapWei), p.hop ? p.hop.dec : 18))} ${p.hop ? p.hop.sym : 'ETH'} → ${p.sym}, privately${done.into ? ', into your pool' : done.dest?.kind === 'address' || !done.dest ? `, to ${shortAddr(p.to)}` : ''}`);
    if (p.held) H.moves?.stale?.(p.hop ? lc(p.hop.token) : lc(R.ZERO), 'pay');
    say(`<span class="ok">Swapped.</span> ${esc(p.sym)} ${where}. <a href="https://etherscan.io/tx/${esc(done.swapTx)}" target="_blank" rel="noopener noreferrer">What the chain sees ↗</a>`, 'ok', true);
    GOT.add(id); learnGot(id).catch(() => {});
  } catch (e) {
    say(esc(wordsOf(e)), 'err', true);
    if (e?.moved) { delete LATER.offers[id]; again = true; }
  }
  finally { delete LATER.step[id]; S.busy = false; pageSigner.pin = null; paint(); paintSteps(); H.onDone?.(); }
  if (again) laterOffer(id, via, true);
}
async function laterReclaim(id) {
  const p = plans().find((x) => x.id === id);
  if (!p || S.busy || p.state !== 'stopped') return;
  if (!W.account) { await H.connect(); return; }
  S.busy = true; pageSigner.pin = W.account || null; paintQuote(); say('Checking the deposit box…');
  const steps = { 'confirm in your wallet': 'Confirm sending it back in your wallet…', 'waiting for the block': 'Waiting for the block…' };
  try {
    const r = await (await ltLoad()).reclaimBox(p, { onStep: (t) => say(steps[t] || esc(t)) });
    remember(r.hash, `${tidy(amtFmt(r.wei, 18))} ETH sent back from a deposit box`);
    say(`<span class="ok">Sent back.</span> ${esc(tidy(amtFmt(r.wei, 18)))} ETH went to ${shortAddrH(r.to)}, an address only your key controls, where the pool’s keeper turns it into private ETH. ${txLink(r.hash)}`, 'ok', true);
  } catch (e) { say(e instanceof UserStopped || e?.userStopped ? declinedWords(e, 'Nothing was sent.') : esc(wordsOf(e)), e instanceof UserStopped || e?.userStopped ? '' : 'err', true); }
  finally { S.busy = false; pageSigner.pin = null; delete BOXES[id]; paint(); paintSteps(); H.onDone?.(); }
}
async function laterShield(id) {
  const p = plans().find((x) => x.id === id);
  if (!p || S.busy) return;
  if (p.state !== 'shielding' && p.state !== 'held') { paintSteps(); return; }
  S.busy = true; S.note = ''; paintQuote(); paintSteps();
  try {
    const lt = await ltLoad();
    try { await (await pvLoad()).open(); } catch (e) { if (!e?.unlockCancelled) throw e; return; }
    const done = await lt.shield(p, { onStep: stepper((s) => say(esc(laterStep(s)))) });
    say(`<span class="ok">Private.</span> ${esc(p.sym)} ${done.dest.kind === 'tacit' ? `was sent to ${esc(done.dest.name || 'the Tacit address')}` : 'is in your private balance'}.`, 'ok', true);
  } catch (e) { say(esc(wordsOf(e)), 'err', true); }
  finally { S.busy = false; paint(); paintSteps(); H.onDone?.(); }
}
async function readBlend() {
  const ps = plans().filter((p) => p.state === 'waiting');
  if (!ps.length || !LT || !depKeyed()) return;
  for (const p of ps) { try { BLEND[p.id] = await LT.blend(p); } catch { } }
  paintSteps();
}
function stepsClick(e) {
  const g = e.target.closest('[data-later-go]'), ok_ = e.target.closest('[data-later-ok]'), no = e.target.closest('[data-later-no]'), c = e.target.closest('[data-later-check]');
  const s = e.target.closest('[data-later-self]'), f = e.target.closest('[data-later-forget]'), sh = e.target.closest('[data-later-shield]'), rb = e.target.closest('[data-later-reclaim]');
  if (sh) laterShield(sh.dataset.laterShield);
  if (rb) laterReclaim(rb.dataset.laterReclaim);
  const ir = e.target.closest('[data-into-reclaim]'); if (ir) intoReclaim(ir.dataset.intoReclaim);
  if (g) laterOffer(g.dataset.laterGo);
  if (ok_) laterSwap(ok_.dataset.laterOk, ok_.dataset.via === 'self' ? 'self' : 'relay').then(readBlend, () => {});
  if (no) { delete LATER.offers[no.dataset.laterNo]; say(''); paintSteps(); }
  if (c) laterCheck(c.dataset.laterCheck);
  if (s) laterOffer(s.dataset.laterSelf, 'self');
  if (f) {
    const id = f.dataset.laterForget, drop = () => { try { localStorage.setItem(PLANS_KEY, JSON.stringify(plans().filter((p) => p.id !== id))); } catch { } paintSteps(); };
    if (!f.dataset.ask) drop(); else whenYes(askYes((() => { const pl = plans().find((p) => p.id === id); return pl?.boxed && pl.boxIntent && !pl.reclaimedAt && pl.state === 'stopped' ? 'Remove this swap? Its deposit box may still hold ETH, and this record is what sends it back from here. Removing it means that can no longer be done on this page.' : pl?.state === 'held' ? (pl.shieldTx ? 'Remove this swap? What it bought is in your private balance and has not been sent on yet: this row is what sends it.' : 'Remove this swap? What it bought is at your key’s own address and is not private yet: this row is what makes it private.') : pl?.held ? 'Remove this plan? The balance stays in the pool, yours.' : pl?.hop ? `Remove this plan? Its deposit stays in your private ${pl.hop.sym} balance.` : 'Remove this plan? Its deposit stays in your private ETH balance, on the private ETH page.'; })(), { ok: 'Remove', danger: true }), drop);
  }
}

async function exitPool(k) {
  const lt = await ltLoad();
  if (isEth(k)) {
    if (LATER.fee == null || Date.now() - LATER.feeAt > 120e3) await readFee().catch(() => {});
    return { open: true, fee: LATER.fee != null && Date.now() - LATER.feeAt <= 120e3 ? LATER.fee : null, hop: null };
  }
  const t = LATER.tp[k];
  if (t && !t.busy && Date.now() - (t.at || 0) < 60e3) return { open: hopOpen(t), fee: t.fee, hop: t.hop };
  const hop = await lt.hopOf(k), open = hopOpen({ hop });
  const fee = open ? await lt.mod.relayFee(Number(lt.mod.HOP_GAS), undefined, hop.keeper, hop.pool).catch(() => null) : null;
  LATER.tp[k] = { ...(t || {}), hop, fee, served: !!lt.mod.SERVED[k], at: Date.now(), tried: Date.now(), busy: false };
  return { open, fee, hop };
}
async function quoteExit(my, wei) {
  const pay = tokenOf(S.pay), get = tokenOf(S.get);
  if (tacSwap()) wei = alignTac(wei);
  const miss = lost, done = (q) => { if (my !== S.seq) return; if (!q.rows?.length && q.why && lost !== miss) throw notRead(); S.q = { ...q, kind: 'exit', wei, at: now() }; paint(); };
  const lt = await ltLoad();
  const stand = standIn(), deadline = chainDeadline(1200);
  const price = () => {
    const out = exitOf()?.wallet && !isEth(S.pay)
    ? A.bestRoute({ ethCall, to: PREVIEW, refundTo: PREVIEW, tokenIn: S.pay, tokenOut: S.get, amountIn: wei, slippageBps: S.slip, deadline })
    : isEth(S.pay)
    ? (S.get === lc(R.TAC) ? lt.mod.routeOutTac({ venues, amount: wei, to: stand, slippageBps: S.slip, deadline, gasPrice: gasPrice() }) : lt.mod.routeOut({ ethCall, token: S.get, amount: wei, to: stand, slippageBps: S.slip, deadline }))
    : lt.mod.routeFrom({ ethCall, venues, tokenIn: S.pay, token: isEth(S.get) ? R.ZERO : S.get, amount: wei, to: stand, slippageBps: S.slip, deadline, gasPrice: gasPrice() });
    return within(out, 25e3, 'zQuoter did not answer in time. Try again.').then((r) => ({ r }), (e) => ({ e }));
  };
  const routeP = S.pay === S.get ? null : price();
  const pool = exitOf()?.wallet ? { open: true, fee: null, hop: null } : await exitPool(S.pay);
  if (!pool.open) return done({ rows: [], why: `The private ${pay.sym} pool is not open yet.` });
  if (pool.fee == null && !exitOf()?.wallet) return done({ rows: [], why: `No price for the private ${pay.sym} pool yet. Try again in a moment.` });
  if (S.pay === S.get) return done({ rows: [{ k: 'exit', name: `${pay.sym} itself`, out: wei, min: wei, best: true }], fee: pool.fee });
  const { r, e } = await routeP;
  if (e) throw e;
  if (!r) return done({ rows: [], why: `No onchain route sells ${pay.sym} for ${get.sym} right now.` });
  const dst = exitOf()?.into ? await exitPool(S.get) : null;
  if (dst && !dst.open) return done({ rows: [], why: `The private ${get.sym} pool is not open yet.` });
  const arrives = dst && dst.fee != null ? (r.min * 997n) / 1000n - dst.fee : null;
  return done({ rows: [{ k: 'exit', name: r.name, out: r.out, min: r.min, legs: r.legs, legsFrom: isEth(S.pay) ? 'ETH' : 'TAC', best: true }], fee: pool.fee, ...(dst ? { dstFee: dst.fee, arrives } : {}) });
}
const exitDest = () => S.to || (W.account ? lc(W.account) : null);
function exitButton(q, r) {
  const pay = tokenOf(S.pay), get = tokenOf(S.get), wei = parseUnits(S.amt, pay.dec), wal = !!exitOf()?.wallet, bal = wal ? (W.account ? S.bal[S.pay] ?? null : null) : H.moves?.held?.(S.pay, 'pay') ?? null, same = S.pay === S.get;
  if (S.busy) return ['Working…', false];
  if (!wei) return [amountWord(S.amt, pay.dec), false];
  if (wal && !W.account) return ['Connect wallet', true];
  if (S.toBad) return ['Check the address', false];
  if (S.toBusy) return ['Finding the address…', false];
  if (q?.busy || !q) return ['Finding the best price…', false];
  if (!r) return [q?.err ? 'Try again' : 'No route', !!q?.err];
  const dest = intoPool() ? 'pool' : exitDest();
  if (!dest) return ['Add the address it goes to', false];
  if (bal != null && wei > bal && (wal || !stagedFits(S.pay, wei))) return [wal ? `Not enough ${pay.sym}` : `Not enough private ${pay.sym}`, false];
  if (bal != null && q.fee != null && wei + 2n * q.fee > bal) return ['Leave room for the relay’s fee', false];
  if (wal && isEth(S.pay) && bal != null && wei + gasKeep() > bal) return ['Leave some ETH for the network fee', false];
  if (wal && !isEth(S.pay) && S.bal[lc(R.ZERO)] != null && 2n * gasKeep() > S.bal[lc(R.ZERO)]) return ['Leave some ETH for the network fee', false];
  if (intoPool() && q.arrives != null && q.arrives <= (q.dstFee ?? 0n)) return ['Too small for the pool’s fee', false];
  if (intoPool()) return [`Swap ${pay.sym} into your private ${get.sym}`, true, 'priv'];
  return [same ? `Withdraw ${pay.sym} → ${who(dest)}` : `Swap ${pay.sym} for ${get.sym} → ${who(dest)}`, true, 'priv'];
}
function paintExit() {
  const q = S.q, r = q?.kind === 'exit' ? q.rows?.[0] || null : null, pay = tokenOf(S.pay), get = tokenOf(S.get), out = $('#out'), rc = $('#rcpt'), go = $('#go'), busy = !!q?.busy;
  out.classList.toggle('busy', busy); out.classList.remove('word');
  if (r && !busy) { out.textContent = tidy(amtFmt(r.out, get.dec)); out.classList.remove('ph'); }
  else if (!busy) { out.textContent = '0'; out.classList.add('ph'); }
  fitSize(out);
  const vo = r && !busy ? usdOf(S.get, r.out) : null;
  $('#get-usd').textContent = vo != null ? `≈ ${usd(vo)}` : '';
  $('#rows').hidden = true; $('#later').hidden = true; $('#ackbox').innerHTML = ''; $('#ackbox').dataset.k = '';
  rc.classList.toggle('stale', busy);
  const lines = [];
  if (r) {
    const inAmt = Number(q.wei) / 10 ** pay.dec, outAmt = Number(r.out) / 10 ** get.dec, dest = exitDest();
    if (S.pay !== S.get && inAmt > 0 && outAmt > 0) lines.push(['Price', (outAmt >= inAmt) !== !!S.pxFlip ? `1 ${pay.sym} = ${sig(outAmt / inAmt)} ${get.sym}` : `1 ${get.sym} = ${sig(inAmt / outAmt)} ${pay.sym}`, '', '', null, 'px-flip']);
    if (S.pay !== S.get) { lines.push(['At least', `${tidy(amtFmt(r.min, get.dec))} ${get.sym}`]); lines.push(['Route', routeCell(r.name, r)]); }
    lines.push(['Chain sees', exitOf()?.wallet ? `your ${tidy(amtFmt(q.wei, pay.dec))} ${pay.sym} swapped into a pool deposit, not whose it is` : intoPool() ? `a swap into a pool deposit, not whose it is` : htmlVal(`${esc(get.sym)} to ${dest ? whoH(dest) : 'the address'}, not from whom`)]);
    if (q.arrives != null && q.arrives > 0n) lines.push(['Arrives', `about ${tidy(amtFmt(q.arrives, get.dec))} ${get.sym}, private`, '', 'A little under the least above, less the relay’s fee of that pool for completing the deposit']);
    const fu = q.fee != null ? usdOf(S.pay, q.fee) : null;
    if (q.fee != null) lines.push(['Relay fee', `${tidy(amtFmt(q.fee, pay.dec))} ${pay.sym}${fu != null ? ` · about ${fu < 1 ? `$${fu.toFixed(2)}` : usd(fu)}` : ''}`, '', 'What the relay charges to send it out of the pool, from your private balance (kept back twice, for a fee that rises before it goes).']);
  }
  rc.hidden = !lines.length;
  rc.innerHTML = lines.map(([k, v, c, t, href, act]) => `<div${t ? ` title="${esc(t)}"` : ''}><dt>${k === 'TAC points' ? TAC_MARK : ''}${esc(k)}</dt><dd class="${c || ''}">${act ? `<button type="button" class="flip-px" data-${act} aria-label="${esc(v)}. Turn it around">${esc(v)}</button>` : cell(v)}</dd></div>`).join('');
  const [label, can, cls] = exitButton(q, r);
  go.textContent = label; go.disabled = !can; go.className = `go${cls ? ` ${cls}` : ''}`;
  if (!S.busy) {
    const own = r && !busy && !intoPool() && W.account && exitDest() === lc(W.account);
    const heavy = r && !busy && q.fee != null && q.wei > 0n && q.fee * 20n > q.wei ? `The relay’s fee is ${Math.round(Number((q.fee * 1000n) / q.wei)) / 10}% of this. A larger amount costs less.` : '';
    if (S.note) say(S.note.h, S.note.cls); else say(lineFor(q, r, 'exit') || (heavy ? `<span class="warn">${esc(heavy)}</span>` : own ? 'To this wallet. A new address keeps it apart from it.' : ''));
  }
}
const INTO_BOXES = 'tacit-swap-into-boxes-v1';
function keepIntoBox(rec) {
  try {
    const l = JSON.parse(localStorage.getItem(INTO_BOXES) || '[]').filter((x) => x && lc(x.box) !== lc(rec.box));
    localStorage.setItem(INTO_BOXES, JSON.stringify([{ ...rec, at: Date.now() }, ...l].slice(0, 100), (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
  } catch { }
}
async function walletIntoGo(q, r) {
  if (!W.account) { await H.connect(); return; }
  if (!r || S.busy) return;
  S.note = '';
  if (now() - (q.at || 0) > 60) { say('The price was read again. Check it and press once more.', '', true); requote(true); return; }
  const get = tokenOf(S.get), wei = q.wei, slip = S.slip;
  S.busy = true; approved = ''; zeroed = ''; pageSigner.pin = W.account || null; paintQuote(); say('Opening your private balance…');
  try {
    const lt = await ltLoad();
    try { await (await pvLoad()).open(); } catch (e) { if (!e?.unlockCancelled) throw e; return; }
    const into_ = await exitPool(S.get);
    if (!into_.open || into_.fee == null) throw new Error(`The private ${get.sym} pool is not ready right now. Try again in a moment.`);
    const pay = tokenOf(S.pay);
    let out;
    if (isEth(S.pay)) out = await lt.swapIntoPool({ swapWei: wei, token: S.get, into: { hop: into_.hop }, slippageBps: slip, shownMin: r.min, onStep: (s) => say(esc(laterStep(s))),
      onBox: (b) => keepIntoBox({ box: b.box, intent: b.intent ?? null, deadline: b.deadline ?? null, router: into_.hop?.state?.router || null, token: S.get, pay: S.pay, hash: null }) });
    else {
      const bx = await lt.depositBoxFor({ into: { hop: into_.hop }, floor: r.min });
      keepIntoBox({ box: bx.box, intent: bx.intent ?? null, deadline: bx.deadline ?? null, router: into_.hop?.state?.router || null, token: S.get, pay: S.pay, hash: null });
      say('Reading the price again…');
      const from = W.account, dl = chainDeadline(1200);
      const zq = await within(A.bestRoute({ ethCall, to: bx.box, refundTo: from, tokenIn: S.pay, tokenOut: S.get, amountIn: wei, slippageBps: slip, deadline: dl }), 20e3, 'zQuoter did not answer in time. Nothing was sent; try again.');
      if (!zq || zq.min < bx.amount) throw new Error('The price moved while the deposit box was made. Nothing was sent; press again.');
      const tx = await aggTx(zq, from);
      say('Checking it first…');
      await runsFirst(tx, from);
      say('Confirm the swap in your wallet.');
      const hash = await wallet.sendTx({ to: tx.to, data: tx.data, value: tx.value || 0n, from, label: 'Swap privately' });
      say('Waiting for the block…');
      const rc = await wallet.receipt(hash);
      if (rc && !(rc.status === '0x1' || rc.status === 1 || rc.status === 'success')) throw new Error('The swap was sent but failed on chain, so nothing reached your private balance.');
      out = { hash: rc?.transactionHash || hash, box: bx.box, arrives: bx.value, intent: bx.intent ?? null, deadline: bx.deadline ?? null };
    }
    if (out?.box) keepIntoBox({ box: out.box, intent: out.intent ?? null, deadline: out.deadline ?? null, router: into_.hop?.state?.router || null, token: S.get, pay: S.pay, hash: out.hash || null });
    remember(out.hash, `${tidy(amtFmt(wei, pay.dec))} ${pay.sym} → ${get.sym}, privately, into your pool`);
    S.amt = ''; S.q = null; S.seq++;
    say(`<span class="ok">Sent.</span> About ${esc(tidy(amtFmt(out.arrives, get.dec)))} ${esc(get.sym)} reach your private balance within minutes. <a href="https://etherscan.io/tx/${esc(out.hash)}" target="_blank" rel="noopener noreferrer">What the chain sees ↗</a>`, 'ok', true);
  } catch (e) { say(e instanceof UserStopped || e?.userStopped ? unsent() : e?.html ? e.message : esc(wordsOf(e)), e instanceof UserStopped || e?.userStopped ? '' : 'err', true); }
  finally { S.busy = false; pageSigner.pin = null; changed(); paint(); H.onDone?.(); H.moves?.stale?.(S.get, 'pay'); readBalances().then(paintSides, () => {}); }
}
async function exitGo() {
  const q = S.q, r = q?.kind === 'exit' ? q.rows?.[0] : null, into = intoPool(), dest = into ? 'pool' : exitDest();
  if (exitOf()?.wallet) return walletIntoGo(q, r);
  if (!r || !dest || S.busy || S.toBad) return;
  S.note = '';
  if (now() - (q.at || 0) > 60) { say('The price was read again. Check it and press once more.', '', true); requote(true); return; }
  const pay = tokenOf(S.pay), get = tokenOf(S.get), wei = q.wei;
  S.busy = true; paintQuote(); say('Opening your private balance…');
  let plan = null;
  try {
    const lt = await ltLoad();
    try { await (await pvLoad()).open(); } catch (e) { if (!e?.unlockCancelled) throw e; return; }
    const pool = await exitPool(S.pay);
    if (!pool.open || pool.fee == null) throw new Error(`No price for the private ${pay.sym} pool yet. Try again in a moment.`);
    const into_ = into ? await exitPool(S.get) : null;
    if (into && (!into_.open || (into_.hop && into_.fee == null))) throw new Error(`The private ${get.sym} pool is not ready right now. Try again in a moment.`);
    plan = await lt.adopt({ swapWei: wei, token: S.get, sym: get.sym, dec: get.dec, to: into ? null : dest, toName: !into && S.toName?.addr === lc(dest) ? S.toName.name : null,
      hop: pool.hop, pay: pool.hop ? { sym: pay.sym, dec: pay.dec } : null, feeWei: pool.fee, ...(into ? { into: { hop: into_.hop } } : {}) });
    S.amt = ''; S.q = null; S.seq++; S.to = null; S.toName = null; S.toOpen = false; $('#to-in').value = ''; say('');
  } catch (e) { say(esc(wordsOf(e)), 'err', true); }
  finally { S.busy = false; changed(); paint(); paintSteps(); }
  if (plan) { readBlend().catch(() => {}); laterOffer(plan.id); }
}

let PVP = null, PV = null;
const pvLoad = () => (PVP ||= import('/swap/private.js?cb=76e7377e').then((m) => {
  PV = m.makePrivate({ getUx, account: pageWallet, ...H.key, now: () => (S.chainT ? (S.chainT + (now() - S.chainAt)) * 1000 : Date.now()), onKey: (why) => { if (why) say(esc(why), 'err', true); else { PV.read().then(paint, () => {}); if (plans().some((x) => x.state === 'waiting')) ltLoad().then(readBlend, () => {}); } paint(); } });
  PV.mod = m;
  return PV;
}).catch((e) => { PVP = null; throw e; }));
const aheadArgs = (q) => { const p = q?.pools; const units = parseUnits(S.amt, 8); return !ownPool(S.get) && q?.kind === 'private' && !S.inP && isEth(S.pay) && S.get !== 'teth' && p?.length === 1 && units && IDS[p[0].b] ? { wei: units * E10, toAsset: IDS[p[0].b], feeBps: p[0].feeBps } : null; };
const KEEP_SWAP = ['0.01', '0.1'];
const KS = { tier: {}, at: 0 };
const keptPair = () => (!S.inP && isEth(S.pay) && S.get !== 'teth' && PK[S.get] && kindOf(S.pay, S.get) === 'private' && IDS[PK[S.get]] && (PV?.unlocked || H.key?.session?.unlocked) ? IDS[PK[S.get]] : null);
const stagePair = () => (S.inP && S.outP && S.pay === 'teth' && S.get !== 'teth' && PK[S.get] && IDS[PK[S.get]] && kindOf(S.pay, S.get) === 'private' && (PV?.unlocked || H.key?.session?.unlocked) ? IDS[PK[S.get]] : null);
function stagedChips() {
  if (!stagePair() || !PV) return null;
  const have = PV.stagedSizes(paint);
  if (!have) return null;
  if (PV.deviceStaging?.()) {
    const sized = [...new Set(have.map(String))].map(BigInt).sort((a, b) => (a < b ? 1 : -1)).slice(0, 3);
    const chips = sized.map((u) => ({ v: tidy(fmtUnits(u * E10, 18, 8)), rd: true, t: 'Kept ready: one fast proof' }));
    if (PV.isStaging()) chips.push({ v: 'Keeping ready…', act: true, off: true });
    else if ((privBal('teth') ?? 0n) > 0n) chips.push({ v: 'Keep ready', act: true });
    return chips;
  }
  const units = KEEP_SWAP.map((v) => parseUnits(v, 8)), miss = units.filter((u) => !have.includes(u));
  const chips = KEEP_SWAP.map((v, i) => ({ v, rd: have.includes(units[i]), t: 'Kept ready: one fast proof' }));
  if (PV.isStaging()) chips.push({ v: 'Keeping ready…', act: true, off: true });
  else if (keepable(miss)) chips.push({ v: 'Keep ready', act: true });
  return chips;
}
function keepable(miss) {
  const id = IDS[PK.teth];
  if (!miss.length || !PV?.held || !id) return false;
  const top = PV.of(id).notes.reduce((m, n) => (BigInt(n.value) > m ? BigInt(n.value) : m), 0n);
  return miss.some((u) => { const need = PV.stageNeed?.(u, paint); return need === undefined ? top > u : need !== null && top > need; });
}
async function stageGo() {
  let pv = null;
  try {
    pv = await pvLoad();
    if (pv.deviceStaging?.()) {
      const p = pv.stageWhole({ say: (n) => { say(`Keeping ${n} tETH note${n === 1 ? '' : 's'} ready to swap, proved on this computer: about 15 minutes…`, '', true); paint(); }, onStaged: () => pv.read(true).then(paint, paint) });
      paint();
      const n = await p; S.note = ''; say(n ? 'Kept ready. Pick a size to swap it in one fast proof.' : 'Nothing to keep ready: no free tETH note.', n ? '' : 'err', true);
      return;
    }
    const p = pv.stageSizes({ sizes: KEEP_SWAP.map((v) => parseUnits(v, 8)), say: (u) => { say(`Keeping ${esc(tidy(amtFmt(u * E10, 18)))} tETH ready to swap…`, '', true); paint(); }, onStaged: () => pv.read(true).then(paint, paint) });
    paint();
    const n = await p; S.note = '';
    const left = KEEP_SWAP.map((v) => parseUnits(v, 8)).filter((u) => !(pv.stagedSizes?.() || []).includes(u));
    if (n || !left.length) say('Kept ready. Pick a size to swap it in one fast proof.', '', true);
    else say('Nothing to keep ready: no single tETH note holds a size and its fee. Each size is cut from one note, and notes are not joined.', 'err', true);
  } catch (e) {
    // the recipe stays in STAGES_KEY (confidential-stage.js); its exit line only when the escrow holds the ETH (a settle that failed or timed out left it empty)
    const held = e?.stuck?.recipe && e.stuck.escrow ? await escrowWei(e.stuck.escrow) : null;
    if (held != null && held > 0n) { await chainTime(); say(exitLine({ ...stageExit(e.stuck), why: String(e?.message || e).slice(0, 160) }), 'err', true); }
    else say(esc(wordsOf(e)), 'err', true);
  }
  finally { pv?.read(true).then(paint, paint); }
}
function keptChips() {
  const to = keptPair(), f = to ? KS.tier[to] : null;
  if (!to) return stagedChips();
  if (f === undefined) { KS.tier[to] = null; pvLoad().then((pv) => pv.tierOf(to)).then((x) => { KS.tier[to] = x; paint(); }, () => {}); }
  if (Date.now() - KS.at > 60e3 && f) { KS.at = Date.now(); pvLoad().then((pv) => pv.keep({ sizes: KEEP_SWAP.map((v) => String(parseUnits(v, 8) * E10)), toAsset: to, feeBps: f, onReady: paint })).catch(() => {}); }
  return f ? KEEP_SWAP.map((v) => ({ v, rd: PV?.aheadOf?.({ wei: parseUnits(v, 8) * E10, toAsset: to, feeBps: f }) === 'ready' })) : null;
}
const routeAheadArgs = (q) => {
  if (q?.kind !== 'private' || !S.inP || !S.outP || isEth(S.pay) || !q.pools?.length) return null;
  if (ownPool(S.pay) || ownPool(S.get)) return null;
  const r = picked(q), units = parseUnits(S.amt, 8), k0 = PK[S.pay];
  if (S.pay === 'teth' && q.pools.length === 1 && units && PV?.stagedSizes?.()?.includes(units)) return null;
  return r && units && IDS[k0] ? { wallet: false, asset: IDS[k0], units, ticker: POOL_TK[k0], fee: q.fee ?? 0n, path: q.pools.map((p) => ({ assetNext: IDS[p.b], feeBps: p.feeBps })), minOut: poolFloor(r.out / E10, S.slip, poolNet(q)) } : null;
};
let ahT = 0;
function aheadSoon() {
  clearTimeout(ahT);
  const q = S.q, a = aheadArgs(q), ra = !a && routeAheadArgs(q);
  if (!(a || ra) || !(PV?.unlocked || H.key?.session?.unlocked)) return;
  ahT = setTimeout(() => {
    if (S.q !== q) return;
    pvLoad().then((pv) => { const p = a ? pv.ahead(a) : pv.routeAhead(ra); paintQuote(); return p; }).then(() => { if (S.q === q) paintQuote(); }, () => {});
  }, 1500);
}
const privBal = (k) => { const id = IDS[PK[k]]; return PV?.held && id ? PV.of(id).value * scOf(k) : null; };
const stagedFits = (k, wei) => k === 'teth' && wei > 0n && wei % E10 === 0n && !!PV?.stagedSizes?.()?.includes(wei / E10);
function privUp() {
  if (!H.key?.session?.unlocked || !(S.inP || S.outP)) return;
  pvLoad().then(async (pv) => { idsOf(await getUx()); await pv.read(); }).then(paint, paint);
}
let privGen = 0;
function privAgain() {
  if (!PV || !H.key?.session?.unlocked) return;
  const was = privBal('teth'), mine = ++privGen;
  const go = (n) => PV.read(true).then(() => { if (mine !== privGen) return; paint(); if (was != null && privBal('teth') === was && n < 4) setTimeout(() => go(n + 1), n * 8e3); }, () => {});
  go(1);
}
async function openPrivate() {
  const pv = await pvLoad();
  try { await pv.open(); } catch (e) { if (!e?.unlockCancelled) say(esc(wordsOf(e)), 'err'); return; }
  idsOf(await getUx());
  paint();
}
const EXITS_KEY = 'tacit-swap-exits-v1';
// A swap's exits: an entry leaves only when its escrow is read empty (checkExits) or its exit lands (exitAct), never to make room, as it may
// be the only copy of the recipe activateExit or reclaimExit needs.
const readExits = () => { try { return (JSON.parse(localStorage.getItem(EXITS_KEY) || '[]') || []).filter((x) => x?.recipe && /^0x[0-9a-f]{40}$/.test(x.escrow || '')); } catch { return []; } };
const keepExits = (xs) => { try { localStorage.setItem(EXITS_KEY, JSON.stringify(xs)); } catch { } };
let exitsT = 0;      // (looked at again a while after one is made, once nothing is under way: its row does not wait for the next visit)
const exitsSoon = (ms) => { clearTimeout(exitsT); exitsT = setTimeout(() => (S.busy ? exitsSoon(30e3) : checkExits().catch(() => {})), ms); exitsT.unref?.(); };
const saveExit = (x) => { keepExits([x, ...readExits().filter((y) => y.escrow !== x.escrow)]); exitsSoon(130e3); };
// A swap's payout stores its recipe here before its job is posted (swap/private.js exitNote), and drops it once it has paid. `keepExit` answers whether it is really stored.
const keepExit = (what, sym) => (x) => { saveExit({ ...x, what, sym, at: now() }); return readExits().some((y) => y.escrow === x.escrow); };
const dropExit = (escrow) => keepExits(readExits().filter((y) => y.escrow !== escrow));
// A Keep ready stage's recipe, kept by confidential-stage.js (its STAGES_KEY) from before it was sent until its activation was seen. Stages are
// listed from there, never copied into the exits; a record is let go only once its escrow is read empty a day after it was made.
const STAGES_KEY = 'tacit-stage-recipes-v1', STAGE_WAIT = 900, STAGE_DROP = 86400;
const readStages = () => { try { return (JSON.parse(localStorage.getItem(STAGES_KEY) || '[]') || []).filter((x) => x?.recipe && /^0x[0-9a-f]{40}$/.test(x.escrow || '')); } catch { return []; } };
const keepStages = (xs) => { try { localStorage.setItem(STAGES_KEY, JSON.stringify(xs)); } catch { } };
const stageWei = (recipe) => { try { return (recipe.calls || []).reduce((a, c) => a + BigInt(c.value || 0), 0n); } catch { return 0n; } };
const stageExit = (x) => ({ recipe: x.recipe, escrow: x.escrow, jobId: x.jobId || null, kind: 'stage', what: `About ${tidy(amtFmt(stageWei(x.recipe), 18))} ETH`, sym: 'tETH', at: x.at || now() });
const exitEntry = (escrow) => readExits().find((y) => y.escrow === escrow) || (() => { const st = readStages().find((y) => y.escrow === escrow); return st ? stageExit(st) : null; })();
const escrowWei = (a) => rpc('eth_getBalance', [a, 'latest']).then(BigInt, () => null);
const PAYOUTS_KEY = 'tacit-swap-payouts-v1', PAYOUT_KEEP = 7 * 86400, PAYOUT_TRIES = 3;
const okNum = (v) => v == null || /^\d+$/.test(String(v));
const payoutOf = (x) => {
  if (!x || typeof x.id !== 'string' || !/^0x[0-9a-f]{40}$/.test(x.to || '') || typeof x.get !== 'string' || !Number.isFinite(x.at) || now() - x.at >= PAYOUT_KEEP) return null;
  if (![x.value, x.min, x.minFee, x.outMin, x.outWei].every(okNum) || (x.slip != null && !Number.isInteger(x.slip))) return null;
  const pub = typeof x.pub === 'string' && /^(0x)?[0-9a-f]{64,66}$/i.test(x.pub) ? lc(x.pub).replace(/^0x/, '') : null;
  const leaf = typeof x.leaf === 'string' && /^0x[0-9a-f]+$/i.test(x.leaf) ? x.leaf : null;
  return { ...x, pub, leaf, tries: Number.isInteger(x.tries) && x.tries > 0 ? Math.min(x.tries, 9) : 0, run: Number.isFinite(x.run) && x.run > 0 ? x.run : 0, why: typeof x.why === 'string' ? x.why.slice(0, 160) : '' };
};
const readPayouts = () => { try { return (JSON.parse(localStorage.getItem(PAYOUTS_KEY) || '[]') || []).map(payoutOf).filter(Boolean).slice(0, 4); } catch { return []; } };
const keepPayouts = (xs) => { try { localStorage.setItem(PAYOUTS_KEY, JSON.stringify(xs.slice(0, 4))); } catch { } };
const savePayout = (x) => keepPayouts([x, ...readPayouts().filter((y) => y.id !== x.id)]);
const putPayout = (id, patch) => keepPayouts(readPayouts().map((y) => (y.id === id ? { ...y, ...patch } : y)));
const dropPayout = (id) => keepPayouts(readPayouts().filter((y) => y.id !== id));
const payoutAmt = (x) => (x.value ? tidy(plain(BigInt(x.value), 8)) : '');
// A payment made: what was noted for it goes, by its own coin (`leaf`) or, paid by hand with tETH (`units`), as the one of that amount. What another swap left for the same address is its own
// payment and stays. Only the same payment asked for twice (`was`: what it was paid with) is not made a second time by itself: it is put to the person (`hold`).
function paidPayout({ to, get, leaf = null, units = null, was }) {
  const mine = (y) => y.to === lc(to) && y.get === get;
  if (leaf) dropPayout(leaf);
  const hand = units != null && readPayouts().find((y) => mine(y) && payoutAmt(y) === payoutAmt({ value: String(units) }));
  if (hand) dropPayout(hand.id);
  for (const y of readPayouts()) if (mine(y) && y.was === was) putPayout(y.id, { hold: true });
}
const payoutAuto = (x) => !x.hold && !!x.pub && !!x.leaf && x.tries < PAYOUT_TRIES && (x.get === lc(R.ZERO) || (x.outMin != null && x.outWei != null && Number.isInteger(x.slip)));
const payoutHeld = (x) => !!x.hold && x.seen === false && !!x.pub && !!x.leaf;   // (looked for until its coin shows, then asked about)
function payoutLine(x) {
  const what = x.value ? `${esc(payoutAmt(x))} tETH from your swap` : 'The tETH from your swap';
  return `${what} is in your private balance, not lost, but it was not sent to ${esc(shortAddr(x.to))} yet`
    + `${payoutAuto(x) ? '. It goes on by itself once your key is open on this page. ' : x.why ? ` (${esc(x.why)}). ` : '. '}`
    + `<button type="button" class="link" data-payout-run="${esc(x.id)}">Set it up to send</button> · <button type="button" class="link" data-payout-drop="${esc(x.id)}">Dismiss</button>`;
}
function payoutRun(id) {
  const x = readPayouts().find((y) => y.id === id);
  if (!x || S.busy) return;
  clearTo(); setAt('pay', 'defi'); setAt('get', 'wallet');
  S.pay = 'teth'; S.get = x.get; S.amt = payoutAmt(x); S.q = null; S.pick = null; S.ack = false; S.note = '';
  if (!kindOf(S.pay, S.get)) fit('pay');
  S.toOpen = true; $('#to-in').value = x.to; $('#to-in').dispatchEvent(new Event('input', { bubbles: true }));
  changed(); paint(); privUp(); requote(true);
  say(`Ready to send it to ${esc(shortAddr(x.to))}. Check it, then press Swap privately.`, '', true);
}
const PAYOUT_WAIT = [45e3, 120e3, 300e3], PAYOUT_POLL = 15e3, PAYOUT_FLIGHT = 20 * 60;
let payoutT = 0, payoutBusy = false;
const payoutSoon = (ms) => { clearTimeout(payoutT); payoutT = setTimeout(() => payoutTick().catch(() => payoutSoon(PAYOUT_POLL)), ms); };
const PAYOUT_SAY = { exit: () => 'Finishing your swap: the relay is sending it out of the pool, about a minute…', exitswap: () => 'Finishing your swap: the relay is sending it out of the pool to be swapped, about a minute…',
  activate: (h) => `Finishing your swap: out of the pool ${h ? txLink(h) : ''}. The relay is running the swap…` };
async function payoutTick() {
  payoutT = 0;
  if (!ROOT?.isConnected) return;
  const open = readPayouts().filter((x) => payoutAuto(x) || payoutHeld(x));
  if (!open.length) return;
  const pub = H.key?.session?.unlocked ? lc(H.key.session.key?.pubHex || '').replace(/^0x/, '') : '';
  const x = pub && open.find((y) => y.pub === pub && now() - y.run >= PAYOUT_FLIGHT);
  if (!x || S.busy || payoutBusy) return payoutSoon(PAYOUT_POLL);
  const eth = isEth(x.get), get = tokenOf(x.get);
  if (!get) return payoutSoon(PAYOUT_POLL);
  payoutBusy = true;
  let again = PAYOUT_POLL, mine = false;
  try {
    const pv = await pvLoad(), t = await getUx(), m = pv.mod;
    idsOf(t);
    if (!(await pv.read(true))) return;
    const leaf = x.leaf, st = pv.noteStand(IDS.eth, leaf);
    // a coin not seen yet may simply not be in the pool yet (or its swap never ran): it is waited for, and only one seen before reads as spent when it is gone
    if (st === 'gone') { if (x.seen === false) again = PAYOUT_WAIT[2]; else dropPayout(x.id); return; }
    if (x.seen === false) putPayout(x.id, { seen: true });
    if (st === 'busy') { again = 60e3; return; }
    const value = String(pv.noteAt(IDS.eth, leaf)?.value ?? x.value);
    if (x.hold) { putPayout(x.id, { value }); const left = readPayouts().find((y) => y.id === x.id); if (left && !S.busy) say(payoutLine(left), 'err', true); return; }
    if (!eth) await chainTime();
    const minFee = x.minFee != null ? BigInt(x.minFee) : await opFee(t, 'cETH', 'unwrap'), units = BigInt(value), whoTo = x.name || shortAddr(x.to);
    const plan = { asset: IDS.eth, units, ticker: 'cETH', fee: 0n, eth: IDS.eth, path: [], minOut: units, label: `Swap ${tidy(plain(units, 8))} tETH for ${get.sym} to ${whoTo}`,
      exitLabel: (wei) => (eth ? `Send ${tidy(amtFmt(wei, 18))} ETH to ${whoTo}` : `Swap ${tidy(amtFmt(wei, 18))} ETH for ${get.sym} to ${whoTo}`),
      out: { token: eth ? null : x.get, to: x.to, minFee, min: eth ? 0n : BigInt(x.outMin), wei: eth ? 0n : BigInt(x.outWei), keep: keepExit(`About ${tidy(plain(units, 8))} ETH`, get.sym), drop: dropExit,
        quote: (wei) => buyQuote({ to: x.to, tokenOut: x.get, amount: wei, slippageBps: x.slip, deadline: chainDeadline(1800) }) } };
    if (S.busy || !readPayouts().some((y) => y.id === x.id)) return;      // finished by hand, or a press began, while this read
    putPayout(x.id, { value, tries: x.tries + 1, run: now() });
    S.busy = true; mine = true; paintQuote();
    say(`Finishing your swap: sending ${esc(tidy(plain(units, 8)))} tETH on to ${esc(shortAddr(x.to))}…`);
    let res;
    try { res = await pv.swapOut(plan, { say: (k, h) => say(PAYOUT_SAY[k]?.(h) || '') }); }
    catch (e) {
      if (e?.stuck) saveExit({ ...e.stuck, what: `About ${tidy(plain(units, 8))} ETH`, sym: get.sym, at: now() });
      if (e?.stuck && !e.pending) { dropPayout(x.id); say(exitLine(readExits()[0]), 'err', true); return; }
      const flying = !!e?.pending || pv.noteStand(IDS.eth, leaf) === 'busy', why = String(m ? m.relayWords(e?.cause || e) : e?.message || e).slice(0, 160);
      putPayout(x.id, { run: flying ? now() : 0, why });
      again = PAYOUT_WAIT[Math.min(x.tries + 1, PAYOUT_WAIT.length - 1)];
      if (e?.pending) say(esc(e.message), 'err', true);
      else if (x.tries + 1 >= PAYOUT_TRIES) { const left = readPayouts().find((y) => y.id === x.id); if (left) say(payoutLine(left), 'err', true); }
      return;
    }
    const got = `${tidy(amtFmt(res.out, get.dec))} ${get.sym}`;
    if (res.txHash) remember(res.txHash, `Swapped ${tidy(plain(units, 8))} tETH for ${got} to ${whoTo}`);
    dropPayout(x.id);
    if (S.pay === 'teth' && S.amt === payoutAmt({ value: String(units) }) && lc(S.to || '') === x.to) { S.amt = ''; S.q = null; S.to = null; S.toBad = ''; $('#to-in').value = ''; }
    say(`<span class="ok">Done.</span> Your swap’s payout went on by itself: about ${esc(got)} to ${whoH(x.to)}.${res.txHash ? ` <a href="https://etherscan.io/tx/${esc(res.txHash)}" target="_blank" rel="noopener noreferrer">What the chain sees ↗</a>` : ''}`, 'ok', true);
    PV?.read(true).then(paint, () => {});
  } finally {
    payoutBusy = false;
    if (mine) { S.busy = false; changed(); paint(); }
    payoutSoon(again);
  }
}
function exitLine(x) {
  const late = chainNow() > Number(x.recipe.deadline), when = new Date(Number(x.recipe.deadline) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const to = shortAddr(x.recipe.finalRecipient);
  if (x.kind === 'stage') {
    const day = new Date(Number(x.recipe.deadline) * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });
    return `${esc(x.what || 'Your ETH')} kept ready is out of the pool, at its escrow ${addrLink(x.escrow)}, but has not gone back in as your ready tETH${x.why ? ` (${esc(String(x.why).slice(0, 120))})` : ''}. `
      + (late ? `<button type="button" class="link" data-exit-back="${esc(x.escrow)}">Send it to ${esc(to)}, your key’s rescue address, as ETH</button>.`
        : `<button type="button" class="link" data-exit-run="${esc(x.escrow)}">Put it back in from your wallet</button> (anyone may: the wallet that does is seen doing it), or after ${esc(day)} send it to ${esc(to)}, your key’s rescue address, as ETH.`);
  }
  return `${esc(x.what || 'Your ETH')} is out of the pool, at its escrow ${addrLink(x.escrow)}, but the swap to ${esc(x.sym || 'the token')} has not run${x.why ? ` (${esc(String(x.why).slice(0, 120))})` : ''}. `
    + (late ? `<button type="button" class="link" data-exit-back="${esc(x.escrow)}">Send it to ${esc(to)} as ETH</button>.`
      : `<button type="button" class="link" data-exit-run="${esc(x.escrow)}">Run the swap from your wallet</button> (anyone may: the wallet that does is seen doing it), or after ${esc(when)} send it to ${esc(to)} as ETH.`);
}
// What is out of the pool and not where it was going, a row for each under the card: a line on the card is gone with the next key typed, and these buttons are the only ones that finish it.
let DUE = [];
const exitRows = () => DUE.filter((x) => exitEntry(x.escrow)).map((x) => `<section class="plan" aria-label="${esc(x.what || 'Your ETH')} to finish"><header><svg class="tk sm" aria-hidden="true"><use href="#tk-peth"/></svg><b>${esc(x.what || 'Your ETH')}</b><small>${x.kind === 'stage' ? 'kept ready' : `to ${esc(x.sym || 'the token')}`}</small><em class="chip err">Needs a look</em></header><p class="note">${exitLine(x)}</p></section>`).join('');
const addrLink = (a) => `<a href="https://etherscan.io/address/${esc(a)}" target="_blank" rel="noopener noreferrer">${addrFlat(a, 4, 6)}↗</a>`;
async function exitAct(escrow, back) {
  const x = exitEntry(escrow);
  if (!x || S.busy) return;
  if (!W.account) { await H.connect(); return; }
  S.busy = true; paintQuote();
  try {
    await chainTime();
    if (back !== (chainNow() > Number(x.recipe.deadline))) { say(exitLine(x), 'err', true); return; }
    const calls = await (await pvLoad()).exitCalls(x.recipe), data = back ? calls.reclaim : calls.activate;
    say('Checking it first…');
    const sim = await dryRun({ to: calls.router, data, value: 0n }, W.account);
    if (!sim.ok) throw new Error(unread(sim.error) ? 'It could not be checked just now. Nothing was sent; try again in a moment.' : `${back ? 'It cannot be sent on' : x.kind === 'stage' ? 'It cannot go back in' : 'The swap cannot run'} right now: the escrow refuses it. Nothing was sent; try again in a moment${back ? '' : ', or send it on as ETH once the deadline has passed'}.`);
    say('Confirm it in your wallet…');
    const h = await wallet.sendTx({ to: calls.router, data, from: W.account, label: back ? 'Send it as ETH' : 'Run the swap' });
    say(`Sent ${txLink(h)}. Waiting for it to land…`);
    if ((await wallet.receipt(h)).status !== '0x1') throw new Error('It did not go through. Nothing was lost but its network fee.');
    keepExits(readExits().filter((y) => y.escrow !== escrow));
    keepStages(readStages().filter((y) => y.escrow !== escrow));
    if (x.kind === 'stage') {
      remember(h, back ? `Sent ${x.what || 'the ETH'} to ${shortAddr(x.recipe.finalRecipient)} as ETH` : `Put ${x.what || 'the ETH'} back in as ready tETH`);
      say(`<span class="ok">Done.</span> ${back ? `The ETH went to ${shortAddrH(x.recipe.finalRecipient)}.` : 'It is back in the pool as your ready tETH.'} ${txLink(h)}`, 'ok', true);
      PV?.read(true).then(paint, () => {});
      return;
    }
    remember(h, back ? `Sent ${x.what || 'the ETH'} to ${shortAddr(x.recipe.finalRecipient)} as ETH` : `Swapped ${x.what || 'the ETH'} for ${x.sym || 'the token'} to ${shortAddr(x.recipe.finalRecipient)}`);
    say(`<span class="ok">Done.</span> ${back ? 'The ETH went' : 'The swap ran and paid'} to ${shortAddrH(x.recipe.finalRecipient)}. ${txLink(h)}`, 'ok', true);
  } catch (e) { say(esc(e instanceof UserStopped || e?.userStopped ? 'Nothing was sent.' : wordsOf(e)), 'err', true); }
  finally { S.busy = false; paint(); paintSteps(); }
}
async function checkExits() {
  // a stage whose escrow still holds its ETH a while after it was made is shown with the exits; one whose escrow is read empty a day after it
  // was made was never paid or has been put back in, and is let go (a record whose balance could not be read is kept)
  const stages = readStages(), keep = [], full = new Set();
  for (const x of stages) {
    const bal = await escrowWei(x.escrow), age = now() - (x.at || 0);
    if (bal === 0n && age >= STAGE_DROP && await surelyNone('eth_getBalance', [x.escrow, 'latest'])) continue;
    keep.push(x);
    if (bal != null && bal > 0n && age >= STAGE_WAIT) full.add(x.escrow);
  }
  if (keep.length !== stages.length) keepStages(readStages().filter((y) => keep.some((x) => x.escrow === y.escrow) || !stages.some((x) => x.escrow === y.escrow)));
  const xs = readExits(), left = [];
  for (const x of xs) {
    const bal = await escrowWei(x.escrow);
    if (bal == null || bal > 0n || now() - (x.at || 0) < STAGE_DROP || !(await surelyNone('eth_getBalance', [x.escrow, 'latest']))) left.push(x);   // (empty may only mean its settle has not landed yet)
    if (bal != null && bal > 0n && now() - (x.at || 0) >= 120) full.add(x.escrow);
  }
  keepExits(readExits().filter((y) => left.some((x) => x.escrow === y.escrow) || !xs.some((x) => x.escrow === y.escrow)));
  DUE = [...left, ...keep.map(stageExit)].filter((x) => full.has(x.escrow));
  if (DUE.length) await chainTime();
  if (xs.length || stages.length) paintSteps();
}
function payoutSay() {
  const p = readPayouts().find((x) => x.seen !== false);      // (one whose coin has not shown is not yet known to be waiting)
  if (p && !S.busy && !S.note) say(payoutLine(p), 'err', true);
}
const HERE_SAY = {
  split: 'This computer is cutting a note to the amount first, a few minutes…', combine: 'This computer is combining your notes into one of the amount first, a few minutes…',
  route: 'This computer is proving your private swap, a few minutes. Nothing has left your wallet yet…', own: 'This computer is proving your swap, a few minutes. Nothing has left your wallet yet…',
  again: 'The pool traded while this computer proved it, so it is proved again at the new price…',
};
async function privateGo(r, kind = 'private', here = false) {
  if (kind === 'pin') return pinGo(r);
  let q = S.q;
  const fromWallet = isEth(S.pay), units = parseUnits(S.amt, fromWallet ? 8 : pdOf(S.pay));
  if (!q || !units) return;
  if (fromWallet && !W.account) { await H.connect({ key: true }); return; }
  const slip = S.slip, toTacit = S.toTacit, outAddr = kind === 'pout' ? outTo() : null;
  if (now() - (q.at || 0) > 60) {
    S.busy = true; paintQuote(); say('Reading the price again…');
    const least = poolFloor(r.out, slip, poolNet(q)), my = ++S.seq;
    await within(quote(my, q.wei), 30e3, 'The price was not read in time.').catch(() => {});
    const nr = my === S.seq && S.q && !S.q.err ? picked(S.q) : null;
    if (!nr || nr.k !== r.k || nr.out < least) { S.busy = false; paintQuote(); say('The price moved. Check it and press once more.', '', true); return; }
    q = S.q; r = nr;
  }
  const pay = tokenOf(S.pay), get = tokenOf(S.get), what = `${tidy(plain(units, 8))} ${pay.sym}`, payKey = S.pay, earned = rowPts(r, q);
  let popped = false;
  const step = (k, h) => (paced(k), say((here && HERE_SAY[k]) || {
    prepare: 'Preparing the deposit…', confirm: 'Confirm the deposit in your wallet…', sent: `Deposit sent ${h ? txLink(h) : ''}. Waiting for it to land…`,
    proving: `Deposited ${h ? txLink(h) : ''}. The relay is making it private, about a minute…`, note: 'Private now. Finding its note…',
    split: 'The relay is cutting a note to the amount first, about a minute…', combine: 'The relay is combining your notes into one of the amount first, about a minute…',
    route: 'The relay is proving your private swap, about a minute…', send: 'The relay is sending it on to them, about a minute…',
    again: 'The pool moved while this was being proved. Pricing your swap again on its new price…',
    ahead: 'Finishing the proof of your swap…', posted: 'The relay is sending your private swap, its proof is made, a few moments…', own: 'Proving your swap with your own prover, about a minute. Nothing has left your wallet yet…', check: 'Checking it first…', swap: `Deposited ${h ? txLink(h) : ''}. The relay is proving your swap, about a minute…`,
    exit: 'The relay is sending it out of the pool, about a minute…', exitswap: 'The relay is sending it out of the pool to be swapped, about a minute…',
    activate: `Out of the pool ${h ? txLink(h) : ''}. The relay is running the swap…`,
  }[k] || ''));
  S.busy = true; S.note = ''; paintQuote();
  try {
    const pv = await pvLoad(), t = await getUx();
    idsOf(t);
    if (kind === 'pout') {
      const k0 = PK[S.pay], to = outAddr, tokenOut = S.get, eth = isEth(S.get);
      if (!to) throw new Error('Name the address it goes to, or connect a wallet. Nothing was sent.');
      const whoTo = who(to);
      const plan = { asset: IDS[k0], units, ticker: POOL_TK[k0], fee: q.fee ?? 0n, eth: IDS.eth,
        path: k0 === 'eth' ? [] : (q.pools || []).map((p) => ({ assetNext: IDS[p.b], feeBps: p.feeBps })),
        minOut: poolFloor(q.tUnits, slip, poolNet(q)), label: `Swap ${what} for ${get.sym} to ${whoTo}`,
        routeLabel: `Swap ${what} for tETH privately`,
        exitLabel: (wei) => (eth ? `Send ${tidy(amtFmt(wei, 18))} ETH to ${whoTo}` : `Swap ${tidy(amtFmt(wei, 18))} ETH for ${get.sym} to ${whoTo}`),
        out: { token: eth ? null : tokenOut, to, minFee: q.xmin, min: r.min, wei: r.wei, keep: keepExit(`About ${tidy(amtFmt(r.wei, 18))} ETH`, get.sym), drop: dropExit,
          quote: (wei) => buyQuote({ to, tokenOut, amount: wei, slippageBps: slip, deadline: chainDeadline(1800) }) } };
      // The payout is noted as soon as the swap names its coin and before it is sent, so a page closed between the two jobs still knows where the money was going.
      const num = (v) => (v == null ? null : String(v));
      const was = `${payKey}:${units}`;
      const rec = (leaf, x) => ({ id: leaf, to: lc(to), get: tokenOut, sym: get.sym, name: whoTo, leaf, minFee: num(q.xmin), slip, outMin: eth ? null : num(r.min), outWei: eth ? null : num(r.wei), pub: pv.pub, was, tries: 0, run: 0, at: now(), ...x });
      let noted = null;
      plan.onLeaf = (leaf) => { if (noted && noted !== leaf) dropPayout(noted); noted = leaf; savePayout(rec(leaf, { value: null, seen: false })); };
      let res;
      try { res = await pv.swapOut(plan, { say: step }); }
      catch (e) {
        if (e?.stuck) { e.stuck = { ...e.stuck, what: `About ${tidy(amtFmt(r.wei, 18))} ETH`, sym: get.sym, at: now() }; saveExit(e.stuck); }
        if (e?.left?.leaf) {
          savePayout(rec(e.left.leaf, { value: e.left.value, seen: e.left.seen, min: e.left.min }));
          payoutSoon(PAYOUT_WAIT[0]);
        } else if (noted && e?.pending) {      // the relay still has the swap, whose coin is sent on once it shows, or the payout, whose coin is tried again only if it is still there long after
          if (e.paying) putPayout(noted, { seen: true, run: now() });
          payoutSoon(PAYOUT_WAIT[0]);
        } else if (noted) dropPayout(noted);      // nothing was swapped, or its ETH is at the escrow the exits list holds
        throw e;
      }
      const got = `${tidy(amtFmt(res.out, get.dec))} ${get.sym}`;
      if (res.txHash) remember(res.txHash, `Swapped ${what} for ${got} to ${who(to)}`);
      if (S.pay === payKey) { S.amt = ''; S.q = null; }
      if (S.to === to) { S.to = null; S.toBad = ''; $('#to-in').value = ''; }
      paidPayout({ to, get: tokenOut, leaf: noted, units: k0 === 'eth' ? units : null, was });
      say(`<span class="ok">Done.</span> About ${esc(got)} went to ${whoH(to)}.${res.txHash ? ` <a href="https://etherscan.io/tx/${esc(res.txHash)}" target="_blank" rel="noopener noreferrer">What the chain sees ↗</a>` : ''}`, 'ok', true);
      return;
    }
    const k0 = fromWallet ? 'eth' : PK[S.pay];
    const plan = { wallet: fromWallet, wei: units * E10, units, asset: IDS[k0], ticker: POOL_TK[k0], fee: q.fee ?? 0n,
      path: S.get === 'teth' && fromWallet ? [] : (q.pools || []).map((p) => ({ assetNext: IDS[p.b], feeBps: p.feeBps })),
      minOut: poolFloor(r.out / scOf(S.get), slip, poolNet(q)), label: `Swap ${what} for ${get.sym} privately`, sendTo: toTacit, outTicker: POOL_TK[PK[S.get]] };
    const res = await (here ? pv.swapHere(plan, { wallet, from: W.account, say: step }) : S.self && selfPossible() && pv.canSelf ? pv.swapSelf(plan, { wallet, from: W.account, say: step }) : pv.swap(plan, { wallet, from: W.account, say: step }));
    if (!popped) { popped = true; reward(earned); }
    const got = res.made != null ? `${tidy(plain(res.made, 8))} tETH` : `${tidy(amtFmt(res.out * scOf(S.get), get.dec))} ${get.sym}`;
    if (res.txHash) remember(res.txHash, res.made != null ? `Made ${what} private` : `Swapped ${what} for ${got} privately`);
    if (S.pay === payKey) { S.amt = ''; S.q = null; }
    const where = res.sent ? `was sent to ${esc(res.sent.to || tacitName(toTacit))}. They claim it in their Tacit wallet.` : 'is in your private balance.';
    if (res.sent) { S.toTacit = null; S.toTacitBad = ''; S.toOpen = false; $('#to-in').value = ''; }
    say(`<span class="ok">Done.</span> ${res.made != null ? '' : 'About '}${esc(got)} ${where}${res.txHash ? ` <a href="https://etherscan.io/tx/${esc(res.txHash)}" target="_blank" rel="noopener noreferrer">What the chain sees ↗</a>` : ''}`, 'ok', true);
  } catch (e) {
    const m = PV?.mod;
    if (e?.unlockCancelled) say('');
    else if (e instanceof UserStopped || e?.userStopped || e?.code === 4001) say('Nothing was sent.', '', true);
    else if (e?.noProver) say('No prover runs on this computer yet. <a href="/prove/">Set up this computer</a>, then press again.', 'err', true);
    else if (e?.notNow && kind === 'private' && !here && !toTacit && PV?.canHere) { S.hereR = r; say(`${esc(e.message)}<br><button class="link" type="button" id="pv-here">Prove it on this computer</button>, free: it takes a few minutes, and nothing goes to the relay.`, 'err', true); }
    else if (e?.code === 'short') say(`Not enough private ${esc(pay.sym)}${e.most ? `: at most ${esc(tidy(plain(e.most, 8)))}, after the relay’s fee to cut a note to the amount` : ''}.`, 'err', true);
    // (the form is emptied by one that may still go through, or whose ETH has left the pool: a second press would be a second payment)
    else if (e?.stuck || e?.stayed || e?.pending) { if (S.pay === payKey) { S.amt = ''; S.q = null; } say(e.stuck && !e.pending ? exitLine(e.stuck) : esc(e.message), 'err', true); }
    else if (e?.kept) {
      if (S.pay === payKey) { S.inP = true; S.pay = 'teth'; S.amt = e.left?.value ? tidy(plain(BigInt(e.left.value), 8)) : kind === 'pout' ? '' : fitAmt(S.amt, true); S.q = null; if (!kindOf(S.pay, S.get)) fit('pay'); }
      say(`${esc(e.message)} ${kind === 'pout' ? 'It goes on to the address by itself in a minute while this page stays open and your key is open; or press Swap privately to send it now.' : 'Press Swap privately to swap it from there.'}`, 'err', true);
    }
    else if (e?.deposit && !e.deposit.landed) say(`${esc(m ? m.relayWords(e) : e.message)} Your deposit was sent ${e.deposit.hash ? txLink(e.deposit.hash) : ''} and is not confirmed yet. There is no need to send it again: once it lands, <a href="/teth/">finish it on the tETH page →</a>`, 'err', true);
    else if (e?.deposit) say(`${esc(m ? m.relayWords(e) : e.message)} Your ETH is in the Tacit pool ${e.deposit.hash ? txLink(e.deposit.hash) : ''}, not lost: <a href="/teth/">finish it on the tETH page →</a>`, 'err', true);
    else say(esc(m ? m.relayWords(e) : wordsOf(e)), 'err', true);
  } finally {
    paced(''); S.busy = false; changed(); paint(); H.onDone?.();
    if (S.pay !== payKey || !S.q) requote(true);
    PV?.read(true).then(paint, () => {});
    if (fromWallet) readBalances().then(paintSides, () => {});
  }
}
async function pinGo(r) {
  const q = S.q, from = W.account;
  if (!q?.pin || !q.ethIn) return;
  if (!from) { await H.connect({ key: true }); return; }
  if (now() - (q.at || 0) > 60) { say('The price was read again. Check it and press once more.', '', true); requote(true); return; }
  const pay = tokenOf(S.pay), get = tokenOf(S.get), what = `${tidy(amtFmt(q.wei, pay.dec))} ${pay.sym}`, payKey = S.pay, getKey = S.get, earned = rowPts(r, q), slip = S.slip, toTacit = S.toTacit;
  S.busy = true; S.note = ''; approved = ''; zeroed = ''; paintQuote();
  let h = null, swapped = false, popped = false;
  try {
    const pv = await pvLoad(), t = await getUx();
    idsOf(t);
    await pv.open();
    say('Reading the price again…');
    await pv.relayOpen();
    if (getKey !== 'teth') await pv.priceOk(IDS.eth, q.ethIn / E10, (q.pools || []).map((p) => ({ assetNext: IDS[p.b], feeBps: p.feeBps })), q.fee ?? 0n, poolFloor(r.out / scOf(getKey), slip, poolNet(q)));
    const r1 = await within(A.bestRoute({ ethCall, to: from, refundTo: from, tokenIn: payKey, tokenOut: R.ZERO, amountIn: q.wei, slippageBps: slip, deadline: chainDeadline(1200) }), 20e3, 'zQuoter did not answer in time. Nothing was sent; try again.');
    if (!r1 || r1.min < q.ethIn) { say('The price moved below what was quoted. Nothing was sent; the quote above is the new one.', '', true); requote(true); return; }
    const tx = await aggTx(r1, from);
    say('Checking it first…');
    await runsFirst(tx, from, 'The swap to ETH would fail');
    say(`Confirm the swap of ${esc(what)} to ETH in your wallet…`);
    h = await wallet.sendTx({ to: tx.to, data: tx.data, value: tx.value || 0n, from, label: 'Swap to ETH' });
    say(`Sent ${txLink(h)}. Waiting for it to land…`);
    if ((await wallet.receipt(h)).status !== '0x1') throw Object.assign(new Error(`The swap to ETH failed (${txLink(h)}). Your ${esc(what)} is still in your wallet; nothing was lost but its network fee.`), { html: true });
    swapped = true;
    remember(h, `${what} → ETH, to be made private`);
    const plan = { wallet: true, wei: q.ethIn, units: q.ethIn / E10, asset: IDS.eth, ticker: 'cETH', fee: q.fee ?? 0n,
      path: getKey === 'teth' ? [] : (q.pools || []).map((p) => ({ assetNext: IDS[p.b], feeBps: p.feeBps })),
      minOut: poolFloor(r.out / scOf(getKey), slip, poolNet(q)), label: `Swap ${what} for ${get.sym} privately`, sendTo: toTacit, outTicker: POOL_TK[PK[getKey]] };
    const step = (k, x) => (paced(k), say({ prepare: 'Swapped to ETH. Preparing the deposit…', confirm: 'Confirm the deposit in your wallet…', sent: `Deposit sent ${x ? txLink(x) : ''}. Waiting for it to land…`,
      proving: `Deposited ${x ? txLink(x) : ''}. The relay is making it private, about a minute…`, note: 'Private now. Finding its note…', route: 'The relay is proving your private swap, about a minute…', ahead: 'Finishing the proof of your swap…', posted: 'The relay is sending your private swap, its proof is made, a few moments…', own: 'Proving your swap with your own prover, about a minute. Nothing has left your wallet yet…', check: 'Checking it first…', swap: `Deposited ${x ? txLink(x) : ''}. The relay is proving your swap, about a minute…`, send: 'The relay is sending it on to them, about a minute…', again: 'The pool moved while this was being proved. Pricing your swap again on its new price…' }[k] || ''));
    const res = await pv.swap(plan, { wallet, from, say: step });
    if (!popped) { popped = true; reward(earned); }
    const got = res.made != null ? `${tidy(plain(res.made, 8))} tETH` : `about ${tidy(amtFmt(res.out * scOf(getKey), get.dec))} ${get.sym}`;
    if (res.txHash) remember(res.txHash, `Swapped ${what} for ${got} privately`);
    if (S.pay === payKey) { S.amt = ''; S.q = null; }
    const where = res.sent ? `was sent to ${esc(res.sent.to || tacitName(toTacit))}. They claim it in their Tacit wallet.` : 'is in your private balance.';
    if (res.sent) { S.toTacit = null; S.toTacitBad = ''; S.toOpen = false; $('#to-in').value = ''; }
    say(`<span class="ok">Done.</span> ${esc(got)} ${where}${res.txHash ? ` <a href="https://etherscan.io/tx/${esc(res.txHash)}" target="_blank" rel="noopener noreferrer">What the chain sees ↗</a>` : ''}`, 'ok', true);
  } catch (e) {
    const m = PV?.mod, why = esc(m ? m.relayWords(e) : wordsOf(e));
    const turn = (inP, k, amt) => { S.inP = inP; S.pay = k; S.amt = amt; S.q = null; if (!kindOf(S.pay, S.get)) fit('pay'); };
    if (e?.unlockCancelled && !swapped) say('');
    else if ((e instanceof UserStopped || e?.userStopped) && !swapped) say(unsent(), '', true);
    else if (e?.html && !swapped) say(e.message, 'err', true);
    else if (e?.stayed || e?.pending) { if (S.pay === payKey) { S.amt = ''; S.q = null; } say(esc(e.message), 'err', true); }
    else if (e?.kept) { turn(true, 'teth', tidy(plain(q.ethIn / E10, 8))); say(`${esc(e.message)} Press Swap privately to swap it from there.`, 'err', true); }
    else if (e?.deposit && !e.deposit.landed) { turn(false, lc(R.ZERO), ''); say(`${why} Your deposit was sent ${e.deposit.hash ? txLink(e.deposit.hash) : ''} and is not confirmed yet. There is no need to send it again: once it lands, <a href="/teth/">finish it on the tETH page →</a>`, 'err', true); }
    else if (e?.deposit) { turn(false, lc(R.ZERO), ''); say(`${why} Your ETH is in the Tacit pool ${e.deposit.hash ? txLink(e.deposit.hash) : ''}, not lost: <a href="/teth/">finish it on the tETH page →</a>`, 'err', true); }
    else if (swapped) { turn(false, lc(R.ZERO), tidy(plain(q.ethIn, 18))); say(`Your ${esc(what)} is ETH in your wallet now ${txLink(h)}, but it was not made private: ${e instanceof UserStopped || e?.userStopped ? 'the deposit was cancelled' : why}. The card now swaps from that ETH: press again to try.`, 'err', true); }
    else if (h) say(`The swap to ETH was sent ${txLink(h)} but its result could not be read: ${why}. Check your wallet before swapping again.`, 'err', true);
    else say(e?.html ? e.message : why, 'err', true);
  } finally {
    paced(''); S.busy = false; changed(); paint(); H.onDone?.();
    if (!S.q) requote(true);
    PV?.read(true).then(paint, () => {});
    readBalances().then(paintSides, () => {});
  }
}

// ETH, TAC, wstETH, DAI and BOLD (the last through Tide Pool)
const STARFISH_COINS = [R.ZERO, R.TAC, '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', '0x6B175474E89094C44Da98b954EedeAC495271d0F', '0x6440f144b7e50D6a8439336510312d2F54beB01D'].map(lc);
let pkClose = null, pkIO = null, pkOpener = null, pkDrawer = null;
const ATK = /^@(pay|btc|defi|wallet|chain):(.+)$/;
let PKKIND = null;
function openPicker(side, again = false, trigger = null, animate = false) {
  const keptDrawer = again ? pkDrawer : null;
  pkClose?.({ keep: true, keepDrawer: !!keptDrawer });
  if (!again) { PKKIND = null; pkOpener = trigger; }
  if (!TL.at) loadList().then(() => {
    if ($('#pk').hidden || $('#pk').hasAttribute('data-picker-exiting') || pkSide !== side || !TL.rows.length) return;
    const a = document.activeElement, v = $('#pk-q')?.value || '', k = $('#pk').contains(a) ? (a.id === 'pk-q' ? 'q' : a.dataset?.k || (a.classList.contains('pk-x') ? 'x' : '')) : '';
    openPicker(side, true);
    const qe = $('#pk-q');
    if (v && qe) { qe.value = v; qe.oninput?.(); }
    if (k) setTimeout(() => {
      const control = k === 'q' ? qe : k === 'x' ? $('#pk .pk-x') : $(`#pk [data-k="${k}"]`);
      if (pkDrawer) pkDrawer.focus(control);
      else control?.focus();
    }, 0);
  });
  const pk = $('#pk'), at = atOf(side), cur = side === 'pay' ? S.pay : S.get;
  // The coins Starfish holds lead, then anything else the wallet holds; the rest is under More tokens (z, 12-30). A card held to one flow keeps its own order.
  const wl = held(listed().map((t) => t.addr)), ours = (k) => (FLOW ? tacitPooled(k) : STARFISH_COINS.includes(k));
  const lead = FLOW ? wl.filter(ours) : STARFISH_COINS.filter((k) => wl.includes(k)).sort((a, b) => (S.bal[b] > 0n) - (S.bal[a] > 0n));
  const top = [...lead, ...wl.filter((k) => !ours(k) && S.bal[k] > 0n)], rest = wl.filter((k) => !top.includes(k));
  const ONLY = H.moves?.only?.(FLOW, side) ?? null;
  const groups = [['Wallet', top, 'wallet', 'wallet'], ['Private', [...POOL_COINS.map((k) => `@defi:${k}`), ...ownHeld().map((k) => `@defi:${k}`), ...(moving() ? placeCoins(side, 'pay').map((k) => `@pay:${k}`) : []), ...placeCoins(side, 'chain').map((k) => `@chain:${k}`)], 'private', 'defi'],
    ...(moving() ? [['Bitcoin', placeCoins(side, 'btc').map((k) => `@btc:${k}`), 'bitcoin', 'btc']] : []),
    ['More tokens', rest, 'wallet', 'more']].map((g) => (FLOW ? [g[0], g[1].filter((key) => { const m = ATK.exec(key); return side === 'get' && toPick() ? !m && (isEth(key) || ownForm(key)) : !!flowGet(m ? m[2] : key, m ? m[1] : 'wallet'); }), g[2], g[3]] : g)).map((g) => (ONLY ? [g[0], g[1].filter((key) => { const m = ATK.exec(key); return (!m || m[1] === 'defi') && ONLY.has(m ? m[2] : key); }), g[2], g[3]] : g)).filter(([, ks]) => ks.length);
  // The swap card offers no private balance to pick (V1's pool, the pay pools): swapping privately is the Starfish option under the card. A card that a
  // link already opened on a private balance still lists them, so what is held there is reached as before (the Portfolio's Swap and Buy, the Tide Pool pages).
  if (!FLOW && !v1New() && !isPrivAt(atOf('pay')) && !isPrivAt(atOf('get'))) groups.splice(0, groups.length, ...groups.filter((g) => g[2] !== 'private'));
  const XB0 = (H.moves?.bridges?.(FLOW, side) || []).filter((r) => r && r.k);
  const NAT = ATOM.avail && $('#atomic') && XB0.length ? (side === 'pay' ? 'b2e' : 'e2b') : null;
  const XB = NAT ? [{ k: '@native', sym: 'BTC', name: NAT === 'b2e' ? 'Bitcoin, swapped for private ETH' : 'Bitcoin, swapped from private ETH', icon: '<svg class="tk" aria-hidden="true"><use href="#tk-btc"/></svg>', dir: NAT }, ...XB0] : XB0;
  const XONLY = !!(FLOW && side === 'get' && !toPick() && XB.length);
  if (XONLY) groups.length = 0;
  const kinds = ['wallet', 'private', 'bitcoin'].filter((kd) => groups.some((g) => g[2] === kd) || (kd === 'bitcoin' && XB.length));
  const first = KIND[PKAT || at];
  let kind = again && kinds.includes(PKKIND) ? PKKIND : kinds.includes(first) ? first : kinds[0];
  PKKIND = kind;
  const keys = groups.flatMap(([, ks]) => ks), cs = H.moves?.chains?.() || [], chains = cs.length;
  const SUB = { teth: 'ETH, made private', [lc(R.TAC)]: 'Tacit’s token', [lc(R.CUSD)]: 'a dollar borrowed against cBTC', [lc(R.CBTC)]: 'bitcoin, 1:1 with BTC' };
  const PLACE_TAG = { wallet: 'Public', defi: moving() ? 'DeFi pool' : 'Private', pay: moving() ? 'Pay pool' : 'Private', chain: 'Tacit chain', btc: 'Bitcoin' };
  const row = (key) => {
    const m = ATK.exec(key), a = m ? m[1] : 'wallet', k = m ? m[2] : key, t = shownAt(k, a);
    if (!t) return null;
    const ok = !moving() || (side === 'pay' ? goes('pay', k, a) : toPick() || pairOk(S.pay, atOf('pay'), k, a));
    const twin = moving() && (k === 'teth' || k === lc(R.TAC) || isEth(k));
    const sub = a === 'defi' ? `${esc(SUB[k] || '')}${twin ? `<span class="pk-tw">${SUB[k] ? ' · ' : ''}swap, farm, borrow</span>` : ''}`
      : a === 'pay' ? `${isEth(k) ? 'private ETH' : k === USDC_K || k === USDT_K ? 'a private dollar' : 'private TAC'} · pay anyone on ${isEth(k) && chains > 1 ? chainMarks(cs) : 'Ethereum'}`
      : a === 'chain' ? 'private TAC · on the Tacit chain' : a === 'btc' ? 'at your Bitcoin address' : esc((t.custom ? `${t.addr.slice(0, 8)}…${t.addr.slice(-6)}` : t.name) || '');
    return { ok, at: a, html: `<button type="button" class="pk-r${ok ? '' : ' off'}"${ok ? '' : ' aria-disabled="true"'} data-k="${esc(key)}" data-kind="${KIND[a]}"${KIND[a] === kind ? '' : ' hidden'}${moving() && a !== 'wallet' ? ` title="${esc(PLACE_TIP[a] || '')}"` : ''} aria-current="${a === at && k === cur}">${coin(t, '', a === 'wallet')}<span><b>${esc(t.sym)}<i class="pk-t pk-t-${a}" data-t="${PLACE_TAG[a]}"></i></b><small>${sub}</small></span><em>${rowBal(side, key)}</em></button>` };
  };
  warmPrivate(); H.moves?.warm?.();
  pkSide = side;
  const title = side === 'pay' ? (moving() ? 'From' : 'Pay with') : moving() ? 'To' : 'Get', noted = new Set();
  const list = groups.map(([g, ks, kd, id]) => {
    const rs = ks.map(row).filter(Boolean), hide = kd === kind ? '' : ' hidden', ordered = (xs) => [...xs.filter((r) => r.ok), ...xs.filter((r) => !r.ok)].map((r) => r.html).join('');
    const homes = kd === 'private' && moving() ? [['defi', 'Swap, farm, borrow'], ['pay', 'Pay anyone'], ['chain', 'Tacit chain']].filter(([h]) => rs.some((r) => r.at === h)) : [], split = homes.length > 1;
    const rows = split ? homes.map(([h, label]) => `<p class="pk-sub" data-kind="${kd}"${hide}>${label}</p>${ordered(rs.filter((r) => r.at === h))}`).join('') : ordered(rs);
    const note = kd === 'private' ? (moving() ? (split ? 'Held privately.' : 'Held privately. Swap, farm and borrow, or pay anyone.') : 'Held privately in Tacit’s pool, to swap, farm and borrow with.') : KIND_NOTE[kd];
    return `<p class="pk-g${id === 'more' ? '' : ' kh'}" data-g="${id}" data-kind="${kd}"${hide}>${esc(g)}</p>${noted.has(kd) ? '' : (noted.add(kd), `<p class="pk-d" data-kind="${kd}"${hide}>${esc(note)}</p>`)}${rows}`;
  }).join('') + (XB.length ? (() => {
    const hide = kind === 'bitcoin' ? '' : ' hidden', note = side === 'pay' ? 'At your Bitcoin address. Bridged in, private when it lands.' : 'Bridged out to your Bitcoin address.';
    const stay = XONLY ? (() => { const t = shownAt(S.get, 'wallet'); return t ? `<p class="pk-g kh" data-g="xw" data-kind="bitcoin"${hide}>Wallet</p><button type="button" class="pk-r" data-k="@xw:${esc(S.get)}" data-xw="1" data-kind="bitcoin"${hide} aria-current="true">${coin(t, '')}<span><b>${esc(t.sym)}<i class="pk-t pk-t-wallet" data-t="Public"></i></b><small>to your wallet</small></span><em></em></button>` : ''; })() : '';
    return `${stay}${groups.some((g) => g[2] === 'bitcoin') ? '' : `<p class="pk-g kh" data-g="xb" data-kind="bitcoin"${hide}>Bitcoin</p><p class="pk-d" data-kind="bitcoin"${hide}>${esc(note)}</p>`}${XB.map((r) => `<button type="button" class="pk-r" data-k="@xb:${esc(r.k)}" data-xb="${esc(r.k)}"${r.dir ? ` data-dir="${r.dir}"` : ''} data-kind="bitcoin"${hide}>${r.icon || ''}<span><b>${esc(r.sym)}<i class="pk-t pk-t-btc" data-t="Bitcoin"></i></b><small>${esc(r.name || '')}</small></span><em></em></button>`).join('')}`;
  })() : '');
  const kindBtn = (kd) => `<button type="button" role="radio" data-kind="${kd}" aria-checked="${kd === kind}" tabindex="${kd === kind ? 0 : -1}" title="${esc(KIND_TIP[kd])}">${kd === 'wallet' ? WALLET_MARK : kd === 'bitcoin' ? placeMark('btc') : '<span class="lock" aria-hidden="true"></span>'}${KIND_NAME[kd]}</button>`;
  const contents = `${FLOW !== 'withdraw' && !ONLY && keys.some((k) => !inPool(k) && !/^@/.test(k)) ? '<input class="pk-q" id="pk-q" placeholder="Search tokens, or paste an address" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false" aria-label="Search tokens or paste an address">' : ''}${kinds.length > 1 ? `<div class="pk-kind" id="pk-kind" role="radiogroup" aria-label="Where it is held">${kinds.map(kindBtn).join('')}</div>` : ''}<div class="pk-l" id="pk-l">${list}<p class="pk-n" id="pk-n"></p></div>`;
  if (keptDrawer) {
    const panel = pk.firstElementChild;
    panel.replaceChildren(panel.firstElementChild);
    panel.insertAdjacentHTML('beforeend', contents);
  } else {
    pk.innerHTML = `<div class="pk-s" role="dialog" aria-modal="true" aria-label="${title}"><div class="pk-h"><b>${title}</b><button type="button" class="pk-x" aria-label="Close">×</button></div>${contents}</div>`;
  }
  pk.hidden = false;
  const drawer = pkDrawer = keptDrawer || mountMobilePicker(pk, { animate, onDismiss: () => pkClose?.() });
  if ($('#pk-kind')) arrows($('#pk-kind'), 'data-kind');
  pkIO?.disconnect();
  pkIO = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { const i = e.target; i.src = i.dataset.src; i.removeAttribute('data-src'); pkIO.unobserve(i); } }, { root: $('#pk-l'), rootMargin: '160px 0px' });
  for (const i of pk.querySelectorAll('img[data-src]')) pkIO.observe(i);
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (drawer?.exiting) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.key !== 'Tab') return;
    const f = [...pk.querySelectorAll('button, input')].filter((x) => drawer ? x.tabIndex >= 0 && !x.closest('[hidden]') : !x.hidden), a = document.activeElement;
    if (!f.length) return;
    if (e.shiftKey ? a === f[0] || !pk.contains(a) : a === f[f.length - 1] || !pk.contains(a)) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
  };
  const away = (e) => { if (!pk.contains(e.target)) close({ quiet: true }); };
  const close = ({ keep = false, keepDrawer = false, quiet = false } = {}) => {
    if (!keep) { pkIO?.disconnect(); pkIO = null; PKAT = null; }
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', away, true);
    if (pkClose === close) pkClose = null;
    if (!keepDrawer) { drawer?.release(); pkDrawer = null; }
    if (keep) return;
    pk.hidden = true;
    pk.innerHTML = '';
    const opener = drawer && pkOpener?.isConnected ? pkOpener : $(side === 'pay' ? '#pay-coin' : '#get-coin');
    pkOpener = null;
    if (!quiet) opener.focus({ preventScroll: !!drawer });
  };
  const dismiss = (event) => { if (drawer) drawer.dismiss(event, close); else close(); };
  document.addEventListener('keydown', onKey, true); document.addEventListener('pointerdown', away, true);
  pkClose = close;
  const applyKind = (kd) => {
    kind = PKKIND = kd;
    for (const el of pk.querySelectorAll('#pk-l [data-kind]')) el.hidden = el.dataset.kind !== kd;
    for (const b of pk.querySelectorAll('#pk-kind [data-kind]')) { const on = b.dataset.kind === kd; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
    $('#pk-l').scrollTop = 0;
  };
  pk.querySelector('.pk-x').onclick = dismiss;
  pk.onclick = (e) => {
    if (drawer?.exiting) return;
    if (e.target === pk) return dismiss(e);
    const kb = e.target.closest('#pk-kind [data-kind]');
    if (kb) { applyKind(kb.dataset.kind); return; }
    const b = e.target.closest('[data-k]');
    if (!b || b.getAttribute('aria-disabled') === 'true') return;
    const k = b.dataset.k;
    if (b.dataset.xw) { close(); return; }
    if (b.dataset.xb === '@native') { close(); enterAtomic({ dir: b.dataset.dir === 'e2b' ? 'e2b' : 'b2e', amt: '' }); return; }
    if (b.dataset.xb) { close(); H.moves?.bridge?.(FLOW, side, b.dataset.xb); return; }
    if (b.dataset.add) { const t = JSON.parse(b.dataset.add); S.custom = [t, ...S.custom.filter((x) => x.addr !== t.addr)].slice(0, 20); try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(S.custom)); } catch { } readBalances().then(paintSides); }
    const m = ATK.exec(k);
    pickAt(side, m ? m[1] : 'wallet', m ? m[2] : k); close();
  };
  const qEl = $('#pk-q');
  if (qEl) {
    // the rows as they read on screen (a search orders them by rank), and the one the arrows are on: Enter takes it, or the first
    const hits = () => [...pk.querySelectorAll('.pk-r')].filter((b) => !b.hidden && !b.classList.contains('off') && !b.closest('[hidden]')).sort((a, b) => (Number(a.style.order) || 0) - (Number(b.style.order) || 0));
    const mark = (b) => { pk.querySelector('.pk-r.kb')?.classList.remove('kb'); if (b) { b.classList.add('kb'); b.scrollIntoView({ block: 'nearest' }); } };
    qEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const rows = hits(), i = rows.indexOf(pk.querySelector('.pk-r.kb'));
      if (e.key === 'Enter') (rows[i] || rows[0])?.click();
      else mark(rows[e.key === 'ArrowDown' ? Math.min(i + 1, rows.length - 1) : Math.max(i - 1, 0)]);
    });
    let seq = 0, words = null;
    qEl.oninput = async () => {
      const v = qEl.value.trim(), my = ++seq, l = $('#pk-l');
      const x = v.toLowerCase(), on = !!v && !/^0x/i.test(v);
      words ||= [...l.querySelectorAll('.pk-r')].map((b) => { const t = tokenOf(String(b.dataset.k).replace(ATK, '$2')); return { b, sy: t ? [lc(t.sym), lc(t.psym || '')] : null, nm: lc(t?.name || '') }; });
      for (const { b, sy, nm } of words) {
        const rank = !sy ? 0 : sy.includes(x) ? 1 : sy.some((y) => y && y.startsWith(x)) ? 2 : nm.startsWith(x) ? 3 : `${sy.join(' ')} ${nm}`.includes(x) ? 4 : 0;
        b.hidden = on && !rank; b.style.order = on ? rank : '';
      }
      l.querySelectorAll('.pk-g, .pk-d, .pk-sub').forEach((g) => { g.hidden = on; });
      l.classList.toggle('srch', on);
      mark(null);
      l.scrollTop = 0;   // (the list opens at the coin in place: what matches is read from the top)
      l.classList.toggle('one', new Set([...l.querySelectorAll('.pk-r[data-kind]')].filter((b) => !b.hidden).map((b) => b.dataset.kind)).size < 2);
      const kc = $('#pk-kind'); if (kc) kc.hidden = on;
      if (!on) applyKind(kind);
      l.querySelector('[data-add]')?.remove();
      $('#pk-n').textContent = on ? (words.every(({ b }) => b.hidden) ? `Nothing matches “${v.slice(0, 24)}”. Not every token is listed: paste its contract address (0x…) above to add it.` : 'Not the one? Paste its contract address (0x…) above to add it.') : /^0x/i.test(v) && !/^0x[0-9a-fA-F]{40}$/.test(v) ? 'Paste the whole address: 0x and 40 characters.' : '';
      if (!/^0x[0-9a-fA-F]{40}$/.test(v)) return;
      const k = lc(v);
      if (tokenOf(k)) { l.querySelectorAll('.pk-r').forEach((b) => { b.hidden = b.dataset.k !== k; }); return; }
      l.querySelectorAll('.pk-r:not([data-add])').forEach((b) => { b.hidden = true; });
      $('#pk-n').textContent = 'Reading the token…';
      const still = () => my === seq && qEl.isConnected && !drawer?.exiting, t = await tokenAt(k, still).catch(() => undefined);
      if (!still()) return;
      if (!t) { $('#pk-n').textContent = t === null ? 'No token at that address on Ethereum.' : 'The network gave no answer for that address just now. Paste it again in a moment.'; return; }
      const add = { addr: k, sym: t.sym, name: t.name, dec: t.dec, permit: t.permit, icon: null, custom: true };
      $('#pk-n').insertAdjacentHTML('beforebegin', `<button type="button" class="pk-r" data-k="${esc(k)}" data-add="${esc(JSON.stringify(add))}">${letter(add, '')}<span><b>${esc(t.sym)}</b><small>${esc(t.name)}</small></span><em>Add</em></button>`);
      $('#pk-n').textContent = 'Check the address: anyone can make a token with any name.';
    };
  }
  { const l = $('#pk-l'), c = [...pk.querySelectorAll('.pk-r[aria-current="true"]')].find((b) => !b.hidden); if (c && c.offsetTop - l.offsetTop > l.clientHeight * .6) l.scrollTop = c.offsetTop - l.offsetTop - l.clientHeight / 3; }
  const touch = matchMedia('(pointer: coarse)').matches, seen = (sel) => [...pk.querySelectorAll(sel)].find((b) => !b.hidden);
  setTimeout(() => {
    if (pkClose !== close || drawer?.exiting) return;
    const control = (touch ? null : qEl) || seen('.pk-r[aria-current="true"]') || seen('.pk-r');
    if (drawer) drawer.focus(control);
    else control?.focus();
  }, 0);
}
let pkSide = null;
let PKAT = null;
function rowBal(side, key) {
  const m = ATK.exec(key), a = m ? m[1] : 'wallet', k = m ? m[2] : key, t = shownAt(k, a);
  const bal = side === 'pay' && moving() ? H.moves?.held?.(k, a) ?? (a === 'wallet' ? S.bal[k] : null) : a === 'wallet' ? S.bal[k] : a === 'defi' ? privBal(k) : a === 'chain' ? H.moves?.held?.(k, a) ?? null : null;
  return bal ? esc(amtFmt(bal, t?.dec ?? 18)) : side === 'pay' && moving() && H.moves?.loading?.(k, a) ? '<span class="pk-rd" aria-label="reading">…</span>' : '';
}
function pickerBals() {
  const pk = $('#pk');
  if (!pk || pk.hidden || !pkSide) return;
  for (const b of pk.querySelectorAll('.pk-r[data-k]')) { if (b.dataset.add) continue; const em = b.querySelector('em'), v = rowBal(pkSide, b.dataset.k); if (em && em.innerHTML !== v) em.innerHTML = v; }
}
const POP = ['USDe', 'cbBTC', 'LINK', 'UNI', 'AAVE', 'PEPE', 'ENA', 'LDO', 'ONDO', 'SKY', 'MKR', 'weETH', 'cbETH', 'ARB', 'SHIB', 'CRV', 'PENDLE', 'ENS', 'COMP', 'GHO', 'crvUSD', 'PYUSD', 'EIGEN', 'ETHFI', 'SNX', 'GRT', 'RPL', 'FET', 'IMX', 'POL', 'APE', 'WLD', 'MORPHO', 'SUSHI', 'YFI', 'BAL', 'CVX', '1INCH'];
const famed = (k) => { const t = listedAt(k); if (!t?.uni) return 0; const j = POP.indexOf(t.sym); return j < 0 ? POP.length + 1 : j + 1; };
const held = (ks) => ks.map((k, i) => ({ k, i, v: S.bal[k] ? (usdOf(k, S.bal[k]) ?? 1e-9) : 0, f: famed(k) })).sort((a, b) => b.v - a.v || a.f - b.f || a.i - b.i).map((x) => x.k);
const defaultFor = (k) => (isEth(k) ? lc(R.TAC) : tacitKey(k) ? lc(R.ZERO) : lc(R.TAC));
function keepAmt(change) { const was = S.pay; change(); if (S.pay !== was) S.amt = ''; S.note = ''; }
function choose(side, k) {
  if (S.busy) return;
  const m = moving() && ATK.exec(k);
  if (FLOW) {
    const at = m ? m[1] : 'wallet', real = m ? m[2] : k, was = S.pay;
    if (side === 'get' && toPick()) {
      if (!isEth(real) && !ownForm(real)) return;
      ZAP = isEth(real) ? null : real; flowFit(); clearTo();
      S.note = ''; S.q = null; S.mq = null; S.pick = null; S.hold = false; changed(); paint(); requote(true);
      return;
    }
    if (side !== 'pay' || !flowGet(real, at)) return;
    setAt('pay', at); S.pay = real; flowFit(); clearTo();
    if (!sameCoin(was, real)) S.amt = '';
    if (at === 'defi') { warmPrivate(); privUp(); }
    S.note = ''; S.q = null; S.mq = null; S.pick = null; S.hold = false; changed(); paint(); requote(true);
    return;
  }
  if (m || S.at.pay || S.at.get) {
    const at = m ? m[1] : S.at[side] === 'pay' || S.at[side] === 'btc' || S.at[side] === 'chain' ? (inPool(k) ? 'defi' : 'wallet') : atOf(side), real = m ? m[2] : k, was = side === 'pay' ? S.pay : S.get;
    const back = { at: { ...S.at }, inP: S.inP, outP: S.outP, pay: S.pay, get: S.get, later: LATER.on };
    setAt(side, at); if (side === 'pay') S.pay = real; else S.get = real;
    if (!mend(side)) { Object.assign(S, { at: back.at, inP: back.inP, outP: back.outP, pay: back.pay, get: back.get }); LATER.on = back.later; return; }
    if (side === 'get' && !(HOP.on && atOf('get') === 'wallet')) clearTo();   // (a private swap's address is where it pays, whatever token: never dropped by changing the token)
    if (HOP.on) hopTo();
    if (LATER.on) laterUp();
    if (!sameCoin(back.pay, S.pay)) S.amt = '';
    S.amt = fitAmt(S.amt);
    if (at === 'defi') { warmPrivate(); privUp(); }
    S.note = ''; S.q = null; S.mq = null; S.pick = null; S.hold = false; changed(); paint(); requote(true);
    return;
  }
  keepAmt(() => { if (side === 'pay') { S.pay = k; fit('pay'); } else { S.get = k; fit('get'); } });
  if (HOP.on) hopTo();
  S.q = null; S.pick = null; S.hold = false; changed(); paint(); requote(true);
}


async function readFarms() {
  const [prog, f, spot] = await Promise.all([api('/farm/program?network=mainnet'), readPrecision(({ to, data }) => ethCall(to, data)), readSpot(batch)]);
  const out = [{ k: 'precision', name: 'Precision farm', note: 'public', apr: f?.apr ?? null, icons: ['tac', 'eth'] }];
  for (const p of privateFarms(prog, f?.tacEth || 0, { ethUsd: spot.ethUsd ?? S.px.ethUsd, btcUsd: spot.btcUsd ?? S.px.btcUsd })) out.push({ k: `p${p.pid}`, pid: p.pid, name: p.name, note: 'private', apr: p.apr, icons: p.icons });
  S.farms = out;
}

function params() {
  if (S.atomic) return atomicParams();
  if (ATOM.waitP && ASKED?.p === ATOM.waitP) return new URLSearchParams(ATOM.waitP);
  if (S.note?.asked) { const p = new URLSearchParams(S.note.asked); p.delete('ext'); return p; }   // (a link still being looked up; `ext` is the page's own mark, no part of it)
  const p = new URLSearchParams(), sym = (k) => { const t = tokenOf(k); return t?.custom || (t?.addr && listed().filter((x) => nameIs(x, lc(t.sym))).length > 1) ? t.addr : t?.sym; };
  if (S.btc && !moving()) return p;
  if (S.pay !== lc(R.ZERO)) p.set('from', sym(S.pay));
  if (S.get !== lc(R.TAC) || S.inP || getPriv() || hopActive()) p.set('to', sym(S.get));
  if (S.amt) p.set('amt', S.amt);
  if (S.inP || getPriv()) p.set('private', S.inP && S.outP ? 'both' : S.inP ? 'from' : 'to');
  else if (hopActive()) p.set('private', 'swap');   // ("Swap privately" through Starfish, turned on: the link opens that way; who is paid is never in a link)
  if (S.at.pay) p.set('from-at', S.at.pay);
  if (S.at.get) p.set('to-at', S.at.get);
  if (S.btc && moving() && lane?.view?.() === 'pool') p.set('pool', '1');
  return p;
}
function applyParams(p) {
  const ax = atomicAsk(p);
  if (ax && ATOM.avail && $('#atomic')) { enterAtomic(ax); return; }
  ATOM.waitP = ax && !ATOM.done ? p : null;
  if (ATOM.waitP) { S.note = { h: 'Opening the Bitcoin and ETH swap…', cls: '' }; probeAtomic(); return; }
  const noLane = ax && !ATOM.avail ? { h: 'The Bitcoin and ETH swap is not available just now, so the card opened on its default pair.' + (pairUnderWay() ? PAIR_OPEN : ''), cls: '' } : null;
  // (a name that two listed tokens share opens neither: only an address says which. One of the page's own tokens is never taken for another of its name.)
  const named = (v) => { const x = linkName(v), hits = listed().filter((t) => nameIs(t, x) || t.addr === x), list = hits.filter((t) => !t.custom); return list.length > 1 && !R.TOKENS.some((t) => lc(t.addr) === list[0].addr) ? list : (list.length ? list : hits).slice(0, 1); };
  const find = (v) => { if (!v) return null; if (linkName(v) === 'teth') return 'teth'; const hits = named(v); return hits.length === 1 ? hits[0].addr : null; };
  // `private=swap` opens the card with "Swap privately" on. It asks for no private balance, so the sides are read as for any link.
  const hopAsk = p.get('private') === 'swap', pv = hopAsk ? null : p.get('private'), f = find(p.get('from')), t = find(p.get('to'));
  if (hopAsk) { HOP.on = true; S.toOpen = true; }   // (read twice for one link: a price already being asked for it stands)
  const fa = p.get('from-at'), ta = p.get('to-at');
  const AT = ['pay', 'btc', ...(onChain() ? ['chain'] : [])];
  if (moving() && (AT.includes(fa) || AT.includes(ta))) {
    if (p.get('pool') === '1' && fa === 'btc' && ta === 'btc') POOLASK = true;
    setAt('pay', AT.includes(fa) ? fa : pv === 'from' || pv === 'both' ? 'defi' : 'wallet');
    setAt('get', AT.includes(ta) ? ta : pv === 'to' || pv === 'both' ? 'defi' : 'wallet');
    S.pay = coinAt(f || lc(R.ZERO), atOf('pay')); S.get = coinAt(t || lc(R.TAC), atOf('get'));
    if (!mend('pay')) { setAt('pay', 'wallet'); setAt('get', 'wallet'); S.pay = lc(R.ZERO); S.get = lc(R.TAC); return; }
    const a = p.get('amt');
    if (a && parseUnits(a, tokenOf(S.pay)?.dec ?? 18)) S.amt = fitAmt(a);
    return;
  }
  const sides = linkSides({ pv, fromName: p.get('from'), toName: p.get('to'), fromKey: f }, { notes: new Set(listed().filter((x) => x.psym).map((x) => lc(x.psym))), isEth });
  if (sides?.inP !== undefined) S.inP = sides.inP;
  if (sides?.outP !== undefined) S.outP = sides.outP;
  const side = (k, priv) => (priv ? (isEth(k) ? 'teth' : k) : k === 'teth' ? lc(R.ZERO) : k);
  if (f) S.pay = side(f, S.inP); else if (S.inP) S.pay = 'teth';
  if (t) S.get = side(t, S.outP); else if (S.outP) S.get = S.pay === 'teth' ? lc(R.TAC) : 'teth';
  if (FLOW === 'shield' && S.outP && !S.inP && t && isEth(S.pay) && zapAble(S.get) && !H.moves?.zapTo?.()) ZAP = S.get;
  if (S.outP && t && !inPool(S.get) && !(FLOW === 'shield' && isEth(S.pay) && zapAble(S.get))) {
    const r = outRoute(S.get); if (r) { S.outP = false; if (r === 'later') LATER.on = true; }
    // (a link that asked for a private swap of a coin the V1 pool does not hold: an ordinary swap, with "Swap privately" through Starfish to turn on)
    else if (!v1New() && FLOW !== 'shield' && !S.inP) S.outP = false; }
  // An address-bar link no longer opens a way into the V1 pool: one that pays from the wallet is an ordinary swap. One that pays from a private balance still opens it, so
  // what is held there can be spent; the page's own buttons (no `ext` mark) are unchanged.
  if ((p.get('ext') === '1' || v1Shut()) && !v1New() && !S.inP && S.outP) { S.outP = false; if (S.get === 'teth') S.get = lc(R.ZERO); ZAP = null; LATER.on = false; }
  if (FLOW === 'shield' && f && !t && S.outP && !S.inP && ownForm(S.pay) && flowFit()) { } else if (!kindOf(S.pay, S.get)) fit(t ? 'get' : 'pay');
  const a = p.get('amt');
  if (noLane) { S.note = noLane; return; }
  if (p.get('to') && !t) { S.note = { h: named(p.get('to')).length > 1 ? 'More than one token goes by that name, so the card opened on its default pair. Paste the address of the one you mean in the Get picker.' : 'That token is not in the list, so the card opened on its default pair. Paste its address in the Get picker to add it.', cls: '' }; return; }
  // (a link that asked for a private swap of a pair that has none says so where the switch would be: paintHop)
  if (a && (f ? S.pay === side(f, S.inP) : !p.get('from')) && parseUnits(a, tokenOf(S.pay).dec)) S.amt = fitAmt(a);
}
let ASKED = null;
const knows = (v) => { const x = linkName(v); return x === 'teth' || x === 'btc' || listed().some((t) => nameIs(t, x) || t.addr === x); };   // (BTC is a side of the card, in no list)
// What a link names and this page does not know yet (a name of the long token list, an address) is looked up, both sides of it, and the link is then opened once, whole. Until then the card says that
// it is looking and the address bar keeps the link; that a token is not there is said once that is known.
async function lookUp(p) {
  const asks = [p.get('from'), p.get('to')].filter((v) => v && !knows(v));
  if (!asks.length) return;
  const sides = () => `${S.pay}>${S.get}:${S.inP}${S.outP}`, was = sides(), amt = S.amt, of = S.pay, same = () => ASKED?.p === p && !S.busy && sides() === was;
  S.note = { h: 'Looking up the token in this link…', cls: '', asked: p }; ASKED = { p };   // (no pair yet: nothing else opens the link meanwhile)
  const addrs = [...new Set(asks.map(lc))].filter((v) => /^0x[0-9a-f]{40}$/.test(v));
  // (one that the long list turns out to hold needs no node's word: only an address it does not hold is waited for)
  const read = async (a) => { const t = tokenAt(a, () => same() && !listedAt(a)).catch(() => undefined); await loadList(); return listedAt(a) ? undefined : t; };
  const [got] = await Promise.all([Promise.all(addrs.map(read)), loadList()]);
  if (!same()) return;   // (the person chose another pair meanwhile)
  const found = addrs.flatMap((a, i) => (got[i] && !listedAt(a) ? [{ addr: a, sym: got[i].sym, name: got[i].name, dec: got[i].dec, permit: got[i].permit, icon: null, custom: true }] : []));
  if (found.length) S.custom = [...found, ...S.custom].slice(0, 20);
  load(p, { late: false, typed: S.amt !== amt ? { amt: S.amt, of } : null });
  const left = asks.filter((v) => !knows(v)), none = (v) => got[addrs.indexOf(lc(v))] === null;
  if (left.some((v) => (addrs.includes(lc(v)) ? !none(v) : !TL.at))) S.note = { h: 'The network gave no answer for the token in this link, so the card opened on another pair. Reload the page to try it again.', cls: '', asked: p };
  else if (left.some(none)) S.note = { h: 'There is no token at the address in this link, so the card opened on another pair.', cls: '' };
  else if (left.includes(p.get('from')) && !S.note) S.note = { h: 'The token this link pays with is not in the list, so the card opened on another one. Paste its address in the From picker to add it.', cls: '' };
  changed(); paintQuote();
  if (W.account) readBalances().then(paintSides, () => {});
}
function load(p, { fresh = true, late = true, typed = null } = {}) {
  if (S.busy) return false;
  if (S.atomic && !atomicAsk(p)) setAtomic(false);
  if (fresh) { S.inP = false; S.outP = false; S.at = { pay: null, get: null }; S.mq = null; S.pay = lc(R.ZERO); S.get = lc(R.TAC); S.amt = ''; LATER.on = false; clearTo(); }
  for (const v of [p.get('from'), p.get('to')]) if (v) LINKED.add(linkName(v));
  S.note = ''; applyParams(p);
  if (FLOW && !flowFit()) { S.inP = false; S.outP = false; S.at = { pay: null, get: null }; S.amt = ''; applyParams(new URLSearchParams(FLOW_PAIR[FLOW])); flowFit(); }
  ASKED = { p, pair: `${S.pay}>${S.get}`, set: `${S.pay}>${S.get}:${S.amt}:${S.inP}${S.outP}` };   // (`set`: as the link itself left the card, before what was typed meanwhile)
  if (typed && S.pay === typed.of) S.amt = fitAmt(typed.amt);   // (typed while the link was being looked up, and still in the coin it was typed in)
  S.q = null; S.pick = null; S.hold = false; S.ack = false;
  if (late && !atomicAsk(p)) lookUp(p);
  if ([S.pay, S.get].some((k) => { const t = tokenOf(k); return t && !SPRITE.has(t.icon) && !LOGO[k]; })) loadList();
  if (S.inP || S.outP) { warmPrivate(); farmsSoon(); privUp(); }
  if (hidden()) laterUp();
  paint(); changed();
  if (S.amt || moveOf()) requote(true); else syncMove();
  return true;
}

function setFlowNow(f) {
  FLOW = f; if (f !== 'shield') ZAP = null; ROOT.classList.toggle('flow', !!f); ROOT.dataset.flow = f || '';
  let xto = false; try { xto = f === 'withdraw' && (H.moves?.bridges?.('withdraw', 'get') || []).length > 0; } catch { xto = false; }
  ROOT.classList.toggle('xto', xto);
}
let FLOW_WANT, flowWait = 0;
function setFlow(f) {
  f = f === 'shield' || f === 'withdraw' ? f : null;
  if (S.busy) {
    FLOW_WANT = f === FLOW ? undefined : f;
    if (FLOW_WANT !== undefined && !flowWait) flowWait = setInterval(() => {
      if (S.busy) return;
      clearInterval(flowWait); flowWait = 0;
      const w = FLOW_WANT; FLOW_WANT = undefined;
      if (w !== undefined && w !== FLOW) { if (H.onIdle) H.onIdle(); else setFlow(w); }
    }, 400);
    return;
  }
  FLOW_WANT = undefined;
  if (f === FLOW) return;
  setFlowNow(f);
  S.note = ''; say('');
  if (!f) return;
  if (S.atomic) setAtomic(false);
  if (S.btc) setBtc(false);
  if ((f === 'shield' && atOf('pay') !== 'wallet') || !flowFit()) { load(new URLSearchParams(FLOW_PAIR[f])); return; }
  S.amt = fitAmt(S.amt);
  S.q = null; S.mq = null; changed(); paint(); requote(true);
}
function slipPaint() { $('#slip').innerHTML = [10, 50, 100, 300].map((b) => `<button type="button" data-slip="${b}" aria-pressed="${S.slip === b}">${b / 100}%</button>`).join(''); }
const farmsSoon = () => { if (!S.farms) readFarms().then(() => { if ((S.inP || S.outP) && S.q?.pools) paintQuote(); }, () => {}); };
let lane = null, laneP = null, POOLASK = false;
const pageWallet = () => (!W.account || !W.prov ? null : W.prov.isWalletConnect ? { wc: true, address: W.account } : { uuid: W.uuid, address: W.account });
async function openLane() {
  try {
    laneP ||= import('/swap/bitcoin.js?cb=8985e4c9').then((mod) => (lane = mod.makeBitcoinLane({ host: $('#btc'), notify: (m) => live(m), wallet: pageWallet, onBridged: paintNudge, onView: changed, market: () => ({ perEth: S.px.perEth ?? null, ethUsd: S.px.ethUsd ?? null }), readMarket: () => readPrices(), from: moving() && S.pay === lc(R.TAC) ? 'tac' : 'teth' })));
    await laneP;
    if (POOLASK) { POOLASK = false; lane.view('pool'); }
    if (S.btc) await lane.show();
  } catch (e) { $('#btc').innerHTML = `<p class="q err">Could not load the Bitcoin lane: ${esc(e?.message || e)}</p>`; lane = laneP = null; }
}
function setBtc(on) {
  if (S.btc === on || !$('#btc')) return;
  S.btc = on; changed(); paint();
  if (on) openLane(); else lane?.hide();
}
const ATOM = { avail: false, done: false, probing: null, ask: null, waitP: null, guess: false };
let atomic = null, atomicP = null;
function atomicAsk(p) {
  const f = String(p.get('from') || '').toUpperCase(), t = String(p.get('to') || '').toUpperCase(), a = p.get('amt') || '';
  const dir = f === 'BTC' && t === 'ETH' ? 'b2e' : f === 'ETH' && t === 'BTC' ? 'e2b' : null;
  return dir ? { dir, amt: /^\d{0,12}(?:\.\d{1,8})?$/.test(a) ? a : '', src: dir === 'e2b' && String(p.get('from-at') || '').toLowerCase() === 'wallet' ? 'wallet' : 'private' } : null;
}
function atomicParams() {
  const p = new URLSearchParams(), st = atomic?.state() || ATOM.ask || { dir: 'b2e', amt: '' };
  if (st.dir === 'e2b') { p.set('from', 'ETH'); p.set('to', 'BTC'); p.set('to-at', 'btc'); if (st.src === 'wallet') p.set('from-at', 'wallet'); } else { p.set('from', 'BTC'); p.set('to', 'ETH'); p.set('from-at', 'btc'); }
  if (st.amt) p.set('amt', st.amt);
  return p;
}
function paintAtomic() {
  const mode = $('.mode'), after = $('#btc');
  if (!ATOM.avail || !mode || !after) return;
  if (!$('.mode [data-mode="atomic"]')) mode.insertAdjacentHTML('beforeend', '<button type="button" role="radio" data-mode="atomic" aria-checked="false" aria-label="Bitcoin and Ethereum" title="Bitcoin and Ethereum"><svg class="tk" aria-hidden="true"><use href="#tk-btc"/></svg><svg class="tk" aria-hidden="true"><use href="#tk-teth"/></svg><span class="al">BTC ⇄ ETH</span></button>');
  if (!$('#atomic')) after.insertAdjacentHTML('afterend', '<div id="atomic" hidden></div>');
  ROOT.classList.add('ab');
  paintMode();
}
async function openAtomic() {
  try {
    atomicP ||= Promise.all([import('/swap/atomic.js?cb=6e591abe'), import('/btc/add-eth.js?cb=7b295250'), import('/btc/payout.js?cb=7e57c29a')]).then(([mod, ae, po]) => (atomic = mod.makeAtomicLane({ host: $('#atomic'), notify: (m) => live(m), wallet: pageWallet, provider: () => (W.account && W.prov ? W.prov : null), getUx, onState: () => changed(), dir: ATOM.ask?.dir ,
      shield: ae.makeAddEth({ getUx }), payout: po.makePayout({ getUx }),
      onNext: ({ act }) => { if (act === 'send') location.href = '/btc/?dir=e2b#mybtc'; else if (act === 'withdraw') location.href = '/btc/#myeth'; } })));
    await atomicP;
    if (S.atomic) { if (ATOM.ask) { atomic.set(ATOM.ask); ATOM.ask = null; } await atomic.show(); }
  } catch (e) { $('#atomic').innerHTML = `<p class="q err">Could not load the Bitcoin and Ethereum lane: ${esc(e?.message || e)}</p>`; atomic = atomicP = null; }
}
function setAtomic(on) {
  if (S.atomic === on || !$('#atomic') || (on && !ATOM.avail)) return;
  if (on && S.btc) { if (moving()) { if (S.busy || !load(new URLSearchParams())) return; } else setBtc(false); }
  if (on && S.btc) return;
  S.atomic = on; changed(); paint();
  if (on) openAtomic(); else atomic?.hide();
}
function enterAtomic(ax) {
  ATOM.ask = ax;
  if (S.atomic) { atomic?.set(ax); ATOM.ask = null; changed(); } else setAtomic(true);
}
function unguess() {
  if (!ATOM.guess) return;
  ATOM.guess = false; ATOM.avail = false;
  if (S.atomic) setAtomic(false);
  $('.mode [data-mode="atomic"]')?.remove(); ROOT.classList.remove('ab'); paintMode();
}
// A Bitcoin and ETH swap started here whose money has moved and has not come to its end, by the records the lane keeps in this browser (fast/pair-wire.js). With the lane shut nothing else on this page
// would say so, and its next step may be waiting for a press. Left out: the phases it ends in (fastbridge-bl.js, fastbridge-el.js) and the one of each side in which nothing has been sent yet.
const PAIR_STILL = ['built', 'accepted', 'done', 'refunded', 'counter-took', 'aborted', 'lost'];
const PAIR_OPEN = ' You have a Bitcoin and ETH swap under way: <a href="/btc/#mine">open it</a>.';
function pairUnderWay() {
  const moving = (k) => { try { const r = JSON.parse(localStorage.getItem(k)); return !!r?.phase && !PAIR_STILL.includes(r.phase); } catch { return false; } };
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i) || ''; if (k.startsWith('tacit-fastbridge-pair-v1:mainnet:') && /:(fwd|swaps):/.test(k) && moving(k)) return true; } } catch { /* storage refused: nothing is said */ }
  return false;
}
function probeAtomic() {
  if (ATOM.probing || ATOM.done) return;
  const kept = () => (ATOM.waitP && ASKED?.p === ATOM.waitP && !S.busy && !S.atomic ? ATOM.waitP : null);
  const settle = (yes) => {
    ATOM.done = true;
    if (yes) { ATOM.avail = true; paintAtomic(); }
    else unguess();
    ATOM.guess = false;
    const p = kept(); ATOM.waitP = null;
    if (p) { if (yes && $('#atomic')) enterAtomic(atomicAsk(p)); else load(p, { fresh: true }); }
    else if (!yes && !S.note && !S.amt && !S.busy && !S.atomic && pairUnderWay()) { S.note = { h: PAIR_OPEN.trim(), cls: '' }; paintQuote(); }
    try { H.onAtomic?.(!!yes && !!$('#atomic')); } catch { }
  };
  if (!$('.mode') || (typeof navigator !== 'undefined' && navigator.connection?.saveData)) { settle(false); return; }
  ATOM.probing = import('/swap/atomic-probe.js?cb=7dc40016').then((m) => m.probeAtomic({ direct: globalThis.__TACIT_PAIR_SWAPS__ === 'on' })).catch(() => false).then(settle);
}
function arrows(box, attr) {
  box.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d) return;
    const rs = [...box.querySelectorAll('[role="radio"]:not(:disabled)')], i = rs.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const next = rs[(i + d + rs.length) % rs.length], k = next.getAttribute(attr);
    next.click();
    ([...box.querySelectorAll(`[${attr}]`)].find((x) => x.getAttribute(attr) === k) || next).focus();
  });
}

const side = (s) => `<span class="where" id="${s}-at"></span>`;
const CP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const markup = (o) => `<p class="sr" id="sw-live" role="status" aria-live="polite"></p>
  ${o.lane === false ? '' : `<div class="mode" role="radiogroup" aria-label="Chain">
    <button type="button" role="radio" data-mode="wallet" aria-checked="true"><svg class="tk" aria-hidden="true"><use href="#c-eth"/></svg>Ethereum</button>
    <button type="button" role="radio" data-mode="bitcoin" aria-checked="false" aria-label="On Bitcoin" title="On Bitcoin"><svg class="tk" aria-hidden="true"><use href="#c-btc"/></svg></button>
  </div>
  <div id="btc" hidden></div>`}
  <div class="f" id="f-pay">
    <div class="fh"><span>${o.moves ? 'From' : 'You pay'}</span>${side('pay')}</div>
    <div class="fm"><input class="amt" id="amt" inputmode="decimal" placeholder="0" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false" aria-label="Amount to pay"><button class="coin" id="pay-coin" type="button" aria-haspopup="dialog" aria-label="Pay with ETH"></button></div>
    <div class="ff"><span id="pay-usd" class="num"></span><span id="pay-side"></span></div>
    <p class="unl" id="pay-unl" hidden></p>
  </div>
  <div class="mid"><button class="flip" id="flip" type="button" aria-label="Swap the two sides"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3v17m0 0-4-4m4 4 4-4M16 21V4m0 0-4 4m4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>
  <div class="f" id="f-get">
    <div class="fh"><span>${o.moves ? 'To' : 'You get'}</span>${side('get')}</div>
    <div class="fm"><output class="big ph num" id="out" for="amt">0</output><button class="coin" id="get-coin" type="button" aria-haspopup="dialog" aria-label="Get TAC"></button></div>
    <div class="ff"><span id="get-usd" class="num"></span><span class="ffr"><span id="get-side"></span><button class="where" id="get-where" type="button" aria-expanded="false" aria-controls="to">to your wallet</button></span></div>
    <div class="to" id="to" hidden><input id="to-in" type="text" inputmode="text" spellcheck="false" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" autocapitalize="off" aria-label="Send to another address" placeholder="Send to another address, 0x…"><small id="to-note" role="status"></small></div>
    <p class="unl" id="get-unl" hidden></p>
  </div>
  ${o.moves ? '<div class="rows" id="homes" role="radiogroup" aria-label="Private in" hidden></div><label class="hx-chain" id="chain" hidden></label>' : ''}
  <div class="rows" id="rows" role="radiogroup" aria-label="Route" hidden></div>
  <dl class="rcpt" id="rcpt" hidden></dl>
  ${o.moves ? '<div class="hx-pts" id="hx-pts" hidden></div><div class="hx-have" id="hx-have" hidden></div>' : ''}
  <div class="later" id="later" hidden></div>
  <div class="later" id="hop" hidden></div>
  <div id="hop-rows" hidden></div>
  <div class="act">
    <div id="unlbox"></div>
    <div id="ackbox"></div>
    <button class="go" id="go" type="button" disabled>Enter an amount</button>
    <p class="q" id="q" role="status"></p>
    ${o.moves ? '<div class="mv-st" id="mv-st"></div><p class="flow-tip" id="flow-tip" hidden></p>' : ''}
    ${o.moves ? `<button class="cp" id="copy" type="button" title="Copy link" aria-label="Copy link" hidden>${CP_ICON}</button>` : ''}
  </div>
  <div class="sw-foot"><span>Slippage</span><span class="slip" id="slip" role="group" aria-label="Slippage"></span></div>
  <div class="steps" id="steps" hidden></div>
  ${o.recent === false ? '' : '<details class="recent" id="recent" hidden><summary>Recent swaps</summary><ol id="recent-l"></ol></details>'}
  <div class="pk" id="pk" hidden></div>`;

function wire() {
  $('#hop').addEventListener('click', (e) => { if (e.target.closest('#hop-on')) hopSetOn(!HOP.on); else if (e.target.closest('#hop-off')) hopSetOn(false); });
  $('#hop').addEventListener('change', (e) => { if (e.target.id === 'hop-auto') { HOP.auto = e.target.checked; paintHop(); } });
  for (const near of ['pointerover', 'focusin']) $('#hop').addEventListener(near, hopWarm);
  $('#hop-rows').addEventListener('click', (e) => {
    const send = e.target.closest('[data-hop-send]'), rm = e.target.closest('[data-hop-drop]');
    if (rm) hopLoad().then((h) => h.remove(rm.dataset.hopDrop)).then(paintHopRows);
    else if (send) hopLoad().then((h) => h.send(send.dataset.hopSend, true)).then(paintHopRows);
    else if (e.target.closest('[data-hop-sign]')) hopTick(true);
  });
  $('#later').addEventListener('click', (e) => {
    const via = e.target.closest('[data-via]');
    if (via && !via.disabled) { LATER.via = via.dataset.via; paint(); return; }
    const dg = e.target.closest('[data-dg]');
    if (dg && !dg.disabled) { LATER.dgas = dg.dataset.dg; LATER.dgasTok = S.pay; paint(); return; }
    if (e.target.closest('[data-open-pool]')) { openPoolGo(); return; }
    if (!e.target.closest('#later-on')) return;
    hopSet(!LATER.on);
  });
  $('#later').addEventListener('input', (e) => { if (e.target.id === 'later-x') { LATER.pct = Number(e.target.value); paintQuote(); } });
  $('#later').addEventListener('change', (e) => { if (e.target.id === 'later-x') { LATER.rand = Math.random(); paintQuote(); } });
  $('#steps').addEventListener('click', stepsClick);
  $('#slip').addEventListener('click', (e) => { const b = e.target.closest('[data-slip]'); if (!b) return; S.slip = Number(b.dataset.slip); try { localStorage.setItem(SLIP_KEY, String(S.slip)); } catch { } slipPaint(); if (S.q) requote(true); else paintQuote(); });
  $('#amt').addEventListener('input', (e) => { S.amt = fitAmt(e.target.value.trim()); S.note = ''; fitSize(e.target); changed(); paintSides(); requote(); });
  // (a field gets narrower or wider when its coin button changes or the screen turns: fit the figure to it again)
  if (window.ResizeObserver) { const wide = new WeakMap(), ro = new ResizeObserver((es) => { for (const { target: el } of es) if (wide.get(el) !== el.clientWidth) { wide.set(el, el.clientWidth); fitSize(el); } }); for (const id of ['#amt', '#out']) ro.observe($(id)); }
  $('#amt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !$('#go').disabled) $('#go').click(); });
  ROOT.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault(); });
  $('#pay-coin').addEventListener('click', (event) => { PKAT = null; openPicker('pay', false, event.currentTarget, event.detail > 0); });
  for (const id of ['#pay-coin', '#get-coin', '#amt']) for (const ev of ['pointerenter', 'focus', 'touchstart']) $(id).addEventListener(ev, () => { loadList(); }, { once: true, passive: true });
  $('#get-coin').addEventListener('click', (event) => { if (FLOW && !toPick() && !ROOT.classList.contains('xto')) return; PKAT = null; openPicker('get', false, event.currentTarget, event.detail > 0); });
  for (const s of ['pay', 'get']) {
    const open = (event) => { if (!moving() || S.busy || (FLOW && s === 'get' && !toPick() && !H.moves?.bridges?.(FLOW, 'get')?.length)) return; PKAT = atOf(s); openPicker(s, false, event.currentTarget, event.detail > 0); };
    $(`#${s}-at`).addEventListener('click', open);
    $(`#${s}-at`).addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } });
  }
  $('#flip').addEventListener('click', () => {
    if (S.busy || !payOk(S.get)) return;
    if (placed()) {
      const pa = atOf('pay'), ga = atOf('get'), [p, g] = [S.pay, S.get];
      if (!pairOk(g, ga, p, pa)) return;
      setAt('pay', ga); setAt('get', pa); S.pay = g; S.get = p; S.q = null; S.mq = null; S.note = ''; if (HOP.on) hopTo(); if (!hopActive() && !HOP.to) clearTo(); if (!sameMoney(p, g) || tokenOf(p)?.dec !== tokenOf(g)?.dec) S.amt = '';
      if (FLOW) { setFlowNow(FLOW === 'shield' ? 'withdraw' : 'shield'); H.onFlow?.(FLOW); }
      changed(); paint(); requote(true);
      return;
    }
    if (!kindOf(S.get, S.pay)) return;
    const r = picked(), hq = hopActive() ? hopNow() : null, out = hq && !hq.err ? tidy(plain(hq.about, tokenOf(S.get).dec)) : r && !S.q?.busy ? tidy(plain(r.out, tokenOf(S.get).dec)) : '', [p, g] = [S.pay, S.get], keep = sameMoney(p, g) && tokenOf(p)?.dec === tokenOf(g)?.dec;
    [S.pay, S.get] = [g, p]; S.note = '';
    // while a price is being read the last estimate carries over; with none at all the typed figure is not read in the other coin
    const est = !out && S.q?.est ? tidy(plain(S.q.est, tokenOf(g).dec)) : '';
    S.amt = out || est ? tidy((out || est).replace(/(\.\d{8})\d+$/, '$1')) : keep ? S.amt : ''; S.q = null; S.pick = null; S.hold = false; changed(); paint(); requote(true);
  });
  $('#get-where').addEventListener('click', () => { S.toOpen = !S.toOpen; paintSides(); if (S.toOpen) $('#to-in').focus(); });
  let tacitT = 0;
  $('#to-in').addEventListener('blur', () => paint());
  $('#to-in').addEventListener('input', (e) => {
    S.note = '';
    const raw = e.target.value.trim();
    HOP.to = hopActive() ? raw : '';
    if (!S.outP && !(laterPool() && raw && !/^0x/i.test(raw))) {
      clearTimeout(tacitT); S.toTacit = null; S.toTacitBad = ''; S.toTacitBusy = false; S.toName = null; S.toBusy = false;
      if (!isName(raw)) { const r = recipientOf(raw); S.to = r.addr; S.toBad = r.bad; if (S.to) proverSoon(); paint(); return; }
      S.to = null; S.toBad = ''; S.toBusy = true;
      tacitT = setTimeout(async () => {
        let to = null, bad = '';
        let name = null;
        try { const r = await (await names()).resolveAddress(raw); if (!r) bad = `${raw} does not point at an address.`; else { const v = recipientOf(r.address); to = v.addr; bad = v.bad; if (to) name = { name: r.name, addr: to }; } }
        catch (err) { namesP = null; bad = String(err?.message || err).slice(0, 200); }
        if ($('#to-in').value.trim() !== raw) return;
        S.to = to; S.toBad = bad; S.toName = name; S.toBusy = false; if (S.to) proverSoon(); paint();
      }, 400);
      paint(); return;
    }
    S.to = null; S.toBad = '';
    clearTimeout(tacitT); S.toTacit = null; S.toTacitBad = ''; S.toTacitBusy = !!raw; S.toName = null; S.toBusy = false;
    if (raw) tacitT = setTimeout(async () => {
      try { const r = await (await pvLoad()).mod.resolveTacit(raw); if ($('#to-in').value.trim() === raw) { S.toTacit = { raw, pubHex: r.pubHex, name: r.name || null }; proverSoon(); } }
      catch (err) { if ($('#to-in').value.trim() === raw) S.toTacitBad = String(err?.message || err).slice(0, 200); }
      finally { if ($('#to-in').value.trim() === raw) { S.toTacitBusy = false; paint(); } }
    }, 400);
    paint();
  });
  $('#to-in').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); S.toOpen = false; paintSides(); $('#get-where').focus(); } });
  $('#go').addEventListener('click', go);
  $('#homes')?.addEventListener('click', (e) => { const b = e.target.closest('[data-home]') || (!HOMES_OPEN && e.target.closest('.chg') ? $('#homes [data-home]') : null); if (!b) return; if (!HOMES_OPEN && !$('#homes [data-open]')) { HOMES_OPEN = true; paint(); return; } HOMES_OPEN = false; if (b.dataset.home === atOf('get')) paint(); else setHome(b.dataset.home); });
  if ($('#homes')) arrows($('#homes'), 'data-home');
  $('#chain')?.addEventListener('change', (e) => {
    if (e.target.id !== 'chain-sel') return;
    if (S.busy) { delete $('#chain').dataset.h; paint(); return; }      // what is under way keeps the chain it was pressed on
    H.moves.setChain(Number(e.target.value)); mend(atOf('pay') === 'pay' ? 'pay' : 'get');
    S.mq = null; changed(); paint(); requote(true); $('#chain .np-b')?.focus();
  });
  $('#rows').addEventListener('click', (e) => { if (e.target.closest('[data-routes-all]')) { S.routesAll = `${S.pay}>${S.get}`; paintQuote(); $('#rows [aria-checked="true"]')?.focus(); return; } const b = e.target.closest('[data-route]'); if (!b) return; S.pick = S.want = b.dataset.route; S.hold = true; S.ack = false; S.ackKey = `${S.pay}>${S.get}:${S.amt}:${S.pick}`; paintQuote(); });
  ROOT.addEventListener('click', (e) => {
    if (e.target.closest('[data-px-flip]')) { S.pxFlip = !S.pxFlip; paintQuote(); $('#rcpt [data-px-flip]')?.focus(); return; }
    if (e.target.closest('[data-stage]')) { stageGo(); return; }
    const q = e.target.closest('[data-quick]');
    if (q) { S.amt = q.dataset.quick; S.note = ''; changed(); paintSides(); requote(true); return; }
    const mk = e.target.closest('#max') && moveOf();
    if (mk && H.moves.most) { H.moves.most(mk).then((v) => { if (v == null || moveOf() !== mk) return; S.amt = v; S.note = ''; changed(); paintSides(); requote(true); }, () => {}); return; }
    if (e.target.closest('#copy')) { const u = shareLink(); if (u) H.copy(u, 'Link copied'); return; }
    if (e.target.closest('#max') && S.inP && PV) {
      const was = S.pay, k = PK[S.pay], same = `${S.get}${S.inP}${S.outP}${LATER.on}`;
      PV.most(IDS[k], POOL_TK[k]).then((v) => { if (v == null || S.pay !== was || `${S.get}${S.inP}${S.outP}${LATER.on}` !== same) return; S.amt = tidy(plain(v, pdOf(was))); S.note = ''; changed(); paintSides(); requote(true); }, () => {});
      return;
    }
    if (e.target.closest('#max') && exiting() && !exitOf().wallet) {
      const was = S.pay, bal = H.moves?.held?.(S.pay, 'pay'), same = `${S.get}${S.inP}${S.outP}${LATER.on}`;
      if (bal != null) exitPool(was).then(async (p) => { if (S.pay !== was || `${S.get}${S.inP}${S.outP}${LATER.on}` !== same || !exiting() || p.fee == null) return; const v = (await ltLoad()).mod.heldSwapMax(bal, p.fee); S.amt = v > 0n ? tidy(fitAmt(plain(v, tokenOf(was).dec))) : ''; S.note = v > 0n ? '' : { h: 'The relay’s fee takes all of this balance, so there is nothing to swap out.', cls: '' }; changed(); paintSides(); requote(true); }, () => {});
      return;
    }
    if (e.target.closest('#max')) {
      const t = tokenOf(S.pay), bal = S.at.pay ? H.moves?.held?.(S.pay, S.at.pay) ?? null : S.inP ? privBal(S.pay) : S.bal[S.pay];
      if (bal == null) return;
      const relayKeep = !isEth(S.pay) && !S.at.pay && !S.inP && laterOn(kindOf(S.pay, S.get)) && depPayer() === 'token' && relayWei() != null ? ((tokenWei(S.pay, relayWei()) ?? 0n) * 13n) / 10n : 0n;
      // (a private swap keeps what its button asks for, twice the network fee, and a little for gas that rises meanwhile)
      const keep = isEth(S.pay) && !S.at.pay ? (gasKeep() * (hopActive() ? 5n : 3n)) / 2n + (S.outP ? tipKeep() : 0n) : relayKeep, left = bal > keep ? bal - keep : 0n;
      const hop = isEth(S.pay) && !S.at.pay && laterOn(kindOf(S.pay, S.get)) && LATER.fee != null && LT;
      const tokLater = !isEth(S.pay) && !S.at.pay && !S.inP && laterOn(kindOf(S.pay, S.get));
      const tokMax = () => { const q0 = S.q, dep = q0?.wei ? laterIn(q0) : null, ratio = dep ? Number(dep) / Number(q0.wei) : (1 + LATER.pct / 100) * 1.002 * 1.03; return BigInt(Math.floor((Number(left) / ratio) * 0.985)); };
      const v = hop ? LT.mod.swapFor({ capWei: left, feeWei: LATER.fee, pct: LATER.pct, rand: () => LATER.rand, gasWei: laterGas() }) : tokLater ? tokMax() : left;
      if (v <= 0n) { if (bal > 0n) say(`Your ${esc(t.sym)} only covers the network fee.`, '', true); return; }
      S.amt = tidy(fitAmt(plain(v, t.dec))); S.note = ''; changed(); paintSides(); requote(true); return;
    }
    if (e.target.closest('[data-watch]')) { const t = tokenOf(e.target.closest('[data-watch]').dataset.watch); if (t) wallet.watchAsset({ address: t.addr, symbol: t.sym, decimals: t.dec }); return; }
    if (e.target.closest('[data-farm-it]')) H.farmIt?.(S.lastBuy);
    if (e.target.closest('#pv-open')) openPrivate().catch(() => {});
    if (e.target.closest('#pv-sign')) H.key?.openKey?.().catch(() => {});
    if (e.target.closest('#pv-self-on') && !S.busy) { S.self = true; S.q = null; S.note = ''; paint(); requote(true); return; }
    if (e.target.closest('#pv-self-off') && !S.busy) { S.self = false; S.q = null; paint(); requote(true); return; }
    if (e.target.closest('#pv-here') && S.hereR && !S.busy) { S.note = ''; privateGo(S.hereR, 'private', true).catch(() => {}); return; }
    if (e.target.closest('#pv-read')) { PV?.read(true).then(paint, () => paint()); return; }
    const xr = e.target.closest('[data-exit-run], [data-exit-back]');
    if (xr) exitAct(xr.dataset.exitRun || xr.dataset.exitBack, !!xr.dataset.exitBack).catch(() => {});
    const pr = e.target.closest('[data-payout-run]');
    if (pr) payoutRun(pr.dataset.payoutRun);
    const pd = e.target.closest('[data-payout-drop]');
    if (pd) { dropPayout(pd.dataset.payoutDrop); S.note = ''; say(''); }
  });
  ROOT.addEventListener('click', (e) => { if (e.target.closest('#max')) S.maxed = S.amt; });
  $('#unlbox').addEventListener('change', (e) => { if (e.target.id !== 'unl-ok') return; for (const k of linkedUnlisted()) CONFIRMED[e.target.checked ? 'add' : 'delete'](k); paintQuote(); });
  $('#ackbox').addEventListener('change', (e) => { if (e.target.id === 'ack') { S.ack = e.target.checked; S.ackGap = S.gapNow; paintQuote(); } });
  $('.mode')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]'); if (!b) return;
    if (b.dataset.mode === 'atomic') { setAtomic(!S.atomic); return; }
    if (S.atomic) setAtomic(false);
    if (moving()) { if (b.dataset.mode !== 'bitcoin' && S.btc) load(new URLSearchParams()); return; }
    if (b.dataset.mode === 'bitcoin') { setBtc(!S.btc); return; }
    if (S.btc) setBtc(false);
  });
  if ($('.mode')) arrows($('.mode'), 'data-mode');
  arrows($('#rows'), 'data-route');
  addEventListener('storage', (e) => { if (e.key === BRIDGED_KEY || e.key === null) paintNudge(); if ((e.key === PLANS_KEY || e.key === null) && ROOT?.isConnected) paintSteps(); });
}

export function mountSwapCard(root, host = {}) {
  if (ROOT) throw new Error('This page already has a swap card.');
  ROOT = root; H = host; wallet = host.wallet; W = host.W;
  root.classList.add('swc');
  root.classList.toggle('mv', !!host.moves);
  root.innerHTML = markup(host);
  wire();
  for (const t of ['pointerdown', 'keydown', 'input']) addEventListener(t, () => { depTouched = Date.now(); }, true);
  slipPaint();
  paint();
  if (W.account) readBalances().then(paintSides, () => {});
  readPrices().then(() => { rerank(); paint(); if (S.amt && !(S.inP || S.outP) && Math.abs(S.chainT - now()) > 120) requote(true); }).catch(() => {});
  gasPrice().then(() => { rerank(); paint(); }, () => {});
  checkAmmRoute().then(() => {
    // (only what the link itself put on the card is opened again: an amount typed meanwhile stays)
    if (S.ammRoute !== true || S.busy || !ASKED || `${S.pay}>${S.get}:${S.amt}:${S.inP}${S.outP}` !== ASKED.set) return;
    applyParams(ASKED.p);
    if (`${S.pay}>${S.get}` !== ASKED.pair) { S.q = null; paint(); readBalances().then(paintSides); if (S.amt) requote(true); }
  });
  checkExits().catch(() => {});
  if (H.atomicFirst && $('.mode') && $('#btc')) { ATOM.avail = true; ATOM.guess = true; paintAtomic(); }
  if (readPayouts().length) { setTimeout(payoutSay, 1500); payoutSoon(PAYOUT_POLL); }
  (typeof requestIdleCallback === 'function' ? (f) => requestIdleCallback(f, { timeout: 5000 }) : (f) => setTimeout(f, 2000))(probeAtomic);
  paintSteps();
  if (plans().some((p) => p.state === 'waiting')) ltLoad().then(readBlend, () => {});
  PN.load().then(() => { if (S.q?.rows && !S.q.busy) paintQuote(); }, () => {});
  let ticked = 0, routeAt = now();
  const tick = () => {
    if (document.hidden || !ROOT.isConnected || now() - ticked < 10) return;
    ticked = now();
    readPrices().catch(() => {});
    gasPrice().then(() => { rerank(); paintQuote(); }, () => {});
    if (now() - routeAt > 300) { routeAt = now(); checkAmmRoute(); }
    if (S.q && !S.busy && !S.q.busy && now() - (S.q.at || 0) > (S.q.err ? Math.min(300, 25 * 2 ** ((S.q.fails || 1) - 1)) : ['any', 'out', 'in', 'pout', 'agg', 'pin', 'exit', 'private'].includes(S.q.kind) ? 55 : 25)) requote(true, true);
    if (hopActive() && !S.busy && HOP.q?.again && Date.now() - HOP.at > 25e3) { HOP.at = 0; hopPrice(true); }   // (the private price, where it could not be read)
    if (S.inP && PV?.unlocked && !PV.held && !S.busy) PV.read(true).then(paint, () => {});
  };
  setInterval(tick, 30e3);
  // The connection is back: what could not be read is read at once, and twice more in the next seconds, in which a line that has just come up still drops some. (The clock above would take up to a minute.)
  const back = () => {
    if (!ROOT.isConnected || S.busy || offline()) return;
    if (S.q && !S.q.busy && (S.q.err || S.q.fails)) { S.q.fails = 0; requote(true, !S.q.err); }
    if (hopActive() && HOP.q?.again) { HOP.tries = 0; HOP.at = 0; hopPrice(true); }
  };
  addEventListener('online', () => { ticked = 0; back(); tick(); if (W.account) readBalances().then(paintSides, () => {}); for (const ms of [2500, 8000]) setTimeout(back, ms); });
  hopTick();
  if (hopKept()) paintHopRows();
  // (a hop set to send itself on is looked at with the tab in the background too: that is where a page left open for it usually is)
  setInterval(() => { if (ROOT.isConnected && (!document.hidden || HOP.all?.goes())) hopTick(); }, 30e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ROOT.isConnected) hopTick(); });
  setInterval(() => { if (!document.hidden && ROOT.isConnected) readBlend(); }, 30e3);
  document.addEventListener('visibilitychange', tick);
  return {
    load: (p) => load(p),
    setFlow,
    get flow() { return FLOW; },
    get busy() { return S.busy; },
    params,
    get lane() { return S.btc; },
    setLane: (on) => setBtc(!!on),
    get atomic() { return S.atomic; },
    get atomicAvailable() { return ATOM.avail; },
    probeAtomic: () => probeAtomic(),
    atomicUnguess: () => unguess(),
    setAtomic: (on) => setAtomic(!!on),
    walletChanged,
    keyChanged: () => { PV?.reset(); paint(); privUp(); },
    privateChanged: () => privAgain(),
    farms: () => (S.farms ? Promise.resolve(S.farms) : readFarms().then(() => S.farms)),
    readBalances: () => readBalances().then(paintSides),
    refresh: () => { const zapQ = FLOW === 'shield' && S.q?.kind === 'zap'; if (moveOf() || S.at.pay || S.at.get) { paintMode(); paintSides(); if ((exiting() && S.q) || zapQ) paintQuote(); } else { paintMode(); if (zapQ) paintQuote(); } },
    requote: () => { if (!S.busy && (moveOf() || exiting())) requote(true); },
    focus: () => $('#amt').focus({ preventScroll: true }),
    working: (on) => {
      if (!!on === S.busy) return;
      S.busy = !!on; paintQuote();
      if (!on) { paint(); H.onDone?.(); readBalances().then(paintSides, () => {}); }
    },
    clear: () => { clearTimeout(qTimer); S.seq++; S.amt = ''; S.q = null; S.mq = null; changed(); paint(); const mk = moveOf(); if (mk) H.moves?.cleared?.(mk); },
    closePicker: () => pkClose?.({ quiet: true }),
    pickerBals,
    quoteEthToToken: (o) => buyQuote(o),
    listReady: () => loadList(),
    ethUsd: () => S.px?.ethUsd ?? null,
    permitOf: (k) => R.readToken({ ethCall, keccak256: keccak_256, address: String(k || '').toLowerCase() }).then((t) => (t?.permit ? { name: t.name, version: t.permit } : null), () => null),
    marketRate: (k) => { const key = String(k || '').toLowerCase(), t = tokenOf(key); if (!t) return null; const e = usdOf('teth', 10n ** 18n), u = usdOf(key, 10n ** BigInt(t.dec)); return e && u ? e / u : null; },
    findToken: async (v) => {
      const x = String(v || '').trim();
      if (/^0x[0-9a-fA-F]{40}$/.test(x)) return lc(x);
      await loadList().catch(() => {});
      const hits = listed().filter((q) => nameIs(q, linkName(x)));
      return hits.length === 1 ? hits[0].addr : null;
    },
    linkId: (k) => linkIdOf(k),
    tokenInfo: (k) => { const key = String(k || '').toLowerCase(), t = tokenOf(key); return t ? { sym: t.sym, dec: t.dec, name: t.name || '', logo: LOGO[t.addr] || null } : null; },
    get busy() { return S.busy; },
  };
}
// (a link that opens the card with "Swap privately" on: what that runs on is fetched while the page puts the card together)
if (/[?&]private=swap(&|$)/.test(globalThis.location?.search || '')) hopLoad().then((h) => h.warm(), () => {});
