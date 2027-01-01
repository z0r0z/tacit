// player.js: plays the front page's story as it is scrolled. The page (lander.js) owns the canvas and says where the reader is
// on the story's clock; the picture runs to that moment, eased. While the page is still it drifts, slowly and as smoothly as it
// moves, at half the frames once it has been left alone for a while, and only where a frame is cheap. It runs in a worker where the browser lets a canvas be drawn off the page, and on the page where it cannot.
import { createStage } from "/starfish/glyph/engine.js?cb=a031f1ae";
import { lander } from "/lander/scene.js?cb=c5948894";
import { STILLS, STEP, T, LEAD, TAIL, clockAt } from "/lander/clock.js?cb=223362fc";

const ACCENT = "155,208,176", MOST = 2400;           // MOST: the most device pixels across that are drawn
const FINE = [0.8, 0.9, 1], PHONE = 2 / 3, SLOW = [24, 36], CELL = 4;              // the glyph cell, finest first, against the one Starfish's clips use (a phone's picture is small, and starts finer); and the fewest device pixels across one may have, or its glyph is a smudge
const EASE = 17;                                     // how quickly the picture catches up with the scroll, per second: in two steps, so it starts and stops softly too
const IDLE = 4;                                      // seconds of stillness after which the drift is drawn at half the frames
const later = typeof requestAnimationFrame === "function" ? (fn) => requestAnimationFrame(fn) : (fn) => setTimeout(() => fn(performance.now()), 16);

let canvas = null, width = 0, height = 0, ratio = 1, narrow = false, top = 0, right = 0, head = 0, still = false, near = false, drift = false, light = false;
let beat = 0, rested = 0;                            // the least time between two frames (ms), and how long the page has been still (s)
let away = 0, open = false;                          // the first screen's coins: 0 there, 1 turned away for the card
let arrive = 1;                                      // and on a page just opened at its first screen: 0 not yet there, 1 there. They come in over IN seconds, from the first frame drawn
const IN = 1.05;
let level = 0, slow = 0, quick = 0, raised = 0;      // a machine that cannot keep up is given the next coarser cell; one that was only busy (a page still loading) gets the finer one back, five times at most. It draws fewer frames before it draws coarser ones
let stage = null, scene = null, phase = -LEAD, to = -LEAD, mid = -LEAD, shown = NaN, last = 0, cost = 0, drawn = 0, pending = false, snap = true;

export function handle(msg) {
  if (msg.type === "add") { canvas = msg.canvas; still = !!msg.still; drift = !!msg.drift && !still; }
  if (msg.type === "add" || msg.type === "size") {
    if (msg.width !== width || msg.height !== height || msg.ratio !== ratio || !!msg.narrow !== narrow || msg.top !== top || msg.right !== right || msg.head !== head) { ({ width, height, ratio, top, right, head } = msg); narrow = !!msg.narrow; stage = null; }
  }
  if ("light" in msg && !!msg.light !== light) { light = !!msg.light; stage = null; }      // the page's own light or dark: the inks are laid for it
  if ("near" in msg) { if (msg.near && !near) snap = true; near = !!msg.near; }
  if ("open" in msg) { open = !!msg.open; if (msg.type === "add" || still) away = open ? 1 : 0; shown = NaN; }
  if ("at" in msg) { const v = +msg.at || 0; to = v < 0 ? LEAD * Math.max(-1, v) : v > 1 ? T + TAIL * Math.min(1, v - 1) : clockAt(v); }
  if (msg.type === "add") arrive = still || open || to > -LEAD / 2 ? 1 : 0;      // nothing comes in where nothing may move, behind the card, or further down the story
  wake();
}
/** Where nothing may move, the first screen is a frame of its own, and then each part is one. */
const goal = () => (still ? to < -LEAD * 0.3 ? -LEAD : STILLS[Math.min(STILLS.length - 1, Math.max(0, Math.floor(to / STEP)))] : to);
function build() {
  // the part of the stage's 960 x 540 that has the canvas's shape, so it fills the screen whatever that is
  const a = width / height, w = Math.min(960, 540 * a), h = Math.min(540, 960 / a);
  const dots = Math.min(2, ratio, MOST / width), was = scene?.live;
  stage = createStage(canvas, { crop: [(960 - w) / 2, (540 - h) / 2, w, h], clear: true, weave: true, light, grid: Math.min(1, Math.max(level || width > 900 ? FINE[level] : PHONE, (CELL * w) / (3 * width * dots))) });
  scene = lander({ inkId: (rgb) => stage.inkId(rgb) }, ACCENT, { narrow, wide: w, high: h, top: (540 - h) / 2 + (top * h) / height, right: (960 - w) / 2 + (right * w) / width, bar: (84 * h) / height, head: (540 - h) / 2 + (head * h) / height });
  if (was) Object.assign(scene.live, was);
  stage.fit(width, dots);
  shown = NaN;
}
function draw(ms) {
  const from = performance.now();
  stage.render(scene, phase, {});
  shown = phase; drawn = ms;
  cost += (performance.now() - from - cost) * 0.15;
  // as Starfish's own player: every frame if it is quick, at most 60 a second if not, and an even 30 if it takes nearly all of a sixtieth (and back only once it is well clear of that)
  beat = cost > (beat > 20 ? 12 : 15) ? 30 : cost > 7 ? 12 : 0;
  slow = cost > SLOW[level] ? slow + 1 : 0; quick = cost < 12 ? quick + 1 : 0;
  if (slow > 45 && level < FINE.length - 1) { level++; stage = null; cost = slow = quick = 0; }
  else if (quick > 60 && level && raised < 5) { level--; raised++; stage = null; cost = slow = quick = 0; }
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
  const coming = arrive < 1;
  if (coming) arrive = Math.min(1, arrive + dt / IN);
  scene.live.in = arrive;
  // behind the open card there is nothing of it to see but the dark going by: that holds still
  const moving = phase !== end || turning || coming, drifts = drift && cost < 24 && !(open && away === 1 && phase < -0.25);
  scene.live.v += ((phase - was) / dt - scene.live.v) * 0.25;
  if (drifts) scene.live.s += dt;
  rested = moving ? 0 : rested + dt;
  if (moving ? ms - drawn > beat : shown !== phase || (drifts && ms - drawn > (rested > IDLE || cost > 9 ? 30 : Math.max(12, beat)))) draw(ms);
  if (moving || drifts) wake(); else last = 0;
}
function wake() { if (!pending) { pending = true; later(frame); } }

/** For a check from outside: the moment shown, the one it is headed for, the cost of a frame (ms). */
export const report = () => ({ phase, to: goal(), cost, level });
