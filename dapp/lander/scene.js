// scene.js: the front page's story, one bitcoin followed through Tacit, drawn full screen on Starfish's glyph stage.
//
// Six parts of STEP seconds each, run by the scroll:
//   1. a bitcoin spins down and a Bitcoin block closes round it, face by face; the block joins its chain
//   2. the camera dives down the chain after a proof. The bitcoin goes by and stays behind; Ethereum checks the proof; txBTC comes out
//   3. a rush of coins of every kind. Ours seals, and the seal spreads out from it until all of them are the same blank note
//   4. the notes wind in and are a starfish. Every spend feeds it, and with every one the coins that stay are bigger
//   5. back up the chain to the block, still shut; a proof comes over from Ethereum and fits it (Taxis)
//   6. the block breaks open on the same bitcoin
// What tells txBTC from BTC is the green band it wears, from the check on Ethereum until it is bitcoin again.
// Everything is a pure function of the clock (and of `live`, the slow drift while nobody scrolls), so it plays backwards too.
import { clamp01, ease, easeIn, easeOut, span, lin, mix, rnd, TAU, rotX, rotY, mul, project } from "/starfish/glyph/engine.js?cb=ab298180";
import { createStarfish, starView } from "/starfish/glyph/starfish.js?cb=29820fb3";
import { coin, markRgb } from "/starfish/glyph/coins.js?cb=d51ff185";
import { STEP, PARTS, T, LEAD } from "/lander/clock.js?cb=7cd1833f";
import { coinSolid } from "/lander/coin-solid.js?cb=ac633d01";

const BTC = markRgb("btc"), ETH = markRgb("eth"), HELD = ["eth", "tac", "dai", "wsteth"], KINDS = ["btc", "eth", "tac", "btc", "dai", "eth", "wsteth"];
const LENS = 420;

/** made for a stage: wide and high, how much of the 960 x 540 the stage shows; narrow, a phone (the words are under the picture, not beside it);
    top and right, where the words begin (a phone) and end (beside it), and bar, the page's own header, all in the stage's units */
export function lander(G, accent, { wide = 960, high = 540, narrow = false, top = 540, right = 0, bar = 54 } = {}) {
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
  const HERO = narrow ? { btc: [CX0 + 44, CY0 - 98, 0.7 * Z0], eth: [CX0 - 32, CY0 - 50, 0.86 * Z0], tac: [CX0 + 60, CY0 - 16, 0.56 * Z0] }
    : { btc: at0(108, -96, 0.94), eth: at0(-90, 24, 1.12), tac: at0(112, 114, 0.76) };
  const live = { s: 0, v: 0, away: 0 };                         // the drift's clock, and how fast the story is running (seconds of it a second)

  const dust = Array.from({ length: 240 }, (_, i) => { const a = rnd(i, 1) * TAU, r = 60 + 620 * Math.sqrt(rnd(i, 2)); return { x: Math.cos(a) * r, y: Math.sin(a) * r * 0.75, z: rnd(i, 3) * 1500 }; });
  const crowd = Array.from({ length: 42 }, (_, i) => { const a = i * 2.39996, r = 90 + 430 * Math.sqrt(rnd(i, 4)); return { x: Math.cos(a) * r, y: Math.sin(a) * r * 0.72, z: ((i * 0.618034) % 1) * 1700, kind: KINDS[i % KINDS.length], turn: rnd(i, 6) * TAU, seal: r / 520 }; });
  const sparks = Array.from({ length: 150 }, (_, i) => ({ a: rnd(i, 8) * TAU, v: 90 + rnd(i, 9) * 300, life: 0.35 + rnd(i, 10) * 0.6 }));
  const proof = Array.from({ length: 120 }, (_, i) => ({ a: rnd(i, 11) * TAU, r: 8 + rnd(i, 12) * 34, lag: rnd(i, 13) }));
  // part 4: the spends the starfish eats. One every MEAL seconds, each MEALS long, by an arm that is not beside the last one's
  const MEAL = 1.9, MEALS = 3.3, STAY = 8;
  const grains = Array.from({ length: 46 }, (_, i) => ({ lag: rnd(i, 14) * 0.22, bend: (rnd(i, 15) - 0.5) * 80 }));
  const hits = [[2.0, 3], [2.32, 3], [2.64, 5], [6.95, 5], [9.4, 3], [12.55, 6], [18.75, 4], [20.6, 6]];

  /** How far the camera has flown by t: it speeds up through the blocks and the crowd, and runs back on the way out. */
  const flown = (t) => 150 * t + 1500 * span(t, 4.0, 7.0) + 2600 * span(t, 7.8, 11.8) + 500 * span(t, 11.8, 14) - 3600 * span(t, 16, 19.2);
  /** The camera's roll. */
  const bank = (t) => 0.1 * Math.sin(t * 0.8) + 0.75 * span(t, 4.2, 7) - 0.75 * span(t, 7.4, 9.4) + 0.5 * span(t, 9.6, 12.4) - 0.5 * span(t, 12.8, 14.6) - 0.75 * span(t, 16.2, 18.8);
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
  function flat(F, layer, x, y, r, kind, alpha, lit, turn) {
    if (r < 6.5 || alpha < 0.03) return;                 // smaller than its own rim: nothing to make out
    const w = Math.cos(turn), sx = (w < 0 ? -1 : 1) * Math.max(0.16, Math.abs(w));
    layer.save(); layer.translate(x, y); layer.scale(Math.abs(sx), 1); layer.translate(-x, -y);
    coin(layer, F, x, y, r, kind, alpha, lit);
    layer.restore();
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
      c.lineCap = "butt";
      for (const p of dust) {
        const z = wrap(p.z - go, 1500) + 30, k = LENS / z, k2 = LENS / (z + rush), px = p.x * cr - p.y * sr, py = p.x * sr + p.y * cr, x = CX + px * k, y = CY + py * k;
        if (x < -20 || x > 980 || y < -20 || y > 560) continue;
        const light = 0.46 * (1 - z / 1530) * clamp01(z / 90);
        c.strokeStyle = F.grey(1, light); c.lineWidth = 3;
        c.beginPath(); c.moveTo(x, y); c.lineTo(CX + px * k2 + 1, CY + py * k2 + 1); c.stroke();
      }

      /* 1. the bitcoin, and the block that closes on it; 2. both go by as the camera dives, and stay behind */
      // before it, on the first screen: an ether, a TAC and the bitcoin. The other two go by as the story starts, each its own way; for the card all turn edge on and are gone
      const gone = easeIn(live.away) * (1 - span(t, -1.0, -0.2)), first = 1 - span(t, -LEAD, -0.25), hide = gone > 0.97 ? 0 : 1;
      const aside = narrow ? 0 : 54 * span(t, -LEAD, -LEAD + 0.22);            // the words move over for the side menu as the page is first scrolled, and the three with them
      if (t < 5.3) {
        const down = span(t, -0.8, 1.9), join = span(t, 2.85, 3.9), pass = easeIn(lin(t, 4.0, 5.2)), fade = 1 - span(t, 4.85, 5.25);
        const grow = (1 - 0.3 * join) * (1 + 2.6 * pass), x = CX - pass * (narrow ? 190 : 330), y = CY + pass * 420 + join * 12 * Z;
        const yaw = TAU * 2 * (easeOut(lin(t, -LEAD, 2.5)) - 1) + sway * 0.5, box = 0.95 - 0.55 * join + 0.06 * Math.sin(s * 0.5), tilt = -0.32;
        const shut = (i) => 620 * (1 - easeIn(lin(t, 1.15 + Math.floor(i / 2) * 0.32, 2.0 + Math.floor(i / 2) * 0.32)));
        // the chain it joins, running off into the distance where the camera is about to go
        if (join > 0.02) for (let i = 5; i >= 1; i--) {
          const f = Math.pow(0.66, i), in1 = easeOut(clamp01(join * 2.2 - i * 0.22)), e = 1 - f, dx = (narrow ? 96 : 250) * e * 1.25, dy = -(narrow ? 96 : 150) * e * 1.25;
          block(F, CX + dx * (1 - pass) + (1 - in1) * 240, CY + dy * (1 - pass), 84 * f * Z * (1 + pass * 1.5), box, tilt, 0, BTC, 0.85 * in1 * (1 - span(t, 4.4, 4.9)), c);
        }
        block(F, x, y, 124 * Z * grow, box, tilt, shut, BTC, clamp01((t - 1.1) * 3) * fade);
        const lead = (t < -0.2 && gone <= 0.97) || t >= -0.2 ? 1 : 0;
        solidCoin(F, btc, mix(x, HERO.btc[0] + aside, first), mix(y, HERO.btc[1], first), mix(mix(1.4, 1.0, down) * Z, HERO.btc[2], first) * grow, yaw + join * 0.3 + first * 0.5 + gone * TAU * 0.67, -0.14, fade * lead);
        [2.0, 2.32, 2.64].forEach((at) => burst(F, x, y, t, at, 130 * Z, BTC, 1.2 * Z));
        shock(F, CX, CY, t, 2.64, 120 * Z, 420, BTC);
        say("your BTC, locked on Bitcoin", CX, CY + (narrow ? 146 : 208) * K, span(t, 2.75, 3.1) * (1 - span(t, 3.95, 4.25)), BTC);
      }
      if (t < -0.2) {
        const by = easeIn(lin(t, -LEAD, -0.25));
        const [ex, ey, es] = HERO.eth, [tx, ty, ts] = HERO.tac;
        solidCoin(F, tac, tx + aside + by * 250, ty + by * 390, ts * (1 + 1.7 * by), 0.36 - sway * 1.2 - (t + LEAD) * 1.8 - gone * TAU * 0.74, -0.12, hide);
        solidCoin(F, eth, ex + aside - by * 70, ey + by * 380, es * (1 + 1.7 * by), -0.42 + sway * 1.4 + (t + LEAD) * 2 + gone * TAU * 0.82, -0.12, hide);
      }
      blocks(F, t, span(t, 4.1, 4.9) * (1 - span(t, 5.6, 6.25)), BTC, ETH);
      if (t > 4 && t < 7.1) {
        // the proof: a comet wound tight round the line of flight, let go of by the block and caught by Ethereum
        const ahead = mix(170, 900, easeIn(lin(t, 4.1, 6.9))), on = span(t, 4.1, 4.5) * (1 - span(t, 5.7, 6.05));
        for (const p of proof) {
          const z = Math.max(60, ahead - p.lag * p.lag * 420), k = (LENS / z) * Z, a = p.a + t * 6 + z * 0.02, r = p.r * (0.5 + 1.1 * p.lag);
          F.dot(CX + Math.cos(a) * r * k, CY + Math.sin(a) * r * k, on * (1 - 0.75 * p.lag), accent);
        }
        F.dot(CX, CY, on, "255,255,255");
        say("the proof", CX, CY + 74 * Z, span(t, 4.7, 5.0) * (1 - span(t, 5.5, 5.8)), accent);
      }
      if (t > 5 && t < 8.5) {
        // Ethereum comes up and checks it, line by line; then it stands back, and txBTC is there
        const come = easeOut(lin(t, 5.1, 6.4)), back = ease(lin(t, 6.96, 7.24)), off = span(t, 7.95, 8.45), size = mix(0.03, 1.2, Math.pow(come, 1.6)) * (1 - 0.62 * back) * (1 + off) * Z;
        const x = CX + back * (narrow ? 66 : 150) * K, y = CY - back * (narrow ? 84 : 128) * K;
        const scan = ease(lin(t, 6.15, 6.92));             // the check runs down it: what is checked has its colour, and a green ring closes round it as it goes
        cut = 104 - 208 * scan;
        solidCoin(F, eth, x, y, size, TAU * (come - 1) + sway * back, -0.1, 1 - off);
        cut = -200;
        const ring = Math.min(1, scan * 1.02) * (1 - span(t, 7.0, 7.3));
        if (scan > 0 && ring > 0.01) {
          const h = 98 * size, sy = y - h + scan * 2 * h, w = Math.sqrt(Math.max(0, h * h - (sy - y) * (sy - y)));
          if (scan < 1) { F.front.strokeStyle = F.tint(accent, 1); F.front.lineWidth = 4; F.front.beginPath(); F.front.moveTo(x - w, sy); F.front.lineTo(x + w, sy); F.front.stroke(); }
          F.front.strokeStyle = F.tint(accent, 1, 1 - span(t, 7.0, 7.3)); F.front.lineWidth = 5; F.front.lineCap = "round";
          for (const way of [-1, 1]) { F.front.beginPath(); F.front.arc(x, y, 116 * size, -Math.PI / 2, -Math.PI / 2 + way * Math.PI * scan, way < 0); F.front.stroke(); }
        }
        say("Ethereum checks it", CX, CY + (narrow ? 104 : 164) * K, span(t, 6.2, 6.45) * (1 - span(t, 6.9, 7.05)), ETH);
        shock(F, CX, CY, t, 6.95, 110 * Z, 520, accent);
        burst(F, CX, CY, t, 6.95, 90 * Z, accent, 1.6 * Z);
      }

      /* 3. the rush: every kind of coin; ours seals, and the seal runs out from it */
      const wind = ease(lin(t, 10.9, 12.5)), inCrowd = span(t, 7.7, 8.5) * (1 - span(t, 12.35, 12.6));
      if (inCrowd > 0.02) {
        const seen = [];
        for (const p of crowd) { const z = wrap(p.z - go, 1700) + 70; seen.push([z, p]); }
        seen.sort((a, b) => b[0] - a[0]);
        for (const [z, p] of seen) {
          const k = (LENS / z) * Z, a = roll + wind * (2.2 + 260 / z), pull = 1 - 0.96 * wind, x0 = (p.x * Math.cos(a) - p.y * Math.sin(a)) * k * pull, y0 = (p.x * Math.sin(a) + p.y * Math.cos(a)) * k * pull, r = 38 * k * (1 - 0.55 * wind);
          if (r > 150 || Math.abs(x0) > 800 || Math.abs(y0) > 460) continue;
          const seals = 9.45 + p.seal * 0.75 + (z / 1770) * 0.35, lit = 1 - span(t, seals, seals + 0.22);
          flat(F, c, CX + x0, CY + y0, r, p.kind, inCrowd * clamp01((1770 - z) / 500) * clamp01((z - 130) / 110), lit, p.turn + t * 1.6 + s * 0.3);
        }
        shock(F, CX, CY, t, 9.42, 50 * Z, 620, accent, 0.8);
      }
      if (t > 6.9 && t < 12.6) {
        const out = ease(lin(t, 7.08, 7.5)), small = span(t, 8.1, 9.2), seal = span(t, 9.3, 9.5), lost = span(t, 10.4, 11.8);
        const scale = mix(1.02 * out, 0.4, small) * Z, float = small * (1 - wind);
        const x = CX + (Math.sin(t * 1.3) * 14 + lost * 150 * Z) * float + (1 - out) * (narrow ? 66 : 150) * K, y = CY + (Math.cos(t * 1.1) * 10 - lost * 74 * Z) * float - (1 - out) * (narrow ? 84 : 128) * K;
        const yaw = TAU * (easeOut(lin(t, 7.08, 7.54)) - 1) + TAU * ease(lin(t, 8.0, 9.25)) + sway;
        if (seal < 1) { solidCoin(F, btc, x, y, scale, yaw, -0.1, out * (1 - seal)); hoop(F, x, y, 116 * scale, -0.1 + 1.25 * (1 - out), yaw * 0.5, accent, out * (1 - seal), Math.max(3.4, 8 * scale)); }
        if (seal > 0) flat(F, F.front, x, y, 40 * Z * (1 - 0.42 * lost), "btc", seal * (1 - span(t, 12.2, 12.5)), 0, lost * t * 0.6);
        hoop(F, x, y, mix(90, 54, seal) * Z, 0.05, 0.05, accent, seal * (1 - span(t, 10.5, 11.1)), 4);
        say("txBTC", x, y + (narrow ? 88 : 146) * K, span(t, 7.4, 7.65) * (1 - span(t, 7.95, 8.15)), accent);
        say("your note", x, y + 72 * Z, span(t, 9.55, 9.75) * (1 - span(t, 10.35, 10.6)), accent);
      }

      /* 4. what they wound into. It swims about and eats: a spend drifts in, an arm takes it and folds it to the mouth, and every coin that stayed is bigger */
      if (t > 12.3 && t < 17.8) {
        const up = easeOut(lin(t, 12.45, 13.3)), away = easeIn(lin(t, 16, 17.6)), show = clamp01((t - 12.45) * 6) * (1 - span(t, 17, 17.6)), fed = span(t, 13.3, 15.8);
        const q = t - 12.4 + s;                        // its own time: it runs while the page is still, too
        const over = 0.12 * Math.sin(Math.PI * lin(t, 12.6, 13.4)), size = (mix(0.05, narrow ? 0.46 : 0.45, up) + over * 0.6) * (1 - 0.95 * away) * Z;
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

        // the coins that stay: a loose ring round it, each bobbing by itself
        const reach = mix(40, narrow ? 236 : 240, up) * (1 + away * 1.8) * Z;
        const stay = (front) => {
          for (let i = 0; i < STAY; i++) {
            const a = (i / STAY) * TAU + (t - 12) * 0.35 + s * 0.1, z = Math.sin(a), k = 1 + z * 0.2;
            if (z > 0 !== front) continue;
            const x = CX + Math.cos(a) * reach * k * (narrow ? 0.66 : 0.62) + Math.sin(q * 0.8 + i * 2.1) * 7 * Z, y = CY + (z * reach * (narrow ? 0.56 : 0.64 * Math.min(1, (high - 90) / 450)) - Math.cos(a) * reach * 0.12) * k + Math.cos(q * 0.7 + i * 1.7) * 8 * Z;
            flat(F, front ? F.front : F.back, x, y, (mix(19, 27, fed) + 2 * clamp01(beat)) * k * Z, HELD[i % 4], up * (1 - span(t, 16.3, 17)), span(t, 12.8, 13.3), 0.5 * Math.sin(q * 0.9 + i * 1.3));
          }
        };
        shock(F, CX, CY, t, 12.55, 30, 560, accent);
        burst(F, CX, CY, t, 12.55, 30 * Z, accent, 1.9 * Z);
        stay(false);
        star.set({ tone: [0.85, 0.85, 0.85, 0.85, 0.85], glow, fold, dip, mouth, wave: q / 3.4, swell: 1 + 0.07 * clamp01(beat), curl: 1.7 });
        const view = starView(sx, sy, size, { spin: (1 - up) * -4.2 + q * 0.13 - lean * 0.3 + away * 3, tip: -0.36 - 0.16 * Math.sin(q * 0.6), sway: 0.3 * lean });
        F.solid({ sdf: star.sdf, shade: star.shade, hull: star.hull(view), view, gain: 1.25, bound: 238, fade: show });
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
        if (!narrow) say("every spend pays the notes that stay", CX, Math.min(CY + 238, 270 + high / 2 - 16), span(t, 13.7, 14) * (1 - span(t, 15.8, 16.1)), accent);
      }

      /* 5. back up the chain: the block comes to meet us, still shut. Ethereum sends a proof over, and it fits; 6. the block breaks, and it is the same bitcoin */
      blocks(F, t, span(t, 16.3, 17) * (1 - span(t, 18.2, 18.8)), ETH, BTC);
      if (t > 16.2) {
        const near = ease(lin(t, 16.3, 18.15)), open = 1050 * easeOut(lin(t, 20.6, 21.85)), push = span(t, 20.6, 21.65), scale = mix(0.05, 0.84, near) * (1 + 0.6 * push) * Z, show = span(t, 17.45, 17.75);
        const yaw = TAU * (easeOut(lin(t, 20.55, 21.95)) - 1) + 0.22 * Math.max(0, t - 21.95) + sway, fits = span(t, 18.72, 18.95), ex = Math.min(CX + (narrow ? 86 : 200) * K, 480 + wide / 2 - (narrow ? 34 : 62) * K), ey = CY - (narrow ? 112 : 196) * K;
        const here = span(t, 17.6, 18.1) * (1 - span(t, 20.2, 20.6));
        if (here > 0.02) solidCoin(F, eth, ex + (1 - here) * 120, ey - (1 - here) * 90, 0.44 * here * Z, TAU * (here - 1) * 0.6 + sway, -0.1, here);
        block(F, CX, CY, 124 * scale, 0.62 - 0.3 * near + 0.05 * Math.sin(s * 0.5), -0.32, open, fits > 0.5 ? accent : BTC, show * (1 - span(t, 21.35, 21.85)));
        solidCoin(F, btc, CX, CY, scale, yaw, -0.14, show);
        const band = 1 - span(t, 20.6, 20.85);         // the green band comes off with the block
        hoop(F, CX, CY, 116 * scale, -0.1, yaw * 0.5, accent, show * band, Math.max(3.4, 8 * scale));
        for (const p of proof) {                       // the proof: the comet of part 2, the other way
          const v = lin(t, 18.05 + p.lag * 0.45, 18.55 + p.lag * 0.45);
          if (v <= 0 || v >= 1) continue;
          const e = easeIn(v) * 0.6 + v * 0.4, r = p.r * 0.8 * Z * (1 - 0.7 * e), a = p.a + t * 7, up = Math.sin(v * Math.PI) * 46 * Z;
          F.dot(mix(ex, CX, e) + Math.cos(a) * r, mix(ey, CY, e) - up + Math.sin(a) * r, 1 - 0.4 * p.lag, accent);
        }
        shock(F, CX, CY, t, 18.75, 60 * Z, 300, accent);
        if (!narrow) say("a proof opens it", CX, CY + 196 * K, span(t, 18.8, 19.0) * (1 - span(t, 20.25, 20.5)), accent);
        shock(F, CX, CY, t, 20.62, 120 * Z, 620, BTC);
        burst(F, CX, CY, t, 20.6, 110 * Z, BTC, 2 * Z); burst(F, CX, CY, t, 20.65, 110 * Z, accent, 1.3 * Z);
        say("your BTC again", CX, CY + (narrow ? 146 : 214) * K, span(t, 21.25, 21.65) * (1 - span(t, 24.2, 24.7)), BTC);
      }
    },
  };
}
