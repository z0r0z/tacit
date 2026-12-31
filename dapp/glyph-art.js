// glyph-art.js: the small glyph pictures beside a page's words: the starfish in the menu's card, and the front page's coins. A worker draws them (glyph-art-worker.js), so
// the page never waits for one and none waits for the page; a browser that has no canvases for workers runs this same file on the page (glyph-art-start.js).
// What a picture needs of the page comes as messages:
//   { id, add: { kind, canvas, width, ratio, ... } }    { id, set: { ... } }    { id, drop: true }    { page: { hidden, still } }
// and { shown: id } goes back with its first frame. Only what is `on` (seen) is drawn, each no more often than it moves, and between frames nothing runs.
import { createStage, mul, rotX, rotY } from '/starfish/glyph/engine.js?cb=a031f1ae';
import { createStarfish, starView } from '/starfish/glyph/starfish.js?cb=bdfbe27c';
import { coinSolid } from '/lander/coin-solid.js?cb=0e2f3ed0';

const TAU = Math.PI * 2;

/* The starfish of the Starfish page, 196 x 176. It swims about its tile, never the same way twice, and comes to the pointer (`aim`, in the stage's units).
   Wandering it covers less than a pixel in a frame of the screen, so it is drawn on every other one; following, on every one. */
function star({ canvas }) {
  const stage = createStage(canvas, { crop: [257, 70, 446, 400], clear: true, grid: 1.5 }), fish = createStarfish(stage, '155,208,176');
  const at = { x: 480, y: 220, vx: 0, vy: 0, turn: Math.random() * 6 };
  let clock = Math.random() * 500, then = -1e9, low = false;
  const scene = {
    T: 1e9,
    draw(frame, t) {
      frame.fieldLevel = 0;
      const speed = Math.min(1, Math.hypot(at.vx, at.vy) / 90);
      fish.set({ tone: [.85, .85, .85, .85, .85], wave: t / 3.2, swell: 1 + .04 * Math.sin(t * 1.3), curl: 1.5 + speed });
      const view = starView(at.x, at.y, low ? .33 : .52, { spin: at.turn, tip: -.4 - .2 * Math.sin(t * .5), sway: Math.max(-.5, Math.min(.5, at.vx / 160)) });
      frame.solid({ ...fish.body(view), gain: 1.25 });
    },
  };
  return {
    stage,
    every: (s) => (s.aim ? 0 : 32),
    draw(now, s, still) {
      const dt = Math.min(.1, (now - then) / 1000); then = now; clock += dt; low = !!s.low;
      // where it is headed: a slow wander of three waves that never line up, or the pointer
      const wide = low ? [556, 84, 136, 22] : [480, 125, 200, 52], aim = s.aim, pull = aim ? 9 : 3;
      const wander = (a, b, d) => (Math.sin(clock * a) + Math.sin(clock * b + 1.7) * .8 + Math.sin(clock * d + 4.1) * .5) / 1.7;
      const tx = aim ? aim[0] : wide[0] + wander(.41, .67, 1.09) * wide[1], ty = aim ? Math.min(aim[1], low ? 190 : 300) : wide[2] + wander(.53, .37, .97) * wide[3];
      at.vx += ((tx - at.x) * pull - at.vx * 4) * dt; at.vy += ((ty - at.y) * pull - at.vy * 4) * dt;
      at.x += at.vx * dt; at.y += at.vy * dt; at.turn += (.12 + at.vx * .006) * dt;
      stage.render(scene, still ? 2 : clock);
    },
  };
}

/* An asset's coin, solid, with its mark on both faces. It turns round once when told to (`spin`: in how many milliseconds) and sways between turns. */
const TURN = 1500;
const ease = (v) => (v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2);
function coin({ canvas, grid = 1.5, place = 0 }) {
  let stage = null, light = null, mark = null, body = null, from = 0, now = 0;
  // on a light page it is laid in light-page inks: a stage of its own, and the coin struck on it again
  const lay = (on) => { light = on; stage = createStage(canvas, { crop: [372, 162, 216, 216], clear: true, grid, light: on && 'deep' }); if (mark) body = coinSolid(stage, mark); };
  const turning = () => from > 0 && now - from < TURN;
  const scene = { T: 1, draw(frame) {
    frame.fieldLevel = 0;
    const t = now / 1000, v = from ? Math.min(1, Math.max(0, (now - from) / TURN)) : 1;
    frame.solid({ ...body, view: { m: mul(rotX(-0.12 + 0.04 * Math.sin(t * 0.7 + place)), rotY(TAU * (ease(v) - 1) + 0.3 * Math.sin(t * 0.55 + place * 0.9))), cx: 480, cy: 270, scale: 1 }, fade: 1 });
  } };
  return {
    get stage() { return stage; },
    every: () => (turning() ? 0 : 60),
    set(s) {
      if (s.mark) mark = s.mark;
      if (!stage || ('light' in s && !!s.light !== light)) lay(!!s.light); else if (s.mark) body = coinSolid(stage, mark);
      if (s.spin !== undefined) { now = performance.now(); if (!turning()) from = now + s.spin; }
    },
    draw(ms, s, still) { now = still ? 0 : ms; stage.render(scene, 0); },
  };
}

const KINDS = { star, coin }, pieces = new Map(), page = { hidden: false, still: false };
let tell = () => {}, raf = 0, timer = 0;
const onFrame = typeof requestAnimationFrame === 'function' ? (f) => requestAnimationFrame(f) : (f) => setTimeout(f, 16);

function frame() {
  raf = 0;
  if (page.hidden) return;
  const now = performance.now();
  let next = Infinity;
  for (const [id, p] of pieces) {
    if (!p.state.on || !p.state.width) continue;
    if (p.due <= now + 3) {
      p.draw(now, p.state, page.still);
      p.due = page.still ? Infinity : now + p.every(p.state);
      if (!p.shown) { p.shown = true; tell({ shown: id }); }
    }
    next = Math.min(next, p.due);
  }
  if (next < Infinity) wake(next);
}
/** The next frame, by the time something is due: on the screen's own beat, and asleep until just before it when that is more than a frame away. */
function wake(due = 0) {
  if (raf) return;
  clearTimeout(timer); timer = 0;
  const wait = due - performance.now();
  if (wait > 20) timer = setTimeout(() => { timer = 0; raf = onFrame(frame); }, wait - 12); else raf = onFrame(frame);
}

export function handle({ id, add, set, drop, page: now }) {
  if (now) { Object.assign(page, now); for (const p of pieces.values()) p.due = 0; }
  if (add) pieces.set(id, Object.assign(KINDS[add.kind](add), { state: {}, due: 0, shown: false }));      // (the picture itself, not a copy: a coin's stage is another one when the page's light changes)
  const p = pieces.get(id), news = add || set;
  if (drop) pieces.delete(id);
  else if (p && news) {
    Object.assign(p.state, news);
    p.set?.(news);
    if (p.state.width && ('width' in news || 'light' in news)) p.stage.fit(p.state.width, p.state.ratio);
    if (!page.still || 'width' in news || 'mark' in news || 'light' in news || 'low' in news || (news.on && !p.shown)) p.due = 0;      // with motion reduced a picture is drawn again only when it is another picture
  }
  wake();
}
export const listen = (f) => { tell = f; };
