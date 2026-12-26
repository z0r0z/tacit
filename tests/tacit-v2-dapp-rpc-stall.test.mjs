// The one-file dapp's reader and an endpoint that is slow, silent or picky: a read left without an answer is asked again of the same endpoint, reads made
// in one instant go out as one request (and call by call to an endpoint that will not take that), a read that asks several endpoints gives up early on a
// slow one only when two others answered 8 s before (so endpoints that are all slow are waited for: slow is not failed), and the registry's endpoints are
// waited for only while their answer could still count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ask, jsonRpc, backedRead, readEach, crossRead, agreedRead, onlyBacking, hedged, early, roll, LIGHT_MS, HEAVY_MS } from '../build/tacit-v2-dapp/src/rpc.js';

const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const answer = (id, result) => ({ jsonrpc: '2.0', id, result });
const never = () => new Promise(() => {});
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const call = (data) => [{ to: '0x' + '11'.repeat(20), data }, 'latest'];
// an endpoint that answers each call with its own calldata, batches included
const echo = (posts, more = {}) => async (u, init) => {
  const b = JSON.parse(init.body); posts.push(b);
  return reply(Array.isArray(b) ? b.map((c) => answer(c.id, c.params[0].data)).reverse() : answer(b.id, b.params[0].data), more.status);
};

test('a read an endpoint leaves unanswered is asked again of it, and the first answer wins', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const posts = [];
  const fetchImpl = (u, init) => { posts.push(JSON.parse(init.body)); return posts.length === 1 ? never() : Promise.resolve(reply(answer(1, '0x2a'))); };
  const p = ask('https://stall-a.example/', 'eth_call', call('0x01'), { fetchImpl });
  await flush();
  assert.equal(posts.length, 1);
  t.mock.timers.tick(1400); await flush();
  assert.equal(posts.length, 1, 'not before it is slow');
  t.mock.timers.tick(200); await flush();
  assert.equal(posts.length, 2, 'asked again');
  assert.equal(await p, '0x2a');
  assert.deepEqual(posts[0].params, posts[1].params, 'the same question');
});

test('a refusal is not asked again, and what is not a read is asked once only', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let n = 0;
  await assert.rejects(ask('https://stall-b.example/', 'eth_call', call('0x01'), { fetchImpl: async () => { n++; return reply({}, 500); } }), /http 500/);
  assert.equal(n, 1, 'an endpoint that answers with an error has answered');
  let sent = 0;
  const p = ask('https://stall-b.example/', 'eth_sendRawTransaction', ['0x02'], { fetchImpl: () => { sent++; return never(); } }).then(() => null, (e) => e);
  await flush();
  for (let i = 0; i < 20; i++) { t.mock.timers.tick(1000); await flush(2); }
  assert.equal(sent, 1, 'a transaction is never sent twice');
  assert.equal((await p).name, 'TimeoutError');
});

test('an endpoint that answers nothing at all gives up in the time a read is given, however the fetch treats its signal', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let n = 0;
  const p = ask('https://stall-c.example/', 'eth_blockNumber', [], { fetchImpl: () => { n++; return never(); } }).then(() => null, (e) => e);
  await flush();
  let settled = false; p.then(() => { settled = true; });
  for (let at = 0; at < HEAVY_MS - 250; at += 250) { t.mock.timers.tick(250); await flush(2); }
  assert.equal(settled, false, 'an endpoint asked alone is given its whole time: nothing else could answer for it');
  t.mock.timers.tick(250); await flush(2);
  const e = await p;
  assert.equal(e.name, 'TimeoutError');
  assert.match(e.message, /no answer in 20 s/);
  assert.equal(n, 4, 'asked, and asked again three times');
});

test('all the asks of one read are given its time together: one that goes out late does not run past it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let n = 0, done = false;
  const p = ask('https://late-h.example/', 'eth_blockNumber', [], { fetchImpl: () => { n++; return never(); } }).then(() => null, (e) => e).finally(() => { done = true; });
  await flush();
  t.mock.timers.tick(1499); await flush();
  t.mock.timers.tick(700); await flush();   // the second ask goes out 699 ms after it was due (a page busy with something else)
  assert.equal(n, 2);
  t.mock.timers.tick(HEAVY_MS - 2199 - 1); await flush();
  assert.equal(done, false);
  t.mock.timers.tick(1); await flush();
  assert.equal(done, true, 'given up on when the read\'s time is up, not 699 ms later');
  assert.equal((await p).name, 'TimeoutError');
});

test('a read that can do without an endpoint gives up on it after LIGHT_MS, and sooner on one that keeps answering nothing, until it answers again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let dead = true;
  const fetchImpl = () => (dead ? never() : Promise.resolve(reply(answer(1, '0x1'))));
  const url = 'https://stall-d.example/';
  const runOut = async (ms) => {
    let done = false;
    const p = ask(url, 'eth_blockNumber', [], { fetchImpl, enough: () => true }).then(() => null, (e) => e).finally(() => { done = true; });
    await flush();
    let waited = 0;
    while (!done && waited < 30000) { t.mock.timers.tick(250); waited += 250; await flush(2); }
    assert.equal((await p)?.name, 'TimeoutError');
    assert.equal(waited, ms);
  };
  await runOut(LIGHT_MS); await runOut(LIGHT_MS);
  await runOut(2500);
  dead = false;
  assert.equal(await ask(url, 'eth_blockNumber', [], { fetchImpl }), '0x1');
  dead = true;
  await runOut(LIGHT_MS);
});

test('a list of endpoints: a silent one does not hold the read, the next is asked as well', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  const fetchImpl = (u) => { asked.push(new URL(u).host); return u.includes('quiet') ? never() : Promise.resolve(reply(answer(1, '0x7'))); };
  const rpc = jsonRpc(['https://quiet-e.example/', 'https://good-e.example/'], { fetchImpl });
  const p = rpc('eth_call', call('0x01'));
  await flush();
  assert.deepEqual(asked, ['quiet-e.example']);
  t.mock.timers.tick(2400); await flush();
  assert.ok(!asked.includes('good-e.example'));
  t.mock.timers.tick(200); await flush();
  assert.equal(await p, '0x7');
  assert.ok(asked.includes('good-e.example'));
});

test('reads asked of one endpoint in one instant go out as one request, each answered by its id', async () => {
  const posts = [], url = 'https://batch-a.example/', fetchImpl = echo(posts);
  const got = await Promise.all(['0x01', '0x02', '0x03'].map((d) => ask(url, 'eth_call', call(d), { fetchImpl })));
  assert.deepEqual(got, ['0x01', '0x02', '0x03'], 'whatever order the endpoint answers in');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].length, 3);
  await ask(url, 'eth_call', call('0x04'), { fetchImpl });
  assert.ok(!Array.isArray(posts[1]), 'a lone read goes out as a plain request');
  // other endpoints, and what is not a read, are not put in with them; more than ten make a second request
  posts.length = 0;
  await Promise.all([...Array.from({ length: 13 }, (_, i) => ask(url, 'eth_call', call('0x' + (i + 16).toString(16)), { fetchImpl })), ask('https://batch-a2.example/', 'eth_call', call('0x05'), { fetchImpl }),
    ask(url, 'eth_getLogs', [{ data: '0x06' }], { fetchImpl })]);
  assert.deepEqual(posts.map((b) => (Array.isArray(b) ? b.length : b.method)).sort(), [10, 3, 'eth_call', 'eth_getLogs'].sort());
});

test('in a batch a contract\'s refusal keeps what it carried, and the other reads are answered', async () => {
  const fetchImpl = async (u, init) => {
    const b = JSON.parse(init.body);
    const one = (c) => (c.params[0].data === '0xbad' ? { jsonrpc: '2.0', id: c.id, error: { code: 3, message: 'execution reverted', data: '0xf6596278' } } : answer(c.id, c.params[0].data));
    return reply(Array.isArray(b) ? b.map(one) : one(b));
  };
  const url = 'https://batch-b.example/';
  const [a, bad, c] = await Promise.allSettled([ask(url, 'eth_call', call('0x01'), { fetchImpl }), ask(url, 'eth_call', call('0xbad'), { fetchImpl }), ask(url, 'eth_call', call('0x03'), { fetchImpl })]);
  assert.equal(a.value, '0x01'); assert.equal(c.value, '0x03');
  assert.equal(bad.reason.rpc.data, '0xf6596278');
  // through a list of endpoints the refusal's data is still on the error thrown
  const rpc = jsonRpc([url], { fetchImpl });
  const [, e] = await Promise.allSettled([rpc('eth_call', call('0x01')), rpc('eth_call', call('0xbad'))]);
  assert.equal(e.reason.data, '0xf6596278');
});

test('an endpoint that will not take a batch is asked call by call, and from then on always is', async () => {
  for (const [name, refuse] of [
    ['every entry refused (a plan that allows three)', (b) => reply(b.map((c) => ({ jsonrpc: '2.0', id: c.id, error: { code: 500, message: 'Batch of more than 3 requests are not allowed on free plan' } })))],
    ['one error for the lot', () => reply({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'batch requests are not supported' } })],
    ['an HTTP refusal', () => reply({}, 400)],
    ['an answer that is not JSON', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } })],
  ]) {
    const posts = [], url = `https://nobatch-${posts.length}${name.length}.example/`;
    const fetchImpl = async (u, init) => { const b = JSON.parse(init.body); posts.push(b); return Array.isArray(b) ? refuse(b) : reply(answer(b.id, b.params[0].data)); };
    assert.deepEqual(await Promise.all(['0x01', '0x02', '0x03', '0x04'].map((d) => ask(url, 'eth_call', call(d), { fetchImpl }))), ['0x01', '0x02', '0x03', '0x04'], name);
    assert.equal(posts.filter(Array.isArray).length, 1, name);
    assert.deepEqual(await Promise.all(['0x05', '0x06'].map((d) => ask(url, 'eth_call', call(d), { fetchImpl }))), ['0x05', '0x06'], name);
    assert.equal(posts.filter(Array.isArray).length, 1, `${name}: not offered a batch again`);
  }
});

test('an endpoint that never answered a batch and leaves one unanswered is asked call by call from then on', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const posts = [], url = 'https://nobatch-quiet.example/';
  const fetchImpl = (u, init) => { const b = JSON.parse(init.body); posts.push(b); return Array.isArray(b) ? never() : Promise.resolve(reply(answer(b.id, b.params[0].data))); };
  const first = Promise.allSettled(['0x01', '0x02'].map((d) => ask(url, 'eth_call', call(d), { fetchImpl })));
  await flush();
  for (let at = 0; at < HEAVY_MS; at += 250) { t.mock.timers.tick(250); await flush(2); }
  assert.deepEqual((await first).map((x) => x.reason?.name), ['TimeoutError', 'TimeoutError']);
  const n = posts.length;
  assert.deepEqual(await Promise.all(['0x03', '0x04'].map((d) => ask(url, 'eth_call', call(d), { fetchImpl }))), ['0x03', '0x04']);
  assert.ok(posts.slice(n).every((b) => !Array.isArray(b)));
});

test('an entry the endpoint leaves out, or refuses for a reason of its own, is asked alone; a busy endpoint is not asked more', async () => {
  const posts = [], url = 'https://batch-c.example/';
  const fetchImpl = async (u, init) => {
    const b = JSON.parse(init.body); posts.push(b);
    if (!Array.isArray(b)) return reply(answer(b.id, b.params[0].data));
    return reply(b.flatMap((c) => (c.params[0].data === '0x02' ? [] : c.params[0].data === '0x03' ? [{ jsonrpc: '2.0', id: c.id, error: { code: -32005, message: 'rate limit exceeded' } }] : [answer(String(c.id), c.params[0].data)])));
  };
  assert.deepEqual(await Promise.all(['0x01', '0x02', '0x03'].map((d) => ask(url, 'eth_call', call(d), { fetchImpl }))), ['0x01', '0x02', '0x03']);
  assert.deepEqual(posts.map((b) => (Array.isArray(b) ? 'batch' : b.params[0].data)), ['batch', '0x02', '0x03']);
  posts.length = 0;
  await Promise.all(['0x04', '0x05'].map((d) => ask(url, 'eth_call', call(d), { fetchImpl })));
  assert.ok(Array.isArray(posts[0]), 'still offered a batch');
  // 429 from an endpoint that has answered batches: every read of the batch fails, and nothing more is sent
  let busyNow = false, n = 0;
  const sometimes = async (u, init) => { n++; const b = JSON.parse(init.body); return busyNow ? reply({}, 429) : reply(Array.isArray(b) ? b.map((c) => answer(c.id, c.params[0].data)) : answer(b.id, b.params[0].data)); };
  const two = () => Promise.allSettled(['0x01', '0x02'].map((d) => ask('https://batch-busy.example/', 'eth_call', call(d), { fetchImpl: sometimes })));
  await two(); busyNow = true; n = 0;
  assert.deepEqual((await two()).map((x) => x.reason?.message), ['http 429', 'http 429']);
  assert.equal(n, 1);
});

test('an endpoint that fails on its first batch (busy, or a fetch that throws) is tried call by call once; one that answers then is not set aside', async () => {
  // a fetch that throws a TypeError on a list: taken for unreachable, unless call by call it answers
  const posts = [], url = 'https://picky-g.example/';
  const picky = async (u, init) => { const b = JSON.parse(init.body); posts.push(b); if (Array.isArray(b)) throw new TypeError('Failed to fetch'); return reply(answer(b.id, b.params[0].data)); };
  assert.deepEqual(await Promise.all(['0x01', '0x02'].map((d) => ask(url, 'eth_call', call(d), { fetchImpl: picky }))), ['0x01', '0x02']);
  const rpc = jsonRpc(['https://other-g.example/', url], { fetchImpl: async (u, init) => (u === url ? picky(u, init) : reply({}, 500)) });
  assert.equal(await rpc('eth_call', call('0x03')), '0x03', 'still asked: it was not set aside');
  // one that is down for good: call by call is tried once, not at every batch
  let n = 0;
  const down = async () => { n++; return reply({}, 503); };
  const two = () => Promise.allSettled(['0x01', '0x02'].map((d) => ask('https://down-g.example/', 'eth_call', call(d), { fetchImpl: down })));
  assert.deepEqual((await two()).map((x) => x.reason?.message), ['http 503', 'http 503']);
  assert.equal(n, 3, 'the batch, then each call once');
  n = 0; await two();
  assert.equal(n, 1, 'from then on the batch alone');
});

// ---- endpoints that are slow: given up on early only when the read has two other answers ----
// `net(delays)`: each host answers every request after its own delay in ms (null: never); `posts` counts the requests each host was sent
const net = (t, delays) => {
  const posts = new Map();
  const fetchImpl = (u, init) => {
    const host = new URL(u).host, b = JSON.parse(init.body), ms = delays[host];
    posts.set(host, (posts.get(host) || 0) + 1);
    if (ms == null) return never();
    const body = Array.isArray(b) ? b.map((c) => answer(c.id, '0x2a')) : answer(b.id, '0x2a');
    return new Promise((ok) => setTimeout(() => ok(reply(body)), ms));
  };
  // -> how long (in mock ms, to 250) a read took, and what it gave
  const timed = async (start, most = 40000) => {
    let out, done = false; const p = start().then((v) => { out = v; done = true; }, (e) => { out = e; done = true; });
    await flush();
    let waited = 0;
    while (!done && waited < most) { t.mock.timers.tick(250); waited += 250; await flush(3); }
    await p;
    return { waited, out };
  };
  return { fetchImpl, posts, timed };
};

test('when every endpoint is slow, a read waits for them: slow is not failed, and a slow endpoint is not asked the same thing four times over', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const urls = ['https://slow1-s.example/', 'https://slow2-s.example/', 'https://slow3-s.example/'], trusted = new Set(urls);
  const { fetchImpl, posts, timed } = net(t, { 'slow1-s.example': 12000, 'slow2-s.example': 12000, 'slow3-s.example': 12000 });
  const first = await timed(() => backedRead(urls, trusted, 'eth_call', call('0x01'), { fetchImpl }));
  assert.deepEqual(first.out, ['0x2a', '0x2a', '0x2a'], 'every answer is in');
  assert.equal(first.waited, 12000, 'as soon as they answered, well past the time a quick endpoint is given');
  // the second read knows these endpoints take 12 s: each is asked once
  for (const k of posts.keys()) posts.set(k, 0);
  const second = await timed(() => backedRead(urls, trusted, 'eth_call', call('0x02'), { fetchImpl }));
  assert.deepEqual(second.out, ['0x2a', '0x2a', '0x2a']);
  assert.deepEqual([...posts.values()], [1, 1, 1], 'one request each');
  // and the same through the other readers
  const each = await timed(() => readEach(urls, 'eth_call', call('0x03'), { fetchImpl }));
  assert.deepEqual(each.out.map((x) => x.result), ['0x2a', '0x2a', '0x2a']);
  const agreed = await timed(() => agreedRead(urls, 2, 'eth_call', call('0x04'), { fetchImpl }));
  assert.equal(agreed.out, '0x2a');
});

test('two endpoints answered: one that says nothing is given up on LIGHT_MS after the second of them, and 2.5 s after it once it has done so twice', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const urls = ['https://fast1-t.example/', 'https://fast2-t.example/', 'https://dead-t.example/'], trusted = new Set(urls);
  const { fetchImpl, timed } = net(t, { 'fast1-t.example': 100, 'fast2-t.example': 200, 'dead-t.example': null });
  const first = await timed(() => backedRead(urls, trusted, 'eth_call', call('0x01'), { fetchImpl }));
  assert.deepEqual(first.out, ['0x2a', '0x2a', null]);
  assert.equal(first.waited, LIGHT_MS + 250, 'the second answer came at 0.2 s (the test counts in quarter seconds)');
  // (its first ask is still out, and runs out at 20 s: the second time it has answered nothing)
  for (let at = 0; at < HEAVY_MS; at += 250) { t.mock.timers.tick(250); await flush(2); }
  const second = await timed(() => backedRead(urls, trusted, 'eth_call', call('0x02'), { fetchImpl }));
  assert.deepEqual(second.out, ['0x2a', '0x2a', null]);
  assert.equal(second.waited, 2750);
  const cross = await timed(() => crossRead(urls, 'eth_call', call('0x03'), { fetchImpl }));
  assert.deepEqual([cross.out.agree, cross.out.failed, cross.waited], [2, ['dead-t.example'], 2750]);
});

test('an endpoint slower than two others is given LIGHT_MS from the second answer, so a third answer that is only a little late still counts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const urls = ['https://fast-u.example/', 'https://slowa-u.example/', 'https://slowb-u.example/'], trusted = new Set(urls);
  const { fetchImpl, timed } = net(t, { 'fast-u.example': 100, 'slowa-u.example': 12000, 'slowb-u.example': 15000 });
  const read = await timed(() => backedRead(urls, trusted, 'eth_call', call('0x01'), { fetchImpl }));
  // the second answer came at 12 s, so the third endpoint has until 20 s: its answer at 15 s is taken (it is what breaks a tie between the first two)
  assert.deepEqual(read.out, ['0x2a', '0x2a', '0x2a']);
  assert.equal(read.waited, 15000);
  // one that takes longer than that is given up on: 8 s after the second answer
  const late = ['https://fast-u.example/', 'https://slowd-u.example/', 'https://slowe-u.example/'];
  const { fetchImpl: f1, timed: timed1 } = net(t, { 'fast-u.example': 100, 'slowd-u.example': 3000, 'slowe-u.example': 15000 });
  const cut = await timed1(() => backedRead(late, new Set(late), 'eth_call', call('0x05'), { fetchImpl: f1 }));
  assert.deepEqual(cut.out, ['0x2a', '0x2a', null]);
  assert.equal(cut.waited, 11000);
  // a read that needs two alike, with one quick endpoint, one slow and one silent: the slow one is waited for, and makes the two
  const three = ['https://fast-u.example/', 'https://slowc-u.example/', 'https://dead-u.example/'];
  const { fetchImpl: f2, timed: timed2 } = net(t, { 'fast-u.example': 100, 'slowc-u.example': 12000, 'dead-u.example': null });
  const agreed = await timed2(() => agreedRead(three, 2, 'eth_call', call('0x02'), { fetchImpl: f2 }));
  assert.equal(agreed.out, '0x2a');
  assert.equal(agreed.waited, 20000, 'the silent one is waited for to the end of its own time: 8 s after the second answer would be as long');
});

test('early and roll: an ask with no read behind it is left alone; a read counts the other endpoints, never the one asked', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = never();
  assert.equal(early('https://lone-v.example/', p, 1000), p);
  const heard = roll(3);
  assert.equal(heard.enough(0)(), false);
  heard.said(0); heard.said(1);
  assert.deepEqual([heard.enough(0)(), heard.enough(1)(), typeof heard.enough(2)()], [false, false, 'number'], 'its own answer is not one of the two; the others give the moment the second came');
  heard.said(2);
  assert.deepEqual([typeof heard.enough(0)(), typeof heard.enough(1)()], ['number', 'number']);
  assert.equal(roll(4, 3).enough(3)(), false);
  // a caller whose `enough` throws is waited for as if it had said no
  let done = false;
  early('https://lone-v.example/', never(), 1000, () => { throw new Error('mine'); }).then(() => {}, () => { done = true; });
  t.mock.timers.tick(5000); await flush();
  assert.equal(done, false);
});

test('a read that has its answer asks nothing more of an endpoint it no longer waits for', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  // two of the page's own endpoints answer; one only the registry lists says nothing: it is not waited for, and before it was still asked three times more
  const urls = ['https://own1-w.example/', 'https://own2-w.example/', 'https://reg-w.example/'], trusted = new Set(urls.slice(0, 2));
  const posts = new Map(), stopped = [];
  const fetchImpl = (u, init) => {
    const host = new URL(u).host, b = JSON.parse(init.body);
    posts.set(host, (posts.get(host) || 0) + 1);
    if (host === 'reg-w.example') { init.signal?.addEventListener('abort', () => stopped.push(host)); return never(); }
    return new Promise((ok) => setTimeout(() => ok(reply(answer(b.id, '0x2a'))), 100));
  };
  let out = null;
  backedRead(urls, trusted, 'eth_call', call('0x01'), { fetchImpl }).then((v) => { out = v; });
  await flush();
  t.mock.timers.tick(100); await flush(3);
  assert.deepEqual(out, ['0x2a', '0x2a', null], 'answered by the two that count');
  assert.deepEqual(stopped, ['reg-w.example'], 'the request still out is stopped');
  for (let at = 0; at < 10000; at += 250) { t.mock.timers.tick(250); await flush(2); }
  assert.equal(posts.get('reg-w.example'), 1, 'and it is not asked again');
  // being stopped says nothing about the endpoint: it is asked the next read as any other, and its answer is taken
  let again = null;
  const fetch2 = (u, init) => { const b = JSON.parse(init.body); return new Promise((ok) => setTimeout(() => ok(reply(answer(b.id, '0x2a'))), new URL(u).host === 'reg-w.example' ? 50 : 100)); };
  backedRead(urls, trusted, 'eth_call', call('0x02'), { fetchImpl: fetch2 }).then((v) => { again = v; });
  await flush();
  t.mock.timers.tick(100); await flush(3);
  assert.deepEqual(again, ['0x2a', '0x2a', '0x2a']);

  // a list read by the first answer: the first endpoint says nothing, the next is asked after 2.5 s and answers, and the first is asked nothing more
  const list = ['https://mute-w.example/', 'https://next-w.example/'], asked = new Map();
  const fetch3 = (u, init) => { const host = new URL(u).host, b = JSON.parse(init.body); asked.set(host, (asked.get(host) || 0) + 1); return host === 'mute-w.example' ? never() : Promise.resolve(reply(answer(b.id, '0x2a'))); };
  let got = null;
  jsonRpc(() => list, { fetchImpl: fetch3 })('eth_call', call('0x03')).then((v) => { got = v; });
  await flush();
  for (let at = 0; at < 2500; at += 250) { t.mock.timers.tick(250); await flush(2); }
  assert.equal(got, '0x2a');
  const before = asked.get('mute-w.example');
  for (let at = 0; at < 10000; at += 250) { t.mock.timers.tick(250); await flush(2); }
  assert.equal(asked.get('mute-w.example'), before, 'no further ask of the endpoint that said nothing');
});

test('reads sent to an endpoint as one request are stopped only when none of them is waited for any more', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const url = 'https://both-x.example/', stops = [];
  let bodies = 0;
  const fetchImpl = (_u, init) => { bodies++; init.signal?.addEventListener('abort', () => stops.push(bodies)); return never(); };
  const a = new AbortController(), b = new AbortController();
  const one = ask(url, 'eth_call', call('0x01'), { fetchImpl, signal: a.signal }).then(() => 'answered', (e) => e.name);
  const two = ask(url, 'eth_call', call('0x02'), { fetchImpl, signal: b.signal }).then(() => 'answered', (e) => e.name);
  await flush();
  assert.equal(bodies, 1, 'one request carries both');
  a.abort(); await flush();
  assert.deepEqual(stops, [], 'the other read still waits for it');
  b.abort(); await flush();
  assert.equal(stops.length, 1);
  assert.deepEqual(await Promise.all([one, two]), ['AbortError', 'AbortError']);
  // and one of them asked with no signal is never stopped by the other's
  const c = new AbortController();
  ask(url, 'eth_call', call('0x03'), { fetchImpl, signal: c.signal }).catch(() => {});
  ask(url, 'eth_call', call('0x04'), { fetchImpl }).catch(() => {});
  await flush();
  c.abort(); await flush();
  assert.equal(stops.length, 1, 'still out');
});

test('hedged: the first answer wins, later runs are stopped, and it fails only when nothing is still out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stopped = [];
  const p = hedged((signal, n) => new Promise((ok, no) => { signal.addEventListener('abort', () => stopped.push(n)); if (n === 1) no(new Error('refused')); if (n === 2) ok('third'); }), [100, 200]);
  await flush(); t.mock.timers.tick(100); await flush();
  t.mock.timers.tick(100); await flush();
  assert.equal(await p, 'third', 'a run that fails while another is out does not end it');
  assert.deepEqual(stopped.sort(), [0, 1, 2]);
  let runs = 0;
  await assert.rejects(hedged(async () => { runs++; throw new Error('no'); }, [100, 200]), /no/);
  t.mock.timers.tick(500); await flush();
  assert.equal(runs, 1, 'not run again after it failed outright');
});

test('the registry\'s endpoints are waited for only while their answer can still count; the page\'s own always are', async () => {
  const urls = ['https://own1-f.example/', 'https://own2-f.example/', 'https://reg1-f.example/', 'https://reg2-f.example/'], trusted = new Set(urls.slice(0, 2));
  const X = '0x' + '11'.repeat(32), Y = '0x' + '22'.repeat(32);
  // each endpoint answers when its gate is opened; `open(host, value)` (null: it fails)
  const run = () => {
    const gates = new Map();
    const fetchImpl = (u, init) => new Promise((ok) => gates.set(new URL(u).host, (v) => ok(v == null ? reply({}, 503) : reply(answer(JSON.parse(init.body).id, v)))));
    let out; const p = backedRead(urls, trusted, 'eth_call', call('0x01'), { fetchImpl }).then((v) => { out = v; return v; });
    return { p, open: async (host, v) => { gates.get(`${host}-f.example`)(v); await flush(); }, get out() { return out; } };
  };
  // both of the page's own agree: the registry's are not waited for
  let r = run(); await flush();
  await r.open('own1', X); assert.equal(r.out, undefined, 'the second of its own is waited for');
  await r.open('own2', X); assert.deepEqual(r.out, [X, X, null, null]);
  // the page's own disagree: nothing the registry's say counts, so they are not waited for
  r = run(); await flush();
  await r.open('reg1', X); await r.open('own1', X); await r.open('own2', Y);
  assert.deepEqual(r.out, onlyBacking(urls, trusted, [X, Y, X, null]));
  assert.deepEqual(r.out, [X, Y, null, null]);
  // one of its own failed: a registry endpoint that backs the other is waited for, and one that says otherwise is not counted
  r = run(); await flush();
  await r.open('own1', X); await r.open('own2', null);
  assert.equal(r.out, undefined, 'one answer is not two');
  await r.open('reg1', Y); assert.equal(r.out, undefined);
  await r.open('reg2', X); assert.deepEqual(r.out, [X, null, null, X]);
  // none of its own answered: the registry's alone are nothing
  r = run(); await flush();
  await r.open('reg1', X); await r.open('reg2', X); await r.open('own1', null); await r.open('own2', null);
  assert.deepEqual(r.out, [null, null, null, null]);
  // one of its own answered and the registry's never back it: every endpoint is waited for
  r = run(); await flush();
  await r.open('own1', X); await r.open('own2', null); await r.open('reg1', null);
  assert.equal(r.out, undefined);
  await r.open('reg2', Y); assert.deepEqual(r.out, [X, null, null, null]);
});
