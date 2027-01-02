import { declinedWords } from '../wallet-prompts.js';
import { makeBtcSession } from '/trade/btc-session.js?cb=138519cc';
import { signInSheet, connectEvmSheet, pickWalletSheet } from '/trade/sign-in.js?cb=569081b4';
import { btcWallets, payWithBtc } from '/btc-login.js?cb=42f90f98';
import { savedKey } from '/saved-key.js?cb=7e76c30c';
import { copySecret, COPIED } from '/sign-in.js?cb=b63dbf7e';
import { bytesToHex } from '/vendor/tacit-deps.min.js';

const SECRET_URL = '/sats/secret.js?cb=b8b72151';
const ETH_URL = '/sats/eth.js?cb=194dd7bf';
const POOL_STATUS = 'https://tacit-btc-pool-mainnet.onrender.com/btc-pool/status';

const RECORD = 'tacit-sats-id-v2';                          // how this page last opened a key (tacit-wallet-known.js): public data only
const SP_INDEX_URL = { mainnet: null };
const DUST = 546;
const POLL_MS = 20_000;
const KNOWN_ASSETS = { mainnet: [] };
const TOKEN_SEND_SATS = 3000;
const FETCH_MS = 20_000;

const $ = (id) => document.getElementById(id);
const store = {
  get(k, s) { try { return (s || localStorage).getItem(k); } catch { return null; } },
  set(k, v, s) { try { (s || localStorage).setItem(k, v); } catch {} },
  del(k, s) { try { (s || localStorage).removeItem(k); } catch {} },
  json(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
};

let T = null;                                               // tacit.js, once it is here, with its calls counted
let scanAbort = null;
const listeners = new Set();

function log(msg, kind = '') {
  const el = $('log');
  if (!msg) { el.replaceChildren(); return; }
  const line = document.createElement('div');
  if (kind === 'error') line.className = 'err';
  line.textContent = String(msg);
  el.prepend(line);
  while (el.children.length > 3) el.lastChild.remove();
}

function show(id, on) { $(id).classList.toggle('hidden', !on); }

function short(s, n = 10) { return s && s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s || ''; }

function fmtSats(n) { return `${Number(n).toLocaleString('en-US')} sats`; }

const TAC_ASSET_ID = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
function fmtUnits(units, decimals = 8) {
  const neg = units < 0n; const s = (neg ? -units : units).toString().padStart(decimals + 1, '0');
  const out = decimals ? `${s.slice(0, -decimals)}.${s.slice(-decimals)}`.replace(/\.?0+$/, '') : s;
  return (neg ? '-' : '') + out;
}

function toast(msg, bad = false, ms = bad ? 7000 : 4200) {
  const box = $('toast-container');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' error' : '');
  el.textContent = String(msg);
  box.append(el);
  setTimeout(() => el.remove(), ms);
}

async function copy(text, done = 'Copied') {
  if (!text || text === '—') return;
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch { toast(`Could not copy: ${text}`, true); }
}

function fail(msg) { const e = new Error(msg); e.user = true; return e; }

function isCancel(e) { return !!(e && (e.unlockCancelled || e.name === 'UnlockCancelled' || e.message === 'cancelled')); }

function errMsg(e) {
  if (isCancel(e) || e?.name === 'NotAllowedError') return 'Cancelled.';
  if (e?.user || e?.said) return String(e.message);
  const m = String(e?.shortMessage || e?.message || e || 'Something went wrong').slice(0, 2000);   // a relay, node or wallet text can be megabytes: every pattern below reads at most this much
  if (e?.code === 4001 || /user (rejected|denied|cancel)|rejected by user|rejected the request|request rejected|denied transaction|no wallet selected/i.test(m)) return declinedWords(e);
  if (/insufficient sats|no plain-sats|not enough (?:signet )?sats/i.test(m)) return 'Not enough sats for this and its Bitcoin fee.';
  if (/does not match the ceremony|verification key does not match/i.test(m)) return 'The proving key did not match its published hash, so it was not used. Reload and try again.';
  if (/short of gas|can.t take this one/i.test(m)) return 'The relay can’t take this one right now. Try again shortly.';
  if (/^the relay is busy with other sends/i.test(m)) return m.charAt(0).toUpperCase() + m.slice(1);
  if (/\bHTTP 5\d\d\b/.test(m)) return 'The service is busy right now. Try again in a moment.';
  if (e?.name === 'QuotaExceededError' || e?.name === 'NS_ERROR_DOM_QUOTA_REACHED' || /^the quota has been exceeded\.?$|^failed to execute 'setItem' on 'storage'/i.test(m)) return 'Could not save this in your browser. Its storage for this site is full. Free up space on this device or clear old site data, then try again.';
  if (/failed to fetch|networkerror|load failed|all rpcs failed/i.test(m)) return 'Could not reach the network. Check your connection and try again.';
  if (/rate.?limit|too many requests|\b429\b|exceeded.{0,200}(?:request|quota)|upgrade.{0,200}(?:plan|tier)/i.test(m)) return 'That network is busy right now. Try again in a moment.';
  if (/timed? ?out|timeout|aborted due to timeout/i.test(m)) return 'The network took too long to answer. Try again.';
  let t = m.split('\n')[0].replace(/^Error:\s*/, '').replace(/\brelayer/gi, 'relay');
  t = t.charAt(0).toUpperCase() + t.slice(1);
  if (t.length <= 240) return t;
  const cut = t.slice(0, 240), end = cut.lastIndexOf('. ');
  return end > 80 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`;
}

let working = 0, paying = 0, holds = 0;
async function busy(btns, fn, out = null, { pays = false } = {}) {
  btns = (Array.isArray(btns) ? btns : [btns]).filter(Boolean);
  if (btns.some((b) => b.dataset.busy === '1')) return;
  const prev = btns.map((b) => b.disabled);
  btns.forEach((b) => { b.disabled = true; b.dataset.busy = '1'; });
  working++; if (pays) paying++;
  try { return await fn(); }
  catch (e) {
    const m = errMsg(e);
    if (out) { out.replaceChildren(); const s = document.createElement('span'); s.className = isCancel(e) ? '' : 'err'; s.textContent = m; out.append(s); if (e?.unsure) out.append(' ', txLink(e.txid)); }
    else log(m, isCancel(e) ? '' : 'error');
    if (!isCancel(e) && !e?.user) console.warn('[sats]', e);
  }
  finally { working--; if (pays) paying--; btns.forEach((b, i) => { b.disabled = prev[i]; delete b.dataset.busy; }); }
}
function hold() {
  holds++;
  let on = true;
  return () => { if (on) { on = false; holds--; } };
}
function secretRunning() {
  if (typeof secretHandle?.running === 'boolean') return secretHandle.running;
  const root = $('secret-steps');
  if (!root) return false;
  if (root.querySelector('.is-running')) return true;
  if (!root.querySelector('#mn-asset')) return false;
  const b = [...root.querySelectorAll('button')];
  return b.length > 0 && b.every((x) => x.disabled);
}
const moving = () => paying > 0 || holds > 0 || secretRunning();
window.addEventListener('beforeunload', (e) => { if (moving()) { e.preventDefault(); e.returnValue = ''; } });

const inflight = new Set();
function counted(m) {
  const wrapped = new Map();
  return new Proxy(m, {
    get(t, k) {
      const v = t[k];
      if (typeof v !== 'function') return v;
      if (!wrapped.has(k)) {
        wrapped.set(k, function (...a) {
          const r = v.apply(t, a);
          if (r && typeof r.then === 'function') { inflight.add(r); r.then(() => inflight.delete(r), () => inflight.delete(r)); }
          return r;
        });
      }
      return wrapped.get(k);
    },
  });
}
async function settle() { while (inflight.size) await Promise.allSettled([...inflight]); }
let keyGen = 0;
const pubNow = () => session.key?.pubHex || null;

function parseHash() {
  const h = new URLSearchParams(location.hash.replace(/^#/, ''));
  const sp = (h.get('sp') || '').toLowerCase();
  const st = (h.get('st') || '').toLowerCase();
  const eth = h.get('eth');
  return {
    sp: /^[0-9a-f]{64}$/.test(sp) ? sp : null,
    st: /^[0-9a-f]{64}$/.test(st) ? st : null,
    eth: ['1', '8453', '4663'].includes(eth) ? eth : null,
  };
}

function netPref() { return 'mainnet'; }
function curNet() { return T ? T.NET.name : netPref(); }

function renderNet() {
  show('mainnet-note', true);
  $('foot-net').textContent = 'tacit sats · mainnet';
  renderScan();
  renderSendLabels();
}

const indexState = { net: null, tip: null, ok: false };
async function probeIndex() {
  const net = curNet();
  const url = SP_INDEX_URL[net];
  indexState.net = net; indexState.ok = false; indexState.tip = null;
  if (url) {
    try {
      const r = await fetch(`${url}/sp/tip`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      const j = r.ok ? await r.json() : null;
      if (curNet() !== net) return;
      if (Number.isInteger(j?.height)) { indexState.ok = true; indexState.tip = j.height; }
    } catch {}
  }
  renderScan();
}

function renderScan() {
  const on = indexState.ok && indexState.net === curNet();
  const last = on && T?.wallet.pub ? T.spIndexLastScanned() : null;
  $('scan-depth').textContent = !on ? 'tokens only; sats index offline' : last ? `sats since block ${last}, and tokens` : 'sats from about the last week, and tokens';
  $('receive-note').textContent = 'Private payments can’t be looked up by address. Scan, and this device checks recent payments itself, so no server learns which are yours. Or paste the link the sender gives you.';
}

// ── the wallet: the market pages' session (trade/btc-session.js), which opens the key and puts it in tacit.js, and the sheet every page signs in with ──
// The record this page kept of its last wallet before it used the site's: read into the one it keeps now.
function adoptOldRecord() {
  const r = store.json('tacit-sats-id-v1:mainnet');
  if (!r || store.get(RECORD)) return;
  const k = { eth: () => ({ address: '0x' + String(r.address).replace(/^0x/, ''), pubHex: r.pubkey }), btc: () => ({ address: r.btc.address, pubHex: r.btc.tacitPubkey, btc: r.btc }),
    ext: () => ({ address: r.ext.address, pubHex: savedKey(r.ext.address)?.pubHex, ext: r.ext }), local: () => ({ pubHex: savedKey()?.pubHex }),
    passkey: () => ({ label: r.label, credentialId: r.credentialId, pubHex: r.pubkey }) }[r.mode]?.();
  if (k?.pubHex) store.set(RECORD, JSON.stringify({ mode: r.mode, ...k }));
}
try { adoptOldRecord(); } catch { /* an old record that cannot be read is not one to offer */ }

const session = makeBtcSession({ record: RECORD, busy: () => !!(working || moving() || inflight.size), settled: settle, moved: letGo });
// The wallet that opened the key moved to another account, or sat idle: locked here too, once a payment under way is done with the key.
function letGo(why) {
  if (moving()) { setTimeout(letGo, 500, why); return; }
  session.lock(); log(why);
}
const LINKED = 'Someone sent you a payment. Sign in to check it.', linked = () => { const h = parseHash(); return !!(h.sp || h.st); };
// a key this tab already holds opens with no sign-in
let resuming = false;
async function resume() {
  resuming = session.opening; paintChip();
  try { await session.ready(); } catch (e) { log(errMsg(e), 'error'); }
  resuming = false; paintChip();
}
async function signIn() {
  if (session.opening) await resume();
  if (session.opening || session.unlocked) return;
  session.load().catch(() => { /* said when the key opens */ });
  await signInSheet(session, { first: 'btc', why: linked() ? LINKED : '' }).catch(() => { /* closed without one */ });
}
function paintWhy() { $('connect-why').textContent = linked() ? LINKED : 'The same wallet as on the rest of tacit.finance. Signing in is free and sends nothing.'; }
async function ensureKey() { if (!session.unlocked) throw fail('Your wallet was locked, so this stopped. Open it again to continue.'); }

let openPub = null;
session.onChange(() => {
  const pub = session.unlocked ? pubNow() : null;
  if (pub === openPub) return;
  openPub = pub; keyGen++;
  if (!pub) return closed();
  if (!T) { T = counted(session.T); renderNet(); mountSecret(); mountEth(); }
  opened();
});

// a key that only this browser has, until the person says they kept a copy
const ACK = () => 'tacit-backup-ack-v1:' + pubNow();
const isBackedUp = () => !/^(local|ext)$/.test(session.key?.mode) || store.get(ACK()) === '1';
function openBackup() {
  hideBackup(); show('backup', true);
  $('backup-why').textContent = /^(local|ext)$/.test(session.key.mode) ? 'Your key is saved in this browser only, so clearing its data loses the wallet. Keep a copy somewhere private, like a password manager.'
    : 'Whoever has this key holds your funds. Keep the copy somewhere private, like a password manager.';
}
function hideBackup() { show('backup', false); show('backup-key', false); $('backup-key').textContent = ''; $('btn-backup-show').textContent = 'Show key'; }
const keyHex = () => { const b = session.priv(), h = bytesToHex(b); b.fill(0); return h; };
const via = (k) => ({ eth: `Ethereum ${short(k.address, 6)}`, btc: `Bitcoin ${short(k.address, 6)}`, ext: `Key funded by ${short(k.address, 6)}`, passkey: `Passkey “${k.label || 'Tacit'}”`,
  local: 'Key saved in this browser', key: 'Private key' })[k.mode] || 'Your wallet';

function spCacheKey() { return `tacit-sats-sp-v2:${T.NET.name}:${T.bytesToHex(T.wallet.pub)}`; }

function silentAddress() {
  const a = T.walletSilentPaymentAddress();
  store.set(spCacheKey(), a);
  return a;
}

function opened() {
  show('connect', false);
  for (const id of ['connected', 'send', 'receive']) show(id, true);
  renderActivity();
  renderScan();
  refresh().catch((e) => { log('Balance lookup failed: ' + errMsg(e), 'error'); console.warn('[sats] refresh', e); });
  startPoll();
  if (!isBackedUp()) openBackup();
  checkHashPayment();
}

function renderIdentity() {
  const addr = T.wallet.address();
  $('w-via').textContent = via(session.key);
  $('w-addr').textContent = addr;
  $('view-addr').href = `${T.NET.explorer}/address/${addr}`;
  const sp = silentAddress(), st = stealthAddress();
  for (const [id, a] of [['w-sp', sp], ['w-st', st]]) { const el = $(id); el.textContent = a ? short(a, 14) : '—'; el.title = el.dataset.full = a || ''; }
  show('copy-st-wrap', !!st);
  show('btn-fund', btcWallets().length > 0);
  paintChip();
}

function paintChip() {
  const pub = pubNow(), wait = resuming, known = !pub && (session.opening || session.known());
  $('chip-dot').className = 'dot' + (pub ? ' on' : '');
  $('chip-label').textContent = pub ? short(T.wallet.address(), 6) : wait ? 'Opening…' : known ? 'Open wallet' : 'Sign in';
  $('chip').setAttribute('aria-label', pub ? `Wallet ${T.wallet.address()}` : $('chip-label').textContent);
  $('btn-signin').textContent = wait ? 'Opening your wallet…' : known ? 'Open your wallet' : 'Sign in';
  $('btn-signin').disabled = wait;
}
function toWallet() {
  if (!pubNow()) return signIn();
  $('wallet').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  $('btn-refresh').focus({ preventScroll: true });
}

function stealthAddress() {
  try { return T.encodeStealthAddress({ network: T.NET.name, recipientPub: T.wallet.pub }); } catch { return null; }
}

let satsTotal = null;
async function refresh() {
  const w = T?.wallet;
  if (!w?.pub) return;
  renderIdentity();
  renderFound();
  emit();
  if (satsTotal === null) $('w-bal').textContent = '…';
  await refreshSats();
  refreshAssets();
}

let satsSeq = 0;
async function refreshSats() {
  const w = T?.wallet;
  if (!w?.pub) return;
  const my = ++satsSeq, gen = keyGen;
  const stale = () => my !== satsSeq || gen !== keyGen || !T.wallet.pub;
  try {
    const utxos = await T.getUtxos(w.address());
    let conf = 0, pend = 0;
    for (const u of utxos || []) {
      if ((u.value || 0) <= DUST) continue;
      if (u.status?.confirmed) conf += u.value; else pend += u.value;
    }
    const silent = await unspentSilent();
    const fromPool = await refreshExitSats();
    if (stale()) return;
    let txt = conf || !pend ? fmtSats(conf) : '';
    if (pend) txt += `${txt ? ' · ' : ''}${fmtSats(pend)} unconfirmed`;
    if (silent) txt += ` · ${fmtSats(silent)} in silent payments`;
    if (fromPool) txt += ` · ${fmtSats(fromPool)} from the pool`;
    satsTotal = conf + pend + silent;
    $('w-bal').textContent = txt;
  } catch (e) {
    if (stale()) return;
    $('w-bal').textContent = 'unavailable · try Refresh';
    log('Balance lookup failed: ' + errMsg(e), 'error');
  }
  emit();
}

const spentChecked = new Map();
async function unspentSilent() {
  const credits = Object.entries(T.loadSpCredits() || {}).filter(([, c]) => !c.coinClass);
  let sum = 0, i = 0;
  const next = async () => {
    while (i < credits.length) {
      const [key, c] = credits[i++];
      const [txid, vout] = key.split(':');
      let spent = spentChecked.get(key);
      if (spent === undefined) {
        try { spent = !!(await getJson(`/tx/${txid}/outspend/${vout}`)).spent; } catch { spent = false; }
        if (spent) spentChecked.set(key, true);
      }
      if (!spent) sum += Number(c.sats || 0);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, credits.length) }, next));
  return sum;
}

const EXIT_TTL = 60_000;
let exitSats = { key: null, t: 0, coins: [], feeRate: null };
let exitStale = false;
const exitSum = () => exitSats.coins.reduce((t, c) => t + c.value, 0);
async function refreshExitSats() {
  const w = T?.wallet;
  if (!w?.priv || T.NET.name !== 'signet') { exitSats = { key: null, t: 0, coins: [], feeRate: null }; renderSweep(); return 0; }
  const key = T.bytesToHex(w.pub), gen = keyGen;
  if (exitStale || exitSats.key !== key || Date.now() - exitSats.t > EXIT_TTL) {
    exitStale = false;
    try {
      const mod = await import(SECRET_URL);
      const { coins } = await mod.exitCoins(T, mod.poolWalletFor(w.priv, T.NET.name), { known: mod.knownExitCount(T.NET.name, key) });
      const feeRate = coins.length ? await mod.sweepFeeRate(T).catch(() => null) : null;
      if (gen === keyGen) exitSats = { key, t: Date.now(), coins, feeRate, vb: mod.sweepVbytes(coins.length) };
    } catch (e) { console.warn('[sats] exit keys', e); }
  }
  renderSweep();
  return exitSats.key === key ? exitSum() : 0;
}

function renderSweep() {
  const n = exitSats.coins.length;
  show('sweep', n > 0);
  if (!n) return;
  $('sweep-lead').textContent = `${fmtSats(exitSum())} from the pool ${n === 1 ? 'is' : 'are'} at your pool wallet's payout ${n === 1 ? 'key' : 'keys'}. Move ${n === 1 ? 'it' : 'them'} to your wallet address to send ${n === 1 ? 'it' : 'them'} like any other sats.`;
  $('sweep-fee').textContent = exitSats.feeRate ? `Network fee about ${fmtSats(Math.ceil(exitSats.vb * exitSats.feeRate))}.` : '';
}

async function sweep() {
  if (!exitSats.coins.length) throw fail('Nothing to move.');
  await ensureKey();
  if (exitSats.key !== pubNow()) throw fail('Your wallet changed. Refresh, then move them.');
  const out = $('sweep-out');
  out.textContent = 'Moving…';
  const mod = await import(SECRET_URL);
  const r = await mod.sweepExitCoins(T, mod.poolWalletFor(T.wallet.priv, T.NET.name), exitSats.coins);
  exitSats = { ...exitSats, t: Date.now(), coins: [] };
  out.replaceChildren(`Moved ${fmtSats(r.total)} to your wallet${r.added ? ` (with ${fmtSats(r.added)} of your own sats)` : ''} · fee ${fmtSats(r.fee)} · `, txLink(r.txid));
  track(r.txid, `Moved ${fmtSats(r.total)} from the pool`);
  setTimeout(refreshSats, 3000);
}

let assetsBusy = false, assetsAgain = false;
let held = [];
let creditState = new Map();
async function refreshAssets() {
  const w = T?.wallet;
  if (!w?.priv) return;
  if (assetsBusy) { assetsAgain = true; return; }
  assetsBusy = true; assetsAgain = false;
  const gen = keyGen;
  show('w-assets-row', true);
  if (!$('w-assets').dataset.known) $('w-assets').textContent = '…';
  try {
    const h = await T.scanHoldings();
    if (gen !== keyGen) return;
    const rows = [];
    held = [];
    const states = new Map(), mark = (list, state) => { for (const e of list || []) { const u = e?.utxo || e; if (u?.txid != null) states.set(`${u.txid}:${u.vout}`, state); } };
    for (const x of (h instanceof Map ? h.values() : [])) { mark(x.utxos, 'counted'); mark(x.unverified, 'checking'); mark(x.inflated, 'invalid'); }
    creditState = states;
    renderFound();
    for (const [id, x] of (h instanceof Map ? h.entries() : [])) {
      const bal = typeof x.balance === 'bigint' ? x.balance : 0n;
      if (bal <= 0n) continue;
      // (TAC's places are fixed; a scan that has not read an asset's etch yet holds it at 0 places, which is not its count)
      const aid = String(x.assetIdHex || id).toLowerCase();
      const a = { id: x.assetIdHex || id, ticker: aid === TAC_ASSET_ID ? 'TAC' : x.ticker && x.ticker !== '???' ? x.ticker : short(x.assetIdHex || id, 4), decimals: aid === TAC_ASSET_ID ? 8 : !x.unknownAsset && Number.isInteger(x.decimals) ? x.decimals : 0, balance: bal };
      held.push(a);
      rows.push(`${fmtUnits(bal, a.decimals)} ${a.ticker}`);
    }
    renderAssetPicker();
    $('w-assets').textContent = rows.length ? rows.join(' · ') : 'none';
    $('w-assets').dataset.known = '1';
  } catch (e) {
    if (gen !== keyGen) return;
    $('w-assets').textContent = 'unavailable · try Refresh';
    console.warn('[sats] holdings', e);
  } finally {
    assetsBusy = false;
    if (gen === keyGen) emit();
    if (assetsAgain || gen !== keyGen) { assetsAgain = false; if (T?.wallet.priv) refreshAssets(); }
  }
}

function closed() {
  if (scanAbort) scanAbort.abort();
  stopPoll();
  satsTotal = null;
  hashChecked = null;
  held = [];
  creditState = new Map();
  exitSats = { key: null, t: 0, coins: [], feeRate: null };
  renderSweep();
  $('sweep-out').textContent = '';
  renderAssetPicker();
  for (const id of ['connected', 'send', 'receive', 'share', 'fund-row', 'btn-scan-stop']) show(id, false);
  hideBackup();
  show('connect', true);
  $('found').replaceChildren();
  $('send-out').textContent = ''; $('scan-out').textContent = '';
  delete $('w-assets').dataset.known;
  $('w-bal').textContent = '—';
  paintChip();
  emit();
}

function parseSats(v) {
  const t = String(v ?? '').trim().replace(/[\s,_]/g, '');
  if (!t) throw fail('Enter an amount in sats.');
  if (!/^\d+$/.test(t)) throw fail(/^\d*\.\d+$/.test(t) ? 'Enter a whole number of sats (1 BTC is 100,000,000 sats).' : 'Enter the amount as a whole number of sats.');
  const n = Number(t);
  if (!Number.isSafeInteger(n)) throw fail('That amount is too large.');
  return n;
}

async function fund() {
  const n = parseSats($('fund-amt').value);
  if (n < DUST) throw fail(`Enter at least ${DUST} sats.`);
  const { txid } = await payWithBtc({ to: T.wallet.address(), sats: n, btc: session.key.btc || session.key.ext, pick: pickWalletSheet });
  track(txid, `Added ${fmtSats(n)}`);
  $('fund-amt').value = '';
  show('fund-row', false);
  log('Sent from your Bitcoin wallet. It counts once it confirms.');
  setTimeout(refreshSats, 3000);
}

function activityKey() { return `tacit-sats-activity-v1:${T.NET.name}:${T.bytesToHex(T.wallet.pub)}`; }
function loadActivity() { const a = T?.wallet.pub ? store.json(activityKey()) : null; return Array.isArray(a) ? a : []; }
function saveActivity(a) { store.set(activityKey(), JSON.stringify(a.slice(0, 8))); }

function track(txid, label) {
  if (!T?.wallet.pub || !/^[0-9a-f]{64}$/.test(txid || '')) return;
  const a = loadActivity().filter((x) => x.txid !== txid);
  a.unshift({ txid, label, height: null, t: Date.now() });
  saveActivity(a);
  renderActivity();
  startPoll();
}

function renderActivity() {
  const ol = $('activity');
  const a = T?.wallet.pub ? loadActivity() : [];
  ol.replaceChildren();
  for (const x of a) {
    const li = document.createElement('li');
    const l = document.createElement('span');
    l.append(`${x.label} · `, txLink(x.txid, 8));
    const r = document.createElement('span');
    r.textContent = x.height ? `block ${x.height}` : x.dropped ? 'not found' : 'unconfirmed';
    li.append(l, r);
    ol.append(li);
  }
  show('activity', a.length > 0);
}

let pollTimer = null;
let pollN = 0;
function startPoll() { if (!pollTimer && T?.wallet.pub) pollTimer = setInterval(poll, POLL_MS); }
function stopPoll() { clearInterval(pollTimer); pollTimer = null; }

// one read of the statuses at a time: a slow explorer outlasts the interval
let polling = false;
async function poll() {
  if (polling) return;
  polling = true;
  try { await pollOnce(); } finally { polling = false; }
}
async function pollOnce() {
  if (document.hidden || !T?.wallet.pub || working) return;
  pollN++;
  const gen = keyGen;
  const a = loadActivity();
  let changed = false;
  for (const x of a) {
    if (x.height || x.dropped) continue;
    try {
      const st = await getJson(`/tx/${x.txid}/status`);
      if (st?.confirmed) { x.height = st.block_height; changed = true; }
    } catch (e) {
      if (/^404 /.test(e.message) && Date.now() - x.t > 30 * 60_000) { x.dropped = true; changed = true; }
    }
  }
  if (gen !== keyGen || !T.wallet.pub) return;
  if (changed) {
    // a send tracked during the reads stays on the list: the results go onto the stored one
    const stored = loadActivity();
    for (const x of stored) { const r = a.find((y) => y.txid === x.txid); if (r) { x.height = r.height; x.dropped = r.dropped; } }
    saveActivity(stored); renderActivity(); await refresh(); return;
  }
  if (satsTotal === 0 || a.some((x) => !x.height && !x.dropped) || pollN % 9 === 0) await refreshSats();
}

function isSilent(addr) { return /^t?sp1/i.test(addr); }

function shareUrl(txid, kind = 'sp') {
  const base = /^https?:$/.test(location.protocol) ? location.origin + location.pathname : 'https://tacit.finance/sats/';
  return `${base}#${kind}=${txid}&net=${T.NET.name}`;
}

function showShare(txid, kind) {
  $('share-lead').textContent = kind === 'st'
    ? 'A shielded payment hides who received it. Send the recipient this link so their wallet finds it:'
    : 'A silent payment leaves no reusable address on chain. Send the recipient this link so their wallet finds it:';
  $('share-url').textContent = shareUrl(txid, kind);
  show('share', true);
}

function sendAsset() {
  const v = $('send-asset').value;
  return v === 'sats' ? null : held.find((a) => a.id === v) || null;
}

function renderAssetPicker() {
  const sel = $('send-asset');
  const cur = sel.value;
  const opts = [new Option('sats', 'sats')];
  for (const a of held) opts.push(new Option(`${a.ticker} · ${fmtUnits(a.balance, a.decimals)} held`, a.id));
  sel.replaceChildren(...opts);
  sel.value = opts.some((o) => o.value === cur) ? cur : 'sats';
  renderSendLabels();
}

function renderSendLabels() {
  const net = curNet();
  const a = T ? sendAsset() : null;
  $('send-note').textContent = a
    ? `A ${a.ticker} transfer hides its amount. To a shielded address, it also hides who received it; your Bitcoin address pays its fee and shows.`
    : `Sats go out as an ordinary Bitcoin payment: the amount and your address show on chain. To a silent address (${net === 'mainnet' ? 'sp1' : 'tsp1'}…), the payment lands at a fresh address only the recipient can find. For a hidden amount, use Secret payment.`;
  if (!a) {
    $('to-label').textContent = net === 'mainnet'
      ? 'To: a bc1q… address or a silent address (sp1…)'
      : 'To: a tb1q… address or a silent address (tsp1…)';
    $('amt-label').textContent = 'Amount (sats)';
    $('amt').placeholder = `${DUST} or more`;
    $('amt').inputMode = 'numeric';
  } else {
    $('to-label').textContent = `To: a shielded address (${net === 'mainnet' ? 'tcs1' : 'tcsts1'}…) or a public key`;
    $('amt-label').textContent = `Amount (${a.ticker})`;
    $('amt').placeholder = fmtUnits(a.balance, a.decimals);
    $('amt').inputMode = 'decimal';
  }
}

function parseUnits(s, decimals) {
  const m = String(s || '').trim().match(/^(\d*)(?:\.(\d*))?$/);
  if (!m || (!m[1] && !m[2]) || (m[2] || '').length > decimals) throw fail(`Enter an amount with at most ${decimals} decimals.`);
  return BigInt((m[1] || '0') + (m[2] || '').padEnd(decimals, '0'));
}

// A send Bitcoin did not answer for, as it was asked: the wallet keeps it, and pressing again is that same one, so the balance it may have left behind does not hold it back.
let unanswered = null;
async function sendOnce(key, amt, go) {
  let r;
  try { r = await go(); } catch (e) { if (e?.unsure) { unanswered = key; track(e.txid, `Sent ${amt}, unanswered`); } throw e; }
  unanswered = null;
  return r;
}
const lastPress = (r) => (r.resent ? ' (the payment from your last press: it went out once)' : '');

async function sendToken(a) {
  const out = $('send-out');
  const raw = $('to').value.trim().toLowerCase().replace(/\s/g, '');
  if (!raw) throw fail('Enter a shielded address or a public key.');
  if (isSilent(raw) || T.decodeP2wpkhAddress(raw) || T.decodeP2trAddress(raw)) {
    throw fail('Tokens go to a shielded address or a public key. Silent and plain addresses take sats.');
  }
  const r = T.parseRecipientInput(raw);
  if (r.kind === 'error') throw fail(r.message.charAt(0).toUpperCase() + r.message.slice(1) + '.');
  const amount = parseUnits($('amt').value, a.decimals);
  if (amount <= 0n) throw fail('Enter an amount above zero.');
  const key = [a.id, raw, amount].join(' '), again = unanswered === key;
  if (!again && amount > a.balance) throw fail(`You hold ${fmtUnits(a.balance, a.decimals)} ${a.ticker}.`);
  if (!again && satsTotal !== null && satsTotal < TOKEN_SEND_SATS) throw fail(`A token send needs about ${fmtSats(TOKEN_SEND_SATS)} for fees. Add sats first.`);
  if (!isBackedUp()) { await ensureKey(); openBackup(); throw fail('Back up your key first (above), then send.'); }
  const amt = `${fmtUnits(amount, a.decimals)} ${a.ticker}`;
  if (T.NET.name === 'mainnet' && !confirm(`Send ${amt} to ${short(raw, 12)}?`)) return;
  show('share', false);
  await ensureKey();
  out.textContent = 'Building the transfer…';
  const stage = { 'commit-start': 'Sending the fee transaction…', 'reveal-start': 'Sending the transfer…' };
  const res = await sendOnce(key, amt, () => T.buildAndBroadcastCXfer({
    assetIdHex: a.id, amount, once: true,
    ...(r.kind === 'stealth' ? { stealthAddress: r.stealthAddress } : { recipientPubHex: r.pubHex }),
    onProgress: (s) => { if (stage[s]) out.textContent = stage[s]; },
  }));
  out.replaceChildren(`Sent ${amt}${r.kind === 'stealth' ? ', recipient hidden' : ''}${lastPress(res)} · `, txLink(res.revealTxid));
  track(res.revealTxid, `${r.kind === 'stealth' ? 'Shielded payment' : 'Sent'} ${amt}`);
  if (r.kind === 'stealth') showShare(res.revealTxid, 'st');
  $('amt').value = '';
  try { T.invalidateHoldingsCache?.(); } catch {}
  setTimeout(() => { refreshSats(); refreshAssets(); }, 3000);
}

function txLink(txid, n = 10) {
  const a = document.createElement('a');
  a.href = `${T.NET.explorer}/tx/${txid}`;
  a.target = '_blank'; a.rel = 'noopener noreferrer';
  a.textContent = short(txid, n);
  return a;
}

function checkRecipient(to) {
  const net = T.NET.name;
  const sp = T.decodeSilentPaymentAddress(to);
  if (sp) {
    if (sp.network !== net) throw fail(`That silent address is for ${sp.network}; this page is on ${net}.`);
    return true;
  }
  const hrp = net === 'mainnet' ? 'bc' : 'tb';
  const d = T.decodeP2wpkhAddress(to) || T.decodeP2trAddress(to);
  if (!d) throw fail(`Enter a ${hrp}1q… or ${hrp}1p… address, or a silent address (${net === 'mainnet' ? 'sp1' : 'tsp1'}…).`);
  if (d.hrp !== T.NET.hrp) throw fail(`That address is for ${d.hrp === 'bc' ? 'mainnet' : 'another network'}; this page is on ${net}.`);
  return false;
}

async function send() {
  const token = sendAsset();
  if (token) return sendToken(token);
  const out = $('send-out');
  const to = $('to').value.trim();
  if (!to) throw fail('Enter an address.');
  const silent = checkRecipient(to);
  const amt = parseSats($('amt').value);
  if (amt < DUST) throw fail(`Amount must be at least ${DUST} sats.`);
  const key = ['sats', to, amt].join(' ');
  if (unanswered !== key && satsTotal !== null && amt > satsTotal) throw fail(`You have ${fmtSats(satsTotal)}. Lower the amount or add sats first.`);
  if (T.NET.name === 'mainnet' && !confirm(`Send ${fmtSats(amt)} of real bitcoin to ${short(to, 12)}?`)) return;
  show('share', false);
  await ensureKey();
  out.textContent = 'Sending…';
  let r;
  try { r = await sendOnce(key, fmtSats(amt), () => T.buildAndBroadcastSatsSend({ recipientAddr: to, amountSats: amt })); }
  catch (e) {
    if (/insufficient sats|no plain-sats/i.test(e?.message || '')) throw fail(`Not enough sats for ${fmtSats(amt)} plus the network fee.`);
    throw e;
  }
  out.replaceChildren(`Sent ${fmtSats(r.recipientValue)}${lastPress(r)} · fee ${fmtSats(r.fee)} · `, txLink(r.txid));
  track(r.txid, `${silent ? 'Silent payment' : 'Sent'} ${fmtSats(r.recipientValue)}`);
  if (silent) showShare(r.txid, 'sp');
  $('amt').value = '';
  setTimeout(refreshSats, 3000);
}

function renderFound() {
  const box = $('found');
  box.replaceChildren();
  const credits = Object.entries(T?.wallet.pub ? T.loadSpCredits() || {} : {});
  let tokens = [];
  try { tokens = T?.wallet.priv ? Object.entries(T.loadStealthCredits() || {}) : []; } catch {}
  if (!credits.length && !tokens.length) return;
  const ol = document.createElement('ol');
  ol.className = 'lines compact';
  const row = (key, amount) => {
    const [txid, vout] = key.split(':');
    const li = document.createElement('li');
    const a = txLink(txid);
    a.textContent = `${short(txid, 8)}:${vout}`;
    const l = document.createElement('span'); l.append(a);
    const r = document.createElement('span'); r.textContent = amount;
    li.append(l, r);
    ol.append(li);
  };
  for (const [key, c] of credits) row(key, fmtSats(c.sats) + (c.coinClass ? ` · ${c.coinClass === 'mixed' ? 'mixed' : 'mix entry'}, kept apart` : '') + (spentChecked.get(key) ? ' · spent' : ''));
  const said = { checking: ' · being checked, not counted yet', invalid: ' · did not validate, not counted' };
  for (const [key, c] of tokens) row(key, tokenAmount(c.assetIdHex, c.amount) + (said[creditState.get(key)] || ''));
  const h = document.createElement('p');
  h.className = 'muted';
  h.textContent = tokens.some(([key]) => creditState.get(key) === 'checking' || creditState.get(key) === 'invalid')
    ? 'Found for you. Send spends the ones counted like anything else you hold:'
    : 'Found for you. Send spends them like anything else you hold:';
  box.append(h, ol);
}

function tokenAmount(assetIdHex, amount) {
  const m = held.find((a) => a.id === assetIdHex) || (() => { try { return T.getAssetMeta(assetIdHex); } catch { return null; } })() || {};
  const d = Number.isInteger(m.decimals) ? m.decimals : 0;
  return `${fmtUnits(BigInt(amount), d)} ${m.ticker && m.ticker !== '???' ? m.ticker : short(assetIdHex, 4)}`;
}

async function checkToken(txid) {
  const found = await T.discoverStealthFromTxid(txid, { merge: true });
  for (const f of found) track(txid, `Received ${tokenAmount(f.assetIdHex, f.amount)}`);
  return found;
}

async function poolAssetIds() {
  try { const m = await import(SECRET_URL); return (m.livePoolAssets?.() || []).map((a) => a.id); } catch { return []; }
}

async function scanTokens(line) {
  const seeded = T.NET.name === 'mainnet' ? await poolAssetIds() : [];
  const ids = [...new Set([...(KNOWN_ASSETS[T.NET.name] || []), ...seeded, ...held.map((a) => a.id)])];
  let found = 0, txs = 0;
  for (const id of ids) {
    const r = await T.scanAssetForStealthReceipts(id, {
      onProgress: (p) => { line.textContent = `Tokens: ${txs + p.txsScanned + p.txsSkipped} transfers checked · ${found + p.found} found…`; },
    });
    found += r.discovered.length;
    txs += r.txsScanned + r.txsSkipped;
    for (const f of r.discovered) track(f.txid, `Received ${tokenAmount(f.assetIdHex, f.amount)}`);
  }
  line.textContent = `Tokens: ${txs.toLocaleString('en-US')} transfers checked, ${found ? `${found} payment${found === 1 ? '' : 's'} found for you` : 'none for you'}.`;
  return found;
}

async function checkPayment(txid, kind = null) {
  const out = $('scan-out');
  await ensureKey();
  out.textContent = `Checking ${short(txid, 8)}…`;
  let found = [], spErr = null;
  if (kind !== 'st') {
    try { found = await T.discoverSilentPaymentFromTxid(txid); }
    catch (e) {
      if (/missing or malformed/.test(e?.message || '')) throw fail(`Transaction ${short(txid, 8)} was not found on ${T.NET.name}.`);
      if (/not fully indexed/.test(e?.message || '')) throw fail(`Transaction ${short(txid, 8)} is not indexed yet. Try again in a minute.`);
      if (kind === 'sp') throw e;
      spErr = e;
    }
  }
  if (found.length) {
    const total = found.reduce((s, f) => s + Number(f.sats), 0);
    out.replaceChildren(`Found ${fmtSats(total)} for you in `, txLink(txid), '.');
    track(txid, `Received ${fmtSats(total)}`);
  } else {
    const tokens = kind === 'sp' ? [] : await checkToken(txid).catch((e) => {
      if (/missing or malformed/.test(e?.message || '')) return [];
      throw e;
    });
    if (tokens.length) out.replaceChildren(`Found ${tokens.map((f) => tokenAmount(f.assetIdHex, f.amount)).join(' + ')} for you in `, txLink(txid), '.');
    else if (spErr) throw spErr;
    else out.replaceChildren('That payment is not addressed to this wallet. ', txLink(txid));
  }
  try { T.invalidateHoldingsCache?.(); } catch {}
  await refresh();
}

let hashChecked = null;
async function checkHashPayment() {
  const h = parseHash();
  const net = h.net;
  const sp = h.sp || h.st;
  const kind = h.sp ? 'sp' : 'st';
  if (!sp || !T?.wallet.pub || hashChecked === sp) return;
  if (net && net !== T.NET.name) return;
  const out = $('scan-out');
  await busy([$('btn-check'), $('btn-scan')], () => { hashChecked = sp; return checkPayment(sp, kind); }, out);
}

function parseCheckInput(s) {
  s = s.trim();
  const m = s.match(/[#&?](sp|st)=([0-9a-fA-F]{64})/) || s.match(/^()([0-9a-fA-F]{64})$/);
  if (!m) throw fail('Paste a payment link or a 64-character txid.');
  if (/[#&?]net=signet/.test(s)) throw fail('That link is for signet, which is switched off.');
  return { txid: m[2].toLowerCase(), kind: m[1] || null };
}

function withTimeout(signal, ms = FETCH_MS) {
  if (!signal) return AbortSignal.timeout(ms);
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : signal;
}

async function getJson(path, signal) {
  // a transaction or an address of this key goes through the private route on mainnet (dapp/esplora-route.js), and is not asked of an explorer in the open when the road fails
  if (T.NET.name === 'mainnet') {
    const routed = (await import('../esplora-route.js')).esploraRead(path, { signal: withTimeout(signal) });
    if (routed) {
      const r = await routed;
      if (r.ok) return r.json();
      throw new Error(`${r.status} ${path}`);
    }
  }
  const bases = [T.NET.api, T.NET.api2].filter(Boolean);
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    const base = bases[attempt % bases.length];
    try {
      const r = await fetch(base + path, { signal: withTimeout(signal) });
      if (r.ok) return path.endsWith('/height') ? r.text() : r.json();
      last = new Error(`${r.status} ${path}`);
      if (r.status === 404 || r.status === 400) throw last;
    } catch (e) {
      if (signal?.aborted || e === last && /^40[04] /.test(e.message)) throw e;
      last = e;
    }
    await new Promise((res) => setTimeout(res, 400 * (attempt + 1)));
  }
  throw last;
}

async function scan() {
  const url = SP_INDEX_URL[T.NET.name];
  await ensureKey();
  const ctl = new AbortController();
  scanAbort = ctl;
  show('btn-scan-stop', true);
  $('btn-scan-stop').disabled = false;
  const out = $('scan-out');
  const satsLine = document.createElement('div');
  const tokLine = document.createElement('div');
  out.replaceChildren(satsLine, tokLine);
  satsLine.textContent = 'Sats: starting…';
  let res = null, prog = null, tokens = 0;
  try {
    if (!url || !indexState.ok) {
      satsLine.textContent = 'Sats: the silent-payment index is offline. Paste the payment link instead.';
    } else {
      try {
        res = await T.scanSilentPaymentsViaIndex({
          baseUrl: url,
          signal: ctl.signal,
          onProgress: (p) => { prog = p; satsLine.textContent = `Sats: block ${p.height} of ${p.to} · ${p.found} found…`; },
        });
        const n = res.found.length;
        const total = res.found.reduce((s, f) => s + Number(f.sats || 0), 0);
        const span = res.blocks ? `${res.blocks.toLocaleString('en-US')} block${res.blocks === 1 ? '' : 's'}` : 'no new blocks';
        satsLine.textContent = `Sats: ${ctl.signal.aborted ? 'stopped, ' : ''}${span}, ${res.txs.toLocaleString('en-US')} transactions checked, ${n ? `${fmtSats(total)} found for you` : 'none for you'}.`;
        for (const f of res.found) track(f.txid, `Received ${fmtSats(f.sats)}`);
      } catch (e) {
        const found = prog?.found || 0;
        satsLine.textContent = ctl.signal.aborted
          ? `Sats: stopped${prog ? ` at block ${prog.height}` : ''}. ${found} found.`
          : `Sats: stopped${prog ? ` at block ${prog.height}` : ''}: ${errMsg(e)} ${found} found so far.`;
      }
    }
    if (ctl.signal.aborted) return;
    tokLine.textContent = 'Tokens: checking…';
    try { tokens = await scanTokens(tokLine); }
    catch (e) { tokLine.textContent = `Tokens: ${errMsg(e)}`; }
  } finally {
    scanAbort = null;
    show('btn-scan-stop', false);
    renderScan();
    if (tokens) { try { T.invalidateHoldingsCache?.(); } catch {} }
    if (res?.found.length || prog?.found || tokens) await refresh(); else renderFound();
  }
}

const told = new WeakMap();
function emit() {
  const pubHex = openPub, on = !!pubHex;
  const detail = { connected: on, unlocked: on, address: on ? T.wallet.address() : null, pubHex, sats: satsTotal };
  const sig = JSON.stringify(detail);
  for (const fn of listeners) {
    if (told.get(fn) === sig) continue;
    told.set(fn, sig);
    try { fn(detail); } catch (e) { console.error(e); }
  }
}

let secretMounted = false;
let secretHandle = null;
async function mountSecret() {
  if (secretMounted) return;
  secretMounted = true;
  const ph = $('secret-placeholder');
  const mainnet = T.NET.name === 'mainnet';
  let mod;
  try { mod = await import(SECRET_URL); } catch (e) { console.warn('[sats] secret.js', e); if (ph) ph.textContent = 'Secret payments are coming soon.'; return; }
  const fn = mainnet ? mod.mountMainnet : mod.mount;
  if (typeof fn !== 'function') { if (ph) ph.textContent = 'Secret payments are coming soon.'; return; }
  if (ph) ph.remove();
  show('secret-steps', true);
  try {
    secretHandle = await fn($('secret-steps'), {
      tacit: T,
      wallet: T.wallet,
      network: T.NET.name,
      log,
      refresh,
      ensureKey,
      track,
      errMsg,
      signIn,
      onWallet(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    });
    emit();
  } catch (e) { log('Secret payment failed to load: ' + errMsg(e), 'error'); }
}

let ethMounted = false;
async function mountEth() {
  if (ethMounted) return;
  ethMounted = true;
  const ph = $('eth-placeholder');
  let mod;
  try { mod = await import(ETH_URL); } catch (e) { console.warn('[sats] eth.js', e); ph.textContent = 'Private ETH is coming soon.'; return; }
  ph.remove();
  try {
    await mod.mount($('eth-root'), {
      wallet: T.wallet, network: T.NET.name, ensureKey, errMsg, hold, toast, signIn, connectEth: () => connectEvmSheet(session.evm),
      onWallet(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    });
  } catch (e) { log('Private ETH failed to load: ' + errMsg(e), 'error'); }
}

async function poolStatus() {
  try {
    const r = await fetch(POOL_STATUS, { cache: 'no-store', signal: AbortSignal.timeout(FETCH_MS) });
    if (!r.ok) throw fail(r.status);
    const s = await r.json();
    $('h').textContent = s.height ?? '—';
    $('n').textContent = s.leafCount ?? '—';
    $('r').textContent = s.root ? s.root.slice(0, 10) + '…' + s.root.slice(-6) : '—';
    $('st').textContent = s.halted ? 'paused' : 'replaying';
    $('dot').classList.toggle('on', !s.halted);
  } catch { $('st').textContent = 'offline'; $('dot').classList.remove('on'); }
}

function wire() {
  $('chip').onclick = toWallet;
  for (const b of [$('btn-signin'), ...document.querySelectorAll('[data-signin]')]) b.onclick = signIn;
  window.walletPressed?.(signIn);                      // a press made before this was here (side-early.js)
  $('send-asset').onchange = () => { renderSendLabels(); show('share', false); $('send-out').textContent = ''; };
  $('copy-st').onclick = () => copy($('w-st').dataset.full);
  $('btn-refresh').onclick = () => busy($('btn-refresh'), async () => { spentChecked.clear(); exitStale = true; try { T.invalidateHoldingsCache?.(); } catch {} await refresh(); });
  $('btn-sweep').onclick = () => busy([$('btn-sweep'), $('btn-send')], sweep, $('sweep-out'), { pays: true });
  $('btn-fund').onclick = () => { show('fund-row', $('fund-row').classList.contains('hidden')); $('fund-amt').focus(); };
  $('btn-fund-go').onclick = () => busy($('btn-fund-go'), fund, null, { pays: true });
  $('btn-backup').onclick = () => { if ($('backup').classList.contains('hidden')) openBackup(); else hideBackup(); };
  $('btn-backup-copy').onclick = () => copySecret(keyHex()).then(() => toast(`Key copied. ${COPIED}`), () => toast('This browser did not allow copying. Show the key and write it down.', true));
  $('btn-backup-show').onclick = () => {
    const on = $('backup-key').classList.contains('hidden');
    show('backup-key', on); $('backup-key').textContent = on ? keyHex() : ''; $('btn-backup-show').textContent = on ? 'Hide key' : 'Show key';
  };
  $('btn-backup-done').onclick = () => { store.set(ACK(), '1'); hideBackup(); };
  $('btn-lock').onclick = () => {
    if (working || moving()) { toast('Wait for the step in progress to finish, or leave its round, then lock.', true); return; }
    session.lock(); log('Locked. Open your wallet again any time.');
  };
  $('copy-addr').onclick = () => copy($('w-addr').textContent);
  $('copy-sp').onclick = () => copy($('w-sp').dataset.full);
  $('btn-send').onclick = () => busy([$('btn-send'), $('btn-sweep')], send, $('send-out'), { pays: true });
  $('btn-share-copy').onclick = () => copy($('share-url').textContent);
  $('btn-check').onclick = () => busy([$('btn-check'), $('btn-scan')], () => { const p = parseCheckInput($('check-in').value); return checkPayment(p.txid, p.kind); }, $('scan-out'));
  $('btn-scan').onclick = () => busy([$('btn-scan'), $('btn-check')], scan, $('scan-out'));
  $('btn-scan-stop').onclick = () => { scanAbort?.abort(); $('btn-scan-stop').disabled = true; };
  window.addEventListener('hashchange', () => {
    const sp = parseHash().sp || parseHash().st;
    hashChecked = null;
    if (sp) selectTab('receive');
    paintWhy();
    checkHashPayment();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && T?.wallet.pub && pollTimer) poll(); });
}

const TAB_PREF = 'tacit-sats-tab-v1';
function tabs() { return [...document.querySelectorAll('[role=tab]')]; }
function selectTab(id, { focus = false, remember = false } = {}) {
  const all = tabs();
  const tab = all.find((t) => t.id === `tab-${id}`) || all[0];
  for (const t of all) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute('aria-controls')).hidden = !on;
  }
  if (focus) tab.focus();
  if (remember) store.set(TAB_PREF, tab.id.slice(4));
}
function wireTabs() {
  const all = tabs();
  all.forEach((t, i) => {
    t.onclick = () => selectTab(t.id.slice(4), { remember: true });
    t.onkeydown = (e) => {
      const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key];
      if (j === undefined) return;
      e.preventDefault();
      selectTab(all[(j + all.length) % all.length].id.slice(4), { focus: true, remember: true });
    };
  });
  const h = parseHash();
  selectTab(h.eth ? 'eth' : h.sp || h.st ? 'receive' : store.get(TAB_PREF) || 'send');
}

function errorHook() {
  if (!new URLSearchParams(location.search).has('debug')) return;
  const box = document.createElement('pre');
  box.id = 'debug-errors'; box.hidden = true;
  document.body.append(box);
  const add = (m) => { box.textContent += m + '\n'; };
  window.addEventListener('error', (e) => add('error: ' + (e.message || e.error)));
  window.addEventListener('unhandledrejection', (e) => add('rejection: ' + (e.reason?.message || e.reason)));
}

async function boot() {
  errorHook();
  wire();
  wireTabs();
  renderNet();
  paintChip();
  paintWhy();
  poolStatus();
  probeIndex();
  setInterval(() => { if (!document.hidden) poolStatus(); }, 60_000);
  await resume();
}

boot();
