// The dapp's leader router: reads fall through to the next leader on an error status as well as on no answer, a receipt one leader refused does not
// hide another that holds the spend, a spend fan-out prefers taken > starting > refused, and a leader that hangs is given up on.
//   node --test tests/tacit-v2-dapp-router.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRouter } from '../build/tacit-v2-dapp/src/leaders.js';

const A = { url: 'https://a.example' }, B = { url: 'https://b.example' };
const res = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const router = (answers, opts = {}) => {
  const seen = [];
  const fetcher = (url, init) => { seen.push(url); const h = answers[new URL(url).host]; return h(url, init); };
  return { route: makeRouter({ onLeaders: () => [A, B], fetcher, ...opts }), seen };
};

test('a read falls through a 404 or 503 to the next leader', async () => {
  for (const bad of [404, 503]) {
    const { route } = router({ 'a.example': async () => res(bad, { error: 'x' }), 'b.example': async () => res(200, { assets: [] }) });
    const r = await route('/fee');
    assert.equal(r.status, 200, `after a ${bad}`);
  }
});
test('when every leader errors, the last error is returned, not a made-up one', async () => {
  const { route } = router({ 'a.example': async () => res(503, { error: 'starting', retryAfter: 10 }), 'b.example': async () => res(503, { error: 'starting', retryAfter: 7 }) });
  const r = await route('/receipt/abc');
  assert.equal(r.status, 503);
  assert.equal((await r.json()).retryAfter, 7);
});
test('a receipt refused by one leader does not hide another that holds the spend', async () => {
  const { route } = router({ 'a.example': async () => res(200, { status: 'refused', error: 'not takeable now' }), 'b.example': async () => res(200, { status: 'queued' }) });
  assert.equal((await (await route('/receipt/abc')).json()).status, 'queued');
  const only = router({ 'a.example': async () => res(200, { status: 'refused', error: 'no' }), 'b.example': async () => res(404, {}) });
  assert.equal((await (await only.route('/receipt/abc')).json()).status, 'refused', 'a refusal still shows when no leader holds it');
});
test('a spend fan-out: taken beats starting, starting beats refused', async () => {
  const post = { method: 'POST', body: '{}' };
  let r = await router({ 'a.example': async () => res(400, { error: 'no' }), 'b.example': async () => res(200, { id: 'x' }) }).route('/spend', post);
  assert.equal(r.status, 200);
  r = await router({ 'a.example': async () => res(400, { error: 'no' }), 'b.example': async () => res(503, { error: 'starting', retryAfter: 10 }) }).route('/spend', post);
  assert.equal(r.status, 503, 'a starting leader will be asked again');
});
test('a leader that hangs is given up on, and the next one answers', async (t) => {
  const alive = setInterval(() => {}, 1000); t.after(() => clearInterval(alive));   // the router's time limit alone does not keep Node running
  const hang = (url, init) => new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason)));
  const { route } = router({ 'a.example': hang, 'b.example': async () => res(200, { height: 5 }) }, { timeoutMs: 60 });
  const t0 = Date.now(), r = await route('/state');
  assert.equal(r.status, 200);
  assert.ok(Date.now() - t0 < 2000);
  const post = await router({ 'a.example': hang, 'b.example': async () => res(200, { id: 'y' }) }, { timeoutMs: 60 }).route('/spend', { method: 'POST', body: '{}' });
  assert.equal(post.status, 200, 'the fan-out does not wait on the hung leader');
});

test('a published address goes to every leader that is on, and one taking it is enough', async () => {
  const { route, seen } = router({ 'a.example': async () => res(503, {}), 'b.example': async () => res(200, { ok: true }) });
  const r = await route('/address', { method: 'POST', body: '{}' });
  assert.equal(r.status, 200);
  assert.deepEqual(seen.sort(), ['https://a.example/address', 'https://b.example/address']);
});
test('a published address, or a refusal, is not lost to a leader that hangs', async (t) => {
  const alive = setInterval(() => {}, 1000); t.after(() => clearInterval(alive));
  const hang = (url, init) => new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason)));
  // (a body that dies with its request, as a browser's does)
  const slowBody = (status, body) => (url, init) => Promise.resolve(Object.assign(new Response(null, { status }), { arrayBuffer: () => (init.signal.aborted ? Promise.reject(init.signal.reason) : Promise.resolve(new TextEncoder().encode(JSON.stringify(body)).buffer)) }));
  const t0 = Date.now();
  const sent = await router({ 'a.example': hang, 'b.example': slowBody(200, { ok: true }) }, { timeoutMs: 2000 }).route('/address', { method: 'POST', body: '{}' });
  assert.ok(Date.now() - t0 < 1000, 'the hung leader is not waited for');
  assert.deepEqual(await sent.json(), { ok: true });
  const refused = await router({ 'a.example': hang, 'b.example': slowBody(400, { error: 'spent already' }) }, { timeoutMs: 60 }).route('/spend', { method: 'POST', body: '{}' });
  await new Promise((ok) => setTimeout(ok, 80));
  assert.equal(refused.status, 400);
  assert.deepEqual(await refused.json(), { error: 'spent already' });
});
test('a leader that was not asked because its private route carried nothing: the answer says so, unless another leader answers', async () => {
  const down = () => Promise.reject(Object.assign(new Error('The private route to the house leader is not answering, so nothing was sent.'), { routeDown: true }));
  const post = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"payload":"00"}' };
  // the one leader that is on
  const seen = [];
  const one = makeRouter({ onLeaders: () => [A], fetcher: (url) => { seen.push(url); return down(); } });
  let r = await one('/spend', post);
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /private route to the house leader is not answering, so nothing was sent/);
  assert.equal(seen.length, 1);
  // a read: the same words
  r = await one('/receipt/abc');
  assert.match((await r.json()).error, /nothing was sent/);
  // with a second leader that answers, its answer is the one given
  const two = router({ 'a.example': down, 'b.example': async () => res(200, { status: 'queued' }) });
  r = await two.route('/receipt/abc');
  assert.equal(r.status, 200);
  // and a leader that plainly did not answer is still "No leader answered."
  const none = makeRouter({ onLeaders: () => [A], fetcher: () => Promise.reject(new Error('network')) });
  assert.equal((await (await none('/receipt/abc')).json()).error, 'No leader answered.');
});
