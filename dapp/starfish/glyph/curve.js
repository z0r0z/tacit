// The curve breaks. A curve trembles, cracks and bursts; the pieces fly apart, slow and hang in
// the air, then pull together into the starfish. Nothing falls. The curve is y^2 = x^3 + 3.

import { clamp01, ease, span, lin, mix, rnd, TAU, grain, project } from "/starfish/glyph/engine.js?cb=ab298180";
import { createStarfish, starView } from "/starfish/glyph/starfish.js?cb=29820fb3";

const T = 10.5, N = 2600, SHARDS = 44;
const BOOM = 2.95, GATHER = 3.85, DRAG = 2.3;
const BLAST = [420, 270];
const X0 = 480 - 0.75 * 105;             // where the curve's y axis stands on the stage
const at = (v) => { const y = mix(-4.4, 4.4, v); return [480 + (Math.cbrt(y * y - 3) - 0.75) * 105, 270 - y * 58]; };
const CRACKS = [0.13, 0.27, 0.41, 0.5, 0.6, 0.74, 0.88].map((v, i) => [v, 1.5 + i * 0.19 + (i % 2) * 0.08]);

/** When things happen on this clip's clock, for the sound. */
export const CURVE_AT = { TREMBLE: 1.1, BOOM, GATHER, CRACKS: CRACKS.map(([v, when]) => [v, when]), FORMS: [6.5, 7.7] };

export function curve(G, accent) {
  const star = createStarfish(G, accent);
  /** place: where the starfish is and how big, if not in the middle: { x, y, scale }. */
  const viewAt = (t, place) => starView(place ? place.x : 480, place ? place.y : 264, place ? place.scale : 1.02, { tip: -0.42, sway: 0.22 * Math.sin((t / T) * TAU) });
  const shards = Array.from({ length: SHARDS }, (_, j) => {
    const [x, y] = at((j + 0.5) / SHARDS);
    const dx = x - BLAST[0], dy = y - BLAST[1], d = Math.sqrt(dx * dx + dy * dy) || 1, speed = 200 + rnd(j, 31) * 520;
    const off = (rnd(j, 32) - 0.5) * 0.9, ca = Math.cos(off), sa = Math.sin(off);   // not all straight out from the blast
    return { x, y, vx: ((dx * ca - dy * sa) / d) * speed, vy: ((dx * sa + dy * ca) / d) * speed * 0.8, turn: (rnd(j, 33) - 0.5) * 9 };
  });
  const bits = Array.from({ length: N }, (_, i) => {
    const v = rnd(i, 1), [x, y] = at(v), j = Math.min(SHARDS - 1, Math.floor(v * SHARDS));
    const ox = x + (rnd(i, 2) - 0.5) * 8 - shards[j].x, oy = y + (rnd(i, 3) - 0.5) * 8 - shards[j].y;
    return { j, ox, oy, ph: rnd(i, 4) * TAU, jx: (rnd(i, 5) - 0.5) * 90, jy: (rnd(i, 6) - 0.5) * 90, starts: GATHER + rnd(i, 7) * 1.5, curl: rnd(i, 8) - 0.5, light: 0.55 + rnd(i, 9) * 0.45, spot: star.skinPoint(i, rnd, [0, 0, 0]) };
  });
  const p2 = [0, 0];

  /** The curve, drawn from `from` to `to` of its length, shaking by `shake` px, with gaps where it has cracked. */
  function stroke(ctx, t, from, to, shake, level) {
    ctx.strokeStyle = `rgba(255,255,255,${level})`;
    ctx.lineWidth = 8;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    let open = false;
    ctx.beginPath();
    for (let s = 0; s <= 220; s++) {
      const v = s / 220;
      let gap = v < from || v > to;
      for (const [c, when] of CRACKS) if (t > when && Math.abs(v - c) < 0.006 + 0.012 * lin(t, when, BOOM)) gap = true;
      if (gap) { open = false; continue; }
      const [x, y] = at(v);
      const px = x + (grain(v * 9, t * 13, 1) - 0.5) * 2 * shake, py = y + (grain(v * 9, t * 13, 7) - 0.5) * 2 * shake;
      if (open) ctx.lineTo(px, py); else { ctx.moveTo(px, py); open = true; }
    }
    ctx.stroke();
  }

  return {
    name: "The curve breaks", T, line: "Hash-based proofs.",
    star, viewAt,
    /** o.intro 0..1: only the curve, being drawn.  o.film: no loop back to a new curve.  o.release: [from, to] when the starfish fades.
     *  o.place: see viewAt.  o.tone: how much accent each arm carries. */
    draw(F, t, o = {}) {
      const ctx = F.back;
      if (o.intro !== undefined) {
        ctx.fillStyle = F.grey(1, 0.2 * ease(clamp01(o.intro * 1.6)));
        ctx.fillRect(150, 270, 660, 4.875);
        ctx.fillRect(X0 - 1.5, 30, 3, 480);
        stroke(ctx, 0, 0, ease(clamp01(o.intro)), 0, 0.95);
        return;
      }
      const release = o.release || [9.4, 10.0];
      // the axes it is drawn on
      const axes = 0.2 * (1 - span(t, BOOM + 0.2, BOOM + 1.4) + (o.film ? 0 : span(t, 9.5, 10.3)));
      if (axes > 0.01) {
        ctx.fillStyle = F.grey(1, axes);
        ctx.fillRect(150, 270, 660, 4.875);
        ctx.fillRect(X0 - 1.5, 30, 3, 480);
      }
      const view = viewAt(t, o.place);
      star.set({ tone: o.tone || [1, 0, 0, 0, 0], wave: t / T });
      F.solid({ sdf: star.sdf, shade: star.shade, hull: star.hull(view), view, bound: 238, drift: t * 24, loopDrift: T * 24, fade: span(t, 6.5, 7.7) * (1 - span(t, ...release)) });

      if (t < BOOM) {
        stroke(ctx, t, 0, 1, 5.5 * Math.pow(lin(t, 1.1, BOOM), 2), 0.95);
        for (const [c, when] of CRACKS) {
          const age = t - when;
          if (age > 0 && age < 0.22) { const [x, y] = at(c); for (let k = 0; k < 9; k++) F.dot(x + (rnd(k, c * 100) - 0.5) * 26, y + (rnd(k, c * 200) - 0.5) * 26, 1 - age / 0.22, accent); }
        }
      } else if (t > 9.65 && !o.film) {
        stroke(ctx, t, 0, ease(lin(t, 9.65, T - 0.05)), 0, 0.95); // a new curve is drawn for the next loop
      }

      if (t >= BOOM) {
        const age = t - BOOM, shown = 1 - span(t, 6.8, 7.8);
        const kick = Math.exp(-age * 7);
        F.jolt = [Math.sin(age * 71) * 11 * kick, Math.cos(age * 57) * 9 * kick];
        F.hits.push([BLAST[0], BLAST[1], BOOM, 520, 1.3], [BLAST[0], BLAST[1], BOOM + 0.14, 340, 0.7]);
        if (shown > 0.01) {
          for (const b of bits) {
            const s = shards[b.j];
            // it flies out as part of its shard, the air slows it, and it hangs there, coming apart and drifting
            const u = (1 - Math.exp(-DRAG * age)) / DRAG, spread = 1 - Math.exp(-1.5 * age);
            const ca = Math.cos(s.turn * u), sa = Math.sin(s.turn * u);
            const x = s.x + s.vx * u + b.ox * ca - b.oy * sa + b.jx * spread + Math.sin(age * 1.3 + b.ph) * 4 * spread;
            const y = s.y + s.vy * u + b.ox * sa + b.oy * ca + b.jy * spread + Math.cos(age * 1.1 + b.ph) * 4 * spread;
            const k = ease(clamp01((t - b.starts) / 2.1));
            if (k <= 0) { F.dot(x, y, b.light * (1 - 0.3 * spread)); continue; }
            project(view, b.spot, p2);
            const arc = Math.sin(Math.PI * k) * 60 * b.curl;
            F.dot(mix(x, p2[0], k) + arc, mix(y, p2[1], k), mix(b.light * 0.7, 0.86, k) * shown);
          }
        }
      }
    },
  };
}
