// TAC's Ethereum trading lane: the ticket that trades ETH against the public TAC ERC20 on
// Ethereum mainnet, mounted by btc-market.js beside the Bitcoin order book for the one asset
// (TAC) that also has real liquidity there. Quoting and calldata are evm-trade-venues.js
// (fork-verified, unit-tested); this module is the DOM half, in the same language as the
// Bitcoin ticket: Buy / Sell, an amount with balance chips, a quote that names what you get,
// the least you can get, the price, its impact and the venue, then a review dialog whose
// numbers are what runs.
//
// Mount contract: mountEvmTradeLane(host, opts) fills `host` once and is idempotent on repeat
// calls against the same node. `opts` is the wallet seam { address(), connect(), sendTx({from,
// to,data,value}) } plus, optionally, `market` ({ markUnit(), btcUsd(), iconHtml() } — the
// Bitcoin lane's last price, for the cross-lane comparison), `txUrl(hash)`, and test seams
// `venues` / `rpc` / `ethUsd` that replace the live quoting and RPC. No wallet is needed to
// quote — only to execute.

import { getConfidentialDeployment, esc, notify } from './confidential-deployments.js';
import {
  TAC_ERC20, VENUES, makeEvmTradeVenues, zswapDeepLink,
  encErc20Allowance, encErc20Approve, encErc20BalanceOf, decUint256,
} from './evm-trade-venues.js';
import { keccak_256 } from './vendor/tacit-deps.min.js';
import { hedgedRpc, nodeHealth } from './trade/rpc.js';
import {
  EXPIRY_CHOICES, SWAPBOARD, buildPlaceOrder, buildCancel, buildFill, encQuoteFill, decQuoteFill,
  legsFromPrice, readTacOrders, readInitial, filledBps,
} from './evm-limit-orders.js';

const DEBOUNCE_MS = 300;
// The review's confirm button takes focus when the dialog opens, and Enter in the amount box
// is what opens it, so a second Enter (a double tap, or key repeat) would land on it unread.
// The button ignores activation for this long after the dialog appears, and ignores held keys.
const CONFIRM_GRACE_MS = 600;
const BG_REQUOTE_MS = 20_000;
const SPOT_REFRESH_MS = 30_000;
const ZQUOTER_WAIT_MS = 4000;
const RECEIPT_POLL_MS = 3000;
const RECEIPT_TIMEOUT_MS = 240_000;
const ETHERSCAN_TX = (h) => `https://etherscan.io/tx/${h}`;
const ETHERSCAN_TOKEN = `https://etherscan.io/token/${TAC_ERC20}`;
const ZSWAP_HOST = 'https://zswap.wei.limo';
const SLIPPAGE_CHOICES = [[10, '0.1%'], [50, '0.5%'], [100, '1%'], [300, '3%']];
const DEFAULT_SLIPPAGE_BPS = 50;
// Price impact past these marks is called out; past the second it must be acknowledged.
const IMPACT_WARN_BPS = 300;
const IMPACT_BLOCK_BPS = 1000;
// A tiny trade's rate is the market's spot price; impact is how far a real trade falls from it.
const SPOT_PROBE = { ETH_TO_TAC: 10n ** 15n, TAC_TO_ETH: 10n ** 18n };
// Gas a swap takes, used for the fee estimate before a wallet is connected and for the ETH
// a "Max" buy keeps back. Both are generous.
const GAS_GUESS = { ETH_TO_TAC: 220_000n, TAC_TO_ETH: 260_000n, approve: 55_000n };
const ETH_RESERVE_FALLBACK = 2n * 10n ** 15n; // 0.002 ETH
const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const PREF_KEY = 'tacit-eth-lane-v1';
const ETH_USD_KEY = 'tacit-eth-usd-v1';
const LIMIT_KEY = 'tacit-eth-limit-v1';
// A limit price this far past the market (in your disfavour) fills at once, so it must be acknowledged.
const LIMIT_WORSE_BPS = 50;
const LIMIT_GAS_GUESS = 260_000n;
const BOOK_ROWS = 6;
const CLOSED_KEEP = 8;

// ── live RPC (mainnet) ────────────────────────────────────────────────────────
function mainnetRpcs() {
  const d = getConfidentialDeployment('mainnet');
  return (d && Array.isArray(d.rpcs)) ? d.rpcs : [];
}
// A node that does not answer is hedged past after a moment and rested for the page, so one hung node does not hold every read of a quote for its whole timeout.
const lanePassed = nodeHealth({ store: (() => { try { return globalThis.localStorage || null; } catch { return null; } })(), key: 'tacit-lane-rpc-rest-v1', shared: true });
async function rpcCall(method, params, { retryPasses = 2 } = {}) {
  const urls = mainnetRpcs();
  if (!urls.length) throw new Error('no mainnet RPC endpoints configured');
  let lastErr;
  for (let pass = 0; pass < retryPasses; pass++) {
    if (pass > 0) await sleep(400 * pass);
    try { return await hedgedRpc(urls, method, params, { health: lanePassed, timeoutMs: 12000, lastTimeoutMs: 12000 }); }
    catch (e) { if (e && e.revert) throw e; lastErr = e; }
  }
  throw lastErr || new Error('all mainnet RPCs failed');
}
const liveRpc = {
  // call(to, data, block, opts) — the shape evm-trade-venues.js's quoteZQuoter needs
  // (opts.gas, kept out of any Multicall3 batch — the module handles that split itself).
  call(to, data, block = 'latest', callOpts = {}) {
    const call = { to: String(to).toLowerCase(), data };
    if (callOpts.from) call.from = callOpts.from;
    if (callOpts.value) call.value = callOpts.value;
    if (callOpts.gas) call.gas = callOpts.gas;
    const opts = callOpts.retryPasses != null ? { retryPasses: callOpts.retryPasses } : undefined;
    return rpcCall('eth_call', [call, block], opts);
  },
  getBalance: (addr) => rpcCall('eth_getBalance', [addr, 'latest']).then((h) => (h ? BigInt(h) : 0n)),
  gasPrice: () => rpcCall('eth_gasPrice', []).then((h) => (h ? BigInt(h) : null)),
  receipt: (hash) => rpcCall('eth_getTransactionReceipt', [hash]),
};

// ── helpers ───────────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (v) => '0x' + v.toString(16);
const short = (addr) => (addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : '');

// Amount strings round-trip through BigInt, never Number, so nothing above 2^53 loses precision.
export function parseUnitsStr(str, decimals = 18) {
  let s = String(str == null ? '' : str).trim().replace(/[_\s]/g, '');
  // a comma between digits is a thousands separator only where it plainly is one (1,500.25 or 1,000,000), a lone comma is a decimal point (0,05),
  // and an ambiguous 1,500 is left unread rather than guessed (as trade/util.js reads it)
  if (s.includes(',')) {
    if (/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?$/.test(s) && (s.includes('.') || s.indexOf(',') !== s.lastIndexOf(','))) s = s.replace(/,/g, '');
    else if (/^\d*,\d*$/.test(s) && !/^[1-9]\d{0,2},\d{3}$/.test(s)) s = s.replace(',', '.');
    else return null;
  }
  if (s === '' || s === '.' || !/^[0-9]*\.?[0-9]*$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  if (!whole && !frac) return null;
  const fracPadded = (frac + '0'.repeat(decimals)).slice(0, decimals);
  try { return BigInt(whole || '0') * (10n ** BigInt(decimals)) + BigInt(fracPadded || '0'); }
  catch { return null; }
}
export function formatUnitsStr(value, decimals = 18, maxFrac = 6) {
  if (value == null) return '';
  const neg = value < 0n;
  const v = neg ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  const frac = (v % base).toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/, '');
  return (neg ? '-' : '') + whole.toString() + (frac ? '.' + frac : '');
}
// For display: thousands separators and a precision that suits the size.
export function fmtTok(value, ticker) {
  if (value == null) return '';
  const n = Number(formatUnitsStr(value, 18, 12));
  if (!Number.isFinite(n)) return formatUnitsStr(value, 18, 6);
  const digits = ticker === 'ETH'
    ? (n >= 1 ? 4 : n >= 0.01 ? 5 : 6)
    : (n >= 1000 ? 0 : n >= 1 ? 2 : 4);
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}
function fmtRate(n) {
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return n.toPrecision(3).replace(/\.?0+$/, '');
}
function fmtUsd(v) {
  if (v == null || !Number.isFinite(v)) return '';
  if (v >= 10_000) return '$' + Math.round(v).toLocaleString('en-US');
  if (v >= 1) return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v >= 0.01) return '$' + Number(v.toPrecision(3));
  if (v > 0) return '$' + Number(v.toPrecision(2));
  return '$0';
}
const toNum = (value, decimals = 18) => Number(formatUnitsStr(value, decimals, 12));
const fmtPct = (bps) => (bps < 1 ? '< 0.01' : (bps / 100).toFixed(2)) + '%';

// What a user needs to read, not what the node said.
function decodeRevertReason(err) {
  const raw = (err && (err.data || (err.data && err.data.data))) || '';
  const h = String(raw || '').replace(/^0x/, '');
  if (h.slice(0, 8) !== '08c379a0' || h.length < 8 + 128) return null;
  try {
    const len = parseInt(h.slice(8 + 64, 8 + 128), 16);
    const bytes = (h.slice(8 + 128, 8 + 128 + len * 2).match(/../g) || []).map((b) => parseInt(b, 16));
    return new TextDecoder().decode(new Uint8Array(bytes)) || null;
  } catch { return null; }
}
export function isUserRejection(e) {
  const code = e && typeof e === 'object' ? (e.code ?? e.cause?.code) : null;
  if (code === 4001 || code === 'ACTION_REJECTED') return true;
  return /user rejected|user denied|rejected the request|denied transaction|cancelled by user|canceled by user/i.test(String(e?.message || e || ''));
}
export function friendlyEthError(e) {
  if (isUserRejection(e)) return 'Cancelled in your wallet — nothing was sent.';
  const m = String(e?.message || e || '');
  if (/insufficient funds/i.test(m)) return 'Not enough ETH to cover the amount and the network fee.';
  if (/Switch your wallet/i.test(m)) return m;
  if (/no Ethereum wallet|no wallet selected|install MetaMask/i.test(m)) return 'No Ethereum wallet found — install MetaMask, Rabby, Rainbow or Coinbase Wallet, or open this page in its browser.';
  if (/timed out waiting/i.test(m)) return m;
  if (/slippage|minOut|too little received|INSUFFICIENT_OUTPUT/i.test(m)) return 'The price moved past your slippage before the swap ran — nothing was swapped. Quote again or allow more slippage.';
  if (/deadline|expired/i.test(m)) return 'The quote expired before the swap ran — nothing was swapped. Try again.';
  return m.replace(/^Error:\s*/, '') || 'Something went wrong.';
}

// ETH/USD for the dollar hints. Coinbase's spot endpoint is public and CORS-open, the same
// source the dapp uses for BTC/USD; a miss just hides the dollar figures.
let ethUsdCache = { price: null, at: 0 };
async function fetchEthUsd() {
  if (ethUsdCache.price && Date.now() - ethUsdCache.at < 60_000) return ethUsdCache.price;
  try {
    const r = await fetch('https://api.coinbase.com/v2/prices/ETH-USD/spot', { signal: AbortSignal.timeout(6000) });
    const j = r.ok ? await r.json() : null;
    const p = Number(j?.data?.amount);
    if (p > 0) {
      ethUsdCache = { price: p, at: Date.now() };
      try { localStorage.setItem(ETH_USD_KEY, JSON.stringify(ethUsdCache)); } catch {}
      return p;
    }
  } catch {}
  if (ethUsdCache.price) return ethUsdCache.price;
  try {
    const s = JSON.parse(localStorage.getItem(ETH_USD_KEY) || 'null');
    if (s && s.price > 0 && Date.now() - s.at < 86_400_000) { ethUsdCache = s; return s.price; }
  } catch {}
  return null;
}

const ETH_LOGO_SVG = `<svg viewBox="0 0 32 32" width="16" height="16" style="flex-shrink:0;border-radius:50%;display:block;">
  <circle cx="16" cy="16" r="16" fill="#627eea"/>
  <polygon points="16,5 24,16 16,20.5 8,16" fill="#fff"/>
  <polygon points="16,5 8,16 16,20.5" fill="#fff" fill-opacity="0.55"/>
  <polygon points="16,21.8 24,17.3 16,27 8,17.3" fill="#fff" fill-opacity="0.85"/>
</svg>`;
const TAC_LOGO_IMG = `<img src="tac-logo.png" alt="" width="16" height="16" style="flex-shrink:0;border-radius:50%;display:block;">`;
function venueLabel(v) {
  if (v === VENUES.PRECISION) return 'Precision';
  if (v === VENUES.TACIT_AMM) return 'Tacit AMM';
  if (v === VENUES.ZQUOTER) return 'zQuoter';
  return v || 'unknown';
}
// Precision's lens reports its fee in millionths; the Tacit AMM and zQuoter in basis points.
function feePct(q) {
  if (!q || q.feeBps == null) return null;
  const f = Number(q.feeBps);
  return q.venue === VENUES.PRECISION ? f / 10_000 : f / 100;
}
function venueWhy(v) {
  if (v === VENUES.PRECISION) return 'A concentrated ETH/TAC pool on Ethereum, routed through zRouter.';
  if (v === VENUES.TACIT_AMM) return "Tacit's own public TAC/cETH pool.";
  if (v === VENUES.ZQUOTER) return 'An aggregator over Uniswap, Sushi, Curve and zAMM.';
  return '';
}

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

export function mountEvmTradeLane(host, opts) {
  if (!host) return null;
  if (host.__evmLane) { host.__evmLane.setOpts(opts); return host.__evmLane; }
  const ctl = createLane(host, opts || {});
  host.__evmLane = ctl;
  host.dataset.evmLaneMounted = '1';
  return ctl;
}

function createLane(host, opts0) {
  const pref = LS.get(PREF_KEY, {});
  const S = {
    opts: opts0,
    side: pref.side === 'sell' ? 'sell' : 'buy',
    mode: pref.mode === 'limit' ? 'limit' : 'market',
    priceStr: '', expirySecs: EXPIRY_CHOICES.some(([v]) => v === String(pref.expirySecs)) ? String(pref.expirySecs) : '604800',
    partial: pref.partial !== false, ackLimit: false, priceTouched: false,
    orders: { mine: [], book: [], total: 0, loaded: false, failed: false, truncated: false, at: 0 },
    closed: [], cancelling: new Set(),
    slippageBps: SLIPPAGE_CHOICES.some(([b]) => b === pref.slippageBps) ? pref.slippageBps : DEFAULT_SLIPPAGE_BPS,
    amountStr: '',
    quote: null, quoting: false, quoteSeq: 0,
    spot: null, spotAt: 0, spotDir: null,
    ethBal: null, tacBal: null, balAddr: null,
    gasPrice: null, gasAt: 0,
    ethUsd: null,
    busy: false, destroyed: false,
    ackImpact: false,
    debTimer: null, bgTimer: null,
  };
  const savePref = () => LS.set(PREF_KEY, { side: S.side, slippageBps: S.slippageBps, mode: S.mode, expirySecs: S.expirySecs, partial: S.partial });
  const dir = () => (S.side === 'buy' ? 'ETH_TO_TAC' : 'TAC_TO_ETH');
  const inTicker = () => (S.side === 'buy' ? 'ETH' : 'TAC');
  const outTicker = () => (S.side === 'buy' ? 'TAC' : 'ETH');
  const rpc = () => S.opts.rpc || liveRpc;
  let liveVenues = null;
  const venues = () => S.opts.venues || (liveVenues ||= makeEvmTradeVenues({ ethCall: (to, data, block, o) => rpc().call(to, data, block, o), keccak256: keccak_256 }));
  const txUrl = (h) => (S.opts.txUrl ? S.opts.txUrl(h) : ETHERSCAN_TX(h));
  const tacIcon = () => { try { return S.opts.market?.iconHtml?.() || TAC_LOGO_IMG; } catch { return TAC_LOGO_IMG; } };
  const iconFor = (t) => (t === 'ETH' ? ETH_LOGO_SVG : tacIcon());
  const slipLabel = () => SLIPPAGE_CHOICES.find(([b]) => b === S.slippageBps)?.[1] || '0.5%';

  host.innerHTML = `
    <div class="bm-grid bm-ethgrid">
      <div class="bm-left">
        <div class="bm-ticket bm-eth" data-k="eticket" data-side="${S.side}" data-mode="${S.mode}">
          <div class="bm-modes" role="tablist" aria-label="Order type">
            <button type="button" role="tab" data-act="emode" data-v="market">Market</button>
            <button type="button" role="tab" data-act="emode" data-v="limit">Limit</button>
          </div>
          <div class="bm-sides" role="tablist">
            <button type="button" role="tab" data-act="eside" data-v="buy">Buy</button>
            <button type="button" role="tab" data-act="eside" data-v="sell">Sell</button>
          </div>
          <p class="bm-mode-note" data-k="emode"></p>
          <div class="bm-spot" data-k="espot" aria-live="polite"></div>
          <label class="bm-field">
            <span class="bm-label" data-k="elabel">You spend</span>
            <span class="bm-inputrow">
              <input data-k="eamount" inputmode="decimal" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" placeholder="0" aria-label="Amount">
              <span class="bm-unit bm-unit-static" data-k="eunit"></span>
            </span>
          </label>
          <div class="bm-chips" data-k="echips"></div>
          <div class="bm-bal" data-k="ebal"></div>
          <div class="bm-limit" data-k="elimit" hidden>
            <label class="bm-field">
              <span class="bm-label">Limit price</span>
              <span class="bm-inputrow">
                <input data-k="eprice" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Limit price in ETH per TAC">
                <span class="bm-unit bm-unit-static">ETH per TAC</span>
              </span>
            </label>
            <div class="bm-chips" data-k="epricechips"></div>
            <div class="bm-pricehint" data-k="epricehint" aria-live="polite"></div>
          </div>
          <div class="bm-quote" data-k="equote" aria-live="polite"></div>
          <details class="bm-opts" data-k="eopts"><summary data-k="eopts-sum"></summary><div data-k="eopts-body"></div></details>
          <button type="button" class="bm-go" data-k="ego" data-act="ego" disabled>Enter an amount</button>
          <p class="bm-fine" data-k="efine"></p>
        </div>
      </div>
      <div class="bm-book bm-venues" data-k="evenues"></div>
    </div>
    <section class="bm-orders" data-k="eorders" aria-label="Your open limit orders" hidden></section>`;
  const $ = (sel) => host.querySelector(sel);
  const $$ = (sel) => Array.from(host.querySelectorAll(sel));
  const el = {
    ticket: $('[data-k=eticket]'), mode: $('[data-k=emode]'), spot: $('[data-k=espot]'), label: $('[data-k=elabel]'),
    amount: $('[data-k=eamount]'), unit: $('[data-k=eunit]'), chips: $('[data-k=echips]'), bal: $('[data-k=ebal]'),
    quote: $('[data-k=equote]'), optsSum: $('[data-k=eopts-sum]'), optsBody: $('[data-k=eopts-body]'),
    go: $('[data-k=ego]'), fine: $('[data-k=efine]'), venues: $('[data-k=evenues]'),
    limit: $('[data-k=elimit]'), price: $('[data-k=eprice]'), priceChips: $('[data-k=epricechips]'),
    priceHint: $('[data-k=epricehint]'), orders: $('[data-k=eorders]'),
  };
  const ac = new AbortController();
  const sig = { signal: ac.signal };

  // ── wallet + balances ─────────────────────────────────────────────────────
  function address() {
    try { return typeof S.opts.address === 'function' ? S.opts.address() : null; } catch { return null; }
  }
  async function refreshBalances() {
    const addr = address();
    if (!addr) { S.ethBal = null; S.tacBal = null; S.balAddr = null; paintBalance(); paintGo(); return; }
    try {
      const [eth, tacRaw] = await Promise.all([rpc().getBalance(addr), rpc().call(TAC_ERC20, encErc20BalanceOf(addr))]);
      if (S.destroyed || address() !== addr) return;                       // the account changed while this was read: its figures are not the new one's
      S.ethBal = eth; S.tacBal = decUint256(tacRaw); S.balAddr = addr;
    } catch { /* keep the last known figures on a transient miss */ }
    paintBalance(); paintQuote(); paintGo();
  }
  async function refreshGas() {
    if (S.gasPrice && Date.now() - S.gasAt < 30_000) return S.gasPrice;
    try { const g = await rpc().gasPrice(); if (g) { S.gasPrice = g; S.gasAt = Date.now(); } } catch {}
    return S.gasPrice;
  }
  // ETH kept back from a "Max" buy so the swap itself can still pay for gas.
  const ethReserve = () => (S.gasPrice ? (GAS_GUESS.ETH_TO_TAC * S.gasPrice * 3n) / 2n : ETH_RESERVE_FALLBACK);
  const feeEstWei = (gasUnits) => (S.gasPrice ? gasUnits * S.gasPrice : null);
  const balIn = () => (S.side === 'buy' ? S.ethBal : S.tacBal);
  const ethUsdOf = (wei) => (S.ethUsd && wei != null ? toNum(wei) * S.ethUsd : null);

  // ── spot + quote ──────────────────────────────────────────────────────────
  // The spot rate from a tiny probe through the deepest venue; the Tacit AMM answers when the
  // band can't. Shown before any amount is typed and used for price impact.
  async function refreshSpot(force = false) {
    const d = dir();
    if (!force && S.spot && S.spotDir === d && Date.now() - S.spotAt < SPOT_REFRESH_MS) return;
    const probe = SPOT_PROBE[d];
    let q = null;
    try { q = await venues().quotePrecision({ dir: d, amountIn: probe }); } catch {}
    if (!q) { try { q = await venues().quoteTacitAmm({ dir: d, amountIn: probe }); } catch {} }
    if (S.destroyed || dir() !== d) return;
    if (q && q.amountOut > 0n) {
      // rate = out per 1 in, scaled 1e18
      S.spot = { dir: d, rate: (q.amountOut * 10n ** 18n) / q.amountIn, venue: q.venue };
      S.spotDir = d;
    } else if (S.spotDir !== d) { S.spot = null; }
    S.spotAt = Date.now();
    paintSpot(); paintLimitInputs(); paintQuote(); paintVenues(); paintGo();
  }
  // TAC per ETH and ETH per TAC as floats, for display only.
  function spotRates() {
    if (!S.spot) return null;
    const r = toNum(S.spot.rate);
    if (!(r > 0)) return null;
    return S.spot.dir === 'ETH_TO_TAC' ? { tacPerEth: r, ethPerTac: 1 / r } : { tacPerEth: 1 / r, ethPerTac: r };
  }
  function impactBps(q) {
    if (!q || !q.best || !S.spot || S.spot.dir !== q.dir) return null;
    const rate = (q.best.amountOut * 10n ** 18n) / q.amountIn;
    if (rate >= S.spot.rate) return 0;
    return Number(((S.spot.rate - rate) * 10000n) / S.spot.rate);
  }
  const minOutOf = (amountOut, bps) => (amountOut * BigInt(10000 - bps)) / 10000n;
  // A quote answers one direction and one amount; anything typed or flipped since asks a new question.
  const quoteIsCurrent = () => {
    const q = S.quote, a = parseUnitsStr(S.amountStr);
    return !!q && !!a && q.dir === dir() && q.amountIn === a;
  };
  const quotePending = () => S.quoting || S.debTimer != null;

  // The pools answer in a second or two; the aggregator probe can take several and usually has
  // no route, so it joins the quote when it answers instead of holding the whole quote back.
  async function doQuote(amt, d) {
    const seq = ++S.quoteSeq;
    S.quoting = true; paintQuote(); paintGo();
    const account = address() || undefined;
    const v = venues();
    const zq = typeof v.quoteZQuoter === 'function'
      ? Promise.race([v.quoteZQuoter({ dir: d, amountIn: amt, account }).then((r) => r || { venue: VENUES.ZQUOTER, status: 'error' }, () => ({ venue: VENUES.ZQUOTER, status: 'error' })), sleep(ZQUOTER_WAIT_MS).then(() => ({ venue: VENUES.ZQUOTER, status: 'timeout' }))])
      : Promise.resolve(null);
    try {
      const result = await v.quoteAll({ dir: d, amountIn: amt, account, includeZQuoter: false, includeV4: false });
      if (S.destroyed || seq !== S.quoteSeq) return;
      result.zquoter = { venue: VENUES.ZQUOTER, status: 'pending' };
      S.quote = result;
    } catch { /* keep the last quote on a transient failure */ }
    finally {
      if (seq === S.quoteSeq) { S.quoting = false; paintQuote(); paintVenues(); paintGo(); }
    }
    refreshGas().then(() => { if (!S.destroyed && seq === S.quoteSeq) { paintQuote(); paintGo(); } });
    const z = await zq;
    if (S.destroyed || seq !== S.quoteSeq || !S.quote || !z) return;
    // Kept for comparison only: the swap is sent through the venues quoteAll ranks, which the
    // aggregator's route is not one of, so it must not become the route the review names.
    S.quote.zquoter = z;
    paintQuote(); paintVenues(); paintGo();
  }
  function scheduleQuote(immediate) {
    clearTimeout(S.debTimer); S.debTimer = null;
    const amt = parseUnitsStr(S.amountStr);
    if (isLimit()) { paintQuote(); paintGo(); return; }
    if (!amt || amt <= 0n) { S.quote = null; S.quoting = false; S.quoteSeq++; paintQuote(); paintVenues(); paintGo(); return; }
    const d = dir();
    const run = () => { S.debTimer = null; doQuote(amt, d); };
    if (immediate) run(); else S.debTimer = setTimeout(run, DEBOUNCE_MS);
  }

  // ── paint ─────────────────────────────────────────────────────────────────
  function paintFrame() {
    $$('[data-act=eside]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.v === S.side)));
    $$('[data-act=emode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.v === S.mode)));
    el.ticket.dataset.side = S.side;
    el.ticket.dataset.mode = S.mode;
    el.limit.hidden = !isLimit();
    el.mode.textContent = isLimit()
      ? (S.side === 'buy' ? 'Name a price. Your ETH rests on the order board until someone sells you TAC at it.' : 'Name a price. Your TAC rests on the order board until someone buys it at that price.')
      : S.side === 'buy'
        ? 'Buy TAC with ETH at the best price across Ethereum venues.'
        : 'Sell TAC for ETH at the best price across Ethereum venues.';
    el.label.textContent = S.side === 'buy' ? 'You spend' : 'You sell';
    el.unit.innerHTML = `${iconFor(inTicker())}${inTicker()}`;
    el.amount.setAttribute('aria-label', `Amount in ${inTicker()}`);
    el.fine.innerHTML = `Settles on Ethereum mainnet from your own wallet. TAC (ERC20) <a href="${ETHERSCAN_TOKEN}" target="_blank" rel="noopener noreferrer">${esc(short(TAC_ERC20))}</a>`;
    paintOpts();
  }
  function paintOpts() {
    if (isLimit()) {
      el.optsSum.innerHTML = `Rests <b>${esc(expiryLabel())}</b> · ${S.partial ? 'partial fills' : 'fills whole'}`;
      const lhtml = `<label class="bm-opt"><span>Expires</span><select data-act="eexp">${EXPIRY_CHOICES.map(([v, l]) => `<option value="${v}"${v === S.expirySecs ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="bm-check"><input type="checkbox" data-act="epartial"${S.partial ? ' checked' : ''}><span>Let it fill in parts — otherwise a taker must take the whole order</span></label>
        <p class="bm-q bm-muted">An expired order stays on the board until you reclaim it; nobody can take it after it expires.</p>`;
      if (el.optsBody.innerHTML !== lhtml) el.optsBody.innerHTML = lhtml;
      return;
    }
    el.optsSum.innerHTML = `Slippage <b>${slipLabel()}</b>`;
    const html = `<label class="bm-opt"><span>Slippage</span><select data-act="eslip">${SLIPPAGE_CHOICES.map(([b, l]) => `<option value="${b}"${b === S.slippageBps ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <p class="bm-q bm-muted">The swap reverts, spending only its network fee, if the price moves against you by more than this before it runs.</p>`;
    if (el.optsBody.innerHTML !== html) el.optsBody.innerHTML = html;
  }
  function paintSpot() {
    const r = spotRates();
    let html = '';
    if (r) {
      const usd = S.ethUsd ? fmtUsd(r.ethPerTac * S.ethUsd) : '';
      html = `<span><b>1 TAC</b> ≈ ${fmtRate(r.ethPerTac)} ETH${usd ? ` <em>${usd}</em>` : ''}</span><span><b>1 ETH</b> ≈ ${fmtRate(r.tacPerEth)} TAC${S.ethUsd ? ` <em>${fmtUsd(S.ethUsd)}</em>` : ''}</span>`;
    } else if (S.spotAt === 0) html = `<span class="bm-muted">Fetching the Ethereum price…</span>`;
    else html = `<span class="bm-muted">No Ethereum price right now.</span>`;
    if (el.spot.innerHTML !== html) el.spot.innerHTML = html;
  }
  function paintBalance() {
    const addr = address();
    let bal = '';
    const chips = [];
    if (!addr) {
      bal = `<button type="button" class="bm-link" data-act="econnect">Connect an Ethereum wallet</button> to see your balance`;
    } else {
      const b = balIn();
      bal = b == null ? 'Balance: checking…' : `Balance: <b>${fmtTok(b, inTicker())}</b> ${inTicker()} <span class="bm-addr" title="${esc(addr)}">· ${esc(short(addr))}</span>`;
      if (b != null && b > 0n) {
        const spendable = S.side === 'buy' ? (b > ethReserve() ? b - ethReserve() : 0n) : b;
        for (const p of [25, 50, 100]) {
          const v = (spendable * BigInt(p)) / 100n;
          if (v > 0n) chips.push(`<button type="button" data-act="echip" data-v="${formatUnitsStr(v, 18, 18)}" title="${p === 100 && S.side === 'buy' ? 'Everything but the ETH the network fee needs' : ''}">${p === 100 ? 'Max' : p + '%'}</button>`);
        }
      }
    }
    if (el.bal.innerHTML !== bal) el.bal.innerHTML = bal;
    const ch = chips.join('');
    if (el.chips.innerHTML !== ch) el.chips.innerHTML = ch;
  }
  // The cross-lane line: what the Bitcoin book last paid per TAC, next to this quote.
  function bitcoinCompare(usdPerTacHere) {
    const m = S.opts.market;
    if (!m || !usdPerTacHere) return '';
    let mark = null, btcUsd = 0;
    try { mark = m.markUnit?.(); btcUsd = m.btcUsd?.() || 0; } catch {}
    if (!(mark > 0) || !(btcUsd > 0)) return '';
    const usdBtc = (mark / 1e8) * btcUsd;
    const diff = ((usdPerTacHere - usdBtc) / usdBtc) * 100;
    const better = S.side === 'buy' ? diff < 0 : diff > 0;
    const word = Math.abs(diff) < 0.5 ? 'about the same as' : `${Math.abs(diff).toFixed(Math.abs(diff) < 10 ? 1 : 0)}% ${diff < 0 ? 'below' : 'above'}`;
    return `<div class="bm-q bm-muted">On Bitcoin the last trade was ${mark.toLocaleString('en-US', { maximumFractionDigits: 2 })} sats per TAC <em>(${fmtUsd(usdBtc)})</em> — this price is ${word} it${Math.abs(diff) >= 0.5 ? (better ? ', in your favour' : '') : ''}.</div>`;
  }
  function quoteView() {
    const q = S.quote;
    if (!q || !q.best || !quoteIsCurrent()) return null;
    const bps = impactBps(q);
    const minOut = minOutOf(q.best.amountOut, S.slippageBps);
    const rateOut = toNum(q.best.amountOut) / toNum(q.amountIn); // out per in
    const ethPerTac = S.side === 'buy' ? 1 / rateOut : rateOut;
    const tacPerEth = S.side === 'buy' ? rateOut : 1 / rateOut;
    const gas = GAS_GUESS[q.dir] + (S.side === 'sell' ? GAS_GUESS.approve : 0n);
    return { q, bps, minOut, ethPerTac, tacPerEth, feeWei: feeEstWei(gas), usdPerTac: S.ethUsd ? ethPerTac * S.ethUsd : null };
  }
  function paintQuote() {
    if (S.busy) return;
    if (isLimit()) return paintLimitQuote();
    const amt = parseUnitsStr(S.amountStr);
    const row = (k, v, cls = '') => `<div class="bm-qr ${cls}"><span>${k}</span><span>${v}</span></div>`;
    let html = '';
    if (!amt || amt <= 0n) { el.quote.innerHTML = ''; return; }
    const v = quoteView();
    if (!v) {
      if (quotePending() && !quoteIsCurrent()) html = `<div class="bm-q bm-muted">Finding the best price…</div>`;
      else if (S.quote && quoteIsCurrent() && !S.quote.best) html = `<div class="bm-q bm-warn">No venue can fill this amount right now.</div>${S.quote.boards?.restingOrders > 0 ? `<div class="bm-q bm-muted">${S.quote.boards.restingOrders} resting order${S.quote.boards.restingOrders === 1 ? '' : 's'} on zSwap's boards may — <a href="${esc(zswapDeepLink({ host: ZSWAP_HOST, dir: dir(), amount: S.amountStr }) || ZSWAP_HOST)}" target="_blank" rel="noopener noreferrer">fill there ↗</a>.</div>` : ''}`;
      else html = `<div class="bm-q bm-warn">Couldn't reach Ethereum to price this — <button type="button" class="bm-link" data-act="erequote">try again</button>.</div>`;
      el.quote.innerHTML = html; return;
    }
    const { q, bps, minOut, ethPerTac, tacPerEth, feeWei, usdPerTac } = v;
    const outT = outTicker();
    const usdOut = S.side === 'buy' ? (usdPerTac ? toNum(q.best.amountOut) * usdPerTac : null) : ethUsdOf(q.best.amountOut);
    html += row('You get', `<b>${fmtTok(q.best.amountOut, outT)} ${outT}</b>${usdOut != null ? ` <em>${fmtUsd(usdOut)}</em>` : ''}${S.quoting ? ' <em class="bm-refreshing">updating…</em>' : ''}`, 'big');
    html += row('At least', `${fmtTok(minOut, outT)} ${outT} <em>after ${slipLabel()} slippage</em>`);
    html += row('Price', `1 TAC = ${fmtRate(ethPerTac)} ETH${usdPerTac ? ` <em>${fmtUsd(usdPerTac)}</em>` : ''} · 1 ETH = ${fmtRate(tacPerEth)} TAC`);
    if (bps != null) {
      const cls = bps >= IMPACT_BLOCK_BPS ? 'bm-bad' : bps >= IMPACT_WARN_BPS ? 'bm-warn' : '';
      html += row('Price impact', `<span class="${cls}">${fmtPct(bps)}</span>`);
    }
    html += row('Route', `${esc(venueLabel(q.best.venue))}${feePct(q.best) != null ? ` <em>${feePct(q.best).toFixed(2)}% fee</em>` : ''}`);
    html += row('Network fee', feeWei != null ? `≈ ${fmtTok(feeWei, 'ETH')} ETH${ethUsdOf(feeWei) != null ? ` <em>${fmtUsd(ethUsdOf(feeWei))}</em>` : ''}` : 'estimating…', 'muted');
    if (q.best.dustIn > 0n) html += `<div class="bm-q bm-note">${fmtTok(q.best.dustIn, inTicker())} ${inTicker()} stays in your wallet — this venue trades in steps of 0.00000001.</div>`;
    if (bps != null && bps >= IMPACT_BLOCK_BPS) {
      html += `<div class="bm-callout">This trade moves the price by ${(bps / 100).toFixed(1)}%. A smaller amount, or several, would get a better price.
        <label class="bm-check"><input type="checkbox" data-act="eack"${S.ackImpact ? ' checked' : ''}><span>I understand I'm trading well off the market price</span></label></div>`;
    } else if (bps != null && bps >= IMPACT_WARN_BPS) {
      html += `<div class="bm-q bm-note">A large trade for this pool — splitting it would get a better average price.</div>`;
    }
    const z = q.zquoter;
    if (z && z.status === 'ok' && z.amountOut > q.best.amountOut) {
      const zl = zswapDeepLink({ host: ZSWAP_HOST, dir: dir(), amount: S.amountStr || undefined }) || ZSWAP_HOST;
      html += `<div class="bm-q bm-note">zQuoter quotes ${fmtTok(z.amountOut, outT)} ${outT} for this — more than the routes this page sends through. <a href="${esc(zl)}" target="_blank" rel="noopener noreferrer">Fill it on zSwap ↗</a></div>`;
    }
    html += bitcoinCompare(usdPerTac);
    el.quote.innerHTML = html;
  }
  function paintVenues() {
    if (isLimit()) return paintBook();
    const q = S.quote;
    const r = spotRates();
    const T = outTicker();
    const rowOf = (label, out, fee, best, why) => `<div class="bm-vrow${best ? ' best' : ''}" title="${esc(why)}"><span class="v">${best ? '<i class="bm-tag best">best</i>' : ''}${esc(label)}</span><span class="o">${out}</span><span class="f">${fee}</span></div>`;
    const amt = parseUnitsStr(S.amountStr);
    let rows = '';
    const head = `<div class="bm-book-head"><span>Venue</span><span>${amt && amt > 0n ? `You'd get <em>${T}</em>` : 'Price'}</span><span>Fee</span></div>`;
    if (q && amt && amt > 0n) {
      const ranked = q.ranked || [];
      const bestVenue = q.best?.venue;
      const seen = new Set();
      for (const v of ranked) {
        seen.add(v.venue);
        rows += rowOf(venueLabel(v.venue), `${fmtTok(v.amountOut, T)}`, feePct(v) != null ? `${feePct(v).toFixed(2)}%` : '—', v.venue === bestVenue, venueWhy(v.venue));
      }
      for (const v of [VENUES.PRECISION, VENUES.TACIT_AMM, VENUES.ZQUOTER]) {
        if (seen.has(v)) continue;
        const st = v === VENUES.ZQUOTER ? q.zquoter?.status : null;
        if (st === 'ok' && q.zquoter.amountOut > 0n) {
          const zl = zswapDeepLink({ host: ZSWAP_HOST, dir: q.dir, amount: S.amountStr || undefined }) || ZSWAP_HOST;
          rows += rowOf(venueLabel(v), `${fmtTok(q.zquoter.amountOut, T)} <a href="${esc(zl)}" target="_blank" rel="noopener noreferrer">fill on zSwap ↗</a>`, feePct(q.zquoter) != null ? `${feePct(q.zquoter).toFixed(2)}%` : '—', false, `${venueWhy(v)} This page can't send through it; zSwap can.`);
          continue;
        }
        const note = st === 'pending' ? 'checking…' : st === 'timeout' ? 'slow to answer' : 'no route';
        rows += rowOf(venueLabel(v), `<em>${note}</em>`, '', false, venueWhy(v));
      }
      const resting = q.boards?.restingOrders || 0;
      const link = resting > 0 ? zswapDeepLink({ host: ZSWAP_HOST, dir: q.dir, amount: S.amountStr || undefined }) : null;
      rows += rowOf('Order boards', resting > 0 ? (link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${resting} resting · fill on zSwap ↗</a>` : `${resting} resting`) : '<em>no resting orders</em>', '', false, 'Limit orders resting on zSwap boards. This page quotes them but fills them on zSwap.');
    } else if (r) {
      rows += rowOf(venueLabel(S.spot.venue), `1 ETH ≈ ${fmtRate(r.tacPerEth)} TAC`, '', true, venueWhy(S.spot.venue));
      rows += `<div class="bm-empty">Enter an amount to compare every venue.</div>`;
    } else {
      rows += `<div class="bm-empty">${S.spotAt === 0 ? 'Reading Ethereum venues…' : 'No venue is quoting right now.'}</div>`;
    }
    const note = `<div class="bm-book-note"><span>One venue fills the whole trade — the best of those this page sends through.</span><span>Prices move block to block; the review re-checks them.</span></div>`;
    const html = head + rows + note;
    if (el.venues.__html !== html) { el.venues.innerHTML = html; el.venues.__html = html; }
  }
  function paintGo() {
    if (S.busy) return;
    if (isLimit()) return paintGoLimit();
    const set = (t, on, kind = '') => { el.go.textContent = t; el.go.disabled = !on; el.go.dataset.kind = kind; };
    const amt = parseUnitsStr(S.amountStr);
    if (!amt || amt <= 0n) return set('Enter an amount', false);
    if (!address()) return set('Connect wallet', true, 'connect');
    const b = balIn();
    if (b != null && amt > b) return set(`Not enough ${inTicker()}`, false);
    if (!quoteIsCurrent()) return set(quotePending() ? 'Finding the best price…' : 'No price right now', false);
    if (!S.quote.best) return set('No price right now', false);
    if (S.side === 'buy' && S.ethBal != null && S.gasPrice && amt + feeEstWei(GAS_GUESS.ETH_TO_TAC) > S.ethBal) return set('Not enough ETH for the network fee', false);
    if (S.side === 'sell' && S.ethBal != null && S.gasPrice && S.ethBal < feeEstWei(GAS_GUESS.TAC_TO_ETH)) return set('Not enough ETH for the network fee', false);
    const bps = impactBps(S.quote);
    if (bps != null && bps >= IMPACT_BLOCK_BPS && !S.ackImpact) return set('Confirm the price impact above', false);
    return set(S.side === 'buy' ? 'Review buy' : 'Review sell', true, 'review');
  }
  function paintAll() { if (S.destroyed) return; paintFrame(); paintSpot(); paintBalance(); paintLimitInputs(); paintQuote(); paintVenues(); paintGo(); paintOrders(); }

  // ── review + execute ──────────────────────────────────────────────────────
  function modal() {
    const wrap = document.createElement('div');
    wrap.className = 'bm-modal';
    wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true');
    wrap.innerHTML = `<div class="bm-card" data-side="${S.side}"><div class="bm-mbody"></div><div class="bm-mfoot"></div></div>`;
    document.body.appendChild(wrap);
    const body = wrap.querySelector('.bm-mbody'), foot = wrap.querySelector('.bm-mfoot');
    let onKey = null, escLocked = false;
    const openedAt = Date.now();
    const prevFocus = document.activeElement;
    return {
      body, foot,
      set(html) { body.innerHTML = html; },
      buttons(btns) {
        foot.innerHTML = btns.map((b, i) => `<button type="button" data-i="${i}" class="${b.primary ? 'bm-go' : ''}"${b.disabled ? ' disabled' : ''}>${esc(b.label)}</button>`).join('');
        foot.querySelectorAll('button').forEach((n) => {
          n.onkeydown = (e) => { if (e.repeat) e.preventDefault(); };
          n.onclick = () => {
            if (n.classList.contains('bm-go') && Date.now() - openedAt < CONFIRM_GRACE_MS) return;
            if (btns[+n.dataset.i].once !== false) {
              foot.querySelectorAll('button').forEach((x) => { x.disabled = true; });
              if (n.classList.contains('bm-go')) n.textContent = 'Working…';
            }
            btns[+n.dataset.i].onClick();
          };
        });
        foot.querySelector('.bm-go')?.focus();
      },
      close() {
        if (onKey) document.removeEventListener('keydown', onKey);
        wrap.remove();
        // Hand the keyboard back to what had it (the amount box), not to the page body.
        try { if (prevFocus && prevFocus.isConnected) prevFocus.focus({ preventScroll: true }); } catch {}
      },
      onEscape(fn) { onKey = (e) => { if (e.key === 'Escape' && !escLocked) fn(); }; document.addEventListener('keydown', onKey); },
      lockEscape() { escLocked = true; },
      unlockEscape() { escLocked = false; },
    };
  }
  const stepsHtml = (steps) => `<ol class="bm-steps">${steps.map((s) => `<li class="${s.status}"><span class="st">${{ queued: '○', working: '◐', waiting: '◔', done: '✓', failed: '✕', skipped: '–' }[s.status] || '○'}</span><span class="lb">${s.label}${s.note ? `<em>${esc(s.note)}</em>` : ''}${s.hash ? ` <a href="${esc(txUrl(s.hash))}" target="_blank" rel="noopener">tx</a>` : ''}</span></li>`).join('')}</ol>`;
  const row = (k, v) => `<div class="bm-qr"><span>${k}</span><span>${v}</span></div>`;

  async function connect() {
    el.go.disabled = true; el.go.textContent = 'Connecting…';
    try {
      await S.opts.connect();
      await refreshBalances();
      refreshGas().then(() => { if (!S.destroyed) { paintBalance(); paintGo(); } });
      scheduleQuote(true);
      refreshOrders();
    } catch (e) {
      notify(friendlyEthError(e), 'error');
    } finally { paintBalance(); paintGo(); }
  }

  async function review() {
    // The page behind a dialog is still reachable by keyboard; one review at a time.
    if (S.busy || S.destroyed || document.querySelector('.bm-modal')) return;
    if (el.go.dataset.kind === 'connect') return connect();
    if (isLimit()) return reviewLimit();
    const v = quoteView();
    const amt = parseUnitsStr(S.amountStr);
    if (!v || !amt) return;
    if (!address()) return connect();
    const { q, bps, minOut, ethPerTac, tacPerEth, feeWei, usdPerTac } = v;
    const outT = outTicker(), inT = inTicker();
    const md = modal();
    md.onEscape(() => md.close());
    const needsApproval = S.side === 'sell';
    const usdIn = S.side === 'buy' ? ethUsdOf(amt) : (usdPerTac ? toNum(amt) * usdPerTac : null);
    md.set(`<h2>${S.side === 'buy' ? 'Buy' : 'Sell'} ${S.side === 'buy' ? fmtTok(q.best.amountOut, 'TAC') : fmtTok(amt, 'TAC')} TAC</h2>
      ${row(S.side === 'buy' ? 'You pay' : 'You sell', `<b>${fmtTok(amt, inT)} ${inT}</b>${usdIn != null ? ` <em>${fmtUsd(usdIn)}</em>` : ''}`)}
      ${row('You get', `≈ ${fmtTok(q.best.amountOut, outT)} ${outT}`)}
      ${row('At least', `<b>${fmtTok(minOut, outT)} ${outT}</b> <em>or the swap reverts</em>`)}
      ${row('Price', `1 TAC = ${fmtRate(ethPerTac)} ETH · 1 ETH = ${fmtRate(tacPerEth)} TAC`)}
      ${bps != null ? row('Price impact', fmtPct(bps)) : ''}
      ${row('Route', `${esc(venueLabel(q.best.venue))} on Ethereum`)}
      ${row('Network fee', feeWei != null ? `≈ ${fmtTok(feeWei, 'ETH')} ETH${ethUsdOf(feeWei) != null ? ` <em>${fmtUsd(ethUsdOf(feeWei))}</em>` : ''}${needsApproval ? ' <em>(two transactions the first time)</em>' : ''}` : 'shown in your wallet')}
      <p class="bm-q bm-muted">The price is checked again right before sending. If it has moved so you'd get less than the figure above, you'll be asked first.</p>
      ${stepsHtml([...(needsApproval ? [{ status: 'queued', label: 'Allow the venue to take your TAC', note: 'skipped if already allowed' }] : []), { status: 'queued', label: 'Confirm in your wallet' }, { status: 'queued', label: 'Confirming on Ethereum' }])}`);
    md.buttons([{ label: 'Cancel', onClick: () => md.close() }, { label: S.side === 'buy' ? 'Buy now' : 'Sell now', primary: true, onClick: () => run(md, { amt, dir: q.dir, reviewed: q.best, minOut, side: S.side }) }]);
  }

  async function waitForReceipt(hash) {
    const start = Date.now();
    for (;;) {
      let r = null;
      try { r = await rpc().receipt(hash); } catch {}
      if (r) return r;
      if (Date.now() - start > RECEIPT_TIMEOUT_MS) throw Object.assign(new Error('Still waiting for confirmation. The swap may yet go through, so check the transaction on Etherscan before trying again.'), { pending: true });
      await sleep(RECEIPT_POLL_MS);
    }
  }
  // TAC paid to `account` in this receipt, from the token's Transfer logs.
  function tacReceived(receipt, account) {
    let total = 0n;
    const me = String(account).toLowerCase().replace(/^0x/, '').padStart(64, '0');
    for (const log of receipt?.logs || []) {
      if (String(log.address).toLowerCase() !== TAC_ERC20.toLowerCase()) continue;
      if (!log.topics || log.topics[0] !== ERC20_TRANSFER_TOPIC || log.topics.length < 3) continue;
      if (String(log.topics[2]).toLowerCase().replace(/^0x/, '') !== me) continue;
      try { total += BigInt(log.data); } catch {}
    }
    return total;
  }
  async function ensureAllowance(built, addr, step, paint) {
    if (!built.approval) { if (step && step.status === 'queued') { step.status = 'skipped'; step.note = 'not needed for this route'; paint(); } return; }
    if (step.status === 'done' && step.spender === built.approval.spender) return;
    step.spender = built.approval.spender;
    step.status = 'working'; step.note = 'checking what\'s already allowed'; paint();
    const allowance = decUint256(await rpc().call(built.approval.token, encErc20Allowance(addr, built.approval.spender)));
    if (allowance >= built.approval.amount) { step.status = 'skipped'; step.note = 'already allowed'; paint(); return; }
    step.note = 'confirm the allowance in your wallet'; paint();
    const hash = await S.opts.sendTx({ from: addr, to: built.approval.token, data: encErc20Approve(built.approval.spender, built.approval.amount) });
    step.status = 'waiting'; step.note = 'waiting for it to confirm'; step.hash = hash; paint();
    const r = await waitForReceipt(hash);
    if (r && r.status !== '0x1') throw new Error('The allowance transaction reverted.');
    step.status = 'done'; step.note = ''; paint();
  }

  // The reviewed floor (`minOut`) is what runs: a fresh quote that still clears it is sent
  // with that same floor; one that can't asks the user before anything is signed.
  async function run(md, { amt, dir: d, reviewed, minOut, side }) {
    const addr = address();
    if (!addr) { md.close(); return; }
    if (S.busy) { md.set('<h2>Another swap is still running</h2><p class="bm-q">Wait for it to finish, then try again.</p>'); md.buttons([{ label: 'Close', primary: true, onClick: () => md.close() }]); return; }
    S.busy = true; el.go.disabled = true; el.go.textContent = 'Working…';
    md.lockEscape();
    const outT = side === 'buy' ? 'TAC' : 'ETH';
    const approveStep = side === 'sell' ? { status: 'queued', label: 'Allow the venue to take your TAC' } : null;
    const signStep = { status: 'queued', label: 'Confirm in your wallet' };
    const mineStep = { status: 'queued', label: 'Confirming on Ethereum' };
    const steps = [...(approveStep ? [approveStep] : []), signStep, mineStep];
    const title = side === 'buy' ? 'Buying…' : 'Selling…';
    const paint = () => md.set(`<h2>${title}</h2>${stepsHtml(steps)}`);
    md.buttons([]);
    paint();
    let err = null, hash = null, receipt = null, quoteUsed = reviewed, minUsed = minOut;
    try {
      let built = venues().build({ quote: reviewed, dir: d, account: addr, slippageBps: S.slippageBps, minOut });
      await ensureAllowance(built, addr, approveStep, paint);

      signStep.status = 'working'; signStep.note = 're-checking the price'; paint();
      const fresh = await venues().quoteAll({ dir: d, amountIn: amt, account: addr, includeZQuoter: false, includeV4: false });
      if (!fresh.best) throw new Error('No venue can fill this amount right now — nothing was sent.');
      if (fresh.best.amountOut < minOut) {
        const newMin = minOutOf(fresh.best.amountOut, S.slippageBps);
        const accepted = await new Promise((resolve) => {
          md.set(`<h2>The price moved</h2>
            ${row('You were shown', `≈ ${fmtTok(reviewed.amountOut, outT)} ${outT} <em>at least ${fmtTok(minOut, outT)}</em>`)}
            ${row('It is now', `<b>≈ ${fmtTok(fresh.best.amountOut, outT)} ${outT}</b> <em>at least ${fmtTok(newMin, outT)}</em>`)}
            <p class="bm-q bm-muted">${approveStep?.hash ? 'Your allowance went through; the swap itself has not been sent.' : 'Nothing has been sent.'} Continue at the new price, or stop here.</p>`);
          md.buttons([{ label: 'Stop — send nothing', onClick: () => resolve(false) }, { label: 'Continue at the new price', primary: true, onClick: () => resolve(true) }]);
        });
        if (!accepted) {
          S.quote = fresh; S.busy = false; paintAll();
          md.unlockEscape();
          md.set(`<h2>${approveStep?.hash ? 'Swap not sent' : 'Nothing sent'}</h2><p class="bm-q">The quote on the page has been refreshed.</p>`);
          md.buttons([{ label: 'Done', primary: true, onClick: () => md.close() }]);
          return;
        }
        quoteUsed = fresh.best; minUsed = newMin;
        paint();
      } else {
        quoteUsed = fresh.best;
      }
      built = venues().build({ quote: quoteUsed, dir: d, account: addr, slippageBps: S.slippageBps, minOut: minUsed });
      // The winning venue may have changed between the two quotes; the allowance follows it.
      if (approveStep) await ensureAllowance(built, addr, approveStep, paint);

      signStep.status = 'working'; signStep.note = 'simulating'; paint();
      const valueHex = built.value && built.value > 0n ? hex(built.value) : undefined;
      try { await rpc().call(built.to, built.data, 'latest', { from: addr, value: valueHex }); }
      catch (simErr) {
        const reason = decodeRevertReason(simErr);
        if (/insufficient funds/i.test(String(simErr?.message || ''))) throw new Error('insufficient funds');
        throw new Error(reason ? `It would fail: ${reason}` : 'This swap would fail right now — nothing was sent. Quote again or allow more slippage.');
      }
      signStep.note = 'confirm in your wallet'; paint();
      hash = await S.opts.sendTx({ from: addr, to: built.to, data: built.data, value: valueHex });
      signStep.status = 'done'; signStep.note = ''; signStep.hash = hash;
      mineStep.status = 'waiting'; mineStep.note = 'usually under a minute'; paint();
      receipt = await waitForReceipt(hash);
      if (receipt && receipt.status !== '0x1') throw new Error('The swap reverted on Ethereum — your funds stayed where they were, only the network fee was spent.');
      mineStep.status = 'done'; mineStep.note = '';
    } catch (e) {
      err = e;
      const s = steps.find((x) => x.status === 'working' || x.status === 'waiting') || signStep;
      s.status = e?.pending ? 'waiting' : 'failed'; s.note = friendlyEthError(e);
      for (const x of steps) if (x.status === 'queued') x.status = 'skipped';
    }
    S.busy = false;
    md.unlockEscape();
    if (err) {
      md.set(`<h2>${err?.pending ? 'Still confirming' : hash ? 'Swap failed' : approveStep?.hash ? 'Swap not sent' : 'Nothing sent'}</h2><p class="bm-q">${esc(friendlyEthError(err))}${err?.pending && hash ? ` <a href="${esc(txUrl(hash))}" target="_blank" rel="noopener noreferrer">View on Etherscan ↗</a>` : ''}</p>${stepsHtml(steps)}`);
      md.buttons([{ label: 'Done', primary: true, onClick: () => md.close() }]);
      if (!isUserRejection(err)) notify(friendlyEthError(err), 'error');
      refreshBalances(); scheduleQuote(true); paintGo();
      return;
    }
    const got = side === 'buy' ? tacReceived(receipt, addr) : null;
    const before = side === 'sell' ? S.ethBal : null;
    S.amountStr = ''; el.amount.value = ''; S.quote = null; S.ackImpact = false;
    await refreshBalances();
    const ethDelta = side === 'sell' && before != null && S.ethBal != null ? S.ethBal - before : null;
    const headline = side === 'buy'
      ? `Bought ${fmtTok(got > 0n ? got : quoteUsed.amountOut, 'TAC')} TAC`
      : `Sold ${fmtTok(amt, 'TAC')} TAC`;
    const detail = side === 'buy'
      ? `${got > 0n ? 'It' : 'About that much'} is in your Ethereum wallet now.`
      : (ethDelta != null && ethDelta > 0n ? `Your ETH balance rose by about ${fmtTok(ethDelta, 'ETH')} ETH after the network fee.` : `About ${fmtTok(quoteUsed.amountOut, 'ETH')} ETH is in your Ethereum wallet now.`);
    md.set(`<h2>${headline}</h2><p class="bm-q">${detail} <a href="${esc(txUrl(hash))}" target="_blank" rel="noopener noreferrer">View on Etherscan ↗</a></p>${stepsHtml(steps)}`);
    md.buttons([{ label: 'Done', primary: true, onClick: () => md.close() }]);
    notify(headline, 'ok');
    paintAll();
  }

  // ── limit orders ──────────────────────────────────────────────────────────
  // Resting orders on zSwap's Swapboard (evm-limit-orders.js). Everything below is the ticket's
  // Limit mode, the order board it reads, and the "Your open orders" panel that tracks them.
  const isLimit = () => S.mode === 'limit';
  const limitPrice = () => parseUnitsStr(S.priceStr);
  const marketEthPerTac = () => { const r = spotRates(); return r ? r.ethPerTac : null; };
  const plainNum = (n) => (n > 0 && Number.isFinite(n) ? Number(n.toPrecision(4)).toFixed(14).replace(/0+$/, '').replace(/\.$/, '') : '');
  const fmtPriceE18 = (p) => formatUnitsStr(p, 18, 10) || '0';
  const expiryLabel = () => (EXPIRY_CHOICES.find(([v]) => v === S.expirySecs) || [0, '7 days'])[1];
  // positive bps = better for you than the market; null when there is no market to compare to
  function limitView() {
    const amt = parseUnitsStr(S.amountStr), p = limitPrice();
    if (!amt || amt <= 0n || !p || p <= 0n) return null;
    const legs = legsFromPrice({ side: S.side, amount: amt, priceE18: p });
    if (legs.want <= 0n) return null;
    const m = marketEthPerTac();
    let diffBps = null;
    if (m) { const pf = toNum(p); if (pf > 0) diffBps = Math.round(((S.side === 'sell' ? pf / m : m / pf) - 1) * 10000); }
    return { amt, p, legs, diffBps };
  }
  const worseThanMarket = (v) => !!v && v.diffBps != null && v.diffBps <= -LIMIT_WORSE_BPS;
  const sideOfOrder = (o) => (o.kind === 'sell' ? 'sell' : 'buy');
  const spanLeft = (secs) => {
    if (secs <= 0) return 'expired';
    const d = Math.floor(secs / 86400), h = Math.floor((secs % 86400) / 3600), m = Math.floor((secs % 3600) / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${Math.max(1, m)}m`;
  };
  const nowSecs = () => Math.floor(Date.now() / 1000);
  const isExpired = (o) => o.expiry > 0n && BigInt(nowSecs()) > o.expiry;
  const orderTitle = (o) => (o.kind === 'sell'
    ? `Sell ${fmtTok(o.tac, 'TAC')} TAC`
    : `Buy ${fmtTok(o.tac, 'TAC')} TAC`);

  function paintLimitInputs() {
    if (!isLimit()) return;
    const m = marketEthPerTac();
    if (!S.priceStr && !S.priceTouched && m) { S.priceStr = plainNum(m); el.price.value = S.priceStr; }
    const steps = S.side === 'sell' ? [1, 5, 10] : [-1, -5, -10];
    const chips = m
      ? [`<button type="button" data-act="eprice" data-v="${plainNum(m)}">Market</button>`,
        ...steps.map((s) => `<button type="button" data-act="eprice" data-v="${plainNum(m * (1 + s / 100))}">${s > 0 ? '+' : '−'}${Math.abs(s)}%</button>`)].join('')
      : '';
    if (el.priceChips.innerHTML !== chips) el.priceChips.innerHTML = chips;
    const v = limitView();
    let hint = '';
    if (m) {
      hint = `Market ≈ ${fmtRate(m)} ETH per TAC`;
      if (v && v.diffBps != null) {
        const a = Math.abs(v.diffBps) / 100;
        hint += ` · yours is <b class="${v.diffBps >= 0 ? 'bm-good' : 'bm-warn'}">${a < 0.05 ? 'at market' : `${a.toFixed(a < 10 ? 1 : 0)}% ${v.diffBps >= 0 ? 'better' : 'worse'}`}</b>`;
      }
    } else hint = 'No market price to compare with right now.';
    if (el.priceHint.innerHTML !== hint) el.priceHint.innerHTML = hint;
  }

  function paintLimitQuote() {
    const v = limitView();
    const row = (k, val, cls = '') => `<div class="bm-qr ${cls}"><span>${k}</span><span>${val}</span></div>`;
    if (!v) { el.quote.innerHTML = ''; return; }
    const sell = S.side === 'sell';
    const { amt, p, legs, diffBps } = v;
    const usdPerTac = S.ethUsd ? toNum(p) * S.ethUsd : null;
    let html = '';
    html += row(sell ? 'You get, once filled' : 'You get, once filled', `<b>${fmtTok(legs.want, sell ? 'ETH' : 'TAC')} ${sell ? 'ETH' : 'TAC'}</b>${sell && ethUsdOf(legs.want) != null ? ` <em>${fmtUsd(ethUsdOf(legs.want))}</em>` : ''}`, 'big');
    html += row('Price', `1 TAC = ${fmtPriceE18(p)} ETH${usdPerTac ? ` <em>${fmtUsd(usdPerTac)}</em>` : ''}`);
    html += row('Locked until filled', `${fmtTok(amt, inTicker())} ${inTicker()} <em>returns when you cancel</em>`);
    html += row('Rests for', esc(expiryLabel()) + (S.partial ? ' <em>partial fills on</em>' : ' <em>fills whole</em>'), 'muted');
    const fee = feeEstWei(LIMIT_GAS_GUESS + (sell ? GAS_GUESS.approve : 0n));
    html += row('Network fee', fee != null ? `≈ ${fmtTok(fee, 'ETH')} ETH${ethUsdOf(fee) != null ? ` <em>${fmtUsd(ethUsdOf(fee))}</em>` : ''}` : 'estimating…', 'muted');
    if (worseThanMarket(v)) {
      html += `<div class="bm-callout">At this price anyone can take your ${sell ? 'TAC' : 'ETH'} straight away, and you'd get ${(Math.abs(diffBps) / 100).toFixed(1)}% less than a Market ${sell ? 'sell' : 'buy'} pays. Move the price, or use Market.
        <label class="bm-check"><input type="checkbox" data-act="elack"${S.ackLimit ? ' checked' : ''}><span>Place it at this price anyway</span></label></div>`;
    } else if (diffBps != null && diffBps >= 2000) {
      html += `<div class="bm-q bm-note">This price is far from the market, so the order may rest a long time without filling.</div>`;
    }
    if (sell) html += `<div class="bm-q bm-muted">The buyer pays in WETH (wrapped ETH, 1:1 with ETH) — unwrap it any time.</div>`;
    el.quote.innerHTML = html;
  }

  function paintGoLimit() {
    const set = (t, on, kind = '') => { el.go.textContent = t; el.go.disabled = !on; el.go.dataset.kind = kind; };
    const amt = parseUnitsStr(S.amountStr);
    if (!amt || amt <= 0n) return set('Enter an amount', false);
    const p = limitPrice();
    if (!p || p <= 0n) return set('Set a limit price', false);
    const v = limitView();
    if (!v) return set('Amount or price too small', false);
    if (!address()) return set('Connect wallet', true, 'connect');
    const b = balIn();
    if (b != null && amt > b) return set(`Not enough ${inTicker()}`, false);
    if (S.side === 'buy' && S.ethBal != null && S.gasPrice && amt + feeEstWei(LIMIT_GAS_GUESS) > S.ethBal) return set('Not enough ETH for the network fee', false);
    if (worseThanMarket(v) && !S.ackLimit) return set('Confirm the price above', false);
    return set(S.side === 'buy' ? 'Review limit buy' : 'Review limit sell', true, 'review');
  }

  // The order board: every live TAC/ETH order, asks over bids, with the market between them.
  function visibleBook() {
    const me = (address() || '').toLowerCase();
    const live = S.orders.book.filter((o) => (o.counterparty.toLowerCase() === '0x' + '0'.repeat(40) || o.maker.toLowerCase() === me) && (!isExpired(o) || o.maker.toLowerCase() === me));
    const cmp = (a, b) => (a.priceE18 === b.priceE18 ? 0 : a.priceE18 < b.priceE18 ? -1 : 1);
    return { asks: live.filter((o) => o.kind === 'sell').sort(cmp), bids: live.filter((o) => o.kind === 'buy').sort((a, b) => -cmp(a, b)), me };
  }
  function paintBook() {
    const T = S.orders;
    const head = `<div class="bm-book-head lim"><span>Price <em>ETH</em></span><span>Size <em>TAC</em></span><span>Total <em>ETH</em></span><span></span></div>`;
    let html = head;
    if (!T.loaded) html += `<div class="bm-empty">${T.failed ? `Couldn't read the order board — <button type="button" class="bm-link" data-act="eorefresh">try again</button>.` : 'Reading the order board…'}</div>`;
    else {
      const { asks, bids, me } = visibleBook();
      const line = (o) => `<div class="bm-vrow ${o.kind === 'sell' ? 'ask' : 'bid'}${o.maker.toLowerCase() === me ? ' mine' : ''}"><span class="v">${fmtPriceE18(o.priceE18)}${o.maker.toLowerCase() === me ? ' <i class="bm-tag">yours</i>' : ''}</span><span class="o">${fmtTok(o.tac, 'TAC')}</span><span class="f">${fmtTok(o.eth, 'ETH')}</span><span class="x">${canFill(o) ? `<button type="button" class="bm-fillbtn" data-act="efill" data-id="${esc(String(o.id))}" title="${o.kind === 'sell' ? 'Buy TAC from this order' : 'Sell TAC into this order'}">${o.kind === 'sell' ? 'Buy' : 'Sell'}</button>` : ''}</span></div>`;
      const sub = (label, dirKey) => {
        const link = zswapDeepLink({ host: ZSWAP_HOST, dir: dirKey });
        return `<div class="bm-book-sub"><span>${label}</span>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer" title="The same board, on zSwap">open on zSwap ↗</a>` : ''}</div>`;
      };
      html += sub('Selling TAC', 'ETH_TO_TAC');
      html += asks.length ? asks.slice(0, BOOK_ROWS).reverse().map(line).join('') : '<div class="bm-empty">No one is selling TAC at a set price.</div>';
      const m = marketEthPerTac();
      html += `<div class="bm-book-mid">${m ? `Market ≈ ${fmtRate(m)} ETH per TAC` : 'No market price'}</div>`;
      html += sub('Buying TAC', 'TAC_TO_ETH');
      html += bids.length ? bids.slice(0, BOOK_ROWS).map(line).join('') : '<div class="bm-empty">No one is bidding for TAC at a set price.</div>';
    }
    html += `<div class="bm-book-note"><span>Orders rest on the Swapboard, zSwap's order board, so zSwap's users see yours and you see theirs.</span><span>Resting orders aren't matched against the pools: anyone fills yours at your price.</span></div>`;
    if (el.venues.__html !== html) { el.venues.innerHTML = html; el.venues.__html = html; }
  }

  function paintOrders() {
    const T = S.orders, addr = address();
    const show = isLimit() || T.mine.length > 0 || S.closed.length > 0;
    el.orders.hidden = !show;
    if (!show) return;
    let html = `<div class="bm-orders-head"><h3>Your open orders</h3><span class="bm-muted">${addr ? (T.loaded ? `${T.mine.length} open` : 'checking…') : ''}</span></div>`;
    if (!addr) html += `<div class="bm-empty"><button type="button" class="bm-link" data-act="econnect">Connect an Ethereum wallet</button> to see and manage your limit orders.</div>`;
    else if (!T.loaded) html += `<div class="bm-empty">${T.failed ? `Couldn't read your orders — <button type="button" class="bm-link" data-act="eorefresh">try again</button>.` : 'Reading your orders…'}</div>`;
    else if (!T.mine.length) html += `<div class="bm-empty">No open orders. Set a price above and your order rests here until someone fills it.</div>`;
    else {
      html += T.mine.map((o) => {
        const exp = isExpired(o);
        const left = o.expiry > 0n ? spanLeft(Number(o.expiry) - nowSecs()) : null;
        const got = o.filled > 0 ? `${(o.filled / 100).toFixed(o.filled < 1000 ? 1 : 0)}% filled` : 'not filled yet';
        const pending = S.cancelling.has(String(o.id));
        const getTxt = o.kind === 'sell' ? `${fmtTok(o.eth, 'ETH')} ETH <em>(as WETH)</em> to come` : `${fmtTok(o.tac, 'TAC')} TAC to come`;
        return `<div class="bm-ord${exp ? ' expired' : ''}" data-id="${esc(String(o.id))}">
          <div class="bm-ord-main">
            <div class="bm-ord-title"><b class="bm-kind ${o.kind}">${o.kind === 'sell' ? 'Sell' : 'Buy'}</b> ${esc(orderTitle(o).replace(/^(Sell|Buy) /, ''))} <em>at ${fmtPriceE18(o.priceE18)} ETH</em></div>
            <div class="bm-ord-sub">${getTxt} · ${got}${o.partial ? '' : ' · fills whole'} · ${exp ? '<b class="bm-warn">expired</b>' : left ? `${left} left` : 'until cancelled'}</div>
            ${o.filled > 0 ? `<span class="bm-bar"><i style="width:${Math.min(100, o.filled / 100)}%"></i></span>` : ''}
          </div>
          <button type="button" class="bm-ord-x" data-act="ecancel" data-id="${esc(String(o.id))}"${pending || S.busy ? ' disabled' : ''}>${pending ? 'Cancelling…' : exp ? 'Reclaim' : 'Cancel'}</button>
        </div>`;
      }).join('');
    }
    if (addr && S.closed.length) {
      html += `<div class="bm-orders-sub">Recently closed</div>` + S.closed.map((c) => `<div class="bm-ord closed"><div class="bm-ord-main"><div class="bm-ord-title"><b class="bm-kind ${c.kind}">${c.kind === 'sell' ? 'Sell' : 'Buy'}</b> ${fmtTok(BigInt(c.tac), 'TAC')} TAC <em>at ${fmtPriceE18(BigInt(c.priceE18))} ETH</em></div><div class="bm-ord-sub">${c.how === 'cancelled' ? 'Cancelled by you — the escrow came back to your wallet' : 'Closed — filled, or cancelled from another device'}</div></div></div>`).join('');
    }
    if (el.orders.__html !== html) { el.orders.innerHTML = html; el.orders.__html = html; }
  }

  // Orders this wallet has had live are remembered, so one that leaves the board is reported
  // as closed instead of just vanishing.
  const ledger = () => { const l = LS.get(LIMIT_KEY, {}); return l && typeof l === 'object' ? l : {}; };
  function trackClosed(me, mine, lowId) {
    if (!me) { S.closed = []; return; }
    const all = ledger();
    const mem = all[me] || { seen: {}, cancelled: [], closed: [] };
    const liveIds = new Set(mine.map((o) => String(o.id)));
    for (const [id, o] of Object.entries(mem.seen)) {
      if (liveIds.has(id) || Number(id) < lowId) continue;
      mem.closed.unshift({ ...o, id, how: mem.cancelled.includes(id) ? 'cancelled' : 'closed' });
      delete mem.seen[id];
    }
    for (const o of mine) mem.seen[String(o.id)] = { kind: o.kind, tac: o.tac.toString(), eth: o.eth.toString(), priceE18: o.priceE18.toString() };
    mem.closed = mem.closed.slice(0, CLOSED_KEEP);
    mem.cancelled = mem.cancelled.slice(-40);
    all[me] = mem; LS.set(LIMIT_KEY, all);
    S.closed = mem.closed;
  }
  function noteCancelled(me, id) {
    const all = ledger();
    const mem = all[me] || { seen: {}, cancelled: [], closed: [] };
    mem.cancelled.push(String(id)); all[me] = mem; LS.set(LIMIT_KEY, all);
  }

  let ordersJob = null;
  function refreshOrders() {
    if (S.destroyed) return Promise.resolve();
    if (ordersJob) return ordersJob;
    const ethCall = (to, data) => rpc().call(to, data);
    const WINDOW = 400;
    ordersJob = (async () => {
      try {
        const r = await readTacOrders({ ethCall, window: WINDOW, chunk: 200, maker: (address() || '').toLowerCase() });
        if (S.destroyed) return;
        const me = (address() || '').toLowerCase();
        const mine = me ? r.rows.filter((o) => o.maker.toLowerCase() === me) : [];
        await Promise.all(mine.slice(0, 12).map(async (o) => { o.filled = filledBps(await readInitial({ ethCall, id: o.id }), o.aB); }));
        for (const o of mine) if (o.filled == null) o.filled = 0;
        S.orders = { mine, book: r.rows, total: r.total, loaded: true, failed: false, truncated: r.truncated, at: Date.now() };
        trackClosed(me, mine, Math.max(0, r.total - WINDOW));
      } catch { if (!S.orders.loaded) S.orders.failed = true; }
      finally { ordersJob = null; if (!S.destroyed) { paintOrders(); if (isLimit()) paintVenues(); } }
    })();
    return ordersJob;
  }

  function reviewLimit() {
    const v = limitView();
    if (!v || S.busy || S.destroyed) return;
    if (!address()) return connect();
    const sell = S.side === 'sell';
    const { amt, p, legs, diffBps } = v;
    const md = modal();
    md.onEscape(() => md.close());
    const fee = feeEstWei(LIMIT_GAS_GUESS + (sell ? GAS_GUESS.approve : 0n));
    const usdPerTac = S.ethUsd ? toNum(p) * S.ethUsd : null;
    md.set(`<h2>${sell ? 'Sell' : 'Buy'} ${fmtTok(sell ? amt : legs.want, 'TAC')} TAC at a limit</h2>
      ${row(sell ? 'You lock' : 'You lock', `<b>${fmtTok(amt, inTicker())} ${inTicker()}</b> <em>held by the Swapboard until filled or cancelled</em>`)}
      ${row('You get, once filled', `<b>${fmtTok(legs.want, sell ? 'ETH' : 'TAC')} ${sell ? 'ETH' : 'TAC'}</b>${sell ? ' <em>paid as WETH</em>' : ''}`)}
      ${row('Price', `1 TAC = ${fmtPriceE18(p)} ETH${usdPerTac ? ` <em>${fmtUsd(usdPerTac)}</em>` : ''}`)}
      ${diffBps != null ? row('Versus market', `${Math.abs(diffBps) < 5 ? 'at market' : `${(Math.abs(diffBps) / 100).toFixed(Math.abs(diffBps) < 1000 ? 2 : 0)}% ${diffBps >= 0 ? 'better' : 'worse'} for you`}`) : ''}
      ${row('Rests for', `${esc(expiryLabel())} <em>${S.partial ? 'partial fills allowed' : 'fills whole or not at all'}</em>`)}
      ${row('Network fee', fee != null ? `≈ ${fmtTok(fee, 'ETH')} ETH${ethUsdOf(fee) != null ? ` <em>${fmtUsd(ethUsdOf(fee))}</em>` : ''}${sell ? ' <em>(two transactions the first time)</em>' : ''}` : 'shown in your wallet')}
      <p class="bm-q bm-muted">Your order is public on the board. Cancel it any time under Your open orders and the ${sell ? 'TAC' : 'ETH'} returns in full — the cancel costs a network fee.</p>
      ${stepsHtml([...(sell ? [{ status: 'queued', label: 'Allow the order router to take your TAC', note: 'skipped if already allowed' }] : []), { status: 'queued', label: 'Confirm in your wallet' }, { status: 'queued', label: 'Confirming on Ethereum' }])}`);
    md.buttons([{ label: 'Back', onClick: () => md.close() }, { label: 'Place limit order', primary: true, onClick: () => placeLimit(md, { v, side: S.side }) }]);
  }

  async function placeLimit(md, { v, side }) {
    const addr = address();
    if (!addr) { md.close(); return; }
    if (S.busy) { md.set('<h2>Another transaction is still running</h2><p class="bm-q">Wait for it to finish, then try again.</p>'); md.buttons([{ label: 'Close', primary: true, onClick: () => md.close() }]); return; }
    S.busy = true; el.go.disabled = true; el.go.textContent = 'Working…';
    md.lockEscape();
    const sell = side === 'sell';
    const approveStep = sell ? { status: 'queued', label: 'Allow the order router to take your TAC' } : null;
    const signStep = { status: 'queued', label: 'Confirm in your wallet' };
    const mineStep = { status: 'queued', label: 'Confirming on Ethereum' };
    const steps = [...(approveStep ? [approveStep] : []), signStep, mineStep];
    const paint = () => md.set(`<h2>Placing your limit order…</h2>${stepsHtml(steps)}`);
    md.buttons([]); paint();
    let err = null, hash = null, receipt = null;
    try {
      const built = buildPlaceOrder({ account: addr, side, sell: v.legs.sell, want: v.legs.want, partial: S.partial, expirySecs: Number(S.expirySecs) });
      await ensureAllowance(built, addr, approveStep, paint);
      signStep.status = 'working'; signStep.note = 'simulating'; paint();
      const valueHex = built.value > 0n ? hex(built.value) : undefined;
      try { await rpc().call(built.to, built.data, 'latest', { from: addr, value: valueHex }); }
      catch (simErr) {
        if (/insufficient funds/i.test(String(simErr?.message || ''))) throw new Error('insufficient funds');
        const reason = decodeRevertReason(simErr);
        throw new Error(reason ? `It would fail: ${reason}` : 'The board would refuse this order right now — nothing was sent.');
      }
      signStep.note = 'confirm in your wallet'; paint();
      hash = await S.opts.sendTx({ from: addr, to: built.to, data: built.data, value: valueHex });
      signStep.status = 'done'; signStep.note = ''; signStep.hash = hash;
      mineStep.status = 'waiting'; mineStep.note = 'usually under a minute'; paint();
      receipt = await waitForReceipt(hash);
      if (receipt && receipt.status !== '0x1') throw new Error('The order reverted on Ethereum — your funds stayed where they were, only the network fee was spent.');
      mineStep.status = 'done'; mineStep.note = '';
    } catch (e) {
      err = e;
      const s = steps.find((x) => x.status === 'working' || x.status === 'waiting') || signStep;
      s.status = 'failed'; s.note = friendlyEthError(e);
      for (const x of steps) if (x.status === 'queued') x.status = 'skipped';
    }
    S.busy = false;
    if (err) {
      md.set(`<h2>${hash ? 'Order failed' : 'Nothing sent'}</h2><p class="bm-q">${esc(friendlyEthError(err))}</p>${stepsHtml(steps)}`);
      md.buttons([{ label: 'Done', primary: true, onClick: () => md.close() }]);
      if (!isUserRejection(err)) notify(friendlyEthError(err), 'error');
      refreshBalances(); paintGo();
      return;
    }
    S.amountStr = ''; el.amount.value = ''; S.ackLimit = false;
    md.set(`<h2>Limit order placed</h2><p class="bm-q">It is resting on the board now: ${sell ? `${fmtTok(v.amt, 'TAC')} TAC for ${fmtTok(v.legs.want, 'ETH')} ETH` : `${fmtTok(v.amt, 'ETH')} ETH for ${fmtTok(v.legs.want, 'TAC')} TAC`}. Track it, or cancel it, under Your open orders. <a href="${esc(txUrl(hash))}" target="_blank" rel="noopener noreferrer">View on Etherscan ↗</a></p>${stepsHtml(steps)}`);
    md.buttons([{ label: 'Done', primary: true, onClick: () => { md.close(); try { el.orders.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch {} } }]);
    notify('Limit order placed', 'ok');
    await refreshBalances(); await refreshOrders();
    paintAll();
  }

  function cancelOrder(o) {
    if (S.busy || S.destroyed || !o) return;
    const addr = address();
    if (!addr) return connect();
    const exp = isExpired(o);
    const back = o.kind === 'sell' ? `${fmtTok(o.tac, 'TAC')} TAC` : `${fmtTok(o.eth, 'ETH')} ETH`;
    const md = modal();
    md.onEscape(() => md.close());
    md.set(`<h2>${exp ? 'Reclaim' : 'Cancel'} this order?</h2>
      ${row('Order', `${esc(orderTitle(o))} <em>at ${fmtPriceE18(o.priceE18)} ETH</em>`)}
      ${row('You get back', `<b>${back}</b> <em>the part not yet filled, to your wallet</em>`)}
      <p class="bm-q bm-muted">Cancelling costs a network fee. If someone fills the order first, the cancel simply reverts.</p>`);
    md.buttons([{ label: 'Keep order', onClick: () => md.close() }, { label: exp ? 'Reclaim' : 'Cancel order', primary: true, onClick: () => runCancel(md, o) }]);
  }

  async function runCancel(md, o) {
    const addr = address();
    if (!addr) { md.close(); return; }
    S.busy = true; md.lockEscape();
    S.cancelling.add(String(o.id)); paintOrders();
    const signStep = { status: 'working', label: 'Confirm in your wallet', note: 'simulating' };
    const mineStep = { status: 'queued', label: 'Confirming on Ethereum' };
    const steps = [signStep, mineStep];
    const paint = () => md.set(`<h2>Cancelling…</h2>${stepsHtml(steps)}`);
    md.buttons([]); paint();
    let err = null, hash = null;
    try {
      const built = buildCancel({ id: o.id, order: o });
      try { await rpc().call(built.to, built.data, 'latest', { from: addr }); }
      catch (simErr) {
        const reason = decodeRevertReason(simErr);
        throw new Error(reason ? `It would fail: ${reason}` : 'This order can no longer be cancelled — it may already be filled. Refreshing.');
      }
      signStep.note = 'confirm in your wallet'; paint();
      hash = await S.opts.sendTx({ from: addr, to: built.to, data: built.data });
      signStep.status = 'done'; signStep.note = ''; signStep.hash = hash;
      mineStep.status = 'waiting'; mineStep.note = 'usually under a minute'; paint();
      const receipt = await waitForReceipt(hash);
      if (receipt && receipt.status !== '0x1') throw new Error('The cancel reverted — the order may have just been filled.');
      mineStep.status = 'done'; mineStep.note = '';
      noteCancelled(addr.toLowerCase(), o.id);
    } catch (e) {
      err = e;
      const s = steps.find((x) => x.status === 'working' || x.status === 'waiting') || signStep;
      s.status = 'failed'; s.note = friendlyEthError(e);
      for (const x of steps) if (x.status === 'queued') x.status = 'skipped';
    }
    S.busy = false; S.cancelling.delete(String(o.id));
    if (err) {
      md.set(`<h2>${hash ? 'Cancel failed' : 'Nothing sent'}</h2><p class="bm-q">${esc(friendlyEthError(err))}</p>${stepsHtml(steps)}`);
      md.buttons([{ label: 'Done', primary: true, onClick: () => md.close() }]);
      if (!isUserRejection(err)) notify(friendlyEthError(err), 'error');
    } else {
      md.set(`<h2>Order cancelled</h2><p class="bm-q">Your ${o.kind === 'sell' ? 'TAC' : 'ETH'} is back in your wallet. <a href="${esc(txUrl(hash))}" target="_blank" rel="noopener noreferrer">View on Etherscan ↗</a></p>${stepsHtml(steps)}`);
      md.buttons([{ label: 'Done', primary: true, onClick: () => md.close() }]);
      notify('Order cancelled', 'ok');
    }
    await refreshBalances(); await refreshOrders();
    paintAll();
  }

  // ── filling a resting order ────────────────────────────────────────────────
  // A button on each order-board row takes that order in-page: an amount (what you spend), the
  // board's own quote for it, a review, then one transaction straight against the Swapboard.
  const canFill = (o) => {
    const me = (address() || '').toLowerCase();
    return o.maker.toLowerCase() !== me && !isExpired(o);
  };
  function openFill(o) {
    if (S.busy || S.destroyed || !o) return;
    if (!address()) return connect();
    const buying = o.kind === 'sell';              // the order sells TAC: you spend ETH and get TAC
    const payT = buying ? 'ETH' : 'TAC', getT = buying ? 'TAC' : 'ETH';
    const maxPay = o.aB, whole = !o.partial;
    const m = marketEthPerTac();
    const priceF = toNum(o.priceE18);
    const diffBps = m && priceF > 0 ? Math.round(((buying ? m / priceF : priceF / m) - 1) * 10000) : null;
    const worse = diffBps != null && diffBps <= -LIMIT_WORSE_BPS;
    const md = modal();
    md.onEscape(() => md.close());
    const bal = () => (buying ? S.ethBal : S.tacBal);
    const start = (() => { const b = bal(); if (whole || b == null) return maxPay; return b > 0n && b < maxPay ? (buying && S.gasPrice ? (b > ethReserve() ? b - ethReserve() : 0n) : b) : maxPay; })();
    md.set(`<h2>${buying ? 'Buy' : 'Sell'} TAC from this order</h2>
      ${row('Order', `${esc(orderTitle(o))} <em>at ${fmtPriceE18(o.priceE18)} ETH</em>`)}
      ${row('Left on it', `${fmtTok(o.tac, 'TAC')} TAC for ${fmtTok(o.eth, 'ETH')} ETH${whole ? ' <em>all or nothing</em>' : ''}`)}
      <label class="bm-field"><span class="bm-label">${whole ? `The order costs` : `You spend`}</span>
        <span class="bm-inputrow"><input data-k="fpay" inputmode="decimal" autocomplete="off" value="${esc(formatUnitsStr(start, 18, 18))}"${whole ? ' readonly' : ''} aria-label="Amount of ${payT} to spend"><span class="bm-unit bm-unit-static">${payT}</span></span></label>
      ${whole ? '' : `<div class="bm-chips" data-k="fchips"><button type="button" data-p="25">25%</button><button type="button" data-p="50">50%</button><button type="button" data-p="100">All of it</button></div>`}
      <div data-k="fquote" aria-live="polite"></div>
      ${worse ? `<div class="bm-callout">This order's price is ${(Math.abs(diffBps) / 100).toFixed(1)}% worse than the market's ${fmtRate(m)} ETH per TAC. A Market ${buying ? 'buy' : 'sell'} pays you more.
        <label class="bm-check"><input type="checkbox" data-k="fack"><span>Fill it anyway</span></label></div>` : ''}
      <div data-k="fsteps"></div>`);
    const $m = (k) => md.body.querySelector(`[data-k=${k}]`);
    let cur = null, seq = 0, timer = null;
    const goBtn = () => md.foot.querySelector('.bm-go');
    const setGo = (on, label) => { const b = goBtn(); if (!b) return; b.disabled = !on; if (label) b.textContent = label; };
    const gate = () => !worse || $m('fack')?.checked;
    async function update() {
      const my = ++seq;
      const raw = parseUnitsStr($m('fpay').value);
      const out = (html, ok) => { $m('fquote').innerHTML = html; cur = ok ? cur : null; setGo(!!ok && gate()); };
      if (!raw || raw <= 0n) { cur = null; out('', false); return; }
      if (raw > maxPay) { cur = null; out(`<div class="bm-q bm-warn">That is more than the order needs — it costs ${fmtTok(maxPay, payT)} ${payT} in full.</div>`, false); return; }
      let pay = raw, get;
      if (raw === maxPay) get = o.aA;
      else {
        out(`<div class="bm-q bm-muted">Asking the board…</div>`, false);
        let q = null;
        try { q = decQuoteFill(await rpc().call(SWAPBOARD, encQuoteFill(o.id, raw))); } catch {}
        if (my !== seq) return;
        if (!q) { cur = null; out(`<div class="bm-q bm-warn">The board would not quote that amount — try a larger one.</div>`, false); return; }
        if (q.pay > raw) {
          out('<div class="bm-q bm-warn">The board quoted more than the amount you entered.</div>', false);
          return;
        }
        pay = q.pay; get = q.get;
      }
      const b = bal();
      const fee = feeEstWei(LIMIT_GAS_GUESS + (buying ? 0n : GAS_GUESS.approve));
      let msg = '';
      if (b != null && pay > b) msg = `Not enough ${payT}: you hold ${fmtTok(b, payT)}.`;
      else if (buying && S.ethBal != null && fee != null && pay + fee > S.ethBal) msg = 'Not enough ETH left for the network fee.';
      cur = { pay, get };
      const usd = buying ? ethUsdOf(pay) : ethUsdOf(get);
      $m('fquote').innerHTML = `${row('You get', `<b>${fmtTok(get, getT)} ${getT}</b>${!buying && ethUsdOf(get) != null ? ` <em>${fmtUsd(ethUsdOf(get))}</em>` : ''}`)}
        ${row('You pay', `${fmtTok(pay, payT)} ${payT}${buying && usd != null ? ` <em>${fmtUsd(usd)}</em>` : ''}${pay < raw ? ' <em>(the board rounds to its steps)</em>' : ''}`)}
        ${row('Price', `1 TAC = ${fmtPriceE18(o.priceE18)} ETH${diffBps != null ? ` <em>${Math.abs(diffBps) < 5 ? 'at market' : `${(Math.abs(diffBps) / 100).toFixed(Math.abs(diffBps) < 1000 ? 2 : 0)}% ${diffBps >= 0 ? 'better' : 'worse'} than market`}</em>` : ''}`)}
        ${row('Network fee', fee != null ? `≈ ${fmtTok(fee, 'ETH')} ETH${ethUsdOf(fee) != null ? ` <em>${fmtUsd(ethUsdOf(fee))}</em>` : ''}${buying ? '' : ' <em>(two transactions the first time)</em>'}` : 'shown in your wallet')}
        ${pay < maxPay ? `<div class="bm-q bm-muted">${fmtTok(maxPay - pay, payT)} ${payT} of the order stays open for others.</div>` : ''}
        ${buying ? '' : '<div class="bm-q bm-muted">You are paid in ETH — the board unwraps the maker\'s WETH for you.</div>'}
        ${msg ? `<div class="bm-q bm-warn">${esc(msg)}</div>` : ''}`;
      setGo(!msg && gate());
    }
    md.buttons([{ label: 'Close', onClick: () => md.close(), once: false },
      { label: buying ? 'Buy TAC' : 'Sell TAC', primary: true, disabled: true, onClick: () => runFill(md, o, cur, $m) }]);
    $m('fpay').addEventListener('input', () => {
      ++seq; // A pending quote can finish before the next update starts.
      cur = null;
      setGo(false);
      clearTimeout(timer);
      timer = setTimeout(update, 250);
    });
    $m('fack')?.addEventListener('change', () => setGo(!!cur && gate()));
    $m('fchips')?.addEventListener('click', (e) => {
      const p = e.target.closest('[data-p]'); if (!p) return;
      const share = BigInt(p.dataset.p);
      let v = share === 100n ? maxPay : (maxPay * share) / 100n;
      const b = bal();
      if (b != null && v > b) v = buying && S.gasPrice && b > ethReserve() ? b - ethReserve() : b;
      $m('fpay').value = formatUnitsStr(v, 18, 18); update();
    });
    update();
  }

  async function runFill(md, o, cur, $m) {
    const addr = address();
    if (!addr || !cur) { md.close(); return; }
    if (S.busy) { md.set('<h2>Another transaction is still running</h2><p class="bm-q">Wait for it to finish, then try again.</p>'); md.buttons([{ label: 'Close', primary: true, onClick: () => md.close() }]); return; }
    S.busy = true; md.lockEscape();
    const buying = o.kind === 'sell';
    const approveStep = buying ? null : { status: 'queued', label: 'Allow the board to take your TAC' };
    const signStep = { status: 'queued', label: 'Confirm in your wallet' };
    const mineStep = { status: 'queued', label: 'Confirming on Ethereum' };
    const steps = [...(approveStep ? [approveStep] : []), signStep, mineStep];
    const paint = () => md.set(`<h2>${buying ? 'Buying' : 'Selling'}…</h2>${stepsHtml(steps)}`);
    md.buttons([]); paint();
    let err = null, hash = null, receipt = null;
    try {
      const built = buildFill({ order: o, pay: cur.pay, get: cur.get });
      await ensureAllowance(built, addr, approveStep, paint);
      signStep.status = 'working'; signStep.note = 'simulating'; paint();
      const valueHex = built.value > 0n ? hex(built.value) : undefined;
      try { await rpc().call(built.to, built.data, 'latest', { from: addr, value: valueHex }); }
      catch (simErr) {
        if (/insufficient funds/i.test(String(simErr?.message || ''))) throw new Error('insufficient funds');
        const reason = decodeRevertReason(simErr);
        throw new Error(reason ? `It would fail: ${reason}` : 'The order changed or was taken while you were deciding — nothing was sent. Refresh and try again.');
      }
      signStep.note = 'confirm in your wallet'; paint();
      hash = await S.opts.sendTx({ from: addr, to: built.to, data: built.data, value: valueHex });
      signStep.status = 'done'; signStep.note = ''; signStep.hash = hash;
      mineStep.status = 'waiting'; mineStep.note = 'usually under a minute'; paint();
      receipt = await waitForReceipt(hash);
      if (receipt && receipt.status !== '0x1') throw new Error('The fill reverted on Ethereum — your funds stayed where they were, only the network fee was spent. The order may have just been taken.');
      mineStep.status = 'done'; mineStep.note = '';
    } catch (e) {
      err = e;
      const s = steps.find((x) => x.status === 'working' || x.status === 'waiting') || signStep;
      s.status = 'failed'; s.note = friendlyEthError(e);
      for (const x of steps) if (x.status === 'queued') x.status = 'skipped';
    }
    S.busy = false;
    if (err) {
      md.set(`<h2>${hash ? 'Fill failed' : 'Nothing sent'}</h2><p class="bm-q">${esc(friendlyEthError(err))}</p>${stepsHtml(steps)}`);
      md.buttons([{ label: 'Done', primary: true, onClick: () => md.close() }]);
      if (!isUserRejection(err)) notify(friendlyEthError(err), 'error');
    } else {
      const headline = buying ? `Bought ${fmtTok(cur.get, 'TAC')} TAC` : `Sold ${fmtTok(cur.pay, 'TAC')} TAC`;
      md.set(`<h2>${headline}</h2><p class="bm-q">${buying ? 'The TAC is in your Ethereum wallet now.' : `About ${fmtTok(cur.get, 'ETH')} ETH is in your Ethereum wallet now.`} <a href="${esc(txUrl(hash))}" target="_blank" rel="noopener noreferrer">View on Etherscan ↗</a></p>${stepsHtml(steps)}`);
      md.buttons([{ label: 'Done', primary: true, onClick: () => md.close() }]);
      notify(headline, 'ok');
    }
    await refreshBalances(); await refreshOrders();
    paintAll();
  }

  // ── events ────────────────────────────────────────────────────────────────
  host.addEventListener('click', (e) => {
    if (S.destroyed) return;
    const t = e.target.closest('[data-act]');
    if (!t || !host.contains(t)) return;
    const act = t.dataset.act;
    if (act === 'emode') {
      if (S.mode !== t.dataset.v) {
        S.mode = t.dataset.v; S.ackLimit = false; S.ackImpact = false; savePref();
        if (isLimit()) { refreshOrders(); } else { scheduleQuote(true); }
        el.venues.__html = null;
        paintAll(); refreshSpot(true);
      }
      return;
    }
    if (act === 'eprice') { S.priceStr = t.dataset.v; S.priceTouched = true; el.price.value = S.priceStr; S.ackLimit = false; paintLimitInputs(); paintQuote(); paintGo(); return; }
    if (act === 'efill') { openFill(S.orders.book.find((o) => String(o.id) === t.dataset.id)); return; }
    if (act === 'ecancel') { cancelOrder(S.orders.mine.find((o) => String(o.id) === t.dataset.id)); return; }
    if (act === 'eorefresh') { S.orders.failed = false; paintOrders(); refreshOrders(); return; }
    if (act === 'eside') {
      if (S.side !== t.dataset.v) {
        S.side = t.dataset.v; S.amountStr = ''; el.amount.value = ''; S.quote = null; S.quoting = false; S.quoteSeq++; clearTimeout(S.debTimer); S.debTimer = null; S.ackImpact = false; S.ackLimit = false;
        S.priceStr = ''; S.priceTouched = false; el.price.value = ''; savePref();
        paintAll(); refreshSpot(true); el.amount.focus({ preventScroll: true });
      }
      return;
    }
    if (act === 'echip') { S.amountStr = t.dataset.v; el.amount.value = t.dataset.v; S.ackImpact = false; scheduleQuote(true); paintGo(); return; }
    if (act === 'econnect') { connect(); return; }
    if (act === 'erequote') { scheduleQuote(true); return; }
    if (act === 'ego') { review(); return; }
  }, sig);
  host.addEventListener('change', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    if (t.dataset.act === 'eslip') { S.slippageBps = Number(t.value) || DEFAULT_SLIPPAGE_BPS; savePref(); paintOpts(); paintQuote(); }
    if (t.dataset.act === 'eack') { S.ackImpact = t.checked; paintGo(); }
    if (t.dataset.act === 'elack') { S.ackLimit = t.checked; paintGo(); }
    if (t.dataset.act === 'eexp') { S.expirySecs = String(t.value); savePref(); paintOpts(); paintQuote(); }
    if (t.dataset.act === 'epartial') { S.partial = t.checked; savePref(); paintOpts(); paintQuote(); }
  }, sig);
  el.amount.addEventListener('input', () => { S.amountStr = el.amount.value; S.ackImpact = false; S.ackLimit = false; paintLimitInputs(); scheduleQuote(false); paintQuote(); paintGo(); }, sig);
  el.price.addEventListener('input', () => { S.priceStr = el.price.value; S.priceTouched = true; S.ackLimit = false; paintLimitInputs(); paintQuote(); paintGo(); }, sig);
  el.amount.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !el.go.disabled) review(); }, sig);

  // ── background ────────────────────────────────────────────────────────────
  S.bgTimer = setInterval(() => {
    if (S.destroyed || S.busy) return;
    if (typeof document !== 'undefined' && document.visibilityState && document.visibilityState !== 'visible') return;
    if (!host.isConnected) { destroy(); return; }
    refreshBalances();                                                      // TAC or ETH that arrives while the page is open is seen without a reload
    refreshSpot();
    refreshOrders();
    const amt = parseUnitsStr(S.amountStr);
    if (amt && amt > 0n && !isLimit()) scheduleQuote(true);
  }, BG_REQUOTE_MS);
  function destroy() {
    S.destroyed = true;
    clearTimeout(S.debTimer); clearInterval(S.bgTimer);
    ac.abort();
  }

  // first paint
  paintAll();
  refreshSpot(true);
  refreshBalances();
  refreshOrders();
  refreshGas().then(() => { if (!S.destroyed) { paintBalance(); paintQuote(); paintGo(); } });
  (S.opts.ethUsd ? Promise.resolve(S.opts.ethUsd()) : fetchEthUsd()).then((p) => { if (!S.destroyed && p > 0) { S.ethUsd = p; paintSpot(); paintQuote(); } }).catch(() => {});

  return {
    setOpts(o) { S.opts = o || {}; paintBalance(); paintGo(); if (address() !== S.balAddr) refreshBalances(); },
    refresh() { refreshSpot(true); refreshBalances(); scheduleQuote(true); refreshOrders(); },
    destroy,
    get state() { return S; },
  };
}
