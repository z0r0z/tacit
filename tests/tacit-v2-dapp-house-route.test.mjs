// The one-file dapp reaches the house leader over the private route (build/tacit-v2-dapp/src/house-route.js): what goes over it, what goes straight when
// no forwarder carries a request, and what waits for the reader's yes. No network.
//   node --test tests/tacit-v2-dapp-house-route.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHouseFetch, ROUTE_DOWN } from '../build/tacit-v2-dapp/src/house-route.js';

const BASE = 'https://api.tacit.finance/v2-beta';
function setup({ up = true, answer = true, hang = false } = {}) {
  const log = { routed: [], straight: [], asked: 0 }, s = { up, answer, hang, clock: 1_000_000 };
  const f = makeHouseFetch({
    base: BASE, now: () => s.clock, readWaitMs: 30,
    routed: async (u, i = {}) => { log.routed.push(`${i.method || 'GET'} ${u.slice(BASE.length)}`); if (s.hang) return new Promise(() => {}); if (!s.up) throw Object.assign(new Error('no forwarder'), { routeDown: true }); return { via: 'route', url: u }; },
    straight: async (u, i = {}) => { log.straight.push(`${i.method || 'GET'} ${String(u).replace(BASE, '')}`); return { via: 'straight', url: u, signal: i.signal }; },
    ask: async () => { log.asked++; return s.answer; },
  });
  return { f, log, s };
}

test('with the route up, every request to the house leader goes over it and none straight', async () => {
  const { f, log } = setup();
  for (const [path, init] of [['/fee'], ['/state'], ['/receipt/abc'], ['/address/0011'], ['/spend', { method: 'POST', body: '{}' }], ['/forced', { method: 'POST' }], ['/address', { method: 'POST' }]]) assert.equal((await f(BASE + path, init)).via, 'route', path);
  assert.deepEqual(log.straight, []);
  assert.equal(log.asked, 0);
});

test('another leader is reached straight, and the route is not tried for it', async () => {
  const { f, log } = setup();
  assert.equal((await f('https://leader.example/v2-beta/spend', { method: 'POST' })).via, 'straight');
  assert.equal((await f('https://api.tacit.finance/v2-betax/fee')).via, 'straight', 'an address that only starts like the house leader\'s is another address');
  assert.deepEqual(log.routed, []);
});

test('route down: the fee and the state are read straight, unasked, and the route is left alone for a minute', async () => {
  const { f, log, s } = setup({ up: false });
  assert.equal((await f(BASE + '/fee')).via, 'straight');
  assert.equal((await f(BASE + '/state')).via, 'straight');
  assert.deepEqual(log.routed, ['GET /fee'], 'the second read did not wait on a route that had just failed');
  assert.equal(log.asked, 0);
  s.clock += 61_000; s.up = true;
  assert.equal((await f(BASE + '/fee')).via, 'route', 'a minute on, the route is tried again');
});

test('a route that hangs on a read is not waited on for long', async () => {
  const { f, log } = setup({ hang: true });
  assert.equal((await f(BASE + '/fee')).via, 'straight');
  assert.deepEqual(log.straight, ['GET /fee']);
});

test('route down: a spend is not sent until the reader says yes, once a visit; then everything goes straight', async () => {
  const { f, log } = setup({ up: false });
  assert.equal((await f(BASE + '/spend', { method: 'POST', body: 'x' })).via, 'straight');
  assert.equal(log.asked, 1);
  assert.equal((await f(BASE + '/address/0011')).via, 'straight');
  assert.equal((await f(BASE + '/receipt/abc')).via, 'straight');
  assert.equal(log.asked, 1, 'asked once');
  assert.deepEqual(log.routed, ['POST /spend'], 'after the yes the route is not tried again this visit');
  assert.equal(f.straightNow(), true);
});

test('route down and the reader says no: nothing is sent, the reason is said, and the question does not come again for a minute', async () => {
  const { f, log, s } = setup({ up: false, answer: false });
  await assert.rejects(f(BASE + '/spend', { method: 'POST' }), (e) => e.message === ROUTE_DOWN && e.routeDown === true);
  await assert.rejects(f(BASE + '/address', { method: 'POST' }), /not answering, so nothing was sent to it straight/);
  await assert.rejects(f(BASE + '/address/0011'), /not answering/);
  assert.equal(log.asked, 1);
  assert.deepEqual(log.straight, [], 'nothing went straight');
  s.clock += 61_000; s.answer = true;
  assert.equal((await f(BASE + '/spend', { method: 'POST' })).via, 'straight', 'a minute on it is asked again, and a yes sends it');
  assert.equal(log.asked, 2);
});

test('a receipt is never asked about: with the route down it fails quietly until the reader has said yes to something else', async () => {
  const { f, log } = setup({ up: false });
  await assert.rejects(f(BASE + '/receipt/abc'), /not answering/);
  await assert.rejects(f(BASE + '/receipt/abc'), /not answering/);
  assert.equal(log.asked, 0);
  assert.deepEqual(log.straight, []);
});

test('two requests waiting on the same question get the one answer', async () => {
  const { f, log } = setup({ up: false });
  const [a, b] = await Promise.all([f(BASE + '/spend', { method: 'POST' }), f(BASE + '/address', { method: 'POST' })]);
  assert.deepEqual([a.via, b.via, log.asked], ['straight', 'straight', 1]);
});

test('a request whose time ran out while the reader read the question is sent straight with a time limit of its own', async () => {
  const { f } = setup({ up: false });
  const gone = AbortSignal.abort();
  const r = await f(BASE + '/spend', { method: 'POST', signal: gone });
  assert.equal(r.via, 'straight');
  assert.ok(r.signal && r.signal !== gone && !r.signal.aborted);
});
