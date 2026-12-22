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

/* ---- Starfish: a pool, the notes that seal into it, the fees that make it grow, and the arm it regrows ---- */
const POOL_LEN = 943, ARM = 118;
function pool(root) {
  const $ = (s) => root.querySelector(s);
  const ring = $('#sf-ring'), notes = [...root.querySelectorAll('#sf-notes rect')], drops = [...root.querySelectorAll('#sf-drops circle')], arms = [...root.querySelectorAll('#sf-star line')], val = $('#sf-val'), neu = $('#sf-new');
  const frac = (x) => x - Math.floor(x);
  return (p) => {
    const s1 = seg(p, 0.02, 0.3), s2 = seg(p, 0.36, 0.62), s3 = seg(p, 0.7, 0.96), fall = clamp((p - 0.36) / 0.3);
    ring.style.strokeDashoffset = String(POOL_LEN * (1 - s1));
    ring.style.strokeWidth = String(4 + 5 * Math.sin(Math.PI * clamp(s2 * 2 - 0.2)) * (p < 0.7 ? 1 : 0));
    notes.forEach((n, i) => {
      const a = (i * 60 + 20) * Math.PI / 180, t = seg(p, 0.02 + i * 0.015, 0.26 + i * 0.01), r = lerp(300, 30, t);
      n.setAttribute('transform', `translate(${(400 + r * Math.cos(a)).toFixed(1)} ${(230 + r * Math.sin(a) * 0.62).toFixed(1)})`);
      n.style.opacity = String(t <= 0 ? 0 : 0.95 * (1 - seg(p, 0.26, 0.32)));
    });
    drops.forEach((d, i) => {
      const u = frac(fall * 2.6 + i / drops.length), live = p > 0.36 && p < 0.7;
      d.setAttribute('cy', (40 + 170 * u).toFixed(1));
      d.style.opacity = String(live ? 0.9 * Math.sin(Math.PI * u) : 0);
    });
    arms.forEach((l, i) => {
      const a = (-90 + i * 72) * Math.PI / 180;
      const len = i === 0 ? ARM * (1 - 0.82 * seg(p, 0.7, 0.8) + 0.82 * seg(p, 0.8, 0.95)) : ARM;
      l.setAttribute('x1', '400'); l.setAttribute('y1', '230');
      l.setAttribute('x2', (400 + len * Math.cos(a)).toFixed(1)); l.setAttribute('y2', (230 + len * Math.sin(a)).toFixed(1));
      l.style.opacity = String(seg(p, 0.24, 0.34));
      l.style.stroke = i === 0 && p > 0.8 ? '#f7931a' : '#3aa66a';
    });
    if (val) val.style.opacity = String(seg(p, 0.44, 0.52) * (1 - seg(p, 0.68, 0.72)));
    if (neu) neu.style.opacity = String(seg(p, 0.86, 0.94));
  };
}

export function mountStory() {
  const root = document.getElementById('how');
  if (!root) return;
  for (const [sel, make] of [['.sfb', pool], ['.v2b', bridge], ['.txb', braid]]) {
    const band = root.querySelector(sel);
    if (!band) continue;
    const mark = parts(band), draw = make(band);
    run(band, (p) => { draw(p); mark(p); });
  }
}
