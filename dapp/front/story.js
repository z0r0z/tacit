// The front page's "what is coming" bands, told with the scroll: Starfish, the V2 bridge pool,
// and Taxis. Each band is a tall box with a picture that stays put (position: sticky) while its words pass; how far through the box the reader is (0 to 1) is the
// picture's clock, so it runs forward as they scroll down and back as they scroll up, and stands still with the page. Under reduced motion the pictures show
// their last frame and nothing moves.

const STILL = matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const ease = (t) => t * t * (3 - 2 * t);
const lerp = (a, b, t) => a + (b - a) * t;
const seg = (p, a, b) => ease(clamp((p - a) / (b - a)));          // 0 before a, 1 after b, eased between

/** How far through a band the reader is: 0 when its top meets the middle of the window, 1 when its bottom does. */
const through = (band) => {
  const r = band.getBoundingClientRect(), line = innerHeight / 2;
  return clamp((line - r.top) / Math.max(1, r.height));
};

/** Runs a band's picture: `draw(p)` is given the clock whenever it moves and the band is near the screen. */
function run(band, draw) {
  if (!band) return;
  if (STILL) { draw(1); band.dataset.still = ''; return; }
  let near = false, last = -1, raf = 0;
  const tick = () => { raf = 0; if (!near) return; const p = Math.round(through(band) * 1000) / 1000; if (p !== last) { last = p; draw(p); band.style.setProperty('--p', p); } };
  const ask = () => { if (!raf) raf = requestAnimationFrame(tick); };
  new IntersectionObserver((es) => { near = es.some((e) => e.isIntersecting); if (near) ask(); }, { rootMargin: '200px 0px' }).observe(band);
  addEventListener('scroll', ask, { passive: true });
  addEventListener('resize', ask);
  draw(through(band));
}

/** Which of a band's parts is the one being read: the one the middle of the window is in. */
function parts(band) {
  const list = [...band.querySelectorAll('[data-step]')];
  return (p) => { const k = Math.min(list.length - 1, Math.floor(p * list.length * 0.999)); list.forEach((el, i) => el.toggleAttribute('data-on', i === k)); };
}

/* ---- the V2 bridge pool ---- */
// Two chains, one on each side, and the privacy layer between them. One: an Ethereum coin and a Bitcoin coin go into the layer and become sealed notes.
// Two: the two notes swap places in one move, both or neither. Three: each leaves on the other's chain, as a coin there.
function bridge(root) {
  const $ = (s) => root.querySelector(s);
  const el = { cE: $('#v2-ce'), cB: $('#v2-cb'), nE: $('#v2-ne'), nB: $('#v2-nb'), xE: $('#v2-xe'), xB: $('#v2-xb'), layer: $('#v2-layer'), both: $('#v2-both') };
  const at = (e, x, y, o) => { if (e) { e.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`); e.style.opacity = o.toFixed(3); } };
  return (p) => {
    const a = seg(p, 0.03, 0.27), b = seg(p, 0.38, 0.62), c = seg(p, 0.72, 0.95), seal = seg(p, 0.24, 0.3), out = seg(p, 0.9, 0.96), arc = Math.sin(Math.PI * b) * 46;
    at(el.cE, lerp(130, 360, a), 230, 1 - seal);
    at(el.cB, lerp(670, 440, a), 230, 1 - seal);
    at(el.nE, 360 + 80 * b + 230 * c, 230 - arc, seal * (1 - out));
    at(el.nB, 440 - 80 * b - 230 * c, 230 + arc, seal * (1 - out));
    at(el.xE, 670, 230, out);
    at(el.xB, 130, 230, out);
    if (el.layer) el.layer.style.opacity = String(0.35 + 0.65 * Math.max(seg(p, 0.1, 0.3) * (1 - seg(p, 0.8, 1)), b * (1 - c)));
    if (el.both) el.both.style.opacity = String(seg(p, 0.5, 0.58) * (1 - seg(p, 0.66, 0.74)));
  };
}

/* ---- Taxis: one Bitcoin output, and everything that can open it ---- */
// The mark's seven curves start as one straight line (one output) and unfold into the braid as the reader goes on, then breathe a little.
const BRAID = [[16, -23, 58, 18], [16.5, -17, 52, 17.5], [17, -11, 46, 17], [17.5, -5, 40, 16.5], [18, 1, 34, 16], [18.5, 7, 28, 15.5], [19, 13, 22, 15]];
function braid(root) {
  const paths = [...root.querySelectorAll('#tx-mark path')], flat = 17.5;
  return (p) => {
    const k = seg(p, 0.08, 0.7), breathe = STILL ? 0 : Math.sin(p * 18) * 0.6 * seg(p, 0.7, 0.8);
    paths.forEach((el, i) => {
      const [y0, c1, c2, y1] = BRAID[i];
      const f = (v) => lerp(flat, v, k);
      el.setAttribute('d', `M1 ${f(y0).toFixed(2)} C10 ${(f(c1) + breathe * (i - 3)).toFixed(2)}, 28 ${(f(c2) - breathe * (i - 3)).toFixed(2)}, 37 ${f(y1).toFixed(2)}`);
      el.style.opacity = String(0.35 + 0.65 * seg(p, 0.02 + i * 0.03, 0.2 + i * 0.03));
    });
    const out = root.querySelector('#tx-proof'); if (out) out.style.opacity = String(seg(p, 0.55, 0.75));
    const lock = root.querySelector('#tx-lock'); if (lock) lock.style.opacity = String(1 - seg(p, 0.6, 0.78));
    const open = root.querySelector('#tx-open'); if (open) open.style.opacity = String(seg(p, 0.6, 0.78));
  };
}

/* ---- Starfish: the Starfish page's own animated starfish, loaded from /starfish/ only when the band is near ---- */
let starfish = null;
function starfishArt(band) {
  if (!band) return;
  const load = () => (starfish ||= import('/starfish/glyphs.js'));
  if (!('IntersectionObserver' in window)) { load(); return; }
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); load(); } }, { rootMargin: '900px 0px' });
  io.observe(band);
}

export function mountStory() {
  const root = document.getElementById('how');
  if (!root) return;
  const sf = root.querySelector('.sfb');
  if (sf) { starfishArt(sf); const mark = parts(sf); run(sf, mark); }
  for (const [sel, make] of [['.v2b', bridge], ['.txb', braid]]) {
    const band = root.querySelector(sel);
    if (!band) continue;
    const mark = parts(band), draw = make(band);
    run(band, (p) => { draw(p); mark(p); });
  }
}
