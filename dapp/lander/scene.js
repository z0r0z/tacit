// scene.js: the front page's story, drawn full screen on Starfish's glyph stage. What is live comes first.
//
// Six parts of STEP seconds each, run by the scroll:
//   1. the first screen's coins go by, and a starfish winds up out of the dark: Starfish. Every spend feeds it, and with every one the coins that stay are bigger
//   2. the tide comes in round it and its coins pair up: the Tide Pool, the same pool holding liquidity
//   3. it swims off; the camera dives down Bitcoin's chain after a proof, and Ethereum checks it (the V2 bridge)
//   4. Ethereum stands back. A Bitcoin block comes up, shut on a bitcoin; a proof goes over from Ethereum, fits it, and the block breaks open (Taxis)
//   5. a block closes round the bitcoin again, face by face, and stays behind on Bitcoin; what comes out of it wears a green band (txBTC)
//   6. a rush of coins of every kind. Ours seals, and the seal spreads out from it until all of them are the same blank note (the txBTC pool, contracts/poolv2)
// Everything is a pure function of the clock (and of `live`, the slow drift while nobody scrolls), so it plays backwards too.
import { clamp01, ease, easeIn, easeOut, span, lin, mix, rnd, TAU, rotX, rotY, mul, project } from "/starfish/glyph/engine.js?cb=a031f1ae";
import { createStarfish, starView } from "/starfish/glyph/starfish.js?cb=bdfbe27c";
import { coin, markRgb } from "/starfish/glyph/coins.js?cb=d51ff185";
import { T, LEAD } from "/lander/clock.js?cb=223362fc";
import { coinSolid } from "/lander/coin-solid.js?cb=0e2f3ed0";

const BTC = markRgb("btc"), ETH = markRgb("eth"), HELD = ["eth", "tac", "dai", "wsteth"], KINDS = ["btc", "eth", "tac", "btc", "dai", "eth", "wsteth"];
const LENS = 420;
/* The Tide Pool's own coins, flat, as coins.js draws the others: a mark in one colour, in a box 236 either way of the middle. */
const MORE = {
  spx: { rgb: "86,227,208", paint(c) { c.scale(14.75, 14.75); c.translate(-16, -16); c.lineCap = c.lineJoin = "round"; c.lineWidth = 3; c.stroke(new Path2D("M9 21.5L13.5 16.5L16.8 19.3L22.5 12M18.4 12H22.5V16.1")); } },
  pepe: { rgb: "104,196,78", paint(c) { c.scale(14.75, 14.75); c.translate(-16, -16); c.lineCap = c.lineJoin = "round"; c.lineWidth = 2.6; c.stroke(new Path2D("M9.2 14.2a3.3 3.3 0 1 0 6.6 0a3.3 3.3 0 1 0 -6.6 0M16.2 14.2a3.3 3.3 0 1 0 6.6 0a3.3 3.3 0 1 0 -6.6 0M10.8 20.6Q16 23.8 21.2 20.6")); } },
  bold: { rgb: "99,215,125", paint(c) { c.scale(14.75, 14.75); c.translate(-16, -16); c.lineCap = c.lineJoin = "round"; c.lineWidth = 3.2; c.stroke(new Path2D("M12 8.4V23.2M12 18.6a4.7 4.7 0 1 0 9.4 0a4.7 4.7 0 1 0 -9.4 0")); } },
};
/* What the starfish's ring of coins turns into when the tide is in: three pairs, each a coin and its ether, and BOLD by itself. */
const PAIR = ["tac", "eth", "spx", "eth", "pepe", "eth", "bold", null];
/* The tide's swells: how far under the starfish's middle, how bright, and 1 for the one that crosses in front of it. */
const TIDE = [[-8, 0.55, 0], [46, 1, 1], [100, 0.64, 0], [152, 0.48, 0], [206, 0.36, 0]];

export function lander(G, accent, { wide = 960, high = 540, narrow = false, top = 540, right = 0, bar = 54, head = 540 } = {}) {
  // Ethereum while it checks: grey and dim below the line `cut` (up is +), itself above it
  let cut = -200;
  const ethLit = coinSolid(G, "eth"), eth = { ...ethLit, shade(s) { const light = ethLit.shade(s); if (s.py > cut) return light; s.ink = 0; return light * 0.4; } };
  const btc = coinSolid(G, "btc"), tac = coinSolid(G, "tac"), star = createStarfish(G, accent);
  const CX0 = narrow ? 480 : 480 + Math.min(wide * 0.258, wide / 2 - 168), CY0 = narrow ? 172 : 270, Z0 = narrow ? 0.62 : 1;
  // the picture keeps clear of the words: K is how much of its full size there is room for, and then it stands in the middle of that room
  const tight = narrow ? top - 12 - bar < 222 : CX0 - right < 235, edge = 480 + wide / 2;
  const K = tight ? Math.max(0.4, Math.min(1, narrow ? (top - 12 - bar) / 222 : (edge - right) / 2 / 215)) : 1;
  const CX = tight && !narrow ? (right + edge) / 2 : CX0, CY = tight && narrow ? (top - 12 + bar) / 2 : CY0, Z = Z0 * K;
  // the first screen's three, as one group in the room beside the words: [x, y, size] of each. The ether is nearest; the other two stand off its shoulder
  const HK = narrow ? Z0 : Math.min(1, (wide * 0.53) / 404), HX = 480 + wide * 0.18;
  const at0 = (x, y, size) => [HX + x * HK, 272 + y * HK, size * HK];
  // (on a phone they stand between the top menu and the words under it: 160 high from the top of the bitcoin to the foot of the TAC, at 191, or as much smaller and higher as the words
  // leave room for, and not at all where they leave next to none)
  const FOOT = Math.min(191, head - 8), PH = FOOT < 66 ? 0 : Math.min(1, (FOOT - 6) / 160), at1 = (x, y, size) => [CX0 + x * PH, FOOT - (191 - y) * PH, size * Z0 * PH];
  const HERO = narrow ? { btc: at1(44, CY0 - 98, 0.7), eth: at1(-32, CY0 - 50, 0.86), tac: at1(60, CY0 - 16, 0.56) }
    : { btc: at0(108, -96, 0.94), eth: at0(-90, 24, 1.12), tac: at0(112, 114, 0.76) };
  const live = { s: 0, v: 0, away: 0, in: 1 };                         // the drift's clock, and how fast the story is running (seconds of it a second)

  const dust = Array.from({ length: 150 }, (_, i) => { const a = rnd(i, 1) * TAU, r = 60 + 620 * Math.sqrt(rnd(i, 2)); return { x: Math.cos(a) * r, y: Math.sin(a) * r * 0.75, z: rnd(i, 3) * 1500 }; });
  const crowd = Array.from({ length: 42 }, (_, i) => { const a = i * 2.39996, r = 90 + 430 * Math.sqrt(rnd(i, 4)); return { x: Math.cos(a) * r, y: Math.sin(a) * r * 0.72, z: ((i * 0.618034) % 1) * 1700, kind: KINDS[i % KINDS.length], turn: rnd(i, 6) * TAU, seal: r / 520 }; });
  const sparks = Array.from({ length: 110 }, (_, i) => ({ a: rnd(i, 8) * TAU, v: 90 + rnd(i, 9) * 300, life: 0.35 + rnd(i, 10) * 0.6 }));
  const proof = Array.from({ length: 90 }, (_, i) => ({ a: rnd(i, 11) * TAU, r: 8 + rnd(i, 12) * 34, lag: rnd(i, 13) }));
  // parts 1 and 2: the spends the starfish eats. One every MEAL seconds, each MEALS long, by an arm that is not beside the last one's
  const MEAL = 1.9, MEALS = 3.3, STAY = 8;
  const grains = Array.from({ length: 46 }, (_, i) => ({ lag: rnd(i, 14) * 0.22, bend: (rnd(i, 15) - 0.5) * 80 }));
  const hits = [[0.12, 4], [10.95, 5], [13.9, 4], [14.5, 6], [17.15, 3], [17.47, 3], [17.79, 5], [22.02, 3]];
  const X0 = 480 - wide / 2 - 14, X1 = 480 + wide / 2 + 14;

  /** How far the camera has flown by t: down Bitcoin's chain after the proof, back up it to the block, and through the crowd. */
  const flown = (t) => 150 * t + 1500 * span(t, 8.0, 11.0) - 1500 * span(t, 11.5, 13.2) + 2600 * span(t, 19.9, 23.6);
  /** The camera's roll. */
  const bank = (t) => 0.1 * Math.sin(t * 0.8) + 0.75 * span(t, 8.2, 11) - 0.75 * span(t, 11.4, 13.4) + 0.5 * span(t, 20, 22.4) - 0.5 * span(t, 22.8, 24.6);
  const wrap = (z, d) => ((z % d) + d) % d;

  /** A hoop round (x, y): its far half behind the solid, its near half in front. */
  function hoop(F, x, y, r, ax, ay, rgb, light, w) {
    if (light <= 0.04) return;
    const m = mul(rotX(ax), rotY(ay)), N = 56;
    let px = 0, py = 0;
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * TAU, u = Math.cos(a) * r, v = Math.sin(a) * r, z = m[6] * u + m[7] * v, k = 1 + z / 1400;
      const qx = x + (m[0] * u + m[1] * v) * k, qy = y - (m[3] * u + m[4] * v) * k;
      if (i) {
        const c = z > 0 ? F.front : F.back;
        c.strokeStyle = F.tint(rgb, light * (0.62 + 0.38 * (z / r + 1) / 2), 1); c.lineWidth = w * k; c.lineCap = "round";
        c.beginPath(); c.moveTo(px, py); c.lineTo(qx, qy); c.stroke();
      }
      px = qx; py = qy;
    }
  }
  function burst(F, x, y, t, at, from, rgb, reach = 1) {
    const age = t - at;
    if (age <= 0 || age > 1) return;
    for (const p of sparks) if (age < p.life) { const d = from + p.v * reach * easeOut(age / p.life); F.dot(x + Math.cos(p.a) * d, y + Math.sin(p.a) * d * 0.9, 1 - age / p.life, rgb); }
  }
  /** Bitcoin's blocks: square frames rushing past the camera. way: +1 towards Ethereum, -1 back. */
  function blocks(F, t, on, a, b) {
    if (on <= 0.02) return;
    const c = F.back, go = flown(t) + live.s * 30, D = 1500, N = 11;
    for (let i = 0; i < N; i++) {
      const z = wrap((i / N) * D - go, D) + 40, k = LENS / z, near = clamp01((z - 60) / 120), far = 1 - z / (D + 60), h = 230 * k * Z, turn = bank(t) + z * 0.0009;
      const light = on * near * far;
      if (light < 0.05 || h > 900) continue;
      c.save(); c.translate(CX, CY); c.rotate(turn);
      c.strokeStyle = F.tint(z / D > 0.55 ? b : a, 0.25 + 0.75 * light, light); c.lineWidth = Math.max(2.4, 11 * k * Z);
      c.strokeRect(-h, -h * 0.8, h * 2, h * 1.6);
      c.restore();
    }
  }
  /* A Bitcoin block: a glass box, its six faces each `off` away from shut (0 shut). Far faces behind the solid, near ones in front. */
  const FACES = [[0, 0, -1], [0, 1, 0], [-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 0, 1]];
  function block(F, x, y, half, yaw, tilt, off, rgb, light, layer = null) {
    if (light <= 0.03) return;
    const m = mul(rotX(tilt), rotY(yaw)), at = (px, py, pz) => { const z = m[6] * px + m[7] * py + m[8] * pz, k = 1100 / Math.max(120, 1100 - z); return [x + (m[0] * px + m[1] * py + m[2] * pz) * k, y - (m[3] * px + m[4] * py + m[5] * pz) * k]; };
    FACES.forEach(([nx, ny, nz], i) => {
      const o = typeof off === "number" ? off : off(i), show = light * clamp01(1.25 - o / 620);
      if (show <= 0.03) return;
      const d = half + o, [ux, uy, uz, vx, vy, vz] = nz ? [1, 0, 0, 0, 1, 0] : ny ? [1, 0, 0, 0, 0, 1] : [0, 1, 0, 0, 0, 1];
      const facing = m[6] * nx + m[7] * ny + m[8] * nz, c = layer || (facing > 0 ? F.front : F.back), g = half * 0.97;
      const P = (a, b) => at(nx * d + (ux * a + vx * b) * g, ny * d + (uy * a + vy * b) * g, nz * d + (uz * a + vz * b) * g);
      c.beginPath(); [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([a, b], n) => { const q = P(a, b); if (n) c.lineTo(q[0], q[1]); else c.moveTo(q[0], q[1]); }); c.closePath();
      if (!layer) { c.fillStyle = F.grey(facing > 0 ? 0.2 : 0.12, (facing > 0 ? 0.09 : 0.8) * show); c.fill(); }
      c.strokeStyle = F.tint(rgb, 0.55 + 0.45 * Math.max(0, facing), show); c.lineWidth = Math.max(3, half * 0.05); c.lineJoin = "round"; c.stroke();
    });
  }
  /** A ring running out from where something landed. */
  function shock(F, x, y, t, at, from, to, rgb, squash = 1) {
    const v = (t - at) / 0.8;
    if (v <= 0 || v >= 1) return;
    const c = F.back, r = mix(from, to, easeOut(v));
    c.strokeStyle = F.tint(rgb, 1 - v, 1 - v); c.lineWidth = mix(14, 3, v);
    c.beginPath(); c.ellipse(x, y, r, r * squash, 0, 0, TAU); c.stroke();
  }
  /** A flat coin of any kind: coins.js's, or one of the Tide Pool's. */
  function struck(layer, F, x, y, r, kind, alpha, lit) {
    const m = MORE[kind];
    if (!m) return coin(layer, F, x, y, r, kind, alpha, lit);
    if (alpha <= 0.01) return;
    const disc = (rad, style) => { layer.fillStyle = style; layer.beginPath(); layer.arc(x, y, rad, 0, TAU); layer.fill(); };
    layer.save(); layer.globalAlpha = alpha;
    disc(r * 1.12, "rgb(0,0,0)"); disc(r, F.grey(0.5 + 0.42 * lit)); disc(r - Math.max(6, r * 0.2), F.grey(0.13 + 0.07 * lit));
    if (lit > 0.02) { layer.globalAlpha = alpha * lit; layer.translate(x, y); layer.scale(r / 236, r / 236); layer.fillStyle = layer.strokeStyle = F.tint(m.rgb, 1); m.paint(layer); }
    layer.restore();
  }
  function flat(F, layer, x, y, r, kind, alpha, lit, turn) {
    if (r < 6.5 || alpha < 0.03) return;                 // smaller than its own rim: nothing to make out
    const w = Math.cos(turn), sx = Math.max(0.16, Math.abs(w));
    layer.save(); layer.translate(x, y); layer.scale(sx, 1); layer.translate(-x, -y);
    struck(layer, F, x, y, r, kind, alpha, lit);
    layer.restore();
  }
  /** One swell of the tide: a line of light running across the stage. */
  function swell(F, layer, y0, amp, ph, light, w) {
    if (light <= 0.03) return;
    layer.lineCap = layer.lineJoin = "round";
    // its crest, and under it a wider band of dimmer water
    for (const [dy, wide1, l] of [[w * 1.7, w * 3, light * 0.3], [0, w, light]]) {
      layer.strokeStyle = F.tint(accent, l, l); layer.lineWidth = wide1;
      layer.beginPath();
      for (let x = X0; x <= X1; x += 14) { const y = y0 + dy + amp * (Math.sin(x * 0.0125 + ph) + 0.45 * Math.sin(x * 0.031 - ph * 1.6)); if (x === X0) layer.moveTo(x, y); else layer.lineTo(x, y); }
      layer.stroke();
    }
  }
  const solidCoin = (F, body, x, y, scale, yaw, tilt, fade = 1) => { if (scale > 0.03) F.solid({ ...body, view: { m: mul(rotX(tilt), rotY(yaw)), cx: x, cy: y, scale }, fade }); };

  return {
    name: "Lander", T, live,
    draw(F, t) {
      F.fieldLevel = 0;                                // it lies on the page itself, which has a field of its own
      const c = F.back, s = live.s, go = flown(t) + s * 30, sway = 0.22 * Math.sin(s * 0.8), roll = bank(t), cr = Math.cos(roll), sr = Math.sin(roll);
      const say = (str, x, y, on, rgb) => !(narrow && tight) && F.text(str, x, y, 10, on, rgb);
      for (const [at, hard] of hits) { const age = t - at; if (age > 0 && age < 0.6) { const e = hard * Math.exp(-age * 8); F.jolt[0] += e * Math.sin(age * 55); F.jolt[1] += e * Math.cos(age * 47); } }

      /* the dark going by: longer streaks the faster it runs */
      const rush = Math.min(190, 14 + Math.abs(live.v) * 40);
      c.lineCap = "butt"; c.lineWidth = 3;
      for (const p of dust) {
        const z = wrap(p.z - go, 1500) + 30, k = LENS / z, k2 = LENS / (z + rush), px = p.x * cr - p.y * sr, py = p.x * sr + p.y * cr, x = CX + px * k, y = CY + py * k;
        if (x < -20 || x > 980 || y < -20 || y > 560) continue;
        c.strokeStyle = F.grey(1, 0.46 * (1 - z / 1530) * clamp01(z / 90));
        c.beginPath(); c.moveTo(x, y); c.lineTo(CX + px * k2 + 1, CY + py * k2 + 1); c.stroke();
      }

      /* the first screen: a bitcoin, an ether and a TAC. They go by as the story starts, each its own way; for the card all turn edge on and are gone */
      if (t < -0.2) {
        const gone = easeIn(live.away) * (1 - span(t, -1.0, -0.2)), hide = gone > 0.97 ? 0 : 1, by = easeIn(lin(t, -LEAD, -0.25));
        const aside = narrow ? 0 : 54 * span(t, -LEAD, -LEAD + 0.22);            // the words move over for the side menu as the page is first scrolled, and the three with them
        const [bx, by0, bs] = HERO.btc, [ex, ey, es] = HERO.eth, [tx, ty, ts] = HERO.tac;
        // when the page is first opened they come in one after another (live.in, 0 to 1, is the player's): each up into its place and round to face the reader, its glyphs filling as it comes
        const come = (i) => clamp01((live.in - i * 0.16) / 0.68);
        const put = (body, x, y, size, yaw, tilt, u, turn) => { const k = easeOut(u); solidCoin(F, body, x, y + (1 - k) * 24, size * mix(0.7, 1, k), yaw + (1 - k) * turn, tilt, hide * clamp01(u * 2.5)); };
        put(btc, bx + aside + by * 300, by0 - by * 340, bs * (1 + 1.7 * by), 0.5 + sway * 0.5 + (t + LEAD) * 1.6 + gone * TAU * 0.67, -0.14, come(1), 2.4);
        put(tac, tx + aside + by * 250, ty + by * 390, ts * (1 + 1.7 * by), 0.36 - sway * 1.2 - (t + LEAD) * 1.8 - gone * TAU * 0.74, -0.12, come(2), -2.6);
        put(eth, ex + aside - by * 70, ey + by * 380, es * (1 + 1.7 * by), -0.42 + sway * 1.4 + (t + LEAD) * 2 + gone * TAU * 0.82, -0.12, come(0), 2.8);
      }

      /* 1. Starfish. It swims about and eats: a spend drifts in, an arm takes it and folds it to the mouth, and every coin that stayed is bigger.
         2. The tide comes in round it, and the coins that stay pair up: the same pool, holding liquidity */
      if (t > -0.45 && t < 8.75) {
        const up = easeOut(lin(t, -0.4, 0.55)), away = easeIn(lin(t, 7.7, 8.7)), show = clamp01((t + 0.4) * 6) * (1 - span(t, 8.25, 8.7)), fed = span(t, 0.6, 3.2);
        const tide = span(t, 4.0, 5.0) * (1 - span(t, 7.6, 8.3)), pair = span(t, 4.2, 5.3);
        const q = t + 0.45 + s;                        // its own time: it runs while the page is still, too
        const over = 0.12 * Math.sin(Math.PI * lin(t, -0.25, 0.6)), size = (mix(0.05, narrow ? 0.46 : 0.45, up) + over * 0.6) * (1 - 0.95 * away) * Z;
        const roam = up * (1 - away) * Z, sx = CX + (Math.sin(q * 0.53) * 44 + Math.sin(q * 0.89 + 2) * 24) * roam * (narrow ? 0.7 : 1), sy = CY + (Math.sin(q * 0.67 + 1) * 26 + Math.sin(q * 1.13) * 12) * roam;
        const lean = (Math.cos(q * 0.53) * 21 + Math.cos(q * 0.89 + 2) * 18) / 39;       // which way it is swimming, -1..1

        // the meals under way: where each is, and what it asks of its arm and of the mouth
        const fold = [0, 0, 0, 0, 0], dip = [0, 0, 0, 0, 0], glow = [0, 0, 0, 0, 0], meals = [];
        let mouth = 0, beat = 0;
        for (let j = Math.max(0, Math.floor((q - MEALS) / MEAL)); j <= q / MEAL; j++) {
          const age = q - j * MEAL, k = (j * 2) % 5;
          if (age > MEALS) continue;
          const bring = ease(lin(age, 1.25, 2.15)), back = ease(lin(age, 2.4, 3.2)), gone1 = span(age, 2.1, 2.4);
          fold[k] = Math.max(fold[k], bring * (1 - back)); dip[k] += 0.5 * span(age, 0.9, 1.2) * (1 - bring);
          mouth = Math.max(mouth, span(age, 1.5, 2.0) * (1 - span(age, 2.3, 2.6)));
          if (age > 2.3) beat += Math.exp(-(age - 2.3) * 4.5);
          meals.push({ j, k, age, gone1 });
        }
        glow.fill(clamp01(beat) * 0.9);

        // the tide: swells coming up from under the screen, one of them across the starfish
        if (tide > 0.01) TIDE.forEach(([dy, light, front], n) => swell(F, front ? F.front : c, CY + dy * Z + (1 - tide) * (high / 2 + 60 + n * 26), (11 + n * 2) * Z, q * (1.1 - n * 0.12) + n * 1.9, light * clamp01(tide * 1.6), front ? 6 : 4.5));
        shock(F, CX, CY + 46 * Z, t, 4.5, 70 * Z, 640, accent, 0.22);

        // the coins that stay: a loose ring round it, each bobbing by itself. With the tide in they turn over and are pairs, the ether behind its coin
        const reach = mix(40, narrow ? 236 : 240, up) * (1 + away * 1.8) * Z;
        const stay = (front) => {
          for (let n = 0; n < STAY; n++) {
            const i = n ^ 1, flip = span(t, 4.25 + (i >> 1) * 0.14, 5.05 + (i >> 1) * 0.14), kind = flip > 0.5 ? PAIR[i] : HELD[i % 4];
            if (!kind) continue;
            const a = (i / STAY) * TAU + (t + 0.4) * 0.35 + s * 0.1 + pair * (i & 1 ? -1 : 1) * (TAU / 16 - 0.1), z = Math.sin(a), k = 1 + z * 0.2;
            if (z > 0 !== front) continue;
            const x = CX + Math.cos(a) * reach * k * (narrow ? 0.66 : 0.62) + Math.sin(q * 0.8 + i * 2.1) * 7 * Z, y = CY + (z * reach * (narrow ? 0.56 : 0.64 * Math.min(1, (high - 90) / 450)) - Math.cos(a) * reach * 0.12) * k + Math.cos(q * 0.7 + i * 1.7) * 8 * Z;
            flat(F, front ? F.front : F.back, x, y, (mix(19, 27, fed) + 2 * clamp01(beat)) * k * Z, kind, up * (1 - span(t, 7.9, 8.5)) * (PAIR[i] ? 1 : 1 - clamp01(flip * 2)), span(t, 0.1, 0.55), 0.5 * Math.sin(q * 0.9 + i * 1.3) + Math.PI * flip);
          }
        };
        shock(F, CX, CY, t, 0.12, 30, 560, accent);
        burst(F, CX, CY, t, 0.12, 30 * Z, accent, 1.9 * Z);
        stay(false);
        star.set({ tone: [0.85, 0.85, 0.85, 0.85, 0.85], glow, fold, dip, mouth, wave: q / 3.4, swell: 1 + 0.07 * clamp01(beat), curl: 1.7 });
        const view = starView(sx, sy, size, { spin: (1 - up) * -4.2 + q * 0.13 - lean * 0.3 + away * 3, tip: -0.36 - 0.16 * Math.sin(q * 0.6), sway: 0.3 * lean });
        F.solid({ ...star.body(view), gain: 1.25, fade: show });
        stay(true);
        const p3 = [0, 0, 0], p2 = [0, 0], m2 = [0, 0];
        project(view, [0, 0, 24], m2);
        for (const { j, k, age, gone1 } of meals) {
          if (gone1 >= 1) continue;
          project(view, star.holdPoint(k, 0.8, p3), p2);
          // in from outside, beyond the arm that will take it; held; then into the mouth
          const come = easeOut(lin(age, 0, 1.15)), dx = p2[0] - sx, dy = p2[1] - sy, len = Math.hypot(dx, dy) || 1, far = (1 - come) * 230 * Z, bend = Math.sin(come * Math.PI) * 46 * Z * (j % 2 ? 1 : -1);
          const x = mix(p2[0] + (dx / len) * far - (dy / len) * bend, m2[0], gone1), y = mix(p2[1] + (dy / len) * far + (dx / len) * bend, m2[1], gone1);
          flat(F, F.front, x, y, 20 * Z * (1 - 0.75 * gone1), HELD[j % 4], show * up * clamp01(age * 3) * (1 - 0.4 * gone1), 1, (1 - come) * 3 + 0.3 * Math.sin(age * 3));
        }
        // what it ate goes out to the coins that stay
        if (beat > 0.02) for (const { age } of meals) { const v = (age - 2.3) / 0.9; if (v > 0 && v < 1) for (const g of grains) { const a = g.lag * 28.6 + g.bend, d = mix(30, 210, easeOut(v)) * Z; F.dot(sx + Math.cos(a) * d, sy + Math.sin(a) * d * 0.8, show * (1 - v), accent); } }
        if (!narrow) {
          const y = Math.min(CY + 238, 270 + high / 2 - 16);
          say("every spend pays the notes that stay", CX, y, span(t, 1.2, 1.5) * (1 - span(t, 3.7, 4.0)), accent);
          say("a pair earns its swap fees as well", CX, y, span(t, 5.3, 5.6) * (1 - span(t, 7.45, 7.75)), accent);
        }
      }

      /* 3. down Bitcoin's chain after a proof; Ethereum comes up and checks it, line by line. 4. Then it stands back, and sends a proof of its own over to the block */
      blocks(F, t, span(t, 8.1, 8.9) * (1 - span(t, 9.6, 10.25)), BTC, ETH);
      if (t > 8 && t < 11.1) {
        // the proof: a comet wound tight round the line of flight, caught by Ethereum
        const ahead = mix(170, 900, easeIn(lin(t, 8.1, 10.9))), on = span(t, 8.1, 8.5) * (1 - span(t, 9.7, 10.05));
        for (const p of proof) {
          const z = Math.max(60, ahead - p.lag * p.lag * 420), k = (LENS / z) * Z, a = p.a + t * 6 + z * 0.02, r = p.r * (0.5 + 1.1 * p.lag);
          F.dot(CX + Math.cos(a) * r * k, CY + Math.sin(a) * r * k, on * (1 - 0.75 * p.lag), accent);
        }
        F.dot(CX, CY, on, "255,255,255");
        say("the proof", CX, CY + 74 * Z, span(t, 8.7, 9.0) * (1 - span(t, 9.5, 9.8)), accent);
      }
      const ex = Math.min(CX + (narrow ? 86 : 200) * K, 480 + wide / 2 - (narrow ? 34 : 62) * K), ey = CY - (narrow ? 112 : 196) * K;      // where Ethereum stands while Taxis plays
      if (t > 9 && t < 14.9) {
        const come = easeOut(lin(t, 9.1, 10.4)), back = ease(lin(t, 11.55, 12.25)), off = span(t, 14.35, 14.85), scan = ease(lin(t, 10.15, 10.92));
        const size = mix(mix(0.03, 1.2, Math.pow(come, 1.6)), 0.44, back) * (1 - 0.5 * off) * Z, x = mix(CX, ex + off * 120, back), y = mix(CY, ey - off * 90, back);
        cut = 104 - 208 * scan;                            // the check runs down it: what is checked has its colour, and a green ring closes round it as it goes
        solidCoin(F, eth, x, y, size, TAU * (come - 1) + sway * back, -0.1, 1 - off);
        cut = -200;
        const ring = 1 - span(t, 11.45, 11.75);
        if (scan > 0 && ring > 0.01) {
          const h = 98 * size, sy = y - h + scan * 2 * h, w = Math.sqrt(Math.max(0, h * h - (sy - y) * (sy - y)));
          if (scan < 1) { F.front.strokeStyle = F.tint(accent, 1); F.front.lineWidth = 4; F.front.beginPath(); F.front.moveTo(x - w, sy); F.front.lineTo(x + w, sy); F.front.stroke(); }
          F.front.strokeStyle = F.tint(accent, 1, ring); F.front.lineWidth = 5; F.front.lineCap = "round";
          for (const way of [-1, 1]) { F.front.beginPath(); F.front.arc(x, y, 116 * size, -Math.PI / 2, -Math.PI / 2 + way * Math.PI * scan, way < 0); F.front.stroke(); }
        }
        say("Ethereum checks it", CX, CY + (narrow ? 104 : 164) * K, span(t, 10.2, 10.45) * (1 - span(t, 11.45, 11.7)), ETH);
        shock(F, CX, CY, t, 10.95, 110 * Z, 520, accent);
        burst(F, CX, CY, t, 10.95, 90 * Z, accent, 1.6 * Z);
      }

      /* 4. back up the chain: a block comes to meet us, shut on a bitcoin. Ethereum's proof goes over and fits it, and the block breaks open.
         5. A block closes round the same bitcoin again, and stays behind on Bitcoin; what comes out of it wears a green band, and is txBTC */
      blocks(F, t, span(t, 11.5, 12.1) * (1 - span(t, 12.7, 13.2)), ETH, BTC);
      let tx = CX, ty = CY, tyaw = 0;                    // where txBTC is, for part 6 to take it from
      if (t > 11.6) {
        const near = ease(lin(t, 11.7, 13.0)), fits = span(t, 13.87, 14.1), open = 1050 * easeOut(lin(t, 14.5, 15.75)), push = span(t, 14.5, 15.55), show = span(t, 12.3, 12.6);
        const down = span(t, 16.0, 16.9), join = span(t, 18.1, 19.0), left = 1 - span(t, 20.2, 20.8);
        const size = mix(mix(0.05, 0.84, near) * (1 + 0.6 * push), 1, down) * (1 - 0.45 * join) * Z, bx = CX - join * (narrow ? 60 : 90) * K, by = CY - join * (narrow ? 56 : 84) * K;
        const yaw = TAU * easeOut(lin(t, 14.45, 15.85)) + TAU * ease(lin(t, 16.1, 17.7)) + 0.3 * join + sway * 0.5, shut = (i) => 620 * (1 - easeIn(lin(t, 16.3 + Math.floor(i / 2) * 0.32, 17.15 + Math.floor(i / 2) * 0.32)));
        if (left > 0.02) {
          if (t < 15.8) block(F, CX, CY, 124 * size, 0.62 - 0.3 * near + 0.05 * Math.sin(s * 0.5), -0.32, open, fits > 0.5 ? accent : BTC, show * (1 - span(t, 15.25, 15.75)));
          else block(F, bx, by, 124 * size, 0.95 - 0.55 * join + 0.06 * Math.sin(s * 0.5), -0.32, shut, BTC, clamp01((t - 16.25) * 3) * (1 - 0.35 * join) * left);
          solidCoin(F, btc, bx, by, size, yaw, -0.14, show * left);
        }
        if (t < 14.4) for (const p of proof) {         // the proof: the comet of part 3, the other way
          const v = lin(t, 13.2 + p.lag * 0.45, 13.7 + p.lag * 0.45);
          if (v <= 0 || v >= 1) continue;
          const e = easeIn(v) * 0.6 + v * 0.4, r = p.r * 0.8 * Z * (1 - 0.7 * e), a = p.a + t * 7, up = Math.sin(v * Math.PI) * 46 * Z;
          F.dot(mix(ex, CX, e) + Math.cos(a) * r, mix(ey, CY, e) - up + Math.sin(a) * r, 1 - 0.4 * p.lag, accent);
        }
        shock(F, CX, CY, t, 13.9, 60 * Z, 300, accent);
        if (!narrow) say("a proof opens it", CX, CY + 196 * K, span(t, 13.95, 14.15) * (1 - span(t, 15.75, 16.0)), accent);
        shock(F, CX, CY, t, 14.52, 120 * Z, 620, BTC);
        burst(F, CX, CY, t, 14.5, 110 * Z, BTC, 2 * Z); burst(F, CX, CY, t, 14.55, 110 * Z, accent, 1.3 * Z);
        [17.15, 17.47, 17.79].forEach((at) => burst(F, CX, CY, t, at, 130 * Z, BTC, 1.2 * Z));
        shock(F, CX, CY, t, 17.79, 120 * Z, 420, BTC);
        say("your BTC, locked on Bitcoin", bx, by + (narrow ? 146 : 208) * K * (1 - 0.45 * join), span(t, 17.85, 18.1) * (1 - span(t, 18.5, 18.8)), BTC);
        // txBTC: out of the block, down to the front
        const out = ease(lin(t, 18.2, 18.95));
        tx = mix(bx, CX + (narrow ? 50 : 96) * K, out); ty = mix(by, CY + (narrow ? 40 : 64) * K, out); tyaw = TAU * (easeOut(lin(t, 18.2, 19.0)) - 1) + sway;
        if (out > 0.01 && t < 20.4) {
          solidCoin(F, btc, tx, ty, 0.62 * out * Z, tyaw, -0.1, out);
          hoop(F, tx, ty, 72 * out * Z, -0.1 + 1.25 * (1 - out), tyaw * 0.5, accent, out, Math.max(3.4, 5 * Z));
          say("txBTC", tx, ty + (narrow ? 64 : 100) * K, span(t, 18.9, 19.15) * (1 - span(t, 20.05, 20.3)), accent);
        }
      }

      /* 6. the rush: every kind of coin; ours seals, and the seal runs out from it until all of them are the same blank note */
      const inCrowd = span(t, 20.0, 20.8) * (1 - span(t, T + 0.3, T + 1.1));
      if (inCrowd > 0.02) {
        const seen = [];
        for (const p of crowd) { const z = wrap(p.z - go, 1700) + 70; seen.push([z, p]); }
        seen.sort((a, b) => b[0] - a[0]);
        for (const [z, p] of seen) {
          const k = (LENS / z) * Z, x0 = (p.x * cr - p.y * sr) * k, y0 = (p.x * sr + p.y * cr) * k, r = 38 * k;
          if (r > 150 || Math.abs(x0) > 800 || Math.abs(y0) > 460) continue;
          const seals = 22.05 + p.seal * 0.75 + (z / 1770) * 0.35, lit = 1 - span(t, seals, seals + 0.22);
          flat(F, c, CX + x0, CY + y0, r, p.kind, inCrowd * clamp01((1770 - z) / 500) * clamp01((z - 130) / 110), lit, p.turn + t * 1.6 + s * 0.3);
        }
        shock(F, CX, CY, t, 22.02, 50 * Z, 620, accent, 0.8);
      }
      if (t >= 20.4) {
        const small = span(t, 20.4, 21.7), seal = span(t, 21.9, 22.1), lost = span(t, 23.3, 24.6), end = 1 - span(t, T + 0.3, T + 1.0);
        const x = mix(tx, CX, small) + (Math.sin(t * 1.3) * 14 + lost * 150 * Z) * small, y = mix(ty, CY, small) + (Math.cos(t * 1.1) * 10 - lost * 74 * Z) * small;
        const scale = mix(0.62, 0.4, small) * Z, yaw = tyaw + TAU * ease(lin(t, 20.5, 21.85));
        if (seal < 1) { solidCoin(F, btc, x, y, scale, yaw, -0.1, 1 - seal); hoop(F, x, y, 116 * scale, -0.1, yaw * 0.5, accent, 1 - seal, Math.max(3.4, 8 * scale)); }
        if (seal > 0) flat(F, F.front, x, y, 40 * Z * (1 - 0.42 * lost), "btc", seal * end, 0, lost * t * 0.6);
        hoop(F, x, y, mix(90, 54, seal) * Z, 0.05, 0.05, accent, seal * (1 - span(t, 23.2, 23.8)), 4);
        say("your note", x, y + 72 * Z, span(t, 22.15, 22.35) * (1 - span(t, 23.15, 23.4)), accent);
      }
    },
  };
}
