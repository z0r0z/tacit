// water.js: a pool of cipher. A bright line for the surface, slow dim cipher underneath. It is one
// sprite whose columns each ride at the height of the surface there, so waves and a rising level
// move smoothly instead of a row at a time.

import { clamp01, grain, TAU, DH } from "/starfish/glyph/engine.js?cb=88650780";

let shift = new Float32Array(0);

/**
 *   surface(x) -> y of the waterline at x
 *   time, period   the water's own clock and the length after which it repeats
 *   level          overall brightness;  line: brightness of the surface line;  solid: 0..1, how much it hides what is behind it
 *   floor          the least light a cell of water has (0: the dimmest water is left out, and only its currents show)
 */
export function water(F, { surface, time, period, level = 1, line = 0.9, solid = 1, floor = 0.07 }) {
  const hide = Math.round(255 * solid);
  const w = clamp01(time / period), z = time * 0.42, zP = period * 0.42;
  const slide = Math.sin((time / period) * TAU) * 0.5;
  const COLS = F.COLS, CW = F.CW, CH = F.CH, DEEP = F.ROWS + 2;      // the stage's own glyph cell
  if (shift.length !== COLS) shift = new Float32Array(COLS);
  const sp = F.cellSprite(COLS, DEEP), L = sp.light, M = sp.mask;
  for (let c = 0; c < COLS; c++) {
    const x = (c + 0.5) * CW, top = (shift[c] = surface(x));
    const rows = Math.min(DEEP, Math.ceil((DH - top) / CH) + 1);   // as far down as the frame goes
    for (let r = 0, i = c; r < DEEP; r++, i += COLS) {
      if (r >= rows) { L[i] = 0; M[i] = 0; continue; }
      M[i] = hide;
      if (r === 0) { L[i] = line; continue; }
      const depth = (r + 0.5) * CH;
      const a = grain(x * 0.011 + slide, depth * 0.027, z) * (1 - w) + grain(x * 0.011 + slide, depth * 0.027, z - zP) * w;
      const b = grain(x * 0.05, depth * 0.09 + 40, z * 1.7) * (1 - w) + grain(x * 0.05, depth * 0.09 + 40, (z - zP) * 1.7) * w;
      // slow currents of brighter cipher in dim cipher, a glow under the surface, dimmer with depth
      let v = clamp01((a * 0.78 + b * 0.22 - 0.34) / 0.3);
      v = v * v * (3 - 2 * v);
      // never so dim that a cell drops out: still water is dim all over, not patchy
      L[i] = Math.max(floor * Math.min(1, level * 3), (0.105 + 0.27 * v + 0.12 * Math.exp(-depth / 26)) * (1 - 0.36 * clamp01(depth / 380)) * level);
    }
  }
  F.place(sp, 0, 0, { shift });
}
