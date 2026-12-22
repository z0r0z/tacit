// side-glyphs.js: a trail of small cipher glyphs beside the side menu's words. It rests at the page you are on and runs to whatever is under the
// pointer or has the keyboard's focus. It is drawn only while it moves; under reduced motion it is simply there.
const RAMP = ".,:;'-+/|!*=%#&$@", W = 7, H = 11, STEPS = 12;
const mixed = (a, b, v) => a + (b - a) * v;

export function sideGlyphs({ sidebar, nav, calm, signal }) {
  const canvas = Object.assign(document.createElement('canvas'), { className: 'ts-trail' }), ctx = canvas.getContext('2d');
  canvas.setAttribute('aria-hidden', 'true');
  sidebar.prepend(canvas);
  let w = 0, h = 0, now = null, over = null, raf = 0, last = 0, ink = [], warm = [];
  const seed = (c, r) => { const n = Math.sin(c * 127.1 + r * 311.7) * 43758.5453; return n - Math.floor(n); };
  // where the trail belongs for a row: from the end of its word to the menu's edge; on the narrow rail, round its icon
  function place(row) {
    if (!row) return null;
    const box = canvas.getBoundingClientRect(), r = row.getBoundingClientRect(), port = nav.getBoundingClientRect(), y = r.top + r.height / 2;
    const rail = document.documentElement.dataset.sidebar === 'icon', word = row.querySelector('span').getBoundingClientRect();
    return { y: y - box.top, from: (rail ? r.left : word.right + 9) - box.left, to: (rail ? r.left + r.width : r.right) - box.left, a: y < port.top || y > port.bottom ? 0 : row === over ? 1 : 0.72 };
  }
  const goal = () => place(over || nav.querySelector('a[aria-current]'));
  function draw() {
    ctx.clearRect(0, 0, w, h);
    if (!now || now.a < 0.03) return;
    const r0 = Math.floor((now.y - 17) / H), r1 = Math.ceil((now.y + 17) / H), len = Math.max(1, now.to - now.from);
    for (let r = r0; r <= r1; r++) for (let c = Math.ceil(now.from / W); c * W < now.to; c++) {
      const u = (c * W - now.from) / len, v = Math.abs((r + 0.5) * H - now.y) / 17;
      const light = now.a * (1 - u) ** 1.15 * Math.max(0, 1 - v * v) * (0.55 + 0.45 * seed(c, r));
      if (light < 0.07) continue;
      ctx.fillStyle = (u < 0.3 ? warm : ink)[Math.min(STEPS - 1, Math.floor(light * STEPS))];
      ctx.fillText(RAMP[Math.min(RAMP.length - 1, Math.floor(light * RAMP.length))], c * W, (r + 0.5) * H);
    }
  }
  function frame(ms) {
    raf = 0;
    const end = goal(), k = calm.matches || !now ? 1 : 1 - Math.exp(-Math.min(0.05, last ? (ms - last) / 1000 : 0.016) * 15);
    last = ms;
    const to = end || (now && { ...now, a: 0 });
    if (!to) return;
    now = now ? Object.fromEntries(Object.keys(to).map((key) => [key, mixed(now[key], to[key], k)])) : { ...to };
    const far = Math.abs(now.y - to.y) + Math.abs(now.from - to.from) + Math.abs(now.to - to.to) + Math.abs(now.a - to.a) * 40;
    if (far < 0.4) now = { ...to };
    draw();
    if (far >= 0.4) raf = requestAnimationFrame(frame); else last = 0;
  }
  const wake = () => { raf ||= requestAnimationFrame(frame); };
  function look() {
    const css = getComputedStyle(sidebar), dpr = Math.min(2, devicePixelRatio || 1);
    w = sidebar.offsetWidth; h = sidebar.offsetHeight;
    canvas.width = w * dpr; canvas.height = h * dpr; canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = '9px ui-monospace, "SF Mono", Menlo, monospace'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const tones = (name, most) => Array.from({ length: STEPS }, (_, i) => `color-mix(in srgb, ${css.getPropertyValue(name).trim()} ${Math.round(14 + (most - 14) * i / (STEPS - 1))}%, transparent)`);
    ink = tones('--ink', 72); warm = tones('--orange', 100);
    draw(); wake();
  }
  const set = (row) => { if (row !== over) { over = row; wake(); } };
  nav.addEventListener('pointerover', (e) => { if (e.pointerType !== 'touch') set(e.target.closest('a')); }, { signal });
  nav.addEventListener('pointerleave', () => set(null), { signal });
  nav.addEventListener('focusin', (e) => { if (e.target.matches(':focus-visible')) set(e.target.closest('a')); }, { signal });
  nav.addEventListener('focusout', () => set(null), { signal });
  nav.addEventListener('scroll', wake, { passive: true, signal });
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', look, { signal });
  document.fonts?.ready.then(wake);
  const sized = new ResizeObserver(look), marks = new MutationObserver(wake);
  sized.observe(sidebar); marks.observe(nav, { subtree: true, attributes: true, attributeFilter: ['aria-current'] });
  const state = new MutationObserver(wake); state.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sidebar'] });
  signal.addEventListener('abort', () => { cancelAnimationFrame(raf); sized.disconnect(); marks.disconnect(); state.disconnect(); });
}
