// Bitcoin for the trade page: tacit.js loaded for this visit, and the key a visitor opens to sign with. The key lives in tacit.js's wallet
// object until it is locked, and kept for this tab (tab-key.js). What else is stored is the public record of how it was opened, which every page that opens a
// Tacit key reads (tacit-wallet-known.js), so a visitor is offered the wallet they already use.
//
// These are the ways in /tac has (dapp/tac/app.js) that need nothing but the wallet or the passkey itself. A key pasted in, one saved in
// the browser and one an extension funds each ask for a passphrase in tacit.js's own dialogs, which belong to the classic app.

import { makeEvmAccount } from '/evm-account.js';
import { tabKeyRead, tabKeyWrite, tabKeyClear, tabKeyLock, tabKeyWatch, onTabKey } from '/tab-key.js?cb=c2efde8a';

const TACIT_URL = '/tacit.js?cb=68c1b647', KNOWN_URL = '/tacit-wallet-known.js?cb=ec5b5193', EVM_URL = '/evm-wallet.js?cb=6cf496d9';
const DEPS_URL = '/vendor/tacit-deps.min.js', PRF_URL = '/prf-wallet.js';
const RECORD = 'tacit-trade-id-v1';                                           // how this page last opened a key: public data only
const KNOWN_IDS = [RECORD, 'tacit-tac-id-v1', 'tacit-pay-hub-id-v1', 'tacit-lite-id-v1', 'tacit-pay-id-v1'];
const SHARED_NET = 'tacit-network-v1', PREV_NET = 'tacit-trade-prev-net-v1';
// tacit.finance's records of which wallet it has open. A turn may rewrite them, so each turn puts them back.
const SHARED_WALLET_KEYS = ['tacit-eth-identity', 'tacit-btc-identity', 'tacit-active-mode-v1', 'tacit-ext-mode-v1', 'tacit-ext-state-v1',
  ...['mainnet', 'signet'].flatMap((n) => [`tacit-eth-identity:${n}`, `tacit-btc-identity:${n}`, `tacit-active-mode-v1:${n}`])];
const DERIVED = new Set(['eth', 'btc', 'passkey']);                          // ways in where the wallet or passkey is itself the backup of the key

const lc = (s) => String(s || '').toLowerCase();
const writeJson = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage is a convenience */ } };
export const short = (a, n = 4) => (!a ? '' : a.length > 2 * n + 4 ? `${a.slice(0, n + 2)}…${a.slice(-n)}` : a);
export class Cancelled extends Error { constructor(m = 'Cancelled.') { super(m); this.unlockCancelled = true; } }

// tacit.js reads the shared network once, at import. This page pins mainnet for its visit and puts the previous value back when it goes away,
// so the main app keeps the network its user chose.
function pinNetwork() {
  try {
    const cur = localStorage.getItem(SHARED_NET);
    if (sessionStorage.getItem(PREV_NET) === null && cur !== 'mainnet') sessionStorage.setItem(PREV_NET, cur ?? '');
    localStorage.setItem(SHARED_NET, 'mainnet');
  } catch { /* storage is a convenience */ }
}
let restoring = false;
function restoreNetwork() {
  if (restoring) return; restoring = true;
  addEventListener('pagehide', () => {
    try {
      const p = sessionStorage.getItem(PREV_NET);
      if (p !== null) { p === '' ? localStorage.removeItem(SHARED_NET) : localStorage.setItem(SHARED_NET, p); sessionStorage.removeItem(PREV_NET); }
    } catch { /* storage is a convenience */ }
  });
}

// `moved(text)`: the wallet that opened the key has moved to another account or locked, and `text` says so. The page locks the key in full and says it;
// a page that gives no `moved` has the session lock.
// A Bitcoin wallet's way in, in a turn of tacit.js (`T`): the wallet signs, and the key it opens is taken out of tacit.js's wallet with `tPriv`.
// `k` is the record of a wallet opened before, whose account must be the one connected. /trade and the fast bridge page both open a key this way.
const mainnetBtc = (a) => { if (!/^(bc1|[13])/i.test(String(a || ''))) throw new Error('Your Bitcoin wallet is on a test network. Switch it to mainnet.'); };
export async function openBtcWallet(T, { k = null, tPriv, passkey = false }) {
  T.wallet.priv = null; T.wallet.pub = null; T.wallet.mode = null;
  const av = T.extWallet.available();
  if (!av.satsConnect && !av.unisat) throw new Error(`No Bitcoin wallet found in this browser. Install Xverse, Leather or UniSat${passkey ? ', or use a passkey' : ''}.`);
  const st = await T.extWallet.connectDefault();
  mainnetBtc(st.address);
  if (k?.address && st.address !== k.address) { T.extWallet.state = null; throw new Error(`Switch your Bitcoin wallet to ${short(k.address, 6)}, the account this Tacit wallet was opened with.`); }
  // A wallet enrolled before signs once and must open the key it opened then; a new one signs twice, the second proving it signs the same way.
  const prior = k?.btc?.address === st.address ? k.btc : T.btcWallet._read?.();
  T.btcWallet.state = prior?.address === st.address ? prior : null;
  try {
    if (T.btcWallet.state) await T.btcWallet.login(); else await T.btcWallet.enroll();
    return { mode: 'btc', priv: tPriv(), pubHex: T.btcWallet.state.tacitPubkey, address: st.address, btc: { ...T.btcWallet.state } };
  } catch (e) {
    if (e?._btcNonDeterministic) { T.btcWallet.state = null; T.extWallet.state = null; throw new Error('This Bitcoin wallet signs differently each time, so it cannot open a Tacit wallet by itself. Open your Tacit wallet in the classic app, or use a passkey or an Ethereum wallet.'); }
    T.extWallet.state = null; throw e;
  }
}

// `busy()`: true while the page is in the middle of an action; a key is not locked for lack of use while it is.
export function makeBtcSession({ moved = null, busy = null } = {}) {
  let T = null, D = null, prf = null, K = null, evm = null, loading = null, key = null, evmAddress = null, walletQ = Promise.resolve();
  const listeners = new Set(), emit = () => listeners.forEach((f) => { try { f(); } catch { /* a listener must not break the session */ } });

  const load = () => (loading ||= (async () => {
    pinNetwork(); restoreNetwork();
    globalThis.__TACIT_NO_INIT__ = true;
    const [t, d, p, k, e] = await Promise.all([import(TACIT_URL), import(DEPS_URL), import(PRF_URL), import(KNOWN_URL), import(EVM_URL)]);
    T = t; D = d; prf = p; K = k;
    evm = e.makeEvmWallet({ secp: d.secp, sha256: d.sha256, keccak256: d.keccak_256, bytesToHex: d.bytesToHex, hexToBytes: d.hexToBytes, prfBytesToScalar: p.prfBytesToScalar, netName: 'mainnet' });
    return T;
  })().catch((e) => { loading = null; throw e; }));

  // A turn may rewrite tacit.finance's records of which wallet it has open. Each turn puts them back, except a record another tab writes while
  // the turn runs: that one is theirs, and is left as they wrote it.
  async function keepShared(fn) {
    let snap = [];
    try { snap = SHARED_WALLET_KEYS.map((k) => [k, localStorage.getItem(k)]); } catch { /* storage is a convenience */ }
    const theirs = new Set(), seen = (e) => { if (e.storageArea === localStorage) theirs.add(e.key); };
    addEventListener('storage', seen);
    try { return await fn(); } finally {
      removeEventListener('storage', seen);
      for (const [k, v] of snap) { if (theirs.has(k) || theirs.has(null)) continue; try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* storage is a convenience */ } }
    }
  }
  // tacit.js keeps one global wallet, so each use runs in its own turn: a key never changes mid-operation.
  const turn = (fn) => { const r = walletQ.then(async () => { await load(); return keepShared(fn); }); walletQ = r.catch(() => {}); return r; };

  const pubOf = (privHex) => D.bytesToHex(D.secp.getPublicKey(D.hexToBytes(privHex), true));
  // `signal` (from the sign-in sheet's Cancel): the wallet's own prompt cannot be taken back, but a key whose sign-in was cancelled is never opened by it
  const live = (signal) => { if (signal?.aborted) throw Object.assign(new Error('Cancelled in your wallet.'), { code: 4001, unlockCancelled: true }); };
  const tPriv = () => { const h = D.bytesToHex(T.wallet.priv); T.wallet.priv.fill(0); T.wallet.priv = null; return h; };

  // Every way in ends here: the key goes into tacit.js for this visit, and only the key the wallet said it would open.
  async function setKey(k) {
    const pubHex = lc(String(k.pubHex || pubOf(k.priv)).replace(/^0x/, ''));
    if (pubOf(k.priv) !== pubHex) throw new Error('That wallet opened a different key than expected. Nothing was changed.');
    const { priv, ...rest } = k;
    forget();
    await turn(() => {
      T.wallet.priv = D.hexToBytes(priv); T.wallet.pub = D.hexToBytes(pubHex);
      T.wallet.mode = DERIVED.has(k.mode) ? k.mode : null;                  // a derived key is its own backup: tacit.js asks for no export before a listing
      try { T.invalidateHoldingsCache?.(); } catch { /* the cache is rebuilt on the next read */ }
    });
    const account = makeEvmAccount({ secp: D.secp, keccak256: D.keccak_256, sha256: D.sha256 });
    evmAddress = account.deriveEvmAccount(D.hexToBytes(priv), 'mainnet').address;
    key = { ...rest, pubHex };
    writeJson(RECORD, key);
    tabKeyWrite({ ...k, pubHex });
    emit();
  }
  function forget() {
    key = null;
    evmAddress = null;
    if (T) { T.wallet.priv = null; T.wallet.pub = null; T.wallet.mode = null; try { T.invalidateHoldingsCache?.(); } catch { /* the cache is rebuilt on the next read */ } }
  }

  // The ways in, each ending in setKey. `pick(list)` chooses among several Ethereum wallets (the page's own picker).
  const open = {
    async eth(k, pick, { wc = false, onStep, signal } = {}) {
      await load();
      const id = await evm.deriveIdentity({ pick, expect: k?.address, wc, onStep, signal, follow: !!signal });   // with a cancel to hand, a wallet on another account is waited for
      live(signal);
      await setKey({ mode: 'eth', priv: id.priv, pubHex: k?.pubHex || id.pubHex, address: '0x' + lc(id.address).replace(/^0x/, '') });
    },
    async passkey(k, _pick, { signal } = {}) {
      await load();
      if (!prf.isPasskeyAvailable()) throw new Error('Passkeys need a browser that supports them.');
      const r = await prf.prfLogin({ credentialId: k?.credentialId, signal });
      if (signal?.aborted) { r.priv.fill(0); live(signal); }
      const pubHex = D.bytesToHex(r.pub), m = prf.loadPrfMap();
      const label = k?.label || Object.keys(m).find((l) => m[l]?.credentialId === r.credentialId) || `passkey-${pubHex.slice(0, 6)}`;
      m[label] = { credentialId: r.credentialId, pubkey: pubHex, createdAt: m[label]?.createdAt || Date.now(), lastUsed: m[label]?.lastUsed ?? Date.now() };
      prf.savePrfMap(m);
      const priv = D.bytesToHex(r.priv); r.priv.fill(0);
      await setKey({ mode: 'passkey', priv, pubHex, label, credentialId: r.credentialId });
    },
    async newPasskey({ signal } = {}) {
      await load();
      if (!prf.isPasskeyAvailable()) throw new Error('Passkeys need a browser that supports them.');
      const m = prf.loadPrfMap();
      let label = 'Tacit', n = 1;
      while (m[label]) label = `Tacit ${++n}`;
      const r = await prf.prfRegister(label, { signal });
      if (signal?.aborted) { r.priv.fill(0); live(signal); }
      m[label] = { credentialId: r.credentialId, pubkey: r.pubHex, createdAt: Date.now(), lastUsed: Date.now() };
      prf.savePrfMap(m);
      const priv = D.bytesToHex(r.priv); r.priv.fill(0);
      await setKey({ mode: 'passkey', priv, pubHex: r.pubHex, label, credentialId: r.credentialId });
    },
    async btc(k, _pick, { signal } = {}) {
      await load();
      const opened = await turn(() => openBtcWallet(T, { k, tPriv, passkey: prf.isPasskeyAvailable() }));
      if (signal?.aborted) { try { forget(); } catch { } live(signal); }
      await setKey(opened);
    },
  };

  const knownIds = () => (K ? K.knownWallets(KNOWN_IDS) : { primary: null, other: null });
  // A record whose way in this page does not offer (a key saved in the browser, or one an extension funds) is not offered here.
  const usable = (w) => (w && DERIVED.has(w.mode) ? w : null);
  // The wallet that opened a key is the proof of it: when that wallet moves to another account, or locks, the key is locked too, as on every other
  // page of the site.
  addEventListener('tacit:evm-accounts', (e) => {
    if (key?.mode !== 'eth') return;
    const shown = (e.detail?.accounts || []).map(lc), a = shown[0];
    if (shown.includes(lc(key.address))) return;                         // the wallet still shows the site the account that opened the key, whichever it has in front
    const why = `Your wallet ${a ? 'switched accounts' : 'locked'}, so the Tacit key opened with it was locked. Open it again to continue.`;
    tabKeyClear();
    if (moved) moved(why); else { forget(); emit(); }
  });
  // an open key is locked after IDLE with no use of the site, or by Lock in another tab (tab-key.js), the way the sign-in sheet says it is
  tabKeyWatch({ busy, onIdle: (why) => { if (!key) return; if (moved) moved(why); else { forget(); emit(); } } });
  // The key this tab opened on another page of the site, or another tab has open (tab-key.js), opened with no sign-in: one that needs no wallet at
  // once, an Ethereum wallet's once that wallet answers, without a prompt, as the account that opened it. Another account lets it go; a wallet
  // that does not answer yet (still starting, or locked) opens nothing, and is asked again when it is ready.
  // (also when another session of this page opens a key after this one loaded: a session that already holds a key keeps it)
  let adopting = null, lateOn = false;
  const adopt = () => (adopting ||= (async () => {
    const kept = key ? null : tabKeyRead();
    if (!kept) return;
    await load();
    if (kept.mode === 'eth') {
      if (!lateOn) { lateOn = true; evm.onLate(adopt); }
      const c = await evm.holding({ expect: kept.address });
      if (c && '0x' + lc(c.address) !== lc(kept.address)) { if (!key) tabKeyClear(); return; }
      if (!c) return;
    }
    if (key || tabKeyRead()?.priv !== kept.priv) return;               // (locked, or another opened, meanwhile)
    try { await setKey(kept); } catch { tabKeyClear(); }
  })().catch(() => { }).finally(() => { adopting = null; }));
  adopt();
  onTabKey(adopt);
  return {
    load, turn, open, setKey,
    get evmAddress() { return evmAddress; },
    get T() { return T; }, get D() { return D; }, get key() { return key; }, get unlocked() { return !!(key && T && T.wallet.priv); },
    get address() { return key && T ? T.wallet.address() : null; },
    known: () => usable(knownIds().primary), other: () => usable(knownIds().other),
    passkeyAvailable: () => !!prf?.isPasskeyAvailable?.(), ethAvailable: () => !!evm?.available?.(), warm: () => evm?.warm?.(), soleWallet: () => evm?.soleWallet?.() || null, canPair: () => !!evm?.canPair?.(),
    btcSeen: () => !!(window.btc_providers?.length || window.XverseProviders?.BitcoinProvider || window.LeatherProvider || window.unisat),
    lock({ here = false } = {}) { forget(); if (here) tabKeyClear(); else tabKeyLock(); emit(); },      // `here`: this tab only (trade/key.js)
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
