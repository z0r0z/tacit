// The Q-Day rules (dapp/pq/sim.js) are frozen: a score on the board is only fair if every run, past and future, is scored by the same rules, so a
// change to the sim that moves any of these results is a change to the game and must be a deliberate one. Speeding the sim up must never move them.
// Each row is a scripted player on a day's seed: [player, seed, score, wave, steps, lives left, best multiplier, inputs recorded].
import assert from 'node:assert/strict';
import { newSim, step, replay, replayer, limiter, inputsOk, MAX_STEPS, LW, at } from '../dapp/pq/sim.js';

const FROZEN = [
  ['sweep25', 20261205, 640, 1, 6144, 0, 1, 246],
  ['sweep40', 20261205, 4490, 3, 12529, 0, 2, 314],
  ['sweep90', 20261205, 720, 1, 5247, 0, 1, 59],
  ['sweep140', 20261205, 1130, 1, 3878, 0, 1, 28],
  ['holdL', 20261205, 6450, 3, 17832, 0, 2, 1],
  ['holdR', 20261205, 4540, 2, 14918, 0, 2, 1],
  ['walk1', 20261205, 600, 1, 4591, 0, 1, 227],
  ['walk2', 20261205, 720, 1, 4453, 0, 2, 230],
  ['walk3', 20261205, 1170, 2, 4214, 0, 2, 193],
  ['tracker', 20261205, 1010, 1, 5477, 0, 1, 598],
  ['sweep25', 20261206, 1270, 1, 4483, 0, 2, 180],
  ['sweep40', 20261206, 3190, 3, 5422, 0, 3, 136],
  ['sweep90', 20261206, 350, 1, 3333, 0, 1, 38],
  ['sweep140', 20261206, 1510, 1, 3995, 0, 2, 29],
  ['holdL', 20261206, 2120, 1, 11024, 0, 2, 1],
  ['holdR', 20261206, 2460, 1, 8554, 0, 2, 1],
  ['walk1', 20261206, 560, 1, 3797, 0, 1, 182],
  ['walk2', 20261206, 2960, 3, 11213, 0, 1, 574],
  ['walk3', 20261206, 500, 1, 3167, 0, 1, 161],
  ['tracker', 20261206, 3730, 3, 15411, 0, 2, 2648],
  ['sweep25', 20261207, 750, 1, 6309, 0, 1, 253],
  ['sweep40', 20261207, 2420, 2, 2580, 0, 3, 65],
  ['sweep90', 20261207, 230, 1, 1577, 0, 1, 18],
  ['sweep140', 20261207, 1250, 1, 4288, 0, 2, 31],
  ['holdL', 20261207, 530, 1, 3646, 0, 2, 1],
  ['holdR', 20261207, 2240, 1, 9719, 0, 2, 1],
  ['walk1', 20261207, 1310, 1, 7153, 0, 2, 368],
  ['walk2', 20261207, 2020, 2, 8111, 0, 1, 395],
  ['walk3', 20261207, 470, 1, 3831, 0, 1, 200],
  ['tracker', 20261207, 1760, 2, 9181, 0, 2, 1369],
];

const lcg = (s) => () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
const sweep = (n) => (S) => ({ dir: ((S.steps / n) | 0) % 2 ? 1 : -1, aim: -1, fire: 1 });
const hold = (d) => () => ({ dir: d, aim: -1, fire: 1 });
const walk = (seed) => { const r = lcg(seed); let dir = 0, fire = 1; return (S) => { if (S.steps % 15 === 0) { dir = [-1, 0, 1][(r() * 3) | 0]; fire = r() < 0.85 ? 1 : 0; } return { dir, aim: -1, fire }; }; };
// the tracker reads the state: aims under the lowest alien, and sidesteps a bomb that is about to land on it
function tracker(S) {
  let low = null;
  for (const a of S.aliens) if (a.alive && (!low || at(S, a).y > at(S, low).y)) low = a;
  let aim = low ? Math.round((at(S, low).x + S.u / 2) / 6) * 6 : -1;
  for (const b of S.bombs) if (b.y > S.ship.y - 150 && Math.abs(b.x - S.ship.x) < 34) { aim = Math.max(0, Math.min(LW, Math.round((b.x + (b.x < S.ship.x ? 44 : -44)) / 6) * 6)); break; }
  return { dir: 0, aim, fire: 1 };
}
const player = (name, seed) => (name.startsWith('sweep') ? sweep(+name.slice(5)) : name === 'holdL' ? hold(-1) : name === 'holdR' ? hold(1) : name === 'tracker' ? tracker : walk(+name.slice(4) * 7919 + seed));

// plays a scripted player the way the page does: the limiter keeps it inside what a hand allows, and the log is what the page would record
function run(seed, want, maxSteps = 60000) {
  const S = newSim(seed), cap = limiter(), log = []; let held = { dir: 0, aim: -1, fire: 0 }, last = '';
  while (!S.over && S.steps < maxSteps) {
    const got = cap(S.steps, held, want(S)), sig = `${got.dir},${got.aim},${got.fire}`;
    if (sig !== last) { last = sig; log.push([S.steps, got.dir, got.aim, got.fire]); }
    held = got; S.dir = got.dir; S.aim = got.aim < 0 ? null : got.aim; S.fire = !!got.fire;
    step(S);
  }
  return { S, log };
}

let n = 0;
const ok = (name) => { n++; console.log('ok', name); };
const logs = new Map();

{ // every frozen run still scores what it scored, live and replayed from its recorded inputs
  for (const [name, seed, score, wave, steps, lives, maxMult, entries] of FROZEN) {
    const { S, log } = run(seed, player(name, seed));
    assert.deepEqual([S.score, S.wave, S.steps, S.lives, S.maxMult, log.length], [score, wave, steps, lives, maxMult, entries], `${name}/${seed} live`);
    assert.ok(inputsOk(log), `${name}/${seed} inputs are within what a hand allows`);
    const R = replay(seed, log);
    assert.deepEqual([R.score, R.wave, R.steps, R.lives, R.maxMult], [score, wave, steps, lives, maxMult], `${name}/${seed} replayed`);
    logs.set(`${name}/${seed}`, { seed, log, score, steps });
  }
  ok(`${FROZEN.length} scripted runs keep their exact score, wave, length, lives and multiplier (live and replayed)`);
}
{ // playing a replay in slices, of any size, is the same run as playing it whole
  for (const key of ['tracker/20261206', 'holdL/20261205', 'walk2/20261206', 'sweep40/20261205']) {
    const { seed, log, score, steps } = logs.get(key);
    for (const slice of [1, 7, 120, 5000, MAX_STEPS]) {
      const r = replayer(seed, log); let calls = 0;
      while (r.advance(slice)) calls++;
      assert.equal(r.S.score, score, `${key} sliced by ${slice}`); assert.equal(r.S.steps, steps, `${key} sliced by ${slice} steps`);
      assert.ok(r.S.over);
      if (slice === 120) assert.ok(calls >= Math.floor(steps / 120) - 1, 'a slice really plays only a slice');
    }
  }
  ok('a sliced replay reaches the same score and length as a whole one, whatever the slice');
}
{ // a slice never plays past the end of the longest run, and a finished run stays finished
  const r = replayer(20261206, [[0, 0, -1, 0]]);
  let calls = 0; while (r.advance(40000)) calls++;
  assert.ok(r.S.steps <= MAX_STEPS && r.S.over, 'a run that never fires ends (the aliens land) inside the step cap');
  assert.equal(r.advance(100), false); assert.equal(r.S.steps <= MAX_STEPS, true);
  ok('a slice stops at the step cap and a finished run stays finished');
}

console.log(`${n} qday sim rule checks passed`);
