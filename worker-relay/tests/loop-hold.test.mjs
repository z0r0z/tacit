// The points service runs its loop and answers its requests on one thread, so whatever computes for seconds without a pause holds every request
// for as long, and nothing said so (src/lib/loop-hold.js). This checks that a hold is noticed, measured, put down to the stage and the requests
// that were going on when it began, kept for /health without an address in it, and that a run of holds cannot flood the log.
//   node worker-relay/tests/loop-hold.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeLoopHoldWatch, routeOf } from '../src/lib/loop-hold.js';
import { makeLoopWatchdog } from '../src/lib/loop-watchdog.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`ok - ${m}`); };

{
  assert.equal(routeOf('/claim/0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20'), '/claim/:hex');
  assert.equal(routeOf('/points/0x1C0AA8CCD568D90D61659F060D1BFB1E6F855A20/days?x=0xabcdef0123'), '/points/:hex/days');
  assert.equal(routeOf('/holding/nullifiers/8453/20811'), '/holding/nullifiers/:n/:n');
  assert.equal(routeOf('/health'), '/health');
  assert.equal(routeOf('/lp/farms?address=0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20'), '/lp/farms', 'nothing of the query');
  assert.equal(routeOf('/tx/0x' + 'ab'.repeat(32)), '/tx/:hex');
  assert.equal(routeOf('/a b<script>"\n'), '/abscript');
  assert.equal(routeOf(''), '/');
  assert.equal(routeOf(undefined), '/');
  assert.ok(routeOf('/' + 'x'.repeat(500)).length <= 60);
  for (const p of ['/claim/0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20', '/points/0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20?chain=0', '/x/0xDEADBEEFDEADBEEF']) assert.doesNotMatch(routeOf(p), /[0-9a-fA-F]{6}/, `no address left in ${routeOf(p)}`);
  ok('a path is kept as its route: no address, no number, no query');
}

{
  // a clock in hand: the timer is due every 100 ms and is run by the test
  let t = 0, wall = 1_800_000_000;
  const logs = [];
  const w = makeLoopHoldWatch({ everyMs: 100, minMs: 500, keep: 3, linesPerMin: 2, log: (m) => logs.push(m), now: () => t, wallSec: () => wall, setIntervalFn: () => ({ unref() {} }), clearIntervalFn: () => {} });
  w.start();
  for (let i = 0; i < 50; i++) { t += 100; assert.equal(w.tick(), null); }
  t += 100 + 499; assert.equal(w.tick(), null, 'late by less than the half second: not a hold');
  assert.deepEqual(w.report(), { sinceSec: wall, minMs: 500, holds: 0, worstMs: 0, recent: [] });

  // the loop enters "settle", computes for 4.6 s, and has moved on to "campaigns" by the time the timer runs
  t += 100; w.tick();
  w.stage('scan'); t += 30; w.stage('settle'); t += 20;
  t += 4600;
  w.stage('campaigns');
  w.enter('/health')();                                    // asked while the loop computed: it is only taken up, and answered, once the hold is over
  wall += 5;
  const hold = w.tick();
  assert.equal(hold.stage, 'settle', 'the stage that was running when the hold began, not the one running when it is noticed');
  assert.ok(hold.ms >= 4500 && hold.ms <= 4600, `${hold.ms} ms`);
  assert.deepEqual(hold.routes, [], 'a request that came in during the hold did not cause it');
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^loop held 45\d\d ms in stage "settle"$/);

  // a request that computes: answered and gone before the timer runs, still named
  t += 100; w.tick();
  w.stage('sleep'); t += 40;
  const leaveRewards = w.enter('/rewards'), leaveClaim = w.enter('/claim/:hex');
  t += 30; leaveClaim();                                   // answered before the hold
  t += 30;                                                 // the timer is due here; /rewards starts computing
  t += 900; leaveRewards();
  wall += 2;
  const second = w.tick();
  assert.equal(second.stage, 'sleep');
  assert.deepEqual(second.routes, ['/rewards'], 'the request being answered when the hold began, and not one answered before it');
  assert.match(logs[1], /^loop held \d+ ms in stage "sleep", answering \/rewards$/);

  // a run of holds: counted, the newest kept, the log held to its lines a minute
  for (let i = 0; i < 6; i++) { t += 100; w.tick(); t += 100 + 700; wall += 1; w.tick(); }
  const r = w.report();
  assert.equal(r.holds, 8);
  assert.equal(r.recent.length, 3, 'the last few are kept');
  assert.ok(r.worstMs >= 4500);
  assert.equal(logs.length, 2, 'no more lines this minute');
  wall += 60; t += 100; w.tick(); t += 100 + 800; w.tick();
  assert.equal(logs.length, 3);
  assert.match(logs[2], /\(and 6 more not said\)$/, 'the next minute says how many were not said');
  assert.deepEqual(Object.keys(r.recent[0]), ['at', 'ms', 'stage', 'routes']);
  ok('a hold is measured and put down to the stage and requests that were going on when it began; a run of them is counted, not logged line by line');
}

{
  // for real: a second of computing, with a request waiting on it
  const logs = [];
  const w = makeLoopHoldWatch({ everyMs: 20, minMs: 300, log: (m) => logs.push(m) });
  w.start();
  w.stage('holding');
  await new Promise((r) => setTimeout(r, 80));
  const leave = w.enter(routeOf('/points/0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20/days'));
  await new Promise((r) => setTimeout(r, 40));
  const until = performance.now() + 700;
  let x = 0; while (performance.now() < until) x += Math.sqrt(x + 1);      // nothing else can run
  leave(); w.stage('sleep');
  await new Promise((r) => setTimeout(r, 80));
  w.stop();
  const r = w.report();
  // (a busy machine may add a stall of its own to the waits around it: the hold made here is the one of 600 ms or more)
  const mine = r.recent.filter((h) => h.ms >= 600);
  assert.equal(mine.length, 1, JSON.stringify(r));
  assert.ok(r.worstMs >= 600, `${r.worstMs} ms`);
  assert.equal(mine[0].stage, 'holding');
  assert.deepEqual(mine[0].routes, ['/points/:hex/days']);
  assert.equal(logs.length, r.holds);
  assert.doesNotMatch(JSON.stringify(r) + logs.join(), /1c0aa8/i, 'no address in the report or the log');
  const quiet = makeLoopHoldWatch({ everyMs: 20, minMs: 5000 });
  quiet.start();
  for (let i = 0; i < 10; i++) await new Promise((res) => setTimeout(res, 30));       // waiting is not holding
  quiet.stop();
  assert.equal(quiet.report().holds, 0);
  ok(`a real hold of 700 ms is noticed (${r.worstMs} ms) with its stage and route; waiting on timers is not one`);
}

{
  // the watchdog tells the watch each stage, and the service wires both
  const seen = [];
  const wd = makeLoopWatchdog({ limitMs: 1000, onStall: () => {}, onStage: (s) => seen.push(s) });
  wd.stage('scan'); wd.stage('settle');
  assert.deepEqual(seen, ['scan', 'settle']);
  assert.doesNotThrow(() => makeLoopWatchdog({ limitMs: 1000, onStall: () => {} }).stage('x'), 'and needs no one listening');
  const src = readFileSync(new URL('../src/points-indexer.js', import.meta.url), 'utf8');
  assert.match(src, /makeLoopWatchdog\(\{ limitMs: CFG\.pointsStallSecs \* 1000, warnMs: 5 \* 60_000, onStage: \(name\) => loopHolds\.stage\(name\),/);
  assert.match(src, /wd\.start\(\);\n  loopHolds\.start\(\);/);
  assert.match(src, /const leave = loopHolds\.enter\(routeOf\(req\.url\)\);\n    res\.once\('close', leave\);\n    return answer\(req, res\);/, 'every request is entered by its route and left when its response closes');
  assert.match(src, /loop: loopHolds\.report\(\),/, '/health carries the report');
  ok('the loop\'s stages and every request are told to the watch, and /health gives its report');
}

console.log(`\n${n} loop-hold checks passed`);
