// foot.js: "tacit" across the front page's foot, written in small cipher glyphs. Light drifts over it slowly, and it warms to orange under the pointer.
// Drawn only while it is on screen; under reduced motion it is drawn once.
const canvas = document.getElementById('pgf-c');
const RAMP = ".,:;'-+/|!*=%#&$@", STEPS = 10;
const STILL = matchMedia('(prefers-reduced-motion: reduce)'), LIGHT = matchMedia('(prefers-color-scheme: light)');
const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

if (canvas) {
  const ctx = canvas.getContext('2d');
  let W = 0, H = 0, cells = [], inks = [], warm = [], near = false, raf = 0, last = 0, px = -1e4, py = -1e4, heat = 0, over = false;
  const tones = (rgb, from, to) => Array.from({ length: STEPS }, (_, i) => `rgba(${rgb},${(from + (to - from) * i / (STEPS - 1)).toFixed(3)})`);
  async function build() {
    W = canvas.clientWidth; H = canvas.clientHeight;
    if (!W || !H) { cells = []; return; }
    const ratio = Math.min(2, devicePixelRatio || 1), cw = W < 700 ? 4 : 7, ch = W < 700 ? 6.5 : 11, cols = Math.floor(W / cw), rows = Math.floor(H / ch);
    canvas.width = Math.round(W * ratio); canvas.height = Math.round(H * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.font = `${W < 700 ? 7 : 11}px ui-monospace, "SF Mono", Menlo, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const face = getComputedStyle(document.querySelector('.pgf-b b')).fontFamily;
    await document.fonts.load(`italic 100px ${face}`, 'tacit').catch(() => {});
    // the word, one pixel to a cell: how much of a cell it covers is how strong its glyph is
    const pic = Object.assign(document.createElement('canvas'), { width: cols, height: rows }).getContext('2d', { willReadFrequently: true });
    pic.font = `italic 100px ${face}`;
    const m = pic.measureText('tacit'), wide = m.actualBoundingBoxLeft + m.actualBoundingBoxRight, size = 100 * (W * 0.97) / wide;
    pic.setTransform(1 / cw, 0, 0, 1 / ch, 0, 0);
    pic.font = `italic ${size}px ${face}`;
    const n = pic.measureText('tacit');
    pic.fillText('tacit', (W - n.actualBoundingBoxLeft - n.actualBoundingBoxRight) / 2 + n.actualBoundingBoxLeft, n.actualBoundingBoxAscent + 2);
    const data = pic.getImageData(0, 0, cols, rows).data;
    cells = [];
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const a = data[(y * cols + x) * 4 + 3] / 255;
      if (a > 0.12) cells.push({ x: (x + 0.5) * cw, y: (y + 0.5) * ch, a, j: ((x * 7919 + y * 104729) % 97) / 97 });
    }
    inks = tones(LIGHT.matches ? '23,24,28' : '236,231,222', 0.07, 0.5); warm = tones('247,147,26', 0.25, 0.95);
    draw(performance.now());
  }
  function draw(ms) {
    const t = STILL.matches ? 4 : ms / 1000, reach = Math.max(90, W * 0.11);
    ctx.clearRect(0, 0, W, H);
    for (const c of cells) {
      const u = c.x / W * 6.3, v = c.y / W * 6.3;
      const drift = 0.5 + 0.28 * Math.sin(u * 1.7 - t * 0.35 + 1.3 * Math.sin(v * 2.1 + t * 0.21)) + 0.22 * Math.sin(v * 3.1 + u * 0.9 + t * 0.27);
      const touch = heat > 0.01 ? heat * smooth(1 - Math.hypot(c.x - px, c.y - py) / reach) : 0;
      const light = Math.min(0.999, Math.max(0, c.a * (0.12 + 0.62 * drift + 0.2 * (c.j - 0.5)) + touch * 0.5));
      ctx.fillStyle = (touch > 0.12 ? warm : inks)[Math.floor(light * STEPS)];
      ctx.fillText(RAMP[Math.floor(light * RAMP.length)], c.x, c.y);
    }
  }
  function frame(ms) {
    raf = 0;
    if (!near || document.hidden) return;
    if (ms - last > 31) { heat += ((over ? 1 : 0) - heat) * 0.16; last = ms; draw(ms); }
    wake();
  }
  const wake = () => { if (!raf && near && !STILL.matches && !document.hidden) raf = requestAnimationFrame(frame); };
  new ResizeObserver(() => { if (near && (canvas.clientWidth !== W || canvas.clientHeight !== H)) build(); }).observe(canvas);
  new IntersectionObserver(([e]) => { near = e.isIntersecting; if (near && canvas.clientWidth !== W) build(); wake(); }, { rootMargin: '200px 0px' }).observe(canvas);
  document.addEventListener('visibilitychange', wake);
  LIGHT.addEventListener('change', () => { if (W) build(); });
  if (matchMedia('(hover: hover)').matches) addEventListener('pointermove', (e) => {
    if (!near) return;
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    over = x > 0 && y > 0 && x < r.width && y < r.height;
    if (over) { px = x; py = y; }
  }, { passive: true });
}
