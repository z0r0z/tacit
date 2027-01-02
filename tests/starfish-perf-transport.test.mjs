// Transport of the one-file Starfish page: a spend posted to several leaders is answered by the first that takes it (and the rest are still counted), and
// the chain is not read again within a few seconds of a read that found no fault.
//   node --test tests/starfish-perf-transport.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeRouter } from '../build/tacit-v2-dapp/src/leaders.js';
import { makeVerifiedChain, HEIGHT_SELECTOR, NOTE_ROOT_SELECTOR } from '../build/tacit-v2-dapp/src/chain-blocks.js';

// ---- the leader router -----------------------------------------------------------------------------------------------------------------------
const A = { url: 'https://a.example' }, B = { url: 'https://b.example' }, C = { url: 'https://c.example' };
const res = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const post = { method: 'POST', body: '{}' };
const hang = (_url, init) => new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason)));
const make = (answers, on, opts = {}) => makeRouter({ onLeaders: () => on, fetcher: (url, init) => answers[new URL(url).host](url, init), ...opts });
const events = () => { const seen = []; globalThis.dispatchEvent = (e) => { seen.push(e.detail); return true; }; return seen; };

test('a spend is answered by the first leader that takes it, not by the slowest; the leaders that took it are counted when all have answered', async () => {
  const seen = events();
  try {
    let aborted = false;
    const hung = (_url, init) => new Promise((_, no) => init.signal.addEventListener('abort', () => { aborted = true; no(init.signal.reason); }));
    const route = make({ 'a.example': hung, 'b.example': async () => res(200, { id: 'y1' }), 'c.example': async () => res(200, { id: 'y1' }) }, [A, B, C], { timeoutMs: 800 });
    const r = await route('/spend', post);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).id, 'y1');
    assert.equal(aborted, false, 'answered while the hung leader was still being waited for');
    assert.deepEqual(seen, [], 'no count yet: one leader has not answered');
    await new Promise((ok) => setTimeout(ok, 1300));
    assert.equal(aborted, true, 'the hung leader was given up on at its own timeout');
    assert.deepEqual(seen, [{ path: '/spend', taken: 2, of: 3 }]);
  } finally { delete globalThis.dispatchEvent; }
});

test('the same bytes go to every leader at once, once each', async () => {
  const bodies = [];
  const ok = (host) => async (_u, init) => { bodies.push([host, init.body, init.method]); return res(200, { id: 'z9' }); };
  const route = make({ 'a.example': ok('a'), 'b.example': ok('b') }, [A, B]);
  await route('/spend', { method: 'POST', body: '{"payload":"0xabc"}' });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(bodies.sort(), [['a', '{"payload":"0xabc"}', 'POST'], ['b', '{"payload":"0xabc"}', 'POST']]);
});

test('when no leader takes it: a leader that is starting beats one that refused, and a refusal is still handed back', async () => {
  const seen = events();
  try {
    let r = await make({ 'a.example': async () => res(400, { error: 'no' }), 'b.example': async () => res(503, { error: 'starting', retryAfter: 10 }) }, [A, B])('/spend', post);
    assert.equal(r.status, 503);
    r = await make({ 'a.example': async () => res(400, { error: 'a note is spent' }), 'b.example': async () => res(400, { error: 'a note is spent' }) }, [A, B])('/spend', post);
    assert.equal(r.status, 400);
    await new Promise((ok) => setTimeout(ok, 20));
    assert.ok(seen.every((d) => d.taken === 0 && d.of === 2), JSON.stringify(seen));
  } finally { delete globalThis.dispatchEvent; }
});

test('a receipt one leader does not have is not "nowhere" while another did not answer: that one may hold the spend', async () => {
  const no = async () => res(404, { error: 'unknown id' }), none = async () => { throw new TypeError('network'); }, busy = async () => res(503, { error: 'starting' });
  const ask = (a, b) => make({ 'a.example': a, 'b.example': b }, [A, B])('/receipt/ab');
  for (const [a, b] of [[no, none], [none, no], [no, busy], [busy, no]]) assert.ok((await ask(a, b)).status >= 500, 'not known yet');
  assert.equal((await ask(no, no)).status, 404, 'both answered, and neither has it');
  assert.equal((await (await ask(none, async () => res(200, { id: 'ab', status: 'queued' }))).json()).status, 'queued');
  assert.equal((await make({ 'a.example': none, 'b.example': async () => res(404, { error: 'no such path' }) }, [A, B])('/fee')).status, 404, 'only a receipt is read this way');
});

test('a 200 without an id took nothing, and a leader that fails to answer is not a taker', async () => {
  const seen = events();
  try {
    const route = make({ 'a.example': async () => res(200, { status: 'queued' }), 'b.example': async () => { throw new TypeError('network'); } }, [A, B]);
    const r = await route('/spend', post);
    assert.equal(r.status, 200, 'the answer is handed back for the caller to judge, as before');
    await new Promise((ok) => setTimeout(ok, 20));
    assert.deepEqual(seen, [{ path: '/spend', taken: 0, of: 2 }]);
  } finally { delete globalThis.dispatchEvent; }
});

test('every leader failing is the same error as before', async () => {
  const route = make({ 'a.example': async () => { throw new TypeError('x'); }, 'b.example': async () => { throw new TypeError('y'); } }, [A, B]);
  await assert.rejects(route('/spend', post), /No leader answered/);
});

test('one leader on: posted to it alone, no count event', async () => {
  const seen = events();
  try {
    const r = await make({ 'a.example': async () => res(200, { id: 'solo' }) }, [A])('/spend', post);
    assert.equal(r.status, 200);
    assert.deepEqual(seen, []);
  } finally { delete globalThis.dispatchEvent; }
});

// ---- the chain is not read again at once ---------------------------------------------------------------------------------------------------
const fx = JSON.parse(readFileSync(new URL('./fixtures/starfish-published-log.json', import.meta.url)));
const bn = Number(BigInt(fx.log.blockNumber));
function node(counter, { head = bn + 10, height = 1, broken = false } = {}) {
  const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
  const pv = (() => { const d = Buffer.from(fx.log.data.slice(2), 'hex'), off = Number(BigInt('0x' + d.subarray(0, 32).toString('hex'))); return d.subarray(off + 32); })();
  return async (_u, init) => {
    const one = ({ id, method, params }) => {
      counter.n++;
      if (broken) return { id, error: { message: 'down' } };
      if (method === 'eth_chainId') return { id, result: '0x1' };
      if (method === 'eth_blockNumber') return { id, result: '0x' + head.toString(16) };
      if (method === 'eth_getLogs') { const a = Number(BigInt(params[0].fromBlock)), b = Number(BigInt(params[0].toBlock)); return { id, result: [fx.log].filter((l) => Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b) }; }
      if (method === 'eth_call') { const sel = params[0].data; return { id, result: sel === HEIGHT_SELECTOR ? word(height) : sel === NOTE_ROOT_SELECTOR ? '0x' + pv.subarray(96, 128).toString('hex') : '0x' + pv.subarray(32, 64).toString('hex') }; }
      return { id, error: { message: 'unexpected' } };
    };
    const body = JSON.parse(init.body), out = Array.isArray(body) ? body.map(one) : one(body);
    return { ok: true, status: 200, text: async () => JSON.stringify(out) };
  };
}
const over = (counter, opts = {}, n = {}) => makeVerifiedChain({ urls: () => ['https://mine.test'], landing: fx.log.address, born: bn - 100, solo: () => true, fetchImpl: node(counter, n), ...opts });

test('with a minimum gap, a refresh right after a clean read asks no endpoint; a forced one does', async () => {
  const c = { n: 0 }, chain = over(c, { minGapMs: 60_000 });
  await chain.refresh();
  assert.equal(chain.height(), 1, chain.status().error);
  const first = c.n;
  assert.ok(first > 0);
  await chain.refresh(); await chain.refresh();
  assert.equal(c.n, first, 'no endpoint was asked again');
  assert.equal(chain.height(), 1);
  await chain.refresh({ force: true });
  assert.ok(c.n > first, 'a forced refresh reads again');
});

test('without a minimum gap every refresh reads, as before', async () => {
  const c = { n: 0 }, chain = over(c, {});
  await chain.refresh();
  const first = c.n;
  await chain.refresh();
  assert.ok(c.n > first);
});

test('a read that found a fault is not held back by the gap: the next refresh reads at once', async () => {
  const c = { n: 0 };
  let state = { broken: true };
  const chain = makeVerifiedChain({ urls: () => ['https://mine.test'], landing: fx.log.address, born: bn - 100, solo: () => true, minGapMs: 60_000, fetchImpl: (u, i) => node(c, state)(u, i) });
  await chain.refresh();
  assert.ok(chain.status().error, 'the endpoint is down');
  const first = c.n;
  state = {};
  await chain.refresh();
  assert.ok(c.n > first, 'asked again at once');
  assert.equal(chain.height(), 1, chain.status().error);
});

test('the gap ends: a refresh after it reads again', async () => {
  const c = { n: 0 }, chain = over(c, { minGapMs: 30 });
  await chain.refresh();
  const first = c.n;
  await new Promise((r) => setTimeout(r, 60));
  await chain.refresh();
  assert.ok(c.n > first);
});
