// coins.js: the assets' coins on the front page, as the story draws its own: solid, in glyphs, each with the mark the site gives it (the page's #tk- symbols).
// Each turns round once as it comes on screen and again under the pointer; between turns it sways. The marks are struck here, off the page's symbols, and the coins are
// drawn away from the page (glyph-art.js). Nothing is loaded or drawn until they are near.
const boxes = [...document.querySelectorAll('canvas[data-coin]')], TAU = Math.PI * 2;

/** A mark's colour at full strength: how dark a glyph is comes from the light on the coin. */
const bright = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), k = 255 / Math.max(...c); return `rgb(${c.map((v) => Math.round(v * k)).join()})`; };
/** The mark's strokes, off the symbol, on the coin's face: the symbol's ring is the coin's own rim, so it is left out. */
const hex6 = (h) => (h.length === 4 ? `#${[...h.slice(1)].map((c) => c + c).join('')}` : h);
const NAMED = { black: '#000000', white: '#ffffff' };
/* On a light page a coin's inks are laid as invert(1) hue-rotate(180deg) saturate(1.5) brightness(.72) makes them (engine.js, onLight: the hue kept, light and dark swapped), so a
   mark in one colour reads as ink on paper. A logo has lights and darks of its own, which that would swap: there each of its colours is painted as the colour that is
   turned into it (`before`), deepened a little because glyphs cover only part of a cell. The numbers are onLight's: change them together. */
const LIGHT = matchMedia('(prefers-color-scheme: light)'), DEEP = 0.5;
const HUE = [[-0.574, 1.43, 0.144], [0.426, 0.43, 0.144], [0.426, 1.43, -0.856]], UNSAT = ((k) => [[0.213 + 0.787 * k, 0.715 - 0.715 * k, 0.072 - 0.072 * k], [0.213 - 0.213 * k, 0.715 + 0.285 * k, 0.072 - 0.072 * k], [0.213 - 0.213 * k, 0.715 - 0.715 * k, 0.072 + 0.928 * k]])(1 / 1.5);
const by = (m, [r, g, b]) => m.map((row) => row[0] * r + row[1] * g + row[2] * b);
const before = (hex) => `rgb(${by(HUE, by(UNSAT, [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) * DEEP / 0.72))).map((v) => Math.round(255 * Math.min(1, Math.max(0, 1 - v)))).join()})`;
/* A logo that is a picture (the symbol holds an <image>): its face is laid inside the coin's rim and read down to a few inks, since every colour is an ink of its own.
   Its darks are the coin's ground and its whites are struck; on a light page the other way round, as for the drawn logos. FACE: how much of the picture's width is the
   flat face inside its own rim, which the coin's rim stands in for. */
const FACE = 0.7, pics = new Map();
const picture = (ctx, size, img) => {
  const paper = LIGHT.matches, w = 158 / FACE;
  ctx.save(); ctx.beginPath(); ctx.arc(0, 0, 79, 0, TAU); ctx.clip(); ctx.drawImage(img, -w / 2, -w / 2, w, w); ctx.restore();
  const im = ctx.getImageData(0, 0, size, size), d = im.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) { d[i + 3] = 0; continue; }
    const hi = Math.max(d[i], d[i + 1], d[i + 2]), lo = Math.min(d[i], d[i + 1], d[i + 2]), dark = hi < 104, white = !dark && lo > 0.62 * hi && hi > 150;
    let c = null;
    if (dark || white) c = dark === paper ? [255, 255, 255] : null;
    else { const k = 255 / hi, hue = [d[i], d[i + 1], d[i + 2]].map((v) => Math.round((v * k) / 85) * 85), hex = `#${hue.map((v) => v.toString(16).padStart(2, '0')).join('')}`; c = (paper ? before(hex) : bright(hex)).slice(4, -1).split(',').map(Number); }
    if (c) { d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; } else d[i + 3] = 0;
  }
  ctx.putImageData(im, 0, 0);
};
const painter = (id, logo) => (ctx, size) => {
  ctx.translate(size / 2, size / 2);
  ctx.lineCap = ctx.lineJoin = 'round';
  if (logo && pics.has(id)) return picture(ctx, size, pics.get(id));
  // data-logo: the coin is struck with the asset's own logo, the filled shapes of its #tk- symbol, inside the rim and each in its own colour.
  // What the logo draws in black is cut out of the rest, so its lines read as the coin's dark ground. On a light page the ground is the paper: there what the logo
  // draws in white is cut out, and its black lines are struck (in the white that is laid as black)
  const own = logo && document.getElementById(`tk-${id}`);
  if (own && own.querySelector('path[fill], circle[fill]')) {
    // the symbol's own box (32 wide, or 24) is laid across the face; a disc counts as a shape; a near-black fill (BOLD's navy) is a dark as black is
    const paper = LIGHT.matches, vb = Number((own.getAttribute('viewBox') || '').split(/\s+/)[2]) || 32, k = 158.4 / vb;
    ctx.scale(k, k); ctx.translate(-vb / 2, -vb / 2);
    for (const p of own.querySelectorAll('path[fill], circle[fill]')) {
      const fill = hex6(NAMED[p.getAttribute('fill').toLowerCase()] || p.getAttribute('fill')).toLowerCase(), d = new Path2D();
      if (p.tagName === 'circle') d.arc(Number(p.getAttribute('cx')), Number(p.getAttribute('cy')), Number(p.getAttribute('r')), 0, TAU); else d.addPath(new Path2D(p.getAttribute('d')));
      const dark = Math.max(...[1, 3, 5].map((i) => parseInt(fill.slice(i, i + 2), 16))) < 96, white = fill === '#ffffff', cut = paper ? white : dark;
      ctx.globalCompositeOperation = cut ? 'destination-out' : 'source-over';
      ctx.fillStyle = ctx.strokeStyle = cut ? '#000' : paper ? (dark ? '#fff' : before(fill)) : bright(fill);
      ctx.fill(d, p.getAttribute('fill-rule') === 'evenodd' ? 'evenodd' : 'nonzero');
      if (dark) { ctx.lineWidth = 0.42 * vb / 32; ctx.stroke(d); }
    }
    ctx.globalCompositeOperation = 'source-over';
    return;
  }
  ctx.scale(6.4, 6.4); ctx.translate(-16, -16);
  // a coin whose icon is its own logo (an image, or filled shapes) keeps its drawn mark for the glyphs under #gm-
  const of = (p, name) => p.getAttribute(name) ?? p.closest(`g[${name}]`)?.getAttribute(name), paths = [...(document.getElementById(`gm-${id}`) || document.getElementById(`tk-${id}`))?.querySelectorAll('path') || []];
  for (const p of paths) if (!of(p, 'stroke')) { ctx.fillStyle = bright(of(p, 'fill')); ctx.fill(new Path2D(p.getAttribute('d'))); }      // a filled shape (the Tide Pool's water) lies under the lines
  for (const p of paths) if (of(p, 'stroke')) { ctx.strokeStyle = bright(of(p, 'stroke')); ctx.lineWidth = Number(of(p, 'stroke-width')) * 1.12; ctx.stroke(new Path2D(p.getAttribute('d'))); }
};
/* Ether and the dollars have full-colour logos for icons, and are struck with the mark the story gives them (/starfish/glyph/coins.js), each in its one colour. */
const MARKED = ['eth', 'dai', 'wsteth'];

/** A coin's mark: one of coins.js's by its name, or its picture, struck here (200 x 200, coin-solid.js's M). */
const M = 200, pad = Object.assign(document.createElement('canvas'), { width: M, height: M });
const strike = ({ dataset }) => {
  if (MARKED.includes(dataset.coin)) return dataset.coin;
  const ctx = pad.getContext('2d', { willReadFrequently: true });
  ctx.save(); ctx.clearRect(0, 0, M, M);
  painter(dataset.coin, 'logo' in dataset)(ctx, M);
  ctx.restore();
  return ctx.getImageData(0, 0, M, M);
};

async function start() {
  const { draw } = await import('/glyph-art-start.js?cb=bfcf940b');
  await Promise.all([...new Set(boxes.filter((c) => 'logo' in c.dataset).map((c) => c.dataset.coin))].map(async (id) => {
    const href = document.getElementById(`tk-${id}`)?.querySelector('image')?.getAttribute('href');
    if (!href) return;
    const img = new Image(); img.src = href;
    try { await img.decode(); pics.set(id, img); } catch { /* the coin keeps its drawn mark */ }
  }));
  const coins = new Map(await Promise.all(boxes.map(async (canvas, place) => [canvas, { place, seen: false, ...await draw(canvas, { kind: 'coin', place, grid: Number(canvas.dataset.grid) || 1.5, mark: strike(canvas), light: LIGHT.matches }) }])));
  const sized = new ResizeObserver((es) => { for (const e of es) coins.get(e.target).set({ width: e.contentRect.width, ratio: devicePixelRatio }); });
  const near = new IntersectionObserver((es) => { for (const { target, isIntersecting: on } of es) { const c = coins.get(target); if (on !== c.seen) c.set(on ? { on, spin: c.place * 110 } : { on }); c.seen = on; } });
  for (const [canvas, c] of coins) { sized.observe(canvas); near.observe(canvas); canvas.closest('li, .vb-c').addEventListener('pointerenter', () => c.set({ spin: 0 })); }
  // a logo coin is struck for the page's ground: struck again when the ground changes
  LIGHT.addEventListener('change', () => { for (const [canvas, c] of coins) c.set({ light: LIGHT.matches, ...('logo' in canvas.dataset ? { mark: strike(canvas) } : {}) }); });
}

if (boxes.length) {
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); start().catch(() => {}); } }, { rootMargin: '500px 0px' });
  io.observe(boxes[0]);
}
