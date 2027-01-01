// The help desk's launcher: a round button at the bottom right of a page, and the help page (/help/) opened in a panel above it (a sheet on a phone).
// chrome.js loads this only where the launcher is switched on, and the panel's page is fetched only when someone first opens it, so a page that
// never opens it never contacts the help desk. The panel is the same page as /help/, framed: one place for the logic, and a page's own security policy
// needs nothing beyond framing its own origin.
//
//   window.tacitHelp.open() / .close()      for a link or a button that wants to show it
//
// The panel is not modal: the page behind it stays usable. Escape closes it (also from inside the frame, which asks by message), and the
// launcher gets the focus back.

const CSS = `
.hw { position: fixed; z-index: 800; right: max(16px, env(safe-area-inset-right)); bottom: max(16px, env(safe-area-inset-bottom)); font: 13px/1.5 var(--mono, ui-monospace, monospace); letter-spacing: -.01em; }
.hw[hidden], .hw [hidden] { display: none !important; }
.hw-b { display: grid; place-items: center; width: 52px; height: 52px; padding: 0; cursor: pointer; border-radius: 50%; border: 0; color: var(--ink, #1a1a1a); background: color-mix(in srgb, var(--ink, #1a1a1a) 10%, var(--card, #f2ebd4));
  box-shadow: 0 0 0 1px var(--hair-2, rgba(26, 26, 26, .28)), 0 10px 24px -10px rgba(0, 0, 0, .55); -webkit-tap-highlight-color: transparent; transition: transform .2s var(--spring, ease), box-shadow .2s; }
.hw-b svg { width: 24px; height: 24px; }
.hw-b .d { fill: color-mix(in srgb, var(--ink, #1a1a1a) 10%, var(--card, #f2ebd4)); }
.hw-b[aria-expanded="true"] svg { transform: scale(.92); }
@media (hover: hover) { .hw-b:hover { transform: translateY(-2px); box-shadow: 0 0 0 1px var(--hair-2, rgba(26, 26, 26, .28)), 0 14px 28px -10px rgba(0, 0, 0, .6); } }
.hw-b:active { transform: scale(.95); }
@media (prefers-reduced-motion: reduce) { .hw-b { transition: none; } }
.hw-b:focus-visible, .hw-x:focus-visible { outline: 2px solid var(--ink, #1a1a1a); outline-offset: 3px; }
.hw-p { position: absolute; z-index: 2; right: 0; bottom: 60px; display: flex; flex-direction: column; box-sizing: border-box; width: min(390px, calc(100vw - 32px)); height: min(580px, calc(100vh - 110px)); overflow: hidden;
  color: var(--ink, #1a1a1a); background: var(--card, #f2ebd4); border: 1px solid var(--ink, #1a1a1a); box-shadow: 0 30px 70px -30px rgba(0, 0, 0, .6); }
@supports (height: 100dvh) { .hw-p { height: min(580px, calc(100dvh - 110px)); } }
.hw-h { display: flex; align-items: center; justify-content: space-between; flex: none; padding: 6px 6px 6px 16px; border-bottom: 1px solid var(--hair-2, rgba(26, 26, 26, .28)); }
.hw-t { font: 400 22px/1 var(--serif, Georgia, serif); letter-spacing: -.01em; }
.hw-t em { font-style: italic; }
.hw-x { display: grid; place-items: center; width: 40px; height: 40px; padding: 0; cursor: pointer; font: 400 26px/1 var(--mono, monospace); color: var(--mute, #625c4f); background: none; border: 0; }
.hw-x:hover { color: var(--ink, #1a1a1a); }
.hw-f { margin: 0; padding: 18px 16px; font-size: 12.5px; color: var(--mute, #625c4f); }
.hw-f a { color: var(--ink, #1a1a1a); }
.hw-p iframe { flex: 1; width: 100%; min-height: 0; border: 0; background: transparent; color-scheme: normal; }
@media (max-width: 560px) {
  .hw-p { position: fixed; left: 0; right: 0; bottom: 0; width: auto; height: min(84vh, 680px); border-width: 1px 0 0; }
  @supports (height: 100dvh) { .hw-p { height: min(84dvh, 680px); } }
}
/* the round button would sit over whatever is under it (a card's close button, a row's end, a line of words). Where its place is over something of the
   page's, it stands only half way, a tab at the window's edge that still opens the help desk (.hw-peek). On a phone it also steps aside while the page
   scrolls down and comes back on a scroll up, at the top and at the end of the page; and while a field is being typed in, when the keyboard would lift it
   onto the form, it is aside */
.hw.hw-peek .hw-b { transform: translateX(42px); opacity: .82; transition: transform .25s ease, opacity .2s; }
.hw.hw-peek .hw-b svg { transform: translateX(-9px) scale(.8); }
@media (max-width: 560px) {
  .hw.hw-tuck .hw-b { transform: translateX(calc(100% + 24px)); opacity: 0; pointer-events: none; transition: transform .25s ease, opacity .2s; }
}
@media print { .hw { display: none; } }
`;

const BUBBLE = '<svg viewBox="0 0 24 24" aria-hidden="true" style="opacity:.85"><path fill="currentColor" d="M12 3C6.9 3 3 6.6 3 11.2c0 2.2.9 4.1 2.4 5.5-.1 1.3-.6 2.4-1.4 3.3-.2.3 0 .7.4.7 1.9-.1 3.4-.8 4.5-1.7 1 .3 2 .4 3.1.4 5.1 0 9-3.6 9-8.2S17.1 3 12 3z"/><circle class="d" cx="8" cy="11.3" r="1.15"/><circle class="d" cx="12" cy="11.3" r="1.15"/><circle class="d" cx="16" cy="11.3" r="1.15"/></svg>';

const doc = document;
if (!doc.getElementById('hw')) {
  const el = (tag, cls, attrs = {}) => { const e = doc.createElement(tag); if (cls) e.className = cls; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const style = el('style'); style.textContent = CSS; doc.head.append(style);

  const root = el('div', 'hw', { id: 'hw' });
  const panel = el('section', 'hw-p', { id: 'hw-p', role: 'dialog', 'aria-label': 'Help' }); panel.hidden = true;
  const head = el('header', 'hw-h');
  const title = el('span', 'hw-t'); title.append('tacit ', Object.assign(doc.createElement('em'), { textContent: 'help' }));
  const x = el('button', 'hw-x', { type: 'button', 'aria-label': 'Close help' }); x.textContent = '×';
  head.append(title, x); panel.append(head);
  const btn = el('button', 'hw-b', { type: 'button', 'aria-label': 'Help', 'aria-expanded': 'false', 'aria-controls': 'hw-p' }); btn.innerHTML = BUBBLE;
  root.append(panel, btn);

  let frame = null, broken = false, from = null;
  const input = () => { try { return frame?.contentDocument?.getElementById('q') || null; } catch { return null; } };   // the frame is this origin
  const isOpen = () => !panel.hidden;
  // A page that cannot be framed (a header or a security policy refuses it) leaves a dead box: say so, and offer the page on its own.
  function fallback() {
    if (broken) return;
    broken = true; frame?.remove(); frame = null;
    const a = el('a', '', { href: '/help/', target: '_blank', rel: 'noopener' }); a.textContent = 'Open the help page';
    const p = el('p', 'hw-f'); p.append('The help desk could not be shown here. ', a, '.'); panel.append(p);
  }
  function open() {
    if (isOpen()) return;
    from = doc.activeElement;
    if (!frame && !broken) {
      frame = el('iframe', '', { title: 'Help desk', src: '/help/' });
      const mine = frame;
      // the frame is ours to read only if it loaded the help page: a refused frame shows an error page we cannot see into
      const check = () => { if (frame === mine && !input()) fallback(); };
      frame.addEventListener('load', () => { if (frame !== mine) return; if (!input()) return fallback(); if (isOpen()) input()?.focus(); });
      setTimeout(check, 8000);
      panel.append(frame);
    }
    panel.hidden = false; btn.setAttribute('aria-expanded', 'true'); soon();
    input()?.focus();   // already loaded when it was opened before; a first open focuses it on load
  }
  function close() {
    if (!isOpen()) return;
    const had = panel.contains(doc.activeElement);
    panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); soon();
    if (had || doc.activeElement === doc.body) (btn.getClientRects().length ? btn : from)?.focus();      // (a page that hides the round button opened it from a control of its own)
  }
  btn.addEventListener('click', () => (isOpen() ? close() : open()));
  x.addEventListener('click', close);
  doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) close(); });
  addEventListener('message', (e) => { if (e.origin === location.origin && e.source === frame?.contentWindow && e.data === 'tacit-help-close') close(); });

  // where the button's place is over something of the page's, it stands half way (.hw-peek); on a phone it also steps aside on a scroll down
  // (.hw-tuck) and comes back on a scroll up of a little, near the top, near the end, or while the panel is open, and aside while a field has the focus
  const phone = matchMedia('(max-width: 560px)');
  const PRESSED = 'a[href], button, input, select, textarea, summary, label, [role="button"], [role="tab"], [role="switch"], [contenteditable]';
  const FIELD = 'input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="file"]), textarea, select, [contenteditable]';
  // does an element's own text reach into the box? (a paragraph's box is wider than its words, so the lines themselves are measured)
  const worded = (el, r) => {
    if (el.closest('[aria-hidden="true"]')) return false;      // drawn for looks
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.nodeValue.trim()) continue;
      const g = doc.createRange(); g.selectNodeContents(n);
      for (const q of g.getClientRects()) if (q.right > r.left + 3 && q.left < r.right - 3 && q.bottom > r.top + 3 && q.top < r.bottom - 3) return true;
    }
    return false;
  };
  // (the launcher's own box is where it rests: a transform does not move it, so this reads the same whether the button is aside or not.
  // Looked at in three columns, every 11 px down, closer than a line of words is tall)
  const covers = () => {
    const r = root.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const seen = new Set();
    for (const x of [r.left + 4, (r.left + r.right) / 2, r.right - 4]) for (let y = r.top + 4; y < r.bottom; y += 11) {
      const under = doc.elementsFromPoint(x, y).find((e) => !root.contains(e));
      if (!under || seen.has(under)) continue;
      seen.add(under);
      if (under.closest(PRESSED) || under.matches('img[alt]:not([alt=""])') || worded(under, r)) return true;
    }
    return false;
  };
  // (nothing of the page is measured while the page starts: the first look is in the frame after)
  let lastY = null, upFrom = 0, ticking = false, typing = false;
  // (by the keyboard only: a mouse's press also focuses the button, and sliding it out then would move it from under the pointer before the click)
  const keyed = () => btn.matches(':focus-visible');
  const tuck = () => {
    ticking = false;
    const free = isOpen() || keyed();      // (open, or reached by the keyboard: where it is, whole)
    if (!phone.matches) { root.classList.remove('hw-tuck'); root.classList.toggle('hw-peek', !free && covers()); lastY = null; return; }
    const y = scrollY, end = doc.documentElement.scrollHeight - innerHeight - 80;
    if (lastY == null) lastY = upFrom = y;
    if (y > lastY) upFrom = y;
    const away = !free && (typing || !(y < 160 || y >= end || upFrom - y > 40));
    root.classList.toggle('hw-tuck', away);
    root.classList.toggle('hw-peek', !free && !away && covers());
    lastY = y;
  };
  const soon = () => { if (!ticking) { ticking = true; requestAnimationFrame(tuck); } };
  addEventListener('scroll', soon, { passive: true });
  addEventListener('resize', soon, { passive: true });
  doc.addEventListener('focusin', (e) => { typing = !root.contains(e.target) && !!e.target.closest?.(FIELD); soon(); });
  doc.addEventListener('focusout', () => { typing = false; setTimeout(soon, 0); });      // (a move to the next field says so again in its own focusin)
  // a page draws its buttons a moment after it loads: look again when its height changes
  try { new ResizeObserver(soon).observe(doc.documentElement); } catch { }
  // A page that draws a panel into room it held (a form arriving where a placeholder stood) changes what is under the button without changing its own size or being scrolled:
  // looked at again a few times while a page settles, and when the tab comes back.
  for (const ms of [700, 1600, 3200, 6000, 11000]) setTimeout(soon, ms);
  doc.addEventListener('visibilitychange', () => { if (!doc.hidden) soon(); });
  doc.addEventListener('click', () => { for (const ms of [350, 1200]) setTimeout(soon, ms); }, { passive: true });      // (a press may open something under it, and the front page's card takes a second to turn into its place)
  btn.addEventListener('focus', () => { if (keyed()) root.classList.remove('hw-tuck', 'hw-peek'); });      // (reached by the keyboard, it is shown whole)
  btn.addEventListener('blur', soon);

  (doc.body || doc.documentElement).append(root);
  soon();
  window.tacitHelp = { open, close };
}
