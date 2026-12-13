// Two locks. A block falls and stops on the first gate. The gate checks it, lights and opens;
// the block falls and stops again on the second. Only when that one opens too does it land and
// join the chain, which moves along one place so the loop starts where it began.
//
// Everything that moves is a sprite, so it slides between the glyph cells, and every straight
// edge sits on a cell boundary, so it is drawn crisp.

import { clamp01, easeOut, span, lin, mix, CW, CH, PADY } from "/starfish/glyph/engine.js?cb=88650780";

const T = 8.1;
const rowY = (r) => PADY + r * CH;                  // the top of row r of the glyph grid
const CX = 480, S = 72, SH = 15 * CH, PITCH = 96;   // a block is 24 x 15 cells
const BAR = 3 * CH, BAR_TOP = [rowY(36), rowY(65)], GROUND = rowY(98);
const LEFT = CX - S / 2;
const REST = [BAR_TOP[0] - SH, BAR_TOP[1] - SH, GROUND - SH];   // the block's top at each stop
const ML = 30, MT = CH, BW = ML + S + 6, BH = MT + SH;          // a block's sprite: link, dark margin, block
const AT = {
  fall: [[0.3, 1.0], [2.5, 3.08], [4.55, 5.12]],
  scan: [[1.25, 2.15], [3.32, 4.2]],
  open: [[2.2, 2.75], [4.25, 4.8]],
  shut: [5.4, 6.1], slide: [5.9, 7.6],
};
export const LOCKS = { T, LEFT, S, SH, GROUND, PITCH, AT, BAR_Y: BAR_TOP.map((y) => y + BAR / 2) };

export function locks(G, accent) {
  const [AR, AG, AB] = accent.split(",").map(Number);
  /** Grey of brightness v, warmed by w (0..1) towards the accent. */
  const tone = (v, w = 0) => { const g = 255 * v; return `rgb(${Math.round(mix(g, AR * v, w))},${Math.round(mix(g, AG * v, w))},${Math.round(mix(g, AB * v, w))})`; };

  /** A block with its top left corner at (left, top). cells: how many of its three columns are lit, from the left;
      frame: 0..1 of its edge lit, from the right; warm: how much of the accent the lit parts have;
      link: 0..1 of the link to the block on its left. */
  function block(F, left, top, { level, cells = 0, frame = 0, warm = 1, link = 0, seed = 0, alpha = 1 }) {
    const sp = F.sprite(BW, BH), c = sp.ctx, hot = Math.min(1, level + 0.1);
    c.fillStyle = "rgb(0,0,0)";
    c.fillRect(ML - 6, 0, S + 12, BH);
    if (link > 0) { c.fillStyle = tone(0.38); c.fillRect(ML - 24 * link, MT + 7 * CH, 24 * link, CH); }
    c.fillStyle = tone(level);
    c.fillRect(ML, MT, S, SH);
    if (frame > 0 && warm > 0) { c.fillStyle = tone(mix(level, hot, warm), warm); c.fillRect(ML + S * (1 - frame), MT, S * frame, SH); }
    c.fillStyle = "rgb(0,0,0)";
    c.fillRect(ML + 6, MT + CH, S - 12, SH - 2 * CH);
    for (let i = 0; i < 3; i++) {
      const w = clamp01(cells - i) * warm;
      c.fillStyle = tone(mix(level * 0.5, hot, w), w);
      for (let j = 0; j < 3; j++) c.fillRect(ML + 12 + i * 18, MT + (2 + 4 * j) * CH, 12, 3 * CH);
    }
    F.place(sp, left - ML, top - MT, { seed, alpha });
  }

  /** Gate g: its sign, two posts and the two halves of its bar. open 0..1; warm: how lit; shown: 0 off to the sides .. 1 in place. */
  function gate(F, g, open, warm, shown) {
    const top = BAR_TOP[g], gap = 126 * open, off = (1 - shown) * 540;
    const style = tone(mix(0.62, 1, warm), warm);
    const post = F.sprite(24, 9 * CH);
    post.ctx.fillStyle = style;
    post.ctx.fillRect(0, 0, 24, 9 * CH);
    F.place(post, 198 - off, top - 3 * CH, { seed: 60 + g });
    F.place(post, 738 + off, top - 3 * CH, { seed: 70 + g });
    // what kind of check this gate makes: a hash, and a curve
    const sign = F.sprite(48, 9 * CH), c = sign.ctx;
    c.fillStyle = c.strokeStyle = style;
    if (g === 0) {
      c.fillRect(12, 0, 6, 9 * CH); c.fillRect(30, 0, 6, 9 * CH);
      c.fillRect(0, 2 * CH, 48, CH); c.fillRect(0, 6 * CH, 48, CH);
    } else {
      c.lineWidth = 6.5; c.lineCap = "butt";
      c.translate(27, 4.5 * CH); c.scale(0.8, 0.8);
      c.beginPath(); c.moveTo(24, -25); c.bezierCurveTo(-20, -17, -34, -5, -16, 0); c.bezierCurveTo(-34, 5, -20, 17, 24, 25); c.stroke();
    }
    F.place(sign, 123 - off, top - 3 * CH, { seed: 80 + g });
    // the two halves of the bar slide into the posts
    const bar = F.sprite(258, BAR);
    bar.ctx.fillStyle = style;
    bar.ctx.fillRect(0, 0, 258, BAR);
    F.place(bar, 222 - gap / 2 - off, top, { clip: [222 - off, -1e9, 481 - off, 1e9], seed: 40 + g });
    F.place(bar, 480 + gap / 2 + off, top, { clip: [479 + off, -1e9, 738 + off, 1e9], seed: 50 + g });
  }

  return {
    name: "Two locks", T, line: "Two independent proofs.",
    /**
     * o, all optional, for the film:
     *   enter 0..1   the gates come in from the sides, the ground is drawn, the chain comes in from the left
     *   leave 0..1   the gates go back out and the chain runs off to the left
     *   ground       false: no ground line
     *   blockFrom    the height the block starts from (its top);  blockIn: 0..1, how much of it is there yet
     */
    draw(F, t, o = {}) {
      const enter = o.enter ?? 1, leave = o.leave ?? 0, shown = enter * (1 - leave);
      const ctx = F.back;
      // the shaft and the ground
      ctx.fillStyle = F.grey(0.2 * shown);
      for (let r = 2; r < 96; r += 4) { ctx.fillRect(CX - 66, rowY(r), CW, 2 * CH); ctx.fillRect(CX + 63, rowY(r), CW, 2 * CH); }
      if (o.ground !== false) { ctx.fillStyle = F.grey(0.36); ctx.fillRect(0, GROUND, 960 * enter, CH); }

      // the chain
      const slid = span(t, ...AT.slide), landed = t >= AT.fall[2][1];
      const away = -(1 - enter) * 580 - leave * 1000;
      for (let k = 1; k <= 7; k++) block(F, LEFT - PITCH * (k + slid) + away, REST[2], { level: mix(0.6, 0.3, clamp01((k + slid - 1) / 5)), link: 1, seed: k });

      // the block
      const stops = [o.blockFrom ?? -110, ...REST];
      let top = stops[0];
      for (let g = 0; g < 3; g++) {
        const [a, b] = AT.fall[g];
        if (t >= a) { const v = lin(t, a, b); top = mix(stops[g], stops[g + 1], v * v); const since = t - b; if (since > 0 && since < 0.26) top -= Math.sin((since / 0.26) * Math.PI) * 8 * (1 - since / 0.26); }
      }
      // the check: a bright line crosses the block, one way and then back, lighting it as it goes
      const e1 = span(t, ...AT.scan[0]), e2 = span(t, ...AT.scan[1]);
      const cool = landed ? 1 - span(t, 5.6, 7.6) : 1;
      const left = LEFT - PITCH * slid + (landed ? away : 0);
      block(F, left, top, {
        level: mix(0.6, 0.95, cool), cells: 3 * clamp01((e1 * (S + 12) - 6) / S), frame: clamp01((e2 * (S + 12) - 6) / S), warm: cool,
        link: landed ? easeOut(lin(t, 5.12, 5.5)) : 0, alpha: o.blockIn ?? 1,
      });
      for (const [e, x] of [[e1, left - 6 + e1 * (S + 12)], [e2, left + S + 6 - e2 * (S + 12)]]) {
        if (e <= 0 || e >= 1) continue;
        const line = F.sprite(CW, SH + 4 * CH);
        line.ctx.fillStyle = F.tint(accent, 1);
        line.ctx.fillRect(0, 0, CW, SH + 4 * CH);
        F.place(line, x - CW / 2, top - 2 * CH, { seed: 9 });
      }

      // the gates: each lights when its check is done, opens, and goes dark as it shuts
      for (const g of [0, 1]) {
        const done = AT.scan[g][1];
        gate(F, g, span(t, ...AT.open[g]) - span(t, ...AT.shut), span(t, done - 0.08, done + 0.22) * (1 - span(t, AT.shut[1] - 0.4, AT.shut[1])), shown);
      }

      if (landed) {
        const age = t - AT.fall[2][1], kick = Math.exp(-age * 9);
        F.jolt = [0, Math.sin(age * 60) * 5 * kick];
        F.hits.push([CX, GROUND, AT.fall[2][1], 420, 1.1]);
      }
      for (const g of [0, 1]) if (t >= AT.fall[g][1]) F.hits.push([CX, BAR_TOP[g], AT.fall[g][1], 300, 0.5]);
    },
  };
}
