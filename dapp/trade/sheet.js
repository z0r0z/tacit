// A sheet over a page. The market's is `wide`: a layer of the page, under the market module's own confirmations. Every other one (sign-in, the wallet, a pairing code,
// a confirmation) is a dialog over everything: centred on a desk, a drawer that a pull closes on a phone, closed by its button, by Escape or by a press outside it.
//
// The look of a sheet is written once, here, and worn by every page that opens one. A page keeps its own tokens (--ink --mute --card --field --hair --hair-2
// --scrim --serif --mono --err --ok) and what is only its own (the market's wide sheet); it does not restyle the sheet.
import { mountSheet } from '/sheet.js?cb=243e0ad1';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
#wallet-pfp { width: 18px; height: 18px; flex: none; border-radius: 50%; object-fit: cover; image-rendering: pixelated; margin-right: 2px; }
.pfp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(92px, 1fr)); gap: 8px; margin: 12px 0; }
.pfp-opt { display: grid; gap: 4px; padding: 6px; border: 1px solid var(--hair-2); border-radius: 12px; background: transparent; color: var(--ink); font: inherit; cursor: pointer; text-align: center; }
.pfp-opt small { font-size: 11px; color: var(--mute); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pfp-opt.on, .pfp-opt:hover:not(:disabled) { border-color: var(--ink); }
.pfp-opt:disabled { opacity: .6; cursor: default; }
.pfp-art { display: block; width: 100%; aspect-ratio: 1; border-radius: 8px; background: var(--skel, rgba(128,128,128,.12)); object-fit: cover; image-rendering: pixelated; }
.pfp-note.bad { color: var(--warn, #b4452c); }
.bsheet [hidden] { display: none !important; }
.bsheet-in { --sx: 24px; --st: 24px; min-width: 0; padding: var(--st) var(--sx) 28px; }
.bsheet-head { display: flex; align-items: center; gap: 14px; position: sticky; top: 0; z-index: 4; margin: calc(-1 * var(--st)) calc(-1 * var(--sx)) 8px; padding: var(--st) var(--sx) 14px; border-radius: 17px 17px 0 0; background: var(--card); }
@supports (animation-timeline: scroll()) {
  .bsheet-head { animation: bsheet-line linear both; animation-timeline: scroll(nearest); animation-range: 0 16px; }
  @keyframes bsheet-line { to { box-shadow: 0 1px 0 var(--hair); } }
}
.bsheet-head h2 { margin: 0; letter-spacing: -.01em; text-transform: none; color: var(--ink); }
.bsheet-head h2:focus { outline: none; }
.bsheet :is(.x, .bsheet-side) { display: grid; place-items: center; width: var(--tap, 44px); height: var(--tap, 44px); margin: 0; padding: 0; font: inherit; font-size: 22px; line-height: 1; color: var(--mute); background: none; border: 0; border-radius: 12px; cursor: pointer; transition: color .15s, background-color .15s; }
@media (hover: hover) { .bsheet :is(.x, .bsheet-side):hover { color: var(--ink); background: var(--hair); } }
@keyframes bsheet-rise { from { opacity: 0; transform: translateY(14px); } }

/* the market's: a layer of the page */
:where(.bsheet.wide) { position: fixed; inset: 0; z-index: 900; display: grid; grid-template-columns: minmax(0, 1fr); place-items: start center; padding: 16px; overflow: auto; overscroll-behavior: contain; background: var(--scrim, rgba(0, 0, 0, .45)); backdrop-filter: blur(2px); }
.bsheet.wide { overflow-x: hidden; }
:where(.bsheet.wide) > .bsheet-in { width: min(560px, 100%); color: var(--ink); background: var(--card); border: 1px solid var(--hair-2); border-radius: 18px; box-shadow: var(--float, var(--sheet-shadow)); text-align: left; animation: bsheet-rise .22s cubic-bezier(.2, .8, .2, 1); }
.bsheet.wide .bsheet-head h2 { font: 400 28px/1 var(--serif); }
.bsheet.wide .x { margin-left: auto; }

/* every other one: a dialog */
dialog.bsheet { position: fixed; inset: 0; box-sizing: border-box; width: min(460px, calc(100vw - 32px)); max-width: none; height: fit-content; max-height: min(90vh, 900px); max-height: min(90dvh, 900px); margin: auto; padding: 0; overflow: auto; overscroll-behavior: contain; color: var(--ink); background: var(--card); border: 1px solid var(--hair-2); border-radius: 18px; box-shadow: var(--float, var(--sheet-shadow)); text-align: left; }
dialog.bsheet.slim { width: min(368px, calc(100vw - 32px)); }
dialog.bsheet[open] { display: block; animation: bsheet-rise .22s cubic-bezier(.2, .8, .2, 1); }
dialog.bsheet[data-sheet-exiting] { pointer-events: none; }
dialog.bsheet::backdrop { background: var(--scrim, rgba(0, 0, 0, .45)); backdrop-filter: blur(2px); }
html:has(dialog.bsheet[open]) { overflow: hidden; }
dialog.bsheet > .bsheet-in { --sx: 20px; --st: 12px; padding-bottom: 20px; }
dialog.bsheet .bsheet-head { display: grid; grid-template-columns: 40px minmax(0, 1fr) 40px; gap: 0 8px; margin-bottom: 4px; padding-bottom: 8px; }
dialog.bsheet .bsheet-head h2 { grid-column: 2; font: italic 400 26px/1.1 var(--serif); text-align: center; }
dialog.bsheet :is(.x, .bsheet-side) { width: 40px; height: 40px; font-size: 24px; border-radius: 50%; }
.bsheet-side svg { width: 20px; height: 20px; }
.bsheet :is(.x, .bsheet-side):focus-visible { outline: 2px solid var(--orange, currentColor); outline-offset: -2px; }
.bsheet .mobile-drawer-handle { display: none; }
@media (max-width: 640px) {
  :where(.bsheet.wide) { padding: 0; place-items: end center; }
  :where(.bsheet.wide) > .bsheet-in { --sx: 16px; --st: 20px; width: 100%; padding-bottom: calc(24px + env(safe-area-inset-bottom)); border-width: 1px 0 0; border-radius: 18px 18px 0 0; }
  dialog.bsheet, dialog.bsheet.slim { inset: auto 0 0; width: 100%; max-width: 480px; max-height: calc(100vh - 24px); max-height: calc(100dvh - max(24px, env(safe-area-inset-top))); margin: 0 auto; border: 0; border-top: 1px solid var(--hair-2); border-radius: 20px 20px 0 0; }
  dialog.bsheet[open] { animation: none; }
  dialog.bsheet > .bsheet-in { --sx: 16px; --st: 0px; padding-bottom: max(20px, env(safe-area-inset-bottom)); }
  dialog.bsheet .bsheet-head { padding-bottom: 4px; touch-action: none; user-select: none; }
  .bsheet .mobile-drawer-handle { display: grid; grid-column: 1 / -1; place-items: center; height: 20px; }
  .bsheet .mobile-drawer-handle::before { content: ''; width: 36px; height: 4px; border-radius: 4px; background: var(--mute); }
}
@media (prefers-reduced-motion: reduce) { .bsheet, .bsheet.wide > .bsheet-in, .bsheet-head, dialog.bsheet[open] { animation: none; } }

.bsheet .kv { display: flex; grid-template-columns: none; justify-content: space-between; gap: 12px; margin: 0; font-size: 12.5px; color: var(--mute); padding: 5px 0; }
.bsheet .kv b { font-weight: 400; color: var(--ink); text-align: right; overflow-wrap: anywhere; }
.bsheet .note { font-size: 12.5px; color: var(--mute); margin: 0 0 12px; }
.bsheet .note.err { color: var(--err); }
.bsheet #ws-on { margin: 12px 0 0; text-align: center; }
.bsheet-body:has(.si-wait) > #ws-on { display: none; }
.bsheet .linkbtn { padding: 0; font: 12px var(--mono); color: var(--mute); background: none; border: 0; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.bsheet .linkbtn:hover { color: var(--ink); }
.bsheet-actions { display: grid; grid-auto-flow: column; gap: 10px; }
.bsheet .acct { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 14px; margin: 0 0 14px; }
.bsheet .acct-face { width: 48px; height: 48px; margin: 0; padding: 1px; background: none; border: 1px solid var(--hair-2); border-radius: 50%; cursor: pointer; }
.bsheet .acct-face:focus-visible { outline: 2px solid var(--orange, currentColor); outline-offset: 2px; }
.bsheet .acct-face img { display: block; width: 44px; height: 44px; border-radius: 50%; object-fit: cover; image-rendering: pixelated; }
.bsheet .acct b { display: block; font-weight: 600; }
.bsheet .acct .addr-s { font: 400 12px/1.45 var(--mono); color: var(--mute); user-select: all; }
.bsheet .acct-do { display: grid; grid-template-columns: repeat(auto-fit, minmax(132px, 1fr)); gap: 8px; margin-top: 14px; }
.bsheet .acct-do .btn { margin: 0; min-height: 46px; padding-inline: 8px; white-space: nowrap; }
.bsheet-actions .btn { margin-top: 0; }
.bsheet .btn { border-radius: 14px; }
.addr-s { font-size: 11.5px; overflow-wrap: anywhere; }
/* an address to copy (the Add sats sheet's): all of it shows, on as many lines as it takes (it was cut off at the sheet's edge on a phone), and a tap selects it whole */
.bsheet .addr code { display: block; font: 500 12.5px/1.45 var(--mono, ui-monospace, monospace); white-space: normal; overflow-wrap: anywhere; word-break: break-all; user-select: all; }

.bsheet .lbl { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--mute); margin: 14px 0 6px; }
.bsheet .link { padding: 0; font: inherit; font-size: 13px; color: var(--mute); background: none; border: 0; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
@media (hover: hover) { .bsheet .link:hover { color: var(--ink); } }
.bsheet .amt { display: flex; align-items: center; margin-top: 8px; background: var(--field); border: 1px solid var(--hair); border-radius: 14px; transition: border-color .15s; }
.bsheet .amt:focus-within { border-color: var(--ink); }
.bsheet .amt input { flex: 1; min-width: 0; font: 400 14px/1.4 var(--mono); letter-spacing: -.02em; color: var(--ink); background: none; border: 0; padding: 14px; outline: none; }
.bsheet .amt .link { flex: none; padding: 0 14px; align-self: stretch; }
`;

function wear() {
  if (document.getElementById('bsheet-css')) return;
  document.head.append(Object.assign(document.createElement('style'), { id: 'bsheet-css', textContent: CSS }));
}

const PHONE = '(max-width: 640px)';
const BACK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>';
const HELP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4 2c-1 .7-1.5 1.2-1.5 2.5m0 3h.01"/></svg>';

// -> { root, body, close, closed }, and on a dialog `show({ title, back, help })`: its title, and the one button beside it (back where there is one, else help);
// `focus()` puts the focus on that title, for a body drawn again.
// `slim` is the wallet's width. `onClose` runs once, however it was closed.
export function overlay({ title, wide = false, slim = false, onClose = null }) {
  wear();
  return wide ? layer(title, onClose) : dialog(title, slim, onClose);
}

function dialog(title, slim, onClose) {
  const root = document.createElement('dialog');
  root.className = `bsheet${slim ? ' slim' : ''}`;
  root.innerHTML = '<div class="bsheet-in"><div class="bsheet-head mobile-drawer-head"><button class="bsheet-side" type="button" hidden></button><h2 tabindex="-1" autofocus></h2><button class="x" type="button" data-sheet-close aria-label="Close">×</button></div><div class="bsheet-body"></div></div>';
  const h = root.querySelector('h2'), side = root.querySelector('.bsheet-side');
  function show({ title: words, back = null, help = null }) {
    h.textContent = words; root.setAttribute('aria-label', words);
    side.hidden = !(back || help); side.onclick = back || help;
    side.innerHTML = back ? BACK : HELP; side.setAttribute('aria-label', back ? 'Back' : 'Help');
  }
  show({ title });
  document.body.append(root);
  let closed = false;
  const sheet = mountSheet(root, { slide: true, dismissOnBackdrop: true, onClose() { closed = true; root.remove(); onClose?.(); } });
  sheet.open(document.activeElement, { animate: matchMedia(PHONE).matches });
  return { root, body: root.querySelector('.bsheet-body'), show, focus: () => h.focus({ preventScroll: true }), close: sheet.close, get closed() { return closed; } };
}

function layer(title, onClose) {
  const root = document.createElement('div');
  root.className = 'bsheet wide';
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', title);
  root.innerHTML = `<div class="bsheet-in"><div class="bsheet-head"><h2 tabindex="-1">${esc(title)}</h2><button class="x" type="button" aria-label="Close">×</button></div><div class="bsheet-body"></div></div>`;
  document.body.append(root);
  const prev = document.activeElement, body = root.querySelector('.bsheet-body');
  let closed = false;
  // Escape belongs to what is over it: a dialog, or the market's own confirmation
  const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.bm-modal, dialog[open]')) { e.stopPropagation(); close(); } };
  const close = () => { if (closed) return; closed = true; document.removeEventListener('keydown', onKey, true); root.remove(); try { prev?.focus?.(); } catch { /* the opener may be gone */ } onClose?.(); };
  document.addEventListener('keydown', onKey, true);
  root.querySelector('.x').onclick = close;
  root.addEventListener('mousedown', (e) => { if (e.target === root) close(); });
  setTimeout(() => root.querySelector('h2')?.focus(), 0);
  return { root, body, close, get closed() { return closed; } };
}
