// starfish.js: the solid starfish every clip shares. Five tapered arms and a low dome, flattened,
// with a row of bumps down each arm. Each arm has its own length (0..1) and its own share of the
// accent colour, so one can crumble away and another grow back.
//
// Units: a 512 box, centred, y up, z towards the viewer.

import { clamp01, mix, TAU, rotX, rotY, rotZ, mul, grain, project } from "/starfish/glyph/engine.js?cb=ab298180";

export const ARMS = 5;
export const REACH = 208;        // centre to the tip of a full arm
const HUB = 20;                  // where an arm starts
const R0 = 50, R1 = 13;          // an arm's radius at its root and at its tip
const FLAT = 1.9;                // how much it is squashed front to back
const BLEND = 30;                // how softly the arms run into each other
export const BOUND = 238;
export const STUMP = 0.2;        // what is left of an arm that has crumbled

/** The direction arm k points in, in the starfish's own plane. Arm 0 points up. */
export const armAngle = (k) => Math.PI / 2 + (k * TAU) / ARMS;

const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };

/* A round cone between two points with a radius at each (after Inigo Quilez). Constants are set per frame. */
function coneSetup(o, ax, ay, az, bx, by, bz, r1, r2) {
  o.ax = ax; o.ay = ay; o.az = az; o.r1 = r1; o.r2 = r2;
  o.bax = bx - ax; o.bay = by - ay; o.baz = bz - az;
  o.l2 = o.bax * o.bax + o.bay * o.bay + o.baz * o.baz;
  o.rr = r1 - r2;
  o.a2 = o.l2 - o.rr * o.rr;
  o.il2 = 1 / o.l2;
}
function cone(o, px, py, pz) {
  const pax = px - o.ax, pay = py - o.ay, paz = pz - o.az;
  const y = pax * o.bax + pay * o.bay + paz * o.baz;
  const z = y - o.l2;
  const xx = pax * o.l2 - o.bax * y, xy = pay * o.l2 - o.bay * y, xz = paz * o.l2 - o.baz * y;
  const x2 = xx * xx + xy * xy + xz * xz;
  const y2 = y * y * o.l2, z2 = z * z * o.l2;
  const k = Math.sign(o.rr) * o.rr * o.rr * x2;
  if (Math.sign(z) * o.a2 * z2 > k) return Math.sqrt(x2 + z2) * o.il2 - o.r2;
  if (Math.sign(y) * o.a2 * y2 < k) return Math.sqrt(x2 + y2) * o.il2 - o.r1;
  return (Math.sqrt(x2 * o.a2 * o.il2) + y * o.rr) * o.il2 - o.r1;
}

export function createStarfish(G, accent) {
  const arms = Array.from({ length: ARMS }, () => ({ a: {}, b: {}, len: 1, tone: 0, glow: 0, cx: 0, cy: 0, ux: 0, uy: 0, tipx: 0, tipy: 0, tipz: 0, on: true }));
  // nine inks from the neutral to the accent, so an arm can cool from one to the other
  const [pr, pg, pb] = [236, 231, 222], [ar, ag, ab] = accent.split(",").map(Number);
  const tones = Array.from({ length: 9 }, (_, i) => G.inkId(`${Math.round(mix(pr, ar, i / 8))},${Math.round(mix(pg, ag, i / 8))},${Math.round(mix(pb, ab, i / 8))}`));
  let pulse = 1, gape = 0;
  const layer = [0, 0];            // its lowest and highest z as it is posed now

  /**
   * Sets the pose of the arms for this frame.
   *   len[k]   0..1, how much of arm k is there (STUMP is a stump; a new arm grows from it)
   *   tone[k]  0..1, how much accent arm k carries;  glow[k] 0..1, a bright growing tip
   *   blunt[k] true while an arm is being eaten away (it ends flat, not in a point)
   *   wave     cycles of the slow wave that runs round the arms. A whole number over a loop brings
   *            the same picture back; so does a whole number plus 0.4 if the animal also makes a
   *            fifth of a turn
   *   swell    scales the arms and the body;  curl: how far the arms sway from side to side
   *   grab     0..1, the arms fold up and in over the middle, like a hand closing
   *   fold[k]  0..1, arm k alone bends at its middle and brings its tip up and over to the mouth
   *   dip[k]   -1..1, arm k sags sideways, as under a weight
   *   mouth    0..1, how far the mouth in the middle is open
   */
  function set({ len = [1, 1, 1, 1, 1], tone = [0, 0, 0, 0, 0], glow = [0, 0, 0, 0, 0], blunt = [], wave = 0, swell = 1, curl = 1, grab = 0, fold = [], dip = [], mouth = 0 }) {
    pulse = swell; gape = mouth;
    let zlo = -R0 / FLAT, zhi = Math.max(R0 / FLAT, (56 * pulse) / (FLAT * 1.15));
    for (let k = 0; k < ARMS; k++) {
      const A = arms[k], ang = armAngle(k), ux = Math.cos(ang), uy = Math.sin(ang);
      const f = clamp01(len[k]);
      A.len = f; A.tone = tone[k] || 0; A.glow = glow[k] || 0; A.ux = ux; A.uy = uy;
      // a slow wave: each arm is two fifths of a cycle behind the last, so a fifth of a turn of the
      // whole animal brings the same picture back
      const ph = TAU * wave + k * TAU * 0.4;
      const fo = clamp01(fold[k] || 0), dp = dip[k] || 0, loose = 1 - fo;
      const side = Math.sin(ph) * 13 * curl * loose - 9 * dp, tipSide = Math.sin(ph + 1.1) * 26 * curl * loose - 30 * dp;
      const lift = 10 + 7 * Math.sin(ph + 2.0);
      const L = (REACH - HUB) * f * pulse;
      const half = L / 2;
      const rTip = blunt[k] ? mix(R0, R1, f) * 0.92 : mix(R0 * 0.42, R1, clamp01((f - STUMP) / (1 - STUMP)));
      const rMid = mix(R0, rTip, 0.5);
      const bx = ux * HUB, by = uy * HUB;
      const out = half * (1 - 0.1 * grab), far = L * (1 - 0.56 * grab);
      const mx = bx + ux * out - uy * side * f, my = by + uy * out + ux * side * f, mz = (4 + 50 * grab) * f;
      let tx = bx + ux * far - uy * tipSide * f * f, ty = by + uy * far + ux * tipSide * f * f, tz = (lift + 104 * grab) * f * f;
      let mx2 = mx, my2 = my, mz2 = mz;
      if (fo > 0) {
        // the inner half lifts a little; the outer half swings up and right over, in the plane of the arm and the viewer
        const a1 = 0.36 * fo, a2 = a1 + 2.62 * fo;
        mx2 = bx + ux * half * Math.cos(a1) - uy * side * f; my2 = by + uy * half * Math.cos(a1) + ux * side * f; mz2 = mz + half * Math.sin(a1);
        tx = mx2 + ux * half * Math.cos(a2) - uy * (tipSide - side) * f * f; ty = my2 + uy * half * Math.cos(a2) + ux * (tipSide - side) * f * f; tz = mz2 + half * Math.sin(a2) + lift * f * f * loose;
      }
      coneSetup(A.a, bx, by, 0, mx2, my2, mz2 * FLAT, R0, rMid);
      A.two = true;
      coneSetup(A.b, mx2, my2, mz2 * FLAT, tx, ty, tz * FLAT, rMid, rTip);
      A.mx = mx2; A.my = my2; A.mz = mz2; A.rm = rMid; A.rt = rTip;
      zlo = Math.min(zlo, mz2 - rMid / FLAT, tz - rTip / FLAT); zhi = Math.max(zhi, mz2 + rMid / FLAT, tz + rTip / FLAT);
      A.cx = bx; A.cy = by; A.tipx = tx; A.tipy = ty; A.tipz = tz; A.L = L;
    }
    // with room for the soft joins between the parts
    layer[0] = zlo - 8; layer[1] = zhi + 8;
  }

  function sdf(x, y, z, hit) {
    // plain square roots, not Math.hypot: this runs for every step of every ray, and hypot costs an order of magnitude more in V8 for the same distance (equal to 1e-13)
    const away = Math.sqrt(x * x + y * y + z * z);
    hit.kind = 1;
    if (away > BOUND + 40) return away - BOUND;
    const zz = z * FLAT;
    const zs = zz * 1.15;
    let d = Math.sqrt(x * x + y * y + zs * zs) - 56 * pulse, best = 1e9, arm = -1;
    for (let k = 0; k < ARMS; k++) {
      const A = arms[k];
      let dk = cone(A.a, x, y, zz);
      if (A.two) dk = Math.min(dk, cone(A.b, x, y, zz));
      if (dk < best) { best = dk; arm = k; }
      d = smin(d, dk, BLEND);
    }
    hit.arm = arm;
    hit.armDist = best;
    return d / FLAT;
  }

  /**
   * Where the animal can be on the stage, as it is posed now: one capsule for the body and two for
   * each arm, tapered as the arm is (x0, y0, x1, y1, r0, r1 for each), for the tracer to skip every
   * cell outside them. Each is a little too big on purpose: for the soft joins between the parts,
   * and for the lens, which shows a thing up to 1.16 times its size when it is at its nearest.
   */
  const caps = new Float32Array((1 + ARMS * 2) * 6), ha = [0, 0], hb = [0, 0], h3 = [0, 0, 0];
  function hull(view) {
    const k = view.scale * 1.22, slack = 10;
    let n = 0;
    const cap = (ax, ay, az, bx, by, bz, ra, rb) => {
      h3[0] = ax; h3[1] = ay; h3[2] = az; project(view, h3, ha);
      h3[0] = bx; h3[1] = by; h3[2] = bz; project(view, h3, hb);
      caps[n++] = ha[0]; caps[n++] = ha[1]; caps[n++] = hb[0]; caps[n++] = hb[1]; caps[n++] = (ra + slack) * k; caps[n++] = (rb + slack) * k;
    };
    cap(0, 0, 0, 0, 0, 0, 56 * pulse, 56 * pulse);
    for (let i = 0; i < ARMS; i++) {
      const A = arms[i];
      cap(A.cx, A.cy, 0, A.mx, A.my, A.mz, R0, A.rm);
      cap(A.mx, A.my, A.mz, A.tipx, A.tipy, A.tipz, A.rm, A.rt);
    }
    return caps;
  }

  /** Dull skin, a row of bumps down each arm, the accent where an arm carries it. */
  function shade(s, hit) {
    const A = arms[hit.arm];
    const rx = s.px - A.cx, ry = s.py - A.cy;
    const along = rx * A.ux + ry * A.uy, across = -rx * A.uy + ry * A.ux;
    let light = 0.17 + 0.6 * s.facing + 0.4 * Math.pow(s.edge, 0.8);
    const skin = grain(s.px * 0.11, s.py * 0.11, s.pz * 0.11);
    light *= 0.9 + 0.2 * skin;
    if (s.nz > 0.15 && along > 8) {
      const ridge = Math.exp(-(across * across) / 46) * (0.5 + 0.5 * Math.cos(along * 0.38));
      const beside = Math.exp(-Math.pow(Math.abs(across) - 17, 2) / 30) * (0.5 + 0.5 * Math.cos(along * 0.38 + Math.PI)) * clamp01(1.4 - along / 110);
      light += (0.3 * ridge + 0.16 * beside) * clamp01(s.nz * 1.4);
    }
    // the accent belongs to the arm itself, fading out where it joins the body: over a long stretch,
    // and where the skin's own grain says, so it ends unevenly (a short even fade, on an arm that
    // points straight up, ended along one row of glyphs and read as a line ruled across the animal)
    const own = clamp01((along - 4 + 40 * (skin - 0.5)) / 70) * clamp01(1 - hit.armDist / 14);
    const tone = A.tone * own;
    if (A.glow > 0) {
      const ex = s.px - A.tipx, ey = s.py - A.tipy, d = Math.sqrt(ex * ex + ey * ey);
      light += A.glow * 0.5 * Math.exp(-(d * d) / 2600);
    }
    s.ink = tones[Math.round(clamp01(tone) * 8)];
    if (gape > 0 && s.pz < 34) {
      // the mouth: a dark opening in the middle with a pale lip
      const d = Math.sqrt(s.px * s.px + s.py * s.py), r = 7 + 19 * gape;
      light = light * (1 - 0.96 * gape * clamp01((r + 3 - d) / 5)) + 0.3 * gape * Math.exp(-Math.pow(d - r - 5, 2) / 14);
    }
    return light * (1 + 0.1 * tone);
  }

  /** A point on arm k, `along` 0..1 from root to full tip and `across` -1..1 of its width there. */
  function armPoint(k, along, across = 0, out = [0, 0, 0]) {
    const ang = armAngle(k), ux = Math.cos(ang), uy = Math.sin(ang);
    const d = HUB + (REACH - HUB) * along, w = mix(R0, R1, along) * across;
    out[0] = ux * d - uy * w; out[1] = uy * d + ux * w; out[2] = 6 * along;
    return out;
  }
  /** A point on the outer half of arm k as it is posed now: c 0 at its middle joint, 1 at its tip. */
  function holdPoint(k, c, out = [0, 0, 0]) {
    const A = arms[k];
    out[0] = mix(A.mx, A.tipx, c); out[1] = mix(A.my, A.tipy, c); out[2] = mix(A.mz, A.tipz, c) + 9;
    return out;
  }
  /** A point somewhere on the animal's front, for dust to settle on: i picks which. */
  function skinPoint(i, rnd, out = [0, 0, 0]) {
    if (rnd(i, 11) < 0.2) {
      const a = rnd(i, 12) * TAU, r = Math.sqrt(rnd(i, 13)) * 52;
      out[0] = Math.cos(a) * r; out[1] = Math.sin(a) * r; out[2] = 20;
      return out;
    }
    const k = Math.floor(rnd(i, 14) * ARMS);
    const along = 1 - Math.sqrt(rnd(i, 15)); // more of them near the root, where an arm is wide
    return armPoint(k, along * 0.97, (rnd(i, 16) * 2 - 1) * 0.86, out);
  }

  return { set, sdf, shade, hull, layer, armPoint, holdPoint, skinPoint, arms, tones };
}

/** The starfish lying a little tipped back, turning slowly in its own plane. */
export function starView(cx, cy, scale, { spin = 0, tip = -0.5, sway = 0 } = {}) {
  return { m: mul(rotX(tip), mul(rotY(sway), rotZ(spin))), cx, cy, scale };
}
