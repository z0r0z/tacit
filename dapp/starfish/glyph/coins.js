// coins.js: flat coins with a flat mark each. Grey body, the mark alone in its own colour.

const MARKS = {
  eth: { rgb: "140,160,245", paint(c) { c.translate(-256, -259); poly(c, [[256, 98], [352, 258], [256, 316], [160, 258]]); poly(c, [[160, 288], [256, 346], [352, 288], [256, 420]]); } },
  tac: { rgb: "224,180,92", paint(c) {
    c.translate(-262, -248); c.lineWidth = 46; c.lineCap = "round"; c.lineJoin = "round";
    c.beginPath(); c.moveTo(286, 122); c.lineTo(248, 326); c.quadraticCurveTo(240, 374, 286, 374); c.lineTo(318, 372); c.stroke();
    c.beginPath(); c.moveTo(176, 218); c.lineTo(350, 198); c.stroke();
  } },
  dai: { rgb: "250,186,52", paint(c) {
    c.lineWidth = 36; c.lineJoin = "miter"; c.lineCap = "butt";
    c.beginPath(); c.moveTo(-62, -112); c.lineTo(-6, -112); c.bezierCurveTo(134, -112, 134, 112, -6, 112); c.lineTo(-62, 112); c.closePath(); c.stroke();
    c.lineWidth = 22; c.beginPath(); c.moveTo(-128, -24); c.lineTo(112, -24); c.moveTo(-128, 26); c.lineTo(112, 26); c.stroke();
  } },
  wsteth: { rgb: "70,176,255", paint(c) {
    c.save(); c.scale(0.74, 0.74); c.translate(-256, -259); poly(c, [[256, 98], [352, 258], [256, 316], [160, 258]]); poly(c, [[160, 288], [256, 346], [352, 288], [256, 420]]); c.restore();
    c.lineWidth = 24; c.lineCap = "round";
    c.beginPath(); c.arc(0, 0, 150, Math.PI * 0.68, Math.PI * 1.32); c.stroke();
    c.beginPath(); c.arc(0, 0, 150, -Math.PI * 0.32, Math.PI * 0.32); c.stroke();
  } },
};
function poly(c, points) { c.beginPath(); points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.closePath(); c.fill(); }
export const markRgb = (kind) => MARKS[kind].rgb;

/** A coin at (x, y), radius r. alpha fades all of it; lit 0..1 takes it from a dim sealed ring to the full coin. */
export function coin(ctx, F, x, y, r, kind, alpha = 1, lit = 1) {
  if (alpha <= 0.01) return;
  const disc = (rad, style) => { ctx.fillStyle = style; ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill(); };
  ctx.save();
  ctx.globalAlpha = alpha;
  disc(r * 1.12, "rgb(0,0,0)");
  disc(r, F.grey(0.5 + 0.42 * lit));
  disc(r - Math.max(6, r * 0.2), F.grey(0.13 + 0.07 * lit));
  if (lit > 0.02) {
    const m = MARKS[kind];
    ctx.globalAlpha = alpha * lit;
    ctx.translate(x, y);
    ctx.scale(r / 236, r / 236);
    ctx.fillStyle = ctx.strokeStyle = F.tint(m.rgb, 1);
    m.paint(ctx);
  }
  ctx.restore();
}

/** Tacit's own mark, flat: a ring and the t. Centre (x, y), radius r. */
export function logoSprite(F, x, y, r, alpha = 1, seed = 0) {
  if (alpha <= 0.01) return;
  const size = Math.ceil(r) * 2 + 8, sp = F.sprite(size, size), c = sp.ctx, k = r / 13;
  c.save();
  c.translate(size / 2 - 16 * k, size / 2 - 16 * k);
  c.scale(k, k);
  c.lineCap = "round"; c.lineJoin = "round";
  c.strokeStyle = F.grey(1); c.lineWidth = 3.1;
  c.beginPath(); c.arc(16, 16, 11.45, 0, Math.PI * 2); c.stroke();
  c.strokeStyle = F.tint("247,147,26", 1); c.lineWidth = 2.9;
  c.beginPath(); c.moveTo(17.5, 7); c.lineTo(13, 22.5); c.quadraticCurveTo(13, 25, 18, 24); c.stroke();
  c.lineWidth = 2.5;
  c.beginPath(); c.moveTo(10, 11); c.lineTo(21, 11); c.stroke();
  c.restore();
  F.place(sp, x - size / 2, y - size / 2, { alpha, seed });
}

/** The same coin as a sprite, so it can move smoothly: centre (x, y) anywhere on the stage. */
export function coinSprite(F, x, y, r, kind, alpha = 1, lit = 1, seed = 0) {
  if (alpha <= 0.01) return;
  const size = Math.ceil(r * 1.12) * 2 + 6;
  const sp = F.sprite(size, size);
  coin(sp.ctx, F, size / 2, size / 2, r, kind, 1, lit);
  F.place(sp, x - size / 2, y - size / 2, { alpha, seed });
}
