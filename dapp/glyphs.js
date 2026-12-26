// The glyph layer of the look. Everything it draws is small monospace punctuation on a 2D canvas, light to dense (`.` is dim,
// `@` is bright), so from reading distance the marks fuse into a shaded picture and up close it is ciphertext that keeps
// quietly changing. Its uses, each standing for something the page says in words elsewhere:
//
//   on every page that wears the shared header
//   1. the field    a quiet field of glyphs behind the whole page, wherever it is scrolled to, kept off the header and
//                   whatever the page holds, off on a phone;
//   2. the menu     Tacit's own mark struck across the foot of the menu's panel;
//
//   on the front page
//   3. the stamp    in the card, the mark of whatever a move goes INTO, struck across its "To" side, see-through, with the
//                   light behind each side taken from its asset's own mark (--tone);
//   4. the cipher   a tile of glyphs the stylesheet lays under whatever side of a move is private (--cipher);
//
// chrome.js imports it once the page is idle and calls start(); what start() returns takes it all away again (every canvas, timer,
// observer and listener).
// A page works the same without this file, and chrome.js ignores a failure to load it. It reads no
// key, balance or network, only the page's own markup (which asset a side names) and its --ink. It
// adds canvases and two custom properties and changes nothing else. Under prefers-reduced-motion each piece is drawn once and
// left still; a hidden tab draws nothing, and in a field nobody is touching a few glyphs change twice a second and nothing else is drawn.

const RAMP = ".,:;'-+/\\|!*=%#&$@";   // light to dense. Punctuation only: letters and digits read as text
const LIGHT = RAMP.slice(0, 10);      // the field and the cipher use the light half, so they stay quiet
const MONO = 'ui-monospace, "SF Mono", Menlo, monospace';
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const pick = (s) => s[(Math.random() * s.length) | 0];
// the page's ink as "r,g,b", so the glyphs are the colour of its text in either scheme
function ink() {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(getComputedStyle(document.documentElement).getPropertyValue('--ink').trim());
  return m ? m.slice(1).map((h) => parseInt(h, 16)).join(',') : '228,228,225';
}
// A canvas carries its own place, as the stylesheets also give it (the field fixed to the window, a stamp over the whole of what holds it), so a page
// whose styles lack those rules (an older copy of chrome.css, a test harness) never has it in its flow or wider than the window.
const PLACE = { 'gx-field': 'position:fixed;top:0;left:0;z-index:-1;max-width:100%;pointer-events:none', 'gx-stamp': 'position:absolute;inset:0;z-index:-1;width:100%;height:100%;pointer-events:none' };
const canvasOf = (cls) => { const c = Object.assign(document.createElement('canvas'), { className: cls }); c.setAttribute('aria-hidden', 'true'); c.style.cssText = PLACE[cls.split(' ')[0]] || ''; return c; };

// the browser's idle time, for what can wait: a form answering what was typed comes first
const whenIdle = window.requestIdleCallback ? (f) => requestIdleCallback(f, { timeout: 1000 }) : (f) => setTimeout(f, 0), cancelIdle = window.cancelIdleCallback || clearTimeout;

// ── the field ──
// Every glyph is a particle on a spring. The pointer pushes glyphs out of its way and sweeps them along with it, and they
// spring back; while one moves it is drawn as a stroke along its motion. A press sends out a ring. At rest one glyph in
// eight is re-rolled twice a second. The canvas is fixed behind the page, so the field is there wherever the page is scrolled
// to. `ground` says how much of the field a point of the window may have (0 where the page has something, 1 well
// clear of it), and each glyph eases towards that as the page moves under it.
//
// A glyph is drawn as a copy of its own small picture (tiles), and only what changed is drawn: the glyphs away from their places make one patch of the canvas, out to
// whole cells, which is wiped and drawn again; any other that changed is wiped and drawn by itself. So the field costs by how much of it moves, not by the size of the window.
const FIELD = { w: 11, h: 18, tile: 20, font: `13px ${MONO}`, reach: 110, fps: 45, rest: 500 };
const STROKES = ['-', '\\', '|', '/'].map((c) => LIGHT.indexOf(c));
function strokeOf(dx, dy) {
  const a = ((Math.atan2(dy, dx) * 180) / Math.PI + 180) % 180;
  return STROKES[a < 22.5 || a >= 157.5 ? 0 : a < 67.5 ? 1 : a < 112.5 ? 2 : 3];
}
function field(canvas, ground) {
  const ctx = canvas.getContext('2d'), rgb = ink(), calm = still(), tiles = document.createElement('canvas');
  const ptr = { x: -9999, y: -9999, vx: 0, vy: 0, px: -9999, py: -9999, on: false }, rings = [];
  // for each glyph: its home, how far it is from there and how fast, how much of it shows and is to show, and which it is; then which it was when last drawn, and how strong (of 255; 0: not there)
  let n = 0, cols = 0, hx, hy, ox, oy, vx, vy, fade, to, ch, was, strong;
  // a cell and a glyph's picture in device pixels, and where in its picture a glyph has its middle
  let dpr = 1, cw = 0, rh = 0, T = 0, mx = 0, my = 0;
  let patch = null, away = [];                         // the glyphs away from home: the cells they reached over when last drawn [first column, first row, last column, last row], and which they are
  let raf = 0, timer = 0, last = 0, awake = 0, moved = true, later = 0, idle = 0, settle = 0, over = false;

  function resize() {
    // the page's own width, not the window's: the canvas must never be the thing that makes the page scroll sideways
    const w = document.documentElement.clientWidth, h = innerHeight, on = w >= 700;      // under 700 px a page has no margin for it: nothing is kept and nothing is drawn
    dpr = Math.min(devicePixelRatio || 1, 2); cw = FIELD.w * dpr; rh = FIELD.h * dpr;
    canvas.style.display = on ? '' : 'none';
    canvas.width = on ? w * dpr : 1; canvas.height = on ? h * dpr : 1; canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    cols = on ? Math.ceil(w / FIELD.w) : 0; n = cols * Math.ceil(h / FIELD.h); patch = null; away = [];
    [hx, hy, ox, oy, vx, vy, fade, to] = Array.from({ length: 8 }, () => new Float32Array(n)); [ch, was, strong] = Array.from({ length: 3 }, () => new Uint8Array(n));
    if (!n) return;
    for (let i = 0; i < n; i++) { hx[i] = (i % cols) * FIELD.w + FIELD.w / 2; hy[i] = Math.floor(i / cols) * FIELD.h + FIELD.h / 2; ch[i] = (Math.random() * LIGHT.length) | 0; }
    T = Math.ceil(FIELD.tile * dpr); mx = (T >> 1) + ((cw / 2) % 1); my = (T >> 1) + ((rh / 2) % 1);
    tiles.width = T * LIGHT.length; tiles.height = T;
    const t = tiles.getContext('2d');
    t.setTransform(dpr, 0, 0, dpr, 0, 0); t.font = FIELD.font; t.textAlign = 'center'; t.textBaseline = 'middle'; t.fillStyle = `rgb(${rgb})`;
    for (let i = 0; i < LIGHT.length; i++) t.fillText(LIGHT[i], (i * T + mx) / dpr, my / dpr);
    ground.read(() => { aim(true); draw(); });
  }
  // where each glyph may be, for where the page now is
  function aim(now) {
    ground.move();
    for (let i = 0; i < n; i++) { if (i % cols === 0) ground.row(hy[i]); to[i] = ground.at(hx[i]); if (now || calm) fade[i] = to[i]; }
    moved = false;
  }
  /** One step of every spring. True while anything is still on its way. */
  function physics() {
    if (ptr.px > -9000) { ptr.vx = ptr.vx * 0.5 + (ptr.x - ptr.px) * 0.5; ptr.vy = ptr.vy * 0.5 + (ptr.y - ptr.py) * 0.5; }   // the pointer's speed, for the sweep
    ptr.px = ptr.x; ptr.py = ptr.y;
    for (const g of rings) { g.r += 14; g.life -= 1; }
    for (let i = rings.length - 1; i >= 0; i--) if (rings[i].life <= 0) rings.splice(i, 1);
    const R = FIELD.reach, R2 = R * R;
    let moving = rings.length > 0;
    away = [];
    for (let i = 0; i < n; i++) {
      if (fade[i] !== to[i]) { fade[i] += (to[i] - fade[i]) * 0.22; if (Math.abs(to[i] - fade[i]) < 0.01) fade[i] = to[i]; else moving = true; }
      const out = ox[i] !== 0 || oy[i] !== 0;
      if (fade[i] <= 0 && !out) continue;
      const x = hx[i] + ox[i], y = hy[i] + oy[i];
      let pushed = false;
      if (ptr.on) {
        const dx = x - ptr.x, dy = y - ptr.y, d2 = dx * dx + dy * dy;
        if (d2 < R2 && d2 > 0.01) { const d = Math.sqrt(d2), f = (1 - d / R) ** 2; vx[i] += (dx / d) * f * 3.2 + ptr.vx * f * 0.12; vy[i] += (dy / d) * f * 3.2 + ptr.vy * f * 0.12; pushed = true; }
      }
      for (const g of rings) {
        const dx = x - g.x, dy = y - g.y, d = Math.sqrt(dx * dx + dy * dy) || 1, band = Math.abs(d - g.r);
        if (band < 26) { const f = (1 - band / 26) * (g.life / 40) * 4; vx[i] += (dx / d) * f; vy[i] += (dy / d) * f; pushed = true; }
      }
      if (!pushed && !out) continue;
      vx[i] = (vx[i] - ox[i] * 0.07) * 0.84; vy[i] = (vy[i] - oy[i] * 0.07) * 0.84;   // the spring home, then the damping
      ox[i] += vx[i]; oy[i] += vy[i];
      const speed = Math.abs(vx[i]) + Math.abs(vy[i]);
      if (speed + Math.abs(ox[i]) + Math.abs(oy[i]) <= 0.05) { ox[i] = oy[i] = vx[i] = vy[i] = 0; continue; }
      away.push(i);
      if (speed > 0.03) moving = true;                 // held off its place by a pointer that is standing still, it is as still as one at home
    }
    return moving;
  }
  /** Draws a glyph as it stands now, over ground that is clear. */
  function put(i) {
    const off = Math.hypot(ox[i], oy[i]), speed = Math.hypot(vx[i], vy[i]);
    was[i] = speed > 0.9 ? strokeOf(vx[i], vy[i]) : off > 3 ? strokeOf(ox[i], oy[i]) : ch[i];
    strong[i] = strength(i, off, speed);
    if (!strong[i]) return;
    ctx.globalAlpha = strong[i] / 255;
    ctx.drawImage(tiles, was[i] * T, 0, T, T, Math.round((hx[i] + ox[i]) * dpr - mx), Math.round((hy[i] + oy[i]) * dpr - my), T, T);
  }
  const strength = (i, off = 0, speed = 0) => (fade[i] < 0.02 ? 0 : Math.max(1, Math.round(255 * Math.min(0.5, 0.06 + off * 0.006 + speed * 0.02) * fade[i])));   // barely there at rest, brighter as it moves
  /** Wipes the cells from one column and row to another (device pixels, whatever the window's zoom). */
  const wipe = (c0, r0, c1, r1) => { const x = Math.floor(c0 * cw), y = Math.floor(r0 * rh); ctx.clearRect(x, y, Math.ceil((c1 + 1) * cw) - x, Math.ceil((r1 + 1) * rh) - y); };
  function draw() {
    const before = patch, half = FIELD.tile / 2;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const i of away) { const x = hx[i] + ox[i], y = hy[i] + oy[i]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const rows = n / cols, held = (v, most) => Math.max(0, Math.min(most, Math.floor(v)));
    patch = away.length ? [held((x0 - half) / FIELD.w, cols - 1), held((y0 - half) / FIELD.h, rows - 1), held((x1 + half) / FIELD.w, cols - 1), held((y1 + half) / FIELD.h, rows - 1)] : null;
    const p = !before ? patch : !patch ? before : [Math.min(before[0], patch[0]), Math.min(before[1], patch[1]), Math.max(before[2], patch[2]), Math.max(before[3], patch[3])];
    if (p) {
      wipe(...p);
      for (let r = p[1]; r <= p[3]; r++) for (let c = p[0], i = r * cols + c; c <= p[2]; c++, i++) if (ox[i] === 0 && oy[i] === 0) put(i);
      for (const i of away) put(i);
    }
    for (let i = 0; i < n; i++) if ((strong[i] || fade[i] >= 0.02) && ox[i] === 0 && oy[i] === 0 && (was[i] !== ch[i] || strong[i] !== strength(i))) again(i);
  }
  function again(i) { const c = i % cols, r = (i - c) / cols; wipe(c, r, c, r); put(i); }
  /** A share of the glyphs at home become others. */
  function reroll(share, now) {
    for (let k = n * share; k > 0; k--) {
      const i = (Math.random() * n) | 0;
      if (ox[i] !== 0 || oy[i] !== 0) continue;
      ch[i] = (Math.random() * LIGHT.length) | 0;
      if (!now || !strong[i]) continue;
      const c = i % cols, r = (i - c) / cols;
      if (!patch || c < patch[0] || c > patch[2] || r < patch[1] || r > patch[3]) again(i);      // (one among glyphs held off their places waits for the next that moves)
    }
  }
  function tick(now) {
    raf = requestAnimationFrame(tick);
    if (now - last < 1000 / FIELD.fps - 2) return;
    last = now;
    if (moved) aim(false);
    const moving = physics();
    reroll(0.01);
    draw();
    // nothing moves: from here only a few glyphs change, twice a second, and no frame is asked for until something happens
    if (!moving && now > awake) { cancelAnimationFrame(raf); raf = 0; rest(); }
  }
  const rest = () => { clearTimeout(timer); timer = setTimeout(() => { timer = 0; if (raf || document.hidden) return; reroll(0.12, true); rest(); }, FIELD.rest); };
  const wake = (ms = 0) => { if (calm || !n) return; awake = performance.now() + ms; clearTimeout(timer); timer = 0; if (!raf && !document.hidden) raf = requestAnimationFrame(tick); };
  const onMove = (e) => { if (ptr.px < -9000) { ptr.px = e.clientX; ptr.py = e.clientY; } ptr.x = e.clientX; ptr.y = e.clientY; ptr.on = true; wake(); };
  const onLeave = () => { ptr.on = false; ptr.vx = ptr.vy = 0; wake(); };
  const onDown = (e) => { rings.push({ x: e.clientX, y: e.clientY, r: 0, life: 40 }); wake(); };
  const onHide = () => { if (document.hidden) { cancelAnimationFrame(raf); raf = 0; clearTimeout(timer); timer = 0; } else wake(); };
  // the page has moved under the field. With motion reduced there is no loop: the field is laid again where it may now be, and left.
  // The front page's story stands still while it is scrolled (lander.js, .ld-on): the field waits until the scroll has stopped, so it takes no time from the story's frames.
  const onScroll = () => {
    clearTimeout(settle);
    if (!n) return;
    if (!calm && document.documentElement.classList.contains('ld-on')) { settle = setTimeout(() => { moved = true; wake(); }, 180); return; }
    moved = true; wake();
    if (calm) { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { raf = 0; aim(true); draw(); }); }
  };
  // a page's content can come after the field is laid (its own script puts it in, a font arrives): what the page holds is read again a moment after its size changes
  // (measured when the browser is idle, a few milliseconds at a time, so reading the page never takes a turn from the page's own work)
  const reread = () => { clearTimeout(later); cancelIdle(idle); if (n) later = setTimeout(() => { idle = whenIdle(() => ground.read(onScroll)); }, 250); };
  const grown = new ResizeObserver(reread);
  resize();
  addEventListener('resize', resize); addEventListener('scroll', onScroll, { passive: true }); addEventListener('load', reread);
  grown.observe(document.body);
  if (!calm) {
    addEventListener('pointermove', onMove, { passive: true }); addEventListener('pointerdown', onDown, { passive: true });
    document.addEventListener('pointerleave', onLeave); addEventListener('blur', onLeave); document.addEventListener('visibilitychange', onHide);
    rest();
  }
  return () => {
    n = 0; ground.stop();
    grown.disconnect(); clearTimeout(later); clearTimeout(settle); clearTimeout(timer); cancelIdle(idle);
    cancelAnimationFrame(raf); removeEventListener('resize', resize); removeEventListener('scroll', onScroll); removeEventListener('load', reread);
    removeEventListener('pointermove', onMove); removeEventListener('pointerdown', onDown);
    document.removeEventListener('pointerleave', onLeave); removeEventListener('blur', onLeave); document.removeEventListener('visibilitychange', onHide);
  };
}

// ── a picture in glyphs ──
// `paint(ctx, w, h)` is ordinary canvas paint on black. It is drawn at one pixel for each glyph cell, so the browser averages
// each cell, and each cell becomes a glyph as dense as its paint is bright. Grey paint (an off-white too) takes the page's ink; coloured paint
// keeps its hue at full strength, with its brightness carried by the glyph and its alpha. A few cells move one step along the
// ramp every 150 ms, never more, so the shading holds. Returns { again(), stop() }.
const ART = { w: 4, h: 7, font: `7px ${MONO}`, levels: 8, floor: 0.22, cutoff: 0.07, grey: 12 };
function picture(canvas, paint) {
  const ctx = canvas.getContext('2d'), rgb = ink(), inks = new Map();
  const inkOf = (c) => inks.get(c) || inks.set(c, Array.from({ length: ART.levels }, (_, i) => `rgba(${c},${(ART.floor + ((1 - ART.floor) * (i + 1)) / ART.levels).toFixed(2)})`)).get(c);
  let cells = [], grid = null, seen = false;
  function draw() {
    if (!grid) return;
    ctx.setTransform(grid.dpr, 0, 0, grid.dpr, 0, 0); ctx.clearRect(0, 0, grid.w, grid.h);
    ctx.font = ART.font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const c of cells) { ctx.fillStyle = c.style; ctx.fillText(RAMP[c.at], c.x, c.y); }
  }
  function build() {
    const box = canvas.getBoundingClientRect(), w = Math.round(box.width), h = Math.round(box.height);
    if (!w || !h) { grid = null; return; }
    const dpr = Math.min(2, devicePixelRatio || 1), cols = Math.floor(w / ART.w), rows = Math.floor(h / ART.h);
    canvas.width = w * dpr; canvas.height = h * dpr;
    grid = { w, h, dpr };
    const small = Object.assign(document.createElement('canvas'), { width: cols, height: rows }), s = small.getContext('2d', { willReadFrequently: true });
    s.fillStyle = '#000'; s.fillRect(0, 0, cols, rows);
    s.scale(cols / w, rows / h);
    paint(s, w, h);
    const px = s.getImageData(0, 0, cols, rows).data, padX = (w - cols * ART.w) / 2, padY = (h - rows * ART.h) / 2;
    cells = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const i = (r * cols + c) * 4, R = px[i], G = px[i + 1], B = px[i + 2], peak = Math.max(R, G, B), light = peak / 255;
      if (light < ART.cutoff) continue;
      const base = Math.min(RAMP.length - 1, Math.floor(light * RAMP.length));
      const hue = peak - Math.min(R, G, B) < Math.max(ART.grey, peak * 0.12) ? rgb : [R, G, B].map((v) => Math.round((v / peak) * 255)).join(',');
      cells.push({ x: padX + c * ART.w + ART.w / 2, y: padY + r * ART.h + ART.h / 2, style: inkOf(hue)[Math.min(ART.levels - 1, Math.floor(light * ART.levels))], base, at: base });
    }
    draw();
  }
  build();
  const sized = new ResizeObserver(build), shown = new IntersectionObserver(([e]) => { seen = !!e?.isIntersecting; });
  sized.observe(canvas); shown.observe(canvas);
  const timer = still() ? 0 : setInterval(() => {
    if (!seen || document.hidden || !cells.length) return;
    for (let n = Math.ceil(cells.length * 0.025); n > 0; n--) { const c = cells[(Math.random() * cells.length) | 0]; c.at = Math.max(0, Math.min(RAMP.length - 1, c.base + ((Math.random() * 3) | 0) - 1)); }
    draw();
  }, 150);
  return { again: build, stop() { sized.disconnect(); shown.disconnect(); clearInterval(timer); } };
}

// ── the uses ──
const root = document.documentElement;
export function start() {
  const page = root.dataset.page;
  // a page with a ground of its own (the SPX, PEPE and BOLD pages, FACE) is left alone, as the shared palette leaves it; so is the TAC Tide Pool's, whose coin is its own glyph art
  const own = ['spx', 'pepe', 'bold', 'tac-tide', 'face'].includes(page);
  const front = !own && (!page || page === 'tac') && !!document.querySelector('#hx');
  const pieces = [];   // each piece is made again when the colour scheme changes, since its ink is the page's
  const ends = [];     // and taken away when the skin changes
  const piece = (make) => { let stop = make(); pieces.push(() => { stop?.(); stop = make(); }); ends.push(() => stop?.()); };
  const scheme = matchMedia('(prefers-color-scheme: dark)'), again = () => pieces.forEach((a) => a());
  if (!own) { scheme.addEventListener('change', again); ends.push(() => scheme.removeEventListener('change', again)); }
  let over = false;   // set once stopped, so a mark still being read does not put a canvas back

  // a mark's pixels, at 192 px for a picture of it and 48 for its colour, read once for each: one of the page's own symbols (#tk-…, #i-…), or the image a token outside that set has
  const marks = new Map();
  const read = (key, n = 192) => marks.get(n + key) || marks.set(n + key, new Promise((done) => {
    const img = new Image();
    img.onload = () => { const c = Object.assign(document.createElement('canvas'), { width: n, height: n }), x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, n, n); done({ c, x, n }); };
    img.onerror = () => done(null);
    const sym = key.startsWith('#') ? document.querySelector(key) : null;
    if (key.startsWith('#') && !sym) return done(null);
    img.src = sym ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${sym.getAttribute('viewBox') || '0 0 32 32'}" width="${n}" height="${n}">${sym.innerHTML}</svg>`) : key;
  })).get(n + key);
  // a point's brightest and darkest channel; how saturated it is follows from the two
  const high = (d, i) => (d[i] > d[i + 1] ? (d[i] > d[i + 2] ? d[i] : d[i + 2]) : d[i + 1] > d[i + 2] ? d[i + 1] : d[i + 2]);
  const low = (d, i) => (d[i] < d[i + 1] ? (d[i] < d[i + 2] ? d[i] : d[i + 2]) : d[i + 1] < d[i + 2] ? d[i + 1] : d[i + 2]);
  // the mark as paint for the glyphs, so its figure is what reads. Three kinds of mark, told by how much of it is strong colour
  // and how much is white: a coloured disc with a pale figure (Bitcoin, Ethereum, USDC) has the disc dimmed by how saturated
  // each point is; a white disc with a coloured figure (cbBTC) keeps the disc at a middling weight and pushes each coloured
  // point to its pure hue; a coloured figure on a dark disc (TAC, tETH, the key) is left as it is.
  const paints = new Map();
  const paintOf = (key) => paints.get(key) || paints.set(key, read(key).then((m) => {
    if (!m) return null;
    const c = Object.assign(document.createElement('canvas'), { width: m.n, height: m.n }), x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(m.c, 0, 0);
    const px = x.getImageData(0, 0, m.n, m.n), d = px.data;
    let strong = 0, pale = 0, all = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 128) continue; all++; const hi = high(d, i); if (hi > 90 && (hi - low(d, i)) / hi > 0.45) strong++; else if (hi > 200) pale++; }
    const whiteDisc = pale / Math.max(1, all) > 0.45, colourDisc = !whiteDisc && strong / Math.max(1, all) > 0.3;
    if (whiteDisc || colourDisc) for (let i = 0; i < d.length; i += 4) {
      const hi = high(d, i), lo = low(d, i), sat = hi ? (hi - lo) / hi : 0;
      if (whiteDisc) { const s = Math.min(1, sat * 1.25), pure = lo * 0.85 * s, top = hi - pure, k = top > 0 ? ((0.52 + 0.48 * s) * 255) / top : 0; d[i] = (d[i] - pure) * k; d[i + 1] = (d[i + 1] - pure) * k; d[i + 2] = (d[i + 2] - pure) * k; }
      else { const k = Math.max(0.36, 1 - 0.78 * sat); d[i] *= k; d[i + 1] *= k; d[i + 2] *= k; }
    }
    x.putImageData(px, 0, 0);
    return c;
  })).get(key);

  // 1. the field, behind the whole page. It keeps off whatever the page holds: the header and the footer across the full
  // width, and every box of content, with a soft edge so it thins out towards them. What a page holds is read from the page
  // itself, in the page's own coordinates, and only moved by the scroll after that: a thing with a ground or an edge of its
  // own (a card, a button, an image) is one box; words are measured as they are set, not as the block that holds them; and
  // anything else is looked into. Under 700 px there is no margin for a field, and it is off.
  if (!own) {
    const SOFT = [10, 160], SKIP = 'header.top, canvas, dialog, script, style, template, noscript, [hidden], [popover]', WHOLE = /^(IMG|SVG|VIDEO|BUTTON|INPUT|SELECT|TEXTAREA|IFRAME|TABLE|HR)$/i;
    const head = document.querySelector('header.top'), words = document.createRange();
    let boxes = [], near = [], line = [], shut = false, top = 0, turn = 0;
    const ground = {
      /** Reads what the page holds, SLICE milliseconds at a time with the browser's idle time between, then calls `then`. A new reading takes the place of one under way. */
      read(then) {
        const mine = ++turn, w = root.clientWidth, found = [], left = [...document.body.children].map((c) => [c, 0]), SLICE = 4;
        let n = 0;
        const slice = () => {
          if (mine !== turn) return;
          const sx = scrollX, sy = scrollY, until = performance.now() + SLICE, box = (r) => found.push([r.left + sx, r.top + sy, r.right + sx, r.bottom + sy]);
          while (left.length) {
            if (performance.now() > until) return whenIdle(slice);
            const [c, depth] = left.pop();
            if (c.matches(SKIP)) continue;
            const r = c.getBoundingClientRect();
            if (!r.width || !r.height || r.right <= 0 || r.left >= w || r.bottom + sy <= 0) continue;
            const cs = getComputedStyle(c);
            if (cs.position === 'fixed' || cs.visibility === 'hidden' || (depth === 0 && cs.position === 'absolute')) continue;
            if (c.matches('footer')) { found.push([0, r.top + sy, w, r.bottom + sy]); continue; }
            const solid = WHOLE.test(c.tagName) || cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none' || (parseFloat(cs.borderTopWidth) > 0 && parseFloat(cs.borderLeftWidth) > 0);
            if (solid || depth >= 8 || ++n > 1500) { box(r); continue; }
            if ([...c.childNodes].some((t) => t.nodeType === 3 && t.nodeValue.trim())) { words.selectNodeContents(c); const t = words.getBoundingClientRect(); if (t.width && t.height) box(t); continue; }
            for (const k of c.children) left.push([k, depth + 1]);
          }
          boxes = found; then();
        };
        slice();
      },
      stop() { turn++; },
      // the boxes on screen now, in the window's coordinates, and how far down the header reaches
      move() {
        const sx = scrollX, sy = scrollY, reach = SOFT[0] + SOFT[1], h = innerHeight;
        near = [];
        for (const b of boxes) if (b[3] - sy > -reach && b[1] - sy < h + reach) near.push([b[0] - sx, b[1] - sy, b[2] - sx, b[3] - sy]);
        top = head ? Math.max(0, head.getBoundingClientRect().bottom + 8) : 0;
      },
      /** Then a line of the window at a time: `row` keeps the boxes near enough to matter on it, and `at` says how much of the field a point of that line may have. */
      row(y) {
        line = []; shut = y < top;
        if (!shut) for (const b of near) { const dy = y < b[1] ? b[1] - y : y > b[3] ? y - b[3] : 0; if (dy < SOFT[0] + SOFT[1]) line.push(b[0], b[2], dy); }
      },
      at(x) {
        if (shut) return 0;
        let f = 1;
        for (let k = 0; k < line.length; k += 3) {
          const dx = x < line[k] ? line[k] - x : x > line[k + 1] ? x - line[k + 1] : 0, dy = line[k + 2];
          const v = ((dx && dy ? Math.sqrt(dx * dx + dy * dy) : dx + dy) - SOFT[0]) / SOFT[1];
          if (v < f) { if (v <= 0) return 0; f = v; }
        }
        return f;
      },
    };
    // (a page too narrow for a field is given no canvas: it is made if the window is ever wide enough)
    const under = canvasOf('gx-field'), wide = matchMedia('(min-width: 700px)');
    const lay = () => { if (over || !wide.matches) return; wide.removeEventListener('change', lay); document.body.prepend(under); root.toggleAttribute('data-gx-field', true); piece(() => field(under, ground)); };
    wide.addEventListener('change', lay);
    ends.push(() => { wide.removeEventListener('change', lay); under.remove(); root.removeAttribute('data-gx-field'); });
    lay();
  }

  // 2. the menu: Tacit's own mark, struck across the foot of the panel and running off its corner. Struck when a pointer comes to the menu, a key reaches it or it opens,
  // whichever is first: reading the mark takes a moment that a page which is still starting has better uses for, and most visits never open the menu
  const panel = own ? null : document.querySelector('header.top .sm-p'), menu = panel?.closest('details') || panel?.parentElement;
  if (panel && document.querySelector('#tk-tac')) {
    const stamp = canvasOf('gx-stamp'), COMES = ['pointerenter', 'pointerdown', 'focusin', 'toggle'], away = () => { for (const e of COMES) menu.removeEventListener(e, come); };
    const come = () => {
      away();
      panel.append(stamp);
      paintOf('#tk-tac').then((paint) => {
        if (!paint || over) return stamp.remove();
        const strike = (ctx, w, h) => { const d = Math.min(w * 0.7, 152); ctx.translate(w - d * 0.34, h - d * 0.36); ctx.rotate(-0.3); ctx.drawImage(paint, -d / 2, -d / 2, d, d); };
        piece(() => picture(stamp, strike).stop);
      });
    };
    for (const e of COMES) menu.addEventListener(e, come, { passive: true });
    ends.push(() => { away(); stamp.remove(); });
    if (menu.open) come();
  }

  if (front) {
    // 4. the cipher: a seamless tile, 20 glyphs by 7, handed to the stylesheet as --cipher (on the card, so nothing else is styled again). It is made once the card has a
    // private side to lay it under, and a few of its glyphs move one step every 700 ms while it has; the new tile is put in place only once the browser has decoded it.
    const card = document.querySelector('#hx');
    piece(() => {
      const wanted = () => !document.hidden && !!card.querySelector('.swc .f.priv, .swc .f .where.priv');
      const T = { w: 11, h: 18, cols: 20, rows: 7 }, c = Object.assign(document.createElement('canvas'), { width: T.w * T.cols * 2, height: T.h * T.rows * 2 }), ctx = c.getContext('2d');
      const at = Array.from({ length: T.cols * T.rows }, () => (Math.random() * LIGHT.length) | 0), rgb = ink(), strong = matchMedia('(prefers-color-scheme: dark)').matches ? 0.11 : 0.14;
      const draw = () => {
        ctx.setTransform(2, 0, 0, 2, 0, 0); ctx.clearRect(0, 0, c.width, c.height);
        ctx.font = `11px ${MONO}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = `rgba(${rgb},${strong})`;
        at.forEach((g, i) => ctx.fillText(LIGHT[g], (i % T.cols) * T.w + T.w / 2, Math.floor(i / T.cols) * T.h + T.h / 2));
        const url = c.toDataURL(), img = new Image();
        img.onload = () => { if (!over) card.style.setProperty('--cipher', `url(${url})`); };      // (not once stopped: the tile can decode after)
        img.src = url;
      };
      let timer = 0;
      const step = () => {
        if (!wanted()) return;
        for (let n = 4; n > 0; n--) { const i = (Math.random() * at.length) | 0; at[i] = Math.max(0, Math.min(LIGHT.length - 1, at[i] + (Math.random() < 0.5 ? -1 : 1))); }
        draw();
      };
      const first = new MutationObserver(() => begin());
      const begin = () => { if (!wanted()) return; first.disconnect(); draw(); if (!still()) timer = setInterval(step, 700); };
      first.observe(card, { childList: true, subtree: true });
      begin();
      return () => { clearInterval(timer); first.disconnect(); };
    });
    ends.push(() => card.style.removeProperty('--cipher'));

    // 3. the stamp, and the light behind each side. Both are read from the asset's own mark (the page's #tk-… symbol, or the
    // image a token outside that set has), so every asset the card can name is covered and none is listed or redrawn by hand.
    // The card redraws itself, so the one canvas is put back into the current "To" side whenever the card changes.
    {
      const stamp = canvasOf('gx-stamp');
      let art = null, shown = '', paint = null;
      // the side a move goes into is the one after the arrow between the two ("To", "You earn"); it is stamped when it names an asset
      const toSide = () => [...card.querySelectorAll('.swc .mid + .f')].find((f) => f.offsetParent && f.querySelector('.coin')) || null;
      const markOf = (f) => { const c = f?.querySelector('.coin'); return c?.querySelector('svg.tk use')?.getAttribute('href') || c?.querySelector('img.tk')?.getAttribute('src') || ''; };
      // the asset's colour: the average of its mark's strongly coloured points. A mark with no colour in it gives none.
      const tones = new Map();
      const toneOf = (key) => tones.get(key) || tones.set(key, new Promise((go) => whenIdle(() => go(read(key, 48)))).then((m) => {
        if (!m) return '';
        const d = m.x.getImageData(0, 0, m.n, m.n).data;
        let r = 0, g = 0, b = 0, k = 0;
        for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 128) continue; const hi = high(d, i); if (hi > 90 && (hi - low(d, i)) / hi > 0.45) { r += d[i]; g += d[i + 1]; b += d[i + 2]; k++; } }
        return k > (m.n * m.n) / 900 ? `rgb(${Math.round(r / k)},${Math.round(g / k)},${Math.round(b / k)})` : '';
      })).get(key);
      // right of centre, turned about 22° clockwise, and a quarter taller than the side, so its disc runs off the edge like a stamp that missed the paper;
      // never wider than six tenths of the side, so on a narrow phone it stays clear of the amount
      const strike = (ctx, w, h) => { if (!paint) return; const d = Math.min(Math.max(h * 1.275, 133), w * 0.6); ctx.translate(w * 0.66, h * 0.5); ctx.rotate(0.38); ctx.drawImage(paint, -d / 2, -d / 2, d, d); };
      const place = () => {
        for (const f of card.querySelectorAll('.swc .f')) {   // the light behind each side
          const key = markOf(f);
          if (key && f.dataset.gxTone !== key) { f.dataset.gxTone = key; toneOf(key).then((t) => { if (t && f.dataset.gxTone === key) f.style.setProperty('--tone', t); }); }
        }
        const f = toSide(), key = markOf(f);
        if (!f || !key) { stamp.remove(); return; }
        if (stamp.parentNode !== f) f.append(stamp);
        if (key === shown) return;
        shown = key;
        paintOf(key).then((p) => { if (shown !== key || over) return; paint = p; if (art) art.again(); else art = picture(stamp, strike); });
      };
      const watch = new MutationObserver(place);
      watch.observe(card, { childList: true, subtree: true });
      place();
      pieces.push(() => { art?.stop(); art = paint ? picture(stamp, strike) : null; });
      ends.push(() => { watch.disconnect(); art?.stop(); stamp.remove(); for (const f of card.querySelectorAll('.swc .f[data-gx-tone]')) { delete f.dataset.gxTone; f.style.removeProperty('--tone'); } });
    }
  }
  return () => { over = true; ends.splice(0).forEach((end) => end()); };
}
