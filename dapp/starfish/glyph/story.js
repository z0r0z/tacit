// The story: the page's "How Starfish is built", told as one continuous piece. It is the film
// (four of the clips run into one another) carried on: after the starfish has eaten, a block lands
// on it, one arm crumbles and grows back, and the pool rises over it while blocks pay into it.
//
//   1  A curve is drawn, trembles, cracks and bursts. Its pieces hang in the air and pull together
//      into the starfish. It moves aside and is announced: Tacit's mark, "Tacit V2", its name.
//   2  The starfish comes apart into dust, and the dust packs into a block. The block falls through
//      two gates; each checks it before it opens. It joins the chain.
//   3  The gates and the chain leave. The ground line becomes a waterline and the pool fills.
//      Four coins drop in and the level climbs.
//   4  The view goes under the surface, among sealed notes. Everything stops. One note lights,
//      rises and leaves by itself.
//   5  The view follows it up, the pool falls away, and the starfish is there. A block lands on it,
//      and its number turns over.
//   6  One arm crumbles into dust; a new one is gathered out of the dark, in the accent.
//   7  The water rises over it and it settles on the bottom, among the sealed notes. Blocks land
//      on the pool; each one's fees sink to the starfish, which passes each on through the water to
//      the notes of its asset (every asset has its own pool). The notes grow and brighten, and there are as many as before; the tip
//      leaves for the leader.
//
// The page plays it with the scroll: CHAPTERS says which stretch of it belongs to which part of the
// page. Small tags name the things on screen; the page's own words do the telling.
//
// It is one function of the story's clock, like every clip. Everything after the announcement runs
// on a clock H seconds behind (the numbers below from DUST on are on that clock).

import { clamp01, ease, easeOut, easeIn, span, lin, mix, rnd, TAU, project, CH, PAPER } from "/starfish/glyph/engine.js?cb=88650780";
import { starView, STUMP } from "/starfish/glyph/starfish.js?cb=ecc096db";
import { curve as curveClip } from "/starfish/glyph/curve.js?cb=712bdf80";
import { locks as locksClip, LOCKS } from "/starfish/glyph/locks.js?cb=469a2087";
import { coinSprite, logoSprite, markRgb } from "/starfish/glyph/coins.js?cb=0e102ff4";
import { water } from "/starfish/glyph/water.js?cb=3ac5d364";

const H = 3.8;                                      // how long the announcement holds everything after it back
// 1. the curve
const DRAWN = 1.0;                                  // the curve is drawn by now, and the curve clip's own clock starts
// the announcement, on the film's clock: the starfish moves left, then the mark and the words come in
const REVEAL = { slide: [8.9, 9.9], logo: 9.55, name: 10.35, quantum: 11.15, out: [13.35, 13.8] };
// 2. dust, block, locks
const DUST = [10.0, 12.0], BLOCK_FROM = 1.875 + 4 * CH, LOCKS_AT = 11.9;
const LEAVE = [19.3, 20.7];
// 3. the pool
const WATER = 20.3, FILL = [20.5, 22.3];
const LINE = 372, STEP = 7 * CH, R = 46;
const DROPS = [["eth", 352, 23.0], ["tac", 604, 24.6], ["dai", 462, 26.2], ["wsteth", 700, 27.8]];
// 4. the exit
const DIVE = [29.6, 31.4], DEEP = 150, NR = 42;
const NOTES = [[196, 318, "tac"], [352, 420, "dai"], [520, 332, "eth"], [676, 430, "wsteth"], [806, 312, "eth"], [470, 470, "tac"], [118, 452, "dai"], [880, 462, "wsteth"]];
const MINE = 2, STOP = [32.0, 32.5], WAKE = [33.0, 33.7], RISE = [33.6, 36.6], THAW = [36.8, 38.0];
// 5. the end
const OUT = [37.6, 39.4], STAR = [38.6, 40.0];
// a coin falls onto one arm; the arm sags, then bends up and over and puts the coin in the mouth; two swallows
const HOME = [480, 224];
// 5 (on). a block lands on it
const LAND = { fall: [40.5, 41.1], shown: [40.3, 43.6] };
// 6. an arm crumbles and grows back
const NEW = 2, CRUMBLE = [44.1, 46.2], GROW = [46.8, 49.2], COOL = [48.0, 49.8], RDUST = 620, RMOTES = 300;
// 7. the pool rises over it, and the blocks pay into it
const SINK = [49.8, 51.8], PAYS = 51.8, PAYS_T = 9;
const SURF = 250, BED = 418, BED_SCALE = 0.52;       // the waterline once it has risen; where the starfish rests, and how big
// where each block lands, when, and the assets it carried fees in: every asset has its own pool, so a fee pays only that asset's notes
const BLOCKS = [[330, ["eth"]], [612, ["tac", "dai"]], [432, ["wsteth"]], [560, ["eth", "dai"]], [480, ["eth", "tac", "dai", "wsteth"]]].map(([x, kinds], k) => ({ x, kinds, hit: PAYS + 0.9 + k * 1.45 }));
const SEALED = [[112, 334, "eth"], [282, 312, "tac"], [678, 312, "dai"], [848, 334, "wsteth"], [96, 478, "dai"], [250, 504, "wsteth"], [710, 504, "eth"], [864, 478, "tac"]];
const SR = 25;                                      // a sealed note's radius before it has earned anything
const END = PAYS + PAYS_T;                          // on the later clock; the story is END + H long
// 7, on the bottom: it swims under each block as the block's fees come down, and back to the middle at the end
const WAY = [{ t: SINK[1], x: 480 }, ...BLOCKS.map((b) => ({ t: b.hit + 0.45, x: Math.max(200, Math.min(760, b.x)) })), { t: END - 0.4, x: 480 }];
const SWIM = 1.0;
function swimX(t) {
  if (t <= WAY[0].t) return WAY[0].x;
  for (let i = 0; i < WAY.length - 1; i++) {
    const a = WAY[i], b = WAY[i + 1];
    if (t < b.t) return mix(a.x, b.x, ease(lin(t, Math.max(a.t, b.t - SWIM), b.t)));
  }
  return WAY[WAY.length - 1].x;
}
const MOVES = WAY.slice(1).map((b, i) => ({ from: Math.max(WAY[i].t, b.t - SWIM), to: b.t })).filter((m, i) => Math.abs(WAY[i + 1].x - WAY[i].x) > 20);
/** The stretch of the story (its own clock, seconds) each part of the page plays, in order. */
/** For where nothing may move: one frame for each part, that says it best. */
export const STILLS = [11.6, 21.0, 30.2, 39.6, LAND.fall[1] + H + 0.6, GROW[1] + H - 0.3, END + H - 0.2];
// each part's stretch begins as its scene begins: the dust; the water; the dive; the pool falling away; the arm crumbling; the water rising
export const CHAPTERS = [[0, DUST[0] + H], [DUST[0] + H, LEAVE[1] + H], [LEAVE[1] + H, DIVE[0] + H], [DIVE[0] + H, OUT[0] + H], [OUT[0] + H, CRUMBLE[0] + H - 0.2], [CRUMBLE[0] + H - 0.2, SINK[0] + H + 0.2], [SINK[0] + H + 0.2, END + H]];

// what things are: [from, to, x, y, name, what it is, align]
const TAGS = [
  [12.1, 19.5, 792, LOCKS.BAR_Y[1], "SP1", "curve-based proof", "left"],
  [31.3, 33.3, NOTES[0][0], NOTES[0][1] + NR + 22, "sealed notes", "", "center"],
  [32.5, 36.9, 96, 96, "chain stopped", "", "left"],
];
const TICKER = { eth: "ETH", tac: "TAC", dai: "DAI", wsteth: "wstETH" };
const DH_BELOW = 600;                               // under the bottom of the stage

const EARLY = [                                     // on the film's clock
  [1.3, 3.7, "Old curves are breaking."],
  [11.9, 13.7, "Hash-based proofs, not curves."],
];
const LINES = [                                     // on the later clock
  [12.9, 18.9, "Every block passes two independent proofs."],
  [22.9, 29.0, "Four assets. One private pool."],
  [32.9, 37.2, "Your exit is always yours."],
];

/** The water's own clock: it runs, stops dead, and starts again. */
const HELD = STOP[0] + 0.5 / 3, THAWED = HELD + (THAW[1] - THAW[0]) / 3;
const waterClock = (t) => (t < STOP[0] ? t : t < THAW[0] ? STOP[0] + (0.5 / 3) * easeOut(lin(t, ...STOP)) : t < THAW[1] ? HELD + ((THAW[1] - THAW[0]) / 3) * easeIn(lin(t, ...THAW)) : THAWED + (t - THAW[1]));
const bobOf = (w, i) => Math.sin(w * 0.9 + i * 1.9) * 6;
const myY = NOTES[MINE][1] + bobOf(waterClock(STOP[1]), MINE);       // where my note hangs while everything is stopped
const riseY = (t) => mix(myY, -NR - 24, ease(lin(t, ...RISE)));
let crossed = RISE[0];
while (riseY(crossed) > DEEP + NR * 0.6) crossed += 0.01;             // when it breaks the surface

export function story(G, accent, { n = "" } = {}) {
  const curve = curveClip(G, accent), locks = locksClip(G, accent), star = curve.star;
  const words = false, tags = true;            // the page tells; the story only names things
  const p2 = [0, 0], p3 = [0, 0, 0];
  let F0 = null;
  /** A small tag: a name, and under it what the thing is. a 0..1. point: one more line in the accent, shown by `pa`. */
  const tag = (x, y, name, what, a, align = "left", point = "", pa = 0) => {
    if (!tags || a < 0.01) return;
    F0.text(name, x, what ? y - 7 : y, 12, 0.86 * a, PAPER, align, 600);
    if (what) F0.text(what, x, y + 8, 10.5, 0.5 * a, PAPER, align);
    if (point) F0.text(point, x, y + 23, 10.5, 0.95 * a * pa, accent, align, 600);
  };
  const during = (t, from, to, fade = 0.35) => span(t, from, from + fade) * (1 - span(t, to - fade, to));

  // the dust the starfish turns into: from a place on its skin to a place in the block
  const dust = Array.from({ length: 1200 }, (_, i) => ({
    spot: star.skinPoint(i + 9000, rnd, [0, 0, 0]), tx: LOCKS.LEFT + rnd(i, 21) * LOCKS.S, ty: BLOCK_FROM + rnd(i, 22) * LOCKS.SH,
    starts: DUST[0] + 0.1 + rnd(i, 23) * 0.8, curl: rnd(i, 24) - 0.5,
  }));
  const spray = DROPS.map((_, k) => Array.from({ length: 18 }, (_, i) => ({ vx: (rnd(i, 40 + k) - 0.5) * 250, vy: -130 - rnd(i, 50 + k) * 190 })));
  const motes = DROPS.map((_, k) => Array.from({ length: 110 }, (_, i) => {
    const a = rnd(i, 60 + k) * TAU, d = Math.sqrt(rnd(i, 70 + k)) * R;
    return { ox: Math.cos(a) * d, oy: Math.sin(a) * d, leaves: 0.15 + rnd(i, 80 + k) * 1.1, vx: (rnd(i, 90 + k) - 0.5) * 70, vy: -6 - rnd(i, 100 + k) * 22, life: 0.9 + rnd(i, 110 + k) * 0.9, own: d < R * 0.6 };
  }));
  const exitSpray = Array.from({ length: 12 }, (_, i) => ({ vx: (rnd(i, 3) - 0.5) * 150, vy: -70 - rnd(i, 4) * 110 }));
  const beat = (a, len) => (a > 0 && a < len ? Math.pow(Math.sin((Math.PI * a) / len), 2) : 0);
  // 7: the fees: from where a block lands, down to the starfish; and from it, out to every note
  const sinking = BLOCKS.map((_, k) => Array.from({ length: 34 }, (_, i) => ({ lag: rnd(i, 500 + k) * 0.22, ox: (rnd(i, 510 + k) - 0.5) * 50, curl: rnd(i, 520 + k) - 0.5 })));
  const streams = Array.from({ length: 14 }, (_, i) => ({ lag: rnd(i, 530) * 0.18, curl: rnd(i, 531) - 0.5, off: (rnd(i, 532) - 0.5) * 14 }));
  const NOTE_AT = (k, i) => BLOCKS[k].hit + 0.8 + i * 0.035;                       // when block k's share sets out for note i
  const notes = SEALED.map(([x, y, kind], i) => ({ x, y, kind, seed: 50 + i }));
  const pays = (k, i) => BLOCKS[k].kinds.includes(SEALED[i][2]);                    // does block k pay note i
  // 5 on: where the starfish is, from when it comes back until the water takes it
  const [HX, HY] = HOME;
  // how alive it is: still the starfish of the scenes before until it is on the bottom, then swimming
  const alive = (t) => span(t, SINK[1] - 0.4, SINK[1] + 0.6);
  const speedOf = (t) => (swimX(t + 0.02) - swimX(t - 0.02)) / 0.04;
  /** Where it is: sinking with the water, then along the bottom, bobbing, and lifting a little as it swims. */
  const posOf = (t) => {
    const e = ease(lin(t, SINK[0] + 0.2, SINK[1])), x = swimX(t), s = Math.min(1, Math.abs(speedOf(t)) / 500);
    return [x, mix(HY, BED, e) + alive(t) * (7 * Math.sin(t * 1.4) - 16 * s)];
  };
  const viewAt = (t) => {
    const e = ease(lin(t, SINK[0] + 0.2, SINK[1])), [x, y] = posOf(t), al = alive(t);
    return starView(x, y, mix(0.92, BED_SCALE, e), { spin: al * ((x - 480) * 0.005 + 0.25 * Math.sin(t * 0.45)), tip: mix(-0.42, -0.5, e), sway: 0.22 * Math.sin(t * 0.6) + al * speedOf(t) * 0.0006 });
  };
  // bubbles in a short trail behind every move
  const trail = MOVES.map((m, k) => Array.from({ length: 9 }, (_, i) => ({ born: m.from + rnd(i, 620 + k) * (m.to - m.from), ox: (rnd(i, 630 + k) - 0.5) * 50, rise: 90 + rnd(i, 640 + k) * 90, wob: rnd(i, 650 + k) * 6.28 })));
  // the block's number, turning over as it lands
  const raw = String(n), number = /^\d+$/.test(raw) ? +raw : null, show = (v) => "#" + v.toLocaleString("en-US");
  const after = number === null ? raw : show(number), before = number === null || number < 2 ? "" : show(number - 1);
  // 6: how much of the renewed arm is there while it crumbles, and while it grows
  const cut = (t) => mix(1, STUMP, span(t, ...CRUMBLE)), grown = (t) => mix(STUMP, 1, span(t, ...GROW));
  const when = (fn, a, [from, to], falling) => { let lo = from, hi = to; for (let i = 0; i < 26; i++) { const mid = (lo + hi) / 2; if ((fn(mid) > a) === falling) lo = mid; else hi = mid; } return (lo + hi) / 2; };
  const rdust = Array.from({ length: RDUST }, (_, i) => {
    const a = mix(STUMP, 1, Math.pow(rnd(i, 401), 1.5)), across = rnd(i, 402) * 2 - 1, born = when(cut, a, CRUMBLE, true);
    project(viewAt(born), star.armPoint(NEW, a, across * 0.9, p3), p2);
    return { born, x: p2[0], y: p2[1], vx: (rnd(i, 403) - 0.35) * 46, vy: -8 - rnd(i, 404) * 26, life: 1.2 + rnd(i, 405) * 1.3, sway: rnd(i, 406) * TAU, light: 0.5 + rnd(i, 407) * 0.5 };
  });
  const rmotes = Array.from({ length: RMOTES }, (_, i) => {
    const a = mix(STUMP, 1, rnd(i, 421)), lands = when(grown, a, GROW, false);
    project(viewAt(lands), star.armPoint(NEW, a, (rnd(i, 422) * 2 - 1) * 0.5, p3), p2);
    const ang = rnd(i, 423) * TAU, far = 150 + rnd(i, 424) * 230;
    return { lands, x: p2[0], y: p2[1], fx: p2[0] + Math.cos(ang) * far, fy: p2[1] + Math.sin(ang) * far * 0.7, trip: 0.9 + rnd(i, 425) * 0.7, curl: (rnd(i, 426) - 0.5) * 1.6 };
  });

  function pool(F, t) {
    const fill = span(t, ...FILL), dive = span(t, ...DIVE), out = span(t, ...OUT);
    const top = mix(LOCKS.GROUND, LINE, fill) - STEP * DROPS.reduce((sum, d) => sum + span(t, d[2] + 0.05, d[2] + 1.05), 0);
    const level = mix(top, DEEP, dive) + 470 * out;        // where the waterline is on screen
    const w = waterClock(t), still = span(t, STOP[0], STOP[1] + 0.2) - span(t, THAW[0], THAW[1] - 0.3);
    const swell = span(t, WATER + 0.1, 22.0) * (1 - still);
    const surface = (x) => {
      let y = level + swell * (5.5 * Math.sin(x * 0.013 + w * 1.8) + 3 * Math.sin(x * 0.031 - w * 2.4));
      for (const [, hx, hit] of DROPS) {
        const age = t - hit;
        if (age <= 0 || age > 2.3) continue;
        const d = Math.abs(x - hx), front = 170 * age;
        if (d < front + 30) y += 13 * Math.exp(-age * 1.7) * Math.cos((d - front) * 0.075) * Math.exp(-d / 260) * clamp01((front + 30 - d) / 30);
      }
      const age = t - crossed;
      if (age > 0 && age < 2.4) {
        const d = Math.abs(x - NOTES[MINE][0]), front = 120 * age;
        if (d < front + 26) y += 7 * Math.exp(-age * 1.6) * Math.cos((d - front) * 0.085) * Math.exp(-d / 150) * clamp01((front + 26 - d) / 26);
      }
      return y;
    };
    water(F, { surface, time: w, period: 1e5, solid: span(t, WATER, WATER + 0.7), level: span(t, FILL[0], FILL[1] - 0.3) * mix(1, 0.74, dive) * (1 - 0.3 * still), line: mix(0.36, 0.9, span(t, WATER, WATER + 1.1)) - 0.3 * still });
    F.shimmer = 1 - still;
    F.fieldLevel = 1 - 0.5 * still;

    // the coins that drop in
    DROPS.forEach(([kind, x, hit], k) => {
      const age = t - hit;
      if (age < -0.75 || age > 2.2) return;
      const rgb = markRgb(kind);
      if (age < 0) {
        const v = 1 + age / 0.75; // it falls from above the frame onto the water
        coinSprite(F, x, mix(-R - 10, surface(x) - R * 0.5, v * v), R, kind, 1, 1, k + 1);
        return;
      }
      // under water it sinks, slows and thins out
      const sunk = level + 26 + 96 * (1 - Math.exp(-age * 1.5));
      coinSprite(F, x + Math.sin(age * 2.2) * 5, sunk, R, kind, 1 - ease(lin(age, 0.15, 1.5)), 1, k + 1);
      for (const m of motes[k]) {
        const a = age - m.leaves;
        if (a < 0 || a > m.life) continue;
        const startY = level + 26 + 96 * (1 - Math.exp(-m.leaves * 1.5));
        const fade = Math.pow(1 - a / m.life, 0.7);
        F.dot(x + m.ox + m.vx * a * (1 - 0.3 * a), startY + m.oy + m.vy * a, (m.own ? 0.9 : 0.6) * fade + 0.1, m.own && a < m.life * 0.7 ? rgb : undefined);
      }
      for (const s of spray[k]) {
        const y = level - 4 + s.vy * age + 300 * age * age;
        if (y > surface(x + s.vx * age) || age > 1.3) continue;
        F.dot(x + s.vx * age, y, 0.95 - age * 0.3);
      }
      F.hits.push([x, level, hit, 260, 0.35]);
      tag(x, level - 40 - 8 * easeOut(clamp01(age / 1.5)), TICKER[kind], "", during(t, hit + 0.1, hit + 1.6), "center");
    });

    // the sealed notes under the surface
    // (they come up into view from below as the view goes down)
    if (t > DIVE[0]) {
      const below = (1 - span(t, DIVE[0], DIVE[1] + 0.3)) * 260;
      NOTES.forEach(([x, y, kind], i) => {
        if (i === MINE && t > RISE[0] + 0.2) return;
        coinSprite(F, x, y + bobOf(w, i) + (level - DEEP) + below, NR, kind, 0.9, 0, i + 1);
      });
      // mine wakes, rises through the stopped water and leaves
      if (t > WAKE[0] && t < RISE[1] + 0.2) coinSprite(F, NOTES[MINE][0], riseY(t), NR, NOTES[MINE][2], span(t, WAKE[0], WAKE[0] + 0.3), span(t, ...WAKE), 20);
      tag(NOTES[MINE][0] + NR + 16, Math.max(riseY(t), 30), "forced exit", "", during(t, WAKE[1] - 0.1, RISE[1] - 0.5));
      const age = t - crossed;
      if (age > 0 && age < 1.2) {
        for (const s of exitSpray) {
          const sy = level - 3 + s.vy * age + 260 * age * age;
          if (sy < level) F.dot(NOTES[MINE][0] + s.vx * age, sy, 0.9 - age * 0.4);
        }
        F.hits.push([NOTES[MINE][0], level, crossed, 200, 0.3]);
      }
    }
  }

  return {
    name: "Story", T: END + H,
    draw(F, real) {
      F0 = F;
      const t = real - H;                 // the clock of everything after the announcement
      /** Runs a part that keeps its own clock, then puts the ripples it started on the film's clock. */
      const part = (offset, run) => { const n = F.hits.length; run(); for (let i = n; i < F.hits.length; i++) F.hits[i][2] += offset; };
      tag(690, 196, "BN254", "elliptic curve", during(real, 1.1, 3.95));
      for (const [from, to, x, y, name, what, align] of TAGS) tag(x, y, name, what, during(t, from, to), align);
      // the hash-based lock is the one that makes it quantum-resistant: the line comes as that lock passes
      tag(792, LOCKS.BAR_Y[0], "Ziren", "hash-based proof", during(t, 12.1, 19.5), "left", "quantum-resistant", span(t, LOCKS_AT + LOCKS.AT.scan[0][1] - 0.1, LOCKS_AT + LOCKS.AT.scan[0][1] + 0.4));
      tag(LOCKS.LEFT + LOCKS.S + 16, BLOCK_FROM + LOCKS.SH / 2, "block", "", during(t, 11.3, 12.45, 0.25));

      // 1. the curve, and the starfish it becomes
      const aside = ease(lin(real, ...REVEAL.slide)), place = { x: mix(480, 282, aside), y: 264, scale: mix(1.02, 0.92, aside) };
      if (real < DRAWN) curve.draw(F, 0, { intro: real / DRAWN });
      else if (t < 12.3) {
        // every arm takes the accent for a moment as it is called quantum-resistant
        const tone = [1, 0, 0, 0, 0].map((own, k) => Math.max(own, beat(real - REVEAL.quantum - 0.09 * k, 1.9)));
        part(DRAWN, () => curve.draw(F, real - DRAWN, { film: true, release: [DUST[0] + H + 0.2 - DRAWN, DUST[0] + H + 1.0 - DRAWN], place, tone }));
      }

      // the announcement
      if (real > REVEAL.logo && real < REVEAL.out[1]) {
        const out = 1 - span(real, ...REVEAL.out), come = (at, len = 0.5) => span(real, at, at + len) * out;
        logoSprite(F, 552, 222, 31, come(REVEAL.logo, 0.4), 40);
        F.hits.push([551, 222, REVEAL.logo, 420, 0.8], [640, 306, REVEAL.quantum, 300, 0.45]);
        F.text("Tacit V2", 598, 224, 42, come(REVEAL.logo + 0.12), PAPER, "left", 600);
        F.text("alpha", 808, 210, 12, 0.5 * come(REVEAL.logo + 0.4), PAPER, "left");
        F.text("Starfish", 522, 276, 20, 0.62 * come(REVEAL.name), PAPER, "left");
        F.text("Quantum-resistant", 522, 308, 20, come(REVEAL.quantum), accent, "left", 600);
      }

      // 2. the starfish comes apart into dust, and the dust packs into the block
      if (t > DUST[0] && t < DUST[1] + 0.05) {
        const view = curve.viewAt(real - DRAWN, place), show = span(t, DUST[0], DUST[0] + 0.5) * (1 - span(t, DUST[1] - 0.5, DUST[1]));
        for (const b of dust) {
          project(view, b.spot, p2);
          const k = ease(clamp01((t - b.starts) / 1.0)), arc = Math.sin(Math.PI * k) * 50 * b.curl;
          F.dot(mix(p2[0], b.tx, k) + arc, mix(p2[1], b.ty, k), 0.78 * show);
        }
      }
      if (t > 10.5 && t < 21.0) {
        part(LOCKS_AT + H, () => locks.draw(F, Math.max(0, t - LOCKS_AT), { enter: span(t, 10.6, 12.0), leave: span(t, ...LEAVE), ground: t < WATER, blockFrom: BLOCK_FROM, blockIn: span(t, DUST[1] - 0.7, DUST[1] - 0.1) }));
      }

      // 3 and 4. the pool, and the note that leaves it
      if (t >= WATER && t < OUT[1] + 0.1) part(H, () => pool(F, t));

      // 5. the starfish comes back, and a block lands on it; 6. an arm is renewed
      if (t > STAR[0]) {
        // it takes the block with a pulse, and its arms stir for a while after
        const hit = t - LAND.fall[1], ring = hit > 0 ? Math.exp(-hit * 4.2) * Math.sin(hit * 15) : 0, flash = hit > 0 ? Math.exp(-hit * 3.2) : 0;
        const swell = 1 + 0.085 * ring, sway = 1 + 0.9 * beat(hit - 0.1, 2.0);
        // the renewed arm: it crumbles, and grows back in the accent while the old accent cools
        const crumbling = t < GROW[0], len = [1, 1, 1, 1, 1], blunt = [], tone = [1 - span(t, ...COOL), 0, 0, 0, 0];
        // 7: it lights up as each block's fees reach it
        const fed = BLOCKS.reduce((m, b) => { const a = t - b.hit - 0.62; return a > 0 && a < 1.2 ? Math.max(m, Math.exp(-a * 3.4)) : m; }, 0);
        const glow = [0, 0, 0, 0, 0].map(() => Math.max(flash, fed));
        len[NEW] = crumbling ? cut(t) : grown(t);
        blunt[NEW] = crumbling && t > CRUMBLE[0];
        tone[NEW] = crumbling ? 0 : 1;
        glow[NEW] = Math.max(flash, crumbling ? 0 : Math.sin(Math.PI * lin(t, GROW[0], GROW[1] + 0.5)));
        const al = alive(t), spd = Math.min(1, Math.abs(speedOf(t)) / 500);
        // on the bottom its arms ripple all the time, faster and fuller as it swims
        star.set({ tone, glow, len, blunt, wave: t / 10.5 + al * (t - SINK[1]) * 0.12, swell, curl: sway + al * (1.2 * spd + 0.25 * Math.sin(t * 2.1)) });
        const view = viewAt(t);
        if (hit > 0 && hit < 0.6) view.cy += 7 * Math.exp(-hit * 5) * Math.cos(hit * 15);
        F.solid({ sdf: star.sdf, shade: star.shade, hull: star.hull(view), view, bound: 238, drift: t * 24, fade: span(t, ...STAR) });
        // the block falls onto it
        if (t > LAND.fall[0] && hit < 0.2) {
          const v = lin(t, ...LAND.fall), size = 34 * (1 - clamp01(hit / 0.2)), y = mix(-30, HY - 6, v * v), ctx = F.front;
          ctx.fillStyle = "rgb(0,0,0)"; ctx.fillRect(HX - size / 2 - 4, y - size / 2 - 4, size + 8, size + 8);
          ctx.fillStyle = F.grey(0.96); ctx.fillRect(HX - size / 2, y - size / 2, size, size);
          ctx.fillStyle = "rgb(0,0,0)"; ctx.fillRect(HX - size / 2 + 6, y - size / 2 + 6, size - 12, size - 12);
          ctx.fillStyle = F.tint(accent, 1); ctx.fillRect(HX - size / 2 + 11, y - size / 2 + 11, size - 22, size - 22);
        }
        if (hit > 0 && hit < 2) {
          F.hits.push([HX, HY, LAND.fall[1] + H, 430, 1.4], [HX, HY, LAND.fall[1] + 0.16 + H, 300, 0.7]);
          F.jolt = [0, Math.sin(hit * 55) * 4 * Math.exp(-hit * 9)];
        }
        // its number turns over as it lands
        const seen = during(t, ...LAND.shown, 0.4), turned = easeOut(lin(t, LAND.fall[1] + 0.03, LAND.fall[1] + 0.5));
        if (before) F.text(before, HX, 474 - 30 * turned, 40, seen * (1 - turned), PAPER, "center", 600);
        if (after) F.text(after, HX, 474 + 30 * (1 - turned), 40, seen * turned, PAPER, "center", 600);
        // the old arm leaves as dust, which hangs, drifts and falls; the new one is gathered out of the dark
        for (const d of rdust) {
          const age = t - d.born;
          if (age < 0 || age > d.life) continue;
          F.dot(d.x + d.vx * age + Math.sin(d.sway + age * 2.3) * 7 * age, d.y + d.vy * age + 62 * age * age, d.light * Math.pow(1 - age / d.life, 0.8));
        }
        for (const m of rmotes) {
          const v = (t - (m.lands - m.trip)) / m.trip;
          if (v < 0 || v > 1) continue;
          const e = ease(v), bend2 = Math.sin(Math.PI * e) * 46 * m.curl;
          F.dot(mix(m.fx, m.x, e) + bend2 * 0.6, mix(m.fy, m.y, e) - bend2, 0.25 + 0.75 * e, accent);
        }
      }

      // 7. the water rises over it; then blocks land and pay every note through it
      if (t > SINK[0]) {
        const level = mix(DH_BELOW, SURF, ease(lin(t, ...SINK)));
        const surface = (x) => {
          let y = level + 4 * Math.sin(x * 0.014 + t * 1.9) + 2.5 * Math.sin(x * 0.033 - t * 2.6);
          for (const b of BLOCKS) {
            const age = t - b.hit;
            if (age <= 0 || age > 2) continue;
            const d = Math.abs(x - b.x), front = 160 * age;
            if (d < front + 30) y += 9 * Math.exp(-age * 1.8) * Math.cos((d - front) * 0.08) * Math.exp(-d / 220) * clamp01((front + 30 - d) / 30);
          }
          return y;
        };
        // dim and see-through: the starfish lies under it
        water(F, { surface, time: t, period: 1e5, solid: 0.3, level: 0.55, line: 0.8 });
        // the sealed notes come up into view round it, and grow as they are paid
        const come = span(t, SINK[1] - 0.6, SINK[1] + 0.4);
        notes.forEach((n, i) => {
          if (come <= 0) return;
          const paid = BLOCKS.reduce((sum, _, k) => sum + (pays(k, i) ? ease(lin(t, NOTE_AT(k, i) + 0.45, NOTE_AT(k, i) + 0.75)) : 0), 0);
          const flash2 = BLOCKS.reduce((m, _, k) => { const a = t - NOTE_AT(k, i) - 0.6; return pays(k, i) && a > 0 && a < 1 ? Math.max(m, Math.exp(-a * 4)) : m; }, 0);
          const y = n.y + Math.sin(t * 0.9 + i * 1.9) * 6 + (1 - come) * 90;
          coinSprite(F, n.x, y, SR * (1 + 0.07 * paid + 0.05 * flash2), n.kind, 0.9 * come, Math.min(0.5, 0.06 * paid + 0.3 * flash2), n.seed);
        });
        const [sx, sy] = posOf(t);
        for (const bs of trail) for (const bb of bs) {
          const a = t - bb.born;
          if (a <= 0) continue;
          const [bx, by] = posOf(bb.born), y = by - 20 - bb.rise * a;
          if (y > SURF + 4) F.dot(bx + bb.ox + Math.sin(bb.wob + a * 7) * 5, y, 0.75);
        }
        BLOCKS.forEach((b, k) => {
          const age = t - b.hit;
          // the block falls onto the water and goes to pieces there
          if (age > -0.55 && age < 0.25) {
            const v = clamp01(1 + age / 0.55), size = 30 * (1 - clamp01(age / 0.25)), y = age < 0 ? mix(-30, surface(b.x) - 15, v * v) : surface(b.x) - 15 + 10 * clamp01(age / 0.25), ctx = F.front;
            ctx.fillStyle = "rgb(0,0,0)"; ctx.fillRect(b.x - size / 2 - 4, y - size / 2 - 4, size + 8, size + 8);
            ctx.fillStyle = F.grey(0.96); ctx.fillRect(b.x - size / 2, y - size / 2, size, size);
            ctx.fillStyle = "rgb(0,0,0)"; ctx.fillRect(b.x - size / 2 + 5, y - size / 2 + 5, size - 10, size - 10);
            ctx.fillStyle = F.tint(accent, 1); ctx.fillRect(b.x - size / 2 + 9, y - size / 2 + 9, size - 18, size - 18);
          }
          if (age <= 0) return;
          if (age < 2) F.hits.push([b.x, SURF, b.hit + H, 240, 0.3]);
          // its fees sink to the starfish, each in its asset's colour
          sinking[k].forEach((m, j) => {
            const v = (age - m.lag) / 0.6;
            if (v < 0 || v > 1) return;
            const e = ease(v), arc = Math.sin(Math.PI * e) * 60 * m.curl;
            F.dot(mix(b.x + m.ox * (1 - e), sx, e) + arc, mix(SURF + 6, sy, e), 1, markRgb(b.kinds[j % b.kinds.length]));
          });
          // and the starfish passes each one on to the notes of its asset
          notes.forEach((n, i) => {
            if (!pays(k, i)) return;
            const y = n.y + Math.sin(t * 0.9 + i * 1.9) * 6;
            for (const m of streams) {
              const v = (t - NOTE_AT(k, i) - m.lag) / 0.6;
              if (v < 0 || v > 1) continue;
              const e = ease(v), arc = Math.sin(Math.PI * e) * 40 * m.curl;
              const [ox, oy] = posOf(NOTE_AT(k, i));
              F.dot(mix(ox, n.x, e) + arc + m.off * Math.sin(Math.PI * e), mix(oy, y, e) - arc * 0.4, 1, markRgb(n.kind));
            }
          });
          // the tip: one spark that leaves for the leader, up and out of the water
          if (age < 1.1) { const a = age / 1.1; F.dot(mix(b.x, b.x + 110, a), SURF - 12 - 300 * a + 110 * a * a, 0.9 * (1 - a) + 0.15); }
        });
      }

      if (words) for (const [clock, lines] of [[real, EARLY], [t, LINES]]) for (const [from, to, text] of lines) {
        const a = span(clock, from, from + 0.5) * (1 - span(clock, to - 0.5, to));
        if (a > 0.01) F.text(text, 480, 513, 15, 0.8 * a);
      }
    },
  };
}
