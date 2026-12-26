// coin-solid.js: a coin as a solid for the glyph stage: a milled edge, a rim, and its mark struck on both faces.
import { coin, markRgb } from "/starfish/glyph/coins.js?cb=d51ff185";

/* A solid coin of radius 100 with the same mark on both faces. The mark is read from a picture M x M, one pixel to a unit.
   kind: one of coins.js's, in its one colour; or a painter (ctx, M) that draws a mark in its own colours on a clear ground, or that picture itself, M x M (an ImageData). */
const R = 100, HALF = 9;
export const M = 200;
export function coinSolid(G, kind) {
  const own = typeof kind !== "string";
  const struck = () => {
    const c = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(M, M) : Object.assign(document.createElement("canvas"), { width: M, height: M });
    const x = c.getContext("2d", { willReadFrequently: true });
    if (own) kind(x, M); else coin(x, { grey: () => "rgb(0,0,0)", tint: () => "rgb(255,255,255)" }, M / 2, M / 2, R, kind);
    return x.getImageData(0, 0, M, M);
  };
  const d = (kind.data ? kind : struck()).data, ink = own ? 0 : G.inkId(markRgb(kind));
  return {
    bound: 102, slab: [-HALF - 1, HALF + 1], edge: false,
    /** Nearly all of what is seen of a coin is the flat of its face, and there it looks straight out. */
    normal(px, py, pz, s) {
      if (px * px + py * py > 92 * 92 || (pz > 0 ? pz : -pz) < 7.5) return false;
      s.nx = 0; s.ny = 0; s.nz = pz > 0 ? 1 : -1;
      return true;
    },
    sdf(px, py, pz, hit) {
      hit.kind = 1;
      const a = Math.sqrt(px * px + py * py) - (R - 4), b = Math.abs(pz) - (HALF - 4), ox = a > 0 ? a : 0, oy = b > 0 ? b : 0;
      return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(a, b), 0) - 4;
    },
    shade(s) {
      const r = Math.sqrt(s.px * s.px + s.py * s.py);
      if (Math.abs(s.nz) < 0.6 || r > R - 3) return 0.3 + 0.5 * s.facing + 0.16 * Math.cos(Math.atan2(s.py, s.px) * 60);     // the reeded edge
      if (r > 82) return 0.52 + 0.45 * s.facing;
      const u = Math.round((s.pz > 0 ? s.px : -s.px) + M / 2), v = Math.round(M / 2 - s.py);
      const at = (v * M + u) * 4;
      if (u >= 0 && v >= 0 && u < M && v < M && (own ? d[at + 3] > 110 : d[at] > 110)) { s.ink = own ? G.inkId(`${d[at] & 248},${d[at + 1] & 248},${d[at + 2] & 248}`) : ink; return 0.62 + 0.38 * s.facing; }
      return r > 77 ? 0.05 : 0.13 + 0.13 * s.facing;
    },
  };
}
