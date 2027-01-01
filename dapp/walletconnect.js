
export const WC_PROJECT_ID = '1e8390ef1c1d8a185e035912a1409749';
const BUNDLE = '/vendor/tacit-walletconnect.min.js?cb=29a8864b';
const ICON = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#3B99FC"/>'
  + '<path transform="translate(10 18.5) scale(.147)" fill="#fff" d="M61.4 36.3c48.9-47.9 128.3-47.9 177.2 0l5.9 5.8c2.4 2.4 2.4 6.3 0 8.7l-20.1 19.7c-1.2 1.2-3.2 1.2-4.4 0l-8.1-7.9c-34.1-33.4-89.4-33.4-123.5 0l-8.7 8.5c-1.2 1.2-3.2 1.2-4.4 0L55.2 51.4c-2.4-2.4-2.4-6.3 0-8.7l6.2-6.4zm218.9 40.8l17.9 17.5c2.4 2.4 2.4 6.3 0 8.7l-80.7 79c-2.4 2.4-6.4 2.4-8.9 0l-57.3-56.1c-.6-.6-1.6-.6-2.2 0L91.8 182.3c-2.4 2.4-6.4 2.4-8.9 0L1.8 103.3c-2.4-2.4-2.4-6.3 0-8.7l17.9-17.5c2.4-2.4 6.4-2.4 8.9 0l57.3 56.1c.6.6 1.6.6 2.2 0l57.3-56.1c2.4-2.4 6.4-2.4 8.9 0l57.3 56.1c.6.6 1.6.6 2.2 0l57.3-56.1c2.4-2.4 6.4-2.4 8.9 0z"/></svg>');
const ASKS = new Set(['personal_sign', 'eth_sign', 'eth_signTypedData', 'eth_signTypedData_v4', 'eth_sendTransaction', 'wallet_switchEthereumChain', 'wallet_addEthereumChain', 'wallet_watchAsset']);
const rejected = (message) => Object.assign(new Error(message), { code: 4001 });
const hexChain = (c) => `0x${BigInt(c).toString(16)}`;
function holds(session, chainId) {
  if (typeof chainId !== 'string') return false;
  const want = `eip155:${parseInt(chainId, 16)}`;
  return Object.entries(session?.namespaces || {}).some(([k, ns]) => /^eip155(:|$)/.test(k)
    && [...(ns.chains || []), ...(ns.accounts || []).map((a) => String(a).split(':').slice(0, 2).join(':'))].includes(want));
}
import { ETH_NODES } from './eth-nodes.js';

const SITE_RPC = { 1: ETH_NODES[0], 8453: 'https://mainnet.base.org', 4663: 'https://rpc.mainnet.chain.robinhood.com' };
const LOAD_MS = 20_000;
const NOT_LOADED = 'WalletConnect did not load. Check your connection and try again.';
const within = (work, ms) => {
  let t;
  return Promise.race([work, new Promise((_, reject) => { t = setTimeout(() => reject(new Error(NOT_LOADED)), ms); })]).finally(() => clearTimeout(t));
};
const dropPairings = (p) => { (async () => p.signer?.cleanupPendingPairings?.({ deletePairings: true }))().catch(() => {}); };

const KEPT = 'tacit-wc-session';
const kept = {
  get() { try { return localStorage.getItem(KEPT); } catch { return null; } },
  set(v) { try { localStorage.setItem(KEPT, String(v)); } catch { } },
};
// Whether a wallet app is paired with this browser, as far as can be told without loading the library.
export const wcKept = () => Number(kept.get()) * 1000 > Date.now();

// A view that shows what a wallet app is asked in itself, in place of the page's sheets (sign-in.js): { pair, ask }, called as onPair and onAsk are. `ask` leaves a
// request to the page's sheet by returning null. Returns what lets go.
let attending = null;
export function wcAttend(view) {
  attending = view;
  return () => { if (attending === view) attending = null; };
}
// Whether this page offers wallet apps, and its library fetched ahead of a press: a phone opens the app only from the press itself.
let announced = null;
export const wcOffered = () => !!announced;
export const wcWarm = () => { announced?.warm(); };

export function encodePairingQr(qrcode, uri, branded) {
  const encode = (version, correction) => {
    const code = qrcode(version, correction);
    code.addData(uri);
    code.make();
    return code;
  };
  const render = (code, showLogo) => ({ qrSvg: code.createSvgTag({ cellSize: 4, margin: 0, scalable: true }), showLogo });
  if (branded) {
    // Versions 14–20 have four alignment coordinates per axis, leaving the center clear.
    try {
      let code = encode(0, 'H');
      if (code.getModuleCount() < 73) code = encode(14, 'H');
      if (code.getModuleCount() <= 97) return render(code, true);
    } catch { /* A payload can fit level M even when it exceeds level H capacity. */ }
  }
  return render(encode(0, 'M'), false);
}

export function announceWalletConnect({ projectId, chains, rpcMap, metadata, brandedQr = false, onPair, onAsk }) {
  const listeners = new Map();
  let wc = null, loading = null, pairing = null;
  const start = () => (loading ||= (async () => {
    const { EthereumProvider, qrcode } = await import(BUNDLE).catch(() => { throw new Error(NOT_LOADED); });
    const optionalChains = [...new Set([...chains, ...Object.keys(SITE_RPC).map(Number)])];
    const p = await EthereumProvider.init({ projectId, optionalChains, rpcMap: { ...SITE_RPC, ...rpcMap }, metadata, showQrModal: false, telemetryEnabled: false });
    for (const [ev, fns] of listeners) for (const fn of fns) p.on(ev, fn);
    p.on('disconnect', () => { kept.set(0); for (const fn of listeners.get('accountsChanged') || []) fn([]); });
    kept.set(p.session?.expiry || 0);
    wc = { p, qrcode };
    return wc;
  })().catch((e) => { loading = null; throw e; }));
  const load = () => (wc ? Promise.resolve(wc) : within(start(), LOAD_MS));

  async function pair({ p, qrcode }) {
    let cancel, fail, done = null;
    const cancelled = new Promise((_, reject) => {
      fail = reject;
      cancel = ({ returnToPicker = false } = {}) => { dropPairings(p); reject(Object.assign(rejected('Connection cancelled'), { cancelled: true, returnToPicker })); };
    });
    cancelled.catch(() => {});
    const shown = (uri) => {
      const view = attending, show = view?.pair || onPair;
      try { done = show?.({ uri, ...encodePairingQr(qrcode, uri, brandedQr || !!view), cancel }) || null; }
      catch (error) { dropPairings(p); fail(error); }
    };
    p.on('display_uri', shown);
    const connecting = p.connect();
    connecting.catch(() => {});
    try { await Promise.race([connecting, cancelled]); }
    catch (e) {
      if (e?.cancelled) throw e;
      const m = e?.message || '';
      if (e?.code === 4001 || /reject|denied|cancel/i.test(m)) throw rejected(m || 'Connection refused');
      if (/expire|time(d)? ?out/i.test(m)) throw Object.assign(new Error('The code ran out before a wallet app approved it. Connect again for a new one.'), { expired: true });
      throw e;
    }
    finally { p.removeListener('display_uri', shown); done?.(); }
    kept.set(p.session?.expiry || 0);
  }

  function peer(p) {
    const m = p.session?.peer?.metadata, r = m?.redirect;
    const native = /^[a-z][a-z0-9+.-]*:/i.test(r?.native || '') && !/^(https?|javascript|data|file|blob|about|vbscript):/i.test(r.native) ? r.native : null;
    return { name: String(m?.name || '').slice(0, 40), link: native || (/^https:\/\//i.test(r?.universal || '') ? r.universal : null) };
  }

  const provider = {
    isWalletConnect: true,
    async request(args) {
      const method = args?.method;
      const unpaired = () => Object.assign(new Error('Connect a wallet through WalletConnect first.'), { code: 4100 });
      if (!wc && kept.get() === '0' && method !== 'eth_requestAccounts') { if (method === 'eth_accounts') return []; throw unpaired(); }
      const w = await load();
      if (!w.p.session) {
        if (method === 'eth_accounts') return [];
        if (method !== 'eth_requestAccounts') throw unpaired();
        await (pairing ||= pair(w).finally(() => { pairing = null; }));
      }
      if (method === 'eth_requestAccounts') return w.p.accounts;
      if (method === 'eth_chainId') return hexChain(await w.p.request(args));
      if (!ASKS.has(method) || (method === 'wallet_switchEthereumChain' && holds(w.p.session, args.params?.[0]?.chainId))) return w.p.request(args);
      const p = peer(w.p), ask = { method, name: p.name || 'your wallet app', link: p.link }, done = attending?.ask(ask) || onAsk?.(ask) || null;
      try { return await w.p.request(args); } finally { done?.(); }
    },
    on(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); wc?.p.on(ev, fn); return provider; },
    removeListener(ev, fn) { listeners.get(ev)?.delete(fn); wc?.p.removeListener(ev, fn); return provider; },
    peerName: () => (wc?.p.session ? peer(wc.p).name : ''),
    endSession: () => disconnect(),
  };
  async function disconnect() {
    if (!wc?.p.session) return;
    try { await wc.p.disconnect(); } catch { }
    kept.set(0);
    for (const fn of listeners.get('accountsChanged') || []) fn([]);
  }

  const detail = Object.freeze({ info: Object.freeze({ uuid: crypto.randomUUID(), name: 'WalletConnect', icon: ICON, rdns: 'com.walletconnect' }), provider });
  const others = new Set();
  window.addEventListener('eip6963:announceProvider', (e) => { const u = e.detail?.info?.uuid; if (u && u !== detail.info.uuid) others.add(u); });
  const announce = () => { if (others.size || !window.ethereum) window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail })); };
  window.addEventListener('eip6963:requestProvider', announce);
  announce();
  return (announced = { provider, disconnect, warm: () => { load().catch(() => {}); } });
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const phone = () => matchMedia('(pointer: coarse)').matches;
export const WALLETCONNECT_APPS = [
  { name: 'MetaMask', rdns: 'io.metamask', logo: 'metamask', scheme: 'metamask' },
  { name: 'Rainbow', rdns: 'me.rainbow', logo: 'rainbow', scheme: 'rainbow' },
  { name: 'Trust Wallet', rdns: 'com.trustwallet.app', logo: 'trust', scheme: 'trust' },
];
const appLink = (scheme, uri) => `${scheme}://wc?uri=${encodeURIComponent(uri)}`;
export const appLinks = (uri) => WALLETCONNECT_APPS.map(({ name, scheme }) => ({ name, href: appLink(scheme, uri) }));

const PAIR_CSS = `
.wc-pair { display: grid; gap: 12px; width: min(296px, 100%); margin-inline: auto; }
.wc-pair .wc-qr { position: relative; box-sizing: border-box; width: 100%; margin: 0; padding: 20px; background: #fff; border: 1px solid var(--hair, #0003); border-radius: 16px; }
.wc-pair .wc-qr svg { display: block; width: 100%; height: auto; shape-rendering: crispEdges; }
.wc-qr-logo { position: absolute; inset: 50% auto auto 50%; transform: translate(-50%, -50%); box-sizing: border-box; width: 13%; aspect-ratio: 1; padding: 4px; border-radius: 9px; background: #fff; }
.wc-pair .note { margin: 0; text-align: center; font-size: 13px; color: var(--mute, inherit); }
.wc-pair .wc-copy { display: inline-flex; align-items: center; justify-self: center; gap: 6px; min-height: 44px; padding: 0 8px; font: inherit; font-size: 13px; color: var(--mute, inherit); background: none; border: 0; text-decoration: none; cursor: pointer; }
.wc-copy-mark, .wc-copy-check { transform-origin: center; transition: opacity 140ms, transform 140ms; }
.wc-copy-check, .wc-copy[data-copy-success] .wc-copy-mark { opacity: 0; transform: scale(.72); }
.wc-copy[data-copy-success] .wc-copy-check { opacity: 1; transform: scale(1); }
.wc-pair > .wc-open { display: flex; align-items: center; justify-content: center; box-sizing: border-box; min-height: 50px; margin: 0; padding: 8px 16px; font: inherit; font-weight: 500; color: var(--card, Canvas); background: var(--ink, CanvasText); border: 1px solid var(--ink, CanvasText); border-radius: 14px; text-decoration: none; }
.wc-pair > details { display: grid; }
.wc-pair > details > summary { display: grid; place-items: center; min-height: 44px; font-size: 13px; color: var(--mute, inherit); text-decoration: underline; text-underline-offset: 3px; list-style: none; cursor: pointer; }
.wc-pair > details > summary::-webkit-details-marker { display: none; }
.wc-pair > details > :is(.note, .wc-copy) { margin-top: 10px; }
`;
function wearPair() {
  if (!document.getElementById('wc-css')) document.head.append(Object.assign(document.createElement('style'), { id: 'wc-css', textContent: PAIR_CSS }));
}

// `qrFirst`: the code alone on a desk; on a phone, the app that was pressed (`walletApp`) and the code behind a line. Otherwise the code follows links to the wallet apps.
export function wcSheets(open, { qrFirst = false } = {}) {
  const lede = (t) => `<p class="lede-s" style="margin:0 0 12px">${t}</p>`;
  return {
    onPair({ uri, qrSvg, showLogo, cancel, openOnPhone = false, canGoBack = false, walletApp }) {
      let over = false;
      if (qrFirst) wearPair();
      const back = qrFirst && canGoBack ? () => { over = true; cancel({ returnToPicker: true }); } : undefined;
      const on = phone();
      const app = WALLETCONNECT_APPS.find(({ name }) => name === walletApp);
      const title = qrFirst && app ? `Connect ${app.name}` : qrFirst && !on ? 'Scan with your phone' : 'Connect a wallet app';
      const o = open(title, () => { if (!over) cancel(); }, { back });
      const appHref = app && !(app.scheme === 'rainbow' && /Android/i.test(navigator.userAgent)) ? appLink(app.scheme, uri) : uri;
      const apps = on && !qrFirst ? `<div style="display:grid;gap:8px;margin:0 0 14px">${appLinks(uri).map((a) => `<a class="btn" style="margin:0" href="${esc(a.href)}">Open ${esc(a.name)}</a>`).join('')}<a class="btn ghost" style="margin:0" href="${esc(uri)}">Other wallet app</a></div>` : '';
      const logoName = app?.logo || 'walletconnect';
      const logo = qrFirst && showLogo ? `<img class="wc-qr-logo" src="/brand/wallets/${logoName}.svg" alt="">` : '';
      const qr = `<div class="wc-qr" role="img" aria-label="QR code of the WalletConnect link">${qrSvg}${logo}</div>`;
      const copyIcon = qrFirst ? '<svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor"><g class="wc-copy-mark"><rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5"/><path d="M3.5 10H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v.5"/></g><path class="wc-copy-check" d="m3.5 8 3 3 6-6" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' : '';
      const copyLink = `<button class="${qrFirst ? 'link wc-copy' : 'btn ghost'}" type="button" style="margin-top:0" data-copy><span>Copy link</span>${copyIcon}</button><span role="status" aria-live="polite" data-copied style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap"></span>`;
      o.body.innerHTML = qrFirst
        ? `<div class="wc-pair">${on ? `<a class="btn wc-open" href="${esc(appHref)}">Open ${app ? esc(app.name) : 'your wallet app'}</a><p class="note">Approve the connection there, then come back here.</p>
          <details><summary>Use a wallet on another device</summary>${qr}${copyLink}</details>` : `${qr}<p class="note">Scan this code with ${app ? esc(app.name) : 'the wallet app'} on your phone.</p>${copyLink}`}</div>`
        : `${lede(on ? 'Open your wallet app to connect, or scan the code from another device.' : 'Scan the code with a wallet app on your phone: MetaMask, Rainbow, Trust, Zerion or any WalletConnect wallet.')}${on ? apps + qr : qr}${copyLink}<p class="note">This waits until the wallet app approves. Connecting costs nothing, and the code works for a few minutes.</p>`;
      const copy = o.body.querySelector('[data-copy]'), said = o.body.querySelector('[data-copied]');
      const copyLabel = copy.querySelector('span');
      const tell = (label, words) => { copyLabel.textContent = label; said.textContent = words; };
      let copyFeedback;
      copy.onclick = async () => {
        said.textContent = '';
        try {
          await navigator.clipboard.writeText(uri);
          tell(qrFirst ? 'Copy link' : 'Copied', 'Link copied');
          if (qrFirst) {
            clearTimeout(copyFeedback);
            copy.setAttribute('data-copy-success', '');
            copyFeedback = setTimeout(() => copy.removeAttribute('data-copy-success'), 1500);
          }
        } catch {
          clearTimeout(copyFeedback);
          copy.removeAttribute('data-copy-success');
          tell('Could not copy', 'Could not copy the link');
        }
      };
      if (on && openOnPhone && navigator.userActivation?.isActive !== false && /^wc:[0-9a-f]{64}@2\?/i.test(uri)) {
        try { location.href = appHref; } catch { /* The link and QR remain available. */ }
      }
      return () => { over = true; o.close(); };
    },
    onAsk({ name, link }) {
      const o = open('Approve in your wallet');
      const on = phone();
      o.body.innerHTML = `${lede(on ? `Open ${esc(name)} to approve the request, then come back here.` : `Approve the request in ${esc(name)} on your phone.`)}${on && link ? `<a class="btn" style="margin-top:0" href="${esc(link)}"${/^https:/i.test(link) ? ' target="_blank" rel="noopener"' : ''}>Open ${esc(name)}</a>` : ''}<p class="note">This closes once the wallet answers.</p>`;
      return () => o.close();
    },
  };
}

export function dialogHost({ dialog, title, body, backButton }) {
  let use = 0;
  return (text, onClose, { back } = {}) => {
    const mine = ++use;
    title.textContent = text; body.replaceChildren();
    if (backButton) {
      backButton.hidden = !back;
      backButton.onclick = back ? () => { back(); dialog.close(); } : null;
    }
    dialog.addEventListener('close', () => { if (use === mine) onClose?.(); }, { once: true });
    if (!dialog.open) dialog.showModal();
    return { body, close: () => { if (use === mine && dialog.open) dialog.close(); } };
  };
}

const OVERLAY_CSS = `.wcx { width: min(460px, calc(100vw - 32px)); max-height: 90vh; padding: 22px 22px 26px; overflow: auto; color: CanvasText; background: Canvas; border: 1px solid currentColor; font: 14px/1.5 system-ui, sans-serif; }
.wcx::backdrop { background: rgba(0,0,0,.45); }
.wcx .wcx-head { display: flex; align-items: center; gap: 12px; margin: 0 0 14px; }
.wcx h2 { margin: 0; font-size: 22px; font-weight: 500; }
.wcx h2:focus { outline: none; }
.wcx .wcx-x { margin-left: auto; width: 40px; height: 40px; font-size: 22px; line-height: 1; color: inherit; background: none; border: 1px solid transparent; cursor: pointer; }
.wcx .lede-s, .wcx .note { margin: 0 0 12px; font-size: 13px; opacity: .75; }
.wcx .wc-qr { width: min(264px, 100%); margin: 6px auto 16px; padding: 14px; background: #fff; border: 1px solid #0003; }
.wcx .wc-qr svg { display: block; width: 100%; height: auto; }
.wcx .btn { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 48px; padding: 8px 14px; box-sizing: border-box; font: inherit; color: Canvas; background: CanvasText; border: 1px solid CanvasText; text-decoration: none; cursor: pointer; }
.wcx .btn.ghost { color: CanvasText; background: transparent; }
@media (max-width: 560px) { .wcx { width: 100vw; max-width: 100vw; margin: auto 0 0; max-height: 92vh; border-width: 1px 0 0; } }`;
export function overlayHost() {
  let open = null;
  return (text, onClose) => {
    if (!open) {
      const dialog = document.createElement('dialog');
      dialog.className = 'wcx';
      dialog.setAttribute('aria-labelledby', 'wcx-h');
      if (!document.getElementById('wcx-style')) document.head.append(Object.assign(document.createElement('style'), { id: 'wcx-style', textContent: OVERLAY_CSS }));
      dialog.innerHTML = `<div class="wcx-head"><h2 id="wcx-h" tabindex="-1"></h2><button class="wcx-x" type="button" aria-label="Close">×</button></div><div class="wcx-body"></div>`;
      const title = dialog.querySelector('h2'), body = dialog.querySelector('.wcx-body');
      dialog.querySelector('.wcx-x').onclick = () => dialog.close();
      dialog.addEventListener('mousedown', (e) => { if (e.target === dialog) dialog.close(); });
      document.body.append(dialog);
      open = dialogHost({ dialog, title, body });
    }
    return open(text, onClose);
  };
}
