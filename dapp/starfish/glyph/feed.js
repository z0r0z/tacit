// The starfish at the top of the page. It lies there and sways; a TAC coin falls onto one arm,
// the arm sags, bends up and over and puts the coin in its mouth; two swallows, and it opens again.
// One loop: the sway and the grain come back to where they began.

import { ease, span, lin, mix, rnd, TAU, project } from "/starfish/glyph/engine.js?cb=88650780";
import { createStarfish, starView } from "/starfish/glyph/starfish.js?cb=ecc096db";
import { coinSprite, markRgb } from "/starfish/glyph/coins.js?cb=0e102ff4";

const T = 10.5, HOME = [480, 224], FOOD_R = 27;
const FEED = { arm: 4, fall: [2.0, 2.8], grab: [3.35, 4.45], gape: [3.7, 4.2], drop: [4.25, 4.7], gulp: [4.82, 5.28], open: [4.85, 5.75] };
/** The window of the stage the animal and its meal need. */
export const FEED_CROP = [246, 0, 468, 432];

export function feed(G, accent) {
  const star = createStarfish(G, accent);
  const crumbs = Array.from({ length: 16 }, (_, i) => ({ from: FEED.gulp[i % 2] + 0.06 + rnd(i, 131) * 0.16, vx: (rnd(i, 132) - 0.5) * 210, vy: -70 - rnd(i, 133) * 120, life: 0.55 + rnd(i, 134) * 0.5 }));
  const beat = (a, len) => (a > 0 && a < len ? Math.pow(Math.sin((Math.PI * a) / len), 2) : 0);
  const p3 = [0, 0, 0], p2 = [0, 0];

  return {
    name: "Feed", T,
    draw(F, t) {
      F.fieldLevel = 0;                        // it lies on the page itself, with no ground of its own
      const [cx, cy] = HOME, landed = t - FEED.fall[1], k = FEED.arm;
      // the arm sags when the coin lands and springs back; then it bends up and over, and straightens again
      const sag = landed > 0 ? Math.exp(-landed * 4.2) * Math.cos(landed * 13) * (1 - span(t, FEED.grab[0], FEED.grab[0] + 0.4)) : 0;
      const bend = ease(lin(t, ...FEED.grab)) - ease(lin(t, ...FEED.open)), fold = [0, 0, 0, 0, 0], dip = [0, 0, 0, 0, 0];
      fold[k] = bend; dip[k] = sag;
      const mouth = span(t, ...FEED.gape) - span(t, FEED.drop[1] - 0.05, FEED.drop[1] + 0.12);
      // it throbs as it swallows, and stretches once the arm is back
      const swell = 1 + 0.1 * beat(t - FEED.gulp[0], 0.38) + 0.065 * beat(t - FEED.gulp[1], 0.34) + 0.04 * beat(t - FEED.open[1] + 0.1, 0.6);
      // its arms sway more as the coin comes down, and again once it has eaten
      const sway = 1 + 0.9 * span(t, FEED.fall[0], FEED.fall[1]) * (1 - span(t, FEED.grab[0], FEED.grab[0] + 0.4)) + 1.2 * beat(t - FEED.open[0] - 0.3, 2.0);
      star.set({ tone: [1, 0, 0, 0, 0], wave: t / T, swell, curl: sway, fold, dip, mouth });
      // it lies back on the page, so most of it faces away from the light: lit up by a third to read as the film does
      const view = starView(cx, cy, 0.92, { tip: -0.42, sway: 0.22 * Math.sin((t / T) * TAU) });
      F.solid({ sdf: star.sdf, shade: star.shade, hull: star.hull(view), view, gain: 1.3, bound: 238, drift: t * 24, loopDrift: T * 24 });
      if (t > FEED.fall[0] && t < FEED.drop[1]) {
        // the coin rides the arm, slides out to its tip as the arm comes over, and goes into the mouth
        project(view, star.holdPoint(k, mix(0.42, 0.9, bend), p3), p2);
        const v = lin(t, ...FEED.fall), drop = ease(lin(t, ...FEED.drop));
        let x = p2[0], y = mix(-FOOD_R - 12, p2[1], v * v);
        if (landed > 0 && landed < 0.22) y -= Math.sin((landed / 0.22) * Math.PI) * 5;
        project(view, [0, 0, 26], p2);
        x = mix(x, p2[0], drop); y = mix(y, p2[1], drop);
        coinSprite(F, x, y, FOOD_R * (1 - 0.72 * drop), "tac", 1 - span(t, FEED.drop[1] - 0.14, FEED.drop[1]), 1, 30);
      }
      for (const c of crumbs) {
        const a = t - c.from;
        if (a > 0 && a < c.life) F.dot(cx + c.vx * a, cy - 8 + c.vy * a + 230 * a * a, 0.95 * (1 - a / c.life) + 0.08, markRgb("tac"));
      }
    },
  };
}
