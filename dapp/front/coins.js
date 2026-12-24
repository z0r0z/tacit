// coins.js: the assets' coins on the front page, as the story draws its own: solid, in glyphs, each with the mark the site gives it (the page's #tk- symbols).
// Each turns round once as it comes on screen and again under the pointer; between turns it sways. Nothing is loaded or drawn until they are near.
const boxes = [...document.querySelectorAll('canvas[data-coin]')], STILL = matchMedia('(prefers-reduced-motion: reduce)');
const TURN = 1500, TAU = Math.PI * 2, IDLE = 60;
const ease = (v) => (v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2);

/** A mark's colour at full strength: how dark a glyph is comes from the light on the coin. */
const bright = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), k = 255 / Math.max(...c); return `rgb(${c.map((v) => Math.round(v * k)).join()})`; };
/** The mark's strokes, off the symbol, on the coin's face: the symbol's ring is the coin's own rim, so it is left out. */
const hex6 = (h) => (h.length === 4 ? `#${[...h.slice(1)].map((c) => c + c).join('')}` : h);
const painter = (id, logo) => (ctx, size) => {
  ctx.translate(size / 2, size / 2);
  ctx.lineCap = ctx.lineJoin = 'round';
  // data-logo: the coin is struck with the asset's own logo, the filled shapes of its #tk- symbol, inside the rim and each in its own colour.
  // What the logo draws in black is cut out of the rest, so its lines read as the coin's dark ground
  const own = logo && document.getElementById(`tk-${id}`);
  if (own && own.querySelector('path[fill]')) {
    ctx.scale(4.95, 4.95); ctx.translate(-16, -16);
    for (const p of own.querySelectorAll('path[fill]')) {
      const fill = p.getAttribute('fill'), d = new Path2D(p.getAttribute('d')), dark = /^(black|#000|#000000)$/i.test(fill);
      ctx.globalCompositeOperation = dark ? 'destination-out' : 'source-over';
      ctx.fillStyle = dark ? '#000' : bright(hex6(fill));
      ctx.fill(d);
      if (dark) { ctx.lineWidth = 0.42; ctx.stroke(d); }
    }
    ctx.globalCompositeOperation = 'source-over';
    return;
  }
  ctx.scale(6.4, 6.4); ctx.translate(-16, -16);
  // a coin whose icon is its own logo (an image, or filled shapes) keeps its drawn mark for the glyphs under #gm-
  for (const p of (document.getElementById(`gm-${id}`) || document.getElementById(`tk-${id}`))?.querySelectorAll('path') || []) {
    const of = (name) => p.getAttribute(name) ?? p.closest(`g[${name}]`)?.getAttribute(name);
    ctx.strokeStyle = bright(of('stroke')); ctx.lineWidth = Number(of('stroke-width')) * 1.12;
    ctx.stroke(new Path2D(p.getAttribute('d')));
  }
};

async function start() {
  const [{ createStage, mul, rotX, rotY }, { coinSolid }] = await Promise.all([import('/starfish/glyph/engine.js?cb=ab298180'), import('/lander/coin-solid.js?cb=ac633d01')]);
  const coins = boxes.map((canvas, i) => {
    const stage = createStage(canvas, { crop: [372, 162, 216, 216], clear: true, grid: Number(canvas.dataset.grid) || 1.5 }), body = coinSolid(stage, painter(canvas.dataset.coin, 'logo' in canvas.dataset));
    const me = { canvas, stage, i, from: 0, seen: false, over: false, last: 0, width: 0 };
    me.scene = { T: 1, draw(F) {
      F.fieldLevel = 0;
      const now = me.now / 1000, v = me.from ? Math.min(1, Math.max(0, (me.now - me.from) / TURN)) : 1;
      F.solid({ ...body, view: { m: mul(rotX(-0.12 + 0.04 * Math.sin(now * 0.7 + i)), rotY(TAU * (ease(v) - 1) + 0.3 * Math.sin(now * 0.55 + i * 0.9))), cx: 480, cy: 270, scale: 1 }, fade: 1 });
    } };
    canvas.closest('li').addEventListener('pointerenter', () => spin(me));
    return me;
  });
  let raf = 0;
  const turning = (c) => c.from && c.now - c.from < TURN;
  function spin(c, wait = 0) { if (STILL.matches || turning(c)) return; c.now = performance.now(); c.from = c.now + wait; wake(); }
  function frame(ms) {
    raf = 0;
    if (document.hidden) return;
    let any = false;
    for (const c of coins) {
      if (!c.seen || !c.width) continue;
      any = true; c.now = STILL.matches ? 0 : ms;
      if (ms - c.last < (turning(c) ? 14 : IDLE)) continue;
      c.last = ms; c.stage.render(c.scene, 0);
    }
    if (any && !STILL.matches) wake();
  }
  const wake = () => { raf ||= requestAnimationFrame(frame); };
  const sized = new ResizeObserver((es) => { for (const e of es) { const c = coins.find((x) => x.canvas === e.target); c.width = e.contentRect.width; if (c.width) { c.stage.fit(c.width, devicePixelRatio); c.last = 0; } } wake(); });
  const near = new IntersectionObserver((es) => { for (const e of es) { const c = coins.find((x) => x.canvas === e.target); if (e.isIntersecting && !c.seen) { c.seen = true; spin(c, c.i * 110); } c.seen = e.isIntersecting; } wake(); });
  for (const c of coins) { sized.observe(c.canvas); near.observe(c.canvas); }
  document.addEventListener('visibilitychange', wake);
  STILL.addEventListener('change', wake);
}

if (boxes.length) {
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); start().catch(() => {}); } }, { rootMargin: '500px 0px' });
  io.observe(boxes[0]);
}
