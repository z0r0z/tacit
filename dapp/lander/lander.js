// lander.js: the story under the front page's card. The scroll is its clock (scene.js draws it, player.js plays it),
// and its parts' words change with it. Its picture is loaded only when it is near the screen and the page itself has loaded.
import { MOVES, PARTS, labelOf } from '/lander/contracts.js?cb=4c9a1bc3';

const WORKER = '/lander/worker.js?cb=011d5af9', PLAYER = '/lander/player.js?cb=1c2aa305';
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
  chip.append(part.name, word);
  el.replaceWith(chip);
}

for (const a of document.querySelectorAll('a[data-move]')) a.href = MOVES[a.dataset.move];
const note = document.getElementById('ld-note');
if (note) { note.textContent = MOVES.note; note.hidden = !MOVES.note; }

/* ---- the picture ---- */
let send = null, started = false, near = false, at = -1, on = -1;
const size = () => ({ width: canvas.clientWidth, height: canvas.clientHeight, ratio: devicePixelRatio || 1, narrow: canvas.clientWidth <= 820 });
function start() {
  if (started) return;
  started = true;
  const go = (post, surface, moved) => { send = post; post({ type: 'add', canvas: surface, drift: !!moved, still: STILL.matches, near, at, ...size() }, moved); };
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
  const box = band.getBoundingClientRect(), run = box.height - innerHeight;
  if (!(run > 0)) return;
  const v = Math.min(1, Math.max(0, -box.top / run)), k = Math.min(steps.length - 1, Math.floor(v * steps.length));
  if (k !== on) { on = k; steps.forEach((el, i) => { el.classList.toggle('on', i === k); el.classList.toggle('past', i < k); el.inert = i !== k; }); }
  // 0..1 through the parts; below 0 while the section is still coming up, above 1 while it leaves (the clock is player.js's)
  const p = box.top > 0 ? -Math.min(1, box.top / innerHeight) : box.top < -run ? 1 + Math.min(1, (-box.top - run) / innerHeight) : v;
  if (Math.abs(p - at) > 0.00005) { at = p; send?.({ at }); }
}
const onScroll = () => { if (!queued) { queued = true; requestAnimationFrame(scrolled); } };

if (band && canvas && steps.length) {
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', onScroll);
  new ResizeObserver(() => { if (canvas.clientWidth) send?.({ type: 'size', ...size() }); onScroll(); }).observe(canvas);
  new IntersectionObserver(([e]) => { near = e.isIntersecting; if (near) whenLoaded(start); send?.({ near }); onScroll(); }, { rootMargin: '400px 0px' }).observe(band);
  scrolled();
}
