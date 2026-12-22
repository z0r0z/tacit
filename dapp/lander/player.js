// player.js: plays the front page's story as it is scrolled. The page (lander.js) owns the canvas and says where the reader is
// on the story's clock; the picture runs to that moment, eased. While the page is still it drifts, slowly and at a third of the
// frames, and only where a frame is cheap. It runs in a worker where the browser lets a canvas be drawn off the page, and on the page where it cannot.
import { createStage } from "/starfish/glyph/engine.js?cb=e3684813";
import { lander, STILLS, STEP, T, LEAD, TAIL, clockAt } from "/lander/scene.js?cb=2a0196df";

const ACCENT = "155,208,176", MOST = 2000;           // MOST: the most device pixels across that are drawn
const EASE = 11;                                     // how quickly the picture catches up with the scroll, per second: in two steps, so it starts and stops softly too
const later = typeof requestAnimationFrame === "function" ? (fn) => requestAnimationFrame(fn) : (fn) => setTimeout(() => fn(performance.now()), 16);

let canvas = null, width = 0, height = 0, ratio = 1, narrow = false, still = false, near = false, drift = false;
let away = 0, open = false;                          // the first screen's coins: 0 there, 1 turned away for the card
let stage = null, scene = null, phase = -LEAD, to = -LEAD, mid = -LEAD, shown = NaN, last = 0, cost = 0, drawn = 0, pending = false, snap = true;

export function handle(msg) {
  if (msg.type === "add") { canvas = msg.canvas; still = !!msg.still; drift = !!msg.drift && !still; }
  if (msg.type === "add" || msg.type === "size") {
    if (msg.width !== width || msg.height !== height || msg.ratio !== ratio || !!msg.narrow !== narrow) { ({ width, height, ratio } = msg); narrow = !!msg.narrow; stage = null; }
  }
  if ("near" in msg) { if (msg.near && !near) snap = true; near = !!msg.near; }
  if ("open" in msg) { open = !!msg.open; if (msg.type === "add" || still) away = open ? 1 : 0; shown = NaN; }
  if ("at" in msg) { const v = +msg.at || 0; to = v < 0 ? LEAD * Math.max(-1, v) : v > 1 ? T + TAIL * Math.min(1, v - 1) : clockAt(v); }
  wake();
}
const goal = () => (still ? STILLS[Math.min(STILLS.length - 1, Math.max(0, Math.floor(to / STEP)))] : to);
function build() {
  // the part of the stage's 960 x 540 that has the canvas's shape, so it fills the screen whatever that is
  const a = width / height, w = Math.min(960, 540 * a), h = Math.min(540, 960 / a);
  stage = createStage(canvas, { crop: [(960 - w) / 2, (540 - h) / 2, w, h], clear: true });
  scene = lander({ inkId: (rgb) => stage.inkId(rgb) }, ACCENT, { narrow, wide: w });
  stage.fit(width, Math.min(ratio, MOST / width));
  shown = NaN;
}
function draw(ms) {
  const from = performance.now();
  stage.render(scene, phase, {});
  shown = phase; drawn = ms;
  cost += (performance.now() - from - cost) * 0.15;
}
function frame(ms) {
  pending = false;
  if (!canvas || !near || !(width > 0 && height > 0)) { last = 0; return; }
  if (!stage) build();
  const end = goal(), dt = Math.min(0.1, last ? (ms - last) / 1000 : 0.016), was = phase;
  last = ms;
  if (snap || still || (Math.abs(end - phase) < 0.001 && Math.abs(end - mid) < 0.001)) { phase = mid = end; snap = false; }
  else { const k = 1 - Math.exp(-dt * EASE); mid += (end - mid) * k; phase += (mid - phase) * k; }
  const turning = away !== (open ? 1 : 0);
  if (turning) away = open ? Math.min(1, away + dt / 0.42) : Math.max(0, away - dt / 0.55);
  scene.live.away = away;
  const moving = phase !== end || turning, drifts = drift && cost < 12;
  scene.live.v += ((phase - was) / dt - scene.live.v) * 0.25;
  if (drifts) scene.live.s += dt;
  // a machine that needs nearly all of a frame's time draws every other one, evenly
  if (moving ? cost <= 14 || ms - drawn > 30 : shown !== phase || (drifts && ms - drawn > 46)) draw(ms);
  if (moving || drifts) wake(); else last = 0;
}
function wake() { if (!pending) { pending = true; later(frame); } }

/** For a check from outside: the moment shown, the one it is headed for, the cost of a frame (ms). */
export const report = () => ({ phase, to: goal(), cost });
