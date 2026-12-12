// Q-Day's rules, with no pictures and no page in them, so the same code runs in the browser (which draws it) and on the server (which replays a
// submitted run to check its score). A run is its seed (the day's date) plus the player's inputs, so a score is only counted when the server's
// replay of those inputs reaches it. Everything here is plain arithmetic (+ - * / sqrt, no pow, sin or random), which every engine rounds the same.

export const LW = 480, LH = 720, STEP = 1 / 120;
export const ZOMBIS = 12; // pictures for the top row and the crossing zombi: the page picks the picture, the rules only pick a number
export const MAX_STEPS = 120 * 60 * 20; // a run is checked up to 20 minutes long
const COLS = 6, ROWS = 5;
const UNIT = Math.min(60, (LW * 0.78) / ((COLS - 1) * 1.35 + 1), (LH * 0.45) / (4 * 1.107 + 1));
const GAP = UNIT * 1.35;
// The band the shields fill, top to bottom: anything wholly above or below it cannot touch a shield, which is most of the time, so the checks skip the cells then.
const CELL = Math.max(5, Math.round(UNIT / 6)), SHIELD_ROWS = 6, SHIELD_TOP = LH - 118, SHIELD_BOTTOM = SHIELD_TOP + SHIELD_ROWS * CELL;

export const dayOf = (date = new Date()) => date.getUTCFullYear() * 10000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();

export function newSim(seed) {
  const S = {
    seed, rs: seed | 0, t: 0, steps: 0, score: 0, wave: 1, lives: 3, streak: 0, maxMult: 1, rapid: 0, spread: 0, clean: true, over: false,
    ship: { x: LW / 2, y: LH - 48, w: 38 }, shots: [], bombs: [], drops: [], boss: null, aliens: [], fleet: null, shields: [],
    cool: 0, hurtUntil: 0, dir: 0, aim: null, fire: false, ev: [], u: UNIT,
  };
  wave(S);
  return S;
}

export const rnd = (S) => {
  S.rs = (S.rs + 0x6D2B79F5) | 0;
  let t = Math.imul(S.rs ^ (S.rs >>> 15), 1 | S.rs);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
export const mult = (S) => Math.min(5, 1 + Math.floor(S.streak / 4));
export const at = (S, a) => ({ x: S.fleet.x + a.k * GAP, y: S.fleet.y + a.r * GAP * 0.82 });

function wave(S) {
  const u = UNIT, cell = CELL, sw = 10, sh = SHIELD_ROWS;
  S.aliens = [];
  for (let r = 0; r < ROWS; r++) for (let k = 0; k < COLS; k++) {
    const top = r === 0;
    S.aliens.push({ r, k, alive: true, top, wave: S.wave, pts: top ? 50 : (ROWS - r) * 10 });
  }
  S.fleet = { x: (LW - (COLS - 1) * GAP - u) / 2, y: 12 + u * 1.5 + Math.min(S.wave - 1, 5) * u * 0.3, dir: 1, t: 0, frame: 0 };
  S.shields = [];
  for (let i = 0; i < 3; i++) {
    const x0 = ((i + 0.5) * LW) / 3 - (sw * cell) / 2, y0 = SHIELD_TOP;
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      if ((y === 0 && (x === 0 || x === sw - 1)) || (y >= sh - 2 && x >= 3 && x <= 6)) continue;
      S.shields.push({ x: x0 + x * cell, y: y0 + y * cell, c: cell, hp: 2 });
    }
  }
  S.shots = []; S.bombs = []; S.boss = null; S.drops = []; S.clean = true;
}

function hitShield(S, x, y, w, h) {
  if (y + h <= SHIELD_TOP || y >= SHIELD_BOTTOM) return false;
  for (const s of S.shields) if (s.hp > 0 && x < s.x + s.c && x + w > s.x && y < s.y + s.c && y + h > s.y) { s.hp--; return true; }
  return false;
}
function award(S, pts, x, y, text) {
  const before = S.score, m = mult(S);
  S.score += pts * m;
  S.maxMult = Math.max(S.maxMult, mult(S));
  if (Math.floor(S.score / 5000) > Math.floor(before / 5000) && S.lives < 5) { S.lives++; S.ev.push({ t: 'banner', x: LW / 2, y: LH / 2 - 50, ttl: 1.2, text: 'Extra ship' }, { t: 'power' }); }
  else if (text) S.ev.push({ t: 'banner', x, y, ttl: 1.1, text: `${text}${m > 1 ? ` ×${m}` : ''}` });
}
function drop(S, x, y, force) {
  if (!force && rnd(S) > 0.07) return;
  const roll = rnd(S);
  S.drops.push({ x, y, kind: roll < 0.42 ? 'rapid' : roll < 0.84 ? 'spread' : 'life' });
}
export const DROP_NAMES = { rapid: 'Rapid fire', spread: 'Triple shot', life: 'Extra ship' };

// One step of 1/120 s. The caller sets S.dir (-1, 0, 1), S.aim (an integer x, or null) and S.fire first; what happened comes back in S.ev.
export function step(S) {
  if (S.over) return S;
  const dt = STEP, u = UNIT, ev = (S.ev = []);
  const now = (S.t += dt);
  S.steps++;
  const ship = S.ship;
  if (S.dir) ship.x += S.dir * 360 * dt;
  else if (S.aim !== null) ship.x += Math.max(-1, Math.min(1, (S.aim - ship.x) / 12)) * 420 * dt;
  ship.x = Math.max(ship.w / 2 + 6, Math.min(LW - ship.w / 2 - 6, ship.x));
  S.rapid = Math.max(0, S.rapid - dt); S.spread = Math.max(0, S.spread - dt); S.cool -= dt;
  if (S.fire && S.cool <= 0 && (S.rapid > 0 ? S.shots.length < 9 : !S.shots.length)) {
    const sy = ship.y - ship.w / 2;
    S.shots.push({ x: ship.x, y: sy, vx: 0 });
    if (S.spread > 0) S.shots.push({ x: ship.x - 6, y: sy, vx: -95, side: 1 }, { x: ship.x + 6, y: sy, vx: 95, side: 1 });
    S.cool = S.rapid > 0 ? 0.13 : 0.2; ev.push({ t: 'shot' });
  }
  for (const s of S.shots) {
    s.y -= 640 * dt; s.x += s.vx * dt;
    if (s.y < 0 || s.x < 0 || s.x > LW || hitShield(S, s.x - 1.5, s.y, 3, 12)) { s.dead = true; if (!s.side) S.streak = 0; }
  }
  // the fleet steps faster as it thins
  const alive = S.aliens.filter((a) => a.alive), f = S.fleet;
  const left = alive.length / S.aliens.length;
  const every = Math.max(0.05, (0.62 * left * Math.sqrt(Math.sqrt(Math.sqrt(left)))) / (1 + (S.wave - 1) * 0.12));
  f.t += dt;
  if (f.t >= every) {
    f.t = 0; f.frame++;
    ev.push({ t: 'march' });
    let lo = Infinity, hi = -Infinity;
    for (const a of alive) { const x = at(S, a).x; if (x < lo) lo = x; if (x + u > hi) hi = x + u; }
    const stepx = u * 0.28 * f.dir;
    if (hi + stepx > LW - 8 || lo + stepx < 8) { f.dir *= -1; f.y += u * 0.36; }
    else f.x += stepx;
  }
  for (const a of alive) {
    const p = at(S, a);
    for (const s of S.shots) {
      if (s.dead || s.x <= p.x || s.x >= p.x + u || s.y >= p.y + u || s.y + 12 <= p.y) continue;
      a.alive = false; s.dead = true; S.streak++; award(S, a.pts, p.x + u / 2, p.y, '');
      ev.push({ t: 'hit', a, x: p.x + u / 2, y: p.y + u / 2 }); drop(S, p.x + u / 2, p.y + u / 2);
      break;
    }
    if (!a.alive) continue;
    if (p.y + u >= ship.y - 10) { S.lives = 0; S.over = true; ev.push({ t: 'burst', x: ship.x, y: ship.y, n: 40 }, { t: 'over' }); return S; }
    if (p.y + u > SHIELD_TOP) for (const s of S.shields) if (s.hp > 0 && p.x < s.x + s.c && p.x + u > s.x && p.y < s.y + s.c && p.y + u > s.y) s.hp = 0;
  }
  S.shots = S.shots.filter((s) => !s.dead);
  if (alive.length && rnd(S) < dt * (0.9 + S.wave * 0.35)) {
    const cols = [...new Set(alive.map((a) => a.k))], c = cols[(rnd(S) * cols.length) | 0];
    let low = null;
    for (const b of alive) if (b.k === c && (!low || b.r > low.r)) low = b;
    const p = at(S, low);
    S.bombs.push({ x: p.x + u / 2, y: p.y + u, v: 170 + S.wave * 18 + rnd(S) * 60 });
  }
  for (const b of S.bombs) {
    b.y += b.v * dt;
    if (hitShield(S, b.x - 2, b.y, 4, 10)) b.dead = true;
    else if (now > S.hurtUntil && Math.abs(b.x - ship.x) < ship.w / 2 - 4 && b.y + 10 > ship.y - ship.w / 2 + 6 && b.y < ship.y + ship.w / 2) {
      b.dead = true; S.lives--; S.clean = false; S.streak = 0; S.rapid = 0; S.spread = 0; S.hurtUntil = now + 1.4;
      ev.push({ t: 'hurt' }, { t: 'burst', x: ship.x, y: ship.y, n: 30 });
      if (S.lives <= 0) { S.over = true; ev.push({ t: 'over' }); return S; }
    }
    if (b.y > LH) b.dead = true;
  }
  S.bombs = S.bombs.filter((b) => !b.dead);
  if (!S.boss && rnd(S) < dt / 8) {
    const dir = rnd(S) < 0.5 ? 1 : -1, w = u * 1.3;
    S.boss = { x: dir > 0 ? -w : LW + w, y: 6, w, h: w, dir, m: (rnd(S) * ZOMBIS) | 0 };
  }
  const B = S.boss;
  if (B) {
    B.x += B.dir * 120 * dt;
    const hit = S.shots.find((s) => s.x > B.x && s.x < B.x + B.w && s.y < B.y + B.h);
    if (hit) {
      hit.dead = true; S.streak += 2;
      const pts = [100, 150, 200, 300][(rnd(S) * 4) | 0];
      award(S, pts, B.x + B.w / 2, B.y + B.h / 2, String(pts));
      ev.push({ t: 'bossKill', x: B.x + B.w / 2, y: B.y + B.h / 2, m: B.m });
      drop(S, B.x + B.w / 2, B.y + B.h / 2, true); S.boss = null;
    } else if (B.x > LW + B.w * 2 || B.x < -B.w * 2) S.boss = null;
  }
  for (const d of S.drops) {
    d.y += 90 * dt;
    if (Math.abs(d.x - ship.x) < ship.w / 2 + 8 && Math.abs(d.y - ship.y) < ship.w / 2 + 8) {
      d.dead = true; ev.push({ t: 'power' });
      if (d.kind === 'rapid') S.rapid = 9; else if (d.kind === 'spread') S.spread = 10; else if (S.lives < 5) S.lives++;
      ev.push({ t: 'banner', x: ship.x, y: ship.y - 40, ttl: 1.1, text: DROP_NAMES[d.kind] });
    } else if (d.y > LH) d.dead = true;
  }
  S.drops = S.drops.filter((d) => !d.dead);
  S.shots = S.shots.filter((s) => !s.dead);
  if (!S.aliens.some((a) => a.alive)) {
    const bonus = S.clean ? 500 * S.wave : 0;
    S.score += bonus; S.wave++;
    ev.push({ t: 'wave' }, { t: 'banner', x: LW / 2, y: LH / 2, ttl: 1.6, text: bonus ? `Wave ${S.wave}  +${bonus}` : `Wave ${S.wave}` });
    wave(S);
  }
  return S;
}

// A run's inputs, as the page records them: one entry [step, dir, aim, fire] each time anything changed (aim -1 is none).
// A hand changes things only so fast, so each kind of input may change only so often in any second (120 steps): the page holds the player to it as they
// play (limiter) and the server refuses a run that broke it, which shuts out a script that taps, steers or aims at machine speed.
export const CAP = { dir: 16, fire: 16, aim: 100 };
const KINDS = ['dir', 'aim', 'fire'];
const START = { dir: 0, aim: -1, fire: 0 };
export function limiter() {
  const seen = { dir: [], aim: [], fire: [] };
  // cur and next: { dir, aim, fire }; what comes back is next, except where a kind of input has changed too often lately (it keeps its value)
  return (stepNo, cur, next) => {
    const out = { ...cur };
    for (const k of KINDS) {
      if (next[k] === cur[k]) continue;
      const a = seen[k];
      while (a.length && a[0] <= stepNo - 120) a.shift();
      if (a.length < CAP[k]) { a.push(stepNo); out[k] = next[k]; }
    }
    return out;
  };
}
export const inputsOk = (log) => {
  if (!(Array.isArray(log) && log.length <= 60000 && log.every((e, i) => Array.isArray(e) && e.length === 4
    && Number.isInteger(e[0]) && e[0] >= 0 && (i === 0 || e[0] >= log[i - 1][0]) && [-1, 0, 1].includes(e[1]) && Number.isInteger(e[2]) && e[2] >= -1 && e[2] <= LW && (e[3] === 0 || e[3] === 1)))) return false;
  const lim = limiter();
  let cur = { ...START };
  for (const [t, dir, aim, fire] of log) {
    const next = { dir, aim, fire }, got = lim(t, cur, next);
    if (KINDS.some((k) => got[k] !== next[k])) return false;
    cur = next;
  }
  return true;
};
// A replay that can be played in slices, so a server running many at once can hand the event loop back between slices: advance(n) plays up to n more
// steps and says whether the run still has steps to play. replay() is the same run played in one go; both reach the same state step for step.
export function replayer(seed, log) {
  const S = newSim(seed);
  let i = 0;
  return {
    S,
    advance(n) {
      const stop = Math.min(MAX_STEPS, S.steps + n);
      while (!S.over && S.steps < stop) {
        while (i < log.length && log[i][0] <= S.steps) { const [, dir, aim, fire] = log[i++]; S.dir = dir; S.aim = aim < 0 ? null : aim; S.fire = !!fire; }
        step(S);
      }
      return !S.over && S.steps < MAX_STEPS;
    },
  };
}
export function replay(seed, log) {
  const r = replayer(seed, log);
  while (r.advance(MAX_STEPS));
  return r.S;
}
