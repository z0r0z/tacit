import { makeKeySession, signInSheet } from '/trade/key.js?cb=46c1276a';
import { makeTacitSession } from '/tacit-session.js?cb=4636e436';
import { getUx as loadUx, forgetUx } from '/trade/poolux.js?cb=59d125e5';
import { onMainnet, connectedInjected } from '/eth-nodes.js';
import { mountFast } from '/fast/ui.js?cb=498959fd';
import { mountProvide } from '/fast/provide.js?cb=0818e8c4';
import { mountBound } from '/fast/bound.js?cb=37ac2327';
import { mountReverse } from '/fast/reverse.js?cb=46ead966';
import { discoverProviders, PROVIDER_DEFAULTS } from '/fast/discover.js?cb=f6d2011e';
import { makeWants } from '/fast/want.js?cb=2b6bef5c';
import { secp, bytesToHex, hexToBytes } from '/vendor/tacit-deps.min.js';
import { invaderSvg } from '/prove/invader.js?cb=e8a5ec59';
import { watchPfps } from '/pfp.js?cb=82edf8f3';
watchPfps();      // the chosen pictures of the addresses drawn here (pfp.js)

// The fast bridge page: TAC held on Bitcoin goes to the key's private balance through a provider, and any key can be a provider
// (docs/FAST-BRIDGE.md). The providers are the ones /fast/lp.json names, each with the key it signs for, and the ones that post
// their ads on the boards it names. A provider run on this machine can be named in the address
// (?lp=<url>&claimPub=<hex>&board=<url>) when the page is open from localhost.
const TACIT_URL = '/tacit.js?cb=746d06ca';
// the bridge itself (the lock, the settle, the key's own provider) loads when a key opens; a touch on the page fetches its modules ahead
let warmed = false;
const warm = () => { if (warmed) return; warmed = true; const t = document.getElementById('warm'); if (t) document.head.append(t.content.cloneNode(true)); };
const wire = () => { warm(); return import('/fast/wire.js?cb=09a1704d'); };
for (const ev of ['pointerdown', 'focusin']) document.querySelector('main')?.addEventListener(ev, warm, { once: true });

async function lists() {
  const q = new URLSearchParams(location.search);
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && (q.get('lp') || q.get('board'))) {
    return { providers: q.get('lp') ? [{ name: 'Local provider', base: q.get('lp'), claimPub: q.get('claimPub') || null }] : [], boards: q.get('board') ? [q.get('board')] : [] };
  }
  try {
    const r = await fetch('/fast/lp.json', { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
    const j = r.ok ? await r.json() : null;
    return { providers: Array.isArray(j?.providers) ? j.providers : [], boards: Array.isArray(j?.boards) ? j.boards : [] };
  } catch { return { providers: [], boards: [] }; }
}
// read while the page draws: the card, the panels and the key wait for nothing
const LISTS = lists();

// what a key provides is kept in this browser, apart from the swaps of the same key as a user
const OPEN_PREFIX = (pub) => `tacit-fastlp-v1:mainnet:${pub}:swaps:`;
const ENDED = ['done', 'refunded', 'rejected', 'aborted', 'lost'];
const hasOpen = (pub) => {
  try {
    const p = OPEN_PREFIX(pub);
    // (a record that cannot be read is not a reason to say that none is open: each is read on its own)
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (!k || !k.startsWith(p)) continue; try { if (!ENDED.includes(JSON.parse(localStorage.getItem(k)).phase)) return true; } catch { /* this one is not a record */ } }
  } catch { /* nothing kept */ }
  return false;
};
// and so are the sends to Bitcoin of a key (fast/wire.js openReverse): one that is not over, or is still being asked for
const SENDS = (pub) => `tacit-fastbridge-reverse-v1:mainnet:${pub}:`;
const hasSend = (pub) => {
  try {
    const p = SENDS(pub);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(p)) continue;
      try { const r = JSON.parse(localStorage.getItem(k)); if (k.includes(':swaps:') ? !ENDED.includes(r.phase) : k.includes(':quotes:') && r.swapId && !r.settled && !r.gaveUp) return true; } catch { /* this one is not a record */ }
    }
  } catch { /* nothing kept */ }
  return false;
};
const SETTINGS = (pub) => `tacit-fastlp-settings-v1:${pub}`;
const settings = {
  get: (pub) => { try { return JSON.parse(localStorage.getItem(SETTINGS(pub))); } catch { return null; } },
  set: (pub, v) => { try { localStorage.setItem(SETTINGS(pub), JSON.stringify(v)); } catch { /* a convenience */ } },
};

let ui = null, TS = null;
// The pool module reads Ethereum through public nodes and, as the last of them, the wallet this page opened the key with (while it is on
// mainnet), else a wallet the site is already connected to: a provider whose public nodes refuse it keeps working through its own wallet.
const walletRead = onMainnet(() => keyS.walletProvider?.() || null);
// the wallet a settle the relay holds is sent from: the one the key was opened with, else one the site is connected to (it is asked to be on mainnet)
const sendWallet = () => keyS.walletProvider?.() || connectedInjected();
// while the wallet is asked to send a settle the relay holds, the page says why it opened
let asking = 0;
const ask = (on) => {
  asking = Math.max(0, asking + (on ? 1 : -1));
  const el = document.getElementById('fx-wallet'); if (el) el.hidden = !asking;
  if (on) notify('The relay is holding a step of your bridge: confirm it in your wallet.');
};
const getUx = async () => { const ux = await loadUx(); ux.useWallet(() => walletRead() || connectedInjected()); return ux; };
// The wallet that opened the key moving to another account, or locking, locks the key in full (the session, the pool module's copies and the provider
// go with it, through onChange), and then the card says why.
const keyS = makeKeySession({ moved: (why) => { keyS.lock(); ui?.lock(why); }, busy: () => !!provide?.busy?.() });
TS = makeTacitSession({ url: TACIT_URL, key: () => (keyS.unlocked ? { pubHex: keyS.key.pubHex, priv: bytesToHex(keyS.priv()) } : null), secp, bytesToHex, hexToBytes });
keyS.onChange(() => { if (!keyS.unlocked) { TS.drop(); forgetUx(); } });

// a want kept while no provider takes the amount, and the notification when one can (asked for with the press that starts waiting).
// What this browser keeps for a key is read from storage at once; what goes to the boards waits for lp.json to name them.
const stored = makeWants({}), onBoards = LISTS.then((l) => makeWants({ boards: l.boards, providers: l.providers }));
const wants = {
  kept: (pub) => stored.kept(pub),
  start: async (pub, units, o) => (await onBoards).start(pub, units, o),
  stop: async (pub) => (await onBoards).stop(pub),
  waiting: async () => (await onBoards).waiting(),
  ask: async () => { try { if (typeof Notification === 'function' && Notification.permission === 'default') await Notification.requestPermission(); } catch { /* the page says it as well */ } },
};
const notify = (text) => {
  try { if (document.hidden && typeof Notification === 'function' && Notification.permission === 'granted') { const n = new Notification('Fast bridge', { body: text, tag: 'tacit-fast-want', icon: '/favicon.svg' }); n.onclick = () => { focus(); n.close(); }; } } catch { /* the page says it */ }
};

// /fast/#with=<id>: a provider's pairing link (fast/fmt.js pairId), kept for this visit
const PIN = (/^#with=([0-9a-f]{16})$/i.exec(location.hash) || [])[1]?.toLowerCase() || null;
const signIn = () => signInSheet(keyS, { why: 'Sign in to bridge or provide TAC.' });
// the header's chip, as on the section's other tabs: Sign in opens the wallet; signed in, it says so and a press signs out
{
  const chip = document.getElementById('wallet'), label = document.getElementById('wallet-label'), dot = document.getElementById('wallet-dot');
  const paint = () => { const on = !!keyS.unlocked; label.textContent = on ? 'Signed in' : 'Sign in'; dot.className = `dot${on ? ' on' : ''}`; chip.title = on ? 'Sign out' : 'Open your Tacit wallet'; };
  if (chip) { chip.addEventListener('click', () => { if (keyS.unlocked) keyS.lock(); else signIn().catch?.(() => {}); }); keyS.onChange(paint); paint(); }
  window.walletPressed?.(() => keyS.ready().then(() => { if (!keyS.unlocked) signIn().catch?.(() => {}); }));      // a press made before this was here (side-early.js)
}
// The providers online, read once for the card's two sides and the provider's panel: a reading under way is shared, and one a few seconds old is the answer. (Read twice they can
// disagree: a provider puts its offer on the board again each minute, and what it can do changes with it.)
// A provider leaves its terms for the other way out of its offer in a minute when it could not read its own Bitcoin: the ones it had a moment ago stand meanwhile.
let online = { at: 0, list: null, flight: null };
const sold = new Map();
const keepSold = (list) => { for (const p of list) { const had = sold.get(p.id); if (p.reverse) sold.set(p.id, { at: Date.now(), reverse: p.reverse }); else if (had && Date.now() - had.at < 180000) p.reverse = had.reverse; } return list; };
const listedProviders = () => {
  if (online.flight) return online.flight;
  if (online.list && Date.now() - online.at < 15000) return Promise.resolve(online.list);
  return (online.flight = LISTS.then((l) => discoverProviders(l)).then((list) => { online = { at: Date.now(), list: keepSold(list), flight: null }; return list; }, (e) => { online.flight = null; throw e; }));
};
const faces = new Map();
const face = (id) => {
  try {
    if (!faces.has(id)) faces.set(id, `data:image/svg+xml;base64,${btoa(invaderSvg(BigInt('0x' + String(id).replace(/^0x/, '')), 64))}`);
    return `<img class="inv" src="${faces.get(id)}"${/^(0x)?[0-9a-fA-F]{40}$/.test(String(id)) ? ` data-pfp="0x${String(id).replace(/^0x/, '')}"` : ''} width="18" height="18" alt="">`;
  } catch { return ''; }
};
ui = mountFast({
  face,
  // what the Bitcoin market pays now for the TAC a refusal names: its module is loaded when the card first asks
  sellEstimate: async (units) => (await import('/fast/via-estimate.js?cb=f7e76f83')).sellEstimate({ units }),
  // whether a BTC and ETH swap can be started now (swap/atomic.js PAUSED follows the same), which the way round by sats needs
  swapsOpen: async () => !!(await import('/pool-v2/swap-providers.js')).swapSetup(),
  root: document.getElementById('gate'), keyS, wants, notify, pinned: () => PIN, signIn,
  discover: listedProviders,
  open: async () => {
    const pubHex = keyS.key.pubHex, priv = keyS.priv(), [ux, { openFast }] = await Promise.all([getUx(), wire()]);
    return TS.withKey((T) => openFast({ T, withKey: (fn) => TS.withKey(fn, pubHex), ux, priv, pubHex, wallet: sendWallet, ask }), pubHex);
  },
});

mountBound({
  root: document.getElementById('ready'), keyS,
  open: async () => {
    const pubHex = keyS.key.pubHex, priv = keyS.priv(), [ux, { openBound }] = await Promise.all([getUx(), wire()]);
    return TS.withKey((T) => openBound({ T, withKey: (fn) => TS.withKey(fn, pubHex), ux, priv, pubHex }), pubHex);
  },
});

// The same card turned round: private TAC sent for TAC on Bitcoin, with a provider whose ad says it sells that way (its `reverse` terms).
const send = mountReverse({
  root: document.getElementById('send'), costs: document.getElementById('rv-costs'), keyS, signIn, face, hasOpen: hasSend, providers: listedProviders,
  open: async () => {
    const pubHex = keyS.key.pubHex, priv = keyS.priv(), [ux, { openReverse }] = await Promise.all([getUx(), wire()]);
    return TS.withKey((T) => openReverse({ T, withKey: (fn) => TS.withKey(fn, pubHex), ux, priv, pubHex, wallet: sendWallet, ask }), pubHex);
  },
});
// Which way the page is turned: the flip between a card's two fields turns it, with what is typed, and /fast/#send opens it turned. A key with a send that is not over
// is taken to it when it opens.
{
  const at = document.querySelector('.fx-page'), FIELD = { in: ['fx-amt', 'fx-pre-amt'], out: ['rv-amt'] };
  const shown = (dir) => FIELD[dir].map((id) => document.getElementById(id)).find((e) => e && !e.closest('[hidden]'));
  const turn = (out) => {
    const dir = out ? 'out' : 'in';
    if (at.dataset.dir === dir) return;
    const from = shown(at.dataset.dir);
    at.dataset.dir = dir; send.show(out);
    const to = shown(dir);
    if (from && to && from.value && !to.value) { to.value = from.value; to.dispatchEvent(new Event('input', { bubbles: true })); }
  };
  const named = () => { if (location.hash === '#send') turn(true); };
  at.addEventListener('click', (e) => {
    if (!e.target.closest('[data-flip]')) return;
    const out = at.dataset.dir !== 'out';
    turn(out);
    history.replaceState(history.state, '', `${location.pathname}${location.search}${out ? '#send' : ''}`);
    at.querySelector(out ? '#send [data-flip]' : `#${shown('in')?.id === 'fx-amt' ? 'fx-form' : 'fx-pre'} [data-flip]`)?.focus({ preventScroll: true });
  });
  // the key's session is opened as the flip is reached for, so the balance is often there when the card turns
  for (const ev of ['pointerover', 'focusin']) at.addEventListener(ev, (e) => { if (at.dataset.dir !== 'out' && e.target.closest?.('[data-flip]')) send.warm(); });
  addEventListener('hashchange', named); named();
  const unfinished = () => { if (keyS.unlocked && hasSend(keyS.key.pubHex)) turn(true); };
  keyS.onChange(unfinished); unfinished();
}

const provide = mountProvide({
  base: PROVIDER_DEFAULTS, notify, ask: () => wants.ask(), root: document.getElementById('provide'), keyS, hasOpen, settings, market: listedProviders, signIn,
  waiting: async () => { const w = await wants.waiting(); ui.waits(w); return w; },      // (read once, for this panel and for the card's own list of what waits)
  open: async () => {
    const pubHex = keyS.key.pubHex, priv = keyS.priv(), [ux, { openProvider }] = await Promise.all([getUx(), wire()]), { boards } = await LISTS;
    return TS.withKey((T) => openProvider({ T, withKey: (fn) => TS.withKey(fn, pubHex), ux, priv, pubHex, boards, wallet: sendWallet, ask }), pubHex);
  },
});
// a page closed while it provides, or while a swap it provides is open, leaves that swap untended; so does one closed while TAC is on its way to Bitcoin
window.addEventListener('beforeunload', (e) => { if (provide.busy() || send.busy()) { e.preventDefault(); e.returnValue = ''; } });
