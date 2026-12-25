// The shop's viewer: one card's picture as large as the window allows, on a dark ground, with its label beside it the way a gallery labels a work: its name, where it stands
// in its collection, what it is made of and what it costs. The cards before and after are a key, a swipe or a press away, and Play walks through them. It shows and sells
// nothing itself: Buy and Details hand the card back to the page that opened it.
//
// The page gives it the cards as a list it can ask ({ n, get(i) -> card }) and what it needs to show one: the picture's markup (the page's own, so a picture read once is never
// read again, and one still on its way arrives in place), its words, whether its picture is here, and a way to ask for the ones it will need next. Loaded when first opened.
const SECS = 5;                 // how long Play stays on a card
const ICON = {
  prev: '<path d="M15 5l-7 7 7 7"/>', next: '<path d="M9 5l7 7-7 7"/>', close: '<path d="M6 6l12 12M18 6L6 18"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>', pause: '<path d="M8.5 5.5v13M15.5 5.5v13"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>', small: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
};
const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;

export function makeViewer({ esc, artHtml, want, ready, words, onClose = () => {}, onDetails = () => {}, onBuy = () => {} }) {
  const el = document.createElement('div');
  el.className = 'gv'; el.hidden = true; el.tabIndex = -1;
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Viewer');
  el.innerHTML = `<div class="gv-prog" aria-hidden="true"><i></i></div>
    <div class="gv-bar"><span class="gv-count" role="status"></span>
      <span class="gv-keys" aria-hidden="true"><span><kbd>\u2190</kbd><kbd>\u2192</kbd>move</span><span><kbd>Space</kbd>play</span><span class="gv-kf" hidden><kbd>F</kbd>full screen</span><span><kbd>Esc</kbd>close</span></span><span class="gv-tools">
      <button class="gv-b" type="button" data-gv="play" aria-pressed="false" aria-label="Play: walk through the cards" title="Play (space)">${svg('play')}</button>
      <button class="gv-b" type="button" data-gv="full" aria-label="Full screen" title="Full screen (F)" hidden>${svg('full')}</button>
      <button class="gv-b" type="button" data-gv="close" aria-label="Close" title="Close (Esc)">${svg('close')}</button></span></div>
    <div class="gv-stage"><button class="gv-b gv-step" type="button" data-gv="prev" aria-label="The card before">${svg('prev')}</button><div class="gv-pic"></div><button class="gv-b gv-step" type="button" data-gv="next" aria-label="The next card">${svg('next')}</button></div>
    <div class="gv-label"></div>`;
  document.body.append(el);
  const $ = (s) => el.querySelector(s), pic = $('.gv-pic'), bar = $('.gv-prog i');
  let list = { n: 0, get: () => null }, at = 0, first = 0, open = false, closing = false, playing = false, timer = 0, waited = 0, idle = 0, made = [], focusWas = null, then = null, sig = '', swiped = 0;
  const card = (i = at) => (list.n ? list.get(((i % list.n) + list.n) % list.n) : null);
  const canFull = () => !!(document.fullscreenEnabled && el.requestFullscreen);

  // the label: drawn again only when what it says has changed (a card's traits arrive with its picture)
  function label() {
    const c = card(), w = (c && words(c)) || {};
    const next = JSON.stringify([w, at, list.n]);
    if (next === sig) return;
    sig = next;
    const held = el.querySelector('.gv-label :focus')?.dataset.gv;
    const traits = w.traits === null ? '<div class="gv-traits wait" aria-hidden="true"><i></i><i></i><i></i><i></i></div>'
      : w.traits?.length ? `<dl class="gv-traits">${w.traits.map(([t, v]) => `<div><dt>${esc(t)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : '';
    $('.gv-label').innerHTML = `<p class="gv-kind">${esc(w.kind || '')}</p><h2 class="gv-name">${esc(w.name || '')}</h2>
      ${w.rank ? `<p class="gv-rank">${esc(w.rank)}${w.top ? `<span>${esc(w.top)}</span>` : ''}</p>` : ''}${traits}
      <div class="gv-sale">${w.price || `<span class="gv-none">${esc(w.status || 'Not for sale here')}</span>`}</div>
      <div class="gv-acts">${w.buy ? '<button class="btn" type="button" data-gv="buy">Buy</button>' : ''}<button class="btn ghost" type="button" data-gv="details">Details</button>${w.link ? '<button class="btn ghost" type="button" data-gv="copy">Copy link</button>' : ''}</div>`;
    if (held) el.querySelector(`.gv-label [data-gv="${held}"]`)?.focus({ preventScroll: true });
    $('.gv-count').textContent = list.n > 1 ? `${(at + 1).toLocaleString('en-US')} of ${list.n.toLocaleString('en-US')}` : '';
    el.setAttribute('aria-label', w.name ? `Viewer: ${w.name}` : 'Viewer');
  }
  // a card comes in over the one before it, which fades out under it; the ones a step away are asked for, so the next press finds its picture here
  function show(i) {
    if (!list.n) return;
    at = ((i % list.n) + list.n) % list.n;
    const c = card(), old = [...pic.children], f = document.createElement('div');
    f.className = 'gv-f'; f.innerHTML = artHtml(c);
    pic.append(f);
    for (const o of old) { o.classList.add('out'); setTimeout(() => o.remove(), 320); }
    want(c);
    if (list.n > 1) for (const d of [1, 2, -1]) want(card(at + d));
    label();
    for (const b of el.querySelectorAll('.gv-step')) b.hidden = list.n < 2;
    if (playing) arm();
  }
  // Play: the next card after a while, once its picture is here (a slow one is waited for, a few seconds at most, rather than shown as an empty frame)
  function arm() {
    clearTimeout(timer); waited = 0;
    bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = '';
    timer = setTimeout(step, SECS * 1000);
  }
  function step() {
    if (!playing || !open) return;
    const n = card(at + 1);
    if (n && !ready(n) && waited < 12) { waited++; want(n); timer = setTimeout(step, 400); return; }
    show(at + 1);
  }
  function play(on) {
    playing = !!on && list.n > 1;
    clearTimeout(timer);
    el.classList.toggle('playing', playing);
    const b = $('[data-gv="play"]');
    b.innerHTML = svg(playing ? 'pause' : 'play'); b.setAttribute('aria-pressed', String(playing)); b.setAttribute('aria-label', playing ? 'Pause' : 'Play: walk through the cards');
    if (playing) arm();
    wake();
  }
  // while it plays, the buttons step out of the picture's way until the pointer moves or a key is pressed
  function wake() { el.classList.remove('idle'); clearTimeout(idle); if (playing) idle = setTimeout(() => { if (playing && !el.querySelector('.gv-bar :focus-visible, .gv-acts :focus-visible')) el.classList.add('idle'); }, 2600); }

  function full() {
    if (!canFull()) return;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {}); else el.requestFullscreen().catch(() => {});
  }
  document.addEventListener('fullscreenchange', () => { const on = document.fullscreenElement === el, b = $('[data-gv="full"]'); b.innerHTML = svg(on ? 'small' : 'full'); b.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen'); });

  // closing: the step this added to the page's history is taken back first (so Back closes the viewer and nothing else), and what was asked for after it is done once it is.
  // Everything else on the page was put out of reach while it was open; only what this put out of reach is brought back (a card's page under it keeps the page behind it still).
  function shut() {
    if (!open) return;
    open = false; closing = false; play(false); clearTimeout(idle);
    if (document.fullscreenElement === el) document.exitFullscreen?.().catch(() => {});
    el.hidden = true; document.documentElement.classList.remove('gv-open');
    for (const n of made) n.inert = false;
    made = [];
    const c = card(), moved = at !== first, after = then;
    then = null; pic.replaceChildren(); sig = '';
    if (focusWas?.isConnected) focusWas.focus?.({ preventScroll: true });
    focusWas = null;
    if (after) after(c); else onClose(c, moved);
  }
  function close(after = null) {
    if (!open || closing) return;
    then = after;
    if (history.state?.gv) { closing = true; history.back(); } else shut();
  }
  addEventListener('popstate', () => { if (open && !history.state?.gv) shut(); });

  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-gv]'), k = b?.dataset.gv;
    if (!k) { if ((e.target === el || e.target.classList.contains('gv-stage')) && Date.now() - swiped > 400) close(); return; }
    if (k === 'prev') show(at - 1); else if (k === 'next') show(at + 1);
    else if (k === 'play') play(!playing);
    else if (k === 'full') full();
    else if (k === 'close') close();
    else if (k === 'details') close((c) => onDetails(c));
    else if (k === 'buy') close((c) => onBuy(c));
    else if (k === 'copy') { const w = words(card()) || {}; (navigator.clipboard?.writeText(w.link || '') || Promise.reject()).then(() => { b.textContent = 'Copied'; }, () => { b.textContent = 'Could not copy'; }).finally(() => setTimeout(() => { if (b.isConnected) b.textContent = 'Copy link'; }, 1600)); }
  });
  // keys, while it is open: before the page's own (a card's page under it has the same arrows)
  document.addEventListener('keydown', (e) => {
    if (!open || e.metaKey || e.ctrlKey || e.altKey) return;
    const onButton = !!e.target.closest?.('button, a');
    let did = true;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') show(at + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') show(at - 1);
    else if (e.key === 'Home') show(0); else if (e.key === 'End') show(list.n - 1);
    else if (e.key === ' ' && !onButton) play(!playing);
    else if ((e.key === 'f' || e.key === 'F') && !onButton) full();
    else did = false;
    if (did) e.preventDefault();
    e.stopPropagation();                                   // (nothing under it hears a key while it is open)
    wake();
  }, true);
  // a swipe across the picture: the next card, or the one before
  let down = null;
  el.addEventListener('pointerdown', (e) => { down = e.target.closest('.gv-stage') && !e.target.closest('button') ? { x: e.clientX, y: e.clientY, t: Date.now() } : null; wake(); });
  el.addEventListener('pointerup', (e) => {
    if (!down) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y, quick = Date.now() - down.t < 700;
    down = null;
    if (quick && list.n > 1 && Math.abs(dx) > 44 && Math.abs(dx) > 1.5 * Math.abs(dy)) { swiped = Date.now(); show(at + (dx < 0 ? 1 : -1)); }
  });
  el.addEventListener('pointercancel', () => { down = null; });
  el.addEventListener('pointermove', wake, { passive: true });
  document.addEventListener('visibilitychange', () => { if (!open || !playing) return; clearTimeout(timer); if (!document.hidden) arm(); });

  return {
    // `cards`: { n, get(i) }; `i`: the one to open on; `opts.play`: start walking through them at once
    open(cards, i = 0, opts = {}) {
      if (open || !cards?.n) return;
      list = cards; open = true; first = Math.max(0, Math.min(cards.n - 1, i)); sig = '';
      focusWas = document.activeElement;
      made = [...document.body.children].filter((n) => n !== el && !n.inert && !/^(SCRIPT|TEMPLATE|STYLE|LINK)$/.test(n.tagName));
      for (const n of made) n.inert = true;
      $('[data-gv="full"]').hidden = !canFull(); $('.gv-kf').hidden = !canFull();
      $('[data-gv="play"]').hidden = cards.n < 2;
      el.hidden = false; document.documentElement.classList.add('gv-open');
      el.classList.remove('idle');
      history.pushState({ gv: true }, '');
      show(first);
      el.focus({ preventScroll: true });
      if (opts.play) play(true);
    },
    close,
    isOpen: () => open,
    // a card's picture or words have arrived, or the page's prices have: the label is looked at again
    touch() { if (open) label(); },
  };
}
