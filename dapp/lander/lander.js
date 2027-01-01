// lander.js: the story under the front page's card. The scroll is its clock (scene.js draws it, player.js plays it),
// and its parts' words change with it. Its picture is loaded only when it is near the screen: at once where it is drawn off the page's own
// thread (the first screen's coins are part of it, and the page is not held up), and after the page has loaded where it is not.
import { LEAD, STILLS, T, clockAt } from '/lander/clock.js?cb=223362fc';

const WORKER_URL = '/lander/worker.js?cb=2af922a0', PLAYER = '/lander/player.js?cb=b31faf32';
const band = document.getElementById('how');
let canvas = document.getElementById('ld-c'), fit = null;       // the canvas is given away to the worker: if that fails, a fresh one takes its place (start)
const steps = band ? [...band.querySelectorAll('.ld-step')] : [];
const STILL = matchMedia('(prefers-reduced-motion: reduce)'), DAY = matchMedia('(prefers-color-scheme: light)');

/* ---- the picture ---- */
const root = document.documentElement, hero = document.querySelector('.hero');
const CARD_LINK = /^#(?:card=|(?:shield|earn)\/)/;      // the links that open the card, as front-route.js has them
const opened = () => root.classList.contains('hx-on');
let send = null, started = false, near = false, at = -1, on = -2;
const words = band?.querySelector('.ld-steps'), first = hero?.querySelector('.hero-t');
let head = 0;                                                    // where the first screen's words begin, down from the top of the picture (kept while the card stands in their place)
/** The canvas, and where the words begin and end on it: the picture takes the room they leave (scene.js). Under the top menu they have not yet moved over for the side one. */
const size = () => {
  const c = canvas.getBoundingClientRect(), w = words.getBoundingClientRect(), over = root.dataset.menu === 'top' && innerWidth >= 960 ? 110 : 0;
  if (first?.offsetParent) head = Math.round(first.getBoundingClientRect().top - band.getBoundingClientRect().top);
  // (past .38 of the height the three have all the room they want, wherever the words are)
  return { width: canvas.clientWidth, height: canvas.clientHeight, ratio: devicePixelRatio || 1, narrow: canvas.clientWidth <= 820, top: Math.round(w.top - c.top), right: Math.round(w.right - c.left) + over,
    head: Math.min(head || Infinity, Math.round(canvas.clientHeight * 0.38)) };
};
/** Where the worker starts from. The front page is cross-origin isolated, and such a page may only start a worker that is sent with an embedder policy of its own, which this file
 *  is not: Chrome refused it, and the picture was drawn on the page's thread. A worker started from a blob has the page's policy, and what it imports is an ordinary load. */
const from = (url) => (self.crossOriginIsolated ? URL.createObjectURL(new Blob([`import ${JSON.stringify(new URL(url, location.href).href)};`], { type: 'text/javascript' })) : url);
function start() {
  if (started) return;
  started = true;
  const go = (post, surface, moved) => { send = post; canvas.classList.remove('wait'); post({ type: 'add', open: opened(), canvas: surface, drift: !!moved, still: STILL.matches, light: DAY.matches, near, at, ...size() }, moved); };
  const here = () => whenLoaded(() => import(PLAYER).then((m) => go((msg) => m.handle(msg), canvas)).catch(() => {}));
  if (typeof Worker !== 'function' || !canvas.transferControlToOffscreen) return here();
  // The worker is given the canvas at once, not when it says it is ready: the page is busy starting the app just then, and the coins would wait for it.
  // What is sent before the worker has loaded waits there for it. If it never loads, the canvas went with it: a fresh one is drawn on the page.
  let worker = null, over = false, given = false;
  const fail = () => {
    if (over) return;
    over = true; clearTimeout(timer); worker?.terminate(); send = null;
    if (given) { const fresh = canvas.cloneNode(false); fit?.unobserve(canvas); canvas.replaceWith(fresh); canvas = fresh; fit?.observe(canvas); }
    here();
  };
  const timer = setTimeout(fail, 8000);
  try {
    worker = new Worker(from(WORKER_URL), { type: 'module' });
    worker.onerror = fail;
    worker.onmessage = (e) => { if (e.data === 'ready' && !over) { over = true; clearTimeout(timer); worker.onerror = null; } };
    const surface = canvas.transferControlToOffscreen();
    given = true;
    go((msg, moved) => worker.postMessage(msg, moved || []), surface, [surface]);
  } catch { fail(); }
}

DAY.addEventListener('change', () => send?.({ light: DAY.matches }));

function whenLoaded(f) { if (document.readyState === 'complete') f(); else addEventListener('load', f, { once: true }); }

/* ---- the scroll ---- */
let queued = false;
function scrolled() {
  queued = false;
  // `lead` is how much of the section lies behind the first screen: its coins are already there, its words are not
  const box = band.getBoundingClientRect(), lead = Math.max(0, -parseFloat(getComputedStyle(band).marginTop) || 0), run = box.height - innerHeight - lead;
  if (!(run > 0)) return;
  const y = -box.top - lead, v = Math.min(1, Math.max(0, y / run)), k = y < -innerHeight * 0.3 ? -1 : Math.min(steps.length - 1, Math.floor(v * steps.length));
  if (k !== on) { on = k; steps.forEach((el, i) => { el.classList.toggle('on', i === k); el.classList.toggle('past', i < k); for (const a of el.querySelectorAll('a')) a.tabIndex = i === k ? 0 : -1; }); }      // its words stay for a screen reader; only the part on show takes the keys
  root.classList.toggle('ld-on', y > -lead && y < run);       // the page's glyph field holds still meanwhile (glyphs.js)
  // 0..1 through the parts; below 0 on the way to the first, above 1 while the section leaves (the clock is player.js's)
  const p = y < 0 ? -Math.min(1, -y / (lead || innerHeight)) : y > run ? 1 + Math.min(1, (y - run) / innerHeight) : v;
  if (Math.abs(p - at) > 0.00005) { at = p; send?.({ at }); }
}
const onScroll = () => { if (!queued) { queued = true; requestAnimationFrame(scrolled); } };

/** Takes the page along `path` (0..1 of the way -> where the page is), slow to start and slow to stop. The reader's own scroll, touch or key ends it. */
let halt = null;
const soft = (u) => (0.5 - Math.cos(Math.PI * u) / 2);
/** An even pace with a soft start and a soft stop, a fifth of the time each. Sent on while still moving, it does not start again from standing. */
const even = (u, going) => { const r = 0.2, h = going ? 0 : r, k = 1 / (1 - (r + h) / 2); return k * (u < h ? u * u / (2 * h) : u <= 1 - r ? u - h / 2 : 1 - r - h / 2 + r / 2 - (1 - u) ** 2 / (2 * r)); };
function glide(path, ms, pace = soft) {
  const going = !!halt;
  halt?.();
  if (STILL.matches) return scrollTo({ top: path(1), behavior: 'instant' });
  const stop = new AbortController(), end = () => { live = false; halt = null; stop.abort(); };
  let live = true, t0 = 0;
  halt = end;
  for (const k of ['wheel', 'touchstart', 'pointerdown', 'keydown']) addEventListener(k, (e) => { if (!e.defaultPrevented) end(); }, { passive: true, signal: stop.signal });
  const step = (t) => {
    if (!live) return;
    t0 ||= t;
    const u = Math.min(1, (t - t0) / ms);
    scrollTo({ top: path(pace(u, going)), behavior: 'instant' });
    if (u < 1) requestAnimationFrame(step); else end();
  };
  requestAnimationFrame(step);
}

/* ---- the up and down keys: a part at a time, played as the story's own clock runs ---- */
const PACE = 0.62, BACK = 0.42, HURRY = 0.28;             // seconds on the page for one on the clock: going down, going back up, and when a key is pressed again on the way
/** The v whose clock reads c: clockAt the other way round. */
const placeOf = (c) => { let a = 0, b = 1; for (let i = 0; i < 24; i++) { const m = (a + b) / 2; if (clockAt(m) < c) a = m; else b = m; } return b; };
const OWN_KEYS = 'details[open],#tacit-sidebar,input,textarea,select,[contenteditable],dialog,#hx,[role="dialog"],[role="menu"],[role="listbox"],[role="tab"],[role="tabpanel"],[role="radio"],[role="slider"]';
let aim = null;                                          // the stop a glide is on its way to: -1 the first screen, 0.. the parts, and one more for what follows the story
function onArrow(e) {
  const way = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!way || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || opened() || e.target.closest?.(OWN_KEYS) || document.querySelector('dialog[open]')) return;
  const box = band.getBoundingClientRect(), lead = Math.max(0, -parseFloat(getComputedStyle(band).marginTop) || 0), run = box.height - innerHeight - lead, n = steps.length;
  if (!(run > 0)) return;
  const y = -box.top - lead, here = halt && aim !== null ? aim : y < 0 ? -1 : y > run + 1 ? n : Math.min(n - 1, Math.floor(y / run * n)), next = here + way;
  if (next < -1 || next > n || (here === n && box.bottom < -2)) return;      // above the first screen, or well past the story: the page scrolls as it always does
  if (here === -1 && way < 0 || (!lead && Math.min(here, next) < 0)) return;      // nothing before it, or the holder's own page stands between: that is read, not skipped
  e.preventDefault();
  if (e.repeat && halt) return;                          // a key held down goes on once it has arrived
  // where the page is, as a moment on the clock, and back. The way to the first part and the way out after the last are time on it, too
  const start = box.top + scrollY + lead, out = innerHeight;
  const when = (top) => { const d = top - start; return d < 0 ? LEAD * d / start : d > run ? T + LEAD * (d - run) / out : clockAt(d / run); };
  const where = (c) => start + (c < 0 ? c / LEAD * start : c > T ? run + (c - T) / LEAD * out : placeOf(c) * run);
  const from = when(scrollY), to = next < 0 ? -LEAD : next === n ? T + LEAD : STILLS[next];
  const rate = halt ? HURRY : way > 0 ? PACE : BACK;
  aim = next;
  glide((u) => where(from + (to - from) * u), Math.max(650, Math.abs(to - from) * rate * 1000), even);
}

if (band && canvas && steps.length) {
  if (hero) new ResizeObserver(() => { band.style.setProperty('--hero-h', `${hero.offsetHeight}px`); onScroll(); }).observe(hero);
  // the card opens in the coins' place, and Back shuts it. Whatever opened it, the coins turn away
  const card = document.getElementById('hx');
  let was = opened();
  new MutationObserver(() => {
    const now = opened();
    if (now === was) return;
    was = now; send?.({ open: now });
    if (!now) return;
    root.classList.add('hx-turn'); setTimeout(() => root.classList.remove('hx-turn'), 1100);
    // the keys go to the card with the reader, unless something in it has them already
    if (card && !card.contains(document.activeElement)) { card.tabIndex = -1; card.focus({ preventScroll: true }); }
  }).observe(root, { attributes: true, attributeFilter: ['class'] });
  // How it works: down to the start of the story's first part, where its coin faces the reader
  document.getElementById('hero-how')?.addEventListener('click', () => {
    const lead = Math.max(0, -parseFloat(getComputedStyle(band).marginTop) || 0);
    aim = 0;
    const from = scrollY, top = band.getBoundingClientRect().top + scrollY + lead + 1;
    glide((u) => from + (top - from) * u, 1100);
  });
  const shut = () => {
    root.classList.remove('hx-on');
    if (CARD_LINK.test(location.hash)) history.replaceState(history.state, '', location.pathname + location.search);
    hero.querySelector('.hero-go .btn')?.focus({ preventScroll: true });
  };
  // Go private is a step of its own in the history, so the browser's Back shuts the card and does not leave the site (and front-route.js opens it again on a reload)
  let mine = !!history.state?.hx;                        // the step the page is on is that one: only leaving it shuts the card, which a link may have opened as well
  for (const b of hero?.querySelectorAll('.hero-go [data-hx]') || []) b.addEventListener('click', () => { if (!history.state?.hx) history.pushState({ hx: 1 }, ''); mine = true; });
  const back = () => (history.state?.hx ? history.back() : shut());
  addEventListener('popstate', () => {
    const top = /^\/(?:swap\/?)?$/.test(location.pathname) && !location.hash, now = !!history.state?.hx;
    if (top && now) root.classList.add('hx-on'); else if (top && mine && opened()) shut();
    if (top) mine = now;
  });
  document.getElementById('hero-x')?.addEventListener('click', back);
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !opened() || !(e.target === document.body || hero.contains(e.target)) || e.target.matches?.('input,textarea') || document.querySelector('dialog[open],#hx [aria-expanded="true"],#hx details[open]')) return;
    back();
  });
  // coming home from one of the app's sections is coming back to the first screen
  let sec = root.dataset.sec || '';
  document.addEventListener('tacit:sec', () => { const now = root.dataset.sec || ''; if (sec && !now && !CARD_LINK.test(location.hash)) root.classList.remove('hx-on'); sec = now; });
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('keydown', onArrow);
  addEventListener('resize', onScroll);
  // the words too: the picture is there before their fonts are, and they say where it may be
  fit = new ResizeObserver(() => { if (canvas.clientWidth) send?.({ type: 'size', ...size() }); onScroll(); });
  fit.observe(canvas); fit.observe(words); if (first) fit.observe(first);
  new IntersectionObserver((es) => { near = es.at(-1).isIntersecting; if (near) start(); send?.({ near }); onScroll(); }, { rootMargin: '400px 0px' }).observe(band);
  scrolled();
  // A page opened on the story (its first screen is part of it) starts the picture now. The watcher above says so only once the page has had
  // a turn to draw, and the app's own script runs before that.
  const box = band.getBoundingClientRect();
  if (box.height > 0 && box.top < innerHeight + 400 && box.bottom > -400) { near = true; start(); }
}
