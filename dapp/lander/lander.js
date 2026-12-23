// lander.js: the story under the front page's card. The scroll is its clock (scene.js draws it, player.js plays it),
// and its parts' words change with it. Its picture is loaded only when it is near the screen and the page itself has loaded.
import { MOVES, PARTS, labelOf } from '/lander/contracts.js?cb=1a8a564e';
import { LEAD, STILLS, T, clockAt } from '/lander/clock.js?cb=7cd1833f';

const WORKER = '/lander/worker.js?cb=c75debcd', PLAYER = '/lander/player.js?cb=795f774c';
const band = document.getElementById('how'), canvas = document.getElementById('ld-c');
const steps = band ? [...band.querySelectorAll('.ld-step')] : [];
const STILL = matchMedia('(prefers-reduced-motion: reduce)');

/* ---- the labels: "Soon", or a link once contracts.js has an address ---- */
for (const el of document.querySelectorAll('[data-part]')) {
  const part = PARTS[el.dataset.part];
  if (!part) continue;
  const { live, text, href } = labelOf(part);
  const chip = document.createElement(href ? 'a' : 'span');
  chip.className = 'ld-chip' + (live ? ' live' : ''); chip.dataset.part = el.dataset.part;
  if (href) { chip.href = href; if (/^https:/.test(href)) { chip.target = '_blank'; chip.rel = 'noopener noreferrer'; } }
  const word = document.createElement('i');
  word.textContent = text;
  if (href) chip.setAttribute('aria-label', `${part.name}: ${text}`);
  chip.append(word);
  const step = el.closest('.ld-step');
  el.replaceWith(chip);
  if (href && step && !step.querySelector('.ld-to')) {      // a part that has just gone live gets its way in, too
    const to = Object.assign(document.createElement('a'), { className: 'ld-to', href, textContent: `Open ${part.name} ` });
    to.append(Object.assign(document.createElement('span'), { textContent: '→', ariaHidden: 'true' }));
    if (chip.target) { to.target = chip.target; to.rel = chip.rel; }
    step.append(to);
  }
}

for (const a of document.querySelectorAll('a[data-move]')) a.href = MOVES[a.dataset.move];
const note = document.getElementById('ld-note');
if (note) { note.textContent = MOVES.note; note.hidden = !MOVES.note; }

/* ---- the picture ---- */
const root = document.documentElement, hero = document.querySelector('.hero');
const CARD_LINK = /^#(?:card=|(?:shield|earn)\/)/;      // the links that open the card, as front-route.js has them
const opened = () => root.classList.contains('hx-on');
let send = null, started = false, near = false, at = -1, on = -1;
const size = () => ({ width: canvas.clientWidth, height: canvas.clientHeight, ratio: devicePixelRatio || 1, narrow: canvas.clientWidth <= 820 });
function start() {
  if (started) return;
  started = true;
  const go = (post, surface, moved) => { send = post; canvas.classList.remove('wait'); post({ type: 'add', open: opened(), canvas: surface, drift: !!moved, still: STILL.matches, near, at, ...size() }, moved); };
  const here = () => import(PLAYER).then((m) => go((msg) => m.handle(msg), canvas)).catch(() => {});
  if (typeof Worker !== 'function' || !canvas.transferControlToOffscreen) return here();
  let worker = null, over = false;
  const fail = () => { if (over) return; over = true; clearTimeout(timer); worker?.terminate(); here(); };
  const timer = setTimeout(fail, 8000);
  try { worker = new Worker(WORKER, { type: 'module' }); } catch { return fail(); }
  worker.onerror = fail;
  worker.onmessage = (e) => {
    if (e.data !== 'ready' || over) return;
    over = true; clearTimeout(timer); worker.onerror = null;
    const surface = canvas.transferControlToOffscreen();
    go((msg, moved) => worker.postMessage(msg, moved || []), surface, [surface]);
  };
}

const whenLoaded = (f) => (document.readyState === 'complete' ? f() : addEventListener('load', f, { once: true }));

/* ---- the scroll ---- */
let queued = false;
function scrolled() {
  queued = false;
  // `lead` is how much of the section lies behind the first screen: its coins are already there, its words are not
  const box = band.getBoundingClientRect(), lead = Math.max(0, -parseFloat(getComputedStyle(band).marginTop) || 0), run = box.height - innerHeight - lead;
  if (!(run > 0)) return;
  const y = -box.top - lead, v = Math.min(1, Math.max(0, y / run)), k = y < -innerHeight * 0.3 ? -1 : Math.min(steps.length - 1, Math.floor(v * steps.length));
  if (k !== on) { on = k; steps.forEach((el, i) => { el.classList.toggle('on', i === k); el.classList.toggle('past', i < k); el.inert = i !== k; }); }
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
const PACE = 1.3, BACK = 0.75, HURRY = 0.45;             // seconds on the page for one on the clock: going down, going back up, and when a key is pressed again on the way
/** The v whose clock reads c: clockAt the other way round. */
const placeOf = (c) => { let a = 0, b = 1; for (let i = 0; i < 24; i++) { const m = (a + b) / 2; if (clockAt(m) < c) a = m; else b = m; } return b; };
const OWN_KEYS = 'input,textarea,select,[contenteditable],dialog,#hx,[role="dialog"],[role="menu"],[role="listbox"],[role="tab"],[role="tabpanel"],[role="radio"],[role="slider"]';
let aim = null;                                          // the stop a glide is on its way to: -1 the first screen, 0.. the parts, and one more for what follows the story
function onArrow(e) {
  const way = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!way || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || opened() || e.target.closest?.(OWN_KEYS) || document.querySelector('dialog[open]')) return;
  const box = band.getBoundingClientRect(), lead = Math.max(0, -parseFloat(getComputedStyle(band).marginTop) || 0), run = box.height - innerHeight - lead, n = steps.length;
  if (!(run > 0)) return;
  const y = -box.top - lead, here = halt && aim !== null ? aim : y < 0 ? -1 : y > run + 1 ? n : Math.min(n - 1, Math.floor(y / run * n)), next = here + way;
  if (next < -1 || next > n || (here === n && box.bottom < -2)) return;      // above the first screen, or well past the story: the page scrolls as it always does
  if (here === -1 && way < 0) return;
  e.preventDefault();
  if (e.repeat && halt) return;                          // a key held down goes on once it has arrived
  // where the page is, as a moment on the clock, and back. The way to the first part and the way out after the last are time on it, too
  const start = box.top + scrollY + lead, out = innerHeight;
  const when = (top) => { const d = top - start; return d < 0 ? LEAD * d / start : d > run ? T + LEAD * (d - run) / out : clockAt(d / run); };
  const where = (c) => start + (c < 0 ? c / LEAD * start : c > T ? run + (c - T) / LEAD * out : placeOf(c) * run);
  const from = when(scrollY), to = next < 0 ? -LEAD : next === n ? T + LEAD : STILLS[next];
  const rate = halt ? HURRY : way > 0 ? PACE : BACK;
  aim = next;
  glide((u) => where(from + (to - from) * u), Math.max(1200, Math.abs(to - from) * rate * 1000), even);
}

if (band && canvas && steps.length) {
  if (hero) new ResizeObserver(() => { band.style.setProperty('--hero-h', `${hero.offsetHeight}px`); onScroll(); }).observe(hero);
  // the card opens in the coins' place, and Back shuts it. Whatever opened it, the coins turn away
  let was = opened();
  new MutationObserver(() => {
    const now = opened();
    if (now === was) return;
    was = now; send?.({ open: now });
    if (now) { root.classList.add('hx-turn'); setTimeout(() => root.classList.remove('hx-turn'), 1100); }
  }).observe(root, { attributes: true, attributeFilter: ['class'] });
  // How it works: down to the start of the story's first part, where its coin faces the reader
  document.getElementById('hero-how')?.addEventListener('click', () => {
    const lead = Math.max(0, -parseFloat(getComputedStyle(band).marginTop) || 0);
    aim = 0;
    const from = scrollY, top = band.getBoundingClientRect().top + scrollY + lead + 1;
    glide((u) => from + (top - from) * u, 2000);
  });
  document.getElementById('hero-x')?.addEventListener('click', () => {
    root.classList.remove('hx-on');
    if (CARD_LINK.test(location.hash)) history.replaceState(history.state, '', location.pathname + location.search);
    hero.querySelector('.hero-go .btn')?.focus({ preventScroll: true });
  });
  // coming home from one of the app's sections is coming back to the first screen
  let sec = root.dataset.sec || '';
  document.addEventListener('tacit:sec', () => { const now = root.dataset.sec || ''; if (sec && !now && !CARD_LINK.test(location.hash)) root.classList.remove('hx-on'); sec = now; });
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('keydown', onArrow);
  addEventListener('resize', onScroll);
  new ResizeObserver(() => { if (canvas.clientWidth) send?.({ type: 'size', ...size() }); onScroll(); }).observe(canvas);
  new IntersectionObserver(([e]) => { near = e.isIntersecting; if (near) whenLoaded(start); send?.({ near }); onScroll(); }, { rootMargin: '400px 0px' }).observe(band);
  scrolled();
}
