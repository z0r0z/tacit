// player.js: plays the page's glyph pictures, as the page is scrolled.
//
// It runs in a worker wherever the browser lets a canvas be drawn off the page, so no picture can
// hold up scrolling or the tracker, and on the page itself where it cannot. glyphs.js owns the
// canvases and says how far through its part of the page each picture is (handle, below); the
// drawing is all here.
//
// A picture either plays by itself, looping (auto: the starfish at the top), or its clock is the
// page's scroll: glyphs.js sends how far through its part the reader is, 0 to 1, and the picture runs
// to that moment of its clip, eased, so a mouse wheel's jumps play as one smooth movement. Scrolled
// back, it runs back. When the page stops, it stops, and nothing is drawn until it moves again.
//
// Every clip is drawn exactly as in the film, on the fine glyph cell it was made for, on every
// machine: the glyphs are never widened to save work. A clip that takes too long for 60 frames a
// second here is drawn 30 times a second instead.
import { createStage } from "/starfish/glyph/engine.js?cb=a031f1ae";
import { feed, FEED_CROP } from "/starfish/glyph/feed.js?cb=00c2ee42";
import { story } from "/starfish/glyph/story.js?cb=370e55b4";

const ACCENT = "155,208,176";                 // the tracker's sage
const CARD = [120, 0, 720, 540];              // the middle of the stage, 4 : 3: a clip on a narrow screen
const FULL = [0, 0, 960, 540];                // the whole stage, as in the film: a clip on a wide one
// each clip: its maker, the window of the stage it shows, the stretch of it the scroll runs through
// (seconds; none: all of it), and the frame it shows where nothing may move (follow: none, it goes
// where the reader is even then, without moving to get there)
const CLIPS = {
  feed: { make: feed, crop: FEED_CROP, still: 3.05 },
  story: { make: story, crop: FULL, follow: true },
};
const EASE = 9;                               // how quickly a picture catches up with the scroll, per second
const now = () => performance.now();
const later = typeof requestAnimationFrame === "function" ? (fn) => requestAnimationFrame(fn) : (fn) => setTimeout(() => fn(now()), 16);

let still = false, hidden = false;
const pics = new Map();
// what this machine has shown of each clip: the cost of a frame, whether it has been timed
const known = {};
const options = {};                            // what a clip is made with (the number on the block clip)
let pending = false, lastMs = 0, warm = false, notify = () => {};

/** Where to say that a canvas is showing its new clip. */
export function listen(fn) { notify = fn; }

/** What glyphs.js says: a new picture, its size, whether it is near the screen, its clip, how far through it the reader is, a hidden tab. */
export function handle(msg) {
  const p = msg.id === undefined ? null : pics.get(msg.id);
  if (msg.type === "set") still = !!msg.still;
  else if (msg.type === "add" && CLIPS[msg.clip] && !p) {
    const pic = { id: msg.id, canvas: msg.canvas, name: "", clip: null, width: msg.width, ratio: msg.ratio, wide: !!msg.wide, light: !!msg.light, auto: !!msg.auto, stage: null, scene: null, T: 1, phase: 0, to: msg.at || 0, snap: true, near: false, stale: true, changed: false, frames: 0, pace: 0, drawn: 0 };
    pics.set(msg.id, pic);
    wear(pic, msg.clip);
  }
  else if (msg.type === "opts") { options[msg.clip] = msg.opts || {}; for (const q of pics.values()) if (q.name === msg.clip) q.stale = true; }
  else if (msg.type === "hidden") { hidden = !!msg.hidden; lastMs = 0; }
  else if (!p) return;
  else if (msg.type === "size") { if (msg.width !== p.width || msg.ratio !== p.ratio || !!msg.wide !== p.wide) { p.width = msg.width; p.ratio = msg.ratio; p.wide = !!msg.wide; p.stale = true; } }
  else if (msg.type === "light") { if (!!msg.light !== p.light) { p.light = !!msg.light; p.stale = true; } }
  else if (msg.type === "near") { if (msg.near && !p.near) p.snap = true; p.near = !!msg.near; }   // back from off the screen: straight to where the reader is, not played back to it
  else if (msg.type === "at") p.to = Math.min(1, Math.max(0, +msg.at || 0));
  else if (msg.type === "clip" && CLIPS[msg.clip]) { if (msg.clip !== p.name) wear(p, msg.clip); p.to = Math.min(1, Math.max(0, +msg.at || 0)); p.snap = true; p.changed = true; }
  wake();
}
function wear(p, name) {
  p.name = name; p.clip = CLIPS[name];
  known[name] ||= { cost: 0, timed: false };
  p.stale = true; p.snap = true;
}

/** The moment of its clip a picture is headed for: where the reader is, or its still frame. */
function goal(p) {
  if (still && !p.clip.follow) return p.clip.still;
  const [a, b] = p.clip.run || [0, p.T - 0.001];
  return a + (b - a) * p.to;
}
function build(p) {
  const crop = p.wide && p.clip.crop === CARD ? FULL : p.clip.crop;
  p.stage = createStage(p.canvas, { crop, clear: true, grid: p.clip.grid || 1, light: p.light });
  p.scene = p.clip.make({ inkId: (rgb) => p.stage.inkId(rgb) }, ACCENT, options[p.name] || {});
  p.T = p.scene.T;
  // the hero on a phone is drawn finer than the screen and scaled down to it: at twice its small size the gap between two rows of glyphs is under a pixel, and shows as
  // bright lines across the starfish wherever it falls on one
  if (p.auto && p.width < 200) p.stage.fit(p.width, 420 / p.width, 4);
  else p.stage.fit(p.width, p.ratio);
  p.stale = false; p.frames = 0; p.drawn = 0;
  if (p.snap) { p.phase = p.auto && !still ? 0 : goal(p); p.snap = false; }
}
// A clip that plays by itself loops, and is the same picture at the same moment each time round: its clock
// is read in thirtieths of a second (at most 17 ms off), so each of those moments is traced once and kept
// by the stage (engine.js, memo) and every later time round only lays its glyphs. A moment already on the
// canvas is not drawn again, however often the screen refreshes. Thirty, not sixty: glyphs change a cell at
// a time, so the finer clock showed nothing more, and it cost twice the tracing the first time round and
// twice the drawing for as long as the picture is on the screen.
const TICK = 30;
function paint(p, fresh = false) {
  const from = now();
  if (p.auto && !still && !fresh) {
    const n = Math.max(1, Math.floor(p.T * TICK)), k = ((Math.round(p.phase * TICK) % n) + n) % n;
    p.stage.render(p.scene, k / TICK, { memo: k });
    p.shownTick = k;
  } else {
    p.stage.render(p.scene, Math.min(p.T - 0.001, Math.max(0, p.phase)), {});
    p.shownTick = -1;
  }
  p.shown = p.phase;
  return now() - from;
}
/** Whether a looping clip's clock has reached a moment the canvas is not already showing. */
const moved = (p) => { const n = Math.max(1, Math.floor(p.T * TICK)); return ((Math.round(p.phase * TICK) % n) + n) % n !== p.shownTick; };
/** The beat a clip keeps while it moves: every frame if it is quick, at most 60 a second if not, and 30 if a frame of it takes nearly all of a sixtieth of a second. */
function beat(p) { const cost = known[p.name].cost; p.pace = cost > 16 ? 31.5 : cost > 7 ? 15 : 0; }
/** How long a frame of a clip takes here. Done once for each clip, the first time it moves. */
function time(p) {
  const k = known[p.name];
  k.timed = true;
  // timed as traced afresh, not as kept (a kept moment would time as nearly free)
  if (!warm) { paint(p, true); paint(p, true); warm = true; }   // the first frames of all only teach the machine the engine
  paint(p, true); paint(p, true); paint(p, true);               // and a clip's own first frames, its own code
  k.cost = Math.min(paint(p, true), paint(p, true), paint(p, true), paint(p, true));
  beat(p);
}
/** Draws a picture as it stands. A moving one keeps its beat, and the cost of a frame is watched as it moves. */
function show(p, ms, moving) {
  if (p.stale || !p.scene) { build(p); p.shownTick = -1; }
  if (moving && ms - p.drawn < p.pace) return;
  if (moving && p.auto && !still && !moved(p)) return;
  const took = paint(p);
  p.drawn = ms;
  if (p.changed) { p.changed = false; notify({ type: "shown", id: p.id, clip: p.name }); }
  if (still || !moving) return;
  const k = known[p.name];
  if (++p.frames > 3) k.cost += (took - k.cost) * 0.1;
  beat(p);
}

function frame(ms) {
  pending = false;
  const dt = Math.min(0.1, lastMs ? (ms - lastMs) / 1000 : 0.016);
  lastMs = ms;
  let more = false;
  for (const p of pics.values()) {
    if (!p.near || p.width <= 0 || hidden) continue;
    if (p.stale || !p.scene) { show(p, ms, false); more = true; continue; }
    if (p.snap) { p.snap = false; if (!p.auto) { p.phase = goal(p); show(p, ms, false); } }
    if (p.auto && !still) {
      // it plays by itself, round and round, on its clock's beat: its frames are not timed before it starts (nine
      // tracings of one moment, with the picture held still), and what a frame costs is learned as it plays
      known[p.name].timed = true;
      p.phase = (p.phase + dt) % p.T;
      show(p, ms, true);
      more = true;
      continue;
    }
    if (!still && !known[p.name].timed && Math.abs(goal(p) - p.phase) > 0.002) time(p);
    const to = goal(p), gap = to - p.phase;
    if (still) { p.phase = to; if (p.shown !== to) show(p, ms, false); continue; }   // where nothing may move: straight there
    if (Math.abs(gap) < 0.002) {
      // it has caught up: one last frame exactly there, then nothing until the reader moves
      p.phase = to;
      if (p.shown !== to || p.changed) show(p, ms, false);
      continue;
    }
    p.phase += gap * (1 - Math.exp(-dt * EASE));
    if (Math.abs(to - p.phase) < 0.002) p.phase = to;
    show(p, ms, true);
    more = true;
  }
  if (more) wake(); else lastMs = 0;
}
function wake() { if (!pending) { pending = true; later(frame); } }

/** For a check from outside: each picture's clip, the cost of a frame of it, its beat, and where it is. */
export const report = () => [...pics.values()].map((p) => ({ id: p.id, clip: p.name, ms: +known[p.name].cost.toFixed(2), pace: p.pace, phase: +p.phase.toFixed(3), to: +p.to.toFixed(3) }));
