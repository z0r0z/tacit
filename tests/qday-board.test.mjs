// The Q-Day rules (dapp/pq/sim.js) and the daily board (worker/src/qday-board.js): a posted run is replayed, and only the replay's score counts.
import assert from 'node:assert/strict';
import { newSim, step, replay, inputsOk, dayOf, MAX_STEPS } from '../dapp/pq/sim.js';
import { handleQday } from '../worker/src/qday-board.js';

const NOW = Date.UTC(2026, 11, 6, 12), SEED = dayOf(new Date(NOW));
// A scripted player: sweeps left and right, fires always, records its inputs the way the page does.
function play(seed, { sweep = 140, maxSteps = 40000 } = {}) {
  const S = newSim(seed), log = []; let last = '';
  while (!S.over && S.steps < maxSteps) {
    const dir = ((S.steps / sweep) | 0) % 2 ? 1 : -1, aim = -1, fire = 1, sig = `${dir},${aim},${fire}`;
    if (sig !== last) { last = sig; log.push([S.steps, dir, aim, fire]); }
    S.dir = dir; S.aim = null; S.fire = true; step(S);
  }
  return { S, log };
}
const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, m }; };
const post = (env, body, opts = {}) => handleQday(new Request('https://x/qday/score', { method: 'POST', body: JSON.stringify(body) }), env, new URL('https://x/qday/score'), {}, { now: NOW, ...opts });
const top = (env, seed) => handleQday(new Request(`https://x/qday/top?seed=${seed}`), env, new URL(`https://x/qday/top?seed=${seed}`), {}, { now: NOW });

let n = 0;
const ok = (name) => { n++; console.log('ok', name); };

{ // the game is deterministic: the same seed and inputs give the same run, a different seed does not
  const a = play(SEED), b = play(SEED), c = play(SEED + 1);
  assert.ok(a.S.over && a.S.score > 0, 'the scripted player scores and the run ends');
  assert.equal(a.S.score, b.S.score); assert.equal(a.S.steps, b.S.steps); assert.deepEqual(a.log, b.log);
  assert.notEqual(`${a.S.score}/${a.S.steps}`, `${c.S.score}/${c.S.steps}`, 'another day is another run');
  ok('same seed and inputs, same run; another seed, another run');
}
{ // a replay of the recorded inputs reaches the same score, wave and length
  const { S, log } = play(SEED, { sweep: 90 });
  assert.ok(inputsOk(log));
  const R = replay(SEED, log);
  assert.ok(R.over); assert.equal(R.score, S.score); assert.equal(R.wave, S.wave); assert.equal(R.steps, S.steps);
  ok('the replay of a run reaches its score');
}
{ // changing the inputs changes the result; a log that never ends is not a run
  const { S, log } = play(SEED, { sweep: 90 });
  const edited = log.map((e, i) => (i === 3 ? [e[0], -e[1], e[2], e[3]] : e));
  assert.notEqual(replay(SEED, edited).score + '/' + replay(SEED, edited).steps, `${S.score}/${S.steps}`);
  const idle = replay(SEED, []);
  assert.ok(idle.over && idle.score === 0 && idle.steps < MAX_STEPS, 'a player who never fires is overrun with nothing');
  ok('edited inputs give another result; an idle run ends with no score');
}
{ // the shape of a log is checked
  assert.ok(!inputsOk('x') && !inputsOk([[0, 2, -1, 0]]) && !inputsOk([[5, 0, -1, 0], [4, 0, -1, 0]]) && !inputsOk([[0, 0, 9999, 0]]) && !inputsOk([[0.5, 0, -1, 0]]));
  assert.ok(inputsOk([]) && inputsOk([[0, 1, 120, 1], [7, 0, -1, 0]]));
  ok('a malformed log is refused');
}
{ // the board
  const env = { REGISTRY_KV: kv() };
  const { S, log } = play(SEED);
  let r = await post(env, { seed: SEED, name: 'ada', log });
  let j = await r.json();
  assert.equal(r.status, 200); assert.equal(j.rank, 1); assert.equal(j.score, S.score, 'the score is the replay\'s');
  assert.deepEqual(j.top, [{ n: 'ada', s: S.score, w: S.wave }]);
  // a number the player claims is not read
  r = await post(env, { seed: SEED, name: 'liar', score: 9999999, log });
  j = await r.json(); assert.equal(j.score, S.score);
  // one entry per name, the best kept (case-insensitive)
  const worse = play(SEED, { sweep: 33 });
  r = await post(env, { seed: SEED, name: 'ADA', log: worse.log }); j = await r.json();
  const best = Math.max(S.score, worse.S.score);
  assert.equal(j.top.filter((e) => e.n.toLowerCase() === 'ada').length, 1);
  assert.equal(j.top.find((e) => e.n.toLowerCase() === 'ada').s, best);
  assert.equal((await (await top(env, SEED)).json()).top.length, 2);
  ok('the board lists the replay\'s score, one entry per name');
}
{ // refusals
  const env = { REGISTRY_KV: kv() };
  const { log } = play(SEED);
  assert.equal((await post(env, { seed: SEED, name: '', log })).status, 400);
  assert.equal((await post(env, { seed: SEED - 5, name: 'a', log })).status, 400, 'a closed day');
  assert.equal((await post(env, { seed: SEED + 1, name: 'a', log })).status, 400, 'a day not yet come');
  assert.equal((await post(env, { seed: SEED, name: 'a', log: [] })).status, 400, 'a run with no score');
  assert.equal((await post(env, { seed: SEED, name: 'a', log: 'x' })).status, 400);
  const r = await handleQday(new Request('https://x/qday/score', { method: 'POST', body: 'x'.repeat(2e6) }), env, new URL('https://x/qday/score'), {}, { now: NOW });
  assert.equal(r.status, 413);
  const j = await (await post(env, { seed: SEED, name: '<b>ev"il</b> name that is much too long', log })).json();
  assert.match(j.top[0].n, /^[\w .-]{1,16}$/, 'a name is cleaned to plain characters');
  ok('closed days, empty names, empty runs and big bodies are refused; names are cleaned');
}
{ // the rate limit
  const env = { REGISTRY_KV: kv() };
  const { log } = play(SEED);
  let last;
  for (let i = 0; i < 21; i++) last = await post(env, { seed: SEED, name: `p${i}`, log }, { ip: '1.2.3.4' });
  assert.equal(last.status, 429);
  assert.equal((await post(env, { seed: SEED, name: 'other', log }, { ip: '5.6.7.8' })).status, 200);
  ok('one address can post 20 runs an hour');
}
console.log(`${n} checks passed`);
