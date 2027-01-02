// The sign-in: every way into a Tacit wallet, drawn the same wherever one is opened. The front page's wallet sheet holds it, and trade/sign-in.js puts it in a
// sheet on the other pages. key-ways.js opens the key; this file is what a person sees: the wallets this browser has, the wait for one, and what to do when it
// did not work. One view is in the page at a time.
//
//   mountSignIn(root, options) -> { start, update, cancel, stop, busy }
//
//   open(way, known, options)   opens the key (key-ways.js's ways) and keeps it; resolves to its public record
//   evm                         the page's evm-wallet.js
//   known, other                the wallets this browser opened before (tacit-wallet-known.js)
//   here                        the Ethereum account this page has connected: { uuid, address }, or { wc: true, address } through WalletConnect
//   why, first                  a line on what the key is for; 'btc' puts Bitcoin wallets first
//   frame                       the sheet around it: show({ title, back, help }) sets its header
//   onOpen()                    the key is open
//   hold()                      while the page is in the middle of something a new sign-in would disturb: what to say about it, else nothing
//   secret()                    the open key in hex, for the copy a passkey kept on one device asks for; null once it is locked
//   connect: true               connects an Ethereum account and opens nothing, so only Ethereum wallets show
//   instead                     with `connect`, the page's way on without a wallet: { name, sub, go() }
//
// start() goes straight to the wallet where there is one clear choice. It is called from the press that opened the sheet.
import { WALLETCONNECT_APPS, wcAttend, wcKept, wcSheets, wcWarm } from '/walletconnect.js?cb=dc58f42a';
import { walletAvatarSrc } from '/wallet-avatar.js?cb=434041ab';
import { stepStatus, cancellable, STILL_MS, LOST_MS } from '/sign-wait.js?cb=1a24f63c';
import { btcWallets } from '/btc-login.js?cb=42f90f98';
import { savedKey, savedKeys } from '/saved-key.js?cb=7e76c30c';
import { isPasskeyAvailable } from '/prf-wallet.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Markup with every value in it escaped, unless the value is markup itself: wallets name themselves, and draw their own icons.
class Html { constructor(s) { this.s = s; } toString() { return this.s; } }
const out = (v) => (v instanceof Html ? v.s : Array.isArray(v) ? v.map(out).join('') : v == null || v === false ? '' : esc(v));
const html = (t, ...v) => new Html(t.reduce((a, s, i) => a + s + (i < v.length ? out(v[i]) : ''), ''));
const svg = (s) => new Html(s);

const lc = (s) => String(s || '').toLowerCase();
const short = (a, n = 4) => (a && a.length > 2 * n + 4 ? `${a.slice(0, n + 2)}…${a.slice(-n)}` : a || '');
const phone = () => matchMedia('(pointer: coarse)').matches;
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE = 'cubic-bezier(.2, .8, .2, 1)';

const line = (d) => svg(`<svg class="si-g" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`);
const GLYPH = {
  wallet: line('<path d="M3 7h15a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h11"/><path d="M16 14h.01"/>'),
  key: line('<circle cx="8" cy="12" r="4"/><path d="M12 12h9m-3 0v4m3-4v3"/>'),
  eth: svg('<svg class="si-c" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="16" fill="#627EEA"/><g fill="#FFF"><path fill-opacity=".602" d="M16.498 4v8.87l7.497 3.35z"/><path d="M16.498 4L9 16.22l7.498-3.35z"/><path fill-opacity=".602" d="M16.498 21.968v6.027L24 17.616z"/><path d="M16.498 27.995v-6.028L9 17.616z"/><path fill-opacity=".2" d="M16.498 20.573l7.497-4.353-7.497-3.348z"/><path fill-opacity=".602" d="M9 16.22l7.498 4.353v-7.701z"/></g></svg>'),
  btc: svg('<svg class="si-c" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="16" fill="#F7931A"/><path fill="#FFF" d="M23.189 14.02c.314-2.096-1.283-3.223-3.465-3.975l.708-2.84-1.728-.43-.69 2.765c-.454-.114-.92-.22-1.385-.326l.695-2.783L15.596 6l-.708 2.839c-.376-.086-.746-.17-1.104-.26l.002-.009-2.384-.595-.46 1.846s1.283.294 1.256.312c.7.175.826.638.805 1.006l-.806 3.235c.048.012.11.03.18.057l-.183-.045-1.13 4.532c-.086.212-.303.531-.793.41.018.025-1.256-.313-1.256-.313l-.858 1.978 2.25.561c.418.105.828.215 1.231.318l-.715 2.872 1.727.43.708-2.84c.472.127.93.245 1.378.357l-.706 2.828 1.728.43.715-2.866c2.948.558 5.164.333 6.097-2.333.752-2.146-.037-3.385-1.588-4.192 1.13-.26 1.98-1.003 2.207-2.538zm-3.95 5.538c-.533 2.147-4.148.986-5.32.695l.95-3.805c1.172.293 4.929.872 4.37 3.11zm.535-5.569c-.487 1.953-3.495.96-4.47.717l.86-3.45c.975.243 4.118.696 3.61 2.733z"/></svg>'),
  pass: svg('<svg class="si-c" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="16" fill="#0a0a0a"/><circle cx="12" cy="16" r="4.3" fill="none" stroke="#f4efe6" stroke-width="2.3"/><path d="M16.3 16H25.5M22.4 16v3.4M25.5 16v2.6" fill="none" stroke="#f7931a" stroke-width="2.3" stroke-linecap="round"/></svg>'),
};
const logo = (name) => html`<img src="/brand/wallets/${name}.svg" alt="" width="24" height="24">`;

// ── the wallets ──
const BRANDS = [...WALLETCONNECT_APPS.map((a) => ({ ...a, pairs: true })), { name: 'Rabby', rdns: 'io.rabby', logo: 'rabby', get: 'https://rabby.io/' }];
const BTC_BRANDS = [
  { id: 'unisat', name: 'UniSat', logo: 'unisat', get: 'https://unisat.io/' },
  { id: 'XverseProviders.BitcoinProvider', name: 'Xverse', logo: 'xverse', get: 'https://www.xverse.app/' },
  { id: 'LeatherProvider', name: 'Leather', logo: 'leather', get: 'https://leather.io/' },
];
const isBrand = (w, b) => w.rdns === b.rdns || w.name === b.name || (b.name === 'Rabby' && w.name === 'Rabby Wallet');
const own = (icon) => (/^data:image\//.test(icon || '') ? html`<img src="${icon}" alt="" width="24" height="24">` : null);
export const walletMark = (w) => (w.logo ? logo(w.logo) : own(w.icon) || GLYPH.wallet);
const lettered = (w) => ({ ...w, logo: w.logo || BRANDS.find((b) => isBrand(w, b))?.logo });

// Passkeys and a wallet's refusal come in many words: what a person did is said as that, and the rest in the wallet's own where they are short.
export function signInError(e) {
  if (e?.said) return e.message;
  const m = String(e?.shortMessage || e?.message || e || '').replace(/\s+/g, ' ').trim();
  if (e?.code === -32002 || /already (pending|processing)|request of type .{0,200} pending/i.test(m)) return 'Your wallet already has a request open. Answer it there, then try again.';
  if (/has no PRF|PRF (not supported|result not returned)/i.test(m)) return 'This passkey can’t open a wallet here. Save it with iCloud Keychain, Google Password Manager or a security key, or use a wallet instead.';
  if (/dynamically imported module|importing a module script|failed to fetch|load failed|networkerror/i.test(m)) return 'That did not load. Check your connection and try again.';
  return m && m.length <= 260 ? m[0].toUpperCase() + m.slice(1) : 'Your wallet did not answer as expected. Try again.';
}
const turnedDown = (e) => !!(e?.unlockCancelled || e?.userStopped || e?.cancelled || e?.code === 4001 || e?.name === 'NotAllowedError' || (!e?.said && /\b(cancell?ed|user (rejected|denied)|no passkey selected)\b/i.test(e?.message || '')));

// ── how it looks ──
const CSS = `
.si { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; font: 400 14px/1.45 var(--sans, system-ui, sans-serif); color: var(--ink); text-align: start; }
.si [hidden] { display: none !important; }
.si :is(button, a):focus-visible { outline: 2px solid var(--orange, currentColor); outline-offset: 2px; }
.si-why { margin: 0 0 6px; font-size: 13px; color: var(--mute); text-align: center; text-wrap: balance; }
.si-row { display: grid; grid-template-columns: 26px minmax(0, 1fr) auto; align-items: center; gap: 12px; box-sizing: border-box; width: 100%; min-height: 52px; margin: 0; padding: 8px 14px; font: 500 14px/1.3 var(--sans, system-ui, sans-serif); letter-spacing: normal; text-transform: none; text-align: start; text-decoration: none; color: var(--ink); background: transparent; border: 1px solid var(--hair-2); border-radius: 14px; box-shadow: none; cursor: pointer; transition: border-color .15s, background-color .15s, transform .15s; }
.si-row:active { transform: scale(.985); }
.si-row.main { color: var(--card); background: var(--ink); border-color: var(--ink); }
@media (hover: hover) { .si-row:hover { border-color: var(--ink); } .si-row.main:hover { box-shadow: 0 0 0 3px color-mix(in srgb, var(--ink) 20%, transparent); } }
.si-row :is(img, .si-g) { display: block; width: 24px; height: 24px; object-fit: contain; border-radius: 6px; }
.si-c { display: block; width: 18px; height: 18px; border-radius: 50%; }
.si-ic { position: relative; display: grid; place-items: center; width: 26px; height: 26px; }
.si-ic > .si-c { width: 24px; height: 24px; }
.si-ic .si-face { width: 26px; height: 26px; border-radius: 50%; }
.si-ic .si-by { position: absolute; right: -5px; bottom: -4px; display: grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; background: var(--card); }
.si-ic .si-by :is(img, .si-c, .si-g) { width: 13px; height: 13px; border-radius: 50%; }
.si-tx { display: grid; gap: 1px; min-width: 0; overflow-wrap: anywhere; }
.si-tx small { font-weight: 400; font-size: 12.5px; opacity: .72; }
.si-go { font-size: 18px; line-height: 1; opacity: .6; }
.si-get { padding: 3px 9px; font-size: 12px; color: var(--mute); border: 1px solid var(--hair-2); border-radius: 999px; }
.si-lbl { margin: 8px 2px 0; font-size: 12px; color: var(--mute); }
.si-links { display: flex; flex-wrap: wrap; justify-content: center; gap: 0 18px; margin-top: 2px; }
.si-link { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; margin: 0; padding: 0 4px; font: 400 13px/1.3 var(--sans, system-ui, sans-serif); color: var(--mute); background: none; border: 0; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.si-link b { margin-inline-start: 4px; font-weight: 600; color: var(--ink); }
@media (hover: hover) { .si-link:hover { color: var(--ink); } }
.si-note { margin: 0; font-size: 13px; color: var(--mute); }
.si-bad { margin: 0; font-size: 13px; color: var(--err, #b4452c); }
.si-bad:empty { display: none; }
.si-in { display: grid; gap: 10px; }
.si-in input { box-sizing: border-box; width: 100%; min-height: 50px; margin: 0; padding: 0 14px; font: 400 16px/1.4 var(--sans, system-ui, sans-serif); color: var(--ink); background: var(--field); border: 1px solid var(--hair-2); border-radius: 14px; outline: none; }
.si-in input:focus { border-color: var(--ink); }
.si-in input[aria-invalid="true"] { border-color: var(--err, #b4452c); }
.si-btn { display: flex; align-items: center; justify-content: center; gap: 10px; box-sizing: border-box; width: 100%; min-height: 50px; margin: 0; padding: 8px 16px; font: 500 14px/1.3 var(--sans, system-ui, sans-serif); letter-spacing: normal; text-transform: none; text-decoration: none; color: var(--card); background: var(--ink); border: 1px solid var(--ink); border-radius: 14px; cursor: pointer; }
.si-btn.ghost { color: var(--ink); background: transparent; border-color: var(--hair-2); }
.si-btn:disabled { color: color-mix(in srgb, var(--ink) 60%, var(--card)); background: color-mix(in srgb, var(--ink) 6%, transparent); border-color: var(--hair-2); cursor: default; }
.si-btn[aria-busy="true"]::after { content: ''; width: 12px; height: 12px; border: 1.5px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: si-spin .8s linear infinite; }
@keyframes si-spin { to { transform: rotate(360deg); } }
.si-help { display: grid; gap: 14px; margin: 0 2px 6px; }
.si-help dt { font-weight: 600; }
.si-help dd { margin: 3px 0 0; font-size: 13px; color: var(--mute); }
.si-wait { display: grid; justify-items: center; align-content: center; gap: 12px; min-height: 268px; padding: 4px 8px; text-align: center; }
.si-mark { position: relative; display: grid; place-items: center; width: 96px; height: 96px; }
.si-mark > img { display: block; width: 80px; height: 80px; }
.si-mark > .si-track { position: absolute; inset: 0; width: 100%; height: 100%; }
.si-track rect { fill: none; stroke: var(--mute); stroke-width: 2; stroke-linecap: round; stroke-dasharray: 18 82; animation: si-trace 1.1s linear infinite; }
@keyframes si-trace { to { stroke-dashoffset: -100; } }
.si-wait.off .si-track { display: none; }
.si-with { position: absolute; right: -2px; bottom: -2px; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: var(--card); }
.si-with :is(img, .si-c, .si-g) { display: block; width: 24px; height: 24px; object-fit: contain; border-radius: 6px; }
.si-say { display: grid; gap: 4px; max-width: 32ch; min-height: 62px; align-content: start; overflow-wrap: anywhere; }
.si-say strong { font-size: 17px; font-weight: 600; line-height: 1.25; }
.si-say span { font-size: 13px; color: var(--mute); text-wrap: pretty; }
.si-steps { display: flex; gap: 6px; margin: 0; padding: 0; list-style: none; }
.si-steps li { width: 28px; height: 4px; border-radius: 4px; background: var(--hair-2); }
.si-steps li.on { background: var(--orange, currentColor); }
.si-do { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4px 16px; min-height: 48px; }
.si-do .si-btn { width: auto; min-height: 44px; padding-inline: 20px; }
.si-key { display: block; padding: 12px 14px; font: 500 12.5px/1.5 var(--mono, ui-monospace, monospace); word-break: break-all; user-select: all; background: var(--field); border: 1px solid var(--hair-2); border-radius: 12px; }
.si-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (prefers-reduced-motion: reduce) { .si-track rect { animation: none; stroke-dasharray: none; } .si-row { transition: none; } .si-btn[aria-busy="true"]::after { animation-duration: 2s; } }
`;
function wear() {
  if (!document.getElementById('si-css')) document.head.append(Object.assign(document.createElement('style'), { id: 'si-css', textContent: CSS }));
}

const row = ({ way, attrs = '', mark, name, sub = '', end = null, main = false, label = '' }) => html`<button class="si-row${main ? ' main' : ''}" type="button" data-in="${way}"${attrs ? svg(` ${attrs}`) : ''}${label ? html` aria-label="${label}"` : ''}>
  <span class="si-ic">${mark}</span><span class="si-tx">${name}${sub ? html`<small>${sub}</small>` : ''}</span>${end || svg('<span class="si-go" aria-hidden="true">›</span>')}</button>`;
const to = (id) => `data-provider="${esc(id ?? '')}"`;
const CHAIN = { eth: 'Ethereum', btc: 'Bitcoin' };

// Which of several wallets signs: a list in a sheet of its own (`open` makes the sheet). Resolves to its id, or null when closed.
export function pickWallet(list, open) {
  wear();
  return new Promise((resolve) => {
    let chosen = null;
    const o = open({ title: 'Choose a wallet', onClose: () => resolve(chosen) });
    o.body.innerHTML = html`<div class="si">${list.map((w) => row({ way: 'pick', attrs: to(w.uuid ?? w.id), mark: walletMark(lettered(w)), name: w.name || 'Browser wallet' }))}</div>`.s;
    for (const b of o.body.querySelectorAll('[data-in]')) b.onclick = () => { chosen = b.dataset.provider; o.close(); };
  });
}

export function mountSignIn(root, { open, evm, frame = null, onOpen = () => {}, hold = () => '', secret = null, why = '', first = 'eth', connect = false, instead = null, ...who }) {
  wear();
  let { known = null, other = null, here = null } = who;
  let view = 'list', run = null, gone = false, drawn = '', late = 0, wipe = () => {};
  const canPasskey = !connect && isPasskeyAvailable();
  const $ = (s) => root.querySelector(s);

  // ── what this browser has ──
  const isHere = (k) => !!(here && k?.mode === 'eth' && lc(k.address) === lc(here.address));
  function found() {
    const all = evm.listProviders(), eth = all.filter((w) => !w.walletConnect).map((w) => lettered({ chain: 'eth', id: w.uuid, name: w.name || 'Browser wallet', icon: w.icon, rdns: w.rdns }));
    if (!eth.length && evm.hasBrowserWallet()) eth.push({ chain: 'eth', id: 'injected', name: 'Browser wallet' });
    const btc = connect ? [] : btcWallets().map((w) => ({ ...w, chain: 'btc' }));
    return { eth, btc, both: first === 'btc' ? [...btc, ...eth] : [...eth, ...btc], pairs: all.some((w) => w.walletConnect) };
  }
  const nameOf = (w) => (w.name === 'Browser wallet' ? 'your wallet' : w.name);
  const hereWallet = (f = found()) => (here.wc ? { chain: 'eth', name: 'WalletConnect', logo: 'walletconnect' } : f.eth.find((w) => w.id === here.uuid) || { chain: 'eth', name: 'Browser wallet' });
  const throughHere = () => (here.wc ? { wc: true } : { uuid: here.uuid });
  const ready = (k) => (k.mode === 'eth' ? evm.hasBrowserWallet() || wcKept() : k.mode === 'btc' ? btcWallets().length > 0 : k.mode === 'passkey' ? canPasskey : !!savedKey(k.mode === 'ext' ? k.address : null));
  // the keys saved in this browser that no wallet remembered here opens already
  const saved = () => (connect ? [] : savedKeys().map((s) => ({ mode: s.address ? 'ext' : 'local', ...s })).filter((s) => ![known, other].some((k) => k?.mode === s.mode && lc(k.address || '') === (s.address || ''))));

  // ── the views ──
  function draw(name, { title, body, back = null, help = true, focus = null, way = 0 }) {
    wipe(); wipe = () => {};
    const box = root.closest('dialog[open]'), was = box && name !== view ? box.offsetHeight : 0, held = root.contains(document.activeElement);
    view = name;
    frame?.show({ title, back, help: help && !back ? helpView : null });
    root.innerHTML = body.s;
    if (!still() && root.animate) {
      if (way) root.firstElementChild.animate([{ opacity: .4, transform: `translateX(${way * 10}px)` }, { opacity: 1, transform: 'none' }], { duration: 150, easing: EASE });
      if (was && Math.abs(box.offsetHeight - was) > 1) box.animate([{ height: `${was}px`, overflow: 'clip' }, { height: `${box.offsetHeight}px`, overflow: 'clip' }], { duration: 180, easing: EASE });
    }
    for (const b of root.querySelectorAll('[data-in]')) b.onclick = (e) => press(b, e);
    for (const b of root.querySelectorAll('[data-go]')) b.onclick = () => GO[b.dataset.go](1);
    if (focus) $(focus)?.focus({ preventScroll: true }); else if (way || held) frame?.focus?.();
  }
  const recover = connect ? '' : html`<a class="si-link wallet-recovery" href="/recover/" target="_blank" rel="noopener noreferrer" aria-label="Can’t find your wallet? Open recovery in a new tab">Can’t find your wallet?</a>`;
  // one Tacit wallet, by its address and by what opens it
  function ownRow(way, k, more = {}) {
    const [by, what, glyph] = { eth: ['Ethereum', short(k.address), GLYPH.eth], btc: ['Bitcoin', short(k.address, 6), GLYPH.btc], ext: ['Key funded by', short(k.address, 6), GLYPH.btc], passkey: ['Passkey', k.label || 'Tacit', GLYPH.pass], local: ['Key saved in this browser', '', GLYPH.pass] }[k.mode] || ['Tacit key', '', GLYPH.pass];
    const a = seenAddress(k), name = a ? `${a.slice(0, 12)}…${a.slice(-6)}` : 'Tacit wallet';
    return row({ way, name, sub: [by, what, isHere(k) ? '· connected' : ''].filter(Boolean).join(' '), label: `${name}, opens with ${by} ${what}`, ...more,
      mark: html`<img class="si-face" src="${walletAvatarSrc(/^0x/.test(k.address || '') ? k.address : `0x${String(k.pubHex || '').replace(/^0x/, '') || '0'}`)}" alt=""><span class="si-by">${glyph}</span>` });
  }
  // the wallets opened in this browser before
  function home(way = 0) {
    if (!known && !other) return list(way);
    const mine = [['known', known], ['other', other]].filter(([, k]) => k);
    if (isHere(other) && !isHere(known)) mine.reverse();
    draw('home', { way, title: mine.length > 1 ? 'Choose a wallet' : 'Open your wallet', body: html`<div class="si" id="ws-in"><div class="si" id="ws-remembered">
      ${why ? html`<p class="si-why">${why}</p>` : ''}
      ${mine.map(([slot, k], i) => ownRow(slot, k, { main: !i }))}
      ${here && !isHere(known) && !isHere(other) ? row({ way: 'eth', attrs: 'data-here', mark: GLYPH.eth, name: `Use ${short(here.address)}`, sub: 'Connected on this page. Opens its own Tacit wallet.' }) : ''}
      <div class="si-links"><button class="si-link" id="ws-other" type="button" data-go="list">Other ways to sign in</button></div>${recover}</div></div>` });
  }

  // a first visit: the wallets that are here, one press each, and a passkey for who has none
  function list(way = 0) {
    if (connect) return wallets(way);
    const f = found(), top = here ? [{ ...hereWallet(f), here: true }, ...f.both.filter((w) => w.id !== here.uuid)] : f.both;
    const shown = top.slice(0, 3), pass = canPasskey && row({ way: 'new', mark: GLYPH.key, name: 'Create with a passkey', sub: 'No app to install, nothing to write down', main: !shown.length });
    draw('list', { way, title: known || other ? 'Other ways to sign in' : 'Sign in', back: known || other ? () => home(-1) : null, body: html`<div class="si" id="ws-in"><div class="si" id="ws-entry">
      ${why && !(known || other) ? html`<p class="si-why">${why}</p>` : ''}
      ${shown.length ? '' : pass}
      ${shown.map((w, i) => row({ way: w.chain, attrs: w.here ? 'data-here' : to(w.id), mark: walletMark(w), name: `Continue with ${nameOf(w)}`, main: !i,
        sub: w.here ? `${short(here.address)}, connected here` : f.eth.length && f.btc.length ? CHAIN[w.chain] : '' }))}
      ${row({ way: 'more', mark: GLYPH.wallet, name: shown.length ? 'Other wallets' : 'Connect a wallet', sub: shown.length ? '' : 'MetaMask, Rabby, Xverse and more', main: !shown.length && !canPasskey, attrs: 'id="ws-connect"' })}
      ${shown.length ? pass : ''}
      <div class="si-links">${canPasskey ? html`<button class="si-link" type="button" data-in="passkey">Already have a passkey? <b>Sign in</b></button>` : ''}
        <button class="si-link" type="button" data-in="paste">Use a private key</button>${saved().length ? html`<button class="si-link" type="button" data-in="saved">Open saved wallet</button>` : ''}</div>
      ${recover}</div></div>` });
  }

  // every wallet: the ones here, the ones on a phone, and where to get one
  function wallets(way = 0) {
    const f = found(), onPhone = phone(), has = (b) => f.eth.some((w) => isBrand(w, b)), lone = connect && !f.eth.length;
    const end = (w) => GLYPH[w.chain];
    const here = f.both.map((w, i) => row({ way: w.chain, attrs: to(w.id), mark: walletMark(w), name: w.name, end: end(w), label: `${w.name}, ${CHAIN[w.chain]}`, main: connect && !i }));
    const pairs = f.pairs ? [...BRANDS.filter((b) => b.pairs && !has(b)), { name: 'WalletConnect', logo: 'walletconnect' }].map((b) => row({ way: 'wc', attrs: to(b.pairs ? b.name : ''), mark: logo(b.logo), name: b.pairs ? b.name : 'Any other wallet app', sub: b.pairs ? '' : 'With WalletConnect', end: GLYPH.eth })) : [];
    const gets = [...(onPhone ? [] : BRANDS.filter((b) => b.get && !has(b)).map((b) => ({ ...b, chain: 'eth' }))), ...(connect ? [] : BTC_BRANDS.filter((b) => !f.btc.some((w) => w.id === b.id)).map((b) => ({ ...b, chain: 'btc' })))];
    const xverse = (b) => onPhone && b.name === 'Xverse';
    draw('wallets', { way, title: 'Connect a wallet', back: connect ? null : () => list(-1), body: html`<div class="si" id="ws-in"><div class="si" id="ws-providers">
      ${connect && why ? html`<p class="si-why">${why}</p>` : ''}
      ${here}
      ${pairs.length ? html`${onPhone && !here.length ? '' : html`<p class="si-lbl">${onPhone ? 'Open a wallet app' : 'On your phone'}</p>`}${pairs}` : ''}
      ${lone && !pairs.length ? html`<p class="si-note">No Ethereum wallet was found in this browser.</p>` : ''}
      ${gets.length ? html`<p class="si-lbl">Not in this browser</p>${gets.map((b) => html`<a class="si-row" href="${xverse(b) ? `https://connect.xverse.app/browser?url=${encodeURIComponent(location.origin + location.pathname)}` : b.get}" target="_blank" rel="noopener noreferrer" data-get="${b.name}">
        <span class="si-ic">${logo(b.logo)}</span><span class="si-tx">${b.name}</span><span class="si-get">${xverse(b) ? 'Open' : 'Get'}</span></a>`)}<p class="si-note" id="ws-got" role="status" hidden>Once it is installed, reload this page.</p>` : ''}
      ${instead ? html`<p class="si-lbl">Without a wallet</p>${row({ way: 'instead', mark: GLYPH.pass, name: instead.name, sub: instead.sub })}` : ''}
      </div></div>` });
    if (onPhone && f.pairs) wcWarm();
    for (const a of root.querySelectorAll('[data-get]')) a.addEventListener('click', () => { const n = $('#ws-got'); if (n) n.hidden = false; });
  }

  // more than one key saved in this browser: which one
  function savedList(way = 1) {
    draw('saved', { way, title: 'Saved in this browser', back: () => list(-1), body: html`<div class="si" id="ws-in">${saved().map((k) => ownRow('kept', k, { attrs: to(k.address) }))}</div>` });
  }

  function helpView() {
    const from = view, leave = () => (from === 'wallets' ? wallets(-1) : from === 'list' ? list(-1) : home(-1));
    draw('help', { way: 1, title: 'Help', back: leave, body: html`<dl class="si-help" id="ws-help-view">${connect ? html`
      <div><dt>What does connecting do?</dt><dd>It shows this page your address and balance. It’s free and moves nothing: your wallet asks you before anything is sent.</dd></div>
      <div><dt>How do I stop?</dt><dd>Press your address at the top of the page, then Disconnect.</dd></div>` : html`
      <div><dt>What happens when I sign in?</dt><dd>You open your private balances. It’s free and sends nothing.</dd></div>
      <div><dt>Which wallet should I use?</dt><dd>Any you have. Each wallet or passkey opens its own Tacit wallet, so come back with the same one.</dd></div>
      <div><dt>How long does it stay open?</dt><dd>Across your tacit.finance tabs until you lock it, close them, or leave it idle for 30 minutes.</dd></div>
      <div><dt>Where do I find my Tacit private key?</dt><dd>Sign in, then open <b>Back up your key</b> in your wallet. Anyone who has it holds your funds, so never share it.</dd></div>`}</dl>` });
  }

  function paste(way = 1) {
    draw('paste', { way, title: 'Use a private key', back: () => list(-1), help: false, focus: '#ws-hex', body: html`<div class="si si-in" id="ws-in">
      <input id="ws-hex" type="password" placeholder="Tacit private key" aria-label="Tacit private key" aria-describedby="ws-key-error" autocomplete="new-password" spellcheck="false" autocapitalize="off" autocorrect="off" data-1p-ignore data-lpignore="true" data-bwignore="true">
      <p class="si-bad" id="ws-key-error" role="alert"></p>
      <button class="si-btn" type="button" data-in="key" disabled>Open wallet</button>
      <p class="si-note">64 characters, each 0 to 9 or a to f. Only paste it on a site you trust: whoever has it holds the funds.</p></div>` });
    const input = $('#ws-hex'), go = $('[data-in="key"]'), bad = $('#ws-key-error');
    input.oninput = () => { go.disabled = !input.value.trim(); bad.textContent = ''; input.removeAttribute('aria-invalid'); };
    input.onkeydown = (e) => { if (e.key === 'Enter' && !go.disabled) { e.preventDefault(); go.click(); } };
    wipe = () => { input.value = ''; };
  }

  // What a sign-in asks on its way: the passphrase of a key saved in this browser (again while it does not open), or which wallet holds the account it is for.
  const leave = () => { if (run) { run.left = true; run.cancel(); } };
  const askPass = ({ error = '' } = {}) => new Promise((done) => {
    draw('pass', { title: 'Open your wallet', help: false, back: leave, focus: '#ws-pass', body: html`<div class="si si-in" id="ws-in">
      <p class="si-note">Enter the passphrase you saved this key with.</p>
      <input id="ws-pass" type="password" aria-label="Passphrase" aria-describedby="ws-key-error" autocomplete="new-password">
      <p class="si-bad" id="ws-key-error" role="alert">${error}</p>
      <button class="si-btn" type="button" id="ws-pass-go" disabled>Open wallet</button></div>` });
    const input = $('#ws-pass'), go = $('#ws-pass-go');
    if (error) input.setAttribute('aria-invalid', 'true');
    input.oninput = () => { go.disabled = !input.value; };
    input.onkeydown = (e) => { if (e.key === 'Enter' && !go.disabled) { e.preventDefault(); go.click(); } };
    wipe = () => { input.value = ''; };
    go.onclick = () => { const v = input.value; input.disabled = go.disabled = true; go.setAttribute('aria-busy', 'true'); done(v); };
  });
  const askWallet = (k, again) => (wallets) => new Promise((done) => {
    draw('pick', { way: 1, title: 'Which wallet?', help: false, back: leave, body: html`<div class="si" id="ws-in">
      ${k?.address ? html`<p class="si-why">Choose the one that has ${short(k.address, k.mode === 'btc' ? 6 : 4)}.</p>` : ''}
      ${wallets.map((w) => row({ way: 'pick', attrs: to(w.uuid ?? w.id), mark: walletMark(w.walletConnect ? { logo: 'walletconnect' } : lettered(w)), name: w.name || 'Browser wallet' }))}</div>` });
    for (const b of root.querySelectorAll('[data-in="pick"]')) b.onclick = () => { again(); done(b.dataset.provider); };
  });

  // ── a wallet at work ──
  function waiting({ way, name, mark, app }) {
    let t1 = 0, t2 = 0, last = [way];
    const clear = () => { clearTimeout(t1); clearTimeout(t2); };
    const words = ([title, text, at = 0]) => {
      const s = view === 'wait' && $('.si-say'), steps = $('.si-steps');
      if (!s) return;
      s.innerHTML = html`<strong>${title}</strong><span>${text}</span>`.s;
      steps.hidden = !at; [...steps.children].forEach((li, i) => li.classList.toggle('on', i < at));
      steps.setAttribute('aria-label', at ? `Signature ${at} of 2` : '');
    };
    function step(x, info, who = name) {
      const [title, text, at] = app && x === 'connect' ? ['One moment', 'Getting a code for your wallet app.'] : stepStatus(x, info, who);
      last = [x, info]; clear(); words([title, text, at]);
      if (x === 'switch' || way === 'passkey' || way === 'newPasskey') return;     // a wait on the person, or on the browser's own prompt
      t1 = setTimeout(() => words([title, `Still waiting. Open ${who || 'your wallet'} to answer.`, at]), STILL_MS);
      t2 = setTimeout(() => words([title, 'Nothing there? Cancel and try again. If it keeps happening, reload this page.', at]), LOST_MS);
    }
    function paint() {
      draw('wait', { title: connect ? 'Connect a wallet' : 'Sign in', help: false, body: html`<div class="si" id="ws-in"><div class="si-wait" id="ws-status">
        <span class="si-mark"><img src="/brand/app-icon.svg" alt=""><svg class="si-track" viewBox="0 0 104 104" aria-hidden="true"><rect x="2" y="2" width="100" height="100" rx="28" pathLength="100"/></svg>${mark ? html`<span class="si-with">${mark}</span>` : ''}</span>
        <div class="si-say" role="status"></div><ol class="si-steps" hidden><li></li><li></li></ol>
        <div class="si-do"><button class="si-link" type="button" data-cancel>Cancel</button></div></div></div>` });
      $('[data-cancel]').onclick = leave;
      step(...last);
    }
    // A wallet app is paired and asked in this view: the code to scan, or the way to the app on a phone.
    let unpair = null;
    const code = wcSheets((title, onClose, { back }) => {
      unpair = onClose; clear();
      draw('pair', { way: 1, title, back: back && (() => { if (run) run.left = true; back(); }), help: false, body: html`<div class="si" id="ws-in"><div data-pair></div></div>` });
      return { body: $('[data-pair]'), close() { unpair = null; if (view === 'pair') paint(); } };
    }, { qrFirst: true });
    const release = wcAttend({
      pair: (x) => code.onPair({ ...x, ...app, canGoBack: true }),
      ask({ method, name: who, link }) {
        if (method !== 'personal_sign' || view !== 'wait') return null;
        const [title, , at] = stepStatus(last[0], last[1], who), away = phone();
        clear(); words([title, away ? `Open ${who}, approve the request, then come back here.` : `Approve the request in ${who} on your phone.`, at]);
        const a = away && link ? Object.assign(document.createElement('a'), { className: 'si-btn', href: link, textContent: `Open ${who}` }) : null;
        if (a && /^https:/i.test(link)) { a.target = '_blank'; a.rel = 'noopener'; }
        if (a) $('[data-cancel]')?.before(a);
        return () => a?.remove();
      },
    });
    paint();
    return { step, paint, drop() { unpair?.(); }, stop() { clear(); release(); } };
  }

  function failed(e, again) {
    const no = turnedDown(e);
    draw('failed', { title: connect ? 'Connect a wallet' : 'Sign in', help: false, focus: '[data-again]', body: html`<div class="si" id="ws-in"><div class="si-wait off" id="ws-status">
      <span class="si-mark"><img src="/brand/app-icon.svg" alt=""></span>
      <div class="si-say" role="alert"><strong>${no ? (connect ? 'Not connected' : 'Sign-in cancelled') : connect ? 'Couldn’t connect' : 'Couldn’t open your wallet'}</strong><span>${no ? 'Nothing was signed or sent.' : signInError(e)}</span></div>
      <div class="si-do"><button class="si-btn" type="button" data-again>Try again</button><button class="si-link" type="button" data-else>Other ways</button></div></div>
      ${!no && e?.recover ? recover : ''}</div>` });
    $('[data-again]').onclick = again;
    $('[data-else]').onclick = () => list(-1);
  }

  // a passkey that lives on this device alone: the one way in that a lost device takes with it
  function keepCopy() {
    const end = () => { wipe(); onOpen(); };
    draw('copy', { title: 'Keep a copy', help: false, body: html`<div class="si si-in" id="ws-in">
      <p class="si-note">This passkey is saved on this device only. If you lose the device, a copy of your key is the one way back to your wallet.</p>
      <button class="si-btn" type="button" data-copy>Copy my key</button><button class="si-btn ghost" type="button" data-show>Show my key</button>
      <code class="si-key" hidden></code>
      <p class="si-note" role="status" data-said>Keep it somewhere private, like a password manager. Anyone who has it holds your funds.</p>
      <div class="si-links"><button class="si-link" type="button" data-later>I’ll do it later</button></div></div>` });
    const box = $('.si-key'), said = $('[data-said]');
    $('[data-copy]').onclick = () => copySecret(secret()).then(() => { said.textContent = `Copied. ${COPIED}`; $('[data-later]').textContent = 'Done'; }, () => { said.textContent = 'This browser did not allow copying. Show it and write it down.'; });
    $('[data-show]').onclick = (e) => { const on = box.hidden; box.hidden = !on; box.textContent = on ? secret() : ''; e.target.textContent = on ? 'Hide my key' : 'Show my key'; if (on) $('[data-later]').textContent = 'Done'; };
    $('[data-later]').onclick = end;
    wipe = () => { box.textContent = ''; };
  }

  // ── a press ──
  function go(way, k, opts = {}, { name = '', mark = null, app = null, returnTo = null } = {}) {
    if (run || gone) return false;
    const held = hold();
    if (held) { note(held); return false; }
    const from = { list, wallets, saved: savedList }[view] || home, stepBack = returnTo || (() => from(-1)), quiet = way === 'key' || way === 'local' || way === 'ext';
    const shown = quiet ? null : waiting({ way: way === 'passkey' || way === 'newPasskey' ? way : connect ? 'connect' : 'account', name, mark, app });
    const mine = run = cancellable((signal) => open(way, k, { signal, askPass, pick: askWallet(k, () => shown?.paint()), ...opts, onStep: (x, i) => shown?.step(x, i) }));
    mine.signal.addEventListener('abort', () => shown?.drop(), { once: true });
    const end = (then) => (v) => {
      if (run !== mine) return;
      run = null; shown?.stop();
      if (!gone) then(v);
    };
    mine.done.then(end((key) => { if (way === 'newPasskey' && key?.backedUp === false && secret) keepCopy(); else onOpen(); }), end((e) => {
      if (mine.left || e?.cancelled || (quiet && way !== 'key' && turnedDown(e))) stepBack();
      else if (way === 'key') { const i = $('#ws-hex'); i.setAttribute('aria-invalid', 'true'); $('#ws-key-error').textContent = signInError(e); i.focus({ preventScroll: true }); }
      else failed(e, () => go(way, k, opts, { name, mark, app, returnTo: stepBack }));
    }));
    return true;
  }
  function note(words) {
    const p = $('[data-held]') || root.firstElementChild.appendChild(Object.assign(document.createElement('p'), { className: 'si-note' }));
    p.dataset.held = ''; p.setAttribute('role', 'status'); p.textContent = words;
  }
  const GO = { list };
  const called = (w) => ({ name: !w || w.name === 'Browser wallet' ? '' : w.name, mark: w ? walletMark(w) : GLYPH.wallet });
  function remembered(k) {
    if (k.mode === 'eth' && isHere(k)) return go('eth', k, throughHere(), called(hereWallet()));
    const f = found(), w = k.mode === 'btc' ? f.btc.find((x) => x.id === (k.btc?.provider === 'unisat' ? 'unisat' : k.btc?.providerId)) || (f.btc.length === 1 && f.btc[0]) : k.mode === 'eth' && f.eth.length === 1 && f.eth[0];
    return go(k.mode, k, {}, w ? called(w) : { mark: { eth: GLYPH.eth, btc: GLYPH.btc }[k.mode] || GLYPH.pass });
  }
  function press(b, event) {
    const way = b.dataset.in, id = b.dataset.provider || undefined;
    if (way === 'more') return wallets(1);
    if (way === 'instead') { onOpen(); return instead.go(); }
    if (way === 'paste') return paste(1);
    if (way === 'known' || way === 'other') return remembered(way === 'known' ? known : other);
    if (way === 'key') return go('key', $('#ws-hex').value);
    if (way === 'saved' || way === 'kept') {
      const keys = saved(), k = way === 'kept' ? keys.find((x) => (x.address || undefined) === id) : keys.length === 1 && keys[0];
      return k ? go(k.mode, k.address ? { address: k.address } : null) : savedList(1);
    }
    if (way === 'passkey' || way === 'new') return go(way === 'new' ? 'newPasskey' : 'passkey', null, {}, { mark: GLYPH.pass });
    if ('here' in b.dataset) return go('eth', { address: here.address }, throughHere(), called(hereWallet()));
    if (way === 'wc') {
      const b = BRANDS.find((x) => x.name === id);
      return go('eth', null, { wc: true }, { name: b?.name || '', mark: logo(b?.logo || 'walletconnect'), app: { walletApp: b?.name, openOnPhone: event?.isTrusted === true } });
    }
    const w = found().both.find((x) => x.chain === way && x.id === id);
    return go(way, null, way === 'btc' ? { wallet: id } : { uuid: id }, called(w));
  }

  function repaint() { drawn = has(); ({ wallets, list }[view] || home)(); }
  const has = () => found().both.map((w) => w.id).join();
  // a wallet that names itself late joins the list while it is up
  const heard = () => { clearTimeout(late); late = setTimeout(() => { if (!run && !gone && (view === 'list' || view === 'wallets') && has() !== drawn) repaint(); }, 60); };
  evm.soleWallet?.();                                                       // asks the wallets to name themselves
  evm.warm?.();
  addEventListener('eip6963:announceProvider', heard);
  home(); drawn = has();

  return {
    get busy() { return !!run; },
    start() {
      if (run || gone || navigator.userActivation?.isActive === false) return false;
      if (connect) { const [w, more] = found().eth; return !!w && !more && go('eth', null, { uuid: w.id }, called(w)); }
      if (!known || other || !ready(known) || (here && known.mode === 'eth' && !isHere(known))) return false;
      return remembered(known);
    },
    update(next) {
      const was = JSON.stringify([known, other, here]);
      ({ known = null, other = null, here = null } = next);
      if (run || gone) return;
      if (view === 'copy' && !secret()) home();                               // the key was locked: nothing of it stays on screen
      else if (/^(home|list|wallets)$/.test(view) && JSON.stringify([known, other, here]) !== was) repaint();
    },
    cancel() { run?.cancel(); },
    stop() { if (gone) return; gone = true; run?.cancel(); wipe(); removeEventListener('eip6963:announceProvider', heard); },
  };
}

// The Tacit address of a wallet opened here before, where the front page kept it (public; never a pasted key's).
const SEEN = 'tacit-lite-addr-v1';
function seenAddress(k) {
  if (typeof k?.tacit === 'string') return k.tacit;
  try { const a = JSON.parse(localStorage.getItem(SEEN))?.[lc(k?.pubHex)]; return typeof a === 'string' ? a : null; } catch { return null; }
}

// Puts a secret on the clipboard and takes it off again after a minute, unless something else was copied here since. A browser lets a page do that only while it is
// in front, and some only on a press: where it was not let, it does it at the next of either. What a button of the page copies fires no event, so for that while it is
// noticed at the clipboard itself.
export const COPIED = 'Save it now: this page clears the clipboard after a minute, or when you come back to it.';
let copied = null;
export async function copySecret(text) {
  await navigator.clipboard.writeText(text);
  copied?.abort();
  const mine = copied = new AbortController(), { signal } = mine, over = () => mine.abort(), timer = setTimeout(() => {
    addEventListener('focus', clear, { signal });
    for (const e of ['click', 'keydown']) document.addEventListener(e, clear, { signal, capture: true });
    clear();
  }, 60e3);
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  for (const e of ['copy', 'cut']) document.addEventListener(e, over, { signal });
  const board = navigator.clipboard, put = board.writeText;
  try {
    board.writeText = async (t) => { await put.call(board, t); over(); };
    signal.addEventListener('abort', () => { board.writeText = put; }, { once: true });
  } catch { /* a clipboard that cannot be watched */ }
  async function clear() {
    if (!document.hasFocus()) return;
    try {
      const p = await navigator.permissions?.query?.({ name: 'clipboard-read' }).catch(() => null);
      if (p?.state !== 'granted' || (await navigator.clipboard.readText()) === text) await navigator.clipboard.writeText('');
      over();
    } catch { /* not let yet */ }
  }
}
// Off the clipboard at once: for a press, which every browser lets a page do it on.
export async function clearCopied() { await navigator.clipboard.writeText(''); copied?.abort(); }
