// menu.js: the front page's menu. At the top of the page it is the bar across the header; once the reader scrolls, the bar fades where it is
// and the side menu (chrome.js's) appears where it stands. At the top again, the other way. Every other page and view has the side menu alone.
// The state is <html data-menu="top">, set before the first paint by front-route.js; sidebar.css and the page's own styles draw it.
const root = document.documentElement, bar = document.querySelector('header.top'), main = document.querySelector('main'), art = document.getElementById('ld-c');
const DESK = matchMedia('(min-width: 960px)'), STILL = matchMedia('(prefers-reduced-motion: reduce)');
const DOWN = 14, UP = 4, MS = 520, EASE = 'cubic-bezier(.3, .7, .2, 1)';
// (opened on /#portfolio the view is marked a moment after this runs, by front/main.js: until it is, the address says it, as front-route.js read it before the
// first paint and kept the side menu's place. Without this the page went to the top menu and back, twice across the window, in its first quarter second.)
let opening = location.pathname === '/' && location.hash === '#portfolio' && !root.dataset.view;
const plain = () => {
  if (opening && (root.dataset.view || location.hash !== '#portfolio')) opening = false;
  return !opening && /^\/(?:swap\/?)?$/.test(location.pathname) && !root.matches('[data-page], [data-view], [data-sec]');
};
const set = (top) => { if (top) root.dataset.menu = 'top'; else delete root.dataset.menu; };
const home = bar?.querySelector('.sn > a[href="/"]'), mark = () => { if (home && home.hasAttribute('aria-current') !== plain()) { if (plain()) home.setAttribute('aria-current', 'page'); else home.removeAttribute('aria-current'); } };
let goal = root.dataset.menu === 'top', runs = [];

function turn(top, moving) {
  goal = top;
  const old = runs; runs = [];
  for (const a of old) a.cancel();
  const menu = document.getElementById('tacit-sidebar');
  if (!moving || !menu || !DESK.matches || STILL.matches || document.hidden) return set(top);
  // where the page's words and the header's buttons stand under each menu
  const read = () => [main.getBoundingClientRect().left, bar.getBoundingClientRect().right];
  set(false); const side = read(), rest = getComputedStyle(menu).transform;
  set(true); const over = read(), dx = side[0] - over[0], dr = side[1] - over[1];
  // both ways are played with the bar's layout, forwards or backwards; the side menu's is taken up once it has all come to rest there
  const play = (el, frames, opts = {}) => { if (!el) return; const a = el.animate(top ? [...frames].reverse() : frames, { duration: MS, easing: EASE, fill: 'both', ...opts }); runs.push(a); return a; };
  const move = (x) => [{ transform: 'translateX(0)' }, { transform: `translateX(${x}px)` }];
  play(art, move(-dx));      // the words make room; the picture stays where it is
  for (const el of bar.querySelectorAll('.top-r > :not(.sn), .sn > .sa')) play(el, move(dr));
  for (const el of bar.querySelectorAll('.brand, .sn > :not(.sa)')) play(el, [{ opacity: 1 }, { opacity: 0 }], { duration: 240, delay: top ? MS - 240 : 0, easing: 'ease' });
  play(menu, [{ opacity: 0, visibility: 'visible', transform: rest }, { opacity: 1, visibility: 'visible', transform: rest }], { duration: top ? 240 : 380, easing: 'ease' });
  if (!top) [...menu.querySelectorAll('.ts-tick, .ts-group > *')].forEach((el, i) => play(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: 40 + i * 22, easing: 'ease' }));
  const mine = runs, last = play(main, move(dx));
  last.onfinish = () => { if (runs !== mine) return; set(top); runs = []; for (const a of mine) a.cancel(); };
}

function sync(moving) {
  const top = plain() && scrollY < (goal ? DOWN : UP);
  if (top !== goal) turn(top, moving);
}
if (bar && main) {
  let queued = false;
  addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; sync(true); }); } }, { passive: true });
  new MutationObserver(() => { mark(); if (!plain() && (goal || runs.length)) turn(false, false); else sync(false); }).observe(root, { attributes: true, attributeFilter: ['data-page', 'data-view', 'data-sec'] });
  mark();
  // (in the frame to come, which lays the page out anyway: asked for now, where the page is scrolled to would have it laid out once more in the middle of its start)
  requestAnimationFrame(() => sync(false));
  // (the view never came: the page is the front page after all)
  if (opening) addEventListener('load', () => setTimeout(() => { if (opening) { opening = false; mark(); sync(false); } }, 4000), { once: true });
}
