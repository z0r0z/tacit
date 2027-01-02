import { esc, fmtUnits, parseUnits, plain, E10 } from '/trade/util.js?cb=d4b2bf29';
import { tabKeyRead, onTabKey } from '/tab-key.js?cb=72e0208a';
import { swapSetup } from '/pool-v2/swap-providers.js';

const BTC_MODULE = '/trade/btc.js?cb=8fb8ddbb';
const PAIR_WIRE = '/fast/pair-wire.js?cb=14b94734';
const TETH_ID = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';
const NO_ANSWER = 'No answer just now. Nothing was sent. Try again soon.', RETRY_MS = [2000, 4000, 8000, 15000, 30000], RETRY_SHOWN = 3;
const DEC = 8, POLL_MS = 5000, HIDDEN_POLL_MS = 20000, QUOTE_MS = 300, REFRESH_MS = 15000, MARKET_MS = 60000, PEEK_MS = 3000;
const RENEW_SECS = 150, START_SECS = 125;
const MARKET_MODULE = '/swap/atomic-market.js?cb=587a6d8d';
const COINS = { btc: { sym: 'BTC', mark: 'tk-btc', at: 'c-btc', where: 'Bitcoin' }, eth: { sym: 'ETH', mark: 'tk-teth', at: 'c-eth', where: 'Ethereum, private' } };
const SIDES = { b2e: ['btc', 'eth'], e2b: ['eth', 'btc'] };
const SPLIT_LEGS = 4;
const DISMISS_KEY = 'tacit-atomic-dismissed-v1';
const LOCK_GUESS_SATS = 3000;
const SHIELD_NOTE = 'The deposit is public. Nothing on chain links it to the swap or your Bitcoin address.';
const WALLET_KEEP = 300000n;
const ONE_PRESS = 'One transaction from your wallet adds your ETH, then swaps.';
const ONE_PRESS_BTC = 'One payment from your Bitcoin wallet starts the swap.';
const HOW = 'Sign in · pick an amount · done in about 15–30 min. If anything stops, your funds come back.';
const BTC_NOTE = 'Bitcoin payments are public. Your ETH arrives private.';
const PRIVATE_STEP = 'Adding ETH';
const E2B_STEPS = ['They send BTC', 'You send ETH', 'They confirm', 'You get BTC'];
const PRESS_SECS = 60, E2B_SECS = 1710, B2E_SECS = 1050;
const B2E_STEPS = ['You send BTC', 'They send ETH', 'You get ETH', 'They get BTC'];
const BTC_BOOK = '/trade/tac/?lane=btc', WALLET_SHEET = '/#wallet';
// New BTC and ETH swaps go over Tacit V2 (pool-v2/swap-wire.js) and are offered only where swapSetup() finds a mainnet pool v2 with its escrow
// and a provider; without both they stay off. A swap already under way still finishes or refunds, and its record stays.
// (a test of the older lane sets globalThis.__TACIT_PAIR_SWAPS__ = 'on' before the page loads)
export const V2 = swapSetup();
export const PAUSED = !V2 && globalThis.__TACIT_PAIR_SWAPS__ !== 'on';
const PAUSED_NOTE = 'New BTC ⇄ ETH swaps return with Tacit V2. A swap already under way still finishes, or refunds, as usual.';
export function addUnits(amount, available) { const a = BigInt(amount), have = available == null ? 0n : BigInt(available); return a <= 0n || have >= a ? 0n : have > 0n ? a - have : a; }

const tidy = (s) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
const asciiDigits = (v) => String(v).normalize('NFKC').replace(/\p{Nd}/gu, (ch) => {
  if (ch >= '0' && ch <= '9') return ch;
  const c = ch.codePointAt(0); let z = c;
  while (z > 0 && /\p{Nd}/u.test(String.fromCodePoint(z - 1))) z--;
  return String((c - z) % 10);
});
export const cleanAmt = (v) => {
  let s = asciiDigits(v).trim().replace(/[,\u066B]/g, '.');
  const sci = /(\d+\.?\d*|\.\d+)e([+-]?\d{1,3})(?!\d)/i.exec(s);
  if (sci) { const n = Number(`${sci[1]}e${sci[2]}`); s = Number.isFinite(n) && n < 1e12 ? tidy(n.toFixed(DEC)) : ''; }
  const t = s.replace(/[^\d.]/g, ''), i = t.indexOf('.');
  return i < 0 ? t : t.slice(0, i + 1) + t.slice(i + 1).replace(/\./g, '').slice(0, DEC);
};
export const fmt = (v) => tidy(fmtUnits(v, DEC, DEC));
const mostOf = (v) => { const n = BigInt(v), cut = BigInt(Math.max(0, n.toString().length - 4)); return (n / 10n ** cut) * 10n ** cut; };
export const fmtMost = (v) => fmt(mostOf(v));
const niceUp = (v) => { const n = BigInt(v), u = 10n ** BigInt(Math.max(0, n.toString().length - 2)); return ((n + u - 1n) / u) * u; };       // up to two significant digits: 0.0251 -> 0.026
export const smallAmt = (v, sym) => { const n = BigInt(v); return n > 0n && n < 100000n ? (sym === 'BTC' ? `\u2248 ${n.toLocaleString('en-US')} sats` : `${tidy(fmtUnits(n, DEC, 6))} ${sym}`) : `${fmt(n)} ${sym}`; };
const nowSecs = () => Math.floor(Date.now() / 1000);

export const etaText = (secs) => {
  const m = Math.max(1, Math.round(Number(secs) / 60));
  return Number(secs) < 90 ? 'about 1 min' : m < 90 ? `about ${m} min` : `about ${Math.round(m / 60)} h`;
};
export const etaSpan = (secs) => {
  const s = Number(secs);
  if (!(s >= 900)) return etaText(s);
  const lo = Math.max(5, Math.round((s * 0.7) / 300) * 5), hi = Math.max(lo + 5, Math.round((s * 1.1) / 300) * 5);
  return `${lo}\u2060–\u2060${hi} min`;
};
export const untilText = (at, now = nowSecs()) => {
  const s = Number(at) - now;
  if (!(s > 0)) return 'now';
  const h = Math.floor(s / 3600), m = Math.ceil((s % 3600) / 60);
  return h >= 48 ? `in ${Math.round(h / 24)} days` : h >= 1 ? `in ${h} h${m && m < 60 ? ` ${m} min` : ''}` : `in ${Math.max(1, m)} min`;
};
export const rateText = (rate) => `1 BTC = ${Number(rate).toLocaleString('en-US', { maximumFractionDigits: rate >= 100 ? 1 : 3 })} ETH`;
export const marketText = (bps) => {
  const b = Number(bps);
  if (!Number.isFinite(b)) return null;
  if (Math.abs(b) < 5) return 'at the market price';
  return `${(Math.abs(b) / 100).toFixed(Math.abs(b) < 995 ? 2 : 1)}% ${b < 0 ? 'less' : 'more'} than the market price`;
};
const ALL_IN_WARN_BPS = 500;
export function cost(q) {
  const e2b = q.dir === 'e2b', v = Number(q.vsMarketBps) / 10000, take = e2b ? Number(q.takeFeeSats) || 0 : 0, lock = e2b ? 0 : Number(q.networkFeeSats) || 0;
  const get = e2b && q.get > BigInt(take) ? q.get - BigInt(take) : q.get;
  if (!q.market || !Number.isFinite(v) || !(1 + v > 0)) return { get, fee: 0n, allInBps: 0, effective: null };
  const mkt = Number(q.get) / (1 + v), fee = BigInt(Math.max(0, Math.round(mkt - Number(q.get))));
  const worth = e2b ? mkt : (Number(q.pay) + lock) * q.market, allInBps = worth > 0 ? Math.round((1 - Number(get) / worth) * 10000) : 0;
  const per = e2b ? Number(get) / Number(q.pay) : Number(get) / (Number(q.pay) + lock);
  return { get, fee, allInBps, effective: per > 0 ? (e2b ? `1 ETH = ${tidy(per.toFixed(6))} BTC` : rateText(per)) : null };
}
export const whyOf = (e) => {
  const m = String((e && e.message) || e || ''), n = String((e && e.name) || '');
  if (/setItem|getItem|QuotaExceeded|exceeded the quota|\bStorage\b/i.test(m + ' ' + n)) return '';
  if (e && e.step) return String(e.step);
  if (/chainlink|price|market|aggregator/i.test(m)) return 'price: fewer than two Ethereum nodes answered';
  if (/fee estimate|explorer|esplora|mempool/i.test(m)) return 'fees: no Bitcoin explorer answered';
  if (/wallet|MetaMask|user rejected|eth_requestAccounts|eth_accounts/i.test(m)) return 'wallet: its node did not answer';
  if (/\bHTTP\b|429|timed out|timeout|abort|provider|Failed to fetch|NetworkError|\b5\d\d\b/i.test(m + ' ' + n)) return 'provider: no answer, or it was busy';
  return `internal: ${m.replace(/\s+/g, ' ').slice(0, 60) || n || 'unknown'}`;
};
export const plainError = (e, hidden = 'The provider could not do that. Nothing was sent. Try again soon.') => {
  let t = String((e && e.message) || e || '').trim();
  if (/^fastbridge: the pool notes hold \d+, short of \d+/.test(t)) t = 'your private ETH does not cover that amount';
  t = t.replace(/^[a-z-]+: (?=[a-z])/, '');
  if (!t || t.length > 220 || /^(TypeError|ReferenceError|SyntaxError|RangeError|Error:)|undefined|\bat\s\S+:\d+|Failed to fetch|NetworkError|\[object/i.test(t)) return NO_ANSWER;
  if (/[<>]|https?:|\b(?:bc1|tb1)[a-z0-9]{6,}|\b0x[0-9a-f]{6,}|[0-9a-f]{16,}|[13][a-km-zA-HJ-NP-Z1-9]{25,}/i.test(t)) return hidden;
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(t) ? t : `${t}.`;
};
export const clockText = (at, now = nowSecs()) => {
  const d = new Date(Number(at) * 1000), n = new Date(now * 1000), hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), diff = Math.round((day(d) - day(n)) / 86400000);
  return diff === 0 ? `${hm} today` : diff === 1 ? `${hm} tomorrow` : `${hm} on ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
};

export function bitcoinDoor({ notify, wallet, provider, getUx, onChange, busy = null, v2 = V2, v2Root = null }) {
  let bitcoin = null, T = null, making = null, loading = null;
  const make = () => (making ||= import(BTC_MODULE).then((m) => (bitcoin = m.makeBitcoin({ notify, wallet, onChange, busy, asset: { id: TETH_ID, title: 'tETH on Bitcoin', after: '' }, purpose: 'swap BTC and ETH' })))
    .catch((e) => { making = null; throw e; }));
  const load = () => (loading ||= make().then(async () => (T = await bitcoin.session.load())).catch((e) => { loading = null; throw e; }));
  onTabKey(() => { if (!bitcoin) load().then(() => onChange?.()).catch(() => {}); });
  return {
    load,
    get kept() { return !!bitcoin || !!tabKeyRead(); },
    get unlocked() { return !!bitcoin?.session.unlocked; },
    get pubHex() { return bitcoin?.session.unlocked ? bitcoin.session.key?.pubHex || null : null; },
    async signIn() { await make(); load().catch(() => {}); await bitcoin.signIn(); await load(); },
    fund(o) { bitcoin?.fund(o); },
    get address() { return bitcoin?.session.unlocked ? bitcoin.session.address || null : null; },
    async tacitAddress() {
      try {
        const priv = bitcoin?.session.unlocked ? T?.wallet?.priv : null;
        if (!priv) return null;
        const hex = typeof priv === 'string' ? priv : [...priv].map((b) => b.toString(16).padStart(2, '0')).join('');
        const [u, l] = await Promise.all([import('/tacit-unified.js?cb=c1d7f532'), import('/tacit-chain-lane.js?cb=25b2f372').catch(() => null)]);
        let lane; try { lane = l ? l.chainLane(hex) : undefined; } catch { lane = undefined; }
        return u.unifiedAddress(hex, lane).address;
      } catch { return null; }
    },
    lock() { bitcoin?.lock?.(); },
    canSendIn() { return !!(bitcoin?.session.unlocked && bitcoin.canSendIn?.()); },
    sendIn(sats) { if (!bitcoin?.sendIn) throw new Error('No Bitcoin wallet in this browser.'); return bitcoin.sendIn(sats); },
    key() { const s = bitcoin?.session; if (!s?.unlocked || !T?.wallet?.priv) return null; return { priv: Uint8Array.from(T.wallet.priv), pubHex: s.key.pubHex, mode: s.key.mode || null, address: s.key.address || null }; },
    warm() { return import(PAIR_WIRE).catch(() => {}); },
    async open() {
      await load();
      const s = bitcoin.session;
      if (!s.unlocked) throw new Error('Sign in first.');
      const wire = await import(PAIR_WIRE);
      if (typeof wire.openPair !== 'function') throw new Error('Bitcoin and Ethereum swaps are not offered by this version of the page.');
      const open = async () => wire.openPair({ T, ux: await getUx(), priv: Uint8Array.from(T.wallet.priv), pubHex: s.key.pubHex, wallet: provider, ask: () => {} });
      if (!v2) return open();
      // over pool v2; the older pair, where it still opens, only finishes or returns the swaps it made
      const [older, v2Wire, root, rootWire, chainRoot] = await Promise.all([
        open().catch(() => null), import('/pool-v2/swap-wire.js'), Promise.resolve().then(() => v2Root?.(s.key)).catch(() => null),
        import('/pool-v2/root.js'), import('/tacit-chain-root.js'),
      ]);
      const priv = Uint8Array.from(T.wallet.priv);
      const pair = await v2Wire.openSwapPair({ setup: v2, root: root || rootWire.v2RootOf({ mode: s.key.mode, priv }, chainRoot.keptRoot), priv, T, older: older?.pair ?? null });
      return { ...older, pair, address: pair.address().btc };
    },
  };
}

export function makeAtomicLane({ host, notify = () => {}, wallet = () => null, provider = () => null, getUx = null, door = null, onState = () => {}, dir = 'b2e', now = nowSecs, recsHost = null, market = null, onRecs = () => {}, shield = null, onBal = () => {}, onOpen = () => {}, onNext = null, payout = null, onKey = () => {}, v2Root = null }) {
  // over pool v2 the private balance is filled and emptied on pool v2's own card: no add-ETH press and no payout from here
  if (V2) { shield = null; payout = null; }
  const D = door || bitcoinDoor({ notify, wallet, provider, getUx, onChange: () => keyChanged(), busy: () => !!L.chain || !!L.adding || L.recs.some((r) => r.state === 'working'), v2Root });
  const L = { dir: dir === 'e2b' ? 'e2b' : 'b2e', amt: '', q: null, qErr: '', bal: { sats: null, eth: null, ethHeld: null, pending: 0n }, pub: null, recs: [], busy: false, open: false, line: '', cls: '', unlocked: false, loaded: false, terms: null, mk: null, fits: null, chain: null, payTo: { mode: 'private', address: null }, src: 'private', srcOpen: false };
  let fundAsk = null, addAsk = null, pair = null, pairP = null, pairKey = null, gen = 0, opened = null, mounted = false, seq = 0, qTimer = 0, poll = 0, refreshTimer = 0, marketTimer = 0, recovered = false, recovering = null, lookFailed = false, reading = null, began = null;
  const chains = new Map();
  // (over pool v2 the market module's providers and estimate are the older lane's, so only the pair's own are used)
  const readMarket = market || (V2 ? () => null : () => import(MARKET_MODULE).then((M) => M.readMarket().then((m) => ({ ...m, estimate: (d, a) => M.estimate(m, d, a) }))));
  const known = new Map();
  const $ = (id) => host.querySelector(`#${id}`);
  const dismissed = () => { try { return new Set(JSON.parse(localStorage.getItem(DISMISS_KEY) || '[]')); } catch { return new Set(); } };

  host.innerHTML = `
    <div class="f" id="a-pay">
      <div class="fh"><span>From</span><span class="where" id="a-pay-at"></span></div>
      <div class="fm"><input class="amt" id="a-amt" inputmode="decimal" placeholder="0" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false" aria-label="Amount to pay"><span class="coin" id="a-pay-coin"></span></div>
      <div class="ff"><span id="a-bal" class="num"></span><span class="quick" id="a-quick"></span></div>
      <div class="srcm" id="a-srcm" role="listbox" aria-label="Pay with" hidden></div>
    </div>
    <div class="mid"><button class="flip" id="a-flip" type="button" aria-label="Swap the two sides"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3v17m0 0-4-4m4 4 4-4M16 21V4m0 0-4 4m4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>
    <div class="f" id="a-get">
      <div class="fh"><span>To</span><span class="where" id="a-get-at"></span></div>
      <div class="fm"><output class="big ph num" id="a-out" for="a-amt">0</output><span class="coin" id="a-get-coin"></span></div>
      <div class="ff"><span id="a-get-bal" class="num"></span><span></span></div>
    </div>
    <dl class="rcpt" id="a-rcpt" hidden></dl>
    <div class="payto" id="a-payto" hidden></div>
    <div class="act">
      <button class="go" id="a-go" type="button" disabled>Sign in to swap</button>
      <p class="q" id="a-q" role="status"></p>
    </div>
    <div class="snt atm" id="a-sent" hidden></div>
    <p class="more-recs" id="a-more" hidden></p>`;

  const fit = (el) => el.style.setProperty('--n', String(Math.max(5, String(el.tagName === 'INPUT' ? el.value : el.textContent).length)));
  const say = (h, cls = '') => { L.line = h; L.cls = cls; const q = $('a-q'); q.className = `q${cls ? ` ${cls}` : ''}`; q.innerHTML = h; };
  const sides = () => SIDES[L.dir].map((k) => COINS[k]);
  const pickable = () => L.dir === 'e2b' && !!shield;
  const fromWallet = () => pickable() && L.src === 'wallet';
  const WALLET_COIN = { sym: 'ETH', mark: 'tk-eth', at: 'c-eth', where: 'Ethereum, your wallet' };
  const amountBase = () => { const v = parseUnits(L.amt, DEC); return v && v > 0n ? v : null; };
  const balOf = (k) => (k === 'btc' ? L.bal.sats : L.bal.eth);
  const heldOf = (k) => (k === 'btc' ? L.bal.sats : (L.bal.ethHeld ?? L.bal.eth));
  const termsFor = (d) => {
    const ts = (L.terms || L.mk?.providers || []).map((p) => p && p[d]).filter(Boolean);
    if (!ts.length) return null;
    const caps = ts.map((t) => (t.available != null && t.available < t.max ? t.available : t.max)).sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
    const max = d === 'b2e' ? caps.slice(0, SPLIT_LEGS).reduce((a, c) => a + c, 0n) : caps[0];
    return { min: ts.reduce((a, t) => (t.min < a ? t.min : a), ts[0].min), max, one: caps[0] };
  };
  const coin = (c) => `<svg class="tk" aria-hidden="true"><use href="#${c.mark}"/></svg>${c.sym}`;

  const keyOf = () => (D.unlocked ? (D.pubHex === undefined ? 'open' : D.pubHex) : null);
  const getPair = () => {
    if (pairP && pairKey !== keyOf()) dropPair();
    const g = gen;
    return (pairP ||= (pairKey = keyOf(), Promise.resolve(D.open()).then((o) => {
      if (g !== gen) throw new Error('Your Tacit wallet changed. Open it again.');
      opened = o && o.pair ? o : null; pair = o && o.pair ? o.pair : o;
      try { onOpen(opened); } catch { }
      return pair;
    }).catch((e) => { if (g === gen) { pairP = null; pairKey = null; } throw e; })));
  };
  function dropPair() {
    gen++;
    L.openErr = null; pair = null; pairP = null; pairKey = null; opened = null; began = null; recovered = false; recovering = null; lookFailed = false; reading = null;
    clearInterval(refreshTimer); clearTimeout(poll); clearTimeout(qTimer);
    seq++; known.clear();
    L.bal = { sats: null, eth: null, ethHeld: null, pending: 0n }; L.pub = null; L.recs = []; L.q = null; L.qErr = ''; L.unread = null; L.fits = null; L.terms = null; L.busy = false; L.chain = null;
    chains.clear();
  }
  function keyChanged() {
    const k = keyOf();
    if (pairKey !== null && k !== pairKey) {
      const wasWorking = L.recs.some((r) => r.state === 'working');
      dropPair();
      L.sticky = wasWorking;
      if (mounted) { paint(); say(wasWorking ? esc(k ? 'A swap of the wallet that was open is under way. Open that wallet again to finish it.' : 'A swap is under way. Open the same Tacit wallet again to finish it.') : '', wasWorking ? 'warn' : ''); }
    }
    if (L.open) { L.unlocked = D.unlocked; paint(); begin(); }
    try { onKey(); } catch { }
  }
  function readMk() {
    clearTimeout(marketTimer);
    if (!L.open) return;
    Promise.resolve().then(readMarket).then((m) => { if (m) { L.mk = m; paint(); } }, () => {})
      .finally(() => { if (L.open && !pair) marketTimer = setTimeout(readMk, MARKET_MS); });
  }
  async function readPub(g) {
    if (!shield?.balance || L.dir !== 'e2b' || !D.unlocked) return;
    const w = await Promise.race([Promise.resolve().then(() => shield.balance()).catch(() => null), new Promise((r) => setTimeout(() => r(null), 8000))]);
    if (g !== gen || L.dir !== 'e2b') return;
    L.pub = w ? BigInt(w.wei) / E10 : null;
  }
  function readMe(quiet = false) {
    if (!pair || !D.unlocked) return Promise.resolve();
    if (reading) return reading;
    const g = gen, p = pair;
    reading = (async () => {
      try {
        const b = await p.balances();
        if (g !== gen) return;
        const want = L.dir === 'e2b' ? amountBase() : null;
        if (b && want && b.eth != null && want > b.eth && p.covers && !(L.fits && L.fits.amt === want && L.fits.eth === b.eth)) { const ok = await p.covers(want).catch(() => false); if (g !== gen) return; L.fits = { amt: want, ok: !!ok, eth: b.eth }; }
        if (b) L.bal = { sats: b.sats ?? null, eth: b.eth ?? null, ethHeld: b.ethHeld ?? null, pending: b.pendingSats ?? 0n };
        L.unread = { btc: !b || b.sats == null, eth: !b || b.eth == null };
        await readPub(g); if (g !== gen) return;
        try { onBal({ ...L.bal }); } catch { }
        paint();
      }
      catch (e) { if (g !== gen) return; L.unread = { btc: L.bal.sats == null, eth: L.bal.eth == null }; paint(); if (!quiet) say(esc(plainError(e)), 'err'); }
      finally { if (g === gen) reading = null; }
    })();
    return reading;
  }
  function findPast() {
    if (recovered || !pair) return Promise.resolve();
    if (recovering) return recovering;
    lookFailed = false;
    let live = true;
    const g = gen, p = pair;
    const peek = setInterval(() => { if (g !== gen) { clearInterval(peek); return; } p.records().then((rs) => { if (live && g === gen && Array.isArray(rs)) { L.recs = rs; paintRecs(); } }, () => {}); }, PEEK_MS);
    recovering = (async () => {
      let ok = false;
      try { await p.recover(); ok = true; } catch { }
      finally { live = false; clearInterval(peek); }
      if (g !== gen) return;
      recovered = ok; lookFailed = !ok;
      const recs = await p.records().catch(() => L.recs);
      if (g !== gen) return;
      L.recs = recs;
      recovering = null;
      paint(); follow(1000);
    })();
    paint();
    return recovering;
  }
  function begin() {
    if (!D.unlocked || !L.open) return Promise.resolve();
    const g = gen;
    return (began ||= (async () => {
      try {
        if (!L.sticky) say('');
        await getPair();
        if (g !== gen) return;
        L.openErr = null;
        L.unlocked = true;
        paint(); readMe(); requote(true);
        const k0 = shield && D.key ? D.key() : null;
        if (k0 && !L.adding && shield.pending(k0.pubHex)) resumeAdd();
        const p = pair, recs = await p.records().catch(() => L.recs);
        if (g !== gen) return;
        L.recs = recs;
        p.providers().then((ps) => { if (g === gen) { L.terms = ps; paint(); } }, () => {});
        paint(); payDue();
        clearInterval(refreshTimer);
        refreshTimer = setInterval(() => { if (!document.hidden && L.open) { readMe(true); payDue(); if (!recovered) findPast(); if (L.q && !L.busy && !L.chain && L.q.expiresAt - now() < RENEW_SECS) requote(true, true); } }, REFRESH_MS);
        if (recovered) follow(1000); else await findPast();
      } catch (e) { if (g === gen) { if (!pair) L.openErr = plainError(e); say(esc(plainError(e)), 'err'); paint(); } }
      finally { if (g === gen) began = null; }
    })());
  }

  const worseThan = (was, q) => !!was && was.dir === q.dir && was.pay === q.pay && !q.blocked && (q.get < was.get || Number(q.networkFeeSats ?? 0) > Number(was.networkFeeSats ?? 0) * 1.1 + 100 || Number(q.takeFeeSats ?? 0) > Number(was.takeFeeSats ?? 0) * 1.1 + 100);
  const cm = { eth: null, at: 0, yes: -1n, no: null };
  async function coversMemo(amount) {
    if (cm.eth !== L.bal.eth || Date.now() - cm.at > 60000) { cm.eth = L.bal.eth; cm.at = Date.now(); cm.yes = -1n; cm.no = null; }
    if (amount <= cm.yes) return true;
    if (cm.no != null && amount >= cm.no) return false;
    const ok = await pair.covers(amount).catch(() => null);
    if (ok === true && amount > cm.yes) cm.yes = amount; else if (ok === false && (cm.no == null || amount < cm.no)) cm.no = amount;
    return !!ok;
  }
  function requote(immediate = false, keep = false) {
    clearTimeout(qTimer);
    seq++;
    const amount = amountBase();
    if (!keep || !amount || !pair) { L.q = null; L.qErr = ''; L.qTry = 0; L.qRetry = false; }
    if (!amount || !pair || !D.unlocked) { paint(); return; }
    const p = pair;
    const run = async () => {
      if (p !== pair || !D.unlocked) return;
      const my = ++seq, dirNow = L.dir;
      try {
        if (dirNow === 'e2b' && p.covers && L.bal.eth != null && amount > L.bal.eth) { const ok = await coversMemo(amount); if (my !== seq) return; L.fits = { amt: amount, ok: !!ok }; }
        const q = await p.quote({ dir: dirNow, amount });
        if (my !== seq) return;
        const was = keep ? L.q : null;
        const worse = worseThan(was, q);
        L.q = worse ? { ...q, renewed: { get: was.get } } : (was && was.renewed && q.dir === was.dir && q.pay === was.pay && !q.blocked && q.get < was.renewed.get ? { ...q, renewed: was.renewed } : q); L.qErr = ''; L.qTry = 0; L.qRetry = false;
        if (L.q.renewed) { L.sticky = true; say(esc(`New quote gives less: ${fmt(L.q.renewed.get)} → ${fmt(q.get)} ${COINS[SIDES[q.dir][1]].sym}${q.dir === 'b2e' && Number(q.networkFeeSats) > 0 ? `, network fee ≈ ${Number(q.networkFeeSats).toLocaleString('en-US')} sats` : ''}. Accept to continue.`), 'warn'); }
      } catch (e) {
        if (my !== seq) return;
        const t = plainError(e);
        if (t === NO_ANSWER) { try { console.warn('[swap] quote failed:', e && e.name, e && e.message, e); } catch { } }
        L.q = null;
        if (t === NO_ANSWER) {
          L.qTry = (L.qTry || 0) + 1; L.qRetry = true;
          L.qErr = L.qTry >= RETRY_SHOWN ? `Can't reach the provider right now${whyOf(e) ? ` (${esc(whyOf(e))})` : ''}. Retrying…` : '';
          const wait = RETRY_MS[Math.min(L.qTry - 1, RETRY_MS.length - 1)];
          const again = () => { if (!L.open) return; if (document.hidden) { qTimer = setTimeout(again, wait); return; } run(); };
          clearTimeout(qTimer); qTimer = setTimeout(again, wait);
        } else { L.qErr = t; L.qRetry = false; }
      }
      paint();
    };
    paint();
    if (immediate) run(); else qTimer = setTimeout(run, QUOTE_MS);
  }

  function gate() {
    const amount = amountBase(), q = L.q, [pk] = SIDES[L.dir], bal = balOf(pk), c = COINS[pk], C = L.chain;
    if (C && C.phase === 'paused') return { label: C.why === 'fee' ? 'Accept the fee' : 'Accept the new price', act: 'chainGo' };
    if (C) return { label: C.phase === 'adding' && !C.mined ? 'Adding ETH…' : 'Starting the swap…', off: true };
    if (L.busy) return { label: 'Swapping…', off: true };
    if (PAUSED) return !D.unlocked ? { label: 'Sign in to see your swaps', act: 'unlock' } : !pair && L.openErr ? { label: 'Try again', act: 'reopen' } : { label: 'Back with Tacit V2', off: true, act: 'paused' };
    if (!L.loaded) return { label: 'Loading…', off: true };
    if (!D.unlocked) {
      const t0 = termsFor(L.dir), a0 = amountBase(), sym = COINS[SIDES[L.dir][0]].sym;
      if (t0 && a0 && t0.max >= t0.min && a0 > t0.max) return { label: `Sign in · at most ${fmtMost(t0.max)} ${sym}`, act: 'unlock' };
      if (t0 && a0 && a0 < t0.min) return { label: `Sign in · at least ${fmt(t0.min)} ${sym}`, act: 'unlock' };
      return { label: 'Sign in to swap', act: 'unlock' };
    }
    if (!pair) return L.openErr ? { label: 'Try again', act: 'reopen' } : { label: 'Loading…', off: true }; // never a dead "Loading…": the reason is under the button
    if (bal == null) return L.unread?.[pk] ? { label: 'Read the balance again', act: 'reread' } : { label: 'Reading your balance…', off: true };
    if (L.adding && L.dir === 'e2b') return { label: 'Adding ETH…', off: true };
    if (!L.amt) return L.dir === 'b2e' && L.bal.sats === 0n && !(L.bal.pending > 0n) ? { label: 'Add BTC', act: 'fund', fund: {} } : { label: 'Enter an amount', off: true };
    if (!amount) return { label: 'Enter a valid amount', off: true };
    const t = termsFor(L.dir);
    if (t && t.max < t.min) return { label: 'No provider has enough right now', off: true };
    if (t && amount < t.min) return { label: `Use the minimum: ${fmt(t.min)} ${c.sym}`, act: 'quick', quick: tidy(plain(t.min, DEC)) };
    if (t && amount > t.max) return { label: `Use the maximum: ${fmtMost(t.max)} ${c.sym}`, act: 'quick', quick: tidy(plain(mostOf(t.max), DEC)) };
    if (fromWallet()) {
      if (L.pub != null && L.pub < amount + WALLET_KEEP) {
        const alt = bal != null && bal >= amount ? { src: 'private', text: `Pay from your private balance instead (${fmt(bal)} ETH)` } : null;
        return { label: 'Not enough ETH', off: true, short: `You have ${fmt(L.pub)} ETH in your wallet. This swap needs about ${fmt(amount + WALLET_KEEP)} ETH there in all, including fees.`, alt };
      }
      if (L.qErr) return L.qRetry ? { label: 'Try again', act: 'retry' } : { label: 'No quote', off: true };
      if (!q) return { label: 'Getting a quote…', off: true };
      if (q.blocked) return { label: 'Not at this price', off: true };
      if (q.renewed) return { label: 'Accept the new price', act: 'accept' };
      if (q.highFee && !q.feeAccepted) return { label: 'Accept the fee', act: 'acceptFee' };
      return { label: `Swap ${fmt(amount)} ETH → BTC`, act: 'oneclick', add: amount };
    }
    const held = heldOf(pk), exact = pk === 'eth' && L.fits && L.fits.amt === amount && L.fits.ok;
    if (bal != null && amount > bal && !exact) {
      if (pk === 'btc') {
        if (D.canSendIn?.()) {
          if (L.qErr) return L.qRetry ? { label: 'Try again', act: 'retry' } : { label: 'No quote', off: true };
          if (!q) return { label: 'Getting a quote…', off: true };
          const p1 = pressGate(q, amount, bal); if (p1) return p1;
        }
        const need = amount + BigInt(q?.networkFeeSats ?? LOCK_GUESS_SATS);
        return { label: `Add ${fmt(need - bal)} BTC`, act: 'fund', fund: { sats: Number(need - bal), need: Number(need) } };
      }
      const add = shield ? addUnits(amount, bal) : 0n;
      if (add > 0n) {
        if (L.pub != null && L.pub < add + WALLET_KEEP) {
          const held = heldOf(pk);
          return { label: 'Not enough ETH', off: true, short: `You have ${fmt(held)} ETH private${held !== bal ? ` (${fmt(bal)} of it usable, after the relay fee)` : ''} and ${fmt(L.pub)} in your wallet. This swap needs about ${fmt(add + WALLET_KEEP + bal)} ETH in all, including fees.` };
        }
        if (L.qErr) return L.qRetry ? { label: 'Try again', act: 'retry' } : { label: 'No quote', off: true };
        if (!q) return { label: 'Getting a quote…', off: true };
        if (q.blocked) return { label: 'Not at this price', off: true };
        if (q.renewed) return { label: 'Accept the new price', act: 'accept' };
        if (q.highFee && !q.feeAccepted) return { label: 'Accept the fee', act: 'acceptFee' };
        return { label: `Swap ${fmt(amount)} ETH → BTC`, act: 'oneclick', add };
      }
      return { label: held != null && amount <= held ? `${fmt(held - bal)} ETH stays back for the pool’s fee` : 'Not enough private ETH', off: true };
    }
    if (L.qErr) return L.qRetry ? { label: 'Try again', act: 'retry' } : { label: 'No quote', off: true };
    if (!q) return { label: 'Getting a quote…', off: true };
    if (q.blocked) return { label: 'Not at this price', off: true };
    if (q.renewed) return { label: 'Accept the new price', act: 'accept' };
    if (q.highFee && !q.feeAccepted) return { label: 'Accept the fee', act: 'acceptFee' };
    if (L.dir === 'b2e' && bal != null && q.networkFeeSats != null && amount + BigInt(q.networkFeeSats) > bal) {
      if (D.canSendIn?.()) { const p1 = pressGate(q, amount, bal); if (p1) return p1; }
      const need = amount + BigInt(q.networkFeeSats); return { label: 'Add BTC for the fee', act: 'fund', fund: { sats: Number(need - bal), need: Number(need) } };
    }
    if (payout && L.dir === 'b2e' && L.payTo.mode !== 'private' && !L.payTo.address) return { label: 'Enter an Ethereum address', off: true };
    return { label: `Swap ${COINS[SIDES[L.dir][0]].sym} → ${COINS[SIDES[L.dir][1]].sym}`, act: 'swap' };
  }
  // A high Bitcoin fee is a share of the amount, so a larger swap pays a smaller share. The quote names the amount at which the fee is comfortable (highFee.fairPay); that amount, made
  // tidy, is offered as one tap when the provider takes it and the balance can pay it (the same checks as gate()), with the share it would be. Nothing is started by the tap: it only fills
  // the amount in, and the next quote and the button say the rest.
  function nudge(q, amount) {
    const hf = q && q.highFee, t = termsFor(L.dir), [pk] = SIDES[L.dir], bal = balOf(pk);
    if (!hf || !Number.isSafeInteger(hf.fairPay) || hf.fairPay <= 0 || !amount || !t || bal == null) return null;
    const to = niceUp(hf.fairPay);
    if (to <= amount || to < t.min || to > t.max) return null;
    let ok;
    if (L.dir === 'b2e') ok = to + BigInt(q.networkFeeSats ?? LOCK_GUESS_SATS) <= bal;
    else if (fromWallet()) ok = L.pub != null && L.pub >= to + WALLET_KEEP;
    else { const add = shield ? addUnits(to, bal) : 0n; ok = add === 0n ? to <= bal : L.pub != null && L.pub >= add + WALLET_KEEP; }
    if (!ok) return null;
    return { to, sym: COINS[pk].sym, quick: tidy(plain(to, DEC)), pct: ((hf.bps * Number(amount)) / Number(to) / 100).toFixed(1) };
  }
  function pressGate(q, amount, bal) {
    if (q.blocked) return { label: 'Not at this price', off: true };
    if (q.renewed) return { label: 'Accept the new price', act: 'accept' };
    if (q.highFee && !q.feeAccepted) return { label: 'Accept the fee', act: 'acceptFee' };
    if (L.payTo.mode !== 'private' && !L.payTo.address) return { label: 'Enter an Ethereum address', off: true };
    const fee = BigInt(q.networkFeeSats ?? LOCK_GUESS_SATS), send = amount + (fee * 3n + 1n) / 2n - (bal ?? 0n);
    if (send <= 546n) return null;
    return { label: `Swap ${fmt(amount)} BTC → ETH`, act: 'bpress', fund: { sats: Number(send) } };
  }
  const rows = (rs) => rs.map(([k, v, c, r, html]) => `<div${r ? ` class="${r}"` : ''}><dt>${esc(k)}</dt><dd${c ? ` class="${c}"` : ''}>${html ? v : esc(v)}</dd></div>`).join('');
  const fillBtn = (v, txt) => `<button type="button" class="fill" data-quick="${esc(tidy(plain(v, DEC)))}">${esc(txt)}</button>`;
  function preview() {
    const m = L.mk, t = termsFor(L.dir), [pk] = SIDES[L.dir], c = COINS[pk], amount = amountBase();
    if (!m || (!m.rate && !t)) return null;
    const ts = (m.providers || []).map((p) => p[L.dir]).filter(Boolean), now0 = ts.reduce((a, s) => { const n = s.available != null && s.available < s.max ? s.available : s.max; return n >= s.min && n > a ? n : a; }, 0n);
    const out = [];
    if (m.rate) out.push(['Market', (L.dir === 'b2e' ? rateText(m.rate) : `1 ETH = ${tidy((1 / m.rate).toFixed(6))} BTC`) + (m.rateAt ? ` (price from ${Math.max(1, Math.round((Date.now() / 1000 - m.rateAt) / 60))} min ago)` : ''), '']);
    if (!m.rate) out.push(['Market', 'price not read just now', '']);
    if (!ts.length) out.push(['Providers', m.unreached ? 'not reached just now: check your connection' : 'none online right now', 'warn']);
    else {
      const lo = t ? t.min : ts[0].min, hi = t ? t.max : now0, fills = hi >= lo && hi > 0n;
      const most = mostOf(hi);
      out.push(['Limits', fills ? `${fillBtn(lo, fmt(lo))}\u2060–\u2060${fillBtn(most, fmt(most))} ${esc(c.sym)}` : 'none until a provider refills', fills && !(amount && t && (amount < t.min || amount > t.max)) ? '' : 'warn', '', fills]);
      out.push([ts.length === 1 ? 'Provider' : 'Providers', ts.length === 1 ? (m.providers.find((p) => p[L.dir])?.name || 'Provider') : `${ts.length} online`, '']);
    }
    if (amount && !D.unlocked) out.push(['Price', 'after you sign in', '']);
    return out;
  }
  function splitRows(q) {
    const n = q.split.legs.length, sym = COINS.eth.sym, bsym = COINS.btc.sym;
    return [
      ['Providers', `Best price across ${n} providers`, ''],
      ...q.split.legs.map((l) => [l.provider?.name || 'Provider', `${fmt(l.pay)} ${bsym} → ${fmt(l.get)} ${sym}`, '']),
      ...(q.split.single ? [['One provider', `${fmt(q.split.single.get)} ${sym} (${q.split.single.provider?.name || 'Provider'})`, '']] : [['One provider', 'none can take this much', '']]),
    ];
  }
  function paintRcpt() {
    const rc = $('a-rcpt'), q = L.q;
    if (!q) { const pv = !pair ? preview() : null; rc.hidden = !pv; rc.innerHTML = pv ? rows(pv) : ''; return; }
    const mk = marketText(q.vsMarketBps), c = cost(q), e2b = L.dir === 'e2b', out = COINS[e2b ? 'btc' : 'eth'].sym, feeSats = Number(e2b ? q.takeFeeSats : q.networkFeeSats);
    const rows0 = [
      ['Market rate', q.market ? (L.dir === 'b2e' ? rateText(q.market) : `1 ETH = ${tidy((1 / q.market).toFixed(6))} BTC`) : 'not available', q.market ? '' : 'warn'],
      ...(mk ? [q.vsMarketBps <= -5 && !q.blocked ? ['Fee', `${smallAmt(c.fee, out)} \u00b7 ${(-q.vsMarketBps / 100).toFixed(2)}%`, ''] : ['You get', mk, q.blocked ? 'err' : '']] : []),
      ...(feeSats > 0 ? [['Bitcoin network fee', `≈ ${feeSats.toLocaleString('en-US')} sats${q.split ? ' for all parts' : e2b ? ', taken from your BTC' : ''}`, '']] : []),
      ['You receive', `${fmt(c.get)} ${out}`, c.allInBps > ALL_IN_WARN_BPS ? 'warn' : '', 'total'],
      ...(c.effective ? [['Effective rate', c.effective, '', 'sub']] : []),
      ['Time', etaSpan(q.etaSecs), '', 'sub'],
      ...(q.split ? splitRows(q) : [['Provider', q.provider?.name || 'Provider', '', 'sub']]),
      ['Stay', 'Keep this page open until it says Done', '', 'sub'],
      ['If it stops', q.stopText || (L.dir === 'b2e' ? 'BTC returns after about a day' : 'ETH returns after about 4 hours'), '', 'sub'],
      ...(q.warnings || []).map((w) => ['Note', w, 'warn']),
    ];
    rc.hidden = false;
    rc.innerHTML = rows(rows0);
  }
  function pressCard(C) {
    if (C.dir === 'b2e') return pressCardBtc(C);
    const waits = C.phase === 'paused', sent = C.mined ? 'Deposit confirmed. Starting the swap.' : C.sent ? 'Deposit sent. The swap starts once it confirms.' : 'Confirm in your wallet.';
    return {
      id: 'press', dir: 'e2b', state: 'working', title: waits ? 'Waiting for you' : 'Adding ETH', press: true,
      detail: waits ? 'Your ETH is added. The provider has not been asked yet.' : C.cancelled ? 'Cancelled. ETH already sent stays in your private balance.' : sent,
      pay: C.amount, get: C.q ? C.q.get : 0n, steps: [{ key: 'private', title: PRIVATE_STEP, state: waits ? 'done' : 'active' }, ...E2B_STEPS.map((title, i) => ({ key: ['lock', 'match', 'claim', 'take'][i], title, state: 'todo' }))],
      etaSecs: waits ? 0 : (C.mined ? 0 : PRESS_SECS) + E2B_SECS, refundAt: null, backBy: null,
    };
  }
  function pressCardBtc(C) {
    const waits = C.phase === 'paused';
    const said = waits ? 'Your BTC is at your Bitcoin address. The provider has not been asked yet.' : C.cancelled ? 'Cancelled. BTC already sent stays at your Bitcoin address.'
      : C.mined ? 'Payment received. Starting the swap.' : C.sent ? 'Payment sent. The swap starts once Bitcoin shows it.' : 'Confirm in your Bitcoin wallet.';
    return {
      id: 'press', dir: 'b2e', state: 'working', title: waits ? 'Waiting for you' : 'Sending your BTC', press: true, detail: said,
      pay: C.amount, get: C.q ? C.q.get : 0n, steps: B2E_STEPS.map((title, i) => ({ key: ['lock', 'match', 'claim', 'take'][i], title, state: i === 0 && !waits ? 'active' : 'todo' })),
      etaSecs: waits ? 0 : PRESS_SECS + B2E_SECS, refundAt: null, backBy: null,
    };
  }
  const withPress = (r) => {
    const C = r.dir === 'e2b' ? chains.get(r.id) : null;
    if (!C) return r;
    const steps = [{ key: 'private', title: PRIVATE_STEP, state: C.landed || r.state !== 'working' ? 'done' : 'active' }, ...(r.steps || [])];
    return { ...r, steps, detail: !C.landed && r.state === 'working' ? [r.detail, 'Your ETH is being added meanwhile.'].filter(Boolean).join(' ') : r.detail };
  };
  function lockedIn(r) {
    if (r.dir !== 'e2b' || r.state !== 'working' || r.press || r.checking) return '';
    if (r.unsent) return 'Keep this page open: it sends your ETH after Bitcoin confirms. Nothing has gone to the provider yet.';
    if (r.refundAt) return `Can’t be cancelled now. It finishes, or your ETH returns to your private balance by ${clockText(r.refundAt, now())}.`;
    if (r.steps && r.steps.some((s) => s.key === 'take' && s.state === 'active')) return '';
    return 'Can’t be cancelled now. If the provider does not finish in time, your ETH returns to your private balance.';
  }
  const RECENT_SECS = 3 * 86400;
  function nextSteps(r) {
    if (r.dir === 'b2e') return payNext(r);
    if (!onNext || r.dir !== 'e2b' || r.state !== 'done' || !(r.get > 0n) || (r.at && now() - r.at > RECENT_SECS)) return '';
    const got = r.got != null && r.got > 0n ? r.got : r.get;
    return `<div class="nx"><button class="nx-b main" type="button" data-next="send" data-sats="${esc(String(got))}">Send BTC</button><a class="nx-b" href="${BTC_BOOK}" data-next="book">Use it on Tacit</a></div>`
      + `<small class="nx-n">Send it to any wallet or exchange, or use it on Tacit. To hold it in another wallet, <a href="${WALLET_SHEET}" data-next="elsewhere">import this wallet’s Bitcoin key</a>.</small>`;
  }
  function payNext(r) {
    const k = D.key ? D.key() : null;
    if (!payout || !onNext || !k || r.state !== 'done' || (r.at && now() - r.at > RECENT_SECS) || payout.want(k.pubHex, r.id)) return '';
    return `<div class="nx"><button class="nx-b" type="button" data-next="withdraw" data-id="${esc(r.id)}" data-units="${r.get > 0n ? esc(String(r.get)) : ''}">Send to an Ethereum address</button></div>`;
  }
  function paintRecs() {
    const box = recsHost || $('a-sent'), gone = dismissed(), recs = L.recs.filter((r) => !gone.has(r.id)).map(withPress);
    const brief = (rs) => { const hot = rs.filter((r) => r.state === 'working' || (r.state !== 'done' && !(r.at && now() - r.at > 86400))), fresh = rs.filter((r) => r.state === 'done' && !(r.at && now() - r.at > 86400)).slice(0, Math.max(0, 2 - hot.length)); return rs.filter((r) => hot.includes(r) || fresh.includes(r)); };
    const listed = recsHost ? recs : brief(recs), more = recs.length - listed.length;
    if (!recsHost) { const m = $('a-more'); m.hidden = more <= 0; m.innerHTML = more > 0 ? `<a href="/btc/#mine">${more === 1 ? 'One more swap' : `${more} more swaps`} on the Bridge page →</a>` : ''; }
    const shown = L.chain ? [pressCard(L.chain), ...listed] : listed;
    if (recsHost) $('a-sent').hidden = true;
    box.hidden = !shown.length;
    onRecs(recs, shown);
    box.innerHTML = shown.map((r) => {
      const cls = r.state === 'done' ? 'ok' : r.state === 'working' ? 'wait' : r.calm ? 'idle' : 'warn', [pk, gk] = SIDES[r.dir] || SIDES.b2e;
      const side = (v, k) => (v > 0n ? `${fmt(v)} ${COINS[k].sym}` : COINS[k].sym);
      const got = r.state === 'done' && r.got != null && r.got > 0n ? r.got : r.get;
      const what = r.pay > 0n || r.get > 0n ? `${side(r.pay, pk)} → ${r.pay > 0n && r.get > 0n && r.state !== 'done' ? 'about ' : ''}${side(got, gk)}${r.dir === 'e2b' && r.state !== 'done' && r.get > 0n ? ' before the Bitcoin fee' : ''}` : '';
      const eta = r.state === 'working' && r.etaSecs ? etaSpan(r.etaSecs) : '';
      const sure = lockedIn(r);
      const lockAt = r.state === 'working' && /^[0-9a-f]{64}$/.test(String(r.lockTxid || '')) ? ` <a href="https://mempool.space/tx/${esc(r.lockTxid)}" target="_blank" rel="noopener noreferrer">${r.dir === 'e2b' ? 'Provider’s BTC' : 'Your BTC payment'} ↗</a>` : '';
      const back = r.state === 'working' && r.refundAt && !sure ? `If it stops, your ${COINS[pk].sym} returns ${untilText(r.refundAt, now())} at the latest.` : '';
      const locked = r.dir === 'e2b' && (r.steps || []).some((s) => s.key === 'match' && s.state !== 'todo'), by = r.state === 'working' && r.backBy ? clockText(r.backBy, now()) : '';
      const stay = r.state !== 'working' || r.unsent ? '' : !by ? (r.dir === 'b2e' ? 'Keep this page open until your BTC has its confirmation, about 10 minutes. If you close it, reopen this page in this browser and it continues; on another browser or device it can only return your BTC, after about a day.' : 'Keep this page open.')
        : r.dir === 'b2e' ? `Keep this page open. If you close it, come back by ${by} to receive your ETH; otherwise your BTC returns after about a day.`
          : locked ? `Keep this page open until your BTC arrives. If you close it, come back by ${r.takeBy ? clockText(r.takeBy, now()) : by} at the latest to receive your BTC: after that the provider can take its BTC back and keep the ETH you sent. Coming back sooner is better; the BTC is yours the moment the provider claims.${r.watched ? ' Your BTC is also protected if you close this page: a watcher can finish the take.' : ''}` : 'Keep this page open.';
      const steps = (r.steps || []).map((s) => `<li class="${esc(s.state)}" data-step="${esc(s.key)}"><i aria-hidden="true"></i>${esc(s.title)}</li>`).join('');
      const cancel = r.press && recsHost && !L.chain.cancelled && (L.chain.phase === 'paused' || (L.chain.phase === 'adding' && !L.chain.mined)) ? ' <button class="link cx" type="button" data-press-cancel>Cancel</button>' : '';
      const legs = r.batch && Array.isArray(r.batch.legs) ? `<details class="legs"><summary>${esc(r.batch.legs.length)} parts, one per provider</summary><ul>${r.batch.legs.map((l) => `<li data-leg="${esc(l.id)}" class="${esc(l.state)}"><b>${esc(l.provider || 'Provider')}</b> ${esc(`${fmt(l.pay)} ${COINS.btc.sym} → ${l.state === 'returned' || l.state === 'stopped' ? 'returned' : `${l.state === 'done' && l.got > 0n ? '' : 'about '}${fmt(l.state === 'done' && l.got > 0n ? l.got : l.get)} ${COINS.eth.sym}`}`)}<br><small>${esc([l.title, l.detail, l.state === 'working' && l.refundAt ? `If it stops, this part’s BTC returns ${untilText(l.refundAt, now())} at the latest.` : ''].filter(Boolean).join('. ').replace(/\.\./g, '.'))}</small></li>`).join('')}</ul></details>` : '';
      return `<div class="${cls}${r.press ? ' press' : ''}" data-rec="${esc(r.id)}"><span><i class="dot" aria-hidden="true"></i><b>${esc(r.title)}</b></span><span>${eta ? esc(eta) : ''}${r.state === 'working' || r.press ? cancel : ` <button class="link" type="button" data-dismiss="${esc(r.id)}" aria-label="Dismiss">×</button>`}</span>
        ${what ? `<span class="what">${esc(what)}</span>` : ''}${steps ? `<ol class="stp${r.steps.length === 5 ? ' s5' : ''}">${steps}</ol>` : ''}${r.detail || back ? `<small>${esc([r.detail, back].filter(Boolean).join(' '))}${lockAt}</small>` : ''}${legs}${sure ? `<small class="sure">${esc(sure)}</small>` : ''}${r.act ? `<small class="slow"><button class="link" type="button" data-rec-act="${esc(r.id)}">${esc(r.act)}</button></small>` : ''}${r.stuck && r.slow ? `<small class="slow">${esc(r.slow)} <button class="link" type="button" data-check-again="${esc(r.id)}">Check again</button></small>` : ''}${stay && !r.press ? `<small class="stay${by ? ' by' : ''}">${esc(stay)}</small>` : ''}${payLine(r)}${nextSteps(r)}</div>`;
    }).join('');
  }
  const doc0 = host.ownerDocument || document;
  let srcWas = false;
  function paintSrc() {
    const m = $('a-srcm'), open = !!L.srcOpen && pickable();
    $('a-pay').classList.toggle('srcopen', open);
    if (pickable()) $('a-pay-coin').setAttribute('aria-expanded', String(open));
    m.hidden = !open;
    const opened = open && !srcWas; srcWas = open;
    if (!open) return;
    const priv = heldOf('eth');
    const row = (src, mark, name, sub, bal) => `<button type="button" role="option" class="srcr" data-src="${src}" aria-selected="${L.src === src}"><svg class="tk" aria-hidden="true"><use href="#${mark}"/></svg><span><b>${name}</b><small>${sub}</small></span><em class="num">${bal}</em></button>`;
    const html = row('private', 'tk-teth', 'tETH', 'your private balance', priv == null ? '' : fmt(priv)) + row('wallet', 'tk-eth', 'ETH', 'your wallet', L.pub == null ? '' : fmt(L.pub))
      + '<p class="srcn">From your wallet, your ETH is added to your private balance first, then swapped.</p>';
    if (m.dataset.h !== html) { const at = doc0.activeElement?.closest?.('[data-src]')?.dataset.src; m.innerHTML = html; m.dataset.h = html; if (at) m.querySelector(`[data-src="${at}"]`)?.focus?.({ preventScroll: true }); }
    if (opened) (m.querySelector('[aria-selected="true"]') || m.querySelector('[data-src]'))?.focus?.({ preventScroll: true });
  }
  const chooseSrc = (src) => {
    L.srcOpen = false;
    if (L.busy || L.chain || (src !== 'private' && src !== 'wallet')) { paint(); return; }
    if (src !== L.src) { L.src = src; L.sticky = false; if (L.cls === 'err' || L.cls === 'warn') say(''); onState(); }
    paint();
    $('a-pay-coin').focus?.({ preventScroll: true });
  };
  function paint() {
    if (!mounted) return;
    const [p0, g] = sides(), [pk, gk] = SIDES[L.dir], wlt = fromWallet(), p = wlt ? WALLET_COIN : p0, pick = pickable();
    $('a-pay-coin').innerHTML = coin(p) + (pick ? '<span class="car" aria-hidden="true"></span>' : ''); $('a-get-coin').innerHTML = coin(g);
    $('a-pay-coin').classList.toggle('srcpick', pick);
    if (pick) { $('a-pay-coin').setAttribute('role', 'button'); $('a-pay-coin').setAttribute('tabindex', '0'); $('a-pay-coin').setAttribute('aria-haspopup', 'listbox'); $('a-pay-coin').setAttribute('aria-expanded', String(!!L.srcOpen)); $('a-pay-coin').setAttribute('aria-label', `Pay with ${wlt ? 'ETH from your wallet' : 'private ETH'}: choose`); }
    else { for (const a of ['role', 'tabindex', 'aria-haspopup', 'aria-expanded']) $('a-pay-coin').removeAttribute(a); $('a-pay-coin').setAttribute('aria-label', `Pay with ${p.sym}`); L.srcOpen = false; }
    $('a-get-coin').setAttribute('aria-label', `Get ${g.sym}`);
    $('a-pay-at').innerHTML = `<svg class="tk xs" aria-hidden="true"><use href="#${p.at}"/></svg>${esc(p.where)}`;
    paintSrc();
    $('a-get-at').innerHTML = `<svg class="tk xs" aria-hidden="true"><use href="#${g.at}"/></svg>${esc(g.where)}`;
    const bp = balOf(pk), bg = balOf(gk), hp = heldOf(pk), hg = heldOf(gk);
    const confirming = (k) => (k === 'btc' && L.bal.pending > 0n ? ` · ${fmt(L.bal.pending)} BTC confirming` : '');
    const unread = (k) => (k === 'btc' ? L.unread?.btc : L.unread?.eth);
    $('a-bal').textContent = !D.unlocked || !pair ? '' : hp == null ? (unread(pk) ? `${p.sym} balance not read yet: trying again` : 'Reading your balance…')
      : wlt ? (L.pub == null ? `${fmt(hp)} ETH private` : `Balance ${fmt(L.pub)} ETH in your wallet${hp > 0n ? ` · ${fmt(hp)} ETH private` : ''}`)
        : `Balance ${fmt(hp)} ${p.sym}${pk === 'eth' && shield && L.pub > 0n ? ` private · ${fmt(L.pub)} ETH in your wallet` : ''}${confirming(pk)}`;
    $('a-get-bal').textContent = !D.unlocked || !pair || hg == null ? '' : `Balance ${fmt(hg)} ${g.sym}${confirming(gk)}`;
    const wal = pk === 'eth' && shield && L.pub > WALLET_KEEP ? L.pub - WALLET_KEEP : 0n;
    const max = wlt ? wal : bp != null && (bp > 0n || wal > 0n) ? (pk === 'btc' ? bp - BigInt(L.q?.networkFeeSats ?? LOCK_GUESS_SATS) : bp + wal) : 0n;
    const tq = termsFor(L.dir), cap = tq && tq.max >= tq.min ? mostOf(tq.max) : null, top = cap != null && max > cap ? cap : max;
    $('a-quick').innerHTML = !PAUSED && top > 0n ? [25, 50, 100].map((n) => [n, n === 100 ? top : (top * BigInt(n)) / 100n]).filter(([, v]) => !tq || v >= tq.min).map(([n, v]) => `<button type="button" data-quick="${tidy(plain(v, DEC))}">${n === 100 ? 'Max' : `${n}%`}</button>`).join('') : '';
    const out = $('a-out'), q = L.q;
    const arrives = q && L.dir === 'e2b' && Number(q.takeFeeSats) > 0 && q.get > BigInt(q.takeFeeSats) ? q.get - BigInt(q.takeFeeSats) : q && q.get;
    const est = !q && L.mk?.estimate && amountBase() ? L.mk.estimate(L.dir, amountBase()) : null;
    out.classList.toggle('est', !!est);
    if (q) { out.textContent = fmt(arrives); out.classList.remove('ph'); } else if (est) { out.textContent = `≈ ${tidy(fmtUnits(est.get, DEC, 6))}`; out.classList.remove('ph'); } else { out.textContent = '0'; out.classList.add('ph'); }
    fit(out); fit($('a-amt'));
    paintRcpt(); paintRecs();
    const gt = gate(), go = $('a-go');
    go.textContent = gt.label; go.disabled = !!gt.off; go.dataset.act = gt.act || ''; if (gt.quick) go.dataset.quick = gt.quick; else delete go.dataset.quick; fundAsk = gt.fund || null; addAsk = gt.add || null;
    if (PAUSED && !L.chain && gt.act !== 'reopen') { if (!L.line || L.cls === 'qnote') say(esc(PAUSED_NOTE), 'qnote'); }
    else if (gt.act === 'oneclick' && !L.busy && (!L.line || L.cls === 'qnote')) say(`${wlt ? `Adds ${fmt(gt.add)} ETH from your wallet to your private balance, then swaps it. If the swap stops, the ETH returns to your private balance.` : L.pub != null && gt.add ? `Adds ${fmt(gt.add)} ETH from your wallet first, then swaps.` : ONE_PRESS}<small>${esc(SHIELD_NOTE)}</small>`, 'qnote');
    else if (gt.act === 'bpress' && !L.busy && (!L.line || L.cls === 'qnote')) say(`${ONE_PRESS_BTC}<small>${esc(BTC_NOTE)}</small>`, 'qnote');
    else if (gt.act === 'unlock' && !L.line && !L.chain) say(HOW, 'qnote');
    else if (gt.act !== 'unlock' && gt.act !== 'oneclick' && gt.act !== 'bpress' && L.cls === 'qnote') say('');
    paintPayTo();
    $('a-amt').disabled = !!L.chain || PAUSED; $('a-flip').disabled = PAUSED;
    for (const id of ['a-pay', 'a-get']) $(id).style.opacity = PAUSED && !L.chain ? '0.5' : '';
    if (L.awaitIn && (L.dir !== 'b2e' || amountBase() !== L.awaitIn.amount)) L.awaitIn = null;
    else if (L.awaitIn && gt.act === 'swap' && !L.busy) { L.awaitIn = null; L.sticky = false; setTimeout(() => swap(), 0); }
    if (L.chain) { }
    else if (!pair && L.openErr) say(esc(L.openErr), 'err'); // kept under "Try again", whatever cleared the line since
    else if (L.qErr && !L.busy) say(esc(L.qErr), 'err');
    else if (L.q?.blocked && !L.busy) say(esc(L.q.blocked.charAt(0).toUpperCase() + L.q.blocked.slice(1) + (/[.!?]$/.test(L.q.blocked) ? '' : '.')), 'err');
    else if (gt.short && !L.busy) say(`${esc(gt.short)}${gt.alt ? ` <button class="link" type="button" data-src="${esc(gt.alt.src)}">${esc(gt.alt.text)}</button>` : ''}`, 'warn');
    else if (L.q?.highFee && !L.q.feeAccepted && !L.q.renewed && !L.busy) {
      const asks = /^Accept the fee/.test(gt.label || ''), nd = nudge(L.q, amountBase()), head = `Network fee ≈ ${L.q.highFee.sats.toLocaleString('en-US')} sats (${(L.q.highFee.bps / 100).toFixed(1)}% of the amount).`;
      const btn = (cap) => `<button class="link" type="button" data-quick="${esc(nd.quick)}">${esc(`${cap ? 'Swap' : 'swap'} ${fmt(nd.to)} ${nd.sym} instead`)}</button>`;
      say(nd ? `${esc(head)} ${asks ? `${esc('Accept it, or')} ${btn(false)}${esc(` (fee\u00a0about\u00a0${nd.pct}%).`)}` : `${btn(true)}${esc(` for a fee of about\u00a0${nd.pct}%.`)}`}`
        : esc(`${head}${asks ? ' Accept it, or swap more.' : ' A larger amount pays a smaller share of it.'}`), asks ? 'warn' : 'qnote');
    }
    else if (L.cls === 'err' && !L.busy && !L.sticky) say('');
  }

  let ptShown = '', ptFee = { units: null, fee: null, net: null, at: 0 };
  const ptShort = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
  function paintPayTo() {
    const box = $('a-payto');
    const k = payout && D.unlocked && D.key ? D.key() : null, q = L.q;
    const on = !!(k && pair && L.dir === 'b2e' && !L.chain && amountBase());
    box.hidden = !on;
    if (!on) return;
    const own = payout.tacitAddress(k.priv);
    if (ptShown !== k.pubHex) {
      ptShown = k.pubHex;
      box.innerHTML = `<fieldset class="pt"><legend>Receive as</legend>
        <label><input type="radio" name="a-pt" value="private" checked><span>Private ETH (stays in your wallet)</span></label>
        <label><input type="radio" name="a-pt" value="tacit"><span>Your Tacit Ethereum address <code class="num" id="a-pt-own"></code></span></label>
        <label><input type="radio" name="a-pt" value="other"><span>Another Ethereum address</span></label>
        <input id="a-pt-addr" placeholder="0x…" autocomplete="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" aria-label="Ethereum address" hidden>
        <p class="pt-say" id="a-pt-say" role="status"></p></fieldset>`;
      L.payTo = { mode: 'private', address: null };
    }
    $('a-pt-own').textContent = ptShort(own);
    $('a-pt-own').title = own;
    const mode = L.payTo.mode;
    $('a-pt-addr').hidden = mode !== 'other';
    const ptSay = $('a-pt-say');
    if (mode === 'private') { ptSay.textContent = ''; ptSay.className = 'pt-say'; return; }
    if (mode === 'other' && !L.payTo.address) {
      const t = $('a-pt-addr').value.trim(), c = payout.checkAddress(t);
      ptSay.textContent = t && !c.ok ? c.why : 'Sent once your ETH arrives. A small fee comes out of it.'; ptSay.className = `pt-say${t && !c.ok ? ' err' : ''}`;
      return;
    }
    const units = q && q.dir === 'b2e' ? q.get : null;
    if (units && (ptFee.units !== units || Date.now() - ptFee.at > 60000)) {
      ptFee = { units, fee: null, net: null, at: Date.now() };
      payout.quote(units).then((f) => { if (ptFee.units === units) { ptFee = { ...ptFee, ...f }; paintPayTo(); } }, () => {});
    }
    const fee = ptFee.units === units ? ptFee : null;
    ptSay.className = 'pt-say';
    ptSay.textContent = `${fee && fee.fee != null ? `Fee ≈ ${fmt(fee.fee)} ETH. About ${fmt(fee.net)} ETH arrives at ${ptShort(L.payTo.address)}.` : 'Reading the fee…'} `
      + 'It is public from that address on. Sending it all right after the swap makes the two easy to match; kept private, they are not.';
  }
  const early = () => { D.load?.()?.catch?.(() => {}); };
  for (const ev of ['pointerdown', 'focusin']) host.addEventListener(ev, early, { once: true, passive: true });
  host.addEventListener('change', (e) => {
    if (e.target.name !== 'a-pt') return;
    const k = D.key ? D.key() : null, mode = e.target.value;
    L.payTo = { mode, address: mode === 'tacit' && k && payout ? payout.tacitAddress(k.priv) : mode === 'other' ? (payout.checkAddress($('a-pt-addr').value).address || null) : null };
    paint();
    if (mode === 'other') $('a-pt-addr').focus();
  });
  host.addEventListener('input', (e) => {
    if (e.target.id !== 'a-pt-addr') return;
    const c = payout.checkAddress(e.target.value);
    L.payTo = { mode: 'other', address: c.ok ? c.address : null };
    paint();
  });

  let warmed = false;
  function warm() {
    if (warmed) return;
    warmed = true;
    D.warm?.();
    if (getUx) Promise.resolve().then(getUx).then((ux) => ux.fetchEvents?.({ include: ['wraps'] })).catch(() => {});
    if (shield && L.dir === 'e2b') shield.warm?.();
  }
  async function unlock() {
    warm();
    try { await D.signIn(); } catch (e) { if (!e?.unlockCancelled) say(esc(plainError(e)), 'err'); return; }
    L.unlocked = D.unlocked; if (!L.sticky) say(''); paint(); await begin();
  }
  function keepStarted(recs, id) {
    const mine = L.recs.find((x) => x.id === id);
    L.recs = !mine || recs.some((x) => x.id === id) ? recs : [mine, ...recs];
  }
  async function swap() {
    const q = L.q; if (!q || q.blocked || L.busy) return;
    if (q.renewed) return;
    if (q.expiresAt - now() < START_SECS) { say('That quote is about to expire. Getting a new one.'); requote(true, true); return; }
    L.busy = true; L.sticky = false; say('Starting the swap…'); paint();
    const g = gen, p = pair;
    try {
      const r = await p.start(q);
      if (g !== gen) return;
      const to = payToNow();
      const listed = await p.records().catch(() => null);
      if (g !== gen) return;
      if (Array.isArray(listed)) L.recs = listed;
      L.amt = ''; $('a-amt').value = ''; L.q = null; L.qErr = '';
      say(''); paintRecs();
      payChosen(r.id, to);
      const recs = await (recovering ? Promise.reject() : p.pump()).catch(async () => p.records().catch(() => L.recs));
      if (g !== gen) return;
      keepStarted(recs, r.id);
      known.set(r.id, 'working');
      onState();
      follow(POLL_MS);
    } catch (e) {
      if (g === gen) {
        say(esc(plainError(e)), 'err'); L.sticky = true;
        if (e && e.requote) { L.q = null; requote(true); }
      }
    }
    finally { if (g === gen) { L.busy = false; paint(); } }
    if (g === gen) readMe(true);
  }
  const ethLink = (h) => (h ? ` <a href="https://etherscan.io/tx/${esc(h)}" target="_blank" rel="noopener noreferrer">${esc(String(h).slice(0, 10))}…↗</a>` : '');
  const ethOf = (wei) => tidy(fmtUnits(wei, 18, 8));
  let slowTimer = 0;
  function addStep(k, d) {
    clearTimeout(slowTimer);
    if (k === 'wallet') say('Finding your Ethereum wallet…');
    else if (k === 'quote') say('Getting the fee…');
    else if (k === 'prepare') say('Preparing the deposit…');
    else if (k === 'confirm') say(`Confirm in your wallet: ${esc(ethOf(d.wei))} ETH plus a ${esc(ethOf(d.tip))} ETH fee, from ${esc(String(d.from).slice(0, 6))}…${esc(String(d.from).slice(-4))}. Your wallet adds its network fee.`);
    else if (k === 'sent') {
      say(`Adding ETH… Deposit sent${ethLink(d)}, waiting for Ethereum.`);
      slowTimer = setTimeout(() => { if (L.adding) say(`Adding ETH… The deposit${ethLink(d)} is slow: Ethereum is busy. Nothing to resend; this page keeps checking.`); }, 3 * 60e3);
    } else if (k === 'proving') say(`Adding ETH… Deposit landed${ethLink(d)}. Finishing, about a minute.`);
    else if (k === 'landed') say('Adding ETH… Done. Reading your balance…');
  }
  async function addError(e) {
    if (e?.html) return e.html;
    if (e?.userStopped || e?.code === 4001) return 'Nothing was sent.';
    if (e?.kept) return esc(`${await Promise.resolve(shield.relayWords?.(e)).catch(() => '') || plainError(e)} Your deposit is safe. This page finishes it now, or on your next visit.`);
    return esc(plainError(e));
  }
  async function waitLanded() {
    for (let i = 0; i < 24 && L.open && pair; i++) {
      await readMe(true);
      const amount = amountBase();
      if (!amount || L.dir !== 'e2b' || (L.bal.eth != null && L.bal.eth >= amount) || (pair?.covers && (await pair.covers(amount).catch(() => false)))) break;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  const cancelLink = () => ' <button class="link" type="button" data-press-cancel>Cancel</button>';
  const keptLine = (C) => (C.dir === 'b2e' ? 'Your BTC stays at your Bitcoin address: nothing was swapped.' : 'Your ETH stays in your private balance: nothing was swapped.');
  function pressSay(C, h, cls = '') {
    if (L.chain !== C) return;
    say(`${h}${!C.cancelled && C.phase === 'adding' && !C.mined ? cancelLink() : ''}`, cls);
    paintRecs();
  }
  function pressStep(C, k, d) {
    clearTimeout(slowTimer);
    if (k === 'sent') C.sent = true;
    if (L.chain !== C) return;
    if (C.cancelled) { pressSay(C, cancelledLine(C)); return; }
    if (k === 'wallet') pressSay(C, 'Finding your Ethereum wallet…');
    else if (k === 'quote') pressSay(C, 'Getting the fee…');
    else if (k === 'prepare') pressSay(C, 'Preparing the deposit…');
    else if (k === 'confirm') pressSay(C, `Confirm in your wallet: ${esc(ethOf(d.wei))} ETH plus a ${esc(ethOf(d.tip))} ETH fee, from ${esc(String(d.from).slice(0, 6))}…${esc(String(d.from).slice(-4))}. Your wallet adds its network fee.`);
    else if (k === 'sent') {
      pressSay(C, `Deposit sent${ethLink(d)}. The swap starts once it confirms.`);
      slowTimer = setTimeout(() => { if (L.chain === C && !C.mined) pressSay(C, `The deposit${ethLink(d)} is slow: Ethereum is busy. Nothing to resend.`); }, 3 * 60e3);
    } else if (k === 'mined') pressSay(C, `Deposit confirmed${ethLink(d.hash)}. Starting the swap…`);
  }
  const cancelledLine = (C) => (C.dir === 'b2e' ? (C.sent ? 'Cancelled. The payment is sent, so its BTC arrives at your Bitcoin address; Send BTC below sends it anywhere.' : 'Cancelled. Decline the payment in your wallet and nothing is sent.')
    : C.sent ? 'Cancelled. The deposit is sent, so its ETH lands in your private balance, ready for a later swap.'
    : 'Cancelled. Decline the deposit in your wallet and nothing is sent. If it goes ahead, its ETH stays in your private balance.');
  function cancelPress() {
    const C = L.chain;
    if (!C || C.cancelled) return;
    if (C.phase === 'paused') { endPress(C, C.dir === 'b2e' ? 'Nothing was swapped. Your BTC is at your Bitcoin address.' : 'Nothing was swapped. Your ETH is in your private balance.', ''); return; }
    if (C.phase !== 'adding' || C.mined) return;
    C.cancelled = true; L.sticky = true;
    pressSay(C, cancelledLine(C));
  }
  function endPress(C, h, cls = 'err', raw = false) {
    if (L.chain !== C) return;
    C.phase = 'ended'; L.chain = null; L.sticky = !!h;
    say(raw ? h : esc(h), cls); paint();
    requote(true);
  }
  async function oneClick(add) {
    const k = D.key ? D.key() : null, q = L.q, amount = amountBase();
    if (!k || !shield || L.chain || L.busy || L.adding || !add || !q || !amount || q.blocked || q.renewed || (q.highFee && !q.feeAccepted)) return;
    const g = gen;
    const C = L.chain = { dir: 'e2b', phase: 'adding', amount, add, q, sent: false, mined: false, landed: false, cancelled: false, coming: add, id: null, payTo: null };
    L.adding = true; L.sticky = false; paint();
    let minedNow;
    const mined = new Promise((r) => { minedNow = r; });
    const landing = shield.start({ key: k, units: add, onStep: (s, d) => { if (s === 'mined') { C.mined = true; C.coming = BigInt(d?.units ?? add); minedNow(d); } pressStep(C, s, d); } });
    const landed = landing.then(() => { C.landed = true; }, (e) => { C.landErr = e; throw e; });
    landed.catch(() => {});
    const first = await Promise.race([mined.then(() => 'mined'), landed.then(() => 'landed', (e) => ({ e }))]);
    if (g !== gen) return;
    if (first && first.e) {
      const e = first.e;
      C.phase = 'ended'; L.chain = null; L.adding = false; clearTimeout(slowTimer);
      if (e?.kept) { say(''); paint(); resumeAdd(); return; }
      say(await addError(e), 'err'); L.sticky = true; paint(); requote(true);
      return;
    }
    if (C.cancelled) {
      L.chain = null; C.phase = 'ended'; paint();
      try { await landing; await waitLanded(); say('Your ETH is in your private balance. No swap was started.', 'ok'); }
      catch (e) { if (e?.kept) resumeAdd(); else say(await addError(e), 'err'); }
      finally { L.adding = false; paint(); }
      return;
    }
    afterLanding(C, landing);
    await startPress(C);
  }
  function afterLanding(C, landing) {
    const g = gen;
    landing.then(async () => {
      if (g !== gen) return;
      L.adding = false; C.landed = true;
      await readMe(true);
      if (C.id && pair) { pair.prepare?.(C.amount)?.catch?.(() => {}); follow(1000); }
      paint();
    }, async (e) => {
      if (g !== gen) return;
      L.adding = false;
      if (e?.kept) resumeAdd(); else { say(await addError(e), 'err'); L.sticky = true; paint(); }
    });
  }
  async function startPress(C) {
    const g = gen, p = pair;
    if (!p || L.chain !== C) return;
    C.phase = 'starting'; paint();
    let q = C.q;
    for (let tries = 0; ; tries++) {
      if (g !== gen || L.chain !== C) return;
      if (!q || q.expiresAt - now() < START_SECS) {
        let nq;
        try { nq = await p.quote({ dir: C.dir, amount: C.amount }); } catch (e) { if (g === gen) endPress(C, `${plainError(e)} ${keptLine(C)}`); return; }
        if (g !== gen || L.chain !== C) return;
        if (nq.blocked) { endPress(C, `${nq.blocked.charAt(0).toUpperCase()}${nq.blocked.slice(1)}. ${keptLine(C)}`); return; }
        if (worseThan(C.q, nq)) { pausePress(C, nq, 'price'); return; }
        if (nq.highFee && !C.q.feeAccepted) { pausePress(C, nq, 'fee'); return; }
        q = { ...nq, feeAccepted: !!C.q.feeAccepted };
      }
      try {
        const r = await p.start(q, C.dir === 'b2e' ? { coins: C.coins } : { coming: C.landed ? null : C.coming });
        if (g !== gen) return;
        const listed = await p.records().catch(() => null);
        if (g !== gen) return;
        if (Array.isArray(listed)) L.recs = listed;
        C.phase = 'started'; C.id = r.id; if (C.dir === 'e2b') chains.set(r.id, C); L.chain = null; clearTimeout(slowTimer);
        payChosen(r.id, C.payTo);
        L.amt = ''; $('a-amt').value = ''; L.q = null; L.qErr = ''; L.sticky = false;
        say(''); paint();
        if (C.dir === 'e2b' && C.landed && pair) pair.prepare?.(C.amount)?.catch?.(() => {});
        const recs = await (recovering ? Promise.reject() : p.pump()).catch(async () => p.records().catch(() => L.recs));
        if (g !== gen) return;
        keepStarted(recs, r.id);
        known.set(r.id, 'working');
        onState(); paint(); follow(POLL_MS);
        (recsHost || host).querySelector(`[data-rec="${CSS.escape(r.id)}"]`)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
        return;
      } catch (e) {
        if (g !== gen) return;
        if (e && e.requote && tries < 1) { q = null; continue; }
        endPress(C, `${plainError(e)} ${keptLine(C)}`);
        return;
      }
    }
  }
  function pausePress(C, nq, why) {
    C.phase = 'paused'; C.why = why; C.next = nq;
    L.q = why === 'price' ? { ...nq, renewed: { get: C.q.get } } : nq;
    L.sticky = true;
    const arrives = (x) => (Number(x.takeFeeSats) > 0 && x.get > BigInt(x.takeFeeSats) ? x.get - BigInt(x.takeFeeSats) : x.get);
    const keep = C.dir === 'b2e' ? 'keep your BTC at your Tacit wallet’s address' : 'keep your ETH private', gets = COINS[SIDES[C.dir][1]].sym;
    const h = why === 'price'
      ? `The price moved ${C.dir === 'b2e' ? 'while your BTC was on its way' : 'while your ETH was made private'}: ${esc(fmt(arrives(C.q)))} → ${esc(fmt(arrives(nq)))} ${gets}. Accept the new price to go on, or cancel and ${keep}.`
      : `The Bitcoin fee is now about ${esc(nq.highFee.sats.toLocaleString('en-US'))} sats, ${esc((nq.highFee.bps / 100).toFixed(1))}% of the amount. Accept it to go on, or cancel and ${keep}.`;
    say(`${h}${cancelLink()}`, 'warn');
    paint();
  }
  function acceptPress() {
    const C = L.chain;
    if (!C || C.phase !== 'paused' || !C.next) return;
    C.q = { ...C.next, renewed: null, feeAccepted: C.why === 'fee' ? true : !!C.q.feeAccepted }; C.next = null;
    L.sticky = false; say('Starting the swap…');
    startPress(C);
  }

  const btcOf = (sats) => `${tidy(fmtUnits(BigInt(sats), 8, 8))} BTC`;
  const ARRIVE_TRIES = 40, ARRIVE_MS = 3000;
  async function oneClickBtc(fund) {
    const q = L.q, amount = amountBase(), sats = Number(fund?.sats || 0);
    if (L.chain || L.busy || !q || !amount || !(sats > 546) || q.blocked || q.renewed || (q.highFee && !q.feeAccepted) || !D.sendIn) return;
    const g = gen, p = pair;
    const C = L.chain = { dir: 'b2e', phase: 'adding', amount, q, sats, sent: false, mined: false, landed: true, cancelled: false, coins: null, id: null, payTo: payToNow() };
    L.sticky = false; paint();
    pressSay(C, `Confirm in your Bitcoin wallet: ${esc(btcOf(sats))} (${esc(sats.toLocaleString('en-US'))} sats) to your Bitcoin address. It starts the swap. Your wallet adds its network fee.`);
    let sent;
    try { sent = await D.sendIn(sats); } catch (e) {
      if (g !== gen || L.chain !== C) return;
      if (e?.carriers) { endPress(C, '', 'warn'); offerSafeIn(C); return; }
      if (e?.scanFailed) { endPress(C, String(e.message || 'The coins of your Bitcoin wallet could not be checked just now, so nothing was sent. Try again in a moment.'), 'err'); return; }
      const m = String(e?.message || e || '');
      endPress(C, /reject|cancel|denied|declin|user/i.test(m) ? 'Nothing was sent.' : `${plainError(e)} Nothing was sent.`, /reject|cancel|denied|declin|user/i.test(m) ? '' : 'err');
      return;
    }
    if (g !== gen || L.chain !== C) return;
    C.sent = true; C.txid = sent.txid;
    const link = /^[0-9a-f]{64}$/.test(C.txid || '') ? ` <a href="https://mempool.space/tx/${esc(C.txid)}" target="_blank" rel="noopener noreferrer">${esc(C.txid.slice(0, 10))}…↗</a>` : '';
    pressSay(C, `Payment sent${link}. The swap starts once Bitcoin shows it, in a few seconds.`);
    for (let i = 0; i < ARRIVE_TRIES && g === gen && L.chain === C && !C.cancelled; i++) {
      const cs = /^[0-9a-f]{64}$/.test(C.txid || '') ? await p.arriving(C.txid).catch(() => []) : [];
      if (cs.length) { C.coins = cs; break; }
      await new Promise((r) => setTimeout(r, ARRIVE_MS));
    }
    if (g !== gen || L.chain !== C) return;
    if (C.cancelled) { endPress(C, 'Cancelled. Your BTC is at your Bitcoin address; Send BTC below sends it anywhere.', ''); readMe(true); return; }
    if (!C.coins) { endPress(C, `The payment${link} is not showing on Bitcoin yet. Nothing was swapped: once it arrives, its sats are at your Tacit wallet’s Bitcoin address, and the swap can be pressed again.`, 'err', true); return; }
    C.mined = true;
    await startPress(C);
  }

  function offerSafeIn(C) {
    const addr = opened?.bitcoin?.address || (pair?.address ? pair.address().btc : null);
    L.awaitIn = addr ? { amount: C.amount, at: Date.now() } : null;
    L.sticky = true;
    say(`<b>Your Bitcoin wallet holds TAC on some of its coins.</b> Sending from it now could spend them as plain sats and lose the TAC, so it was not asked.`
      + (addr ? `<span class="safe">Send exactly <b class="num">${esc(C.sats.toLocaleString('en-US'))} sats</b> (${esc(btcOf(C.sats))}) to your Tacit wallet’s Bitcoin address from a wallet or account that holds no TAC: <code class="num">${esc(addr)}</code> <button class="link" type="button" data-copy="${esc(addr)}">Copy address</button> <button class="link" type="button" data-copy="${esc(btcOf(C.sats).replace(' BTC', ''))}">Copy amount</button>. This page swaps it once Bitcoin confirms the payment, about ten minutes.</span>` : '')
      + `<span class="safe">Or move the TAC to your Tacit wallet first, in the <a href="/classic.html">classic app</a> under Holdings, then press again.</span>`, 'warn');
    paint();
  }

  const payToNow = () => (payout && L.dir === 'b2e' && L.payTo.mode !== 'private' && L.payTo.address ? L.payTo.address : null);
  function payChosen(id, to) {
    const k = D.key ? D.key() : null;
    if (!payout || !to || !k) return;
    payout.choose(k.pubHex, id, { to, state: 'waiting' });
  }
  let paying = false;
  async function payDue() {
    const k = D.key ? D.key() : null;
    if (!payout || paying || !k) return;
    const due = L.recs.find((r) => {
      if (r.dir !== 'b2e' || !(r.get > 0n) || !(r.steps || []).some((s) => s.key === 'claim' && s.state === 'done')) return false;
      const w = payout.want(k.pubHex, r.id);
      return w && (w.state === 'waiting' || (w.state === 'sending' && Date.now() - Number(w.tried || 0) > 15 * 60e3)) && Date.now() >= Number(w.nextAt || 0);
    });
    if (!due) return;
    const run = async () => {
      const w = payout.want(k.pubHex, due.id);
      if (!w || w.state === 'sent') return;
      paying = true;
      payout.choose(k.pubHex, due.id, { state: 'sending', tried: Date.now(), kept: true }); paintRecs();
      try {
        // (a try begun before, whose end this page did not see, may have been carried out: it goes on with its own note or not at all. `kept`: this record names that note)
        const r = await payout.send({ key: k, units: due.get, to: w.to, from: w.from || null, again: !!w.tried && !w.kept, onNote: (from) => payout.choose(k.pubHex, due.id, { from }) });
        payout.choose(k.pubHex, due.id, { state: 'sent', tx: r.txHash, net: String(r.net), fee: String(r.fee) });
        notify('ETH sent to your address');
      } catch (e) {
        const tries = Number(w.tries || 0) + 1;
        const why = plainError(e, 'The relay did not take it.');
        payout.choose(k.pubHex, due.id, e?.left ? { state: 'left', tries, why: null } : e?.unsure ? { state: 'waiting', nextAt: Date.now() + 120000, tries, why } : e?.retry ? { state: 'waiting', nextAt: Date.now() + 30000, tries, why } : { state: 'failed', tries, why });
      } finally { paying = false; paintRecs(); }
    };
    const locks = typeof navigator !== 'undefined' ? navigator.locks : null;
    if (locks && typeof locks.request === 'function') await locks.request(`tacit-btc-payout:${k.pubHex}`, { ifAvailable: true }, (l) => (l ? run() : null));
    else await run();
  }
  function payLine(r) {
    const k = D.key ? D.key() : null;
    if (!payout || !k || r.dir !== 'b2e') return '';
    const w = payout.want(k.pubHex, r.id);
    if (!w) return '';
    const to = `${w.to.slice(0, 6)}…${w.to.slice(-4)}`;
    if (w.state === 'sent') return `<small class="paid">Sent to ${esc(to)}${w.net && w.net !== '0' ? `: ${esc(fmt(BigInt(w.net)))} ETH` : ''}.${/^0x[0-9a-f]{64}$/i.test(w.tx || '') ? ` <a href="https://etherscan.io/tx/${esc(w.tx)}" target="_blank" rel="noopener noreferrer">Etherscan ↗</a>` : ''}</small>`;
    if (w.state === 'left') return `<small class="paid">The ETH has left your private balance for ${esc(to)}.${/^0x[0-9a-f]{40}$/i.test(w.to) ? ` <a href="https://etherscan.io/address/${esc(w.to)}" target="_blank" rel="noopener noreferrer">Look there ↗</a>` : ''}</small>`;
    if (w.state === 'failed') return `<small class="paid err">Couldn’t send to ${esc(to)}: ${esc(w.why || 'try again.')} <button class="link" type="button" data-pay-retry="${esc(r.id)}">Try again</button></small>`;
    if (w.state === 'waiting' && w.why && Number(w.tries || 0) >= 2) return `<small class="paid err">Couldn’t send to ${esc(to)} yet: ${esc(w.why)} Trying again by itself. <button class="link" type="button" data-pay-retry="${esc(r.id)}">Try again now</button></small>`;
    return `<small class="paid">${w.state === 'sending' ? `Sending the ETH to ${esc(to)}…` : `Then sent to ${esc(to)}, once the ETH has arrived.`}</small>`;
  }
  function payRetry(id) {
    const k = D.key ? D.key() : null;
    if (!payout || !k) return;
    payout.choose(k.pubHex, id, { state: 'waiting', why: null, nextAt: 0, tries: 0 }); paintRecs(); payDue();
  }

  async function resumeAdd() {
    const k = D.key ? D.key() : null;
    if (!shield || !k || L.resuming) return;
    L.adding = true; L.resuming = true; paint();
    try {
      const r = await shield.resume({ key: k, onStep: addStep });
      if (r) await waitLanded();
      say('');
    } catch (e) { say(await addError(e), 'err'); L.sticky = true; }
    finally { clearTimeout(slowTimer); L.resuming = false; L.adding = false; paint(); requote(true); }
  }

  function follow(wait = POLL_MS) {
    clearTimeout(poll);
    if (!pair || !L.open || !L.recs.some((r) => r.state === 'working')) return;
    const g = gen, p = pair;
    poll = setTimeout(async () => {
      if (g !== gen) return;
      if (recovering) { follow(POLL_MS); return; }
      try {
        const next = await p.pump();
        if (g !== gen) return;
        for (const r of next) {
          const was = known.get(r.id);
          if (was === 'working' && r.state !== 'working') { notify(r.state === 'done' ? 'Swap done' : 'Swap returned'); readMe(true); }
          known.set(r.id, r.state);
        }
        L.recs = next; paintRecs();
        payDue();
      } catch { }
      if (g === gen) follow(document.hidden ? HIDDEN_POLL_MS : POLL_MS);
    }, wait);
  }
  globalThis.document?.addEventListener?.('visibilitychange', () => { if (!document.hidden && pair && L.open && L.recs.some((r) => r.state === 'working')) follow(0); });
  globalThis.addEventListener?.('beforeunload', (e) => { if (L.chain || L.recs.some((r) => r.state === 'working')) { e.preventDefault(); e.returnValue = ''; } });

  async function checkAgain(id, btn) {
    if (!pair || L.checking) return;
    L.checking = true;
    if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
    const g = gen;
    try { const recs = await pair.checkAgain(id); if (g === gen && Array.isArray(recs)) { L.recs = recs; paintRecs(); } } catch { }
    finally { L.checking = false; if (g === gen) { paintRecs(); follow(POLL_MS); } }
  }
  async function recAct(id, btn) {
    if (!pair?.act || L.checking) return;
    L.checking = true;
    if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
    const g = gen;
    try { const recs = await pair.act(id); if (g === gen && Array.isArray(recs)) L.recs = recs; } catch (e) { if (g === gen) say(esc(plainError(e)), 'err'); }
    finally { L.checking = false; if (g === gen) { paintRecs(); follow(POLL_MS); } }
  }
  function dismiss(id) { const s = dismissed(); s.add(id); try { localStorage.setItem(DISMISS_KEY, JSON.stringify([...s].slice(-50))); } catch { } paintRecs(); }
  const setAmt = (v) => { L.amt = v; L.sticky = false; if (L.cls === 'err' && !L.busy) say(''); onState(); requote(); };
  host.addEventListener('input', (e) => {
    if (e.target.id !== 'a-amt') return;
    const el = e.target, v = cleanAmt(el.value);
    if (v !== el.value) { const at = Math.max(0, (el.selectionStart ?? v.length) - (el.value.length - v.length)); el.value = v; try { el.setSelectionRange(at, at); } catch {} }
    fit(el); setAmt(v);
  });
  host.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'a-amt' && !$('a-go').disabled) $('a-go').click();
    if ((e.key === 'Enter' || e.key === ' ') && e.target.id === 'a-pay-coin' && pickable()) { e.preventDefault(); if (!L.busy && !L.chain) { L.srcOpen = !L.srcOpen; paint(); } }
    if (e.key === 'ArrowDown' && e.target.id === 'a-pay-coin' && pickable() && !L.busy && !L.chain) { e.preventDefault(); L.srcOpen = true; paint(); }
    if (L.srcOpen && e.target.closest?.('#a-srcm') && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const rows = [...$('a-srcm').querySelectorAll('[data-src]')], at = rows.indexOf(e.target.closest('[data-src]'));
      rows[e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : (at + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus?.();
    }
    if (e.key === 'Escape' && L.srcOpen) { L.srcOpen = false; paint(); $('a-pay-coin').focus?.(); }
  });
  document.addEventListener('click', (e) => { if (L.srcOpen && !host.contains(e.target)) { L.srcOpen = false; if (mounted) paintSrc(); } });
  host.addEventListener('click', (e) => {
    const t = e.target;
    const sr = t.closest('[data-src]'); if (sr) { chooseSrc(sr.dataset.src); return; }
    if (t.closest('#a-pay-coin') && pickable()) { if (!L.busy && !L.chain) { L.srcOpen = !L.srcOpen; paint(); } return; }
    if (L.srcOpen && !t.closest('#a-srcm')) { L.srcOpen = false; paintSrc(); }
    if (t.closest('[data-press-cancel]')) { cancelPress(); return; }
    if (t.closest('[data-pay-retry]')) { payRetry(t.closest('[data-pay-retry]').dataset.payRetry); return; }
    if (!recsHost && onNext) {
      const nx = t.closest('[data-next="send"]'), wd = t.closest('[data-next="withdraw"]');
      if (nx) { try { onNext({ act: 'send', sats: BigInt(nx.dataset.sats) }); } catch { } return; }
      if (wd) { try { onNext({ act: 'withdraw', id: wd.dataset.id, units: wd.dataset.units ? BigInt(wd.dataset.units) : null }); } catch { } return; }
    }
    const ca = t.closest('[data-check-again]'); if (ca) { checkAgain(ca.dataset.checkAgain, ca); return; }
    const ra = t.closest('[data-rec-act]'); if (ra) { recAct(ra.dataset.recAct, ra); return; }
    const cp = t.closest('[data-copy]');
    if (cp) { navigator.clipboard?.writeText(cp.dataset.copy).then(() => { cp.textContent = 'Copied'; setTimeout(() => { cp.textContent = /^bc1|^[13]/.test(cp.dataset.copy) ? 'Copy address' : 'Copy amount'; }, 1500); }, () => {}); return; }
    if (t.closest('#a-flip')) { if (L.busy || L.chain) return; L.dir = L.dir === 'b2e' ? 'e2b' : 'b2e'; L.amt = ''; $('a-amt').value = ''; L.q = null; L.qErr = ''; seq++; L.sticky = false; say(''); onState(); paint(); if (L.dir === 'e2b') readPub(gen).then(() => { if (L.open && L.dir === 'e2b') paint(); }); return; }
    const dm = t.closest('[data-dismiss]');
    if (dm) { dismiss(dm.dataset.dismiss); return; }
    const qk = t.closest('[data-quick]'); if (qk && !L.chain && !qk.disabled) { $('a-amt').value = qk.dataset.quick; fit($('a-amt')); setAmt(qk.dataset.quick); return; }
    if (t.closest('#a-go')) { const a = $('a-go').dataset.act; if (a === 'unlock') unlock(); else if (a === 'fund') D.fund(fundAsk || {}); else if (a === 'oneclick') oneClick(addAsk); else if (a === 'bpress') oneClickBtc(fundAsk); else if (a === 'reopen') { begin(); paint(); } else if (a === 'chainGo') acceptPress(); else if (a === 'swap') swap(); else if (a === 'retry') { L.qTry = 0; requote(true); } else if (a === 'reread') { L.unread = null; paint(); readMe(); } else if (a === 'accept' && L.q) { L.q = { ...L.q, renewed: null }; L.sticky = false; say(''); paint(); } else if (a === 'acceptFee' && L.q) { L.q = { ...L.q, feeAccepted: true }; say(''); paint(); } }
  });
  recsHost?.addEventListener('click', (e) => {
    const dm = e.target.closest('[data-dismiss]'); if (dm) { dismiss(dm.dataset.dismiss); return; }
    if (e.target.closest('[data-press-cancel]')) { cancelPress(); return; }
    const ca = e.target.closest('[data-check-again]'); if (ca) { checkAgain(ca.dataset.checkAgain, ca); return; }
    const ra = e.target.closest('[data-rec-act]'); if (ra) { recAct(ra.dataset.recAct, ra); return; }
    const nx = e.target.closest('[data-next="send"]');
    if (nx && onNext) { try { onNext({ act: 'send', sats: BigInt(nx.dataset.sats) }); } catch { } }
    const wd = e.target.closest('[data-next="withdraw"]');
    if (wd && onNext) { try { onNext({ act: 'withdraw', id: wd.dataset.id, units: wd.dataset.units ? BigInt(wd.dataset.units) : null }); } catch { } }
    const pr = e.target.closest('[data-pay-retry]'); if (pr) payRetry(pr.dataset.payRetry);
  });

  return {
    async show() {
      L.open = true; mounted = true; paint();
      if (!pair) readMk();
      if (D.kept !== false) { try { await D.load(); } catch (e) { say(`Could not load this lane: ${esc(plainError(e))}`, 'err'); return; } }
      L.loaded = true; L.unlocked = D.unlocked; paint();
      if (D.unlocked) await begin();
    },
    hide() { L.open = false; clearInterval(refreshTimer); clearTimeout(poll); clearTimeout(qTimer); clearTimeout(marketTimer); },
    warm,
    payTo: (id, to) => { payChosen(id, to); paintRecs(); payDue(); },
    payout: () => payout,
    sendEth: ({ units, to }) => { const k = D.key ? D.key() : null; if (!k || !payout) throw new Error('Sign in first.'); return payout.sendOnce({ key: k, units, to }).finally(() => readMe(true)); },
    largestEth: () => { const k = D.key ? D.key() : null; return k && payout ? payout.largest(k) : Promise.resolve(0n); },
    ethAddress: () => { const k = D.key ? D.key() : null; return k && payout ? payout.tacitAddress(k.priv) : null; },
    set({ dir: d, amt, src } = {}) {
      if (src !== undefined && !L.busy && !L.chain) L.src = src === 'wallet' ? 'wallet' : 'private';
      const turned = !!d && d !== L.dir && !L.busy && !L.chain;
      if (turned) { L.dir = d === 'e2b' ? 'e2b' : 'b2e'; L.q = null; L.qErr = ''; seq++; }
      if (amt !== undefined && !L.busy && !L.chain) { L.amt = String(amt); $('a-amt').value = L.amt; }
      if (mounted) { paint(); if (L.amt) requote(true); if (turned && L.dir === 'e2b' && L.open) readPub(gen).then(() => { if (L.open && L.dir === 'e2b') paint(); }); }
    },
    state: () => ({ dir: L.dir, amt: L.amt, src: L.dir === 'e2b' && shield ? L.src : 'private' }),
    get unlocked() { return D.unlocked; },
    signIn: () => unlock(),
    lock: () => D.lock?.(),
    get address() { return D.address || null; },
    tacitAddress: () => D.tacitAddress(),
    get key() { return keyOf(); },
    get looking() { return !D.unlocked || recovered ? null : lookFailed && !recovering ? 'failed' : 'looking'; },
    records: () => L.recs.slice(),
    bitcoin: () => opened?.bitcoin || null,
    balances: () => ({ ...L.bal }),
    refresh: () => readMe(true),
    keep: () => opened?.keep || null,
    reread: async () => { if (!pair) return; const g = gen, recs = await pair.records().catch(() => L.recs); if (g !== gen) return; L.recs = recs; paint(); follow(1000); },
  };
}
