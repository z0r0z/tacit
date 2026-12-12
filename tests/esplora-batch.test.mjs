// The wallet's own Bitcoin reads in few requests (dapp/esplora-batch.js, dapp/esplora-route.js esploraBatchRead): reads asked together go out as one batch, a read alone goes as a plain read,
// the same path asked twice is one read, a road that fails fails every read waiting on it and nothing is sent in the open, and an answer is only ever the one the API gave.
//
// Run: node tests/esplora-batch.test.mjs
import assert from 'node:assert/strict';
import { makeEsploraBatcher } from '../dapp/esplora-batch.js';
import { esploraBatchRead, esploraTacRead } from '../dapp/esplora-route.js';
import { ROUTE, ESPLORA_DOWN } from '../dapp/private-route.js';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tx = (i) => `/tx/${i.toString(16).padStart(64, '0')}`;

// a stand-in for the API: records each request, answers a batch entry by entry as worker handleChainMainBatch does
const mk = (o = {}) => {
  const log = { gets: [], posts: [] };
  const answer = o.answer || ((path) => ({ status: 200, body: { path } }));
  const post = async (body) => {
    const sent = JSON.parse(body);
    log.posts.push(sent.paths);
    if (o.post) return o.post(sent, log);
    return J(sent.paths.map((p) => answer(p.slice('/chain/main'.length))));
  };
  const get = async (path) => { log.gets.push(path); if (o.get) return o.get(path); const a = answer(path); const r = J(a.body, a.status); return a.retry ? new Response(r.body, { status: a.status, headers: { 'content-type': 'application/json', 'retry-after': String(a.retry) } }) : r; };
  const b = makeEsploraBatcher({ post, get, windowMs: 2, sleep: async () => {}, ...(o.opts || {}) });
  return { b, log };
};

await check('reads asked together are one batch, each answered by its own path, in whatever order they came back', async () => {
  const { b, log } = mk();
  const rs = await Promise.all([1, 2, 3, 4, 5].map((i) => b.read(tx(i))));
  assert.equal(log.posts.length, 1);
  assert.deepEqual(log.posts[0], [1, 2, 3, 4, 5].map((i) => `/chain/main${tx(i)}`));
  assert.equal(log.gets.length, 0);
  for (const [i, r] of rs.entries()) { assert.equal(r.status, 200); assert.equal((await r.json()).path, tx(i + 1)); }
});

await check('a read alone is a plain read, not a batch of one', async () => {
  const { b, log } = mk();
  const r = await b.read(tx(9));
  assert.deepEqual(log.gets, [tx(9)]); assert.equal(log.posts.length, 0);
  assert.equal((await r.json()).path, tx(9));
});

await check('more than 40 reads are several batches of at most 40, and a few go at a time', async () => {
  let live = 0, peak = 0;
  const { b, log } = mk({ post: async (sent) => { live++; peak = Math.max(peak, live); await sleep(15); live--; return J(sent.paths.map((p) => ({ status: 200, body: { p } }))); } });
  const rs = await Promise.all(Array.from({ length: 130 }, (_, i) => b.read(tx(i))));
  assert.equal(rs.length, 130);
  assert.ok(log.posts.every((p) => p.length <= 40) && log.posts.reduce((a, p) => a + p.length, 0) === 130, log.posts.map((p) => p.length).join());
  assert.ok(log.posts.length >= 4 && peak <= 3, `batches ${log.posts.length}, peak ${peak}`);
});

await check('the body stays under its size cap whatever the paths are', async () => {
  const { b, log } = mk({ opts: { maxBodyBytes: 600 } });
  await Promise.all(Array.from({ length: 12 }, (_, i) => b.read(tx(i))));
  assert.ok(log.posts.length > 1);
  for (const p of log.posts) assert.ok(JSON.stringify({ paths: p }).length <= 600, String(JSON.stringify({ paths: p }).length));
});

await check('the same path asked twice is one read, and each asker gets its own answer to read', async () => {
  const { b, log } = mk();
  const [a, c, d] = await Promise.all([b.read(tx(1)), b.read(tx(1)), b.read(tx(2))]);
  assert.deepEqual(log.posts[0], [`/chain/main${tx(1)}`, `/chain/main${tx(2)}`]);
  assert.equal((await a.json()).path, tx(1)); assert.equal((await c.json()).path, tx(1), 'a second reader of one body');
  assert.equal(d.status, 200);
});

await check('a 404 is a 404, a 5xx a 5xx and a 429 keeps its wait: nothing is turned into an answer it was not', async () => {
  const answers = { [tx(1)]: { status: 404, body: { error: 'Transaction not found' } }, [tx(2)]: { status: 503, body: { error: 'down' } }, [tx(3)]: { status: 429, body: { error: 'busy' }, retry: 7 }, [tx(4)]: { status: 200, body: '0200abcd' } };
  const { b } = mk({ answer: (p) => answers[p] });
  const [a, c, d, e] = await Promise.all([1, 2, 3, 4].map((i) => b.read(tx(i))));
  assert.equal(a.status, 404); assert.equal((await a.json()).error, 'Transaction not found');
  assert.equal(c.status, 503); assert.ok(!c.ok);
  assert.equal(d.status, 429); assert.equal(d.headers.get('retry-after'), '7');
  assert.equal(e.status, 200); assert.equal(await e.text(), '0200abcd', 'a text answer stays text');
});

await check('a road that fails fails every read waiting on it, with the error it gave, and nothing else is asked', async () => {
  const { b, log } = mk({ post: async () => { throw new Error(ESPLORA_DOWN); }, get: async () => { throw new Error(ESPLORA_DOWN); } });
  const rs = await Promise.allSettled([1, 2, 3].map((i) => b.read(tx(i))).concat(b.read(tx(1))));
  assert.ok(rs.every((r) => r.status === 'rejected' && r.reason.message === ESPLORA_DOWN), JSON.stringify(rs.map((r) => r.status)));
  assert.equal(log.posts.length, 1);
  const alone = await Promise.allSettled([b.read(tx(70))]);
  assert.equal(alone[0].status, 'rejected');
});

await check('a failed batch does not poison the next: a later read is asked afresh', async () => {
  let down = true;
  const { b } = mk({ post: async (sent) => { if (down) throw new Error(ESPLORA_DOWN); return J(sent.paths.map((p) => ({ status: 200, body: { p } }))); } });
  await assert.rejects(Promise.all([b.read(tx(1)), b.read(tx(2))]));
  down = false;
  const rs = await Promise.all([b.read(tx(1)), b.read(tx(2))]);
  assert.ok(rs.every((r) => r.status === 200));
});

await check('an answer that cannot be trusted (not a list, the wrong length, a bad status) fails the reads, never answers them', async () => {
  for (const bad of [() => J({ not: 'a list' }), () => J([{ status: 200, body: 1 }]), () => J([{ status: 200, body: 1 }, { status: 999, body: 2 }]), () => J([null, { status: 200, body: 1 }]), () => new Response('not json', { status: 200 })]) {
    const { b } = mk({ post: async () => bad() });
    const rs = await Promise.allSettled([b.read(tx(1)), b.read(tx(2))]);
    assert.ok(rs.some((r) => r.status === 'rejected'), 'a bad answer is not passed on as one');
    for (const r of rs) if (r.status === 'fulfilled') assert.equal(r.value.status, 200);
  }
  const { b } = mk({ post: async () => J({ error: 'x' }, 400) });
  const rs = await Promise.allSettled([b.read(tx(1)), b.read(tx(2))]);
  assert.ok(rs.every((r) => r.status === 'rejected' && r.reason.status === 400));
  const { b: b2 } = mk({ post: async () => J({ error: 'x' }, 429) });
  const r2 = await Promise.allSettled([b2.read(tx(1)), b2.read(tx(2))]);
  assert.ok(r2.every((r) => r.status === 'rejected' && /rate limited/.test(r.reason.message)));
});

await check('an answer marked "alone" is asked again by itself, as a plain read', async () => {
  const { b, log } = mk({ post: async (sent) => J(sent.paths.map((p, i) => (i === 1 ? { status: 413, alone: true, body: { error: 'too large to share a batch' } } : { status: 200, body: { p } }))), get: async (path) => J({ alone: path }) });
  const [a, c] = await Promise.all([b.read(tx(1)), b.read(tx(2))]);
  assert.equal(a.status, 200); assert.deepEqual(await c.json(), { alone: tx(2) });
  assert.deepEqual(log.gets, [tx(2)]);
});

await check('reads are paced to the API\'s allowance, a burst then a steady rate', async () => {
  const waits = [];
  let t = 0;
  const { b } = mk({ opts: { burst: 40, perSec: 10, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } } });
  await Promise.all(Array.from({ length: 40 }, (_, i) => b.read(tx(i))));
  assert.equal(waits.length, 0, 'the first 40 are the burst');
  await Promise.all(Array.from({ length: 40 }, (_, i) => b.read(tx(100 + i))));
  assert.ok(waits.length >= 1 && waits.reduce((a, x) => a + x, 0) >= 3900, `waited ${waits.join()}`);
});

await check('the default pacing is under the door\'s allowance of 300 then 4 a second', async () => {
  const waits = []; let t = 0;
  const post = async (body) => J(JSON.parse(body).paths.map((p) => ({ status: 200, body: { p } })));
  const b = makeEsploraBatcher({ post, get: async () => J({}), windowMs: 1, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } });
  // 40 reads a batch: the burst is 240, so 6 batches go at once; 240 more reads then wait for the steady rate
  await Promise.all(Array.from({ length: 240 }, (_, i) => b.read(tx(i))));
  assert.equal(waits.length, 0, 'the burst is under 300');
  const t0 = t;
  await Promise.all(Array.from({ length: 240 }, (_, i) => b.read(tx(1000 + i))));
  const secs = (t - t0) / 1000;
  assert.ok(240 / secs < 4, `sustained ${(240 / secs).toFixed(2)} a second`);
  assert.ok(240 / secs > 2.5, `not slower than it needs to be: ${(240 / secs).toFixed(2)} a second`);
});

await check('a read answered 429 is asked again after its wait, with the others held, and ends answered', async () => {
  let t = 0; const posts = [], gets = [];
  const post = async (body) => {
    const paths = JSON.parse(body).paths; posts.push({ at: t, paths });
    return J(paths.map((p) => (p.endsWith(tx(2)) ? { status: 429, body: { error: 'busy' }, retry: 5 } : { status: 200, body: { p } })));
  };
  const get = async (path) => { gets.push({ at: t, path }); return gets.length < 2 ? new Response('busy', { status: 429, headers: { 'retry-after': '5' } }) : J({ p: path }); };
  const b = makeEsploraBatcher({ post, get, windowMs: 1, now: () => t, sleep: async (ms) => { t += ms; } });
  const rs = await Promise.all([1, 2, 3].map((i) => b.read(tx(i))));
  assert.ok(rs.every((r) => r.status === 200), rs.map((r) => r.status).join());
  assert.equal((await rs[1].json()).p, tx(2));
  assert.equal(posts.length, 1); assert.equal(gets.length, 2, 'asked again, and again after the second refusal');
  assert.ok(gets[0].at - posts[0].at >= 5000 && gets[1].at - gets[0].at >= 5000, 'each time after the 5 seconds it named');
});

await check('a batch whose entries were all refused with 429 is asked again as one batch, after the wait', async () => {
  let t = 0; const posts = [];
  const post = async (body) => {
    const paths = JSON.parse(body).paths; posts.push({ at: t, paths });
    return J(paths.map((p) => (posts.length === 1 ? { status: 429, body: {}, retry: 6 } : { status: 200, body: { p } })));
  };
  const b = makeEsploraBatcher({ post, get: async () => J({}), windowMs: 1, now: () => t, sleep: async (ms) => { t += ms; } });
  const first = Promise.all([b.read(tx(1)), b.read(tx(2))]);
  const rs = await first;
  assert.ok(rs.every((r) => r.status === 200));
  assert.equal(posts.length, 2); assert.ok(posts[1].at - posts[0].at >= 6000, `${posts[1].at - posts[0].at}`);
  assert.deepEqual(posts[1].paths, posts[0].paths);
});

await check('a read still refused after its tries is answered with the 429 and its wait', async () => {
  let t = 0, asked = 0;
  const post = async (body) => J(JSON.parse(body).paths.map(() => { asked++; return { status: 429, body: { error: 'busy' }, retry: 4 }; }));
  const b = makeEsploraBatcher({ post, get: async () => { asked++; return J({ error: 'busy' }, 429); }, windowMs: 1, now: () => t, sleep: async (ms) => { t += ms; } });
  const [a, c] = await Promise.all([b.read(tx(1)), b.read(tx(2))]);
  assert.equal(a.status, 429); assert.equal(c.status, 429); assert.equal(a.headers.get('retry-after'), '4');
  assert.ok(asked <= 6 && asked >= 4, `asked ${asked}`);
  assert.ok(t >= 8000 && t <= 70000, `waited ${t}`);
});

await check('a plain read answered 429 is asked again too', async () => {
  let t = 0, n429 = 1;
  const b = makeEsploraBatcher({ post: async () => J([]), get: async () => (n429-- > 0 ? new Response('busy', { status: 429, headers: { 'retry-after': '3' } }) : J({ ok: 1 })), windowMs: 1, now: () => t, sleep: async (ms) => { t += ms; } });
  const r = await b.read(tx(1));
  assert.equal(r.status, 200); assert.ok(t >= 3000);
});

await check('through the page\'s route: a road that does not answer is ESPLORA_DOWN, and nothing is read in the open', async () => {
  // the sealed module cannot load here (its page-absolute address): a road that does not answer
  const opened = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => { opened.push(String(u)); return new Response('[]'); };
  try {
    const rs = await Promise.allSettled([esploraBatchRead(tx(1)), esploraBatchRead(tx(2)), esploraBatchRead(tx(3))]);
    assert.ok(rs.every((r) => r.status === 'rejected' && r.reason.message === ESPLORA_DOWN), JSON.stringify(rs.map((r) => r.reason?.message)));
    assert.equal(esploraBatchRead('/blocks/tip/height'), null, 'a read that names no one is not the route\'s');
    assert.equal(esploraBatchRead(`/tx/${'cd'.repeat(32)}/raw`), null);
    assert.equal(esploraBatchRead(`${tx(1).toUpperCase()}`), null, 'the list is lowercase hex');
    await assert.rejects(esploraTacRead(`${ROUTE.api.url}/chain/tac/ancestry?network=mainnet`, { method: 'POST', body: '{}' }), (e) => e.message === ESPLORA_DOWN);
    assert.equal(esploraTacRead('https://elsewhere.test/chain/tac/ancestry?network=mainnet'), null);
    assert.deepEqual(opened, []);
  } finally { globalThis.fetch = realFetch; }
});

await check('a page that names no API gateway reads as it did', async () => {
  const saved = ROUTE.api; ROUTE.api = null;
  try { assert.equal(esploraBatchRead(tx(1)), null); assert.equal(esploraTacRead('https://api.tacit.finance/chain/tac/notes?address=x'), null); } finally { ROUTE.api = saved; }
});

console.log(`\n${n} checks passed`);
process.exit(0);
