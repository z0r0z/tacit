// The Q-Day rules (dapp/pq/sim.js) and the daily board (worker/src/qday-board.js): a posted run is replayed, and only the replay's score counts.
import assert from 'node:assert/strict';
import { newSim, step, replay, inputsOk, dayOf, limiter, CAP, MAX_STEPS } from '../dapp/pq/sim.js';
import { handleQday, nameOk } from '../worker/src/qday-board.js';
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
  // a number the player claims is not read (the same run under the same name is fine: it just gives the board back)
  r = await post(env, { seed: SEED, name: 'ada', score: 9999999, log });
  j = await r.json(); assert.equal(r.status, 200); assert.equal(j.score, S.score);
  // one entry per name, the best kept (case-insensitive)
  const worse = play(SEED, { sweep: 33 });
  r = await post(env, { seed: SEED, name: 'ADA', log: worse.log }); j = await r.json();
  const best = Math.max(S.score, worse.S.score);
  assert.equal(j.top.filter((e) => e.n.toLowerCase() === 'ada').length, 1);
  assert.equal(j.top.find((e) => e.n.toLowerCase() === 'ada').s, best);
  assert.equal(j.allTop.find((e) => e.n.toLowerCase() === 'ada').s, best, 'the all-time entry keeps the best too');
  assert.equal((await (await top(env, SEED)).json()).top.length, 1);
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
{ // a later post under the same name moves the shown address only with a run that beats or ties the kept best, and never moves the kept best score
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
  assert.equal(e.addr, addrA, 'a weaker run does not move the address shown next to the name');
  j = await (await post(env, { seed: SEED, name: 'returning', addr: addrB, log: best.log })).json(); // the kept best again (a tie), from a different address
  e = j.top.find((x) => x.n === 'returning');
  assert.equal(e.s, best.S.score);
  assert.equal(e.addr, addrB, 'a run that ties the kept best moves the address shown');
  assert.equal(j.allTop.find((x) => x.n === 'returning').addr, addrB);
  ok('a repost moves the shown address only with a run at least as good, and never lowers the kept score');
}
{ // several posts landing at once all make it onto both boards: none is lost to another's read-then-write
  const env = { REGISTRY_KV: kv() };
  const runs = Array.from({ length: 8 }, (_, i) => ({ name: `racer${i}`, ...play(SEED, { sweep: 40 + i * 7 }) }));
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
  const seen = [];
  for (let i = 0; i < 41; i++) seen.push((await post(env, { seed: SEED, name: `p${i}`, log }, { ip: '1.2.3.4' })).status);
  assert.deepEqual([...new Set(seen.slice(0, 40))].sort(), [200, 409], 'the first 40 get through the gate (the board refuses the repeats of one run)');
  assert.equal(seen[40], 429, 'the 41st in the hour is turned away');
  assert.equal((await post(env, { seed: SEED, name: 'other', log: play(SEED, { sweep: 61 }).log }, { ip: '5.6.7.8' })).status, 200);
  ok('one address can post 40 runs an hour');
}
{ // a run is one name's: the same recorded run cannot fill the board under other names
  const env = { REGISTRY_KV: kv() };
  const { S, log } = play(SEED, { sweep: 55 });
  assert.equal((await post(env, { seed: SEED, name: 'first', log })).status, 200);
  const dup = await post(env, { seed: SEED, name: 'second', log });
  assert.equal(dup.status, 409); assert.match((await dup.json()).error, /already posted/);
  assert.equal((await post(env, { seed: SEED, name: 'FIRST', log })).status, 200, 'the name that posted a run can post it again (any case)');
  // the sim does not read these, so adding them does not make another run: an input repeated, an aim while a direction is held, entries after the end,
  // two inputs on one step (the later wins), and the same inputs one slower aim step apart that the sim ignores
  const first = log[0], rest = log.slice(1);
  const variants = {
    repeated: [first, [first[0] + 1, first[1], first[2], first[3]], ...rest],
    trailing: [...log, [S.steps + 5, 1, -1, 1], [S.steps + 900, -1, -1, 0]],
    sameStep: [[first[0], 1, 77, 0], first, ...rest],
    heldAim: log.map(([t, d, a, f]) => [t, d, d ? 200 : a, f]),
  };
  for (const [what, v] of Object.entries(variants)) {
    assert.ok(inputsOk(v), `${what} is a log the checks accept`);
    assert.equal(replay(SEED, v).score, S.score, `${what} plays the same run`);
    assert.equal((await post(env, { seed: SEED, name: `copy-${what}`, log: v })).status, 409, `${what} is still the same run`);
  }
  // a run that really differs is another run
  const other = log.map((e, i) => (i === 2 ? [e[0], e[1], e[2], e[3] ? 0 : 1] : e));
  assert.equal((await post(env, { seed: SEED, name: 'second', log: other })).status, 200, 'another run is welcome under another name');
  // two posts of one run at the same moment: one wins it
  const twin = play(SEED, { sweep: 47 });
  const both = await Promise.all([post(env, { seed: SEED, name: 'left', log: twin.log }, { ip: '3.3.3.3' }), post(env, { seed: SEED, name: 'right', log: twin.log }, { ip: '4.4.4.4' })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  ok('one run, one name: copies, padded copies and simultaneous posts are refused, other runs are not');
}
{ // names: plainly offensive ones and ones that speak for the team are refused, ordinary ones (and look-alike words) are not
  for (const bad of ['hitler', 'H1tl3r', 'xx.hitler.xx', 'admin', 'Tacit', 'T4C1T', 'official']) assert.equal(nameOk(bad), false, bad);
  for (const good of ['ross', 'tacit.wei', 'admin.wei', 'Spicy', 'torpedo', 'Zorg', 'Nazim', 'grape', 'Allgamer1', 'kalil.wei', 'a', '546']) assert.equal(nameOk(good), true, good);
  const env = { REGISTRY_KV: kv() };
  const { log } = play(SEED);
  const r = await post(env, { seed: SEED, name: 'Admin', log });
  assert.equal(r.status, 400); assert.match((await r.json()).error, /another name/);
  assert.equal(await env.REGISTRY_KV.get(`qday:day:${SEED}`), null, 'nothing is stored for a refused name');
  assert.equal((await post(env, { seed: SEED, name: 'ada', log })).status, 200, 'and the run is still free to post under a fine name');
  ok('offensive names and names that pass for the team are refused');
}
{ // the board can be read past the first ten
  const env = { REGISTRY_KV: kv() };
  const fill = (n, base) => Array.from({ length: n }, (_, i) => ({ n: `bot${i}`, s: base - i, w: 1, at: i, d: String(SEED) }));
  await env.REGISTRY_KV.put(`qday:day:${SEED}`, JSON.stringify(fill(200, 100)));
  await env.REGISTRY_KV.put('qday:alltime:v1', JSON.stringify(fill(200, 100)));
  const get = async (path) => { const r = await handleQday(new Request(`https://x${path}`), env, new URL(`https://x${path}`), {}, { now: NOW }); return { r, j: await r.json() }; };
  let { j, r } = await get(`/qday/top?seed=${SEED}`);
  assert.equal(j.top.length, 10, 'ten unless asked'); assert.equal(j.total, 200); assert.match(r.headers.get('Cache-Control'), /max-age/);
  assert.equal((await get(`/qday/top?seed=${SEED}&limit=40`)).j.top.length, 40);
  assert.equal((await get(`/qday/top?seed=${SEED}&limit=200`)).j.top.length, 200);
  assert.equal((await get(`/qday/top?seed=${SEED}&limit=99999`)).j.top.length, 200, 'asking for more than the board keeps gives what it keeps');
  for (const junk of ['0', '-3', 'abc', '', 'NaN', '1e999']) assert.equal((await get(`/qday/top?seed=${SEED}&limit=${junk}`)).j.top.length, junk === '1e999' ? 200 : 10, `limit=${junk}`);
  assert.equal((await get('/qday/alltime?limit=200')).j.top.length, 200); assert.equal((await get('/qday/alltime')).j.top.length, 10);
  assert.equal((await get('/qday/alltime?limit=25')).j.total, 200);
  // a post can ask for the longer list back, and a run that earns a place in a full board pushes the last one off it
  const { S, log } = play(SEED, { sweep: 140 });
  const posted = await (await post(env, { seed: SEED, name: 'newcomer', limit: 200, log })).json();
  assert.equal(posted.top.length, 200); assert.equal(posted.total, 200); assert.equal(posted.allTotal, 200);
  assert.ok(posted.rank >= 1 && posted.rank <= 200 && posted.top[posted.rank - 1].n === 'newcomer', 'the rank points at the player in the long list');
  assert.ok(S.score > 100, 'the newcomer outscores the filler'); assert.equal(posted.top.some((e) => e.n === 'bot199'), false, 'the lowest entry makes way');
  assert.equal((await post(env, { seed: SEED, name: 'quiet', limit: 3, log: play(SEED, { sweep: 90 }).log }, { ip: '8.8.8.8' }).then((x) => x.json())).top.length, 3);
  ok('the boards read past the first ten (up to 200), and a post can ask for the long view');
}
{ // too many replays waiting: the post is turned away to try again, and the queue empties
  const env = { REGISTRY_KV: kv() };
  const runs = Array.from({ length: 44 }, (_, i) => ({ name: `q${i}`, ...play(SEED, { sweep: 30 + i * 3 }) })).filter((r) => r.S.score > 0).slice(0, 30);
  assert.equal(runs.length, 30, 'enough scoring runs to make a burst');
  const res = await Promise.all(runs.map((r, i) => post(env, { seed: SEED, name: r.name, log: r.log }, { ip: `7.7.7.${i}` })));
  const codes = res.map((r) => r.status);
  assert.ok(codes.includes(503), 'a burst past the queue is told to come back');
  assert.ok(codes.every((c) => c === 200 || c === 503 || c === 409), 'everything else is a normal answer');
  const busy = res[codes.indexOf(503)];
  assert.equal(busy.headers.get('Retry-After'), '5'); assert.match((await busy.json()).error, /busy/);
  assert.ok(codes.filter((c) => c === 200).length >= 8, 'the ones in the queue are all played');
  assert.equal((await post(env, { seed: SEED, name: 'after', log: play(SEED, { sweep: 99 }).log }, { ip: '6.6.6.6' })).status, 200, 'afterwards a post goes straight through');
  ok('a burst of posts beyond the replay queue gets 503 + Retry-After, and the queue drains');
}
console.log(`${n} checks passed`);
