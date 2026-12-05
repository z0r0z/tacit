// The Q-Day rules (dapp/pq/sim.js) and the daily board (worker/src/qday-board.js): a posted run is replayed, and only the replay's score counts.
import assert from 'node:assert/strict';
import { newSim, step, replay, inputsOk, dayOf, limiter, CAP, MAX_STEPS } from '../dapp/pq/sim.js';
import { handleQday } from '../worker/src/qday-board.js';
import { createKVNamespace } from '../server/kv-store.mjs';
import { createMemDriver } from '../server/driver-mem.mjs';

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
// The real KV shim (mem driver), not a bespoke mock: these tests exercise the same withJsonLock path
// production runs on the Postgres driver, so a lock bug here would actually fail here.
const kv = () => createKVNamespace(createMemDriver(), 'REGISTRY_KV');
const post = (env, body, opts = {}) => handleQday(new Request('https://x/qday/score', { method: 'POST', body: JSON.stringify(body) }), env, new URL('https://x/qday/score'), {}, { now: NOW, ...opts });
const top = (env, seed) => handleQday(new Request(`https://x/qday/top?seed=${seed}`), env, new URL(`https://x/qday/top?seed=${seed}`), {}, { now: NOW });
const allTime = (env) => handleQday(new Request('https://x/qday/alltime'), env, new URL('https://x/qday/alltime'), {}, { now: NOW });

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
{ // nobody taps, steers or aims at machine speed
  const tap = Array.from({ length: 40 }, (_, i) => [i * 2, 0, -1, i % 2]);
  assert.ok(!inputsOk(tap), 'the trigger flipping every other step is refused');
  assert.ok(!inputsOk(Array.from({ length: 40 }, (_, i) => [i, i % 2 ? 1 : -1, -1, 1])), 'steering flipped every step is refused');
  assert.ok(!inputsOk(Array.from({ length: 130 }, (_, i) => [i, 0, (i % 40) * 6, 1])), 'aiming 130 times in a second is refused');
  assert.ok(inputsOk(Array.from({ length: 10 }, (_, i) => [i * 12, 0, -1, i % 2])), 'ten trigger changes in a second are fine');
  assert.ok(inputsOk(Array.from({ length: 100 }, (_, i) => [i, 0, (i % 40) * 6, 1])), 'a mouse sweep at 100 aims a second is fine');
  // the page holds the player to the same rule, so what it records is accepted
  const hold = limiter(); let cur = { dir: 0, aim: -1, fire: 0 }; const rec = [];
  for (let t = 0; t < 600; t++) { const got = hold(t, cur, { dir: t % 2 ? 1 : -1, aim: (t * 6) % 480, fire: t % 2 }); if (JSON.stringify(got) !== JSON.stringify(cur)) rec.push([t, got.dir, got.aim, got.fire]); cur = got; }
  assert.ok(rec.length > 0 && inputsOk(rec), 'a log made under the limiter passes the server check');
  assert.ok(CAP.fire <= 16);
  ok('inputs changing at machine speed are refused, and the page holds players to the same limit');
}
{ // the board
  const env = { REGISTRY_KV: kv() };
  const { S, log } = play(SEED);
  let r = await post(env, { seed: SEED, name: 'ada', log });
  let j = await r.json();
  assert.equal(r.status, 200); assert.equal(j.rank, 1); assert.equal(j.score, S.score, 'the score is the replay\'s');
  assert.deepEqual(j.top, [{ n: 'ada', s: S.score, w: S.wave }]);
  assert.deepEqual(j.allTop, [{ n: 'ada', s: S.score, w: S.wave, d: String(SEED) }]);
  // a number the player claims is not read
  r = await post(env, { seed: SEED, name: 'liar', score: 9999999, log });
  j = await r.json(); assert.equal(j.score, S.score);
  // one entry per name, the best kept (case-insensitive)
  const worse = play(SEED, { sweep: 33 });
  r = await post(env, { seed: SEED, name: 'ADA', log: worse.log }); j = await r.json();
  const best = Math.max(S.score, worse.S.score);
  assert.equal(j.top.filter((e) => e.n.toLowerCase() === 'ada').length, 1);
  assert.equal(j.top.find((e) => e.n.toLowerCase() === 'ada').s, best);
  assert.equal(j.allTop.find((e) => e.n.toLowerCase() === 'ada').s, best, 'the all-time entry keeps the best too');
  assert.equal((await (await top(env, SEED)).json()).top.length, 2);
  ok('the board lists the replay\'s score, one entry per name');
}
{ // the all-time board spans days, and a worse run never lowers it
  const env = { REGISTRY_KV: kv() };
  const a = play(SEED - 1, { sweep: 90 }), b = play(SEED, { sweep: 33 });
  await post(env, { seed: SEED - 1, name: 'mo', log: a.log });
  const r2 = await post(env, { seed: SEED, name: 'mo', log: b.log });
  const j2 = await r2.json();
  const best = Math.max(a.S.score, b.S.score), bestDay = String(a.S.score >= b.S.score ? SEED - 1 : SEED);
  assert.equal(j2.allTop.find((e) => e.n === 'mo').s, best, 'the all-time entry survives across days');
  const worse = play(SEED, { sweep: 140 });
  if (worse.S.score < best) {
    const r3 = await post(env, { seed: SEED, name: 'mo', log: worse.log });
    const j3 = await r3.json();
    assert.equal(j3.allTop.find((e) => e.n === 'mo').s, best, 'a worse run does not overwrite the kept best');
    assert.equal(j3.allTop.find((e) => e.n === 'mo').d, bestDay, 'the day kept is the day the best run was played');
  }
  const j = await (await allTime(env)).json();
  assert.equal(j.top.find((e) => e.n === 'mo').s, best);
  assert.ok(j.top.every((e) => typeof e.d === 'string'), 'each all-time entry names the day of its best run');
  ok('the all-time board keeps the best score across days');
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
{ // an optional address: shown when it is a real one, dropped when it is not, and never required
  const env = { REGISTRY_KV: kv() };
  const { log } = play(SEED);
  const addr = '0x' + '1'.repeat(40);
  let j = await (await post(env, { seed: SEED, name: 'wally', addr, log })).json();
  assert.equal(j.top.find((e) => e.n === 'wally').addr, addr, 'a real address is kept');
  assert.equal(j.allTop.find((e) => e.n === 'wally').addr, addr);
  j = await (await post(env, { seed: SEED, name: 'nobody', addr: '0xnot-an-address', log: play(SEED, { sweep: 50 }).log })).json();
  assert.ok(!('addr' in j.top.find((e) => e.n === 'nobody')), 'a malformed address is dropped, not stored as given');
  j = await (await post(env, { seed: SEED, name: 'anon', log: play(SEED, { sweep: 70 }).log })).json();
  assert.ok(!('addr' in j.top.find((e) => e.n === 'anon')), 'no address is fine: it is optional');
  ok('an address is shown only when it is a real one, and is never required');
}
{ // a later post under the same name updates who it is posting as now, without ever moving the kept best score
  const env = { REGISTRY_KV: kv() };
  const best = play(SEED, { sweep: 50 });
  const addrA = '0x' + '2'.repeat(40), addrB = '0x' + '3'.repeat(40);
  await post(env, { seed: SEED, name: 'returning', addr: addrA, log: best.log });
  const worse = play(SEED, { sweep: 90 });
  assert.ok(worse.S.score < best.S.score, 'the second run must actually be worse for this test to mean anything');
  let j = await (await post(env, { seed: SEED, name: 'returning', log: worse.log })).json(); // a worse run, no address this time
  let e = j.top.find((x) => x.n === 'returning');
  assert.equal(e.s, best.S.score, 'the kept score is still the better run');
  assert.equal(e.addr, addrA, 'an address already attached is not taken away by an anonymous repost');
  j = await (await post(env, { seed: SEED, name: 'returning', addr: addrB, log: worse.log })).json(); // worse again, from a different address
  e = j.top.find((x) => x.n === 'returning');
  assert.equal(e.s, best.S.score, 'a worse run still does not move the kept score');
  assert.equal(e.addr, addrB, 'the address shown moves to wherever the name is posting from now');
  ok('a repost refreshes the shown address without ever lowering the kept score');
}
{ // several posts landing at once all make it onto both boards: none is lost to another's read-then-write
  const env = { REGISTRY_KV: kv() };
  const runs = Array.from({ length: 12 }, (_, i) => ({ name: `racer${i}`, ...play(SEED, { sweep: 40 + i * 7 }) }));
  await Promise.all(runs.map((r) => post(env, { seed: SEED, name: r.name, log: r.log }, { ip: `9.9.9.${r.name.slice(5)}` })));
  // the public views only show the top 10; read the full kept lists back to check every racer landed
  const kept = JSON.parse(await env.REGISTRY_KV.get(`qday:day:${SEED}`));
  const keptAll = JSON.parse(await env.REGISTRY_KV.get('qday:alltime:v1'));
  for (const r of runs) {
    assert.ok(kept.some((e) => e.n === r.name && e.s === r.S.score), `${r.name} kept on the day board`);
    assert.ok(keptAll.some((e) => e.n === r.name && e.s === r.S.score), `${r.name} kept on the all-time board`);
  }
  ok('concurrent posts to the shared day and all-time boards all survive');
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
