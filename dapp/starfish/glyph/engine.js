// engine.js: the glyph stage every Starfish picture on the page is drawn on.
//
// The picture is laid out in a 960 x 540 box and scaled to the canvas; a stage may show only a
// window of that box (crop) and may leave its ground clear so the card under it shows through. Each frame a scene paints
// onto two hidden canvases at ONE PIXEL PER GLYPH CELL (back and front), may trace one solid
// between them, and the engine turns the result into glyphs. Everything is a pure function of the
// loop clock t, so a clip can be frozen or captured frame by frame.
//
// It runs wherever there is a canvas: on the page, or in a worker on an OffscreenCanvas. A stage can
// take a coarser glyph cell than the fine one (grid), so a small picture keeps glyphs the eye can
// make out and a slow machine has fewer of them to work out and draw.

export const RAMP = ".,:;'-+/\\|!*=%#&$@";
export const MONO = 'ui-monospace, "SF Mono", Menlo, monospace';
export const INK = "#0c0d0f";
export const PAPER = "236,231,222";

export const DW = 960, DH = 540;
export const CW = 3, CH = 4.875, FONT = 5.25;       // a fine glyph cell: 320 x 110 of them
export const COLS = DW / CW, ROWS = Math.floor(DH / CH), PADY = (DH - ROWS * CH) / 2;
const FW = 12, FH = 19.5;                           // a cell of the quiet field behind everything: 4 x 4 fine cells
const FCOLS = DW / FW, FROWS = Math.floor(DH / FH);
export const CAM = 1750;                            // the eye's distance from a traced solid, in its units

export const clamp01 = (v) => Math.max(0, Math.min(1, v));
export const ease = (v) => (v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2);
export const easeOut = (v) => 1 - Math.pow(1 - clamp01(v), 3);
export const easeIn = (v) => Math.pow(clamp01(v), 3);
export const span = (t, from, to) => ease(clamp01((t - from) / (to - from)));
export const lin = (t, from, to) => clamp01((t - from) / (to - from));
export const mix = (a, b, v) => a + (b - a) * v;
export const hash2 = (a, b) => { let h = Math.imul(a, 374761393) ^ Math.imul(b, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return (h ^ (h >>> 16)) >>> 0; };
/** A fixed number 0..1 for item i, stream k. */
export const rnd = (i, k = 0) => hash2(i + 1, k + 7) / 4294967295;
export const TAU = Math.PI * 2;

export function grain(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const at = (i, j, k) => {
    let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 2147483647);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz);
  const m = (a, b, v) => a + (b - a) * v;
  return m(
    m(m(at(xi, yi, zi), at(xi + 1, yi, zi), sx), m(at(xi, yi + 1, zi), at(xi + 1, yi + 1, zi), sx), sy),
    m(m(at(xi, yi, zi + 1), at(xi + 1, yi, zi + 1), sx), m(at(xi, yi + 1, zi + 1), at(xi + 1, yi + 1, zi + 1), sx), sy),
    sz,
  );
}

/* ---- rotations, as row-major 3 x 3 matrices taking the object's space into the view's ---- */
export const rotX = (a) => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c]; };
export const rotY = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
export const rotZ = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1]; };
export const mul = (a, b) => [
  a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
  a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
  a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
];
/** Where a point of a solid lands on the stage: the same lens the tracer uses. */
export function project(view, p, out = [0, 0]) {
  const { m, cx, cy, scale } = view;
  const vx = m[0] * p[0] + m[1] * p[1] + m[2] * p[2];
  const vy = m[3] * p[0] + m[4] * p[1] + m[5] * p[2];
  const vz = m[6] * p[0] + m[7] * p[1] + m[8] * p[2];
  const k = CAM / (CAM - vz);
  out[0] = cx + scale * vx * k;
  out[1] = cy - scale * vy * k;
  return out;
}

const makeCanvas = (w, h) => {
  if (typeof OffscreenCanvas === "function") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return c;
};

/**
 *   crop   [x, y, w, h] of the 960 x 540 box this canvas shows; the canvas takes that shape
 *   clear  true: nothing is painted behind the glyphs
 *   grid   the glyph cell, in fine cells: 1 is the cell the clips were drawn for, 2 is twice as wide and as tall
 *   cull   false: a solid is traced in every cell it could reach, hull or no hull (to check a hull against)
 */
export function createStage(canvas, { crop = [0, 0, DW, DH], clear = false, grid = 1, cull = true } = {}) {
  const ctx = canvas.getContext("2d");
  const [KX, KY, KW, KH] = crop;
  const gw = CW * grid, gh = CH * grid, gfont = FONT * grid;
  const gcols = Math.ceil(DW / gw - 1e-6), grows = Math.floor(DH / gh), gpad = (DH - grows * gh) / 2;
  // the cells and the field cells that fall inside the window (one more all round, for a jolt)
  const C0 = Math.max(0, Math.floor(KX / gw) - 1), C1 = Math.min(gcols - 1, Math.ceil((KX + KW) / gw));
  const R0 = Math.max(0, Math.floor((KY - gpad) / gh) - 1), R1 = Math.min(grows - 1, Math.ceil((KY + KH - gpad) / gh));
  const WC = C1 - C0 + 1, WR = R1 - R0 + 1;
  const layer = () => makeCanvas(gcols, grows).getContext("2d", { willReadFrequently: true });
  const back = layer(), front = layer();
  const N = gcols * grows;
  const sLight = new Float32Array(N), sInk = new Uint8Array(N), sPat = new Float32Array(N);
  const outLight = new Float32Array(N), outInk = new Uint16Array(N), outJit = new Float32Array(N);
  const cover = new Float32Array(FCOLS * FROWS);
  const dLight = new Float32Array(N), dInk = new Uint16Array(N), dX = new Float32Array(N), dY = new Float32Array(N);
  const outDx = new Float32Array(N), outDy = new Float32Array(N), outTop = new Uint8Array(N), occ = new Float32Array(N);

  /* Sprites: small glyph pictures that keep their own grid and are set down anywhere, so a thing
     that moves slides between the cells instead of stepping from one to the next. */
  const pools = new Map(), placed = [];
  function spriteOf(cw, ch, painted) {
    const key = (painted ? "p" : "c") + cw + "x" + ch;
    let pool = pools.get(key);
    if (!pool) pools.set(key, (pool = { used: 0, items: [] }));
    let sp = pool.items[pool.used++];
    if (!sp) {
      sp = { cw, ch, light: new Float32Array(cw * ch), ink: new Uint16Array(cw * ch), mask: new Uint8Array(cw * ch), ctx: null, read: false };
      if (painted) sp.ctx = makeCanvas(cw, ch).getContext("2d", { willReadFrequently: true });
      pool.items.push(sp);
    }
    if (sp.ctx) { sp.ctx.setTransform(1, 0, 0, 1, 0, 0); sp.ctx.clearRect(0, 0, cw, ch); sp.ctx.setTransform(1 / gw, 0, 0, 1 / gh, 0, 0); sp.read = false; }
    return sp;
  }
  /** How much of what lies under stage point (gx, gy) a placed sprite hides, 0..1. */
  function hides(P, gx, gy) {
    if (gx < P.x0 || gx >= P.x1 || gy < P.y0 || gy >= P.y1) return 0;
    const k = P.clip;
    if (k && (gx < k[0] || gx > k[2] || gy < k[1] || gy > k[3])) return 0;
    const sp = P.sp, c = Math.floor((gx - P.x) / gw);
    if (c < 0 || c >= sp.cw) return 0;
    const r = Math.floor((gy - P.y - (P.shift ? P.shift[c] : 0)) / gh);
    if (r < 0 || r >= sp.ch) return 0;
    return (sp.mask[r * sp.cw + c] / 255) * P.alpha;
  }
  const cellImage = new ImageData(gcols, grows);

  /* Inks: a colour at 10 alpha steps, built once. Index 0 is the neutral. */
  const inks = [], inkIndex = new Map();
  const inkId = (rgb) => {
    let i = inkIndex.get(rgb);
    if (i === undefined) {
      i = inks.length;
      inks.push(Array.from({ length: 10 }, (_, k) => `rgba(${rgb},${(0.3 + (0.7 * (k + 1)) / 10).toFixed(3)})`));
      inkIndex.set(rgb, i);
    }
    return i;
  };
  inkId(PAPER);
  /** The ink for a painted pixel: grey paint is the neutral, coloured paint keeps its hue at full strength. */
  const paintInk = (r, g, b) => {
    const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
    if (hi - lo < 14) return 0;
    const k = 255 / hi;
    return inkId(`${(Math.round((r * k) / 8) * 8) | 0},${(Math.round((g * k) / 8) * 8) | 0},${(Math.round((b * k) / 8) * 8) | 0}`);
  };
  const FIELD_INK = Array.from({ length: 70 }, (_, i) => `rgba(${PAPER},${(i / 100).toFixed(2)})`);

  let scale = 1, dpr = 1;
  /** width: the canvas's width on the page in CSS pixels; ratio: the screen's device pixels to one of them. */
  function fit(width, ratio) {
    const w = width || (canvas.getBoundingClientRect ? canvas.getBoundingClientRect().width : 0);
    if (!w) return false;
    scale = w / KW;
    dpr = Math.min(2, ratio || (typeof devicePixelRatio === "number" ? devicePixelRatio : 1));
    const cw = Math.round(w * dpr), ch = Math.round(((w * KH) / KW) * dpr);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    return true;
  }

  const frame = {
    t: 0, T: 1, back, front, hits: [], jolt: [0, 0], shimmer: 1, fieldLevel: 1, texts: [],
    CW: gw, CH: gh, COLS: gcols, ROWS: grows,          // this stage's glyph cell and how many of them there are
    grey: (v, a = 1) => `rgba(${Math.round(255 * clamp01(v))},${Math.round(255 * clamp01(v))},${Math.round(255 * clamp01(v))},${a})`,
    tint: (rgb, v = 1, a = 1) => { const [r, g, b] = rgb.split(",").map(Number); return `rgba(${Math.round(r * v)},${Math.round(g * v)},${Math.round(b * v)},${a})`; },
    inkId,
    /** One glyph cell lit at stage position (x, y): a mote of dust. */
    dot(x, y, light, rgb) {
      if (light <= 0.05) return;
      const c = Math.floor(x / gw), r = Math.floor((y - gpad) / gh);
      if (c < 0 || r < 0 || c >= gcols || r >= grows) return;
      const i = r * gcols + c;
      if (light > dLight[i]) { dLight[i] = Math.min(1, light); dInk[i] = rgb ? inkId(rgb) : 0; dX[i] = x - (c + 0.5) * gw; dY[i] = y - gpad - (r + 0.5) * gh; }
    },
    /** A sprite to paint on: sp.ctx draws in stage pixels, from (0, 0) to (w, h). */
    sprite: (w, h) => spriteOf(Math.ceil(w / gw - 1e-6), Math.ceil(h / gh - 1e-6), true),
    /** A sprite filled by hand: set sp.light (0..1) and sp.mask (0..255, what it hides) for each of its cw x ch cells. */
    cellSprite: (cw, ch) => spriteOf(cw, ch, false),
    /**
     * Sets a sprite down with its top left corner at stage (x, y): any position, not only whole cells.
     *   alpha: fades it;  clip: [x0, y0, x1, y1] on the stage, nothing of it shows outside;
     *   shift: one extra y offset for each of its columns (a waterline);  seed: varies its glyphs
     */
    place(sp, x, y, { alpha = 1, clip = null, shift = null, seed = 0 } = {}) {
      if (alpha <= 0.01) return;
      if (sp.ctx && !sp.read) {
        const d = sp.ctx.getImageData(0, 0, sp.cw, sp.ch).data;
        for (let i = 0, j = 0; i < sp.cw * sp.ch; i++, j += 4) {
          const light = (Math.max(d[j], d[j + 1], d[j + 2]) / 255) * (d[j + 3] / 255);
          sp.light[i] = light; sp.mask[i] = d[j + 3]; sp.ink[i] = light > 0.04 ? paintInk(d[j], d[j + 1], d[j + 2]) : 0;
        }
        sp.read = true;
      }
      let lo = 0, hi = 0;
      if (shift) { lo = Infinity; hi = -Infinity; for (let c = 0; c < sp.cw; c++) { if (shift[c] < lo) lo = shift[c]; if (shift[c] > hi) hi = shift[c]; } }
      placed.push({ sp, x, y, alpha, clip, shift, seed, x0: x, x1: x + sp.cw * gw, y0: y + lo, y1: y + hi + sp.ch * gh });
    },
    /** Fills a paint layer cell by cell: fn(x, y) -> light 0..1 at a cell's centre. Call it before painting on that layer. */
    cells(layerCtx, fn) {
      const d = cellImage.data;
      for (let r = 0, j = 0; r < grows; r++) {
        const y = gpad + (r + 0.5) * gh;
        for (let c = 0; c < gcols; c++, j += 4) {
          const v = fn((c + 0.5) * gw, y);
          const g = v > 0 ? Math.min(255, Math.round(v * 255)) : 0;
          d[j] = d[j + 1] = d[j + 2] = g;
          d[j + 3] = g ? 255 : 0;
        }
      }
      layerCtx.putImageData(cellImage, 0, 0);
    },
    /** Real text over the glyphs, in stage units. */
    text(str, x, y, size, alpha = 1, rgb = PAPER, align = "center", weight = 500) { frame.texts.push([str, x, y, size, alpha, rgb, align, weight]); },
    solid,
  };

  /**
   * Traces one solid into the frame, between the back and front paint.
   *   sdf(x, y, z, hit) -> distance, sets hit.kind
   *   view: { m, cx, cy, scale }   m takes the object's space into the view's; cx, cy on the stage
   *   bound: radius of a ball round it;  shade(s) -> light 0..1, sets s.ink;  fade: 0..1;  gain: more light before the ramp (a solid seen at a slant)
   *   hull: where on the stage it can be at all, as tapered capsules of six numbers each
   *         (x0, y0, x1, y1, r0, r1). A cell outside every capsule is skipped without a ray.
   *   slab: [z0, z1], the solid's lowest and highest z in its own space: a ray is only walked between them.
   *   Both must never be too small. With neither, every cell in reach is traced, the whole way.
   */
  const hit = { kind: 0 }, probe = { kind: 0 };   // what the solid says of the point a ray stops at, and of the points round it
  const s = { kind: 0, px: 0, py: 0, pz: 0, nx: 0, ny: 0, nz: 0, dx: 0, dy: 0, dz: 0, lx: 0, ly: 0, lz: 0, facing: 0, edge: 0, ink: 0, vnz: 0 };
  const SUN = [-0.5, 0.6, 0.62];
  function solid({ sdf, view, bound, shade, fade = 1, gain = 1, drift = 0, loopDrift = 0, maxSteps = 96, hull = null, slab = null }) {
    if (fade <= 0.01) return;
    const { m, cx, cy, scale: sc } = view;
    // the eye and the light, taken into the object's space (the inverse of m is its transpose)
    const ox = m[6] * CAM, oy = m[7] * CAM, oz = m[8] * CAM;
    s.lx = m[0] * SUN[0] + m[3] * SUN[1] + m[6] * SUN[2];
    s.ly = m[1] * SUN[0] + m[4] * SUN[1] + m[7] * SUN[2];
    s.lz = m[2] * SUN[0] + m[5] * SUN[1] + m[8] * SUN[2];
    const reach = bound * sc * 1.16;
    const c0 = Math.max(C0, Math.floor((cx - reach) / gw)), c1 = Math.min(C1, Math.ceil((cx + reach) / gw));
    const r0 = Math.max(R0, Math.floor((cy - reach - gpad) / gh)), r1 = Math.min(R1, Math.ceil((cy + reach - gpad) / gh));
    const H = cull ? hull : null, HN = H ? H.length : 0, Z = cull ? slab : null;
    const ballTerm = CAM * CAM - bound * bound, far = CAM + bound + 200;
    const w = loopDrift > 0 ? clamp01(drift / loopDrift) : 0;
    for (let r = r0; r <= r1; r++) {
      const gy = gpad + (r + 0.5) * gh, v = -(gy - cy) / sc;
      for (let c = c0; c <= c1; c++) {
        const gx = (c + 0.5) * gw;
        if (HN) {
          let near = false;
          for (let h = 0; h < HN && !near; h += 6) {
            const bx = H[h + 2] - H[h], by = H[h + 3] - H[h + 1], px = gx - H[h], py = gy - H[h + 1];
            const len = bx * bx + by * by, q = len > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / len)) : 0;
            const ex = px - bx * q, ey = py - by * q, rad = H[h + 4] + (H[h + 5] - H[h + 4]) * q;
            near = ex * ex + ey * ey <= rad * rad;
          }
          if (!near) continue;
        }
        const u = (gx - cx) / sc;
        const inv = 1 / Math.sqrt(u * u + v * v + CAM * CAM);
        const wx = u * inv, wy = v * inv, wz = -CAM * inv;
        const dx = m[0] * wx + m[3] * wy + m[6] * wz;
        const dy = m[1] * wx + m[4] * wy + m[7] * wz;
        const dz = m[2] * wx + m[5] * wy + m[8] * wz;
        const along = ox * dx + oy * dy + oz * dz;
        const inside = along * along - ballTerm;
        if (inside < 0) continue;
        let at = -along - Math.sqrt(inside), end = far, kind = 0;
        if (Z) {
          // the ray comes into the solid's layer through one face and leaves through the other
          if (dz > -1e-6 && dz < 1e-6) { if (oz < Z[0] || oz > Z[1]) continue; }
          else {
            const ta = (Z[0] - oz) / dz, tb = (Z[1] - oz) / dz;
            if (ta < tb) { if (ta > at) at = ta; if (tb < end) end = tb; } else { if (tb > at) at = tb; if (ta < end) end = ta; }
            if (at >= end) continue;
          }
        }
        for (let step = 0; step < maxSteps && at < end; step++) {
          const d = sdf(ox + dx * at, oy + dy * at, oz + dz * at, hit);
          if (d < 1.1) { kind = hit.kind; break; }
          at += d * 0.9;
        }
        if (!kind) continue;
        const px = (s.px = ox + dx * at), py = (s.py = oy + dy * at), pz = (s.pz = oz + dz * at);
        s.kind = kind; s.dx = dx; s.dy = dy; s.dz = dz;
        const e = 2.4;
        const a = sdf(px + e, py - e, pz - e, probe), b = sdf(px - e, py - e, pz + e, probe);
        const cc = sdf(px - e, py + e, pz - e, probe), dd = sdf(px + e, py + e, pz + e, probe);
        let nx = a - b - cc + dd, ny = -a - b + cc + dd, nz = -a + b - cc + dd;
        const n = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
        s.nx = nx *= n; s.ny = ny *= n; s.nz = nz *= n;
        s.facing = Math.max(0, nx * s.lx + ny * s.ly + nz * s.lz);
        s.edge = Math.pow(1 - Math.max(0, -(nx * dx + ny * dy + nz * dz)), 2.4);
        s.ink = 0;
        let light = shade(s, hit);
        // a grain fixed to the object and sliding down it; two copies are blended so the slide loops
        let pattern = grain(px * 0.034, (py + drift) * 0.034, pz * 0.034);
        if (w > 0) pattern = pattern * (1 - w) + grain(px * 0.034, (py + drift - loopDrift) * 0.034, pz * 0.034) * w;
        light = clamp01(light * gain * (0.84 + 0.3 * pattern)) * fade;
        if (light < 0.05) continue;
        const i = r * gcols + c;
        sLight[i] = light; sInk[i] = s.ink; sPat[i] = pattern;
      }
    }
  }

  const zones = [], FADE = 16;
  function quiet(gx, gy) {
    let q = 0;
    for (const z of zones) {
      const dx = gx < z[0] ? z[0] - gx : gx > z[2] ? gx - z[2] : 0, dy = gy < z[1] ? z[1] - gy : gy > z[3] ? gy - z[3] : 0;
      const d = dx > dy ? dx : dy;
      if (d < FADE) { const v = z[4] * (1 - d / FADE); if (v > q) q = v; }
    }
    return q;
  }
  const prof = [0, 0, 0, 0, 0]; // ms spent in: the scene, reading and mixing the layers, the field, the glyphs; frames
  function render(scene, t, opts = {}) {
    frame.t = t; frame.T = scene.T; frame.hits = []; frame.jolt = [0, 0]; frame.shimmer = 1; frame.fieldLevel = 1; frame.texts = [];
    frame.opts = opts;
    for (const l of [back, front]) {
      l.setTransform(1, 0, 0, 1, 0, 0);
      l.clearRect(0, 0, gcols, grows);
      l.setTransform(1 / gw, 0, 0, 1 / gh, 0, -gpad / gh);
    }
    sLight.fill(0);
    dLight.fill(0);
    occ.fill(0);
    placed.length = 0;
    for (const pool of pools.values()) pool.used = 0;
    const p0 = performance.now();
    scene.draw(frame, t);
    const p1 = performance.now();
    if (opts.caption && scene.line) frame.text(scene.line, DW / 2, DH - 30, 15, 0.72);

    const B = back.getImageData(C0, R0, WC, WR).data, F = front.getImageData(C0, R0, WC, WR).data;
    cover.fill(0);
    const bucket = Math.floor(t / 0.15 + 1e-6);
    for (let r = R0, j = 0; r <= R1; r++) {
      for (let c = C0, i = r * gcols + C0; c <= C1; c++, i++, j += 4) {
        let light = (Math.max(B[j], B[j + 1], B[j + 2]) / 255) * (B[j + 3] / 255);
        let ink = light > 0.04 ? paintInk(B[j], B[j + 1], B[j + 2]) : 0;
        let jit = (hash2(c, r) / 4294967295 - 0.5) * 2.2;
        if (sLight[i] > 0) { light = sLight[i]; ink = sInk[i]; jit = (sPat[i] - 0.5) * 3; }
        let top = 0, ox = 0, oy = 0;
        const fa = F[j + 3] / 255;
        if (fa > 0.02) {
          top = 1;
          const fl = (Math.max(F[j], F[j + 1], F[j + 2]) / 255) * fa;
          const under = light * (1 - fa);
          if (fl >= under) { ink = paintInk(F[j], F[j + 1], F[j + 2]); jit = (hash2(c, r) / 4294967295 - 0.5) * 2.2; }
          light = fl + under;
        }
        if (dLight[i] > light) { light = dLight[i]; ink = dInk[i]; jit = (hash2(c, r) / 4294967295 - 0.5) * 2.2; top = 1; ox = dX[i]; oy = dY[i]; }
        // a few cells move one step along the ramp every 150 ms: live cipher, shading untouched
        if (frame.shimmer > 0 && hash2(i, bucket) / 4294967295 < 0.03 * frame.shimmer) jit += hash2(bucket, i) & 1 ? 1 : -1;
        outLight[i] = light; outInk[i] = ink; outJit[i] = jit; outTop[i] = top; outDx[i] = ox; outDy[i] = oy;
      }
    }
    // sprites hide the back of the picture under them (the front paint and the dust stay on top)
    for (const P of placed) {
      const c0 = Math.max(C0, Math.floor(P.x0 / gw)), c1 = Math.min(C1, Math.floor(P.x1 / gw));
      const r0 = Math.max(R0, Math.floor((P.y0 - gpad) / gh)), r1 = Math.min(R1, Math.floor((P.y1 - gpad) / gh));
      for (let r = r0; r <= r1; r++) {
        const gy = gpad + (r + 0.5) * gh;
        for (let c = c0; c <= c1; c++) {
          const o = hides(P, (c + 0.5) * gw, gy);
          if (o <= 0) continue;
          const i = r * gcols + c;
          if (!outTop[i]) outLight[i] *= 1 - o;
          if (o > occ[i]) occ[i] = o;
        }
      }
    }
    // real text gets a quiet zone: the glyphs under it and close round it fade out
    zones.length = 0;
    for (const [str, x, y, size, alpha, , align] of frame.texts) {
      if (alpha <= 0.01) continue;
      const w = str.length * size * 0.602, x0 = align === "left" ? x : align === "right" ? x - w : x - w / 2;
      zones.push([x0 - 10, y - size * 0.62, x0 + w + 10, y + size * 0.62, Math.min(1, alpha * 1.7)]);
    }
    for (const z of zones) {
      const c0 = Math.max(C0, Math.floor((z[0] - FADE) / gw)), c1 = Math.min(C1, Math.floor((z[2] + FADE) / gw));
      const r0 = Math.max(R0, Math.floor((z[1] - FADE - gpad) / gh)), r1 = Math.min(R1, Math.floor((z[3] + FADE - gpad) / gh));
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const q = quiet((c + 0.5) * gw, gpad + (r + 0.5) * gh);
        if (q <= 0) continue;
        const i = r * gcols + c;
        outLight[i] *= 1 - q;
        if (q > occ[i]) occ[i] = q;
      }
    }
    for (let r = R0; r <= R1; r++) {
      const fr = Math.min(FROWS - 1, Math.floor((gpad + r * gh) / FH)) * FCOLS;
      for (let c = C0, i = r * gcols + C0; c <= C1; c++, i++) {
        const v = outLight[i] > occ[i] ? outLight[i] : occ[i];
        if (v > 0.06) { const f = fr + Math.floor((c * gw) / FW); if (v > cover[f]) cover[f] = v; }
      }
    }

    const p2 = performance.now();
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, -KX * dpr * scale, -KY * dpr * scale);
    if (clear) ctx.clearRect(KX, KY, KW, KH);
    else { ctx.fillStyle = INK; ctx.fillRect(KX, KY, KW, KH); }
    ctx.translate(frame.jolt[0], frame.jolt[1]);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // the quiet field: almost not there, until something hits the table
    if (frame.fieldLevel > 0) {
      ctx.font = `13px ${MONO}`;
      for (let r = 0; r < FROWS; r++) {
        for (let c = 0; c < FCOLS; c++) {
          const x = (c + 0.5) * FW, y = (r + 0.5) * FH + (DH - FROWS * FH) / 2;
          if (x < KX - FW || x > KX + KW + FW || y < KY - FH || y > KY + KH + FH) continue;
          const h = hash2(c * 7 + 3, r * 13 + 5);
          let a = 0.05 + ((h >>> 8) % 100) / 100 * 0.03;
          let push = 0;
          for (const [hx, hy, t0, speed, strength] of frame.hits) {
            const age = t - t0;
            if (age < 0 || age > 2.4) continue;
            const ex = x - hx, ey = y - hy, d = Math.sqrt(ex * ex + ey * ey) - age * speed;
            push += strength * Math.exp(-(d * d) / 420) * Math.max(0, 1 - age / 2.4);
          }
          a = (a + push * 0.24) * frame.fieldLevel * (1 - clamp01(cover[r * FCOLS + c] * 2.2));
          if (a < 0.03) continue;
          let g = h % 10;
          if (frame.shimmer > 0 && hash2(h, bucket) % 100 < 2) g = (g + 1) % 10;
          if (push > 0.2) g = Math.min(RAMP.length - 1, g + Math.round(push * 3));
          ctx.fillStyle = FIELD_INK[Math.min(69, Math.round(a * 100))];
          ctx.fillText(RAMP[g], x, y);
        }
      }
    }

    const p3 = performance.now();
    ctx.font = `${gfont}px ${MONO}`;
    let lastStyle = "";
    for (let r = R0; r <= R1; r++) {
      const y = gpad + (r + 0.5) * gh;
      for (let c = C0, i = r * gcols + C0; c <= C1; c++, i++) {
        const light = outLight[i];
        if (light < 0.06) continue;
        const g = Math.max(0, Math.min(RAMP.length - 1, Math.floor(light * RAMP.length + outJit[i])));
        const style = inks[outInk[i]][Math.min(9, Math.floor(light * 10))];
        if (style !== lastStyle) { ctx.fillStyle = style; lastStyle = style; }
        ctx.fillText(RAMP[g], (c + 0.5) * gw + outDx[i], y + outDy[i]);
      }
    }
    // the sprites, each on its own grid
    for (let k = 0; k < placed.length; k++) {
      const P = placed[k], sp = P.sp, cw = sp.cw, clip = P.clip;
      for (let c = 0; c < cw; c++) {
        const gx = P.x + (c + 0.5) * gw;
        if (gx < KX - gw || gx > KX + KW + gw || (clip && (gx < clip[0] || gx > clip[2]))) continue;
        const top = P.y + (P.shift ? P.shift[c] : 0), gc = Math.floor(gx / gw);
        for (let r = 0; r < sp.ch; r++) {
          const gy = top + (r + 0.5) * gh;
          if (gy > KY + KH + gh) break;
          if (gy < KY - gh || (clip && (gy < clip[1] || gy > clip[3]))) continue;
          const idx = r * cw + c;
          let light = sp.light[idx] * P.alpha;
          if (light < 0.06) continue;
          const gr = Math.floor((gy - gpad) / gh);
          if (gc >= 0 && gc < gcols && gr >= 0 && gr < grows) { const i = gr * gcols + gc; if (outTop[i] && outLight[i] > 0.06) continue; }
          for (let j = k + 1; j < placed.length && light >= 0.06; j++) { const o = hides(placed[j], gx, gy); if (o > 0) light *= 1 - o; }
          if (zones.length) light *= 1 - quiet(gx, gy);
          if (light < 0.06) continue;
          let jit = (hash2(c + P.seed * 131, r + P.seed * 17) / 4294967295 - 0.5) * 2.2;
          if (frame.shimmer > 0 && hash2(idx + P.seed * 977, bucket) / 4294967295 < 0.03 * frame.shimmer) jit += hash2(bucket, idx) & 1 ? 1 : -1;
          const g = Math.max(0, Math.min(RAMP.length - 1, Math.floor(light * RAMP.length + jit)));
          const style = inks[sp.ink[idx]][Math.min(9, Math.floor(light * 10))];
          if (style !== lastStyle) { ctx.fillStyle = style; lastStyle = style; }
          ctx.fillText(RAMP[g], gx, gy);
        }
      }
    }

    const p4 = performance.now();
    prof[0] += p1 - p0; prof[1] += p2 - p1; prof[2] += p3 - p2; prof[3] += p4 - p3; prof[4]++;
    for (const [str, x, y, size, alpha, rgb, align, weight] of frame.texts) {
      if (alpha <= 0.01) continue;
      ctx.font = `${weight} ${size}px ${MONO}`;
      ctx.textAlign = align;
      ctx.fillStyle = `rgba(${rgb},${alpha.toFixed(3)})`;
      ctx.fillText(str, x, y);
    }
  }

  return { fit, render, inkId, prof, grid };
}
